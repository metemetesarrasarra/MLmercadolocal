const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const path = require("node:path");
const crypto = require("node:crypto");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const db = require("./config/database");
const config = require("./config/env");
const AppError = require("./errors/AppError");
const { autenticar, exigirPapel } = require("./middleware/auth");
const rateLimit = require("./middleware/rateLimit");
const { notFound, errorHandler } = require("./middleware/errorHandler");
const { consultarCep, normalizarCep } = require("./services/cepService");
const { cotarCorreios } = require("./services/correiosService");
const { calcularOpcoes, cents, dinheiro } = require("./services/freteService");

const app = express();
const authLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 10 });
const cepLimit = rateLimit({ windowMs: 60 * 1000, max: 25 });
const checkoutLimit = rateLimit({ windowMs: 60 * 1000, max: 8 });
const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const publicProductColumns = `p.id, p.vendedor_id, p.nome, p.descricao, p.preco,
  p.categoria, p.imagem_url, p.estoque, p.peso_kg, p.largura_cm, p.altura_cm,
  p.comprimento_cm, p.status, p.criado_em,
  COALESCE(l.nome, u.nome) AS vendedor_nome, u.cidade AS vendedor_cidade, u.estado AS vendedor_estado,
  COALESCE((SELECT AVG(a.nota) FROM avaliacoes a WHERE a.produto_id=p.id), 0) AS media_avaliacao,
  (SELECT COUNT(*) FROM avaliacoes a WHERE a.produto_id=p.id) AS total_avaliacoes`;

app.disable("x-powered-by");
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com", "data:"],
      imgSrc: ["'self'", "https:", "data:"],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"]
    }
  },
  crossOriginEmbedderPolicy: false
}));
app.use(cors({
  origin(origin, callback) {
    if (!origin || config.corsOrigins.includes(origin)) return callback(null, true);
    callback(new AppError(403, "ORIGEM_NAO_PERMITIDA", "Este site não tem permissão para acessar a API."));
  },
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
  maxAge: 600
}));
app.use(express.json({ limit: "100kb" }));
app.use(express.static(path.resolve(__dirname, "../public"), { index: "index.html", maxAge: config.nodeEnv === "production" ? "1h" : 0 }));
app.use((req, res, next) => {
  res.set("Cache-Control", req.path.startsWith("/api") ? "no-store" : "public, max-age=0");
  next();
});

app.get("/health", asyncRoute(async (req, res) => {
  await db.query("SELECT 1");
  res.json({ status: "ok" });
}));

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function issueToken(user) {
  return jwt.sign({ nome: user.nome, papel: user.papel }, config.jwtSecret, {
    subject: String(user.id),
    issuer: "marketplace-api",
    audience: "marketplace-web",
    algorithm: "HS256",
    expiresIn: "2h"
  });
}

function publicUser(user) {
  return {
    id: user.id, nome: user.nome, email: user.email, papel: user.papel,
    telefone: user.telefone || null,
    cep: user.cep || null, logradouro: user.logradouro || null, numero: user.numero || null,
    complemento: user.complemento || null, bairro: user.bairro || null,
    cidade: user.cidade || null, estado: user.estado || null,
    loja: user.loja_nome ? { nome: user.loja_nome, cnpj: user.loja_cnpj || null,
      telefoneContato: user.loja_telefone || null, emailContato: user.loja_email || null,
      descricao: user.loja_descricao || null } : null
  };
}

function normalizePhone(value, label, required = false) {
  if ((value === undefined || value === null || value === "") && !required) return null;
  const phone = typeof value === "string" ? value.trim() : "";
  const digits = phone.replace(/\D/g, "");
  if (!phone || digits.length < 10 || digits.length > 13 || !/^[+\d().\s-]+$/.test(phone)) {
    throw new AppError(400, "TELEFONE_INVALIDO", `${label} deve conter DDD e um telefone válido.`);
  }
  return phone;
}

function normalizeCnpj(value, required = false) {
  const cnpj = String(value ?? "").replace(/\D/g, "");
  if (!cnpj && !required) return null;
  if (!/^\d{14}$/.test(cnpj) || /^([\d])\1{13}$/.test(cnpj)) throw new AppError(400, "CNPJ_INVALIDO", "Informe um CNPJ válido com 14 números.");
  const calc = (base, weights) => {
    const sum = [...base].reduce((total, digit, index) => total + Number(digit) * weights[index], 0);
    const remainder = sum % 11;
    return remainder < 2 ? 0 : 11 - remainder;
  };
  const first = calc(cnpj.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const second = calc(cnpj.slice(0, 12) + first, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  if (Number(cnpj[12]) !== first || Number(cnpj[13]) !== second) throw new AppError(400, "CNPJ_INVALIDO", "O CNPJ informado não passou na validação dos dígitos.");
  return cnpj;
}

function optionalText(value, label, maxLength) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.trim().length > maxLength) {
    throw new AppError(400, "DADO_INVALIDO", `${label} deve ter até ${maxLength} caracteres.`);
  }
  return value.trim() || null;
}

function requiredText(value, label, maxLength) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength) {
    throw new AppError(400, "DADO_INVALIDO", `${label} é obrigatório e deve ter até ${maxLength} caracteres.`);
  }
  return value.trim();
}

function positiveId(value, label = "Produto") {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new AppError(400, "ID_INVALIDO", `${label}: identificador inválido.`);
  return id;
}

function parsePrice(value) {
  const raw = String(value ?? "").trim().replace(",", ".");
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(raw) || Number(raw) <= 0) {
    throw new AppError(400, "PRECO_INVALIDO", "Informe um preço maior que zero, com até duas casas decimais.");
  }
  return Number(raw).toFixed(2);
}

function parseStock(value, { allowZero = true } = {}) {
  const stock = Number(value);
  if (!Number.isSafeInteger(stock) || stock < (allowZero ? 0 : 1) || stock > 1_000_000) {
    throw new AppError(400, "ESTOQUE_INVALIDO", "Informe uma quantidade inteira válida.");
  }
  return stock;
}

function parseOptionalDimension(value, label, max) {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0 || number > max) throw new AppError(400, "MEDIDA_INVALIDA", `${label} deve ser maior que zero e menor que ${max}.`);
  return number.toFixed(3);
}

function validarUrlImagem(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") throw new Error("protocol");
    return url.toString();
  } catch (_) {
    throw new AppError(400, "IMAGEM_INVALIDA", "Informe um endereço válido para a imagem do produto.");
  }
}

function readPagination(query) {
  const page = query.pagina === undefined ? 1 : Number(query.pagina);
  const limit = query.limite === undefined ? 12 : Number(query.limite);
  if (!Number.isSafeInteger(page) || page < 1) throw new AppError(400, "PAGINA_INVALIDA", "Número de página inválido.");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 48) throw new AppError(400, "LIMITE_INVALIDO", "Escolha entre 1 e 48 produtos por página.");
  return { page, limit, offset: (page - 1) * limit };
}

function cleanSearch(value) {
  if (value === undefined) return "";
  if (typeof value !== "string" || value.length > 100) throw new AppError(400, "BUSCA_INVALIDA", "A busca pode ter até 100 caracteres.");
  return value.trim().replace(/[\\%_]/g, "\\$&");
}

async function lookupProduct(id) {
  const [rows] = await db.execute(`SELECT ${publicProductColumns}, u.cep AS cep_origem
    FROM produtos p JOIN usuarios u ON u.id = p.vendedor_id LEFT JOIN lojas l ON l.usuario_id=u.id WHERE p.id = ? LIMIT 1`, [id]);
  return rows[0] || null;
}

async function queryQuoteLines(input, buyerId = null) {
  let items = input.itens;
  if (!Array.isArray(items)) {
    if (input.produtoId === undefined) throw new AppError(400, "ITENS_OBRIGATORIOS", "Informe os produtos que deseja comprar.");
    items = [{ produtoId: input.produtoId, quantidade: input.quantidade ?? 1 }];
  }
  if (!items.length || items.length > 30) throw new AppError(400, "ITENS_INVALIDOS", "A cotação deve conter de 1 a 30 itens.");
  const normalized = items.map(item => ({ produtoId: positiveId(item.produtoId), quantidade: parseStock(item.quantidade, { allowZero: false }) }));
  const ids = [...new Set(normalized.map(item => item.produtoId))];
  const marks = ids.map(() => "?").join(",");
  const [products] = await db.execute(`SELECT p.id, p.vendedor_id, p.nome, p.preco, p.estoque, p.status, p.peso_kg,
      p.largura_cm, p.altura_cm, p.comprimento_cm,
      COALESCE(l.nome, u.nome) AS vendedor_nome, u.cep AS cep_origem, u.cidade AS cidade_origem, u.estado AS estado_origem
    FROM produtos p JOIN usuarios u ON u.id = p.vendedor_id LEFT JOIN lojas l ON l.usuario_id=u.id WHERE p.id IN (${marks})`, ids);
  const byId = new Map(products.map(product => [Number(product.id), product]));
  const lines = normalized.map(item => {
    const product = byId.get(item.produtoId);
    if (!product || product.status !== "PUBLICADO") throw new AppError(404, "PRODUTO_INDISPONIVEL", "Um dos produtos não está mais disponível.");
    if (item.quantidade > Number(product.estoque)) throw new AppError(409, "ESTOQUE_INSUFICIENTE", `O estoque de ${product.nome} mudou. Atualize a quantidade no carrinho.`);
    if (buyerId && Number(product.vendedor_id) === Number(buyerId)) throw new AppError(400, "COMPRA_PROPRIA", "Você não pode comprar um produto da sua própria loja.");
    if (!product.cep_origem) throw new AppError(409, "CEP_VENDEDOR_AUSENTE", `A loja de ${product.vendedor_nome} ainda não cadastrou um CEP de origem.`);
    return { ...product, id: Number(product.id), vendedor_id: Number(product.vendedor_id), quantidade: item.quantidade, unitCents: cents(product.preco) };
  });
  const merged = new Map();
  for (const line of lines) {
    const key = line.id;
    const existing = merged.get(key);
    if (existing) existing.quantidade += line.quantidade;
    else merged.set(key, { ...line });
  }
  for (const line of merged.values()) if (line.quantidade > Number(line.estoque)) throw new AppError(409, "ESTOQUE_INSUFICIENTE", `O estoque de ${line.nome} não cobre a quantidade do carrinho.`);
  return [...merged.values()];
}

