const jwt = require("jsonwebtoken");
const db = require("../config/database");
const config = require("../config/env");
const AppError = require("../errors/AppError");

async function autenticar(req, res, next) {
  const header = req.get("authorization") || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return next(new AppError(401, "LOGIN_NECESSARIO", "Entre na sua conta para continuar."));

  try {
    const payload = jwt.verify(match[1], config.jwtSecret, { algorithms: ["HS256"], issuer: "marketplace-api", audience: "marketplace-web" });
    const id = Number(payload.sub);
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error("subject inválido");
    const [rows] = await db.execute("SELECT id, nome, email, papel FROM usuarios WHERE id = ? LIMIT 1", [id]);
    if (!rows.length) return next(new AppError(401, "SESSAO_INVALIDA", "Sua sessão não é mais válida. Entre novamente."));
    req.usuario = rows[0];
    next();
  } catch (err) {
    if (err instanceof AppError) return next(err);
    return next(new AppError(401, "SESSAO_EXPIRADA", "Sua sessão expirou. Entre novamente."));
  }
}

function exigirPapel(...papeis) {
  return (req, res, next) => {
    if (!req.usuario) return next(new AppError(401, "LOGIN_NECESSARIO", "Entre na sua conta para continuar."));
    if (!papeis.includes(req.usuario.papel)) return next(new AppError(403, "ACESSO_NAO_PERMITIDO", "Sua conta não tem permissão para esta ação."));
    next();
  };
}

module.exports = { autenticar, exigirPapel };
