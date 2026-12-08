require('dotenv').config();
const { Sequelize, DataTypes: T } = require('sequelize');
const db = new Sequelize(process.env.DB_NAME, process.env.DB_USER, process.env.DB_PASSWORD, {
  host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432), dialect: 'postgres', logging: false
});
const required = type => ({ type, allowNull: false });
const text = () => required(T.STRING);
const unique = () => ({ ...text(), unique: true });
const model = (name, fields) => db.define(name, fields, { timestamps: false });
const Category = model('Category', { name: unique() });
const User = model('User', { login: unique(), fullName: text(), role: required(T.ENUM('client','manager','admin')) });
const Product = model('Product', {
  name: text(), description: required(T.TEXT), manufacturer: text(), composition: text(),
  price: { ...required(T.DECIMAL(12,2)), validate: { min: 0 } },
  stock: { ...required(T.INTEGER), validate: { min: 0 } },
  image: T.STRING, variants: required(T.JSONB)
});
const Order = model('Order', {
  quantity: { ...required(T.INTEGER), validate: { min: 1 } }, totalPrice: required(T.DECIMAL(14,2)),
  status: { ...required(T.ENUM('new','completed','cancelled')), defaultValue: 'new' },
  createdAt: { ...required(T.DATE), defaultValue: T.NOW }, allocations: required(T.JSONB),
  sourceOrderId: T.INTEGER, sourceItemId: { type: T.INTEGER, unique: true }
});
function link(parent, child, name, alias) {
  const foreignKey = { name, allowNull: false };
  parent.hasMany(child, { foreignKey });
  child.belongsTo(parent, { foreignKey, as: alias });
}
link(Category, Product, 'categoryId', 'category');
link(User, Order, 'userId', 'user');
link(Product, Order, 'productId', 'product');
module.exports = { db, Category, User, Product, Order };
