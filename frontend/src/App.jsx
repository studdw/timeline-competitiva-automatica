import React, { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { api, download, downloadPost, setToken, hasToken, setLogoutHandler, warmUp } from "./api.js";
import { SOURCES, sourceUrl } from "./sources.js";
import { transition } from "./transitions.js";

const EV_LABEL = { importacao: "1ª Importação", bqv: "BQV", submissao: "Submissão", deferimento: "Deferimento",
  lancamento: "Lançamento", lancamento_min: "Lançamento (mínimo)", indeferimento: "Indeferimento" };
const ROLE_LABEL = { admin: "Administrador", editor: "Editor", leitor: "Leitor" };
const fmt = (iso) => (iso ? iso.slice(0, 10).split("-").reverse().join("/") : "-");
const fmtDT = (iso) => { try { return new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }); } catch { return iso; } };
const MESES = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
const mlabel = (iso) => `${MESES[Number(iso.slice(5, 7)) - 1]}/${iso.slice(2, 4)}`;
const can = (user, ...roles) => user && roles.includes(user.role);
const initials = (name = "") => name.split(" ").filter(Boolean).slice(0, 2).map((p) => p[0]).join("").toUpperCase();

/* ================= Tema (Claro / Escuro / Automático) ================= */
const THEME_KEY = "tc_theme";
const getTheme = () => { try { return localStorage.getItem(THEME_KEY) || "auto"; } catch { return "auto"; } };
function applyTheme(t) {
  if (typeof document === "undefined") return;
  const el = document.documentElement;
  if (t === "light" || t === "dark") el.dataset.theme = t; else delete el.dataset.theme;
}
applyTheme(getTheme());

/* Alterações não salvas: usado para avisar antes de trocar de aba ou sair */
const unsaved = { current: false };
const confirmLeave = () => !unsaved.current || confirm("Há alterações não salvas nesta timeline. Sair mesmo assim e perder as alterações?");

/* ================= Textos de ajuda (edite aqui para mudar as explicações) ================= */
const H = {
  grupo: "Atual = concorrentes já em andamento (aparecem no topo do slide). Próximos = possíveis entrantes futuros (aparecem no bloco cinza, no fim do slide).",
  prioridade: "Tipo de análise na Anvisa. Ordinária: o sistema estima o deferimento 24 meses após a submissão. Prioritária: 18 meses. Só é usado com \"Completar automaticamente\" ligado.",
  tipo: "Categoria regulatória do produto. Usada para escolher a base de comparação quando a empresa tem poucos casos no histórico.",
  rotulo: "Texto da etiqueta vertical à esquerda da linha no PPT (ex.: 1º Genérico, Similar priorizado). Se vazio, usa o tipo.",
  apresentacoes: "Texto que aparece embaixo do nome da empresa no PPT (ex.: 0,5mg, 1mg, 2mg e 3mg).",
  marca: "Nome comercial. No PPT aparece como MARCA (EMPRESA).",
  libbs: "Destaca a linha em verde no site e no slide. Linhas Libbs ficam entre o grupo Atual e o grupo Próximos.",
  fonte: "De onde a data foi tirada. Ajuda quem for conferir depois.",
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
  autoEstimate: "Se marcado, o sistema completa o que faltar: deferimento (submissão + 24 ou 18 meses) e lançamento mínimo/médio (pela base da aba Histórico). O que você digitar sempre vale mais.",
  premissas: "Adiciona ao final do PPT um slide com a tabela de premissas de cada linha.",
  areaTl: "Define qual parte do Histórico é usada quando \"Completar automaticamente\" está ligado.",
  mesAno: "Escolha mês e ano. Se o campo aparecer como texto, digite no formato AAAA-MM (ex.: 2026-03).",
  estimado: "Marque se a data é uma previsão. Ela aparece como círculo vazado no PPT.",
  lanMin: "Opcional. Cenário mais rápido de lançamento; desenha o colchete azul de tempo mínimo no PPT.",
};

/* ================= Componentes base ================= */
const Tip = ({ text }) => <span className="tip" title={text} aria-label={text} role="img" tabIndex={0}>?</span>;
const L = ({ t, tip, hint, children, className = "" }) => (
  <label className={`field ${className}`}><span className="lbl">{t}{tip && <Tip text={tip} />}</span>{children}{hint && <small className="hint">{hint}</small>}</label>);
const Check = ({ checked, onChange, children, tip, disabled }) => (
  <label className="check"><input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /><span>{children}</span>{tip && <Tip text={tip} />}</label>);
