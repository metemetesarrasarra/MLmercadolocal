const { app, liberarReservasExpiradas } = require("./src/app");
const config = require("./src/config/env");
const db = require("./src/config/database");

const server = app.listen(config.port, "0.0.0.0", () => {
  console.log(`Marketplace API iniciada na porta ${config.port}.`);
});

const reservationJob = setInterval(() => {
  liberarReservasExpiradas().catch(error => console.error("Falha na rotina de reservas:", error.message));
}, 60_000);
reservationJob.unref?.();
liberarReservasExpiradas().catch(error => console.error("Falha na rotina de reservas:", error.message));

async function shutdown(signal) {
  console.log(`Encerrando API (${signal}).`);
  clearInterval(reservationJob);
  server.close(async () => {
    try { await db.end(); }
    finally { process.exit(0); }
  });
  setTimeout(() => process.exit(1), 10_000).unref?.();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
