const AppError = require("../errors/AppError");
const db = require("../config/database");

const cache = new Map();
const pending = new Map();
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_CACHE_SIZE = 1000;
const PROVIDER_TIMEOUT_MS = 5000;

function normalizarCep(value) {
  const raw = String(value ?? "").trim();
  if (!/^[\d\s.-]+$/.test(raw)) throw new AppError(400, "CEP_INVALIDO", "Digite um CEP válido com 8 números.");
  const cep = raw.replace(/\D/g, "");
  if (!/^\d{8}$/.test(cep)) throw new AppError(400, "CEP_INVALIDO", "Digite um CEP válido com 8 números.");
  return cep;
}

function normalizarEndereco(data, cep, provider) {
  const endereco = provider === "viacep"
    ? {
        logradouro: data.logradouro,
        complemento: data.complemento,
        bairro: data.bairro,
        cidade: data.localidade,
        estado: data.uf,
        regiao: data.regiao
      }
    : {
        logradouro: data.street || data.logradouro,
        complemento: data.complement,
        bairro: data.neighborhood || data.bairro,
        cidade: data.city || data.localidade,
        estado: data.state || data.uf,
        regiao: data.region || data.regiao
      };

  return {
    cep,
    logradouro: String(endereco.logradouro || "").trim(),
    complemento: String(endereco.complemento || "").trim(),
    bairro: String(endereco.bairro || "").trim(),
    cidade: String(endereco.cidade || "").trim(),
    estado: String(endereco.estado || "").trim().toUpperCase(),
    regiao: endereco.regiao || null
  };
}

async function fetchJson(url) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    headers: { Accept: "application/json" }
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Provedor respondeu ${response.status}`);
  return response.json();
}

async function consultarProvedores(cep) {
  const providers = [
    { nome: "ViaCEP", tipo: "viacep", url: `https://viacep.com.br/ws/${cep}/json/` },
    { nome: "BrasilAPI", tipo: "brasilapi", url: `https://brasilapi.com.br/api/cep/v1/${cep}` }
  ];
  let provedoresConsultados = 0;
  let respostasDeNaoEncontrado = 0;

  for (const provider of providers) {
    try {
      const result = await fetchJson(provider.url);
      provedoresConsultados += 1;
      if (!result || result.erro === true || String(result.erro).toLowerCase() === "true") {
        respostasDeNaoEncontrado += 1;
        continue;
      }

      const endereco = normalizarEndereco(result, cep, provider.tipo);
      if (endereco.cidade && /^[A-Z]{2}$/.test(endereco.estado)) return guardarCache(cep, endereco);
      // Resposta malformada não comprova que o CEP inexiste; tenta o outro serviço.
    } catch (_) {
      // Uma falha de rede ou timeout não deve ser convertida em “CEP inexistente”.
    }
  }

  if (provedoresConsultados === providers.length && respostasDeNaoEncontrado === providers.length) {
    throw new AppError(404, "CEP_NAO_ENCONTRADO", "Não encontramos esse CEP cadastrado. Confira o CEP específico do endereço ou consulte a busca oficial dos Correios.");
  }
  throw new AppError(503, "CONSULTA_CEP_INDISPONIVEL", "Não foi possível consultar o CEP agora. Tente novamente em instantes.");
}

function guardarCache(cep, endereco) {
  if (cache.size >= MAX_CACHE_SIZE) cache.delete(cache.keys().next().value);
  cache.set(cep, { data: endereco, expiresAt: Date.now() + CACHE_TTL_MS });
  return endereco;
}

async function consultarCep(rawCep) {
  const cep = normalizarCep(rawCep);
  const cached = cache.get(cep);
  if (cached && cached.expiresAt > Date.now()) return cached.data;
  if (cached) cache.delete(cep);

  try {
    const [rows] = await db.execute(`SELECT cep, logradouro, complemento, bairro, cidade, estado, regiao
      FROM ceps_cache WHERE cep = ? AND consultado_em >= DATE_SUB(NOW(), INTERVAL 30 DAY) LIMIT 1`, [cep]);
    if (rows.length) return guardarCache(cep, rows[0]);
  } catch (_) {
    // A consulta externa continua disponível se a tabela de cache ainda não foi migrada.
  }

  if (pending.has(cep)) return pending.get(cep);
  const request = consultarProvedores(cep).then(async endereco => {
    try {
      await db.execute(`INSERT INTO ceps_cache (cep, logradouro, complemento, bairro, cidade, estado, regiao, consultado_em)
        VALUES (?, ?, ?, ?, ?, ?, ?, NOW())
        ON DUPLICATE KEY UPDATE logradouro=VALUES(logradouro), complemento=VALUES(complemento), bairro=VALUES(bairro),
          cidade=VALUES(cidade), estado=VALUES(estado), regiao=VALUES(regiao), consultado_em=NOW()`,
      [endereco.cep, endereco.logradouro || null, endereco.complemento || null, endereco.bairro || null, endereco.cidade, endereco.estado, endereco.regiao]);
    } catch (_) {
      // Cache persistente é otimização; não deve invalidar um endereço consultado com sucesso.
    }
    return endereco;
  }).finally(() => pending.delete(cep));
  pending.set(cep, request);
  return request;
}

module.exports = { consultarCep, normalizarCep };