function Intro({ title, children, steps }) {
  return (
    <section className="intro" aria-label={`Sobre: ${title}`}>
      <span className="intro-icon" aria-hidden="true">i</span>
      <div><b>{title}</b><p>{children}</p>{steps && <ol>{steps.map((s, i) => <li key={i}>{s}</li>)}</ol>}</div>
    </section>);
}
function Legend({ items, title = "O que significa cada item" }) {
  return (<details className="legend"><summary>{title}</summary>
    <dl>{items.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></details>);
}
function useAsync() {
  const [err, setErr] = useState(""); const [ok, setOk] = useState(""); const [busy, setBusy] = useState(false);
  const run = useCallback(async (fn, okMsg) => {
    setErr(""); setOk(""); setBusy(true);
    try { const r = await fn(); if (okMsg) setOk(okMsg); return r; }
    catch (e) { setErr(e.message); } finally { setBusy(false); }
  }, []);
  return { err, ok, busy, run, setErr, setOk };
}
const Msg = ({ err, ok }) => (<>{err && <div className="msg err" role="alert">{err}</div>}{ok && <div className="msg ok" role="status">{ok}</div>}</>);
const Sel = ({ value, onChange, options, ...p }) => (
  <select value={value} onChange={(e) => onChange(e.target.value)} {...p}>
    {options.map((o) => (typeof o === "string" ? <option key={o} value={o}>{o}</option> : <option key={o.v} value={o.v}>{o.l}</option>))}
  </select>);
const Skeleton = ({ rows = 3 }) => (
  <div className="skeleton" aria-busy="true" aria-label="Carregando"><div className="sk sm" />{Array.from({ length: rows }, (_, i) => <div key={i} className="sk" />)}</div>);

function Logo() {
  const [ok, setOk] = useState(true);
  return ok ? <img src="/logo-libbs.svg" alt="Libbs" className="logo" onError={() => setOk(false)} />
    : <span className="logo-text" aria-label="Libbs">libbs</span>;
}

function Modal({ title, onClose, children }) {
  const ref = useRef(null);
  useEffect(() => { const d = ref.current; if (d && !d.open && d.showModal) d.showModal(); }, []);
  return (
    <dialog ref={ref} className="modal" aria-labelledby="modal-title"
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="modal-body">
        <div className="modal-head"><h3 id="modal-title">{title}</h3>
          <button type="button" className="ghost icon" onClick={onClose} aria-label="Fechar">✕</button></div>
        {children}
      </div>
    </dialog>);
}

/* ================= Login ================= */
function Login({ onLogin }) {
  const [email, setEmail] = useState(""); const [password, setPassword] = useState(""); const [remember, setRemember] = useState(true);
  const a = useAsync();
  useEffect(() => { warmUp(); }, []);
  const submit = (e) => { e.preventDefault(); a.run(async () => {
    const r = await api("/api/auth/login", { method: "POST", body: { email, password, remember } });
    setToken(r.token, remember); onLogin(r.user);
  }); };
  return (
    <div className="login">
      <form onSubmit={submit} className="card">
        <div className="brand"><Logo /></div>
        <h1>Timeline Competitiva</h1>
        <p className="muted" style={{ margin: 0 }}>Monte a linha do tempo dos concorrentes (importação, BQV, submissão, deferimento e lançamento), salve para a equipe e gere o PowerPoint automaticamente.</p>
        <L t="E-mail"><input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></L>
        <L t="Senha"><input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></L>
        <Check checked={remember} onChange={setRemember} tip="Você continua conectado por 30 dias neste navegador, mesmo fechando. Desmarque em computadores compartilhados (a sessão dura 8 horas e termina ao fechar a aba).">Mantenha conectado</Check>
        <button disabled={a.busy}>{a.busy ? "Entrando..." : "Entrar"}</button>
        <small className="hint">O primeiro acesso do dia pode levar até 1 minuto (o servidor está "acordando").</small>
        <Msg err={a.err} />
      </form>
    </div>);
}

/* ================= Timelines: dados e prévia ================= */
const MANUAL_EVENTS = [["importacao", "1ª Importação"], ["bqv", "BQV"], ["submissao", "Submissão"],
  ["deferimento", "Deferimento"], ["lancamento_min", "Lançamento mínimo"], ["lancamento", "Lançamento"]];
const newKey = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const newRow = () => ({ key: newKey(), company: "", brand: "", product_type: "Genérico", priority: "Ordinária",
  label: "", presentations: "", grp: "Atual", is_libbs: false, dates: {} });
const blankTimeline = () => ({ title: "", area: "SNC", auto_estimate: true, include_premissas: true, rows: [newRow()] });

function toPayload(f) {
  return { title: f.title.trim(), area: f.area, auto_estimate: f.auto_estimate, include_premissas: f.include_premissas,
    rows: f.rows.filter((r) => r.company.trim()).map(({ key, dates, ...r }) => ({ ...r, company: r.company.trim(),
      dates: Object.fromEntries(Object.entries(dates).filter(([, v]) => v.date)) })) };
}
function fromServer(t) {
  const rows = (t.rows || []).map((r) => ({ ...newRow(), ...r, key: newKey(),
    dates: Object.fromEntries(Object.entries(r.dates || {}).map(([k, v]) => [k, { date: (v.date || "").slice(0, 7), estimated: !!v.estimated }])) }));
  return { title: t.title, area: t.area, auto_estimate: !!t.auto_estimate, include_premissas: !!t.include_premissas,
    rows: rows.length ? rows : [newRow()] };
}

function Preview({ data }) {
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

function RowEditor({ r, i, total, meta, update, move, dup, remove }) {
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
        <L t="Empresa *" hint="Digite ou escolha da lista."><input list="tc-companies" value={r.company} maxLength={80} onChange={(e) => set("company")(e.target.value)} placeholder="ex.: EMS" /></L>
        <L t="Marca" tip={H.marca}><input value={r.brand} maxLength={80} onChange={(e) => set("brand")(e.target.value)} /></L>
        <L t="Rótulo lateral" tip={H.rotulo}><input value={r.label} maxLength={40} onChange={(e) => set("label")(e.target.value)} placeholder="ex.: 1º Genérico" /></L>
        <L t="Apresentações" tip={H.apresentacoes}><input value={r.presentations} maxLength={160} onChange={(e) => set("presentations")(e.target.value)} placeholder="ex.: 0,5mg e 1mg" /></L>
        <L t="Tipo" tip={H.tipo}><Sel value={r.product_type} onChange={set("product_type")} options={meta.tipos} /></L>
        <L t="Prioridade Anvisa" tip={H.prioridade}><Sel value={r.priority} onChange={set("priority")} options={meta.prioridades} /></L>
        <L t="Grupo" tip={H.grupo}><Sel value={r.grp} onChange={set("grp")} options={meta.grupos} /></L>
        <div className="field field-check"><span className="lbl">Destaque</span><Check checked={r.is_libbs} onChange={set("is_libbs")} tip={H.libbs}>Linha da Libbs</Check></div>
      </div>
      <p className="small muted dates-title">Datas da linha (preencha só as que tiver) <Tip text={H.mesAno} /></p>
      <div className="dates-grid">
        {MANUAL_EVENTS.map(([k, lab]) => {
          const v = r.dates[k] || { date: "", estimated: false };
          return (
            <div key={k} className={`date-cell ev-${k} ${v.date ? "filled" : ""}`}>
              <span className="lbl">{lab}{k === "lancamento_min" && <Tip text={H.lanMin} />}</span>
              <input type="month" min="2000-01" max="2040-12" placeholder="AAAA-MM" value={v.date}
                onChange={(e) => setDate(k, { date: e.target.value })} aria-label={`${lab} - mês e ano`} />
              <div className="date-actions">
                <Check checked={v.estimated} disabled={!v.date} onChange={(c) => setDate(k, { estimated: c })}>Estimado</Check>
                {v.date && <button type="button" className="link small" onClick={() => setDate(k, { date: "", estimated: false })}>limpar</button>}
              </div>
            </div>);
        })}
      </div>
    </div>);
}

/* ================= Timelines: editor ================= */
function TimelineEditor({ initialId, meta, companies, user, onBack }) {
  const editor = can(user, "admin", "editor");
  const isNew = initialId === "new";
  const [id, setId] = useState(isNew ? null : initialId);
  const [f, setF] = useState(isNew ? blankTimeline() : null);
  const [info, setInfo] = useState(null);
  const [snap, setSnap] = useState(isNew ? JSON.stringify(toPayload(blankTimeline())) : "");
  const [preview, setPreview] = useState(null); const [pErr, setPErr] = useState(""); const [loading, setLoading] = useState(false);
  const a = useAsync(); const load = useAsync();

  useEffect(() => {
    if (isNew) return;
    load.run(async () => {
      const t = await api(`/api/timelines/${initialId}`, { fresh: true });
      const form = fromServer(t);
      setF(form); setInfo(t); setSnap(JSON.stringify(toPayload(form)));
    });
  }, [initialId]);

  const payload = useMemo(() => (f ? toPayload(f) : null), [f]);
  const dirty = !!payload && editor && JSON.stringify(payload) !== snap;
  const canSave = !!payload && payload.title.length >= 2 && payload.rows.length > 0;
  const ready = canSave && payload.rows.some((r) => Object.keys(r.dates).length);

  useEffect(() => { unsaved.current = dirty; }, [dirty]);
  useEffect(() => () => { unsaved.current = false; }, []);
  useEffect(() => {
    if (!dirty) return;
    const h = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  useEffect(() => {  // prévia automática
    if (!ready) { setPreview(null); setPErr(""); return; }
    let alive = true;
    const t = setTimeout(async () => {
      setLoading(true);
      try { const r = await api("/api/manual/preview", { method: "POST", body: payload }); if (alive) { setPreview(r); setPErr(""); } }
      catch (e) { if (alive) setPErr(e.message); } finally { if (alive) setLoading(false); }
    }, 700);
    return () => { alive = false; clearTimeout(t); };
  }, [payload, ready]);

  const save = () => a.run(async () => {
    const body = { ...payload, version: info?.version };
    const r = id ? await api(`/api/timelines/${id}`, { method: "PUT", body }) : await api("/api/timelines", { method: "POST", body });
    setId(r.id); setInfo(r); setSnap(JSON.stringify(payload));
  }, "Timeline salva para toda a equipe.");
  const saveRef = useRef(save); saveRef.current = save;
  useEffect(() => {  // Ctrl+S / Cmd+S
    const h = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (editor && canSave && dirty) saveRef.current();
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [editor, canSave, dirty]);

  const back = () => { if (confirmLeave()) { unsaved.current = false; onBack(); } };
  const gerar = () => a.run(() => downloadPost("/api/manual/ppt", payload, `Timeline_${payload.title || "timeline"}.pptx`),
    "PowerPoint gerado. Confira a pasta de downloads.");

  if (!f) return <div className="page"><button className="back" onClick={onBack}>← Todas as timelines</button><Msg err={load.err} />{!load.err && <Skeleton rows={4} />}</div>;

  const rows = f.rows;
  const setRows = (rs) => setF({ ...f, rows: rs });
  const update = (i) => (r) => setRows(rows.map((x, j) => (j === i ? r : x)));
  const move = (i, d) => { const rs = [...rows]; [rs[i], rs[i + d]] = [rs[i + d], rs[i]]; setRows(rs); };
  const dup = (i) => { const rs = [...rows]; rs.splice(i + 1, 0, { ...rows[i], key: newKey(), dates: JSON.parse(JSON.stringify(rows[i].dates)) }); setRows(rs); };
  const remove = (i) => setRows(rows.filter((_, j) => j !== i));
  const status = !editor ? null : !id ? ["new", "Nova · ainda não salva"] : dirty ? ["dirty", "● Alterações não salvas"] : ["saved", "✓ Salvo"];

  return (
    <div className="page">
      <button className="back" onClick={back}>← Todas as timelines</button>
      <div className="title-row">
        <div className="tl-title">
          <h2>{payload.title || "Nova timeline"}</h2>
          {status && <span className={`save-state ${status[0]}`} role="status">{status[1]}</span>}
        </div>
        <div className="actions">
          <button type="button" className="ghost" disabled={!ready || a.busy || !!pErr} onClick={gerar}>⬇ Gerar PowerPoint</button>
          {editor && <button type="button" disabled={!canSave || !dirty || a.busy} onClick={save} title="Atalho: Ctrl+S">{a.busy ? "Salvando..." : "Salvar"}</button>}
        </div>
      </div>
      {info && <p className="small muted meta-line">Criada por <b>{info.created_by}</b> em {fmtDT(info.created_at)} · Última edição por <b>{info.updated_by}</b> em {fmtDT(info.updated_at)}</p>}
      {!editor && <div className="msg warn">Seu perfil é <b>Leitor</b>: você pode ver a timeline e gerar o PowerPoint, mas não pode alterar nem salvar.</div>}
      <Msg err={a.err} ok={a.ok} />

      <Legend title="Como preencher e regras do slide" items={[
        ["Linhas", "Cada linha vira uma faixa do slide. Preencha uma linha para cada empresa/produto. Linhas sem empresa são ignoradas; linhas sem datas são salvas, mas não aparecem no PPT."],
        ["Ordem das linhas", "No slide: primeiro o grupo Atual, depois as linhas da Libbs, depois o grupo Próximos. Dentro de cada grupo vale a ordem desta página (use ↑ ↓)."],
        ["Ordem das datas", "1ª importação ≤ submissão ≤ deferimento ≤ lançamento mínimo ≤ lançamento. A BQV fica entre a importação e o deferimento. Se algo estiver fora de ordem, a prévia mostra qual linha corrigir e o sistema não deixa salvar."],
        ["Completar automaticamente", H.autoEstimate],
        ["Colchetes do slide", "Cinza: 1ª importação até submissão. Azul: deferimento até lançamento mínimo. Roxo: deferimento até lançamento."],
        ["Círculo vazado", H.estimado], ["Salvar", "Grava para toda a equipe. Atalho: Ctrl+S. Se outra pessoa salvar a mesma timeline antes de você, o sistema avisa em vez de sobrescrever."],
        ["Limite", `Até ${meta.max_rows || 30} linhas; o PPT quebra em vários slides a cada 7 linhas.`]]} />

      <fieldset disabled={!editor} className="plain">
        <div className="card grid-form">
          <L t="Título *" hint="Vira o título do slide. Ex.: Brexpiprazol — cenário otimista" className="span-2"><input value={f.title} maxLength={80} onChange={(e) => setF({ ...f, title: e.target.value })} /></L>
          <L t="Área" tip={H.areaTl}><Sel value={f.area} onChange={(v) => setF({ ...f, area: v })} options={meta.areas} /></L>
          <div className="field field-check"><span className="lbl">Opções</span>
            <Check checked={f.auto_estimate} onChange={(v) => setF({ ...f, auto_estimate: v })} tip={H.autoEstimate}>Completar automaticamente</Check>
            <Check checked={f.include_premissas} onChange={(v) => setF({ ...f, include_premissas: v })} tip={H.premissas}>Slide de premissas</Check>
          </div>
        </div>
        <datalist id="tc-companies">{companies.map((c) => <option key={c.id} value={c.name} />)}</datalist>
        {rows.map((r, i) => <RowEditor key={r.key} r={r} i={i} total={rows.length} meta={meta}
          update={update(i)} move={move} dup={dup} remove={remove} />)}
        <button type="button" className="ghost" disabled={rows.length >= (meta.max_rows || 30)} onClick={() => setRows([...rows, newRow()])}>+ Adicionar linha</button>
      </fieldset>

      <div className="card">
        <div className="title-row"><h3>Prévia {loading && <span className="muted small">atualizando...</span>}</h3>
          <span className="small muted">Atualiza sozinha enquanto você digita. Posições aproximadas; o PPT final é o da exportação.</span></div>
        {!ready && <p className="muted">Preencha o título, ao menos uma empresa e uma data para ver a prévia.</p>}
        {ready && pErr && <div className="msg err" role="alert"><b>Corrija antes de salvar ou gerar:</b> {pErr}</div>}
        {ready && !pErr && preview && <Preview data={preview} />}
      </div>
    </div>);
}

/* ================= Timelines: lista ================= */
function TimelineList({ user, meta, onOpen }) {
  const [list, setList] = useState(null); const [q, setQ] = useState(""); const [area, setArea] = useState("");
  const a = useAsync(); const editor = can(user, "admin", "editor");
  const load = useCallback(() => api("/api/timelines", { fresh: true }).then(setList), []);
  useEffect(() => { a.run(load); }, [load]);
  const norm = (s) => (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const shown = (list || []).filter((t) => (!area || t.area === area) &&
    (!q || norm(`${t.title} ${t.companies.join(" ")} ${t.updated_by}`).includes(norm(q))));
  const dup = (t) => a.run(async () => { await api(`/api/timelines/${t.id}/duplicate`, { method: "POST" }); await load(); }, `"${t.title}" duplicada.`);
  const del = (t) => confirm(`Excluir a timeline "${t.title}" para toda a equipe? Essa ação não pode ser desfeita.`)
    && a.run(async () => { await api(`/api/timelines/${t.id}`, { method: "DELETE" }); await load(); }, "Timeline excluída.");
  const ppt = (t) => a.run(() => download(`/api/timelines/${t.id}/ppt`, `Timeline_${t.title}.pptx`), "PowerPoint gerado.");
  return (
    <div className="page">
      <div className="title-row"><h2>Timelines</h2>
        {editor && <button type="button" onClick={() => onOpen("new")}>+ Nova timeline</button>}</div>
      <Intro title="O que é esta página" steps={[
        "Clique em + Nova timeline (ou abra uma existente).",
        "Dê um título e preencha uma linha para cada empresa, com mês/ano das etapas que tiver.",
        "Confira a prévia, clique em Salvar e gere o PowerPoint quando quiser."]}>
        Todas as timelines da equipe ficam aqui, salvas no sistema. Qualquer pessoa vê e gera o PowerPoint; editores podem criar,
        alterar, duplicar (ótimo para montar cenários diferentes) e excluir.
      </Intro>
      <Msg err={a.err} ok={a.ok} />
      <div className="filters">
        <L t="Buscar" className="grow"><input type="search" placeholder="Título, empresa ou quem editou" value={q} onChange={(e) => setQ(e.target.value)} /></L>
        <L t="Área"><Sel value={area} onChange={setArea} options={[{ v: "", l: "Todas as áreas" }, ...meta.areas.map((x) => ({ v: x, l: x }))]} /></L>
      </div>
      {!list ? <Skeleton rows={2} /> : !shown.length ? (
        <div className="empty">{list.length ? "Nenhuma timeline encontrada com esse filtro." : "Ainda não há timelines salvas."}
          {editor && !list.length && <button type="button" onClick={() => onOpen("new")}>Criar a primeira</button>}</div>
      ) : (
        <div className="tiles">{shown.map((t) => (
          <article key={t.id} className="tile tl-card">
            <button type="button" className="tl-open" onClick={() => onOpen(t.id)} aria-label={`Abrir ${t.title}`}>
              <span className="pill">{t.area}</span>
              <b>{t.title}</b>
              <span className="small muted">{t.row_count} {t.row_count === 1 ? "linha" : "linhas"}{t.companies.length ? ` · ${t.companies.slice(0, 4).join(", ")}${t.companies.length > 4 ? "…" : ""}` : ""}</span>
              <span className="small muted">Editada por {t.updated_by} · {fmtDT(t.updated_at)}</span>
            </button>
            <div className="tl-actions">
              <button type="button" className="link" onClick={() => onOpen(t.id)}>{editor ? "Abrir / editar" : "Abrir"}</button>
              <button type="button" className="link" onClick={() => ppt(t)}>PPT</button>
              {editor && <button type="button" className="link" onClick={() => dup(t)}>Duplicar</button>}
              {editor && <button type="button" className="link danger" onClick={() => del(t)}>Excluir</button>}
            </div>
          </article>))}</div>)}
    </div>);
}

function Timelines(props) {
  const [open, setOpen] = useState(null);
  if (open !== null) return <TimelineEditor key={String(open)} initialId={open} {...props} onBack={() => transition(() => setOpen(null), "back")} />;
  return <TimelineList {...props} onOpen={(id) => transition(() => setOpen(id), "forward")} />;
}

/* ================= Benchmarks ================= */
function Benchmarks() {
  const [b, setB] = useState(null); const a = useAsync();
  useEffect(() => { a.run(() => api("/api/benchmarks").then(setB)); }, []);
  if (!b) return <div className="page"><Msg err={a.err} /><Skeleton rows={3} /></div>;
  const T = ({ rows, first }) => (
    <table><thead><tr><th>Área</th>{first && <th>{first[0]}</th>}<th>n <Tip text={H.n} /></th><th>Mínimo (m) <Tip text={H.min} /></th>
      <th>Média (m) <Tip text={H.media} /></th><th>Mediana (m) <Tip text={H.mediana} /></th><th>Máximo (m) <Tip text={H.max} /></th>
      <th>Melhor lançamento <Tip text={H.melhor} /></th><th>% confirmado <Tip text={H.confirmado} /></th></tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}><td>{r.area}</td>{first && <td>{r[first[1]]}</td>}<td>{r.n}</td><td className="min">{r.min}</td><td className="mean">{r.mean}</td><td>{r.median}</td><td>{r.max}</td><td>{r.best}</td><td>{Math.round(r.confirmed_share * 100)}%</td></tr>)}</tbody></table>);
  return (
    <div className="page"><h2>Benchmarks de lançamento</h2>
      <Intro title="O que é esta página" steps={[
        "Histórico da própria empresa na mesma área (2 ou mais casos).",
        "Histórico da empresa em todas as áreas (2 ou mais casos).",
        "Histórico da área com o mesmo tipo de produto (3 ou mais casos).",
        "Histórico da área, todos os tipos (3 ou mais casos).",
        "Base geral (todos os casos)."]}>
        Mostra quanto tempo, em meses, as empresas costumam levar entre o registro (deferimento) e o lançamento. É calculado sozinho a partir
        da aba Histórico e usado pelo "Completar automaticamente" das timelines. Para cada linha, o sistema usa a primeira base disponível nesta ordem:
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
        É a matéria-prima da aba Benchmarks e do "Completar automaticamente": quanto mais casos confirmados, mais confiáveis ficam as estimativas.
      </Intro>
      <Legend items={[["Registro", H.registro], ["Lançamento", H.comercializacao], ["Meses", H.meses],
        ["Confirmado", H.confirmado], ["Incluir no cálculo", H.incluir],
        ["Importar CSV", "Colunas area;company;product_name;molecule;product_type;registration_date;launch_date;confirmed;source (datas AAAA-MM-DD). Linhas com erro são listadas e as demais entram normalmente."]]} />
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
          <div className="field field-check"><span className="lbl">Situação</span><Check checked={f.confirmed} onChange={(v) => setF({ ...f, confirmed: v })} tip={H.confirmado}>Data confirmada</Check></div>
          <div className="field field-btn"><span className="lbl" aria-hidden="true">&nbsp;</span><button>Adicionar</button></div>
        </form>
        <div className="import-row"><span className="small muted">Ou importe vários de uma vez em CSV:</span>
          <input type="file" accept=".csv,text/csv" onChange={(e) => e.target.files[0] && upload(e.target.files[0])} /></div></div>}
      {!rows ? <Skeleton rows={3} /> : <table><thead><tr><th>Área</th><th>Empresa</th><th>Produto</th><th>Molécula</th><th>Tipo</th>
        <th>Registro <Tip text={H.registro} /></th><th>Lançamento <Tip text={H.comercializacao} /></th><th>Meses <Tip text={H.meses} /></th>
        <th>Confirmado <Tip text={H.confirmado} /></th><th>Incluir no cálculo <Tip text={H.incluir} /></th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id} className={r.include ? "" : "inactive"}><td>{r.area}</td><td>{r.company}</td><td>{r.product_name}</td><td>{r.molecule}</td><td>{r.product_type}</td>
          <td>{fmt(r.registration_date)}</td><td>{fmt(r.launch_date)}</td><td><b>{r.months}</b></td>
          <td className="center"><input type="checkbox" disabled={!editor} checked={!!r.confirmed} onChange={() => flags(r, "confirmed")} aria-label="Confirmado" /></td>
          <td className="center"><input type="checkbox" disabled={!editor} checked={!!r.include} onChange={() => flags(r, "include")} aria-label="Incluir" /></td></tr>)}</tbody></table>}
    </div>);
}

