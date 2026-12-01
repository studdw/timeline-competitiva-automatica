import React, { useEffect, useState, useCallback, useMemo } from "react";
import { api, download, setToken, hasToken, setLogoutHandler, warmUp } from "./api.js";
import { SOURCES, sourceUrl } from "./sources.js";
import { transition } from "./transitions.js";

const EV_LABEL = { importacao: "1ª Importação", bqv: "BQV", submissao: "Submissão", deferimento: "Deferimento",
  lancamento: "Lançamento", lancamento_min: "Lançamento (mínimo)", indeferimento: "Indeferimento" };
const fmt = (iso) => (iso ? iso.split("-").reverse().join("/") : "-");
const MESES = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
const mlabel = (iso) => `${MESES[Number(iso.slice(5, 7)) - 1]}/${iso.slice(2, 4)}`;
const can = (user, ...roles) => user && roles.includes(user.role);
const initials = (name = "") => name.split(" ").filter(Boolean).slice(0, 2).map((p) => p[0]).join("").toUpperCase();

/* ================= Textos de ajuda (edite aqui se quiser mudar as explicações) ================= */
const H = {
  grupo: "Atual = concorrentes já em andamento (aparecem no topo do slide). Próximos = possíveis entrantes futuros (aparecem no bloco cinza, no fim do slide).",
  prioridade: "Tipo de análise na Anvisa. Ordinária: o sistema estima o deferimento 24 meses após a submissão. Prioritária: 18 meses.",
  tipo: "Categoria regulatória do produto. Usada para escolher a base de comparação quando a empresa tem poucos casos no histórico.",
  rotulo: "Texto da etiqueta vertical à esquerda da linha no PPT (ex.: 1º Genérico, Similar priorizado). Se vazio, usa o tipo.",
  apresentacoes: "Texto que aparece embaixo do nome da empresa no PPT (ex.: 0,5mg, 1mg, 2mg e 3mg).",
  marca: "Nome comercial. No PPT aparece como MARCA (EMPRESA).",
  ordem: "Posição da linha dentro do grupo no slide: número menor fica mais acima.",
  libbs: "Destaca a linha em verde no site e no slide. Linhas Libbs ficam entre o grupo Atual e o grupo Próximos.",
  ativo: "Desmarque para tirar o produto do PPT sem apagar os dados.",
  status: "Real = data comprovada (não pode estar no futuro). Estimado = previsão; aparece como círculo vazado no PPT.",
  fonte: "De onde a data foi tirada. Ajuda quem for conferir depois.",
  evidencia: "Link (https) do documento, print ou consulta que comprova a data.",
  calculado: "Data que o sistema estimou sozinho porque não foi cadastrada.",
  base: "Conjunto de lançamentos do Histórico usado para estimar o tempo entre deferimento e lançamento deste concorrente.",
  n: "Quantidade de lançamentos usados no cálculo. Quanto maior, mais confiável.",
  min: "Menor tempo (em meses) entre registro e lançamento: o caso mais rápido.",
  media: "Tempo médio (em meses) entre registro e lançamento.",
  mediana: "Valor do meio quando os tempos são colocados em ordem. É menos afetado por casos muito rápidos ou muito lentos.",
  max: "Maior tempo (em meses) entre registro e lançamento: o caso mais lento.",
  melhor: "Produto que lançou mais rápido dentro do grupo.",
  confirmado: "Parte dos casos com data de lançamento conferida (ex.: 1º mês de venda no PMB).",
  incluir: "Desmarque para deixar o caso fora das médias (ex.: registro muito antigo ou caso fora do padrão).",
  meses: "(data de lançamento − data de registro) ÷ 30 dias, igual à planilha.",
  registro: "Data do deferimento/registro publicado pela Anvisa.",
  comercializacao: "Primeiro mês em que o produto aparece vendendo (ex.: PMB/IQVIA).",
  apelidos: "Outros nomes da mesma empresa, separados por ponto e vírgula. Quando alguém digita um apelido, o sistema converte para o nome oficial.",
  incluirInativos: "Inclui no PPT os produtos marcados como inativos ou indeferidos.",
  impSub: "Tempo entre a 1ª importação e a submissão do registro.",
  subDef: "Tempo entre a submissão e o deferimento (real ou estimado).",
  tempoMin: "Data de deferimento + o menor tempo da base. Cenário mais rápido de lançamento.",
  tempoMed: "Data de deferimento + o tempo médio da base. Cenário mais provável de lançamento.",
  defLan: "Tempo real entre deferimento e lançamento (quando as duas datas foram cadastradas).",
  autoEstimate: "Se marcado, o sistema completa o que faltar: deferimento (submissão + 24 ou 18 meses) e lançamento mínimo/médio (pela base do Histórico). O que você digitar sempre vale mais.",
  premissas: "Adiciona ao final do PPT um slide com a tabela de premissas de cada linha.",
  areaManual: "Usada só quando o cálculo automático está ligado, para escolher a base de comparação.",
  mesAno: "Escolha mês e ano. Se o campo aparecer como texto, digite no formato AAAA-MM (ex.: 2026-03).",
  estimadoManual: "Marque se a data é uma previsão. Ela aparece como círculo vazado no PPT.",
  lanMin: "Opcional. Cenário mais rápido de lançamento; desenha o colchete azul de tempo mínimo no PPT.",
};

/* ================= Componentes de ajuda ================= */
const Tip = ({ text }) => <span className="tip" title={text} aria-label={text} role="img" tabIndex={0}>?</span>;
const L = ({ t, tip, hint, children, className }) => (
  <label className={className}><span className="lbl">{t}{tip && <Tip text={tip} />}</span>{children}{hint && <small className="hint">{hint}</small>}</label>);