async function montarCotacao(input, buyerId = null) {
  const cepDestino = normalizarCep(input.cepDestino);
  const destino = await consultarCep(cepDestino);
  const lines = await queryQuoteLines(input, buyerId);
  const bySeller = new Map();
  for (const line of lines) {
    if (!bySeller.has(line.vendedor_id)) bySeller.set(line.vendedor_id, { vendedorId: line.vendedor_id, vendedor: line.vendedor_nome, cepOrigem: line.cep_origem, cidadeOrigem: line.cidade_origem, estadoOrigem: line.estado_origem, itens: [], quantidadeTotal: 0, subtotalCentavos: 0 });
    const group = bySeller.get(line.vendedor_id);
    group.itens.push(line);
    group.quantidadeTotal += line.quantidade;
    group.subtotalCentavos += line.unitCents * line.quantidade;
  }
  const groups = [];
  for (const group of bySeller.values()) {
    const origem = await consultarCep(group.cepOrigem);
    group.localOrigem = origem;
    group.opcoes = config.shippingMode === "correios"
      ? await cotarCorreios({ cepOrigem: group.cepOrigem, cepDestino, itens: group.itens })
      : calcularOpcoes(origem, destino, group.quantidadeTotal);
    groups.push(group);
  }
  return {
    cepDestino,
    destino,
    groups,
    response: {
      tipo: config.shippingMode === "correios" ? "COTACAO_CORREIOS" : "ESTIMATIVA",
      aviso: config.shippingMode === "correios"
        ? "Valores e prazos consultados nas APIs dos Correios. A cotação considera as dimensões cadastradas no anúncio e pode mudar na postagem."
        : "Prazo e valor aproximados. Não são uma cotação de transportadora e podem mudar conforme o pacote e a data de postagem.",
      destino: { cep: cepDestino, cidade: destino.cidade, estado: destino.estado, bairro: destino.bairro },
      vendedores: groups.map(group => ({
        vendedorId: group.vendedorId,
        vendedor: group.vendedor,
        origem: { cidade: group.localOrigem.cidade, estado: group.localOrigem.estado },
        itens: group.itens.map(item => ({ produtoId: item.id, nome: item.nome, quantidade: item.quantidade, precoUnitario: item.preco })),
        subtotal: dinheiro(group.subtotalCentavos),
        opcoes: group.opcoes
      }))
    }
  };
}

async function aplicarCupom(groups, rawCode, executor = db, lock = false) {
  if (!rawCode) {
    for (const group of groups) group.descontoCentavos = 0;
    return null;
  }
  if (typeof rawCode !== "string" || rawCode.trim().length > 40) throw new AppError(400, "CUPOM_INVALIDO", "Confira o código do cupom.");
  const code = rawCode.trim().toUpperCase();
  const [rows] = await executor.execute(`SELECT id, codigo, vendedor_id, tipo, valor, pedido_minimo,
      limite_usos, usos, ativo, inicia_em, expira_em FROM cupons WHERE codigo=? LIMIT 1${lock ? " FOR UPDATE" : ""}`, [code]);
  if (!rows.length) throw new AppError(404, "CUPOM_NAO_ENCONTRADO", "Não encontramos esse cupom. Confira o código ou veja os cupons ativos da loja.");
  const coupon = rows[0];
  const now = Date.now();
  if (!coupon.ativo || (coupon.inicia_em && new Date(coupon.inicia_em).getTime() > now) || (coupon.expira_em && new Date(coupon.expira_em).getTime() <= now)) {
    throw new AppError(400, "CUPOM_EXPIRADO", "Esse cupom não está mais ativo. Veja os cupons disponíveis da loja.");
  }
  if (coupon.limite_usos !== null && Number(coupon.usos) >= Number(coupon.limite_usos)) throw new AppError(400, "CUPOM_ESGOTADO", "Esse cupom já atingiu o limite de usos. Veja outros cupons ativos.");
  const eligible = coupon.vendedor_id === null ? groups : groups.filter(group => Number(group.vendedorId) === Number(coupon.vendedor_id));
  if (!eligible.length) throw new AppError(400, "CUPOM_OUTRA_LOJA", "Esse cupom não se aplica aos produtos deste carrinho.");
  const eligibleSubtotal = eligible.reduce((sum, group) => sum + group.subtotalCentavos, 0);
  if (eligibleSubtotal < cents(coupon.pedido_minimo)) throw new AppError(400, "CUPOM_VALOR_MINIMO", `O pedido precisa ter pelo menos ${moneyFormat(coupon.pedido_minimo)} para usar este cupom.`);
  const value = cents(coupon.valor);
  let discount = coupon.tipo === "PERCENTUAL" ? Math.round(eligibleSubtotal * value / 10000) : value;
  discount = Math.min(eligibleSubtotal, discount);
  for (const group of groups) group.descontoCentavos = 0;
  let distributed = 0;
  eligible.forEach((group, index) => {
    const share = index === eligible.length - 1 ? discount - distributed : Math.floor(discount * group.subtotalCentavos / eligibleSubtotal);
    group.descontoCentavos = share;
    distributed += share;
  });
  return { id: Number(coupon.id), codigo: coupon.codigo, tipo: coupon.tipo, valor: coupon.valor, descontoCentavos: discount, subtotalElegivelCentavos: eligibleSubtotal, vendedorId: coupon.vendedor_id === null ? null : Number(coupon.vendedor_id) };
}

function anexarDescontoCotacao(quote, coupon) {
  for (const publicGroup of quote.response.vendedores) {
    const internal = quote.groups.find(group => group.vendedorId === Number(publicGroup.vendedorId));
    const discount = internal?.descontoCentavos || 0;
    publicGroup.desconto = dinheiro(discount);
    publicGroup.totalProdutos = dinheiro(internal.subtotalCentavos - discount);
    publicGroup.opcoes = publicGroup.opcoes.map(option => ({ ...option, totalComFrete: dinheiro(internal.subtotalCentavos - discount + cents(option.valorFrete)) }));
  }
  quote.response.descontoTotal = dinheiro(quote.groups.reduce((sum, group) => sum + (group.descontoCentavos || 0), 0));
  if (coupon) quote.response.cupom = { codigo: coupon.codigo, mensagem: "Cupom aplicado aos produtos elegíveis." };
  return quote.response;
}

function moneyFormat(value) {
  return `R$ ${Number(value).toFixed(2).replace(".", ",")}`;
}

function gruposDeLinhas(lines) {
  const groups = new Map();
  for (const line of lines) {
    const sellerId = Number(line.vendedorId ?? line.vendedor_id);
    if (!groups.has(sellerId)) groups.set(sellerId, { vendedorId: sellerId, subtotalCentavos: 0, descontoCentavos: 0 });
    const price = line.preco ?? line.preco_unitario_snapshot;
    groups.get(sellerId).subtotalCentavos += cents(price) * Number(line.quantidade);
  }
  return [...groups.values()];
}

async function getCartLines(executor, userId, { lock = false } = {}) {
  const [carts] = await executor.execute("SELECT id FROM carrinhos WHERE comprador_id = ? LIMIT 1", [userId]);
  if (!carts.length) return { cartId: null, lines: [] };
  const lockSql = lock ? " FOR UPDATE" : "";
  const [lines] = await executor.execute(`SELECT ci.id AS item_id, ci.produto_id, ci.quantidade,
      p.nome, p.preco, p.estoque, p.status, p.vendedor_id, p.imagem_url,
      COALESCE(l.nome, u.nome) AS vendedor_nome, u.cep AS cep_origem, u.cidade AS cidade_origem, u.estado AS estado_origem
    FROM carrinho_itens ci JOIN produtos p ON p.id = ci.produto_id
    JOIN usuarios u ON u.id = p.vendedor_id WHERE ci.carrinho_id = ? ORDER BY ci.id${lockSql}`, [carts[0].id]);
  return { cartId: Number(carts[0].id), lines };
}

async function ensureCart(userId) {
  const [rows] = await db.execute("SELECT id FROM carrinhos WHERE comprador_id = ? LIMIT 1", [userId]);
  if (rows.length) return Number(rows[0].id);
  try {
    const [result] = await db.execute("INSERT INTO carrinhos (comprador_id) VALUES (?)", [userId]);
    return Number(result.insertId);
  } catch (err) {
    if (err.code !== "ER_DUP_ENTRY") throw err;
    const [existing] = await db.execute("SELECT id FROM carrinhos WHERE comprador_id = ? LIMIT 1", [userId]);
    return Number(existing[0].id);
  }
}

app.get("/sobre", (req, res) => res.json({ mensagem: "Marketplace API" }));

app.post("/cep/consultar", cepLimit, asyncRoute(async (req, res) => {
  const data = await consultarCep(req.body?.cep);
  res.json({ dados: data, mensagem: "CEP localizado." });
}));

