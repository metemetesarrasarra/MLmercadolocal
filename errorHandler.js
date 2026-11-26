const AppError = require("../errors/AppError");

function notFound(req, res) {
  res.status(404).json({ erro: { codigo: "ROTA_NAO_ENCONTRADA", mensagem: "Não encontramos esta página." } });
}

function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  const expected = err instanceof AppError;
  const badJson = err?.type === "entity.parse.failed";
  const status = expected ? err.status : (err.status === 413 ? 413 : (badJson ? 400 : 500));
  const code = expected ? err.code : (status === 413 ? "REQUISICAO_GRANDE" : (badJson ? "JSON_INVALIDO" : "ERRO_INTERNO"));
  const message = expected ? err.message : (status === 413 ? "O arquivo enviado é muito grande." : (badJson ? "Não conseguimos ler os dados enviados. Confira o formulário e tente novamente." : "Ocorreu um erro inesperado. Tente novamente."));
  if (!expected) console.error("Falha interna da API:", err?.message || "erro sem mensagem");
  res.status(status).json({ erro: { codigo: code, mensagem: message } });
}

module.exports = { notFound, errorHandler };
