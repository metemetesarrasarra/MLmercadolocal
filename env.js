const path = require("node:path");
require("dotenv").config({ path: path.resolve(process.cwd(), ".env"), quiet: true });

function required(name, { minLength = 1 } = {}) {
  const value = process.env[name]?.trim();
  if (!value || value.length < minLength) {
    throw new Error(`Configure a variável de ambiente ${name} antes de iniciar a API.`);
  }
  return value;
}

const origins = required("CORS_ORIGIN").split(",").map(value => value.trim()).filter(Boolean);
const shippingMode = process.env.FRETE_MODO || "estimativa";
if (!["estimativa", "correios"].includes(shippingMode)) {
  throw new Error("FRETE_MODO deve ser 'estimativa' ou 'correios'.");
}

module.exports = Object.freeze({
  nodeEnv: process.env.NODE_ENV || "development",
  port: Number(process.env.PORT || 3000),
  db: {
    host: required("DB_HOST"),
    port: Number(process.env.DB_PORT || 3306),
    user: required("DB_USER"),
    password: required("DB_PASSWORD"),
    database: required("DB_NAME")
  },
  jwtSecret: required("JWT_SECRET", { minLength: 32 }),
  corsOrigins: origins,
  shippingMode,
  correios: {
    token: process.env.CORREIOS_TOKEN?.trim() || "",
    baseUrl: (process.env.CORREIOS_BASE_URL || "https://api.correios.com.br").replace(/\/$/, ""),
    pacCode: process.env.CORREIOS_PAC_CODE || "03298",
    sedexCode: process.env.CORREIOS_SEDEX_CODE || "03220",
    contract: process.env.CORREIOS_CONTRATO || "",
    dr: process.env.CORREIOS_DR || ""
  },
  reservationMinutes: Math.max(5, Number(process.env.RESERVA_ESTOQUE_MINUTOS || 30))
});