app.post("/cadastro", authLimit, asyncRoute(async (req, res) => {
  const nome = requiredText(req.body?.nome, "Nome", 100);
  const email = requiredText(req.body?.email, "E-mail", 255).toLowerCase();
  const senha = req.body?.senha;
  if (!emailRegex.test(email)) throw new AppError(400, "EMAIL_INVALIDO", "Informe um e-mail valido.");
  if (typeof senha !== "string" || senha.length < 8 || senha.length > 72) throw new AppError(400, "SENHA_INVALIDA", "A senha deve ter de 8 a 72 caracteres.");
  const papelSolicitado = req.body?.papel || "COMPRADOR";
  if (!["COMPRADOR", "VENDEDOR"].includes(papelSolicitado)) throw new AppError(400, "PAPEL_INVALIDO", "Escolha uma conta de comprador ou vendedor.");
  const telefone = normalizePhone(req.body?.telefone, "Telefone de contato", false);
  let endereco = null;
  let loja = null;
  if (papelSolicitado === "VENDEDOR") {
    if (!req.body?.cep) throw new AppError(400, "CEP_OBRIGATORIO", "Informe o CEP de origem da sua loja.");
    endereco = await consultarCep(req.body.cep);
    loja = {
      cnpj: normalizeCnpj(req.body?.cnpj, true),
      nome: requiredText(req.body?.nomeLoja, "Nome da loja", 120),
      telefone: normalizePhone(req.body?.telefoneLoja, "Telefone da loja", true),
      email: req.body?.emailLoja ? requiredText(req.body.emailLoja, "E-mail comercial", 255).toLowerCase() : null,
      descricao: optionalText(req.body?.descricaoLoja, "Descricao da loja", 500)
    };
    if (loja.email && !emailRegex.test(loja.email)) throw new AppError(400, "EMAIL_LOJA_INVALIDO", "Informe um e-mail comercial valido.");
  }
  const hash = await bcrypt.hash(senha, 12);
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [result] = await connection.execute(`INSERT INTO usuarios (nome, email, senha, papel, telefone, cep, logradouro, bairro, cidade, estado)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [nome, email, hash, papelSolicitado, telefone, endereco?.cep || null, endereco?.logradouro || null, endereco?.bairro || null, endereco?.cidade || null, endereco?.estado || null]);
    const userId = Number(result.insertId);
    if (loja) await connection.execute(`INSERT INTO lojas (usuario_id, cnpj, nome, telefone_contato, email_contato, descricao)
      VALUES (?, ?, ?, ?, ?, ?)`, [userId, loja.cnpj, loja.nome, loja.telefone, loja.email, loja.descricao]);
    await connection.commit();
    const user = { id: userId, nome, email, papel: papelSolicitado, telefone, ...endereco,
      loja_nome: loja?.nome, loja_cnpj: loja?.cnpj, loja_telefone: loja?.telefone, loja_email: loja?.email, loja_descricao: loja?.descricao };
    res.status(201).json({ mensagem: "Conta criada com sucesso.", token: issueToken(user), usuario: publicUser(user) });
  } catch (err) {
    await connection.rollback();
    if (err.code === "ER_DUP_ENTRY") {
      if (String(err.message).includes("cnpj")) throw new AppError(409, "CNPJ_CADASTRADO", "Este CNPJ ja esta associado a uma loja.");
      throw new AppError(409, "EMAIL_CADASTRADO", "Ja existe uma conta com este e-mail. Tente entrar.");
    }
    throw err;
  } finally { connection.release(); }
}));

app.post("/login", authLimit, asyncRoute(async (req, res) => {
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const senha = typeof req.body?.senha === "string" ? req.body.senha : "";
  if (!email || !senha || email.length > 255 || senha.length > 72) throw new AppError(400, "CREDENCIAIS_OBRIGATORIAS", "Informe seu e-mail e senha.");
  const [rows] = await db.execute(`SELECT u.id, u.nome, u.email, u.senha, u.papel, u.telefone, u.cep, u.logradouro, u.numero, u.complemento, u.cidade, u.estado, u.bairro,
      l.nome AS loja_nome, l.cnpj AS loja_cnpj, l.telefone_contato AS loja_telefone, l.email_contato AS loja_email, l.descricao AS loja_descricao
    FROM usuarios u LEFT JOIN lojas l ON l.usuario_id=u.id WHERE u.email = ? LIMIT 1`, [email]);
  const user = rows[0];
  const valid = user ? await bcrypt.compare(senha, user.senha) : false;
  if (!valid) throw new AppError(401, "CREDENCIAIS_INVALIDAS", "E-mail ou senha invalidos.");
  res.json({ mensagem: "Login realizado com sucesso.", token: issueToken(user), usuario: publicUser(user) });
}));

app.get("/perfil", autenticar, asyncRoute(async (req, res) => {
  const [rows] = await db.execute(`SELECT u.id, u.nome, u.email, u.papel, u.telefone, u.cep, u.logradouro, u.numero, u.complemento, u.bairro, u.cidade, u.estado,
      l.nome AS loja_nome, l.cnpj AS loja_cnpj, l.telefone_contato AS loja_telefone, l.email_contato AS loja_email, l.descricao AS loja_descricao
    FROM usuarios u LEFT JOIN lojas l ON l.usuario_id=u.id WHERE u.id = ? LIMIT 1`, [req.usuario.id]);
  if (!rows.length) throw new AppError(404, "PERFIL_NAO_ENCONTRADO", "Nao encontramos os dados desta conta.");
  res.json({ usuario: publicUser(rows[0]) });
}));

app.put("/perfil", autenticar, asyncRoute(async (req, res) => {
  const nome = requiredText(req.body?.nome, "Nome", 100);
  const email = requiredText(req.body?.email, "E-mail", 255).toLowerCase();
  if (!emailRegex.test(email)) throw new AppError(400, "EMAIL_INVALIDO", "Informe um e-mail valido.");
  const [currentRows] = await db.execute("SELECT email, senha FROM usuarios WHERE id = ? LIMIT 1", [req.usuario.id]);
  if (!currentRows.length) throw new AppError(404, "PERFIL_NAO_ENCONTRADO", "Nao encontramos os dados desta conta.");
  if (email !== currentRows[0].email && (typeof req.body?.senhaAtual !== "string" || !(await bcrypt.compare(req.body.senhaAtual, currentRows[0].senha)))) {
    throw new AppError(403, "CONFIRMACAO_NECESSARIA", "Para trocar o e-mail, informe sua senha atual.");
  }
  const cepInformado = String(req.body?.cep || "").trim();
  let endereco = null;
  if (cepInformado) endereco = await consultarCep(cepInformado);
  if (req.usuario.papel === "VENDEDOR" && !endereco) throw new AppError(400, "CEP_OBRIGATORIO", "Informe um CEP valido para manter a origem da sua loja.");
  const logradouro = endereco ? (optionalText(req.body?.logradouro, "Logradouro", 150) || endereco.logradouro || null) : null;
  const numero = endereco ? optionalText(req.body?.numero, "Numero", 20) : null;
  const complemento = endereco ? optionalText(req.body?.complemento, "Complemento", 100) : null;
  const bairro = endereco ? (optionalText(req.body?.bairro, "Bairro", 100) || endereco.bairro || null) : null;
  const telefone = normalizePhone(req.body?.telefone, "Telefone de contato", false);
  let loja = null;
  if (req.usuario.papel === "VENDEDOR") {
    const [storeRows] = await db.execute("SELECT cnpj FROM lojas WHERE usuario_id=? LIMIT 1", [req.usuario.id]);
    const currentCnpj = storeRows[0]?.cnpj || null;
    const requestedCnpj = currentCnpj ? (req.body?.cnpjLoja ? normalizeCnpj(req.body.cnpjLoja, true) : currentCnpj) : normalizeCnpj(req.body?.cnpjLoja, true);
    if (currentCnpj && requestedCnpj !== currentCnpj) throw new AppError(403, "CNPJ_IMUTAVEL", "Para alterar o CNPJ, fale com o suporte para validar a titularidade da loja.");
    loja = {
      cnpj: requestedCnpj,
      nome: requiredText(req.body?.nomeLoja, "Nome da loja", 120),
      telefone: normalizePhone(req.body?.telefoneLoja, "Telefone da loja", true),
      email: req.body?.emailLoja ? requiredText(req.body.emailLoja, "E-mail comercial", 255).toLowerCase() : null,
      descricao: optionalText(req.body?.descricaoLoja, "Descricao da loja", 500)
    };
    if (loja.email && !emailRegex.test(loja.email)) throw new AppError(400, "EMAIL_LOJA_INVALIDO", "Informe um e-mail comercial valido.");
  }
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    await connection.execute(`UPDATE usuarios SET nome = ?, email = ?, telefone = ?, cep = ?, logradouro = ?, numero = ?, complemento = ?,
      bairro = ?, cidade = ?, estado = ? WHERE id = ?`,
    [nome, email, telefone, endereco?.cep || null, logradouro, numero, complemento, bairro, endereco?.cidade || null, endereco?.estado || null, req.usuario.id]);
    if (loja) await connection.execute(`INSERT INTO lojas (usuario_id, cnpj, nome, telefone_contato, email_contato, descricao)
      VALUES (?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE nome=VALUES(nome), telefone_contato=VALUES(telefone_contato),
      email_contato=VALUES(email_contato), descricao=VALUES(descricao), cnpj=COALESCE(cnpj, VALUES(cnpj))`,
    [req.usuario.id, loja.cnpj, loja.nome, loja.telefone, loja.email, loja.descricao]);
    await connection.commit();
  } catch (err) {
    await connection.rollback();
    if (err.code === "ER_DUP_ENTRY") {
      if (String(err.message).includes("cnpj")) throw new AppError(409, "CNPJ_CADASTRADO", "Este CNPJ ja esta associado a outra loja.");
      throw new AppError(409, "EMAIL_CADASTRADO", "Este e-mail ja esta associado a outra conta.");
    }
    throw err;
  } finally { connection.release(); }
  const [rows] = await db.execute(`SELECT u.id, u.nome, u.email, u.papel, u.telefone, u.cep, u.logradouro, u.numero, u.complemento, u.bairro, u.cidade, u.estado,
      l.nome AS loja_nome, l.cnpj AS loja_cnpj, l.telefone_contato AS loja_telefone, l.email_contato AS loja_email, l.descricao AS loja_descricao
    FROM usuarios u LEFT JOIN lojas l ON l.usuario_id=u.id WHERE u.id = ? LIMIT 1`, [req.usuario.id]);
  res.json({ mensagem: "Perfil atualizado com sucesso.", usuario: publicUser(rows[0]) });
}));

app.put("/perfil/endereco", autenticar, asyncRoute(async (req, res) => {
  const endereco = await consultarCep(req.body?.cep);
  await db.execute(`UPDATE usuarios SET cep = ?, logradouro = ?, cidade = ?, estado = ?, bairro = ? WHERE id = ?`, [endereco.cep, endereco.logradouro || null, endereco.cidade, endereco.estado, endereco.bairro || null, req.usuario.id]);
  const [rows] = await db.execute(`SELECT u.id, u.nome, u.email, u.papel, u.telefone, u.cep, u.logradouro, u.numero, u.complemento, u.cidade, u.estado, u.bairro,
      l.nome AS loja_nome, l.cnpj AS loja_cnpj, l.telefone_contato AS loja_telefone, l.email_contato AS loja_email, l.descricao AS loja_descricao
    FROM usuarios u LEFT JOIN lojas l ON l.usuario_id=u.id WHERE u.id=?`, [req.usuario.id]);
  res.json({ mensagem: "Endereco atualizado.", usuario: publicUser(rows[0]) });
}));

app.get("/cupons/loja/:vendedorId", asyncRoute(async (req, res) => {
  const sellerId = positiveId(req.params.vendedorId, "Loja");
  const [rows] = await db.execute(`SELECT codigo, tipo, valor, pedido_minimo, expira_em
    FROM cupons WHERE ativo=1 AND (vendedor_id IS NULL OR vendedor_id=?)
      AND (inicia_em IS NULL OR inicia_em <= NOW()) AND (expira_em IS NULL OR expira_em > NOW())
      AND (limite_usos IS NULL OR usos < limite_usos) ORDER BY expira_em LIMIT 30`, [sellerId]);
  res.json({ cupons: rows });
}));

app.post("/cupons", autenticar, exigirPapel("VENDEDOR", "ADMIN"), asyncRoute(async (req, res) => {
  const codigo = requiredText(req.body?.codigo, "Código do cupom", 40).toUpperCase();
  if (!/^[A-Z0-9_-]{3,40}$/.test(codigo)) throw new AppError(400, "CUPOM_INVALIDO", "Use de 3 a 40 letras, números, hífen ou sublinhado no código.");
  const tipo = req.body?.tipo;
  if (!["PERCENTUAL", "VALOR_FIXO"].includes(tipo)) throw new AppError(400, "TIPO_CUPOM_INVALIDO", "Escolha desconto percentual ou valor fixo.");
  const valor = parsePrice(req.body?.valor);
  if (tipo === "PERCENTUAL" && Number(valor) > 100) throw new AppError(400, "CUPOM_INVALIDO", "O desconto percentual não pode passar de 100%.");
  const pedidoMinimo = req.body?.pedidoMinimo ? parsePrice(req.body.pedidoMinimo) : "0.00";
  const limiteUsos = req.body?.limiteUsos == null || req.body.limiteUsos === "" ? null : parseStock(req.body.limiteUsos, { allowZero: false });
  const inicia = req.body?.iniciaEm ? new Date(req.body.iniciaEm) : null;
  const expira = req.body?.expiraEm ? new Date(req.body.expiraEm) : null;
  if ((inicia && Number.isNaN(inicia.getTime())) || (expira && Number.isNaN(expira.getTime())) || (inicia && expira && expira <= inicia)) throw new AppError(400, "PERIODO_CUPOM_INVALIDO", "Confira as datas de início e validade do cupom.");
  const sellerId = req.usuario.papel === "ADMIN" && req.body?.vendedorId ? positiveId(req.body.vendedorId, "Vendedor") : (req.usuario.papel === "ADMIN" ? null : req.usuario.id);
  try {
    const [result] = await db.execute(`INSERT INTO cupons (codigo, vendedor_id, tipo, valor, pedido_minimo, inicia_em, expira_em, limite_usos)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [codigo, sellerId, tipo, valor, pedidoMinimo, inicia, expira, limiteUsos]);
    res.status(201).json({ mensagem: "Cupom criado.", id: Number(result.insertId), codigo });
  } catch (err) {
    if (err.code === "ER_DUP_ENTRY") throw new AppError(409, "CUPOM_EXISTENTE", "Já existe um cupom com esse código.");
    throw err;
  }
}));

