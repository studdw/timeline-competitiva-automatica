import React, { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { api, download, downloadPost, setToken, hasToken, setLogoutHandler, warmUp } from "./api.js";
import { SOURCES, sourceUrl } from "./sources.js";
import { transition } from "./transitions.js";

const EV_LABEL = { importacao: "1ª Importação", bqv: "BQV", submissao: "Submissão", deferimento: "Deferimento",
  lancamento: "Lançamento", lancamento_min: "Lançamento (mínimo)" };
const ETAPAS = [["importacao", "1ª Importação"], ["bqv", "BQV"], ["submissao", "Submissão"], ["deferimento", "Deferimento"], ["lancamento", "Lançamento"]];
const ROLE_LABEL = { admin: "Administrador", editor: "Editor", leitor: "Leitor" };
const fmt = (iso) => (iso ? iso.slice(0, 10).split("-").reverse().join("/") : "-");
const fmtDT = (iso) => { try { return new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }); } catch { return iso; } };
const MESES = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
const mlabel = (iso) => `${MESES[Number(iso.slice(5, 7)) - 1]}/${iso.slice(2, 4)}`;
const can = (user, ...roles) => user && roles.includes(user.role);
const initials = (name = "") => name.split(" ").filter(Boolean).slice(0, 2).map((p) => p[0]).join("").toUpperCase();
const norm = (s) => (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const dayMs = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10) || 1);
const num1 = (v) => (v == null || Number.isNaN(v) ? "-" : v.toFixed(1).replace(".", ","));

/* ================= Tema (Claro / Escuro / Automático) ================= */
const THEME_KEY = "tc_theme";
const getTheme = () => { try { return localStorage.getItem(THEME_KEY) || "auto"; } catch { return "auto"; } };
function applyTheme(t) {
  if (typeof document === "undefined") return;
  const el = document.documentElement;
  if (t === "light" || t === "dark") el.dataset.theme = t; else delete el.dataset.theme;
}
applyTheme(getTheme());

/* Alterações não salvas: aviso antes de trocar de aba ou sair */
const unsaved = { current: false };
const confirmLeave = () => !unsaved.current || confirm("Há alterações não salvas nesta timeline. Sair mesmo assim e perder as alterações?");