function Intro({ title, children, steps }) {
  return (
    <section className="intro" aria-label={`Sobre: ${title}`}>
      <span className="intro-icon" aria-hidden="true">i</span>
      <div><b>{title}</b><p>{children}</p>
        {steps && <ol>{steps.map((s, i) => <li key={i}>{s}</li>)}</ol>}</div>
    </section>);
}
function Legend({ items, title = "O que significa cada item" }) {
  return (
    <details className="legend"><summary>{title}</summary>
      <dl>{items.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></details>);
}

/* ================= Utilitários ================= */
function useAsync() {
  const [err, setErr] = useState(""); const [ok, setOk] = useState(""); const [busy, setBusy] = useState(false);
  const run = useCallback(async (fn, okMsg) => {
    setErr(""); setOk(""); setBusy(true);
    try { const r = await fn(); if (okMsg) setOk(okMsg); return r; }
    catch (e) { setErr(e.message); } finally { setBusy(false); }
  }, []);
  return { err, ok, busy, run, setErr };
}
const Msg = ({ err, ok }) => (<>{err && <div className="msg err" role="alert">{err}</div>}{ok && <div className="msg ok" role="status">{ok}</div>}</>);
const Sel = ({ value, onChange, options, ...p }) => (
  <select value={value} onChange={(e) => onChange(e.target.value)} {...p}>
    {options.map((o) => (typeof o === "string" ? <option key={o} value={o}>{EV_LABEL[o] || o}</option> : <option key={o.v} value={o.v}>{o.l}</option>))}
  </select>);
const Skeleton = ({ rows = 3 }) => (
  <div className="skeleton" aria-busy="true" aria-label="Carregando"><div className="sk sm" />{Array.from({ length: rows }, (_, i) => <div key={i} className="sk" />)}</div>);

function Logo() {
  const [ok, setOk] = useState(true);
  return ok ? <img src="/logo-libbs.svg" alt="Libbs" className="logo" onError={() => setOk(false)} />
    : <span className="logo-text" aria-label="Libbs">libbs</span>;
}

/* ================= Login ================= */
function Login({ onLogin }) {
  const [email, setEmail] = useState(""); const [password, setPassword] = useState("");
  const a = useAsync();
  useEffect(() => { warmUp(); }, []);
  const submit = (e) => { e.preventDefault(); a.run(async () => {
    const r = await api("/api/auth/login", { method: "POST", body: { email, password } });
    setToken(r.token); onLogin(r.user);
  }); };
  return (
    <div className="login">
      <form onSubmit={submit} className="card">
        <div className="brand"><Logo /></div>
        <h1>Timeline Competitiva</h1>
        <p className="muted" style={{ margin: 0 }}>Monte e acompanhe a linha do tempo dos concorrentes (importação, BQV, submissão, deferimento e lançamento) e gere o PowerPoint automaticamente.</p>
        <label>E-mail<input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
        <label>Senha<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
        <button disabled={a.busy}>{a.busy ? "Entrando..." : "Entrar"}</button>
        <small className="hint">O primeiro acesso do dia pode levar até 1 minuto (o servidor está "acordando").</small>
        <Msg err={a.err} />
      </form>
    </div>);
}

/* ================= Timelines (moléculas cadastradas) ================= */
function EventForm({ meta, initial, onSave, onCancel }) {
  const [f, setF] = useState(initial || { event_type: "importacao", date: "", status: "Real", source: "LogComex", evidence_url: "", notes: "" });
  const set = (k) => (v) => setF({ ...f, [k]: v });
  return (
    <form className="grid-form" onSubmit={(e) => { e.preventDefault(); onSave(f); }}>
      <L t="Etapa"><Sel value={f.event_type} onChange={set("event_type")} options={meta.eventos} /></L>
      <L t="Data"><input type="date" value={f.date} min="2000-01-01" max="2040-12-31" onChange={(e) => set("date")(e.target.value)} required /></L>
      <L t="Status" tip={H.status}><Sel value={f.status} onChange={set("status")} options={meta.status} /></L>
      <L t="Fonte" tip={H.fonte}><Sel value={f.source} onChange={set("source")} options={meta.fontes} /></L>
      <L t="Link de evidência" tip={H.evidencia}><input placeholder="https://..." value={f.evidence_url} onChange={(e) => set("evidence_url")(e.target.value)} /></L>
      <L t="Observação"><input value={f.notes} maxLength={1000} onChange={(e) => set("notes")(e.target.value)} /></L>
      <div className="actions"><button>Salvar</button>{onCancel && <button type="button" className="ghost" onClick={onCancel}>Cancelar</button>}</div>
    </form>);
}

function ProductForm({ meta, companies, initial, onSave, onCancel }) {
  const [f, setF] = useState(initial || { company: companies[0]?.name || "", brand: "", product_type: "Genérico", priority: "Ordinária",
    label: "", presentations: "", grp: "Atual", is_libbs: false, active: true, sort_order: 0, notes: "" });
  const set = (k) => (v) => setF({ ...f, [k]: v });
  return (
    <form className="grid-form" onSubmit={(e) => { e.preventDefault(); onSave({ ...f, sort_order: Number(f.sort_order) || 0 }); }}>
      <L t="Empresa" hint="Não achou? Cadastre na aba Empresas."><Sel value={f.company} onChange={set("company")} options={companies.map((c) => c.name)} /></L>
      <L t="Marca (opcional)" tip={H.marca}><input value={f.brand} maxLength={80} onChange={(e) => set("brand")(e.target.value)} /></L>
      <L t="Tipo" tip={H.tipo}><Sel value={f.product_type} onChange={set("product_type")} options={meta.tipos} /></L>
      <L t="Prioridade Anvisa" tip={H.prioridade}><Sel value={f.priority} onChange={set("priority")} options={meta.prioridades} /></L>
      <L t="Rótulo no slide" tip={H.rotulo}><input placeholder="ex.: 1º Genérico" value={f.label} maxLength={40} onChange={(e) => set("label")(e.target.value)} /></L>
      <L t="Apresentações" tip={H.apresentacoes}><input placeholder="0,5mg, 1mg..." value={f.presentations} maxLength={160} onChange={(e) => set("presentations")(e.target.value)} /></L>
      <L t="Grupo" tip={H.grupo}><Sel value={f.grp} onChange={set("grp")} options={meta.grupos} /></L>
      <L t="Ordem no slide" tip={H.ordem}><input type="number" min="0" max="999" value={f.sort_order} onChange={(e) => set("sort_order")(e.target.value)} /></L>
      <label className="check"><input type="checkbox" checked={f.is_libbs} onChange={(e) => set("is_libbs")(e.target.checked)} />Produto Libbs <Tip text={H.libbs} /></label>
      <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => set("active")(e.target.checked)} />Ativo (aparece no PPT) <Tip text={H.ativo} /></label>
      <div className="actions"><button>Salvar produto</button>{onCancel && <button type="button" className="ghost" onClick={onCancel}>Cancelar</button>}</div>
    </form>);
}