app.post("/cupons/validar", autenticar, asyncRoute(async (req, res) => {
  const { lines } = await getCartLines(db, req.usuario.id);
  if (!lines.length) throw new AppError(400, "CARRINHO_VAZIO", "Adicione produtos ao carrinho antes de validar o cupom.");
  const coupon = await aplicarCupom(gruposDeLinhas(lines), req.body?.codigo);
  res.json({ cupom: coupon, mensagem: `Cupom ${coupon.codigo} aplicado. O desconto será recalculado ao finalizar o pedido.` });
}));

app.get("/produtos", asyncRoute(async (req, res) => {
  const { page, limit, offset } = readPagination(req.query);
  const busca = cleanSearch(req.query.busca);
  const categoria = typeof req.query.categoria === "string" ? req.query.categoria.trim() : "";
  const parseFilterPrice = (value, field) => {
    if (value === undefined || value === "") return null;
    const raw = String(value).trim().replace(",", ".");
    if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(raw)) throw new AppError(400, "FILTRO_PRECO_INVALIDO", `Confira o ${field} do filtro de preço.`);
    return Number(raw).toFixed(2);
  };
  const minPrice = parseFilterPrice(req.query.precoMin, "valor mínimo");
  const maxPrice = parseFilterPrice(req.query.precoMax, "valor máximo");
  if (categoria.length > 60) throw new AppError(400, "CATEGORIA_INVALIDA", "A categoria informada é muito longa.");
  const clauses = ["p.status = 'PUBLICADO'"];
  const params = [];
  if (busca) { clauses.push("(p.nome LIKE ? OR p.descricao LIKE ?)"); params.push(`%${busca}%`, `%${busca}%`); }
  if (categoria) { clauses.push("p.categoria = ?"); params.push(categoria); }
  if (minPrice !== null) { clauses.push("p.preco >= ?"); params.push(minPrice); }
  if (maxPrice !== null) { clauses.push("p.preco <= ?"); params.push(maxPrice); }
  if (minPrice !== null && maxPrice !== null && Number(minPrice) > Number(maxPrice)) throw new AppError(400, "FAIXA_PRECO_INVALIDA", "O preço mínimo não pode ser maior que o máximo.");
  const ratingFilter = req.query.avaliacaoMin === undefined || req.query.avaliacaoMin === "" ? null : Number(req.query.avaliacaoMin);
  if (ratingFilter !== null) {
    if (!Number.isFinite(ratingFilter) || ratingFilter < 1 || ratingFilter > 5) throw new AppError(400, "AVALIACAO_INVALIDA", "A nota mínima deve ficar entre 1 e 5 estrelas.");
    clauses.push("COALESCE((SELECT AVG(a.nota) FROM avaliacoes a WHERE a.produto_id=p.id), 0) >= ?");
    params.push(ratingFilter);
  }
  const sorts = {
    recentes: "p.criado_em DESC, p.id DESC",
    menor_preco: "p.preco ASC, p.id DESC",
    maior_preco: "p.preco DESC, p.id DESC",
    mais_avaliados: "media_avaliacao DESC, total_avaliacoes DESC, p.id DESC",
    mais_vendidos: "(SELECT COALESCE(SUM(pi.quantidade),0) FROM pedido_itens pi JOIN pedidos ped ON ped.id=pi.pedido_id WHERE pi.produto_id=p.id AND ped.status IN ('PAGO','EM_SEPARACAO','ENVIADO','ENTREGUE')) DESC, p.criado_em DESC"
  };
  const sort = req.query.ordem === undefined ? "recentes" : String(req.query.ordem);
  if (!Object.hasOwn(sorts, sort)) throw new AppError(400, "ORDENACAO_INVALIDA", "Escolha uma ordenação disponível para os produtos.");
  const where = clauses.join(" AND ");
  const [[countRow]] = await db.execute(`SELECT COUNT(*) AS total FROM produtos p WHERE ${where}`, params);
  const [products] = await db.execute(`SELECT ${publicProductColumns} FROM produtos p
    JOIN usuarios u ON u.id = p.vendedor_id LEFT JOIN lojas l ON l.usuario_id=u.id WHERE ${where}
    ORDER BY ${sorts[sort]} LIMIT ? OFFSET ?`, [...params, limit, offset]);
  res.json({ produtos: products, paginacao: { pagina: page, limite: limit, total: Number(countRow.total), paginas: Math.ceil(Number(countRow.total) / limit) } });
}));