/* ================= Empresas / Fontes / Usuários ================= */
function Companies({ companies, reload, user }) {
  const [f, setF] = useState({ name: "", aliases: "" }); const a = useAsync();
  return (<div className="page"><h2>Empresas</h2>
    <Intro title="O que é esta página">
      Lista oficial de empresas. Aparece como sugestão no campo "Empresa" das timelines e evita que a mesma empresa apareça com nomes
      diferentes no Histórico (ex.: "Brainfarma" e "Neo Química" viram "Hypera"), o que bagunçaria os benchmarks.
    </Intro>
    <Legend items={[["Empresa", "Nome oficial usado nos cálculos e sugerido nas timelines."], ["Apelidos", H.apelidos]]} />
    <Msg err={a.err} ok={a.ok} />
    {can(user, "admin", "editor") && <form className="card grid-form" onSubmit={(e) => { e.preventDefault(); a.run(async () => { await api("/api/companies", { method: "POST", body: f }); setF({ name: "", aliases: "" }); await reload(); }, "Empresa criada"); }}>
      <L t="Nome oficial"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></L>
      <L t="Apelidos" tip={H.apelidos}><input placeholder="ex.: Brainfarma;Neo Química" value={f.aliases} onChange={(e) => setF({ ...f, aliases: e.target.value })} /></L>
      <div className="field field-btn"><span className="lbl" aria-hidden="true">&nbsp;</span><button>Adicionar</button></div></form>}
    <table><thead><tr><th>Empresa</th><th>Apelidos <Tip text={H.apelidos} /></th></tr></thead><tbody>{companies.map((c) => <tr key={c.id}><td>{c.name}</td><td className="muted">{c.aliases}</td></tr>)}</tbody></table></div>);
}