/* ================= Textos de ajuda (edite aqui para mudar as explicações) ================= */
const H = {
  grupo: "Atual = concorrentes já em andamento (aparecem no topo do slide). Próximos = possíveis entrantes futuros (aparecem no bloco cinza, no fim do slide).",
  prioridade: "Tipo de análise na Anvisa. Ordinária: o sistema estima o deferimento 24 meses após a submissão. Prioritária: 18 meses.",
  tipo: "Categoria regulatória (Genérico, Similar, Novo...). Aparece no rótulo do slide quando o rótulo está vazio.",
  forma: "Forma farmacêutica (comprimido revestido, cápsula, creme...). É a base de comparação para estimar o tempo entre deferimento e lançamento.",
  rotulo: "Texto da etiqueta vertical à esquerda da linha no PPT (ex.: 1º Genérico, Similar priorizado). Se vazio, usa o tipo.",
  apresentacoes: "Texto que aparece embaixo do nome no PPT (ex.: 0,5mg, 1mg, 2mg e 3mg).",
  produto: "Nome comercial do produto. No PPT aparece como PRODUTO (EMPRESA).",
  libbs: "Destaca a linha em verde no site e no slide. Linhas Libbs ficam entre o grupo Atual e o grupo Próximos.",
  molecula: "Usada para sugerir produtos da Base de dados com a mesma molécula e para salvar linhas na base.",
  fonte: "Opcional. De onde as datas foram tiradas, para quem for conferir depois.",
  confirmado: "Datas conferidas (ex.: lançamento = 1º mês de venda no PMB).",
  incluir: "Desmarque para deixar o produto fora das médias (ex.: caso muito antigo ou fora do padrão), sem apagar.",
  estimado: "Marque se a data é uma previsão. No PPT aparece como círculo vazado. Datas estimadas não entram nos benchmarks (a menos que você ligue essa opção na tabela).",
  apelidos: "Outros nomes da mesma empresa, separados por ponto e vírgula. Quando alguém digita um apelido, o sistema converte para o nome oficial.",
  autoEstimate: "Completa só para frente: deferimento (submissão + 24 ou 18 meses) e lançamento mínimo/médio pela Base de dados (mesma área + forma farmacêutica). O que você digitar sempre vale mais.",
  premissas: "Adiciona ao final do PPT um slide com a tabela de premissas de cada linha.",
  areaTl: "Define quais produtos da Base são sugeridos e qual parte da base é usada no cálculo automático.",
  mesAno: "Escolha mês e ano. Se o campo aparecer como texto, digite no formato AAAA-MM (ex.: 2026-03).",
  lanMin: "Opcional. Cenário mais rápido de lançamento; desenha o colchete azul de tempo mínimo no PPT.",
  n: "Quantidade de produtos que têm as duas datas do intervalo. Quanto maior, mais confiável.",
  min: "Menor tempo (em meses) no intervalo escolhido: o caso mais rápido.",
  media: "Tempo médio (em meses) no intervalo escolhido.",
  mediana: "Valor do meio quando os tempos são colocados em ordem. É menos afetado por casos extremos.",
  max: "Maior tempo (em meses) no intervalo escolhido: o caso mais lento.",
  melhor: "Produto mais rápido dentro do grupo.",
  conf: "Parte dos produtos do grupo marcados como confirmados.",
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
    try { const r = await fn(); if (okMsg) setOk(typeof okMsg === "function" ? okMsg(r) : okMsg); return r; }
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
const allOpt = (label, list) => [{ v: "", l: label }, ...list.map((x) => ({ v: x, l: x }))];

function Logo() {
  const [ok, setOk] = useState(true);
  return ok ? <img src="/logo-libbs.png" alt="Libbs" className="logo" onError={() => setOk(false)} />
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

/* ================= Timelines: dados ================= */
const MANUAL_EVENTS = [["importacao", "1ª Importação"], ["bqv", "BQV"], ["submissao", "Submissão"],
  ["deferimento", "Deferimento"], ["lancamento_min", "Lançamento mínimo"], ["lancamento", "Lançamento"]];
const newKey = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const newRow = () => ({ key: newKey(), company: "", brand: "", product_type: "Genérico", form: "Não informada", priority: "Ordinária",
  label: "", presentations: "", grp: "Atual", is_libbs: false, dates: {} });
const blankTimeline = () => ({ title: "", area: "SNC", molecule: "", auto_estimate: true, include_premissas: true, rows: [newRow()] });
const cleanDates = (dates) => Object.fromEntries(Object.entries(dates || {}).filter(([, v]) => v && v.date));
const rowPayload = ({ key, dates, ...r }) => ({ ...r, company: r.company.trim(), dates: cleanDates(dates) });

function toPayload(f) {
  return { title: f.title.trim(), area: f.area, molecule: (f.molecule || "").trim(), auto_estimate: f.auto_estimate,
    include_premissas: f.include_premissas, rows: f.rows.filter((r) => r.company.trim()).map(rowPayload) };
}
function fromServer(t) {
  const rows = (t.rows || []).map((r) => ({ ...newRow(), ...r, key: newKey(),
    dates: Object.fromEntries(Object.entries(r.dates || {}).map(([k, v]) => [k, { date: (v.date || "").slice(0, 7), estimated: !!v.estimated }])) }));
  return { title: t.title, area: t.area, molecule: t.molecule || "", auto_estimate: !!t.auto_estimate,
    include_premissas: !!t.include_premissas, rows: rows.length ? rows : [newRow()] };
}
/* Produto da Base de dados -> linha da timeline */
function baseToRow(b, keep = {}) {
  const dates = {};
  ETAPAS.forEach(([k]) => { const v = b.dates?.[k]; if (v?.date) dates[k] = { date: v.date.slice(0, 7), estimated: !!v.estimated }; });
  return { ...newRow(), ...keep, company: b.company, brand: b.product_name || "", product_type: b.product_type,
    form: b.form || "Não informada", priority: b.priority || "Ordinária", dates };
}
const sameProduct = (r, b) => norm(r.company) === norm(b.company) && norm(r.brand) === norm(b.product_name);

function Preview({ data }) {
  const pts = data.products.flatMap((p) => p.points.map((x) => x.date));
  if (!pts.length) return null;
  const y0 = Number(pts.reduce((a, b) => (a < b ? a : b)).slice(0, 4)); const y1 = Number(pts.reduce((a, b) => (a > b ? a : b)).slice(0, 4));
  const start = Date.UTC(y0, 0, 1); const span = Date.UTC(y1 + 1, 0, 1) - start;
  const X = (iso) => ((dayMs(iso) - start) / span) * 100;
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

/* Lista de produtos da Base para preencher uma linha */
function BasePicker({ base, molecule, form, onPick, onClose }) {
  const [q, setQ] = useState("");
  const list = useMemo(() => {
    const m = norm(molecule);
    return base
      .filter((b) => !q || norm(`${b.company} ${b.product_name} ${b.molecule} ${b.form}`).includes(norm(q)))
      .map((b) => ({ b, score: (m && norm(b.molecule) === m ? 2 : 0) + (form && form !== "Não informada" && b.form === form ? 1 : 0) }))
      .sort((x, y) => y.score - x.score || x.b.molecule.localeCompare(y.b.molecule) || x.b.company.localeCompare(y.b.company))
      .slice(0, 40);
  }, [base, q, molecule, form]);
  return (
    <div className="picker" role="dialog" aria-label="Escolher produto da base">
      <div className="picker-head">
        <input type="search" autoFocus placeholder="Buscar empresa, produto, molécula ou forma" value={q} onChange={(e) => setQ(e.target.value)} />
        <button type="button" className="ghost" onClick={onClose}>Fechar</button>
      </div>
      {!list.length ? <p className="muted small">Nenhum produto desta área na Base de dados. Cadastre na aba Base de dados.</p> : (
        <ul className="picker-list">{list.map(({ b, score }) => {
          const n = ETAPAS.filter(([k]) => b.dates?.[k]?.date).length;
          return (
            <li key={b.id}><button type="button" onClick={() => onPick(b)}>
              <span><b>{b.company}</b>{b.product_name ? ` · ${b.product_name}` : ""}</span>
              <span className="small muted">{b.molecule} · {b.form} · {n} {n === 1 ? "data" : "datas"}</span>
              {score >= 2 && <span className="pill green">mesma molécula</span>}
            </button></li>);
        })}</ul>)}
    </div>);
}

function RowEditor({ r, i, total, meta, update, move, dup, remove, isNew, editor, base, molecule, onSaveBase }) {
  const ref = useRef(null); const companyRef = useRef(null);
  const [picking, setPicking] = useState(false);
  useEffect(() => {
    if (!isNew || !ref.current) return;
    ref.current.scrollIntoView?.({ behavior: "smooth", block: "center" });
    const t = setTimeout(() => companyRef.current?.focus({ preventScroll: true }), 350);
    return () => clearTimeout(t);
  }, [isNew]);
  const set = (k) => (v) => update({ ...r, [k]: v });
  const setDate = (k, patch) => update({ ...r, dates: { ...r.dates, [k]: { date: "", estimated: false, ...r.dates[k], ...patch } } });
  const pick = (b) => { update(baseToRow(b, { key: r.key, label: r.label, grp: r.grp, is_libbs: r.is_libbs, presentations: r.presentations })); setPicking(false); };
  return (
    <div ref={ref} className={`card mrow ${r.is_libbs ? "libbs" : ""} ${isNew ? "row-new" : ""}`}>
      <div className="mrow-head"><b>Linha {i + 1}{r.company ? ` · ${r.company}` : ""}</b>
        {editor && <div className="actions">
          <button type="button" className="ghost" onClick={() => setPicking((p) => !p)} aria-expanded={picking}>⤓ Preencher da base</button>
          <button type="button" className="ghost" disabled={!r.company.trim()} onClick={() => onSaveBase(r)} title="Salva as datas desta linha na Base de dados">Salvar na base</button>
          <button type="button" className="ghost icon" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Mover para cima" title="Mover para cima">↑</button>
          <button type="button" className="ghost icon" disabled={i === total - 1} onClick={() => move(i, 1)} aria-label="Mover para baixo" title="Mover para baixo">↓</button>
          <button type="button" className="ghost" onClick={() => dup(i)}>Duplicar</button>
          <button type="button" className="ghost danger" disabled={total === 1} onClick={() => remove(i)}>Remover</button>
        </div>}
      </div>
      {picking && <BasePicker base={base} molecule={molecule} form={r.form} onPick={pick} onClose={() => setPicking(false)} />}
      <div className="grid-form">
        <L t="Empresa *" hint="Digite ou escolha da lista."><input ref={companyRef} list="tc-companies" value={r.company} maxLength={80} onChange={(e) => set("company")(e.target.value)} placeholder="ex.: EMS" /></L>
        <L t="Produto" tip={H.produto}><input value={r.brand} maxLength={80} onChange={(e) => set("brand")(e.target.value)} placeholder="ex.: Rexulti" /></L>
        <L t="Forma farmacêutica" tip={H.forma}><Sel value={r.form} onChange={set("form")} options={meta.formas} /></L>
        <L t="Tipo" tip={H.tipo}><Sel value={r.product_type} onChange={set("product_type")} options={meta.tipos} /></L>
        <L t="Rótulo lateral" tip={H.rotulo}><input value={r.label} maxLength={40} onChange={(e) => set("label")(e.target.value)} placeholder="ex.: 1º Genérico" /></L>
        <L t="Apresentações" tip={H.apresentacoes}><input value={r.presentations} maxLength={160} onChange={(e) => set("presentations")(e.target.value)} placeholder="ex.: 0,5mg e 1mg" /></L>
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
  const [flash, setFlash] = useState(null); const [base, setBase] = useState([]); const [baseTick, setBaseTick] = useState(0);
  const a = useAsync(); const load = useAsync();

  useEffect(() => {
    if (isNew) return;
    load.run(async () => {
      const t = await api(`/api/timelines/${initialId}`, { fresh: true });
      const form = fromServer(t);
      setF(form); setInfo(t); setSnap(JSON.stringify(toPayload(form)));
    });
  }, [initialId]);

  const area = f?.area;
  useEffect(() => {  // produtos da Base na mesma área (sugestões)
    if (!area) return;
    let alive = true;
    api(`/api/base?area=${encodeURIComponent(area)}`).then((r) => alive && setBase(r)).catch(() => alive && setBase([]));
    return () => { alive = false; };
  }, [area, baseTick]);

  useEffect(() => { if (!flash) return; const t = setTimeout(() => setFlash(null), 2600); return () => clearTimeout(t); }, [flash]);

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
  const setRows = (rs) => setF((cur) => ({ ...cur, rows: typeof rs === "function" ? rs(cur.rows) : rs }));
  const update = (i) => (r) => setRows((rs) => rs.map((x, j) => (j === i ? r : x)));
  const move = (i, d) => setRows((rs) => { const c = [...rs]; [c[i], c[i + d]] = [c[i + d], c[i]]; return c; });
  const dup = (i) => { const k = newKey(); setRows((rs) => { const c = [...rs]; c.splice(i + 1, 0, { ...rs[i], key: k, dates: JSON.parse(JSON.stringify(rs[i].dates)) }); return c; }); setFlash(k); };
  const remove = (i) => setRows((rs) => rs.filter((_, j) => j !== i));
  const addRow = () => { const r = newRow(); setRows((rs) => [...rs, r]); setFlash(r.key); };

  // Sugestão: produtos da Base com a mesma molécula que ainda não estão na timeline
  const mol = norm(f.molecule);
  const suggestions = mol ? base.filter((b) => norm(b.molecule) === mol && !rows.some((r) => sameProduct(r, b))) : [];
  const addSuggestions = () => {
    const nr = suggestions.map((b) => baseToRow(b));
    setRows((rs) => [...rs.filter((r) => r.company.trim() || Object.keys(cleanDates(r.dates)).length), ...nr]);
    if (nr.length) setFlash(nr[0].key);
  };
  const saveRowToBase = (r) => {
    if ((f.molecule || "").trim().length < 2) { a.setErr("Preencha o campo \"Molécula\" no topo da timeline para salvar a linha na Base de dados."); return; }
    a.run(async () => {
      const res = await api("/api/base/from-timeline", { method: "POST", body: { area: f.area, molecule: f.molecule.trim(), row: rowPayload(r) } });
      setBaseTick((t) => t + 1);
      return res;
    }, (res) => (res.updated ? `${r.company}: datas atualizadas na Base de dados.` : `${r.company}: salvo na Base de dados.`));
  };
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
        ["Linhas", "Cada linha vira uma faixa do slide. Linhas sem empresa são ignoradas; linhas sem datas são salvas, mas não aparecem no PPT."],
        ["Preencher da base", "Em cada linha, escolha um produto já pesquisado na Base de dados (mesma área) e a linha é preenchida com empresa, produto, forma e datas."],
        ["Salvar na base", "Grava as datas da linha na Base de dados (usa a Molécula do topo). Se o produto já existir, só atualiza as datas."],
        ["Ordem das linhas", "No slide: primeiro o grupo Atual, depois as linhas da Libbs, depois o grupo Próximos. Dentro de cada grupo vale a ordem desta página (use ↑ ↓)."],
        ["Ordem das datas", "1ª importação ≤ submissão ≤ deferimento ≤ lançamento mínimo ≤ lançamento. A BQV fica entre a importação e o deferimento."],
        ["Completar automaticamente", H.autoEstimate],
        ["Colchetes do slide", "Cinza: 1ª importação até submissão. Azul: deferimento até lançamento mínimo. Roxo: deferimento até lançamento."],
        ["Salvar", "Grava para toda a equipe. Atalho: Ctrl+S. Se outra pessoa salvar antes de você, o sistema avisa em vez de sobrescrever."],
        ["Limite", `Até ${meta.max_rows || 30} linhas; o PPT quebra em vários slides a cada 7 linhas.`]]} />

      <fieldset disabled={!editor} className="plain">
        <div className="card grid-form">
          <L t="Título *" hint="Vira o título do slide. Ex.: Semaglutida — cenário otimista" className="span-2"><input value={f.title} maxLength={80} onChange={(e) => setF({ ...f, title: e.target.value })} /></L>
          <L t="Molécula" tip={H.molecula}><input value={f.molecule} maxLength={120} placeholder="ex.: Semaglutida" onChange={(e) => setF({ ...f, molecule: e.target.value })} /></L>
          <L t="Área" tip={H.areaTl}><Sel value={f.area} onChange={(v) => setF({ ...f, area: v })} options={meta.areas} /></L>
          <div className="field field-check"><span className="lbl">Opções</span>
            <Check checked={f.auto_estimate} onChange={(v) => setF({ ...f, auto_estimate: v })} tip={H.autoEstimate}>Completar automaticamente</Check>
            <Check checked={f.include_premissas} onChange={(v) => setF({ ...f, include_premissas: v })} tip={H.premissas}>Slide de premissas</Check>
          </div>
        </div>
        {editor && suggestions.length > 0 && (
          <div className="suggest" role="status">
            <div><b>Encontramos {suggestions.length} {suggestions.length === 1 ? "produto" : "produtos"} de {f.molecule.trim()} na Base de dados ({f.area}).</b>
              <p className="small">{suggestions.slice(0, 6).map((b) => `${b.company}${b.product_name ? ` (${b.product_name})` : ""}`).join(", ")}{suggestions.length > 6 ? "…" : ""}</p></div>
            <button type="button" onClick={addSuggestions}>Adicionar {suggestions.length === 1 ? "como linha" : "todos como linhas"}</button>
          </div>)}
        <datalist id="tc-companies">{companies.map((c) => <option key={c.id} value={c.name} />)}</datalist>
        {rows.map((r, i) => <RowEditor key={r.key} r={r} i={i} total={rows.length} meta={meta} isNew={r.key === flash} editor={editor}
          base={base} molecule={f.molecule} onSaveBase={saveRowToBase} update={update(i)} move={move} dup={dup} remove={remove} />)}
        {editor && <button type="button" className="ghost add-row" disabled={rows.length >= (meta.max_rows || 30)} onClick={addRow}>+ Adicionar linha</button>}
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
  const shown = (list || []).filter((t) => (!area || t.area === area) &&
    (!q || norm(`${t.title} ${t.molecule || ""} ${t.companies.join(" ")} ${t.updated_by}`).includes(norm(q))));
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
        "Preencha título, molécula e área. Se a Base de dados tiver produtos dessa molécula, o sistema sugere adicioná-los.",
        "Complete as linhas (ou use ⤓ Preencher da base em cada uma), confira a prévia e clique em Salvar."]}>
        Todas as timelines da equipe ficam aqui, salvas no sistema. Qualquer pessoa vê e gera o PowerPoint; editores podem criar,
        alterar, duplicar (ótimo para montar cenários diferentes) e excluir.
      </Intro>
      <Msg err={a.err} ok={a.ok} />
      <div className="filters">
        <L t="Buscar" className="grow"><input type="search" placeholder="Título, molécula, empresa ou quem editou" value={q} onChange={(e) => setQ(e.target.value)} /></L>
        <L t="Área"><Sel value={area} onChange={setArea} options={allOpt("Todas as áreas", meta.areas)} /></L>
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
              <span className="arrow" aria-hidden="true">Abrir →</span>
            </button>
            <div className="tl-actions">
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

/* ================= Benchmarks: tabela dinâmica ================= */
const DIMS = { area: "Área", form: "Forma farmacêutica", product_type: "Tipo", company: "Empresa", molecule: "Molécula", year: "Ano da etapa inicial" };
const COLS = [["n", "n", H.n], ["min", "Mínimo (m)", H.min], ["mean", "Média (m)", H.media], ["median", "Mediana (m)", H.mediana],
  ["max", "Máximo (m)", H.max], ["best", "Melhor caso", H.melhor], ["conf", "% confirmado", H.conf]];
const PIVOT_KEY = "tc_pivot_v1";
const PIVOT_DEFAULT = { dims: ["area", "form"], from: "deferimento", to: "lancamento", cols: COLS.map((c) => c[0]),
  f: { area: "", form: "", product_type: "", company: "" }, yFrom: "", yTo: "", onlyConf: false, useEst: false, sort: { k: "_dim", dir: 1 } };
const loadPivot = () => { try { return { ...PIVOT_DEFAULT, ...JSON.parse(localStorage.getItem(PIVOT_KEY) || "{}") }; } catch { return PIVOT_DEFAULT; } };

function statsOf(items) {
  const v = items.map((x) => x.m).sort((a, b) => a - b);
  const n = v.length; const mid = Math.floor(n / 2);
  const best = items.reduce((a, b) => (b.m < a.m ? b : a), items[0]);
  return { n, min: v[0], max: v[n - 1], mean: v.reduce((s, x) => s + x, 0) / n,
    median: n % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2,
    best: `${best.r.product_name || best.r.molecule} (${best.r.company})`,
    conf: items.filter((x) => x.r.confirmed).length / n };
}

function Benchmarks({ meta }) {
  const [rows, setRows] = useState(null); const [cfg, setCfg] = useState(loadPivot); const a = useAsync();
  useEffect(() => { a.run(() => api("/api/base").then(setRows)); }, []);
  useEffect(() => { try { localStorage.setItem(PIVOT_KEY, JSON.stringify(cfg)); } catch { /* ignore */ } }, [cfg]);
  const set = (patch) => setCfg((c) => ({ ...c, ...patch }));
  const setF = (k, v) => setCfg((c) => ({ ...c, f: { ...c.f, [k]: v } }));
  const toggle = (list, k) => (list.includes(k) ? list.filter((x) => x !== k) : [...list, k]);
  const order = ETAPAS.map((e) => e[0]);
  const badRange = order.indexOf(cfg.from) >= order.indexOf(cfg.to);
  const maxM = meta.janela_max || 60;

  const result = useMemo(() => {
    if (!rows || badRange) return null;
    const yF = parseInt(cfg.yFrom, 10); const yT = parseInt(cfg.yTo, 10);
    let semDatas = 0, fora = 0;
    const items = [];
    for (const r of rows) {
      if (!r.include) continue;
      if (Object.entries(cfg.f).some(([k, v]) => v && r[k] !== v)) continue;
      if (cfg.onlyConf && !r.confirmed) continue;
      const a1 = r.dates?.[cfg.from]; const b1 = r.dates?.[cfg.to];
      if (!a1?.date || !b1?.date || (!cfg.useEst && (a1.estimated || b1.estimated))) { semDatas++; continue; }
      const year = +a1.date.slice(0, 4);
      if ((yF && year < yF) || (yT && year > yT)) continue;
      const m = (dayMs(b1.date) - dayMs(a1.date)) / 86400000 / 30;
      if (m < 0 || m > maxM) { fora++; continue; }
      items.push({ r: { ...r, year: String(year) }, m });
    }
    const groups = new Map();
    for (const it of items) {
      const key = cfg.dims.map((d) => it.r[d] || "—").join("\u0001");
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(it);
    }
    let out = [...groups.entries()].map(([k, its]) => ({ dims: k.split("\u0001"), ...statsOf(its) }));
    const { k, dir } = cfg.sort;
    out.sort((x, y) => {
      if (k === "_dim" || !(k in x)) return x.dims.join(" ").localeCompare(y.dims.join(" "), "pt-BR") * dir;
      return (typeof x[k] === "string" ? x[k].localeCompare(y[k], "pt-BR") : x[k] - y[k]) * dir;
    });
    return { out, total: items.length ? statsOf(items) : null, semDatas, fora };
  }, [rows, cfg, badRange, maxM]);

  const distinct = (k) => [...new Set((rows || []).map((r) => r[k]).filter(Boolean))].sort((x, y) => x.localeCompare(y, "pt-BR"));
  const cols = COLS.filter(([k]) => cfg.cols.includes(k));
  const cell = (row, k) => (k === "n" ? row.n : k === "best" ? row.best : k === "conf" ? `${Math.round(row.conf * 100)}%` : num1(row[k]));
  const sortBy = (k) => set({ sort: { k, dir: cfg.sort.k === k ? -cfg.sort.dir : 1 } });
  const arrow = (k) => (cfg.sort.k === k ? (cfg.sort.dir === 1 ? " ▲" : " ▼") : "");
  const exportCsv = () => {
    if (!result) return;
    const esc = (v) => `"${String(v).replace(/"/g, '""')}"`;
    const head = [...cfg.dims.map((d) => DIMS[d]), ...cols.map((c) => c[1])];
    const lines = result.out.map((r) => [...r.dims, ...cols.map(([k]) => cell(r, k))]);
    if (result.total) lines.push([...cfg.dims.map((_, i) => (i === 0 ? "Total" : "")), ...cols.map(([k]) => cell(result.total, k))]);
    const title = `Intervalo: ${EV_LABEL[cfg.from]} -> ${EV_LABEL[cfg.to]} (meses)`;
    const csv = "\ufeff" + [[title], head, ...lines].map((l) => l.map(esc).join(";")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const el = document.createElement("a"); el.href = url; el.download = `benchmarks_${cfg.from}_${cfg.to}.csv`; el.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="page">
      <div className="title-row"><h2>Benchmarks</h2>
        <div className="actions">
          <button type="button" className="ghost" onClick={() => setCfg(PIVOT_DEFAULT)}>Restaurar padrão</button>
          <button type="button" disabled={!result?.out.length} onClick={exportCsv}>⬇ Exportar para Excel</button>
        </div></div>
      <Intro title="O que é esta página">
        Uma tabela dinâmica feita a partir da Base de dados. Escolha o intervalo entre duas etapas (ex.: deferimento → lançamento),
        como agrupar as linhas (área, forma farmacêutica, empresa...), quais colunas mostrar e os filtros. A configuração fica salva neste navegador.
        O padrão é Área × Forma farmacêutica, que é a mesma base usada pelo "Completar automaticamente" das timelines.
      </Intro>
      <Legend items={[["n", H.n], ["Mínimo", H.min], ["Média", H.media], ["Mediana", H.mediana], ["Máximo", H.max],
        ["Melhor caso", H.melhor], ["% confirmado", H.conf], ["(m)", "Meses: diferença em dias ÷ 30, igual à planilha."],
        ["Quem entra", `Só produtos marcados "Incluir no cálculo", com as duas datas do intervalo preenchidas e tempo entre 0 e ${maxM} meses. Datas estimadas ficam de fora, a não ser que você marque a opção.`]]} />
      <Msg err={a.err} />

      <div className="card pivot-cfg">
        <div className="pv-block"><span className="pv-title">Intervalo</span>
          <div className="pv-range">
            <L t="De"><Sel value={cfg.from} onChange={(v) => set({ from: v })} options={ETAPAS.map(([v, l]) => ({ v, l }))} /></L>
            <span className="pv-arrow" aria-hidden="true">→</span>
            <L t="Até"><Sel value={cfg.to} onChange={(v) => set({ to: v })} options={ETAPAS.map(([v, l]) => ({ v, l }))} /></L>
          </div>
          {badRange && <small className="hint err-tx">A etapa "Até" precisa vir depois da etapa "De".</small>}
        </div>
        <div className="pv-block"><span className="pv-title">Linhas da tabela <small className="muted">(na ordem em que você clicar)</small></span>
          <div className="chips">{Object.entries(DIMS).map(([k, l]) => {
            const pos = cfg.dims.indexOf(k);
            return <button key={k} type="button" className={`chip ${pos >= 0 ? "on" : ""}`} aria-pressed={pos >= 0} onClick={() => set({ dims: toggle(cfg.dims, k) })}>{pos >= 0 && <i>{pos + 1}</i>}{l}</button>;
          })}</div>
        </div>
        <div className="pv-block"><span className="pv-title">Colunas</span>
          <div className="chips">{COLS.map(([k, l]) => (
            <button key={k} type="button" className={`chip ${cfg.cols.includes(k) ? "on" : ""}`} aria-pressed={cfg.cols.includes(k)}
              onClick={() => set({ cols: COLS.map((c) => c[0]).filter((x) => (x === k ? !cfg.cols.includes(k) : cfg.cols.includes(x))) })}>{l}</button>))}</div>
        </div>
        <div className="pv-block wide"><span className="pv-title">Filtros</span>
          <div className="grid-form">
            <L t="Área"><Sel value={cfg.f.area} onChange={(v) => setF("area", v)} options={allOpt("Todas", meta.areas)} /></L>
            <L t="Forma farmacêutica"><Sel value={cfg.f.form} onChange={(v) => setF("form", v)} options={allOpt("Todas", meta.formas)} /></L>
            <L t="Tipo"><Sel value={cfg.f.product_type} onChange={(v) => setF("product_type", v)} options={allOpt("Todos", meta.tipos)} /></L>
            <L t="Empresa"><Sel value={cfg.f.company} onChange={(v) => setF("company", v)} options={allOpt("Todas", distinct("company"))} /></L>
            <L t="Ano inicial (de)"><input inputMode="numeric" placeholder="ex.: 2020" value={cfg.yFrom} onChange={(e) => set({ yFrom: e.target.value.replace(/\D/g, "").slice(0, 4) })} /></L>
            <L t="Ano inicial (até)"><input inputMode="numeric" placeholder="ex.: 2026" value={cfg.yTo} onChange={(e) => set({ yTo: e.target.value.replace(/\D/g, "").slice(0, 4) })} /></L>
            <div className="field field-check"><span className="lbl">Opções</span>
              <Check checked={cfg.onlyConf} onChange={(v) => set({ onlyConf: v })}>Só confirmados</Check>
              <Check checked={cfg.useEst} onChange={(v) => set({ useEst: v })}>Incluir datas estimadas</Check>
            </div>
          </div>
        </div>
      </div>

      {!rows ? <Skeleton rows={3} /> : !result ? null : (
        <div className="card">
          <div className="title-row"><h3>{EV_LABEL[cfg.from]} → {EV_LABEL[cfg.to]} <span className="muted small">(meses)</span></h3>
            <span className="small muted">{result.total ? result.total.n : 0} produtos no cálculo · {result.semDatas} sem as duas datas{result.fora ? ` · ${result.fora} fora da faixa 0–${maxM} meses` : ""}</span></div>
          {!result.out.length ? <p className="muted">Nenhum produto com as duas datas para esse intervalo e filtros. Ajuste os filtros ou preencha a Base de dados.</p> : (
            <table className="pivot"><thead><tr>
              {cfg.dims.map((d, i) => <th key={d}><button type="button" className="th-sort" onClick={() => sortBy("_dim")}>{DIMS[d]}{i === 0 ? arrow("_dim") : ""}</button></th>)}
              {cols.map(([k, l, tip]) => <th key={k} className="num"><button type="button" className="th-sort" onClick={() => sortBy(k === "conf" ? "conf" : k)}>{l}{arrow(k)}</button><Tip text={tip} /></th>)}
            </tr></thead>
              <tbody>{result.out.map((r, i) => (
                <tr key={i}>{r.dims.map((v, j) => <td key={j}>{v}</td>)}
                  {cols.map(([k]) => <td key={k} className={`num ${k === "min" ? "min" : k === "mean" ? "mean" : ""}`}>{cell(r, k)}</td>)}</tr>))}</tbody>
              {result.total && cfg.dims.length > 0 && <tfoot><tr>
                {cfg.dims.map((_, j) => <td key={j}>{j === 0 ? "Total" : ""}</td>)}
                {cols.map(([k]) => <td key={k} className="num">{cell(result.total, k)}</td>)}</tr></tfoot>}
            </table>)}
        </div>)}
    </div>);
}

/* ================= Base de dados ================= */
const blankBase = (companies) => ({ area: "SNC", company: companies[0]?.name || "", product_name: "", molecule: "", product_type: "Genérico",
  form: "Não informada", priority: "Ordinária", dates: {}, confirmed: false, include: true, source: "", notes: "" });

function BaseForm({ meta, companies, initial, onSave, onCancel, busy }) {
  const [f, setF] = useState(initial);
  useEffect(() => setF(initial), [initial]);
  const set = (k) => (v) => setF({ ...f, [k]: v });
  const setDate = (k, patch) => setF({ ...f, dates: { ...f.dates, [k]: { date: "", estimated: false, ...f.dates[k], ...patch } } });
  const submit = (e) => { e.preventDefault(); onSave({ ...f, dates: cleanDates(f.dates) }); };
  return (
    <form onSubmit={submit}>
      <div className="grid-form">
        <L t="Área"><Sel value={f.area} onChange={set("area")} options={meta.areas} /></L>
        <L t="Empresa" hint="Não achou? Cadastre na aba Empresas."><Sel value={f.company} onChange={set("company")} options={companies.map((c) => c.name)} /></L>
        <L t="Produto" tip={H.produto}><input value={f.product_name} maxLength={120} onChange={(e) => set("product_name")(e.target.value)} /></L>
        <L t="Molécula *"><input value={f.molecule} maxLength={120} required onChange={(e) => set("molecule")(e.target.value)} /></L>
        <L t="Forma farmacêutica" tip={H.forma}><Sel value={f.form} onChange={set("form")} options={meta.formas} /></L>
        <L t="Tipo" tip={H.tipo}><Sel value={f.product_type} onChange={set("product_type")} options={meta.tipos} /></L>
        <L t="Prioridade Anvisa" tip={H.prioridade}><Sel value={f.priority} onChange={set("priority")} options={meta.prioridades} /></L>
        <L t="Fonte (opcional)" tip={H.fonte}><input value={f.source} maxLength={200} onChange={(e) => set("source")(e.target.value)} /></L>
      </div>
      <p className="small muted dates-title">Datas (preencha só as que tiver)</p>
      <div className="dates-grid">
        {ETAPAS.map(([k, lab]) => {
          const v = f.dates[k] || { date: "", estimated: false };
          return (
            <div key={k} className={`date-cell ev-${k} ${v.date ? "filled" : ""}`}>
              <span className="lbl">{lab}</span>
              <input type="date" min="2000-01-01" max="2040-12-31" value={v.date} onChange={(e) => setDate(k, { date: e.target.value })} aria-label={lab} />
              <div className="date-actions">
                <Check checked={v.estimated} disabled={!v.date} onChange={(c) => setDate(k, { estimated: c })} tip={k === "importacao" ? H.estimado : undefined}>Estimado</Check>
                {v.date && <button type="button" className="link small" onClick={() => setDate(k, { date: "", estimated: false })}>limpar</button>}
              </div>
            </div>);
        })}
      </div>
      <div className="grid-form base-foot">
        <L t="Observação" className="span-2"><input value={f.notes} maxLength={500} onChange={(e) => set("notes")(e.target.value)} /></L>
        <div className="field field-check"><span className="lbl">Situação</span>
          <Check checked={f.confirmed} onChange={set("confirmed")} tip={H.confirmado}>Datas confirmadas</Check>
          <Check checked={f.include} onChange={set("include")} tip={H.incluir}>Incluir no cálculo</Check>
        </div>
        <div className="field field-btn"><span className="lbl" aria-hidden="true">&nbsp;</span>
          <div className="actions">{onCancel && <button type="button" className="ghost" onClick={onCancel}>Cancelar</button>}
            <button disabled={busy}>{initial.id ? "Salvar alterações" : "Adicionar à base"}</button></div></div>
      </div>
    </form>);
}

function BasePage({ meta, companies, user }) {
  const [rows, setRows] = useState(null); const [area, setArea] = useState(""); const [q, setQ] = useState("");
  const [edit, setEdit] = useState(null); const formRef = useRef(null);
  const a = useAsync(); const editor = can(user, "admin", "editor");
  const load = useCallback(() => api("/api/base", { fresh: true }).then(setRows), []);
  useEffect(() => { a.run(load); }, [load]);
  const startNew = () => { setEdit(blankBase(companies)); setTimeout(() => formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50); };
  const startEdit = (r) => { setEdit({ ...r, dates: Object.fromEntries(Object.entries(r.dates || {}).map(([k, v]) => [k, { ...v }])) });
    setTimeout(() => formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50); };
  const save = (body) => a.run(async () => {
    const { id, created_by, updated_by, updated_at, ...data } = body;
    if (id) await api(`/api/base/${id}`, { method: "PUT", body: data }); else await api("/api/base", { method: "POST", body: data });
    setEdit(null); await load();
  }, body.id ? "Produto atualizado." : "Produto adicionado à base.");
  const flags = (r, k) => a.run(async () => { await api(`/api/base/${r.id}/flags?confirmed=${k === "confirmed" ? !r.confirmed : !!r.confirmed}&include=${k === "include" ? !r.include : !!r.include}`, { method: "PUT" }); await load(); });
  const del = (r) => confirm(`Excluir ${r.company} · ${r.product_name || r.molecule} da base?`) && a.run(async () => { await api(`/api/base/${r.id}`, { method: "DELETE" }); await load(); }, "Excluído.");
  const upload = (file) => { const fd = new FormData(); fd.append("file", file);
    a.run(async () => { const r = await api("/api/base/import", { method: "POST", form: fd }); await load();
      if (r.erros.length) a.setErr(`Importadas ${r.importadas}. Erros: ${r.erros.join(" | ")}`); return r; }, (r) => `Importação concluída: ${r.importadas} produtos.`); };
  const shown = (rows || []).filter((r) => (!area || r.area === area) && (!q || norm(`${r.company} ${r.product_name} ${r.molecule} ${r.form}`).includes(norm(q))));
  const dcell = (r, k) => { const v = r.dates?.[k]; return v?.date ? <span className={v.estimated ? "est-date" : ""} title={v.estimated ? "Estimado" : "Real"}>{v.estimated ? "~" : ""}{fmt(v.date)}</span> : <span className="muted">-</span>; };
  const defLan = (r) => { const d1 = r.dates?.deferimento?.date, d2 = r.dates?.lancamento?.date; return d1 && d2 ? num1((dayMs(d2) - dayMs(d1)) / 86400000 / 30) : "-"; };
  return (
    <div className="page">
      <div className="title-row"><h2>Base de dados</h2>
        {editor && !edit && <button type="button" onClick={startNew}>+ Adicionar produto</button>}</div>
      <Intro title="O que é esta página">
        Todos os produtos já pesquisados, com as datas de cada etapa (1ª importação, BQV, submissão, deferimento e lançamento), marcadas como
        reais ou estimadas. É daqui que saem as sugestões ao montar uma timeline (mesma área e molécula), os Benchmarks e o cálculo
        automático do lançamento (área + forma farmacêutica).
      </Intro>
      <Legend items={[["Datas", "Todas opcionais. ~ na frente = data estimada (em itálico)."], ["Def. → Lanç.", "Meses entre deferimento e lançamento (dias ÷ 30)."],
        ["Forma farmacêutica", H.forma], ["Confirmado", H.confirmado], ["Incluir no cálculo", H.incluir],
        ["Importar CSV", "Colunas: area;company;product_name;molecule;product_type;form;import_date;bqv_date;submission_date;registration_date;launch_date;confirmed;source. Datas AAAA-MM-DD; coloque ~ na frente para marcar como estimada (ex.: ~2027-05-01). Colunas vazias são ignoradas."]]} />
      <Msg err={a.err} ok={a.ok} />
      {editor && edit && <div className="card" ref={formRef}><h3>{edit.id ? `Editar: ${edit.company} · ${edit.product_name || edit.molecule}` : "Novo produto na base"}</h3>
        <BaseForm meta={meta} companies={companies} initial={edit} onSave={save} onCancel={() => setEdit(null)} busy={a.busy} /></div>}
      <div className="filters">
        <L t="Buscar" className="grow"><input type="search" placeholder="Empresa, produto, molécula ou forma" value={q} onChange={(e) => setQ(e.target.value)} /></L>
        <L t="Área"><Sel value={area} onChange={setArea} options={allOpt("Todas as áreas", meta.areas)} /></L>
        {editor && <L t="Importar CSV"><input type="file" accept=".csv,text/csv" onChange={(e) => { if (e.target.files[0]) upload(e.target.files[0]); e.target.value = ""; }} /></L>}
      </div>
      {!rows ? <Skeleton rows={3} /> : !shown.length ? <div className="empty">Nenhum produto encontrado.</div> : (
        <table className="base-table"><thead><tr><th>Área</th><th>Empresa</th><th>Produto</th><th>Molécula</th><th>Forma</th><th>Tipo</th>
          {ETAPAS.map(([k, l]) => <th key={k}>{l}</th>)}<th className="num">Def. → Lanç. (m)</th>
          <th>Confirmado <Tip text={H.confirmado} /></th><th>Incluir <Tip text={H.incluir} /></th>{editor && <th />}</tr></thead>
          <tbody>{shown.map((r) => <tr key={r.id} className={r.include ? "" : "inactive"} title={r.notes || undefined}>
            <td>{r.area}</td><td>{r.company}</td><td>{r.product_name || <span className="muted">-</span>}</td><td>{r.molecule}</td><td>{r.form}</td><td>{r.product_type}</td>
            {ETAPAS.map(([k]) => <td key={k} className="nowrap">{dcell(r, k)}</td>)}<td className="num"><b>{defLan(r)}</b></td>
            <td className="center"><input type="checkbox" disabled={!editor} checked={!!r.confirmed} onChange={() => flags(r, "confirmed")} aria-label="Confirmado" /></td>
            <td className="center"><input type="checkbox" disabled={!editor} checked={!!r.include} onChange={() => flags(r, "include")} aria-label="Incluir" /></td>
            {editor && <td className="nowrap"><button type="button" className="link" onClick={() => startEdit(r)}>editar</button>
              <button type="button" className="link danger" onClick={() => del(r)}>excluir</button></td>}
          </tr>)}</tbody></table>)}
    </div>);
}

/* ================= Empresas / Fontes / Usuários ================= */
function Companies({ companies, reload, user }) {
  const [f, setF] = useState({ name: "", aliases: "" }); const a = useAsync();
  return (<div className="page"><h2>Empresas</h2>
    <Intro title="O que é esta página">
      Lista oficial de empresas. Aparece como sugestão nas timelines e evita que a mesma empresa apareça com nomes diferentes
      na Base de dados (ex.: "Brainfarma" e "Neo Química" viram "Hypera"), o que bagunçaria os benchmarks.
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
      Atalhos para os sites onde cada data é encontrada. A coleta é manual: abra a fonte, confirme a data e preencha na Base de dados ou na timeline.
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
    <Legend items={[["Administrador", "Faz tudo, inclusive gerenciar usuários."], ["Editor", "Cria, edita e exclui timelines e itens da Base de dados; edita empresas."],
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
      <section><h4>Timelines</h4><p>Clique em <b>+ Nova timeline</b>, preencha título, molécula e área. Se a Base de dados tiver produtos da mesma molécula, o sistema sugere adicioná-los. Em cada linha, <b>⤓ Preencher da base</b> traz um produto já pesquisado. <b>Salvar</b> (ou Ctrl+S) grava para a equipe; <b>⬇ Gerar PowerPoint</b> baixa o slide.</p></section>
      <section><h4>Completar automaticamente</h4><p>Só para frente: estima o deferimento (submissão + 24 meses, ou 18 se prioritária) e o lançamento mínimo/médio pela Base de dados, comparando mesma área e mesma forma farmacêutica. Datas digitadas sempre têm prioridade.</p></section>
      <section><h4>Base de dados</h4><p>Produtos já pesquisados com as datas de cada etapa (real ou estimada). Alimenta as sugestões, os Benchmarks e o cálculo automático. Dá para importar em CSV. Na timeline, <b>Salvar na base</b> grava as datas de uma linha.</p></section>
      <section><h4>Benchmarks</h4><p>Tabela dinâmica: escolha o intervalo entre etapas, como agrupar (área, forma, empresa...), as colunas e os filtros. <b>Exportar para Excel</b> baixa a tabela como está na tela.</p></section>
      <section><h4>Perfis</h4><p><b>Leitor</b> vê e gera PPT. <b>Editor</b> também cria, altera e exclui. <b>Administrador</b> também gerencia usuários.</p></section>
      <section><h4>Dicas</h4><p>Passe o mouse no <span className="tip static">?</span> para ver explicações. Use <b>Duplicar</b> para criar cenários (otimista/pessimista). Em computador compartilhado, entre sem "Mantenha conectado".</p></section>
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
  bench: "Tabela dinâmica com os tempos entre etapas", base: "Produtos pesquisados com as datas de cada etapa",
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
      api("/api/base").catch(() => {});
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
  const tabs = [["timelines", "Timelines"], ["bench", "Benchmarks"], ["base", "Base de dados"], ["comp", "Empresas"], ["src", "Fontes"]];
  const menu = <UserMenu user={user} theme={theme} setTheme={setTheme} onPassword={() => setModal("password")} onHelp={() => setModal("help")}
    onUsers={() => go("users")} onLogoutAll={logoutAll} onLogout={logout} />;
  return (
    <>
      <Header tabs={tabs} page={page} go={go} menu={menu} />
      <main key={page}>
        {page === "timelines" && <Timelines meta={meta} companies={companies} user={user} />}
        {page === "bench" && <Benchmarks meta={meta} />}
        {page === "base" && <BasePage meta={meta} companies={companies} user={user} />}
        {page === "comp" && <Companies companies={companies} reload={loadCompanies} user={user} />}
        {page === "src" && <Sources />}
        {page === "users" && user.role === "admin" && <Users user={user} />}
      </main>
      {modal === "password" && <Modal title="Alterar senha" onClose={() => setModal(null)}><PasswordForm onDone={() => setModal(null)} /></Modal>}
      {modal === "help" && <Modal title="Como usar o sistema" onClose={() => setModal(null)}><HelpGuide /></Modal>}
    </>);
}