app.get("/produtos/:id", asyncRoute(async (req, res) => {
  const id = positiveId(req.params.id);
  const [rows] = await db.execute(`SELECT ${publicProductColumns} FROM produtos p
    JOIN usuarios u ON u.id = p.vendedor_id LEFT JOIN lojas l ON l.usuario_id=u.id WHERE p.id = ? AND p.status = 'PUBLICADO' LIMIT 1`, [id]);
  if (!rows.length) throw new AppError(404, "PRODUTO_NAO_ENCONTRADO", "Este produto não está disponível.");
  res.json(rows[0]);
}));

app.get("/produtos/:id/avaliacoes", asyncRoute(async (req, res) => {
  const id = positiveId(req.params.id);
  const [reviews] = await db.execute(`SELECT a.nota, a.comentario, a.criado_em, u.nome AS comprador_nome
    FROM avaliacoes a JOIN usuarios u ON u.id=a.comprador_id
    WHERE a.produto_id=? ORDER BY a.criado_em DESC LIMIT 50`, [id]);
  const [[summary]] = await db.execute("SELECT COALESCE(AVG(nota),0) AS media, COUNT(*) AS total FROM avaliacoes WHERE produto_id=?", [id]);
  res.json({ resumo: { media: Number(summary.media), total: Number(summary.total), verificadas: true }, avaliacoes: reviews });
}));

app.post("/pedidos/:id/avaliacoes", autenticar, asyncRoute(async (req, res) => {
  const orderId = positiveId(req.params.id, "Pedido");
  const itemId = positiveId(req.body?.pedidoItemId, "Item do pedido");
  const nota = Number(req.body?.nota);
  if (!Number.isInteger(nota) || nota < 1 || nota > 5) throw new AppError(400, "NOTA_INVALIDA", "Escolha uma nota de 1 a 5 estrelas.");
  const comentario = req.body?.comentario ? requiredText(req.body.comentario, "Comentário", 1000) : null;
  const [rows] = await db.execute(`SELECT pi.id, pi.produto_id, pi.vendedor_id, p.comprador_id, p.status
    FROM pedido_itens pi JOIN pedidos p ON p.id=pi.pedido_id WHERE pi.id=? AND p.id=? LIMIT 1`, [itemId, orderId]);
  if (!rows.length || Number(rows[0].comprador_id) !== Number(req.usuario.id)) throw new AppError(404, "ITEM_NAO_ENCONTRADO", "Não encontramos este item no seu pedido.");
  if (rows[0].status !== "ENTREGUE") throw new AppError(409, "COMPRA_NAO_CONCLUIDA", "A avaliação fica disponível depois que o pedido for entregue.");
  if (!rows[0].produto_id) throw new AppError(409, "PRODUTO_INDISPONIVEL", "Este anúncio foi removido e não aceita novas avaliações.");
  try {
    await db.execute(`INSERT INTO avaliacoes (pedido_item_id, produto_id, comprador_id, vendedor_id, nota, comentario)
      VALUES (?, ?, ?, ?, ?, ?)`, [itemId, rows[0].produto_id, req.usuario.id, rows[0].vendedor_id, nota, comentario]);
    res.status(201).json({ mensagem: "Avaliação verificada publicada. Obrigado por compartilhar sua experiência." });
  } catch (err) {
    if (err.code === "ER_DUP_ENTRY") throw new AppError(409, "AVALIACAO_EXISTENTE", "Você já avaliou este item.");
    throw err;
  }
}));

app.get("/meus-produtos", autenticar, asyncRoute(async (req, res) => {
  const where = req.usuario.papel === "ADMIN" ? "1 = 1" : "p.vendedor_id = ?";
  const params = req.usuario.papel === "ADMIN" ? [] : [req.usuario.id];
  const [products] = await db.execute(`SELECT ${publicProductColumns} FROM produtos p JOIN usuarios u ON u.id = p.vendedor_id LEFT JOIN lojas l ON l.usuario_id=u.id WHERE ${where} ORDER BY p.criado_em DESC`, params);
  res.json({ produtos: products });
}));

app.post("/produtos", autenticar, exigirPapel("VENDEDOR", "ADMIN"), asyncRoute(async (req, res) => {
  const nome = requiredText(req.body?.nome, "Nome do produto", 100);
  const preco = parsePrice(req.body?.preco);
  const estoque = parseStock(req.body?.estoque ?? 1);
  const descricao = req.body?.descricao == null ? null : requiredText(req.body.descricao, "Descrição", 5000);
  const categoria = req.body?.categoria == null || req.body.categoria === "" ? "Geral" : requiredText(req.body.categoria, "Categoria", 60);
  const imagem = validarUrlImagem(req.body?.imagem_url);
  const peso = parseOptionalDimension(req.body?.peso_kg, "Peso", 1000);
  const largura = parseOptionalDimension(req.body?.largura_cm, "Largura", 1000);
  const altura = parseOptionalDimension(req.body?.altura_cm, "Altura", 1000);
  const comprimento = parseOptionalDimension(req.body?.comprimento_cm, "Comprimento", 1000);
  const [result] = await db.execute(`INSERT INTO produtos
    (vendedor_id, nome, descricao, preco, categoria, imagem_url, estoque, peso_kg, largura_cm, altura_cm, comprimento_cm, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PUBLICADO')`, [req.usuario.id, nome, descricao, preco, categoria, imagem, estoque, peso, largura, altura, comprimento]);
  res.status(201).json({ mensagem: "Produto publicado com sucesso.", id: Number(result.insertId) });
}));

app.put("/produtos/:id", autenticar, exigirPapel("VENDEDOR", "ADMIN"), asyncRoute(async (req, res) => {
  const id = positiveId(req.params.id);
  const [existing] = await db.execute("SELECT vendedor_id FROM produtos WHERE id = ? LIMIT 1", [id]);
  if (!existing.length) throw new AppError(404, "PRODUTO_NAO_ENCONTRADO", "Não encontramos este produto.");
  if (req.usuario.papel !== "ADMIN" && Number(existing[0].vendedor_id) !== Number(req.usuario.id)) throw new AppError(403, "PRODUTO_DE_OUTRO_VENDEDOR", "Você só pode editar produtos da sua loja.");
  const nome = requiredText(req.body?.nome, "Nome do produto", 100);
  const preco = parsePrice(req.body?.preco);
  const estoque = parseStock(req.body?.estoque);
  const descricao = req.body?.descricao == null || req.body.descricao === "" ? null : requiredText(req.body.descricao, "Descrição", 5000);
  const categoria = req.body?.categoria == null || req.body.categoria === "" ? "Geral" : requiredText(req.body.categoria, "Categoria", 60);
  const imagem = validarUrlImagem(req.body?.imagem_url);
  const status = req.body?.status || "PUBLICADO";
  if (!["PUBLICADO", "PAUSADO", "REMOVIDO"].includes(status)) throw new AppError(400, "STATUS_INVALIDO", "Escolha um status válido para o anúncio.");
  const peso = parseOptionalDimension(req.body?.peso_kg, "Peso", 1000);
  const largura = parseOptionalDimension(req.body?.largura_cm, "Largura", 1000);
  const altura = parseOptionalDimension(req.body?.altura_cm, "Altura", 1000);
  const comprimento = parseOptionalDimension(req.body?.comprimento_cm, "Comprimento", 1000);
  const [result] = await db.execute(`UPDATE produtos SET nome=?, descricao=?, preco=?, categoria=?, imagem_url=?, estoque=?,
    peso_kg=?, largura_cm=?, altura_cm=?, comprimento_cm=?, status=? WHERE id=?`, [nome, descricao, preco, categoria, imagem, estoque, peso, largura, altura, comprimento, status, id]);
  res.json({ mensagem: "Produto atualizado.", id, alterado: result.affectedRows > 0 });
}));

app.delete("/produtos/:id", autenticar, exigirPapel("VENDEDOR", "ADMIN"), asyncRoute(async (req, res) => {
  const id = positiveId(req.params.id);
  const [existing] = await db.execute("SELECT vendedor_id FROM produtos WHERE id = ? LIMIT 1", [id]);
  if (!existing.length) throw new AppError(404, "PRODUTO_NAO_ENCONTRADO", "Não encontramos este produto.");
  if (req.usuario.papel !== "ADMIN" && Number(existing[0].vendedor_id) !== Number(req.usuario.id)) throw new AppError(403, "PRODUTO_DE_OUTRO_VENDEDOR", "Você só pode remover produtos da sua loja.");
  await db.execute("UPDATE produtos SET status = 'REMOVIDO' WHERE id = ?", [id]);
  res.status(204).end();
}));

app.get("/carrinho", autenticar, asyncRoute(async (req, res) => {
  const { lines } = await getCartLines(db, req.usuario.id);
  const itens = lines.map(line => ({ id: Number(line.item_id), produtoId: Number(line.produto_id), nome: line.nome, preco: line.preco, quantidade: Number(line.quantidade), estoqueAtual: Number(line.estoque), status: line.status, imagemUrl: line.imagem_url, vendedorId: Number(line.vendedor_id), vendedor: line.vendedor_nome, cidadeOrigem: line.cidade_origem, estadoOrigem: line.estado_origem, subtotal: dinheiro(cents(line.preco) * Number(line.quantidade)) }));
  res.json({ itens, quantidadeItens: itens.reduce((sum, item) => sum + item.quantidade, 0), mensagem: "Adicionar ao carrinho não reserva nem reduz o estoque. A disponibilidade será confirmada ao finalizar o pedido." });
}));