function ProductCard({ p, meta, companies, user, reload, a }) {
  const [adding, setAdding] = useState(false); const [editEv, setEditEv] = useState(null); const [editP, setEditP] = useState(false);
  const pr = p.product; const b = p.benchmark; const it = p.intervals; const editor = can(user, "admin", "editor");
  const save = (fn, okMsg) => a.run(async () => { await fn(); await reload(); }, okMsg);
  return (
    <div className={`card product ${pr.is_libbs ? "libbs" : ""} ${!pr.active || p.indeferido ? "inactive" : ""}`}>
      <div className="product-head">
        <div><h3>{pr.brand ? `${pr.brand} (${pr.company})` : pr.company}</h3>
          <span className="pill" title={H.tipo}>{pr.product_type}</span><span className="pill" title={H.prioridade}>{pr.priority}</span>
          <span className="pill" title={H.grupo}>{pr.grp}</span>{pr.label && <span className="pill dark" title={H.rotulo}>{pr.label}</span>}
          {p.indeferido && <span className="pill red">Indeferido</span>}
          <div className="muted small">{pr.presentations}</div></div>
        {editor && <div className="actions">
          <button className="ghost" onClick={() => setEditP(!editP)}>Editar</button>
          <button className="ghost danger" onClick={() => confirm("Excluir produto e todos os eventos?") && save(() => api(`/api/products/${pr.id}`, { method: "DELETE" }), "Produto excluído")}>Excluir</button>
        </div>}
      </div>
      {editP && <ProductForm meta={meta} companies={companies} initial={{ ...pr, is_libbs: !!pr.is_libbs, active: !!pr.active }}
        onCancel={() => setEditP(false)} onSave={(f) => save(async () => { await api(`/api/products/${pr.id}`, { method: "PUT", body: f }); setEditP(false); }, "Produto atualizado")} />}

      <div className="timeline-mini">
        {p.points.map((pt, i) => (
          <div key={i} className={`pt ev-${pt.type} ${pt.status === "Estimado" ? "est" : ""}`} title={pt.origin === "cadastro" ? `Fonte: ${pt.source}` : `Calculado: ${pt.origin}`}>
            <span className="dot" /><b>{EV_LABEL[pt.type]}</b><span>{fmt(pt.date)}</span><small>{pt.status}{pt.origin !== "cadastro" ? " · calculado" : ""}</small>
          </div>))}
      </div>
      <div className="kpis">
        {"importacao_submissao_meses" in it && <span>Importação → Submissão: <b>{(it.importacao_submissao_meses / 12).toFixed(1).replace(".", ",")} anos</b><Tip text={H.impSub} /></span>}
        {"submissao_deferimento_meses" in it && <span>Submissão → Deferimento: <b>{it.submissao_deferimento_meses} m</b><Tip text={H.subDef} /></span>}
        {"tempo_minimo_meses" in it && <span className="min">Tempo mínimo: <b>{it.tempo_minimo_meses} m</b><Tip text={H.tempoMin} /></span>}
        {"tempo_medio_meses" in it && <span className="mean">Tempo médio: <b>{it.tempo_medio_meses} m</b><Tip text={H.tempoMed} /></span>}
        {"deferimento_lancamento_real_meses" in it && <span>Deferimento → Lançamento: <b>{it.deferimento_lancamento_real_meses} m</b><Tip text={H.defLan} /></span>}
        {b && <span className="muted">Base: {b.basis} (n={b.n}, melhor: {b.best})<Tip text={`${H.base} n = ${H.n}`} /></span>}
      </div>

      <details>
        <summary>Datas cadastradas ({p.events.length})</summary>
        <table><thead><tr><th>Etapa</th><th>Data</th><th>Status <Tip text={H.status} /></th><th>Fonte <Tip text={H.fonte} /></th><th>Evidência <Tip text={H.evidencia} /></th><th>Obs.</th><th>Por</th>{editor && <th />}</tr></thead>
          <tbody>{p.events.map((e) => editEv === e.id ? (
            <tr key={e.id}><td colSpan={8}><EventForm meta={meta} initial={e} onCancel={() => setEditEv(null)}
              onSave={(f) => save(async () => { await api(`/api/events/${e.id}`, { method: "PUT", body: f }); setEditEv(null); }, "Data atualizada")} /></td></tr>
          ) : (
            <tr key={e.id}><td>{EV_LABEL[e.event_type]}</td><td>{fmt(e.date)}</td><td>{e.status}</td><td>{e.source}</td>
              <td>{e.evidence_url ? <a href={e.evidence_url} target="_blank" rel="noopener noreferrer">abrir</a> : "-"}</td>
              <td className="small">{e.notes}</td><td className="small muted">{e.created_by}</td>
              {editor && <td className="nowrap"><button className="link" onClick={() => setEditEv(e.id)}>editar</button>
                <button className="link danger" onClick={() => confirm("Excluir esta data?") && save(() => api(`/api/events/${e.id}`, { method: "DELETE" }), "Data excluída")}>excluir</button></td>}
            </tr>))}</tbody></table>
        {editor && (adding
          ? <div className="card"><EventForm meta={meta} onCancel={() => setAdding(false)} onSave={(f) => save(async () => { await api(`/api/products/${pr.id}/events`, { method: "POST", body: f }); setAdding(false); }, "Data adicionada")} /></div>
          : <button className="ghost" onClick={() => setAdding(true)}>+ Adicionar data</button>)}
      </details>
    </div>);
}

function MoleculeView({ id, meta, companies, user, onBack }) {
  const [t, setT] = useState(null); const [addP, setAddP] = useState(false); const [inactive, setInactive] = useState(false);
  const a = useAsync();
  const reload = useCallback(() => api(`/api/molecules/${id}/timeline`).then(setT), [id]);
  useEffect(() => { a.run(reload); }, [reload]);
  if (!t) return <><Msg err={a.err} /><Skeleton rows={4} /></>;
  const m = t.molecule;
  return (
    <div className="page">
      <button className="back" onClick={onBack}>← Todas as moléculas</button>
      <div className="title-row"><h2>{m.name} <span className="pill">{m.area}</span></h2>
        <div className="actions">
          <label className="check"><input type="checkbox" checked={inactive} onChange={(e) => setInactive(e.target.checked)} />Incluir inativos/indeferidos <Tip text={H.incluirInativos} /></label>
          <button disabled={a.busy} onClick={() => a.run(() => download(`/api/molecules/${id}/ppt?include_inactive=${inactive}`, `Timeline_${m.name}.pptx`), "PPT gerado")}>⬇ Gerar PowerPoint</button>
        </div></div>
      <Intro title="Como ler esta tela">
        Cada cartão é uma linha do slide. As caixinhas coloridas mostram as etapas em ordem; borda cheia = data real, círculo vazado = estimado.
        Datas marcadas como "calculado" foram estimadas pelo sistema. Clique em "Datas cadastradas" para ver, corrigir ou adicionar datas.
      </Intro>
      <Legend items={[
        ["Importação → Submissão", H.impSub], ["Submissão → Deferimento", H.subDef], ["Tempo mínimo", H.tempoMin],
        ["Tempo médio", H.tempoMed], ["Base", H.base], ["n", H.n], ["Melhor", H.melhor], ["Calculado", H.calculado],
        ["Real / Estimado", H.status]]} />
      <Msg err={a.err} ok={a.ok} />
      <div className="card sources-inline"><b>Consultar fontes:</b>
        {SOURCES.map((s, i) => <a key={i} href={sourceUrl(s, m.name)} target="_blank" rel="noopener noreferrer" title={s.what}>{s.name}</a>)}</div>
      {t.products.map((p) => <ProductCard key={p.product.id} p={p} meta={meta} companies={companies} user={user} reload={reload} a={a} />)}
      {can(user, "admin", "editor") && (addP
        ? <div className="card"><h3>Novo produto/concorrente</h3><ProductForm meta={meta} companies={companies} onCancel={() => setAddP(false)}
            onSave={(f) => a.run(async () => { await api(`/api/molecules/${id}/products`, { method: "POST", body: f }); setAddP(false); await reload(); }, "Produto criado")} /></div>
        : <button onClick={() => setAddP(true)}>+ Adicionar produto/concorrente</button>)}
    </div>);
}