function Sources() {
  return (<div className="page"><h2>Onde consultar cada data</h2>
    <Intro title="O que é esta página">
      Atalhos para os sites onde cada data é encontrada. A coleta é manual: abra a fonte, confirme a data e preencha na timeline.
      A etiqueta de cada cartão indica a etapa.
    </Intro>
    <div className="tiles">{SOURCES.map((s, i) => (<a key={i} className="tile" href={sourceUrl(s, "")} target="_blank" rel="noopener noreferrer">
      <span className="pill">{EV_LABEL[s.key] || "Geral"}</span><b>{s.name}</b><span className="small">{s.what}</span><span className="small muted">{s.note}</span><span className="arrow">Abrir site →</span></a>))}</div></div>);
}

function Users({ user }) {
  const [rows, setRows] = useState(null); const [f, setF] = useState({ email: "", name: "", password: "", role: "editor" }); const a = useAsync();
  const load = useCallback(() => api("/api/users", { fresh: true }).then(setRows), []);
  useEffect(() => { a.run(load); }, [load]);
  return (<div className="page"><h2>Usuários e permissões</h2>
    <Intro title="O que é esta página (só administradores)">
      Crie contas para a equipe e controle quem pode alterar dados. Só e-mails @libbs.com.br são aceitos. Desativar um usuário
      encerra o acesso dele na hora, em todos os dispositivos, sem apagar o histórico do que ele fez.
    </Intro>
    <Legend items={[["Administrador", "Faz tudo, inclusive gerenciar usuários."], ["Editor", "Cria, edita, duplica e exclui timelines; edita histórico e empresas."],
      ["Leitor", "Só visualiza e gera PowerPoint. Não altera nada."], ["Senha inicial", "Mínimo de 10 caracteres, com 1 letra maiúscula e 1 número. Peça para a pessoa trocar em Conta → Alterar senha."]]} />
    <Msg err={a.err} ok={a.ok} />
    <form className="card grid-form" onSubmit={(e) => { e.preventDefault(); a.run(async () => { await api("/api/users", { method: "POST", body: f }); setF({ email: "", name: "", password: "", role: "editor" }); await load(); }, "Usuário criado"); }}>
      <L t="E-mail"><input type="email" placeholder="nome@libbs.com.br" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required /></L>
      <L t="Nome"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></L>
      <L t="Senha inicial" hint="10+ caracteres, 1 maiúscula e 1 número."><input type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required /></L>
      <L t="Perfil"><Sel value={f.role} onChange={(v) => setF({ ...f, role: v })} options={[{ v: "editor", l: "Editor" }, { v: "leitor", l: "Leitor" }, { v: "admin", l: "Administrador" }]} /></L>
      <div className="field field-btn"><span className="lbl" aria-hidden="true">&nbsp;</span><button>Criar</button></div></form>
    {!rows ? <Skeleton rows={1} /> : <table><thead><tr><th>Nome</th><th>E-mail</th><th>Perfil</th><th>Ativo</th></tr></thead><tbody>{rows.map((r) => <tr key={r.id} className={r.active ? "" : "inactive"}>
      <td>{r.name}</td><td>{r.email}</td><td>{ROLE_LABEL[r.role] || r.role}</td>
      <td className="center"><input type="checkbox" checked={!!r.active} disabled={r.id === user.id} onChange={() => a.run(async () => { await api(`/api/users/${r.id}/active?active=${!r.active}`, { method: "PUT" }); await load(); })} aria-label="Ativo" /></td></tr>)}</tbody></table>}</div>);
}

