const { db, Category, User, Product, Order } = require('./models');
const data = require('./mockData.json').variantA;

async function seed() {
  await db.sync();
  await db.transaction(async transaction => {
    const insert = (model, where, defaults) => model.findOrCreate({ where, defaults, transaction });
    for (const { id, name } of data.categories) await insert(Category, {id}, {name});
    for (const u of data.users) await insert(User, {id:u.id}, {login:u.login, fullName:u.full_name, role:u.role_code});
    for (const p of data.products) {
      await insert(Product, {id:p.id}, {
        name:p.name, description:p.description, categoryId:p.category_id, price:p.base_price,
        manufacturer:p.manufacturer_name, composition:p.composition, image:p.image || null,
        variants:p.variants, stock:p.variants.reduce((total,v) => total + v.quantity, 0)
      });
    }
    for (const order of data.orders) {
      for (const item of order.items) {
        await insert(Order, {sourceItemId:item.id}, {
          sourceOrderId:order.id, createdAt:order.order_date, productId:item.product_id, userId:order.user_id,
          status:'completed', quantity:item.quantity, totalPrice:item.unit_price * item.quantity,
          allocations:[{id:item.variant_id, quantity:item.quantity}]
        });
      }
    }
    for (const table of ['Categories','Users','Products']) {
      await db.query('SELECT setval(pg_get_serial_sequence(:table,\'id\'), (SELECT MAX(id) FROM "' + table + '"))',
        { replacements:{table:'"' + table + '"'}, transaction });
    }
  });
}
seed().then(() => console.log('Данные загружены')).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(() => db.close());
