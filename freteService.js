const UFS_POR_REGIAO = {
  AC: "NORTE", AP: "NORTE", AM: "NORTE", PA: "NORTE", RO: "NORTE", RR: "NORTE", TO: "NORTE",
  AL: "NORDESTE", BA: "NORDESTE", CE: "NORDESTE", MA: "NORDESTE", PB: "NORDESTE", PE: "NORDESTE", PI: "NORDESTE", RN: "NORDESTE", SE: "NORDESTE",
  DF: "CENTRO_OESTE", GO: "CENTRO_OESTE", MT: "CENTRO_OESTE", MS: "CENTRO_OESTE",
  ES: "SUDESTE", MG: "SUDESTE", RJ: "SUDESTE", SP: "SUDESTE",
  PR: "SUL", RS: "SUL", SC: "SUL"
};

function adicionarDiasUteis(inicio, dias) {
  const data = new Date(inicio);
  let adicionados = 0;
  while (adicionados < dias) {
    data.setDate(data.getDate() + 1);
    if (data.getDay() !== 0 && data.getDay() !== 6) adicionados += 1;
  }
  return data;
}

function formatarData(data) {
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "long", timeZone: "America/Sao_Paulo" }).format(data);
}

function prazoEntre(origem, destino) {
  const mesmaCidade = origem.estado === destino.estado && origem.cidade.localeCompare(destino.cidade, "pt-BR", { sensitivity: "base" }) === 0;
  const mesmaUf = origem.estado === destino.estado;
  const regiaoOrigem = UFS_POR_REGIAO[origem.estado];
  const regiaoDestino = UFS_POR_REGIAO[destino.estado];
  const mesmaRegiao = regiaoOrigem && regiaoOrigem === regiaoDestino;
  const longaDistancia = (regiaoOrigem === "NORTE" && ["SUL", "SUDESTE"].includes(regiaoDestino)) || (regiaoDestino === "NORTE" && ["SUL", "SUDESTE"].includes(regiaoOrigem));

  if (mesmaCidade) return { padrao: [1, 2], expresso: [1, 1], basePadrao: 1200, baseExpresso: 1900 };
  if (mesmaUf) return { padrao: [2, 4], expresso: [1, 2], basePadrao: 1800, baseExpresso: 2900 };
  if (mesmaRegiao) return { padrao: [4, 6], expresso: [2, 4], basePadrao: 2600, baseExpresso: 4200 };
  if (longaDistancia) return { padrao: [12, 18], expresso: [5, 8], basePadrao: 5200, baseExpresso: 8400 };
  return { padrao: [8, 14], expresso: [4, 8], basePadrao: 3900, baseExpresso: 6400 };
}

function calcularOpcoes(origem, destino, quantidade) {
  const regra = prazoEntre(origem, destino);
  const hoje = new Date();
  const adicionaisCentavos = Math.max(0, quantidade - 1) * 450;
  const montar = (modalidade, faixa, base) => {
    const [minDias, maxDias] = faixa;
    return {
      modalidade,
      nome: modalidade === "PADRAO" ? "Entrega Padrão" : "Entrega Expressa",
      valorFrete: ((base + adicionaisCentavos) / 100).toFixed(2),
      prazoMinDiasUteis: minDias,
      prazoMaxDiasUteis: maxDias,
      dataMinima: formatarData(adicionarDiasUteis(hoje, minDias)),
      dataMaxima: formatarData(adicionarDiasUteis(hoje, maxDias))
    };
  };
  return [montar("PADRAO", regra.padrao, regra.basePadrao), montar("EXPRESSO", regra.expresso, regra.baseExpresso)];
}

function cents(value) {
  const text = String(value ?? "0");
  const match = text.match(/^(-?\d+)(?:\.(\d{1,2}))?$/);
  if (!match) throw new Error("Valor monetário inválido no banco.");
  return Number(match[1]) * 100 + Number((match[2] || "").padEnd(2, "0")) * (Number(match[1]) < 0 ? -1 : 1);
}

function dinheiro(centavos) {
  return (centavos / 100).toFixed(2);
}

module.exports = { calcularOpcoes, cents, dinheiro };