/* ================= Conta: senha, ajuda, menu ================= */
function PasswordForm({ onDone }) {
  const [f, setF] = useState({ current: "", new: "", confirm: "" }); const a = useAsync();
  const mismatch = f.confirm && f.new !== f.confirm;
  const submit = (e) => { e.preventDefault(); if (mismatch) return; a.run(async () => {
    const r = await api("/api/auth/password", { method: "POST", body: { current: f.current, new: f.new } });
    setToken(r.token); setF({ current: "", new: "", confirm: "" }); setTimeout(onDone, 1500);
  }, "Senha alterada. Os outros dispositivos conectados foram desconectados."); };
  return (
    <form className="stack" onSubmit={submit}>
      <p className="small muted" style={{ margin: 0 }}>A nova senha precisa ter 10 ou mais caracteres, com pelo menos 1 letra maiúscula e 1 número. Ao trocar, você continua conectado aqui e as outras sessões são encerradas.</p>
      <L t="Senha atual"><input type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} required /></L>
      <L t="Nova senha"><input type="password" autoComplete="new-password" value={f.new} onChange={(e) => setF({ ...f, new: e.target.value })} required /></L>
      <L t="Repita a nova senha" hint={mismatch ? "As senhas não são iguais." : ""}><input type="password" autoComplete="new-password" value={f.confirm} aria-invalid={!!mismatch} onChange={(e) => setF({ ...f, confirm: e.target.value })} required /></L>
      <Msg err={a.err} ok={a.ok} />
      <div className="actions end"><button type="button" className="ghost" onClick={onDone}>Cancelar</button><button disabled={a.busy || mismatch}>{a.busy ? "Salvando..." : "Alterar senha"}</button></div>
    </form>);
}

