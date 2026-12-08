const express = require('express');
const cors = require('cors');
const { Op, literal, where } = require('sequelize');
const { db, Category, User, Product, Order } = require('./models');
const app = express();
app.use(cors());
app.use(express.json());
const route = fn => async (req,res,next) => {
  try { await fn(req,res,next); } catch (error) { next(error); }
};
function fail(status, message) { throw Object.assign(new Error(message), {status}); }
function id(value) {
  const n = Number(value);
  return /^\d+$/.test(String(value)) && Number.isSafeInteger(n) && n > 0 && n <= 2147483647 ? n : null;
}
const recent = { status:{[Op.ne]:'cancelled'}, createdAt:{
  [Op.between]:[literal("CURRENT_TIMESTAMP - INTERVAL '1 month'"), literal('CURRENT_TIMESTAMP')]
}};
async function prices(products, transaction) {
  const rows = await Order.findAll({attributes:['productId'], where:{...recent,productId:products.map(p=>p.id)},
    group:['productId'],raw:true,transaction});
  const ordered = new Set(rows.map(r=>r.productId));
  return products.map(p => {
    const discountPercent = ordered.has(p.id) ? 0 : 25;
    const finalPrice = Math.round(Number(p.price)*(100-discountPercent))/100;
    return {...p.toJSON(),discountPercent,finalPrice};
  });
}
app.post('/api/auth/login',route(async(req,res)=>{
  const login = req.body?.login;
  const user = typeof login === 'string' && await User.findOne({where:{login:login.trim()}});
  if (!user) fail(404,'Пользователь не найден');
  res.json(user);
}));
app.get('/api/categories',route(async(req,res)=>res.json(await Category.findAll({order:[['id','ASC']]}))));
app.get('/api/products',route(async(req,res)=>{
  const {search,categoryId,sort} = req.query;
  const filter = {};
  if (search !== undefined) {
    if (typeof search !== 'string') fail(400,'Некорректный поиск');
    const pattern = '%' + search.replace(/[\\%_]/g,'\\$&') + '%';
    filter[Op.or] = ['name','description'].map(field =>
      where(literal('"Product"."' + field + '" COLLATE "und-x-icu"'),{[Op.iLike]:pattern}));
  }
  if (categoryId !== undefined) {
    if (!id(categoryId)) fail(400,'Некорректная категория');
    filter.categoryId = id(categoryId);
  }
  if (sort && !['price_asc','price_desc'].includes(sort)) fail(400,'Некорректная сортировка');
  const result = await prices(await Product.findAll({where:filter,include:'category',order:[['id','ASC']]}));
  if (sort) result.sort((a,b)=>sort === 'price_desc' ? b.finalPrice-a.finalPrice : a.finalPrice-b.finalPrice);
  res.json(result);
}));
app.get('/api/products/:id',route(async(req,res)=>{
  const p = await Product.findByPk(id(req.params.id),{include:'category'});
  if (!p) fail(404,'Товар не найден');
  res.json((await prices([p]))[0]);
}));
app.use('/api/orders',route(async(req,res,next)=>{
  req.user = await User.findByPk(id(req.get('x-user-id')));
  if (!req.user) fail(401,'Требуется x-user-id');
  next();
}));
app.get('/api/orders',route(async(req,res)=>res.json(await Order.findAll({
  where:req.user.role === 'client' ? {userId:req.user.id} : {}, include:['user','product'],order:[['id','DESC']]
}))));
app.post('/api/orders',route(async(req,res)=>{
  const { productId,quantity } = req.body || {};
  if (!id(productId) || !Number.isInteger(quantity) || quantity < 1) fail(400,'Проверьте товар и количество');
  const order = await db.transaction(async t => {
    const p = await Product.findByPk(id(productId),{transaction:t,lock:t.LOCK.UPDATE});
    if (!p || p.stock < quantity) fail(400,'Товар отсутствует или недостаточно пар');
    const [priced] = await prices([p],t);
    let remaining = quantity;
    const allocations = [];
    const variants = p.variants.map(v => {
      const used = Math.min(v.quantity,remaining);
      remaining -= used;
      if (used) allocations.push({id:v.id,quantity:used});
      return {...v,quantity:v.quantity-used};
    });
    if (remaining) fail(400,'Недостаточно пар выбранной модели');
    await p.update({stock:p.stock-quantity,variants},{transaction:t});
    return Order.create({productId:p.id,userId:req.user.id,quantity,allocations,
      totalPrice:(Math.round(priced.finalPrice*100)*quantity/100).toFixed(2)},{transaction:t});
  });
  res.status(201).json(order);
}));
async function restore(order,t) {
  const p = await Product.findByPk(order.productId,{transaction:t,lock:t.LOCK.UPDATE});
  const variants = p.variants.map(v=>({...v,quantity:v.quantity+(order.allocations.find(a=>a.id===v.id)?.quantity || 0)}));
  await p.update({stock:p.stock+order.quantity,variants},{transaction:t});
}
app.patch('/api/orders/:id',route(async(req,res)=>{
  const status = req.body?.status;
  if (!['new','completed','cancelled'].includes(status)) fail(400,'Некорректный статус');
  const result = await db.transaction(async t=>{
    const order = await Order.findByPk(id(req.params.id),{transaction:t,lock:t.LOCK.UPDATE});
    if (!order) fail(404,'Заказ не найден');
    if (req.user.role === 'client' && (order.userId !== req.user.id || status !== 'cancelled')) fail(403,'Недостаточно прав');
    if (order.status === 'cancelled') fail(400,'Заказ уже отменён');
    if (status === 'cancelled') await restore(order,t);
    return order.update({status},{transaction:t});
  });
  res.json(result);
}));
app.delete('/api/orders/:id',route(async(req,res)=>{
  if (req.user.role !== 'admin') fail(403,'Только для администратора');
  await db.transaction(async t=>{
    const order = await Order.findByPk(id(req.params.id),{transaction:t,lock:t.LOCK.UPDATE});
    if (!order) fail(404,'Заказ не найден');
    if (order.status === 'new') await restore(order,t);
    await order.destroy({transaction:t});
  });
  res.json({deleted:true});
}));
app.use((req,res)=>res.status(404).json({error:'Маршрут не найден'}));
app.use((error,req,res,next)=>{
  const status = error.status || 500;
  if (status === 500) console.error(error);
  res.status(status).json({error:status === 500 ? 'Ошибка сервера' : error.message});
});
db.authenticate().then(()=>app.listen(Number(process.env.PORT || 3000),'127.0.0.1'))
  .catch(error=>{console.error(error.message);process.exitCode=1;});