function Molecules({ meta, companies, user }) {
  const [list, setList] = useState(null); const [area, setArea] = useState(""); const [sel, setSel] = useState(null);
  const [f, setF] = useState({ name: "", area: "SNC", notes: "" }); const a = useAsync();
  const load = useCallback(() => api(`/api/molecules${area ? `?area=${encodeURIComponent(area)}` : ""}`).then(setList), [area]);
  useEffect(() => { a.run(load); }, [load]);
  const open = async (id) => { await api(`/api/molecules/${id}/timeline`).catch(() => {}); transition(() => setSel(id), "forward"); };
  if (sel) return <MoleculeView id={sel} meta={meta} companies={companies} user={user} onBack={() => transition(() => setSel(null), "back")} />;
  return (
    <div className="page">
      <div className="title-row"><h2>Timelines por molécula</h2>
        <Sel value={area} onChange={setArea} aria-label="Filtrar área" options={[{ v: "", l: "Todas as áreas" }, ...meta.areas.map((x) => ({ v: x, l: x }))]} /></div>
      <Intro title="O que é esta página" steps={[
        "Crie a molécula (ex.: Brexpiprazol) e escolha a área.",
        "Abra a molécula e adicione cada concorrente (empresa, tipo, grupo).",
        "Em cada concorrente, cadastre só as datas que você tem, com fonte e link.",
        "O sistema calcula o que falta e gera o PowerPoint no botão ⬇ Gerar PowerPoint."]}>
        Aqui ficam as timelines salvas no banco, que toda a equipe enxerga e atualiza. Para montar um slide rápido sem salvar nada, use a aba Crie Manualmente.
      </Intro>
      <Msg err={a.err} ok={a.ok} />
      {!list ? <Skeleton rows={2} /> : <div className="tiles">{list.map((m) => (
        <button key={m.id} className="tile" onMouseEnter={() => api(`/api/molecules/${m.id}/timeline`).catch(() => {})}
          onClick={() => open(m.id)}><span className="pill">{m.area}</span><b>{m.name}</b><span className="arrow">Abrir timeline →</span></button>))}
        {!list.length && <p className="muted">Nenhuma molécula cadastrada.</p>}</div>}
      {can(user, "admin", "editor") && <form className="card grid-form" onSubmit={(e) => { e.preventDefault(); a.run(async () => { await api("/api/molecules", { method: "POST", body: f }); setF({ ...f, name: "", notes: "" }); await load(); }, "Molécula criada"); }}>
        <L t="Nova molécula"><input placeholder="Nome" value={f.name} maxLength={80} onChange={(e) => setF({ ...f, name: e.target.value })} required /></L>
        <L t="Área" hint="Define qual histórico é usado nas estimativas."><Sel value={f.area} onChange={(v) => setF({ ...f, area: v })} options={meta.areas} /></L>
        <L t="Observações"><input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></L>
        <div className="actions"><button>Criar</button></div></form>}
    </div>);
}

/* ================= Crie Manualmente ================= */
const MANUAL_EVENTS = [["importacao", "1ª Importação"], ["bqv", "BQV"], ["submissao", "Submissão"],
  ["deferimento", "Deferimento"], ["lancamento_min", "Lançamento mínimo"], ["lancamento", "Lançamento"]];
const newRow = () => ({ key: `${Date.now()}-${Math.random()}`, company: "", brand: "", product_type: "Genérico", priority: "Ordinária",
  label: "", presentations: "", grp: "Atual", is_libbs: false, dates: {} });
const blankManual = () => ({ title: "", area: "SNC", auto_estimate: false, include_premissas: true, rows: [newRow()] });
let manualDraft = null; // rascunho fica na memória enquanto a aba do navegador estiver aberta (não é salvo em lugar nenhum)

function toPayload(f) {
  return { title: f.title.trim(), area: f.area, auto_estimate: f.auto_estimate, include_premissas: f.include_premissas,
    rows: f.rows.filter((r) => r.company.trim()).map(({ key, dates, ...r }) => ({ ...r,
      dates: Object.fromEntries(Object.entries(dates).filter(([, v]) => v.date)) })) };
}

function ManualPreview({ data }) {
  const pts = data.products.flatMap((p) => p.points.map((x) => x.date));
  if (!pts.length) return null;
  const y0 = Number(pts.reduce((a, b) => (a < b ? a : b)).slice(0, 4)); const y1 = Number(pts.reduce((a, b) => (a > b ? a : b)).slice(0, 4));
  const start = Date.UTC(y0, 0, 1); const span = Date.UTC(y1 + 1, 0, 1) - start;
  const X = (iso) => ((Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - start) / span) * 100;
  const years = Array.from({ length: y1 - y0 + 1 }, (_, i) => y0 + i);
  let shownNext = false;
  return (
    <div className="mp" aria-label="Prévia da timeline">
      <div className="mp-row mp-head"><span /><div className="mp-axis">{years.map((y) => (
        <span key={y} className="mp-year" style={{ left: `${X(`${y}-01-01`)}%`, width: `${100 / years.length}%` }}>{y}</span>))}</div></div>
      {data.products.map((p) => {
        const pr = p.product; const isNext = pr.grp === "Próximos" && !pr.is_libbs;
        const sep = isNext && !shownNext ? (shownNext = true) : false;
        const pre = p.points.filter((x) => ["importacao", "bqv", "submissao"].includes(x.type));
        const post = p.points.filter((x) => ["deferimento", "lancamento_min", "lancamento"].includes(x.type));
        let last = -99, alt = 0;
        return (
          <React.Fragment key={pr.id}>
            {sep && <div className="mp-group">Próximos possíveis concorrentes</div>}
            <div className={`mp-row ${pr.is_libbs ? "libbs" : ""} ${isNext ? "next" : ""}`}>
              <div className="mp-name"><b>{pr.brand ? `${pr.brand} (${pr.company})` : pr.company}</b><small>{pr.label || pr.product_type}</small></div>
              <div className="mp-track">
                {[pre, post].map((seg, i) => seg.length >= 2 && <span key={i} className="mp-line" style={{ left: `${X(seg[0].date)}%`, width: `${X(seg[seg.length - 1].date) - X(seg[0].date)}%` }} />)}
                {p.points.map((pt, i) => {
                  const x = X(pt.date); alt = x - last < 5 ? 1 - alt : 0; last = x;
                  return (<React.Fragment key={i}>
                    <span className={`mp-dot ev-${pt.type} ${pt.status === "Estimado" ? "est" : ""}`} style={{ left: `${x}%` }}
                      title={`${EV_LABEL[pt.type]}: ${fmt(pt.date)} (${pt.status}${pt.origin !== "cadastro" ? ", calculado" : ""})`} />
                    <span className="mp-lab" style={{ left: `${x}%`, top: alt ? 34 : 22 }}>{mlabel(pt.date)}</span>
                  </React.Fragment>);
                })}
              </div>
            </div>
          </React.Fragment>);
      })}
      <div className="mp-legend">{["importacao", "bqv", "submissao", "deferimento", "lancamento"].map((k) => (
        <span key={k}><i className={`mp-dot static ev-${k}`} />{EV_LABEL[k]}</span>))}
        <span><i className="mp-dot static est ev-lancamento" />Estimado</span></div>
    </div>);
}