function HelpGuide() {
  return (
    <div className="help">
      <section><h4>Timelines</h4><p>Lista de todas as timelines da equipe. Clique em <b>+ Nova timeline</b>, dê um título, preencha uma linha por empresa com o mês/ano das etapas e clique em <b>Salvar</b> (ou Ctrl+S). A prévia atualiza sozinha. <b>⬇ Gerar PowerPoint</b> baixa o slide pronto.</p></section>
      <section><h4>Completar automaticamente</h4><p>Quando ligado, o sistema estima o que faltar: deferimento (submissão + 24 meses, ou 18 se prioritária) e lançamento mínimo/médio com base no Histórico. Datas digitadas sempre têm prioridade.</p></section>
      <section><h4>Benchmarks e Histórico</h4><p>O Histórico guarda lançamentos reais (registro → início das vendas). Os Benchmarks resumem esses tempos por área, tipo e empresa. Quanto mais casos confirmados, melhores as estimativas.</p></section>
      <section><h4>Empresas e Fontes</h4><p>Empresas é a lista oficial (com apelidos). Fontes tem os links para consultar cada data (LogComex, Plataforma Brasil, Anvisa, DOU, CMED, PMB, Cortellis).</p></section>
      <section><h4>Perfis</h4><p><b>Leitor</b> vê e gera PPT. <b>Editor</b> também cria, altera e exclui. <b>Administrador</b> também gerencia usuários.</p></section>
      <section><h4>Dicas</h4><p>Passe o mouse no <span className="tip static">?</span> para ver explicações. Use <b>Duplicar</b> para criar cenários (otimista/pessimista) sem refazer tudo. Em computador compartilhado, entre sem "Mantenha conectado".</p></section>
    </div>);
}