app.post("/carrinho/itens", autenticar, asyncRoute(async (req, res) => {
  const produtoId = positiveId(req.body?.produtoId);
  const quantidade = parseStock(req.body?.quantidade ?? 1, { allowZero: false });
  const [rows] = await db.execute("SELECT estoque, status FROM produtos WHERE id = ?", [produtoId]);
  if (!rows.length || rows[0].status !== "PUBLICADO") throw new AppError(404, "PRODUTO_INDISPONIVEL", "Este produto não está disponível.");
  const cartId = await ensureCart(req.usuario.id);
  const [current] = await db.execute("SELECT quantidade FROM carrinho_itens WHERE carrinho_id = ? AND produto_id = ?", [cartId, produtoId]);
  const finalQuantity = quantidade + (current.length ? Number(current[0].quantidade) : 0);
  if (finalQuantity > Number(rows[0].estoque)) throw new AppError(409, "ESTOQUE_INSUFICIENTE", "A quantidade selecionada ultrapassa o estoque disponível. O carrinho não reserva unidades.");
  await db.execute(`INSERT INTO carrinho_itens (carrinho_id, produto_id, quantidade) VALUES (?, ?, ?)
    ON DUPLICATE KEY UPDATE quantidade = quantidade + VALUES(quantidade)`, [cartId, produtoId, quantidade]);
  res.status(201).json({ mensagem: "Adicionado ao carrinho. O estoque será atualizado somente ao finalizar o pedido." });
}));

app.put("/carrinho/itens/:id", autenticar, asyncRoute(async (req, res) => {
  const itemId = positiveId(req.params.id, "Item");
  const quantidade = parseStock(req.body?.quantidade, { allowZero: false });
  const [rows] = await db.execute(`SELECT ci.id, p.estoque, p.status FROM carrinho_itens ci JOIN carrinhos c ON c.id=ci.carrinho_id
    JOIN produtos p ON p.id=ci.produto_id WHERE ci.id=? AND c.comprador_id=?`, [itemId, req.usuario.id]);
  if (!rows.length) throw new AppError(404, "ITEM_NAO_ENCONTRADO", "Este item não está no seu carrinho.");
  if (rows[0].status !== "PUBLICADO") throw new AppError(409, "PRODUTO_INDISPONIVEL", "Este produto não está mais disponível.");
  if (quantidade > Number(rows[0].estoque)) throw new AppError(409, "ESTOQUE_INSUFICIENTE", "A quantidade selecionada ultrapassa o estoque atual. O carrinho não reserva unidades.");
  await db.execute("UPDATE carrinho_itens SET quantidade=? WHERE id=?", [quantidade, itemId]);
  res.json({ mensagem: "Quantidade atualizada. O estoque não foi alterado." });
}));

app.delete("/carrinho/itens/:id", autenticar, asyncRoute(async (req, res) => {
  const itemId = positiveId(req.params.id, "Item");
  const [result] = await db.execute(`DELETE ci FROM carrinho_itens ci JOIN carrinhos c ON c.id=ci.carrinho_id
    WHERE ci.id=? AND c.comprador_id=?`, [itemId, req.usuario.id]);
  if (!result.affectedRows) throw new AppError(404, "ITEM_NAO_ENCONTRADO", "Este item não está no seu carrinho.");
  res.status(204).end();
}));

app.delete("/carrinho", autenticar, asyncRoute(async (req, res) => {
  await db.execute("DELETE ci FROM carrinho_itens ci JOIN carrinhos c ON c.id=ci.carrinho_id WHERE c.comprador_id=?", [req.usuario.id]);
  res.status(204).end();
}));

app.post("/frete/calcular", cepLimit, asyncRoute(async (req, res) => {
  const quote = await montarCotacao(req.body || {});
  res.json({ dados: anexarDescontoCotacao(quote, null), mensagem: "Estimativa de entrega calculada. Ela não reserva estoque." });
}));

app.post("/checkout/simular", autenticar, cepLimit, asyncRoute(async (req, res) => {
  const { lines } = await getCartLines(db, req.usuario.id);
  if (!lines.length) throw new AppError(400, "CARRINHO_VAZIO", "Adicione produtos ao carrinho antes de calcular a entrega.");
  const quote = await montarCotacao({ cepDestino: req.body?.cepDestino, itens: lines.map(line => ({ produtoId: line.produto_id, quantidade: line.quantidade })) }, req.usuario.id);
  const coupon = await aplicarCupom(quote.groups, req.body?.cupom);
  res.json({ dados: anexarDescontoCotacao(quote, coupon), mensagem: "Prévia calculada. O carrinho e o estoque não foram alterados." });
}));

app.post("/pedidos/simular", autenticar, cepLimit, asyncRoute(async (req, res) => {
  const quote = await montarCotacao(req.body || {}, req.usuario.id);
  const coupon = await aplicarCupom(quote.groups, req.body?.cupom);
  res.json({ dados: anexarDescontoCotacao(quote, coupon), mensagem: "Simulação de entrega concluída. Nenhum pedido foi criado e o estoque não foi alterado." });
}));

app.post("/checkout/finalizar", autenticar, checkoutLimit, asyncRoute(async (req, res) => {
  const idempotencyKey = String(req.get("Idempotency-Key") || req.body?.chaveIdempotencia || "");
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(idempotencyKey)) throw new AppError(400, "CHAVE_IDEMPOTENCIA_INVALIDA", "Não foi possível identificar esta tentativa. Atualize a página e tente novamente.");
  const [priorOperation] = await db.execute("SELECT resultado_json FROM checkout_operacoes WHERE comprador_id=? AND chave_idempotencia=?", [req.usuario.id, idempotencyKey]);
  if (priorOperation.length && priorOperation[0].resultado_json) return res.status(200).json(JSON.parse(priorOperation[0].resultado_json));
  const { lines: cartLines } = await getCartLines(db, req.usuario.id);
  if (!cartLines.length) throw new AppError(400, "CARRINHO_VAZIO", "Seu carrinho está vazio.");
  const quote = await montarCotacao({ cepDestino: req.body?.cepDestino, itens: cartLines.map(line => ({ produtoId: line.produto_id, quantidade: line.quantidade })) }, req.usuario.id);
  const selected = new Map((Array.isArray(req.body?.opcoesFrete) ? req.body.opcoesFrete : []).map(item => [Number(item.vendedorId), item.modalidade]));
  for (const group of quote.groups) {
    if (!["PADRAO", "EXPRESSO"].includes(selected.get(group.vendedorId))) throw new AppError(400, "FRETE_NAO_SELECIONADO", `Escolha a forma de entrega para a loja ${group.vendedor}.`);
  }

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    await connection.execute("INSERT INTO checkout_operacoes (comprador_id, chave_idempotencia) VALUES (?, ?)", [req.usuario.id, idempotencyKey]);
    const idempotencyBySeller = new Map(quote.groups.map(group => [group.vendedorId, crypto.createHash("sha256").update(`${req.usuario.id}:${idempotencyKey}:${group.vendedorId}`).digest("hex")]));
    const idempotencyValues = [...idempotencyBySeller.values()];
    const marks = idempotencyValues.map(() => "?").join(",");
    const [existingOrders] = await connection.execute(`SELECT id, vendedor_id, status, valor_total FROM pedidos WHERE comprador_id=? AND chave_idempotencia IN (${marks})`, [req.usuario.id, ...idempotencyValues]);
    if (existingOrders.length) throw new AppError(409, "CHECKOUT_INCONSISTENTE", "Esta tentativa já foi processada. Consulte seus pedidos antes de tentar novamente.");

    const { cartId, lines: lockedLines } = await getCartLines(connection, req.usuario.id, { lock: true });
    if (!cartId || !lockedLines.length) throw new AppError(409, "CARRINHO_ALTERADO", "Seu carrinho mudou. Atualize a página antes de finalizar.");
    const expected = new Map(quote.groups.flatMap(group => group.itens.map(item => [item.id, item.quantidade])));
    const expectedProducts = new Map(quote.groups.flatMap(group => group.itens.map(item => [item.id, item])));
    if (lockedLines.length !== expected.size || lockedLines.some(line => {
      const quoted = expectedProducts.get(Number(line.produto_id));
      return !quoted || expected.get(Number(line.produto_id)) !== Number(line.quantidade) || line.status !== "PUBLICADO" || cents(line.preco) !== quoted.unitCents || Number(line.vendedor_id) !== quoted.vendedor_id || line.cep_origem !== quoted.cep_origem;
    })) throw new AppError(409, "CARRINHO_ALTERADO", "Preço, vendedor, disponibilidade ou endereço mudou. Atualize o carrinho e calcule o frete novamente.");

    const coupon = await aplicarCupom(quote.groups, req.body?.cupom, connection, true);

    const orderResults = [];
    const reserveMinutes = config.reservationMinutes;
    for (const group of quote.groups) {
      const method = selected.get(group.vendedorId);
      const option = group.opcoes.find(item => item.modalidade === method);
      const freightCents = cents(option.valorFrete);
      const expiresAt = new Date(Date.now() + reserveMinutes * 60_000);
      const first = group.itens[0];
      const discountCents = group.descontoCentavos || 0;
      const totalCents = group.subtotalCentavos - discountCents + freightCents;
      const [order] = await connection.execute(`INSERT INTO pedidos
        (codigo_rastreio, comprador_id, vendedor_id, produto_id, nome_produto_snapshot, preco_unitario_snapshot,
         quantidade, cep_origem, cep_destino, cidade_destino, estado_destino, modalidade_frete, valor_frete,
         prazo_dias_uteis, valor_total, cupom_codigo, desconto, status, cidade_origem, estado_origem, prazo_min_dias_uteis,
         prazo_max_dias_uteis, cotacao_tipo, reserva_expira_em, chave_idempotencia)
        VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'AGUARDANDO_PAGAMENTO', ?, ?, ?, ?, 'ESTIMATIVA', ?, ?)`, [
        req.usuario.id, group.vendedorId, first.id, first.nome, first.preco, first.quantidade,
        group.cepOrigem, quote.cepDestino, quote.destino.cidade, quote.destino.estado, method,
        dinheiro(freightCents), option.prazoMaxDiasUteis, dinheiro(totalCents), discountCents > 0 ? coupon.codigo : null, dinheiro(discountCents), group.localOrigem.cidade,
        group.localOrigem.estado, option.prazoMinDiasUteis, option.prazoMaxDiasUteis, expiresAt,
        idempotencyBySeller.get(group.vendedorId)
      ]);
      const orderId = Number(order.insertId);
      await connection.execute(`INSERT INTO pedido_status_historico
        (pedido_id, status_anterior, status_novo, alterado_por, origem)
        VALUES (?, NULL, 'AGUARDANDO_PAGAMENTO', ?, 'CHECKOUT')`, [orderId, req.usuario.id]);
      for (const item of group.itens) {
        const [updated] = await connection.execute(`UPDATE produtos SET estoque = estoque - ?
          WHERE id = ? AND status = 'PUBLICADO' AND estoque >= ?`, [item.quantidade, item.id, item.quantidade]);
        if (!updated.affectedRows) throw new AppError(409, "ESTOQUE_ALTERADO", `O estoque de ${item.nome} acabou de mudar. Seu pedido não foi finalizado.`);
        await connection.execute(`INSERT INTO pedido_itens (pedido_id, produto_id, vendedor_id,
          nome_produto_snapshot, preco_unitario_snapshot, quantidade, subtotal)
          VALUES (?, ?, ?, ?, ?, ?, ?)`, [orderId, item.id, group.vendedorId, item.nome, item.preco, item.quantidade, dinheiro(item.unitCents * item.quantidade)]);
      }
      orderResults.push({ id: orderId, vendedorId: group.vendedorId, status: "AGUARDANDO_PAGAMENTO", valorProdutos: dinheiro(group.subtotalCentavos), desconto: dinheiro(discountCents), valorTotal: dinheiro(totalCents), frete: option, reservaExpiraEm: expiresAt.toISOString() });
    }
    if (coupon) {
      const [updatedCoupon] = await connection.execute(`UPDATE cupons SET usos=usos+1 WHERE id=? AND ativo=1
        AND (limite_usos IS NULL OR usos < limite_usos) AND (expira_em IS NULL OR expira_em > NOW())`, [coupon.id]);
      if (!updatedCoupon.affectedRows) throw new AppError(409, "CUPOM_ESGOTADO", "O cupom acabou de atingir o limite de usos. Atualize o checkout.");
      await connection.execute("INSERT INTO cupom_resgates (cupom_id, comprador_id, chave_checkout) VALUES (?, ?, ?)", [coupon.id, req.usuario.id, idempotencyKey]);
    }
    await connection.execute("DELETE FROM carrinho_itens WHERE carrinho_id = ?", [cartId]);
    const resultPayload = { pedidos: orderResults, cupom: coupon ? { codigo: coupon.codigo, desconto: dinheiro(coupon.descontoCentavos) } : null, mensagem: `Pedido criado e itens reservados por ${reserveMinutes} minutos. O pagamento ainda não foi processado.` };
    await connection.execute("UPDATE checkout_operacoes SET resultado_json=? WHERE comprador_id=? AND chave_idempotencia=?", [JSON.stringify(resultPayload), req.usuario.id, idempotencyKey]);
    await connection.commit();
    res.status(201).json(resultPayload);
  } catch (err) {
    await connection.rollback();
    if (err.code === "ER_DUP_ENTRY") {
      const [existing] = await db.execute("SELECT resultado_json FROM checkout_operacoes WHERE comprador_id=? AND chave_idempotencia=?", [req.usuario.id, idempotencyKey]);
      if (existing.length && existing[0].resultado_json) return res.status(200).json(JSON.parse(existing[0].resultado_json));
    }
    throw err;
  } finally {
    connection.release();
  }
}));

