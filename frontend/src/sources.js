// Direcionamento para consulta manual. Edite os links aqui se algum site mudar.
// {q} é trocado pelo nome da molécula.
export const SOURCES = [
  { key: "importacao", name: "LogComex", what: "1ª importação de IFA/produto acabado (filtrar NCM + importador)",
    url: "https://www.logcomex.com/", note: "Acesso com login corporativo" },
  { key: "bqv", name: "Plataforma Brasil", what: "Aprovação de BQV no Comitê de Ética (patrocinador + molécula)",
    url: "https://plataformabrasil.saude.gov.br/login.jsf", note: "Buscar pesquisas aprovadas pelo nome da molécula" },
  { key: "submissao", name: "Anvisa · Consultas (processos e filas)", what: "Submissão, posição na fila e situação do processo",
    url: "https://consultas.anvisa.gov.br/#/medicamentos/", note: "Também vale a base interna de fila Anvisa do time" },
  { key: "deferimento", name: "DOU · Busca", what: "Publicação de deferimento/indeferimento",
    url: "https://www.in.gov.br/consulta/-/buscar/dou?q={q}", note: "Pesquisa já preenchida com a molécula" },
  { key: "deferimento", name: "Anvisa · Consulta de registro", what: "Data e situação do registro (categoria, priorização)",
    url: "https://www.gov.br/anvisa/pt-br/sistemas/consulta-a-registro", note: "Medicamentos > nome do princípio ativo" },
  { key: "lancamento", name: "CMED · Lista de preços", what: "Preço publicado (sinal de lançamento próximo)",
    url: "https://www.gov.br/anvisa/pt-br/assuntos/medicamentos/cmed/precos", note: "Baixar a lista mais recente" },
  { key: "lancamento", name: "PMB / IQVIA (Power BI interno)", what: "1º mês com venda = data oficial de lançamento",
    url: "https://app.powerbi.com/", note: "Regra do time: lançamento = 1º mês com venda no PMB" },
  { key: "todos", name: "Cortellis Generics", what: "Pipeline e licenciamentos de concorrentes",
    url: "https://www.cortellis.com/", note: "Acesso com login corporativo" },
  { key: "todos", name: "Dados abertos Anvisa", what: "Base de registros em CSV",
    url: "https://dados.anvisa.gov.br/", note: "" },
];
export const sourceUrl = (s, q) => s.url.replace("{q}", encodeURIComponent(q || ""));