function UserMenu({ user, theme, setTheme, onPassword, onHelp, onUsers, onLogoutAll, onLogout }) {
  const [open, setOpen] = useState(false); const ref = useRef(null); const btn = useRef(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === "Escape") { setOpen(false); btn.current?.focus(); } };
    document.addEventListener("mousedown", onDoc); document.addEventListener("keydown", onKey);
    ref.current?.querySelector('[role^="menuitem"]')?.focus();
    return () => { document.removeEventListener("mousedown", onDoc); document.removeEventListener("keydown", onKey); };
  }, [open]);
  const nav = (e) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const items = [...ref.current.querySelectorAll('[role^="menuitem"]')];
    const i = items.indexOf(document.activeElement);
    const n = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : (i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[n]?.focus();
  };
  const pick = (fn) => () => { setOpen(false); fn(); };
  return (
    <div className="umenu" ref={ref}>
      <button type="button" ref={btn} className="umenu-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} title="Conta e configurações">
        <span className="avatar" aria-hidden="true">{initials(user.name)}</span>
        <span className="user-meta"><b>{user.name}</b><small>{ROLE_LABEL[user.role] || user.role}</small></span>
        <span className="chev" aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="umenu-pop" role="menu" aria-label="Conta e configurações" onKeyDown={nav}>
          <div className="umenu-head">
            <span className="avatar lg" aria-hidden="true">{initials(user.name)}</span>
            <div><b>{user.name}</b><small>{user.email}</small><span className="pill">{ROLE_LABEL[user.role] || user.role}</span></div>
          </div>
          <div className="umenu-sec"><span className="umenu-title">Tema</span>
            <div className="seg" role="group" aria-label="Tema">
              {[["auto", "Automático"], ["light", "Claro"], ["dark", "Escuro"]].map(([k, l]) => (
                <button key={k} type="button" role="menuitemradio" aria-checked={theme === k} className={theme === k ? "on" : ""} onClick={() => setTheme(k)}>{l}</button>))}
            </div>
          </div>
          <div className="umenu-list">
            <button type="button" role="menuitem" onClick={pick(onPassword)}><span aria-hidden="true">🔒</span>Alterar senha</button>
            {user.role === "admin" && <button type="button" role="menuitem" onClick={pick(onUsers)}><span aria-hidden="true">👥</span>Usuários e permissões</button>}
            <button type="button" role="menuitem" onClick={pick(onHelp)}><span aria-hidden="true">❔</span>Como usar o sistema</button>
          </div>
          <div className="umenu-list sep">
            <button type="button" role="menuitem" onClick={pick(onLogoutAll)}><span aria-hidden="true">⎋</span>Sair de todos os dispositivos</button>
            <button type="button" role="menuitem" className="danger" onClick={pick(onLogout)}><span aria-hidden="true">↪</span>Sair</button>
          </div>
        </div>)}
    </div>);
}