app.get("/pedidos/meus", autenticar, asyncRoute(async (req, res) => {
  const [orders] = await db.execute(`SELECT id, vendedor_id, cep_origem, cep_destino, cidade_origem, estado_origem,
      cidade_destino, estado_destino, modalidade_frete, valor_frete, valor_total, prazo_min_dias_uteis,
      prazo_max_dias_uteis, desconto, status, codigo_rastreio, reserva_expira_em, criado_em
    FROM pedidos WHERE comprador_id=? ORDER BY criado_em DESC`, [req.usuario.id]);
  res.json({ pedidos: orders });
}));

app.get("/pedidos/vendas", autenticar, exigirPapel("VENDEDOR", "ADMIN"), asyncRoute(async (req, res) => {
  const [orders] = await db.execute(`SELECT p.id, p.comprador_id, u.nome AS comprador_nome, p.cidade_destino, p.estado_destino,
      p.valor_frete, p.valor_total, p.modalidade_frete, p.desconto, p.reserva_expira_em,
      p.status, p.prazo_min_dias_uteis, p.prazo_max_dias_uteis,
      p.codigo_rastreio, p.criado_em FROM pedidos p JOIN usuarios u ON u.id=p.comprador_id
    WHERE p.vendedor_id=? ORDER BY p.criado_em DESC`, [req.usuario.papel === "ADMIN" && req.query.vendedorId ? positiveId(req.query.vendedorId, "Vendedor") : req.usuario.id]);
  res.json({ pedidos: orders });
}));

app.get("/pedidos/:id/itens", autenticar, asyncRoute(async (req, res) => {
  const id = positiveId(req.params.id, "Pedido");
  const [access] = await db.execute("SELECT comprador_id, vendedor_id FROM pedidos WHERE id=?", [id]);
  if (!access.length) throw new AppError(404, "PEDIDO_NAO_ENCONTRADO", "Não encontramos este pedido.");
  if (Number(access[0].comprador_id) !== Number(req.usuario.id) && Number(access[0].vendedor_id) !== Number(req.usuario.id) && req.usuario.papel !== "ADMIN") throw new AppError(403, "PEDIDO_PRIVADO", "Este pedido não pertence à sua conta.");
  const [items] = await db.execute(`SELECT produto_id, nome_produto_snapshot AS nome, preco_unitario_snapshot AS preco,
      quantidade, subtotal FROM pedido_itens WHERE pedido_id=? ORDER BY id`, [id]);
  res.json({ itens: items });
}));

app.get("/pedidos/:id/historico", autenticar, asyncRoute(async (req, res) => {
  const id = positiveId(req.params.id, "Pedido");
  const [access] = await db.execute("SELECT comprador_id, vendedor_id FROM pedidos WHERE id=?", [id]);
  if (!access.length) throw new AppError(404, "PEDIDO_NAO_ENCONTRADO", "Não encontramos este pedido.");
  if (Number(access[0].comprador_id) !== Number(req.usuario.id) && Number(access[0].vendedor_id) !== Number(req.usuario.id) && req.usuario.papel !== "ADMIN") throw new AppError(403, "PEDIDO_PRIVADO", "Este pedido não pertence à sua conta.");
  const [events] = await db.execute(`SELECT status_anterior, status_novo, origem, criado_em
    FROM pedido_status_historico WHERE pedido_id=? ORDER BY criado_em, id`, [id]);
  res.json({ historico: events });
}));

app.post("/pedidos/:id/atendimentos", autenticar, asyncRoute(async (req, res) => {
  const orderId = positiveId(req.params.id, "Pedido");
  const assunto = requiredText(req.body?.assunto, "Assunto", 120);
  const mensagem = requiredText(req.body?.mensagem, "Mensagem", 5000);
  const [orders] = await db.execute("SELECT comprador_id, vendedor_id FROM pedidos WHERE id=?", [orderId]);
  if (!orders.length) throw new AppError(404, "PEDIDO_NAO_ENCONTRADO", "Não encontramos este pedido.");
  const order = orders[0];
  if (Number(order.comprador_id) !== Number(req.usuario.id) && Number(order.vendedor_id) !== Number(req.usuario.id) && req.usuario.papel !== "ADMIN") throw new AppError(403, "PEDIDO_PRIVADO", "Este pedido não pertence à sua conta.");
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [result] = await connection.execute("INSERT INTO atendimentos (pedido_id, comprador_id, vendedor_id, assunto) VALUES (?, ?, ?, ?)", [orderId, order.comprador_id, order.vendedor_id, assunto]);
    await connection.execute("INSERT INTO atendimento_mensagens (atendimento_id, autor_id, mensagem) VALUES (?, ?, ?)", [result.insertId, req.usuario.id, mensagem]);
    await connection.commit();
    res.status(201).json({ atendimentoId: Number(result.insertId), mensagem: "Solicitação enviada para atendimento." });
  } catch (err) { await connection.rollback(); throw err; }
  finally { connection.release(); }
}));