function ManualRowEditor({ r, i, total, meta, companies, update, move, dup, remove }) {
  const set = (k) => (v) => update({ ...r, [k]: v });
  const setDate = (k, patch) => update({ ...r, dates: { ...r.dates, [k]: { date: "", estimated: false, ...r.dates[k], ...patch } } });
  return (
    <div className={`card mrow ${r.is_libbs ? "libbs" : ""}`}>
      <div className="mrow-head"><b>Linha {i + 1}{r.company ? ` · ${r.company}` : ""}</b>
        <div className="actions">
          <button type="button" className="ghost icon" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Mover para cima" title="Mover para cima">↑</button>
          <button type="button" className="ghost icon" disabled={i === total - 1} onClick={() => move(i, 1)} aria-label="Mover para baixo" title="Mover para baixo">↓</button>
          <button type="button" className="ghost" onClick={() => dup(i)}>Duplicar</button>
          <button type="button" className="ghost danger" disabled={total === 1} onClick={() => remove(i)}>Remover</button>
        </div></div>
      <div className="grid-form">
        <L t="Empresa *" hint="Pode digitar livremente ou escolher da lista."><input list="tc-companies" value={r.company} maxLength={80} onChange={(e) => set("company")(e.target.value)} placeholder="ex.: EMS" /></L>
        <L t="Marca" tip={H.marca}><input value={r.brand} maxLength={80} onChange={(e) => set("brand")(e.target.value)} /></L>
        <L t="Rótulo lateral" tip={H.rotulo}><input value={r.label} maxLength={40} onChange={(e) => set("label")(e.target.value)} placeholder="ex.: 1º Genérico" /></L>
        <L t="Apresentações" tip={H.apresentacoes}><input value={r.presentations} maxLength={160} onChange={(e) => set("presentations")(e.target.value)} placeholder="ex.: 0,5mg e 1mg" /></L>
        <L t="Tipo" tip={H.tipo}><Sel value={r.product_type} onChange={set("product_type")} options={meta.tipos} /></L>
        <L t="Prioridade Anvisa" tip={H.prioridade}><Sel value={r.priority} onChange={set("priority")} options={meta.prioridades} /></L>
        <L t="Grupo" tip={H.grupo}><Sel value={r.grp} onChange={set("grp")} options={meta.grupos} /></L>
        <label className="check"><input type="checkbox" checked={r.is_libbs} onChange={(e) => set("is_libbs")(e.target.checked)} />Linha da Libbs <Tip text={H.libbs} /></label>
      </div>
      <p className="small muted dates-title">Datas da linha (preencha só as que tiver) <Tip text={H.mesAno} /></p>
      <div className="dates-grid">
        {MANUAL_EVENTS.map(([k, lab]) => {
          const v = r.dates[k] || { date: "", estimated: false };
          return (
            <div key={k} className={`date-cell ev-${k} ${v.date ? "filled" : ""}`}>
              <span className="lbl">{lab}{k === "lancamento_min" && <Tip text={H.lanMin} />}</span>
              <input type="month" min="2000-01" max="2040-12" placeholder="AAAA-MM" pattern="\d{4}-\d{2}" value={v.date}
                onChange={(e) => setDate(k, { date: e.target.value })} aria-label={`${lab} - mês e ano`} />
              <div className="date-actions">
                <label className="check small"><input type="checkbox" checked={v.estimated} disabled={!v.date} onChange={(e) => setDate(k, { estimated: e.target.checked })} />Estimado</label>
                {v.date && <button type="button" className="link small" onClick={() => setDate(k, { date: "", estimated: false })}>limpar</button>}
              </div>
            </div>);
        })}
      </div>
    </div>);
}