/* ================= Header / App ================= */
const TAB_HELP = {
  timelines: "Timelines salvas da equipe: crie, edite e gere o PowerPoint",
  bench: "Tempo médio entre registro e lançamento", hist: "Lançamentos passados que alimentam os benchmarks",
  comp: "Lista oficial de empresas e apelidos", src: "Links para consultar cada data",
};

function Header({ tabs, page, go, menu }) {
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <a className="brand" href="/" onClick={(e) => { e.preventDefault(); go("timelines"); }}>
          <Logo /><span className="brand-divider" /><span className="brand-sub">Timeline Competitiva</span>
        </a>
        <nav className="nav" aria-label="Seções">
          {tabs.map(([k, l]) => <button key={k} type="button" className={page === k ? "active" : ""} title={TAB_HELP[k]} aria-current={page === k ? "page" : undefined} onClick={() => go(k)}>{l}</button>)}
        </nav>
        {menu}
      </div>
    </header>);
}

export default function App() {
  const [user, setUser] = useState(null); const [meta, setMeta] = useState(null); const [companies, setCompanies] = useState([]);
  const [page, setPage] = useState("timelines"); const [err, setErr] = useState("");
  const [modal, setModal] = useState(null); const [theme, setThemeState] = useState(getTheme);
  const setTheme = (t) => { setThemeState(t); applyTheme(t); try { localStorage.setItem(THEME_KEY, t); } catch { /* ignore */ } };
  const doLogout = useCallback(() => { unsaved.current = false; transition(() => { setToken(""); setUser(null); setMeta(null); setModal(null); setPage("timelines"); }); }, []);
  const logout = () => { if (confirmLeave()) doLogout(); };
  useEffect(() => { setLogoutHandler(doLogout); }, [doLogout]);
  const loadCompanies = useCallback(() => api("/api/companies").then(setCompanies), []);
  const boot = useCallback(async () => {
    try {
      const [u, m, c] = await Promise.all([api("/api/auth/me"), api("/api/meta"), api("/api/companies")]);
      transition(() => { setUser(u); setMeta(m); setCompanies(c); });
      api("/api/benchmarks").catch(() => {});
    } catch (e) { setErr(e.message); }
  }, []);
  useEffect(() => { if (hasToken()) boot(); }, [boot]);
  const go = (k) => { if (k === page || !confirmLeave()) return; unsaved.current = false; transition(() => setPage(k)); window.scrollTo({ top: 0 }); };
  const logoutAll = async () => {
    if (!confirm("Encerrar o acesso em todos os computadores e celulares conectados, inclusive este?")) return;
    try { await api("/api/auth/logout-all", { method: "POST" }); } catch { /* sessão já encerrada */ }
    doLogout();
  };
  if (!user) return <Login onLogin={() => boot()} />;
  if (!meta) return <div className="pad"><Skeleton rows={3} />{err && <Msg err={err} />}</div>;
  const tabs = [["timelines", "Timelines"], ["bench", "Benchmarks"], ["hist", "Histórico"], ["comp", "Empresas"], ["src", "Fontes"]];
  const menu = <UserMenu user={user} theme={theme} setTheme={setTheme} onPassword={() => setModal("password")} onHelp={() => setModal("help")}
    onUsers={() => go("users")} onLogoutAll={logoutAll} onLogout={logout} />;
  return (
    <>
      <Header tabs={tabs} page={page} go={go} menu={menu} />
      <main key={page}>
        {page === "timelines" && <Timelines meta={meta} companies={companies} user={user} />}
        {page === "bench" && <Benchmarks />}
        {page === "hist" && <History meta={meta} companies={companies} user={user} />}
        {page === "comp" && <Companies companies={companies} reload={loadCompanies} user={user} />}
        {page === "src" && <Sources />}
        {page === "users" && user.role === "admin" && <Users user={user} />}
      </main>
      {modal === "password" && <Modal title="Alterar senha" onClose={() => setModal(null)}><PasswordForm onDone={() => setModal(null)} /></Modal>}
      {modal === "help" && <Modal title="Como usar o sistema" onClose={() => setModal(null)}><HelpGuide /></Modal>}
    </>);
}