app.get("/pedidos/:id/atendimentos", autenticar, asyncRoute(async (req, res) => {
  const orderId = positiveId(req.params.id, "Pedido");
  const [access] = await db.execute("SELECT comprador_id, vendedor_id FROM pedidos WHERE id=?", [orderId]);
  if (!access.length) throw new AppError(404, "PEDIDO_NAO_ENCONTRADO", "Não encontramos este pedido.");
  if (Number(access[0].comprador_id) !== Number(req.usuario.id) && Number(access[0].vendedor_id) !== Number(req.usuario.id) && req.usuario.papel !== "ADMIN") throw new AppError(403, "PEDIDO_PRIVADO", "Este pedido não pertence à sua conta.");
  const [tickets] = await db.execute("SELECT id, assunto, status, criado_em, atualizado_em FROM atendimentos WHERE pedido_id=? ORDER BY criado_em DESC", [orderId]);
  res.json({ atendimentos: tickets });
}));

app.get("/atendimentos/:id/mensagens", autenticar, asyncRoute(async (req, res) => {
  const ticketId = positiveId(req.params.id, "Atendimento");
  const [rows] = await db.execute("SELECT a.comprador_id, a.vendedor_id FROM atendimentos a WHERE a.id=?", [ticketId]);
  if (!rows.length) throw new AppError(404, "ATENDIMENTO_NAO_ENCONTRADO", "Não encontramos esta solicitação.");
  if (Number(rows[0].comprador_id) !== Number(req.usuario.id) && Number(rows[0].vendedor_id) !== Number(req.usuario.id) && req.usuario.papel !== "ADMIN") throw new AppError(403, "ATENDIMENTO_PRIVADO", "Esta solicitação não pertence à sua conta.");
  const [messages] = await db.execute(`SELECT m.mensagem, m.criado_em, COALESCE(u.nome, 'Atendimento') AS autor
    FROM atendimento_mensagens m LEFT JOIN usuarios u ON u.id=m.autor_id
    WHERE m.atendimento_id=? ORDER BY m.criado_em, m.id`, [ticketId]);
  res.json({ mensagens: messages });
}));

app.post("/atendimentos/:id/mensagens", autenticar, asyncRoute(async (req, res) => {
  const ticketId = positiveId(req.params.id, "Atendimento");
  const mensagem = requiredText(req.body?.mensagem, "Mensagem", 5000);
  const [rows] = await db.execute("SELECT comprador_id, vendedor_id, status FROM atendimentos WHERE id=?", [ticketId]);
  if (!rows.length) throw new AppError(404, "ATENDIMENTO_NAO_ENCONTRADO", "Não encontramos esta solicitação.");
  if (Number(rows[0].comprador_id) !== Number(req.usuario.id) && Number(rows[0].vendedor_id) !== Number(req.usuario.id) && req.usuario.papel !== "ADMIN") throw new AppError(403, "ATENDIMENTO_PRIVADO", "Esta solicitação não pertence à sua conta.");
  if (["RESOLVIDO", "ENCERRADO"].includes(rows[0].status)) throw new AppError(409, "ATENDIMENTO_ENCERRADO", "Esta solicitação foi encerrada. Abra um novo atendimento se precisar de ajuda.");
  await db.execute("INSERT INTO atendimento_mensagens (atendimento_id, autor_id, mensagem) VALUES (?, ?, ?)", [ticketId, req.usuario.id, mensagem]);
  await db.execute("UPDATE atendimentos SET status='EM_ANALISE' WHERE id=? AND status='ABERTO'", [ticketId]);
  res.status(201).json({ mensagem: "Mensagem enviada ao atendimento." });
}));

app.patch("/atendimentos/:id/status", autenticar, exigirPapel("ADMIN"), asyncRoute(async (req, res) => {
  const ticketId = positiveId(req.params.id, "Atendimento");
  const status = req.body?.status;
  if (!["EM_ANALISE", "RESOLVIDO", "ENCERRADO"].includes(status)) throw new AppError(400, "STATUS_INVALIDO", "Escolha um status válido para o atendimento.");
  const [result] = await db.execute("UPDATE atendimentos SET status=? WHERE id=?", [status, ticketId]);
  if (!result.affectedRows) throw new AppError(404, "ATENDIMENTO_NAO_ENCONTRADO", "Não encontramos esta solicitação.");
  res.json({ mensagem: "Atendimento atualizado.", status });
}));

app.post("/pedidos/:id/cancelar", autenticar, asyncRoute(async (req, res) => {
  const id = positiveId(req.params.id, "Pedido");
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [orders] = await connection.execute("SELECT comprador_id, status, estoque_devolvido_em FROM pedidos WHERE id=? FOR UPDATE", [id]);
    if (!orders.length) throw new AppError(404, "PEDIDO_NAO_ENCONTRADO", "Não encontramos este pedido.");
    const order = orders[0];
    if (Number(order.comprador_id) !== Number(req.usuario.id)) throw new AppError(403, "PEDIDO_PRIVADO", "Este pedido não pertence à sua conta.");
    if (!["AGUARDANDO_PAGAMENTO", "PAGO", "EM_SEPARACAO"].includes(order.status)) throw new AppError(409, "PEDIDO_NAO_CANCELAVEL", "Este pedido não pode mais ser cancelado por aqui.");
    if (order.status !== "AGUARDANDO_PAGAMENTO") throw new AppError(409, "REEMBOLSO_NECESSARIO", "O pedido avançou para o preparo. Fale com o atendimento para solicitar o cancelamento e o reembolso.");
    if (!order.estoque_devolvido_em) {
      const [items] = await connection.execute("SELECT produto_id, quantidade FROM pedido_itens WHERE pedido_id=? FOR UPDATE", [id]);
      for (const item of items) if (item.produto_id) await connection.execute("UPDATE produtos SET estoque=estoque+? WHERE id=?", [item.quantidade, item.produto_id]);
      await connection.execute("UPDATE pedidos SET status='CANCELADO', estoque_devolvido_em=NOW(), reserva_expira_em=NULL WHERE id=?", [id]);
      await connection.execute(`INSERT INTO pedido_status_historico (pedido_id, status_anterior, status_novo, alterado_por, origem)
        VALUES (?, ?, 'CANCELADO', ?, 'COMPRADOR')`, [id, order.status, req.usuario.id]);
    } else await connection.execute("UPDATE pedidos SET status='CANCELADO', reserva_expira_em=NULL WHERE id=?", [id]);
    await connection.commit();
    res.json({ mensagem: "Pedido cancelado. As unidades reservadas voltaram ao estoque." });
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally { connection.release(); }
}));

app.patch("/pedidos/:id/status", autenticar, exigirPapel("VENDEDOR", "ADMIN"), asyncRoute(async (req, res) => {
  const id = positiveId(req.params.id, "Pedido");
  const next = req.body?.status;
  const allowed = { PAGO: "EM_SEPARACAO", EM_SEPARACAO: "ENVIADO", ENVIADO: "ENTREGUE" };
  if (!Object.hasOwn(allowed, next)) throw new AppError(400, "TRANSICAO_INVALIDA", "O status solicitado não é uma etapa válida do envio.");
  const [rows] = await db.execute("SELECT vendedor_id, status FROM pedidos WHERE id=?", [id]);
  if (!rows.length) throw new AppError(404, "PEDIDO_NAO_ENCONTRADO", "Não encontramos este pedido.");
  if (req.usuario.papel !== "ADMIN" && Number(rows[0].vendedor_id) !== Number(req.usuario.id)) throw new AppError(403, "PEDIDO_DE_OUTRA_LOJA", "Você só pode atualizar pedidos da sua loja.");
  if (allowed[rows[0].status] !== next) throw new AppError(409, "TRANSICAO_INVALIDA", "O pedido precisa seguir as etapas de envio na ordem correta.");
  const codigoRastreio = next === "ENVIADO" && req.body?.codigoRastreio ? requiredText(req.body.codigoRastreio, "Código de rastreio", 20) : null;
  await db.execute("UPDATE pedidos SET status=?, reserva_expira_em=NULL, codigo_rastreio=COALESCE(?, codigo_rastreio) WHERE id=?", [next, codigoRastreio, id]);
  await db.execute(`INSERT INTO pedido_status_historico (pedido_id, status_anterior, status_novo, alterado_por, origem)
    VALUES (?, ?, ?, ?, 'VENDEDOR')`, [id, rows[0].status, next, req.usuario.id]);
  res.json({ mensagem: "Acompanhamento do pedido atualizado.", status: next });
}));

async function liberarReservasExpiradas() {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [orders] = await connection.execute(`SELECT id FROM pedidos
      WHERE status='AGUARDANDO_PAGAMENTO' AND reserva_expira_em IS NOT NULL
        AND reserva_expira_em <= NOW() AND estoque_devolvido_em IS NULL
      ORDER BY id LIMIT 50 FOR UPDATE`);
    for (const order of orders) {
      const [items] = await connection.execute("SELECT produto_id, quantidade FROM pedido_itens WHERE pedido_id=? FOR UPDATE", [order.id]);
      for (const item of items) if (item.produto_id) await connection.execute("UPDATE produtos SET estoque=estoque+? WHERE id=?", [item.quantidade, item.produto_id]);
      await connection.execute("UPDATE pedidos SET status='CANCELADO', estoque_devolvido_em=NOW(), reserva_expira_em=NULL WHERE id=? AND estoque_devolvido_em IS NULL", [order.id]);
      await connection.execute(`INSERT INTO pedido_status_historico (pedido_id, status_anterior, status_novo, alterado_por, origem)
        VALUES (?, 'AGUARDANDO_PAGAMENTO', 'CANCELADO', NULL, 'SISTEMA')`, [order.id]);
    }
    await connection.commit();
  } catch (err) {
    await connection.rollback();
    console.error("Falha ao liberar reserva expirada:", err.message);
  } finally { connection.release(); }
}

app.use(notFound);
app.use(errorHandler);

module.exports = { app, liberarReservasExpiradas };