function Manual({ meta, companies }) {
  const [f, setF] = useState(() => manualDraft || blankManual());
  const [preview, setPreview] = useState(null); const [pErr, setPErr] = useState(""); const [loading, setLoading] = useState(false);
  const a = useAsync();
  useEffect(() => { manualDraft = f; }, [f]);
  const payload = useMemo(() => toPayload(f), [f]);
  const ready = payload.title.length >= 2 && payload.rows.length > 0 && payload.rows.some((r) => Object.keys(r.dates).length);
  useEffect(() => {  // prévia automática ~0,7 s depois de parar de digitar
    if (!ready) { setPreview(null); setPErr(""); return; }
    let alive = true;
    const t = setTimeout(async () => {
      setLoading(true);
      try { const r = await api("/api/manual/preview", { method: "POST", body: payload }); if (alive) { setPreview(r); setPErr(""); } }
      catch (e) { if (alive) setPErr(e.message); } finally { if (alive) setLoading(false); }
    }, 700);
    return () => { alive = false; clearTimeout(t); };
  }, [payload, ready]);
  const rows = f.rows;
  const setRows = (rs) => setF({ ...f, rows: rs });
  const update = (i) => (r) => setRows(rows.map((x, j) => (j === i ? r : x)));
  const move = (i, d) => { const rs = [...rows]; [rs[i], rs[i + d]] = [rs[i + d], rs[i]]; setRows(rs); };
  const dup = (i) => { const rs = [...rows]; rs.splice(i + 1, 0, { ...rows[i], key: newRow().key, dates: JSON.parse(JSON.stringify(rows[i].dates)) }); setRows(rs); };
  const remove = (i) => setRows(rows.filter((_, j) => j !== i));
  const gerar = () => a.run(async () => {
    const res = await api("/api/manual/ppt", { method: "POST", body: payload, raw: true });
    const url = URL.createObjectURL(await res.blob());
    const el = document.createElement("a"); el.href = url; el.download = `Timeline_${payload.title || "manual"}.pptx`; el.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, "PowerPoint gerado. Confira a pasta de downloads.");
  return (
    <div className="page">
      <div className="title-row"><h2>Crie Manualmente</h2>
        <div className="actions">
          <button type="button" className="ghost danger" onClick={() => confirm("Apagar tudo o que foi digitado?") && setF(blankManual())}>Limpar tudo</button>
          <button type="button" disabled={!ready || a.busy || !!pErr} onClick={gerar}>{a.busy ? "Gerando..." : "⬇ Gerar PowerPoint"}</button>
        </div></div>
      <Intro title="Monte um slide sem cadastrar nada" steps={[
        "Dê um título (vira o título do slide: Timeline Competitiva — título).",
        "Preencha uma linha para cada empresa/produto que deve aparecer no slide.",
        "Em cada linha, informe mês e ano das etapas que você tiver. Marque \"Estimado\" quando for previsão.",
        "Confira a prévia no fim da página e clique em ⬇ Gerar PowerPoint."]}>
        Ideal para simulações e cenários rápidos. Nada é salvo no banco: o rascunho fica guardado só enquanto esta aba do navegador estiver aberta
        (pode trocar de página à vontade, mas se recarregar o site ele é apagado). Para algo que a equipe vai acompanhar, use a aba Timelines.
      </Intro>
      <Legend title="Regras da ordem no slide e das datas" items={[
        ["Ordem das linhas", "No slide: primeiro o grupo Atual, depois as linhas da Libbs, depois o grupo Próximos. Dentro de cada grupo vale a ordem desta página (use ↑ ↓)."],
        ["Ordem das datas", "1ª importação ≤ submissão ≤ deferimento ≤ lançamento mínimo ≤ lançamento. A BQV deve ficar entre a importação e o deferimento. Se algo estiver fora de ordem, a prévia mostra qual linha corrigir."],
        ["Colchetes do slide", "Cinza: tempo da 1ª importação até a submissão. Azul: deferimento até lançamento mínimo. Roxo: deferimento até lançamento."],
        ["Círculo vazado", H.estimadoManual], ["Limite", "Até 30 linhas; o PPT quebra em vários slides a cada 7 linhas."]]} />
      <Msg err={a.err} ok={a.ok} />
      <div className="card grid-form">
        <L t="Título do slide *" hint="ex.: Brexpiprazol — cenário otimista"><input value={f.title} maxLength={80} onChange={(e) => setF({ ...f, title: e.target.value })} /></L>
        <L t="Área" tip={H.areaManual}><Sel value={f.area} onChange={(v) => setF({ ...f, area: v })} options={meta.areas} /></L>
        <label className="check"><input type="checkbox" checked={f.auto_estimate} onChange={(e) => setF({ ...f, auto_estimate: e.target.checked })} />Completar automaticamente o que faltar <Tip text={H.autoEstimate} /></label>
        <label className="check"><input type="checkbox" checked={f.include_premissas} onChange={(e) => setF({ ...f, include_premissas: e.target.checked })} />Incluir slide de premissas <Tip text={H.premissas} /></label>
      </div>
      <datalist id="tc-companies">{companies.map((c) => <option key={c.id} value={c.name} />)}</datalist>
      {rows.map((r, i) => <ManualRowEditor key={r.key} r={r} i={i} total={rows.length} meta={meta} companies={companies}
        update={update(i)} move={move} dup={dup} remove={remove} />)}
      <button type="button" className="ghost" disabled={rows.length >= 30} onClick={() => setRows([...rows, newRow()])}>+ Adicionar linha</button>

      <div className="card">
        <div className="title-row"><h3>Prévia {loading && <span className="muted small">atualizando...</span>}</h3>
          <span className="small muted">Atualiza sozinha enquanto você digita. Posições aproximadas; o PPT final é o da exportação.</span></div>
        {!ready && <p className="muted">Preencha o título, ao menos uma empresa e uma data para ver a prévia.</p>}
        {ready && pErr && <div className="msg err" role="alert"><b>Corrija antes de gerar:</b> {pErr}</div>}
        {ready && !pErr && preview && <ManualPreview data={preview} />}
      </div>
    </div>);
}

/* ================= Benchmarks ================= */
function Benchmarks() {
  const [b, setB] = useState(null); const a = useAsync();
  useEffect(() => { a.run(() => api("/api/benchmarks").then(setB)); }, []);
  if (!b) return <><Msg err={a.err} /><Skeleton rows={3} /></>;
  const T = ({ rows, first }) => (
    <table><thead><tr><th>Área</th>{first && <th>{first[0]}</th>}<th>n <Tip text={H.n} /></th><th>Mínimo (m) <Tip text={H.min} /></th>
      <th>Média (m) <Tip text={H.media} /></th><th>Mediana (m) <Tip text={H.mediana} /></th><th>Máximo (m) <Tip text={H.max} /></th>
      <th>Melhor lançamento <Tip text={H.melhor} /></th><th>% confirmado <Tip text={H.confirmado} /></th></tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}><td>{r.area}</td>{first && <td>{r[first[1]]}</td>}<td>{r.n}</td><td className="min">{r.min}</td><td className="mean">{r.mean}</td><td>{r.median}</td><td>{r.max}</td><td>{r.best}</td><td>{Math.round(r.confirmed_share * 100)}%</td></tr>)}</tbody></table>);
  return (
    <div className="page"><h2>Benchmarks de lançamento</h2>
      <Intro title="O que é esta página" steps={[
        "Histórico da própria empresa na mesma área (se tiver 2 ou mais casos).",
        "Histórico da empresa em todas as áreas (2 ou mais casos).",
        "Histórico da área com o mesmo tipo de produto (3 ou mais casos).",
        "Histórico da área, todos os tipos (3 ou mais casos).",
        "Base geral (todos os casos)."]}>
        Mostra quanto tempo, em meses, as empresas costumam levar entre o registro (deferimento) e o lançamento. Esses números são calculados
        sozinhos a partir da aba Histórico e usados para estimar o lançamento dos concorrentes. Para cada concorrente, o sistema usa a primeira base
        disponível nesta ordem:
      </Intro>
      <Legend items={[["n", H.n], ["Mínimo", H.min], ["Média", H.media], ["Mediana", H.mediana], ["Máximo", H.max],
        ["Melhor lançamento", H.melhor], ["% confirmado", H.confirmado], ["(m)", "Meses. Calculado como dias ÷ 30, igual à planilha."]]} />
      {b.areas_sem_dados.length > 0 && <div className="msg warn">Sem histórico para: <b>{b.areas_sem_dados.join(", ")}</b>. Até preencher, o sistema usa a base da empresa ou a base geral.</div>}
      <div className="card"><h3>Por área</h3><p className="small muted">Todos os lançamentos de cada área juntos.</p><T rows={b.by_area} /></div>
      <div className="card"><h3>Por área e tipo de produto</h3><p className="small muted">Compara genéricos, similares, novos etc. dentro de cada área.</p><T rows={b.by_area_type} first={["Tipo", "product_type"]} /></div>
      <div className="card"><h3>Por empresa</h3><p className="small muted">Ritmo de cada concorrente: quem lança mais rápido depois do registro.</p><T rows={b.by_company} first={["Empresa", "company"]} /></div>
    </div>);
}

