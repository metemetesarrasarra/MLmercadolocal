const AppError = require("../errors/AppError");
const config = require("../config/env");

const TIMEOUT_MS = 8000;

function decimalCorreios(value) {
  if (typeof value === "number") return value;
  const text = String(value ?? "").trim();
  if (!text) return NaN;
  return Number(text.includes(",") ? text.replace(/\./g, "").replace(",", ".") : text);
}

function listaDeResultados(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.lista)) return data.lista;
  if (Array.isArray(data?.resultado)) return data.resultado;
  return data ? [data] : [];
}

async function requisicao(url, body) {
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.correios.token}`
      },
      body: JSON.stringify(body)
    });
  } catch (_) {
    throw new AppError(503, "CORREIOS_INDISPONIVEL", "Não foi possível consultar os Correios agora. Tente novamente mais tarde.");
  }
  let data;
  try { data = await response.json(); } catch (_) { data = null; }
  if (!response.ok) {
    // Não repassa ao cliente a resposta crua do provedor, que pode conter dados da conta/contrato.
    throw new AppError(503, "CORREIOS_COTACAO_INDISPONIVEL", "Os Correios não conseguiram calcular este envio. Confira o pacote ou tente novamente mais tarde.");
  }
  return listaDeResultados(data);
}

function montarPacote(itens) {
  const semMedidas = itens.find(item => !Number(item.peso_kg) || !Number(item.comprimento_cm) || !Number(item.largura_cm) || !Number(item.altura_cm));
  if (semMedidas) {
    throw new AppError(409, "MEDIDAS_ENVIO_AUSENTES", `A loja precisa informar peso e dimensões de ${semMedidas.nome} para consultar o frete dos Correios.`);
  }
  const pesoGramas = Math.ceil(itens.reduce((sum, item) => sum + Number(item.peso_kg) * Number(item.quantidade), 0) * 1000);
  // Consolida o conteúdo em uma caixa: comprimento acumulado e maior largura/altura.
  const comprimento = itens.reduce((sum, item) => sum + Number(item.comprimento_cm) * Number(item.quantidade), 0);
  const largura = Math.max(...itens.map(item => Number(item.largura_cm)));
  const altura = Math.max(...itens.map(item => Number(item.altura_cm)));
  if (pesoGramas <= 0 || comprimento <= 0 || largura <= 0 || altura <= 0) {
    throw new AppError(409, "MEDIDAS_ENVIO_INVALIDAS", "Confira o peso e as dimensões informados nos anúncios antes de calcular o frete.");
  }
  return { pesoGramas, comprimento: Math.ceil(comprimento), largura: Math.ceil(largura), altura: Math.ceil(altura) };
}

function dataLocal(data) {
  if (!data) return "";
  const dia = String(data).match(/^(\d{4})-(\d{2})-(\d{2})/);
  const parsed = dia ? new Date(Date.UTC(Number(dia[1]), Number(dia[2]) - 1, Number(dia[3]), 12)) : new Date(data);
  return Number.isNaN(parsed.getTime()) ? "" : new Intl.DateTimeFormat("pt-BR", { dateStyle: "long", timeZone: "America/Rio_Branco" }).format(parsed);
}

async function cotarCorreios({ cepOrigem, cepDestino, itens }) {
  if (!config.correios.token) {
    throw new AppError(503, "CORREIOS_NAO_CONFIGURADOS", "A cotação oficial dos Correios ainda não está configurada neste servidor.");
  }
  const pacote = montarPacote(itens);
  const servicos = [
    { codigo: config.correios.pacCode, modalidade: "PADRAO", nome: "PAC · Correios" },
    { codigo: config.correios.sedexCode, modalidade: "EXPRESSO", nome: "SEDEX · Correios" }
  ];
  const parametros = servicos.map((servico, index) => ({
    coProduto: servico.codigo,
    nuRequisicao: String(index + 1).padStart(4, "0"),
    ...(config.correios.contract ? { nuContrato: config.correios.contract } : {}),
    ...(config.correios.dr ? { nuDR: Number(config.correios.dr) } : {}),
    cepOrigem,
    cepDestino,
    psObjeto: String(pacote.pesoGramas),
    tpObjeto: "2",
    comprimento: String(pacote.comprimento),
    largura: String(pacote.largura),
    altura: String(pacote.altura)
  }));
  const [precos, prazos] = await Promise.all([
    requisicao(`${config.correios.baseUrl}/preco/v3/v1/nacional`, { idLote: "marketplace", parametrosProduto: parametros }),
    requisicao(`${config.correios.baseUrl}/prazo/v3/v1/nacional`, {
      idLote: "marketplace",
      parametrosPrazo: servicos.map((servico, index) => ({
        coProduto: servico.codigo,
        nuRequisicao: String(index + 1).padStart(4, "0"),
        cepOrigem,
        cepDestino,
        dataPostagem: new Date().toISOString().slice(0, 10)
      }))
    })
  ]);
  const priceByCode = new Map(precos.map(item => [String(item.coProduto), item]));
  const daysByCode = new Map(prazos.map(item => [String(item.coProduto), item]));
  const options = servicos.flatMap(servico => {
    const price = priceByCode.get(servico.codigo);
    const delivery = daysByCode.get(servico.codigo);
    const amount = decimalCorreios(price?.pcFinal);
    const days = Number(delivery?.prazoEntrega);
    if (!price || price.txErro || !delivery || delivery.txErro || !Number.isFinite(amount) || amount < 0 || !Number.isInteger(days) || days < 0) return [];
    return [{
      modalidade: servico.modalidade,
      nome: servico.nome,
      valorFrete: amount.toFixed(2),
      prazoTexto: `${days} ${days === 1 ? "dia corrido" : "dias corridos"}`,
      dataEntrega: dataLocal(delivery.dataMaxima),
      prazoMinDiasUteis: days,
      prazoMaxDiasUteis: days,
      dataMinima: dataLocal(delivery.dataMaxima),
      dataMaxima: dataLocal(delivery.dataMaxima),
      origemCotacao: "CORREIOS"
    }];
  });
  if (!options.length) throw new AppError(422, "TRECHO_SEM_SERVICO", "Não há serviço dos Correios disponível para este trecho e pacote.");
  return options;
}

module.exports = { cotarCorreios };
