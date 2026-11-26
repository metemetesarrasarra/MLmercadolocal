const mysql = require("mysql2/promise");
const config = require("./env");

const db = mysql.createPool({
  ...config.db,
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  decimalNumbers: false,
  charset: "utf8mb4"
});

module.exports = db;