/* ================= Histórico ================= */
function History({ meta, companies, user }) {
  const [rows, setRows] = useState(null); const [area, setArea] = useState("");
  const blank = { area: "SNC", company: companies[0]?.name || "", product_name: "", molecule: "", product_type: "Genérico", registration_date: "", launch_date: "", confirmed: false, include: true, source: "PMB/IQVIA", notes: "" };
  const [f, setF] = useState(blank); const a = useAsync(); const editor = can(user, "admin", "editor");
  const load = useCallback(() => api(`/api/history${area ? `?area=${encodeURIComponent(area)}` : ""}`).then(setRows), [area]);
  useEffect(() => { a.run(load); }, [load]);
  const flags = (r, k) => a.run(async () => { await api(`/api/history/${r.id}/flags?confirmed=${k === "confirmed" ? !r.confirmed : !!r.confirmed}&include=${k === "include" ? !r.include : !!r.include}`, { method: "PUT" }); await load(); });
  const upload = (file) => { const fd = new FormData(); fd.append("file", file);
    a.run(async () => { const r = await api("/api/history/import", { method: "POST", form: fd }); await load();
      if (r.erros.length) a.setErr(`Importadas ${r.importadas}. Erros: ${r.erros.join(" | ")}`); return r; }, "Importação concluída"); };
  return (
    <div className="page"><div className="title-row"><h2>Histórico de lançamentos</h2>
      <Sel value={area} onChange={setArea} aria-label="Filtrar área" options={[{ v: "", l: "Todas as áreas" }, ...meta.areas.map((x) => ({ v: x, l: x }))]} /></div>
      <Intro title="O que é esta página">
        Lista de lançamentos que já aconteceram no mercado, com a data de registro e a data em que o produto começou a vender.
        É a matéria-prima da aba Benchmarks: quanto mais casos confirmados, mais confiáveis ficam as estimativas de lançamento dos concorrentes.
      </Intro>
      <Legend items={[["Registro", H.registro], ["Lançamento / Início comercialização", H.comercializacao], ["Meses", H.meses],
        ["Confirmado", H.confirmado], ["Incluir no cálculo", H.incluir],
        ["Importar CSV", "Arquivo com as colunas area;company;product_name;molecule;product_type;registration_date;launch_date;confirmed;source (datas AAAA-MM-DD). Linhas com erro são listadas e as demais entram normalmente."]]} />
      <Msg err={a.err} ok={a.ok} />
      {editor && <div className="card"><h3>Adicionar lançamento histórico</h3>
        <form className="grid-form" onSubmit={(e) => { e.preventDefault(); a.run(async () => { await api("/api/history", { method: "POST", body: f }); setF(blank); await load(); }, "Adicionado"); }}>
          <L t="Área"><Sel value={f.area} onChange={(v) => setF({ ...f, area: v })} options={meta.areas} /></L>
          <L t="Empresa"><Sel value={f.company} onChange={(v) => setF({ ...f, company: v })} options={companies.map((c) => c.name)} /></L>
          <L t="Produto"><input value={f.product_name} onChange={(e) => setF({ ...f, product_name: e.target.value })} required /></L>
          <L t="Molécula"><input value={f.molecule} onChange={(e) => setF({ ...f, molecule: e.target.value })} required /></L>
          <L t="Tipo" tip={H.tipo}><Sel value={f.product_type} onChange={(v) => setF({ ...f, product_type: v })} options={meta.tipos} /></L>
          <L t="Registro (deferimento)" tip={H.registro}><input type="date" value={f.registration_date} onChange={(e) => setF({ ...f, registration_date: e.target.value })} required /></L>
          <L t="Início comercialização" tip={H.comercializacao}><input type="date" value={f.launch_date} onChange={(e) => setF({ ...f, launch_date: e.target.value })} required /></L>
          <L t="Fonte" tip={H.fonte}><input value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} /></L>
          <label className="check"><input type="checkbox" checked={f.confirmed} onChange={(e) => setF({ ...f, confirmed: e.target.checked })} />Data confirmada <Tip text={H.confirmado} /></label>
          <div className="actions"><button>Adicionar</button></div></form>
        <p className="small muted">Ou importe vários de uma vez em CSV:</p>
        <input type="file" accept=".csv,text/csv" onChange={(e) => e.target.files[0] && upload(e.target.files[0])} /></div>}
      {!rows ? <Skeleton rows={3} /> : <table><thead><tr><th>Área</th><th>Empresa</th><th>Produto</th><th>Molécula</th><th>Tipo</th>
        <th>Registro <Tip text={H.registro} /></th><th>Lançamento <Tip text={H.comercializacao} /></th><th>Meses <Tip text={H.meses} /></th>
        <th>Confirmado <Tip text={H.confirmado} /></th><th>Incluir no cálculo <Tip text={H.incluir} /></th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id} className={r.include ? "" : "inactive"}><td>{r.area}</td><td>{r.company}</td><td>{r.product_name}</td><td>{r.molecule}</td><td>{r.product_type}</td>
          <td>{fmt(r.registration_date)}</td><td>{fmt(r.launch_date)}</td><td><b>{r.months}</b></td>
          <td><input type="checkbox" disabled={!editor} checked={!!r.confirmed} onChange={() => flags(r, "confirmed")} aria-label="Confirmado" /></td>
          <td><input type="checkbox" disabled={!editor} checked={!!r.include} onChange={() => flags(r, "include")} aria-label="Incluir" /></td></tr>)}</tbody></table>}
    </div>);
}

/* ================= Empresas / Fontes / Usuários / Senha ================= */
function Companies({ companies, reload, user }) {
  const [f, setF] = useState({ name: "", aliases: "" }); const a = useAsync();
  return (<div className="page"><h2>Empresas</h2>
    <Intro title="O que é esta página">
      Lista oficial de empresas usada em todo o sistema. Ela evita que a mesma empresa apareça com nomes diferentes
      (ex.: "Brainfarma" e "Neo Química" viram "Hypera"), o que bagunçaria os benchmarks.
    </Intro>
    <Legend items={[["Empresa", "Nome oficial que aparece nos slides e nos cálculos."], ["Apelidos", H.apelidos]]} />
    <Msg err={a.err} ok={a.ok} />
    {can(user, "admin", "editor") && <form className="card grid-form" onSubmit={(e) => { e.preventDefault(); a.run(async () => { await api("/api/companies", { method: "POST", body: f }); setF({ name: "", aliases: "" }); await reload(); }, "Empresa criada"); }}>
      <L t="Nome oficial"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></L>
      <L t="Apelidos" tip={H.apelidos}><input placeholder="ex.: Brainfarma;Neo Química" value={f.aliases} onChange={(e) => setF({ ...f, aliases: e.target.value })} /></L>
      <div className="actions"><button>Adicionar</button></div></form>}
    <table><thead><tr><th>Empresa</th><th>Apelidos <Tip text={H.apelidos} /></th></tr></thead><tbody>{companies.map((c) => <tr key={c.id}><td>{c.name}</td><td className="muted">{c.aliases}</td></tr>)}</tbody></table></div>);
}

function Sources() {
  return (<div className="page"><h2>Onde consultar cada data</h2>
    <Intro title="O que é esta página">
      Atalhos para os sites onde cada data é encontrada. A coleta é manual: abra a fonte, confirme a data e cole o link no campo
      "Link de evidência" ao cadastrar, assim qualquer pessoa consegue conferir depois. A etiqueta de cada cartão indica a etapa da timeline.
    </Intro>
    <div className="tiles">{SOURCES.map((s, i) => (<a key={i} className="tile" href={sourceUrl(s, "")} target="_blank" rel="noopener noreferrer">
      <span className="pill">{EV_LABEL[s.key] || "Geral"}</span><b>{s.name}</b><span className="small">{s.what}</span><span className="small muted">{s.note}</span><span className="arrow">Abrir site →</span></a>))}</div></div>);
}

function Users({ user }) {
  const [rows, setRows] = useState(null); const [f, setF] = useState({ email: "", name: "", password: "", role: "editor" }); const a = useAsync();
  const load = useCallback(() => api("/api/users").then(setRows), []);
  useEffect(() => { a.run(load); }, [load]);
  return (<div className="page"><h2>Usuários</h2>
    <Intro title="O que é esta página (só administradores)">
      Crie contas para a equipe e controle quem pode alterar dados. Só e-mails @libbs.com.br são aceitos. Desativar um usuário bloqueia o acesso na hora, sem apagar o histórico do que ele fez.
    </Intro>
    <Legend items={[["Admin", "Faz tudo, inclusive criar usuários e excluir moléculas."], ["Editor", "Cria e edita moléculas, concorrentes, datas, histórico e empresas."],
      ["Leitor", "Só visualiza e gera PowerPoint. Não altera nada."], ["Senha inicial", "Mínimo de 10 caracteres, com pelo menos 1 letra maiúscula e 1 número. Peça para a pessoa trocar na aba Senha."]]} />
    <Msg err={a.err} ok={a.ok} />
    <form className="card grid-form" onSubmit={(e) => { e.preventDefault(); a.run(async () => { await api("/api/users", { method: "POST", body: f }); setF({ email: "", name: "", password: "", role: "editor" }); await load(); }, "Usuário criado"); }}>
      <L t="E-mail"><input type="email" placeholder="nome@libbs.com.br" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required /></L>
      <L t="Nome"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></L>
      <L t="Senha inicial" hint="10+ caracteres, 1 maiúscula e 1 número."><input type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required /></L>
      <L t="Perfil"><Sel value={f.role} onChange={(v) => setF({ ...f, role: v })} options={[{ v: "editor", l: "Editor" }, { v: "leitor", l: "Leitor" }, { v: "admin", l: "Admin" }]} /></L>
      <div className="actions"><button>Criar</button></div></form>
    {!rows ? <Skeleton rows={1} /> : <table><thead><tr><th>Nome</th><th>E-mail</th><th>Perfil</th><th>Ativo</th></tr></thead><tbody>{rows.map((r) => <tr key={r.id} className={r.active ? "" : "inactive"}>
      <td>{r.name}</td><td>{r.email}</td><td>{r.role}</td>
      <td><input type="checkbox" checked={!!r.active} disabled={r.id === user.id} onChange={() => a.run(async () => { await api(`/api/users/${r.id}/active?active=${!r.active}`, { method: "PUT" }); await load(); })} aria-label="Ativo" /></td></tr>)}</tbody></table>}</div>);
}

function Password() {
  const [f, setF] = useState({ current: "", new: "" }); const a = useAsync();
  return (<div className="page"><h2>Trocar senha</h2>
    <Intro title="O que é esta página">Troque a sua senha de acesso. A nova senha precisa ter 10 ou mais caracteres, com pelo menos 1 letra maiúscula e 1 número.</Intro>
    <Msg err={a.err} ok={a.ok} />
    <form className="card grid-form" onSubmit={(e) => { e.preventDefault(); a.run(async () => { await api("/api/auth/password", { method: "POST", body: f }); setF({ current: "", new: "" }); }, "Senha alterada"); }}>
      <L t="Senha atual"><input type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} required /></L>
      <L t="Nova senha"><input type="password" autoComplete="new-password" value={f.new} onChange={(e) => setF({ ...f, new: e.target.value })} required /></L>
      <div className="actions"><button>Salvar</button></div></form></div>);
}

/* ================= Header / App ================= */
const TAB_HELP = {
  timelines: "Timelines salvas da equipe, por molécula", manual: "Monte um slide digitando as linhas, sem salvar",
  bench: "Tempo médio entre registro e lançamento", hist: "Lançamentos passados que alimentam os benchmarks",
  comp: "Lista oficial de empresas e apelidos", src: "Links para consultar cada data",
  users: "Contas e permissões da equipe", pwd: "Trocar a sua senha",
};

function Header({ tabs, page, go, user, logout }) {
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <a className="brand" href="/" onClick={(e) => { e.preventDefault(); go("timelines"); }}>
          <Logo /><span className="brand-divider" /><span className="brand-sub">Timeline Competitiva</span>
        </a>
        <nav className="nav" aria-label="Seções">
          {tabs.map(([k, l]) => <button key={k} className={page === k ? "active" : ""} title={TAB_HELP[k]} aria-current={page === k ? "page" : undefined} onClick={() => go(k)}>{l}</button>)}
        </nav>
        <div className="user">
          <span className="avatar" aria-hidden="true">{initials(user.name)}</span>
          <span className="user-meta"><b className="small">{user.name}</b><small className="small">{user.role}</small></span>
          <button className="ghost" onClick={logout}>Sair</button>
        </div>
      </div>
    </header>);
}

export default function App() {
  const [user, setUser] = useState(null); const [meta, setMeta] = useState(null); const [companies, setCompanies] = useState([]);
  const [page, setPage] = useState("timelines"); const [err, setErr] = useState("");
  const logout = useCallback(() => transition(() => { setToken(""); setUser(null); setMeta(null); manualDraft = null; }), []);
  useEffect(() => { setLogoutHandler(logout); }, [logout]);
  const loadCompanies = useCallback(() => api("/api/companies").then(setCompanies), []);
  const boot = useCallback(async () => {
    try {
      const [u, m, c] = await Promise.all([api("/api/auth/me"), api("/api/meta"), api("/api/companies")]);
      transition(() => { setUser(u); setMeta(m); setCompanies(c); });
      api("/api/benchmarks").catch(() => {});
    } catch (e) { setErr(e.message); }
  }, []);
  useEffect(() => { if (hasToken()) boot(); }, [boot]);
  const go = (k) => { if (k !== page) { transition(() => setPage(k)); window.scrollTo({ top: 0 }); } };
  if (!user) return <Login onLogin={() => boot()} />;
  if (!meta) return <div className="pad"><Skeleton rows={3} />{err && <Msg err={err} />}</div>;
  const tabs = [["timelines", "Timelines"], ["manual", "Crie Manualmente"], ["bench", "Benchmarks"], ["hist", "Histórico"], ["comp", "Empresas"], ["src", "Fontes"],
    ...(user.role === "admin" ? [["users", "Usuários"]] : []), ["pwd", "Senha"]];
  return (
    <>
      <Header tabs={tabs} page={page} go={go} user={user} logout={logout} />
      <main key={page}>
        {page === "timelines" && <Molecules meta={meta} companies={companies} user={user} />}
        {page === "manual" && <Manual meta={meta} companies={companies} />}
        {page === "bench" && <Benchmarks />}
        {page === "hist" && <History meta={meta} companies={companies} user={user} />}
        {page === "comp" && <Companies companies={companies} reload={loadCompanies} user={user} />}
        {page === "src" && <Sources />}
        {page === "users" && <Users user={user} />}
        {page === "pwd" && <Password />}
      </main>
    </>);
}
