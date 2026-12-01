import React, { useEffect, useState, useCallback } from "react";
import { api, download, setToken, hasToken, setLogoutHandler, warmUp } from "./api.js";
import { SOURCES, sourceUrl } from "./sources.js";
import { transition } from "./transitions.js";

const EV_LABEL = { importacao: "1ª Importação", bqv: "BQV", submissao: "Submissão", deferimento: "Deferimento",
  lancamento: "Lançamento", lancamento_min: "Lançamento (mínimo)", indeferimento: "Indeferimento" };
const fmt = (iso) => (iso ? iso.split("-").reverse().join("/") : "-");
const can = (user, ...roles) => user && roles.includes(user.role);
const initials = (name = "") => name.split(" ").filter(Boolean).slice(0, 2).map((p) => p[0]).join("").toUpperCase();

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

/* Logo oficial: coloque o arquivo em frontend/public/logo-libbs.svg (ou .png e ajuste abaixo).
   Enquanto o arquivo não existir, aparece o nome "libbs" em texto. */
function Logo() {
  const [ok, setOk] = useState(true);
  return ok ? <img src="/logo-libbs.png" alt="Libbs" className="logo" onError={() => setOk(false)} />
    : <span className="logo-text" aria-label="Libbs">libbs</span>;
}

/* ---------------- Login ---------------- */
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
        <h1>Timeline Competitiva</h1><p className="muted" style={{ margin: 0 }}>Novos Produtos Varejo</p>
        <label>E-mail<input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
        <label>Senha<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
        <button disabled={a.busy}>{a.busy ? "Entrando..." : "Entrar"}</button>
        <Msg err={a.err} />
      </form>
    </div>);
}

/* ---------------- Molécula / produtos / eventos ---------------- */
function EventForm({ meta, initial, onSave, onCancel }) {
  const [f, setF] = useState(initial || { event_type: "importacao", date: "", status: "Real", source: "LogComex", evidence_url: "", notes: "" });
  const set = (k) => (v) => setF({ ...f, [k]: v });
  return (
    <form className="row-form" onSubmit={(e) => { e.preventDefault(); onSave(f); }}>
      <Sel value={f.event_type} onChange={set("event_type")} options={meta.eventos} aria-label="Evento" />
      <input type="date" value={f.date} min="2000-01-01" max="2040-12-31" onChange={(e) => set("date")(e.target.value)} required aria-label="Data" />
      <Sel value={f.status} onChange={set("status")} options={meta.status} aria-label="Status" />
      <Sel value={f.source} onChange={set("source")} options={meta.fontes} aria-label="Fonte" />
      <input placeholder="Link de evidência (https://)" value={f.evidence_url} onChange={(e) => set("evidence_url")(e.target.value)} />
      <input placeholder="Observação" value={f.notes} maxLength={1000} onChange={(e) => set("notes")(e.target.value)} />
      <button>Salvar</button>{onCancel && <button type="button" className="ghost" onClick={onCancel}>Cancelar</button>}
    </form>);
}

function ProductForm({ meta, companies, initial, onSave, onCancel }) {
  const [f, setF] = useState(initial || { company: companies[0]?.name || "", brand: "", product_type: "Genérico", priority: "Ordinária",
    label: "", presentations: "", grp: "Atual", is_libbs: false, active: true, sort_order: 0, notes: "" });
  const set = (k) => (v) => setF({ ...f, [k]: v });
  return (
    <form className="grid-form" onSubmit={(e) => { e.preventDefault(); onSave({ ...f, sort_order: Number(f.sort_order) || 0 }); }}>
      <label>Empresa<Sel value={f.company} onChange={set("company")} options={companies.map((c) => c.name)} /></label>
      <label>Marca (opcional)<input value={f.brand} maxLength={80} onChange={(e) => set("brand")(e.target.value)} /></label>
      <label>Tipo<Sel value={f.product_type} onChange={set("product_type")} options={meta.tipos} /></label>
      <label>Prioridade Anvisa<Sel value={f.priority} onChange={set("priority")} options={meta.prioridades} /></label>
      <label>Rótulo no slide<input placeholder="ex.: 1º Genérico" value={f.label} maxLength={40} onChange={(e) => set("label")(e.target.value)} /></label>
      <label>Apresentações<input placeholder="0,5mg, 1mg..." value={f.presentations} maxLength={160} onChange={(e) => set("presentations")(e.target.value)} /></label>
      <label>Grupo<Sel value={f.grp} onChange={set("grp")} options={meta.grupos} /></label>
      <label>Ordem no slide<input type="number" min="0" max="999" value={f.sort_order} onChange={(e) => set("sort_order")(e.target.value)} /></label>
      <label className="check"><input type="checkbox" checked={f.is_libbs} onChange={(e) => set("is_libbs")(e.target.checked)} />Produto Libbs</label>
      <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => set("active")(e.target.checked)} />Ativo (aparece no PPT)</label>
      <div className="actions"><button>Salvar produto</button>{onCancel && <button type="button" className="ghost" onClick={onCancel}>Cancelar</button>}</div>
    </form>);
}

function ProductCard({ p, meta, companies, user, reload, a }) {
  const [adding, setAdding] = useState(false); const [editEv, setEditEv] = useState(null); const [editP, setEditP] = useState(false);
  const pr = p.product; const b = p.benchmark; const editor = can(user, "admin", "editor");
  const save = (fn, okMsg) => a.run(async () => { await fn(); await reload(); }, okMsg);
  return (
    <div className={`card product ${pr.is_libbs ? "libbs" : ""} ${!pr.active || p.indeferido ? "inactive" : ""}`}>
      <div className="product-head">
        <div><h3>{pr.brand ? `${pr.brand} (${pr.company})` : pr.company}</h3>
          <span className="pill">{pr.product_type}</span><span className="pill">{pr.priority}</span>
          <span className="pill">{pr.grp}</span>{pr.label && <span className="pill dark">{pr.label}</span>}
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
          <div key={i} className={`pt ${pt.type} ${pt.status === "Estimado" ? "est" : ""}`} title={pt.origin}>
            <span className="dot" /><b>{EV_LABEL[pt.type]}</b><span>{fmt(pt.date)}</span><small>{pt.status}{pt.origin !== "cadastro" ? " · calculado" : ""}</small>
          </div>))}
      </div>
      <div className="kpis">
        {"importacao_submissao_meses" in p.intervals && <span>Importação → Submissão: <b>{(p.intervals.importacao_submissao_meses / 12).toFixed(1).replace(".", ",")} anos</b></span>}
        {"submissao_deferimento_meses" in p.intervals && <span>Submissão → Deferimento: <b>{p.intervals.submissao_deferimento_meses} m</b></span>}
        {"tempo_minimo_meses" in p.intervals && <span className="min">Tempo mínimo: <b>{p.intervals.tempo_minimo_meses} m</b></span>}
        {"tempo_medio_meses" in p.intervals && <span className="mean">Tempo médio: <b>{p.intervals.tempo_medio_meses} m</b></span>}
        {"deferimento_lancamento_real_meses" in p.intervals && <span>Deferimento → Lançamento: <b>{p.intervals.deferimento_lancamento_real_meses} m</b></span>}
        {b && <span className="muted">Base: {b.basis} (n={b.n}, melhor: {b.best})</span>}
      </div>

      <details>
        <summary>Datas cadastradas ({p.events.length})</summary>
        <table><thead><tr><th>Evento</th><th>Data</th><th>Status</th><th>Fonte</th><th>Evidência</th><th>Obs.</th><th>Por</th>{editor && <th />}</tr></thead>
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
          ? <EventForm meta={meta} onCancel={() => setAdding(false)} onSave={(f) => save(async () => { await api(`/api/products/${pr.id}/events`, { method: "POST", body: f }); setAdding(false); }, "Data adicionada")} />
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
          <label className="check"><input type="checkbox" checked={inactive} onChange={(e) => setInactive(e.target.checked)} />Incluir inativos/indeferidos</label>
          <button disabled={a.busy} onClick={() => a.run(() => download(`/api/molecules/${id}/ppt?include_inactive=${inactive}`, `Timeline_${m.name}.pptx`), "PPT gerado")}>⬇ Gerar PowerPoint</button>
        </div></div>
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
      <Msg err={a.err} ok={a.ok} />
      {!list ? <Skeleton rows={2} /> : <div className="tiles">{list.map((m) => (
        <button key={m.id} className="tile" onMouseEnter={() => api(`/api/molecules/${m.id}/timeline`).catch(() => {})}
          onClick={() => open(m.id)}><span className="pill">{m.area}</span><b>{m.name}</b><span className="arrow">Abrir timeline →</span></button>))}
        {!list.length && <p className="muted">Nenhuma molécula cadastrada.</p>}</div>}
      {can(user, "admin", "editor") && <form className="card row-form" onSubmit={(e) => { e.preventDefault(); a.run(async () => { await api("/api/molecules", { method: "POST", body: f }); setF({ ...f, name: "", notes: "" }); await load(); }, "Molécula criada"); }}>
        <b>Nova molécula</b><input placeholder="Nome" value={f.name} maxLength={80} onChange={(e) => setF({ ...f, name: e.target.value })} required />
        <Sel value={f.area} onChange={(v) => setF({ ...f, area: v })} options={meta.areas} />
        <input placeholder="Observações" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /><button>Criar</button></form>}
    </div>);
}

/* ---------------- Benchmarks ---------------- */
function Benchmarks() {
  const [b, setB] = useState(null); const a = useAsync();
  useEffect(() => { a.run(() => api("/api/benchmarks").then(setB)); }, []);
  if (!b) return <><Msg err={a.err} /><Skeleton rows={3} /></>;
  const T = ({ rows, first }) => (
    <table><thead><tr><th>Área</th>{first && <th>{first[0]}</th>}<th>n</th><th>Mínimo (m)</th><th>Média (m)</th><th>Mediana (m)</th><th>Máximo (m)</th><th>Melhor lançamento</th><th>% confirmado</th></tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}><td>{r.area}</td>{first && <td>{r[first[1]]}</td>}<td>{r.n}</td><td className="min">{r.min}</td><td className="mean">{r.mean}</td><td>{r.median}</td><td>{r.max}</td><td>{r.best}</td><td>{Math.round(r.confirmed_share * 100)}%</td></tr>)}</tbody></table>);
  return (
    <div className="page"><h2>Benchmarks de lançamento</h2>
      <p className="muted">Tempo entre registro/deferimento e lançamento, calculado a partir do Histórico (linhas marcadas "incluir"). Meses = dias/30.</p>
      {b.areas_sem_dados.length > 0 && <div className="msg warn">Sem histórico para: <b>{b.areas_sem_dados.join(", ")}</b>. Até preencher, o sistema usa a base da empresa ou a base geral.</div>}
      <div className="card"><h3>Por área</h3><T rows={b.by_area} /></div>
      <div className="card"><h3>Por área e tipo de produto</h3><T rows={b.by_area_type} first={["Tipo", "product_type"]} /></div>
      <div className="card"><h3>Por empresa</h3><T rows={b.by_company} first={["Empresa", "company"]} /></div>
    </div>);
}

/* ---------------- Histórico ---------------- */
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
      <Msg err={a.err} ok={a.ok} />
      {editor && <div className="card"><h3>Adicionar lançamento histórico</h3>
        <form className="grid-form" onSubmit={(e) => { e.preventDefault(); a.run(async () => { await api("/api/history", { method: "POST", body: f }); setF(blank); await load(); }, "Adicionado"); }}>
          <label>Área<Sel value={f.area} onChange={(v) => setF({ ...f, area: v })} options={meta.areas} /></label>
          <label>Empresa<Sel value={f.company} onChange={(v) => setF({ ...f, company: v })} options={companies.map((c) => c.name)} /></label>
          <label>Produto<input value={f.product_name} onChange={(e) => setF({ ...f, product_name: e.target.value })} required /></label>
          <label>Molécula<input value={f.molecule} onChange={(e) => setF({ ...f, molecule: e.target.value })} required /></label>
          <label>Tipo<Sel value={f.product_type} onChange={(v) => setF({ ...f, product_type: v })} options={meta.tipos} /></label>
          <label>Registro (deferimento)<input type="date" value={f.registration_date} onChange={(e) => setF({ ...f, registration_date: e.target.value })} required /></label>
          <label>Início comercialização<input type="date" value={f.launch_date} onChange={(e) => setF({ ...f, launch_date: e.target.value })} required /></label>
          <label>Fonte<input value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} /></label>
          <label className="check"><input type="checkbox" checked={f.confirmed} onChange={(e) => setF({ ...f, confirmed: e.target.checked })} />Data confirmada</label>
          <div className="actions"><button>Adicionar</button></div></form>
        <p className="small muted">Importar CSV (separador ; ou ,) com colunas: area;company;product_name;molecule;product_type;registration_date;launch_date;confirmed;source (datas AAAA-MM-DD)</p>
        <input type="file" accept=".csv,text/csv" onChange={(e) => e.target.files[0] && upload(e.target.files[0])} /></div>}
      {!rows ? <Skeleton rows={3} /> : <table><thead><tr><th>Área</th><th>Empresa</th><th>Produto</th><th>Molécula</th><th>Tipo</th><th>Registro</th><th>Lançamento</th><th>Meses</th><th>Confirmado</th><th>Incluir no cálculo</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id} className={r.include ? "" : "inactive"}><td>{r.area}</td><td>{r.company}</td><td>{r.product_name}</td><td>{r.molecule}</td><td>{r.product_type}</td>
          <td>{fmt(r.registration_date)}</td><td>{fmt(r.launch_date)}</td><td><b>{r.months}</b></td>
          <td><input type="checkbox" disabled={!editor} checked={!!r.confirmed} onChange={() => flags(r, "confirmed")} aria-label="Confirmado" /></td>
          <td><input type="checkbox" disabled={!editor} checked={!!r.include} onChange={() => flags(r, "include")} aria-label="Incluir" /></td></tr>)}</tbody></table>}
    </div>);
}

/* ---------------- Empresas / Fontes / Usuários / Senha ---------------- */
function Companies({ companies, reload, user }) {
  const [f, setF] = useState({ name: "", aliases: "" }); const a = useAsync();
  return (<div className="page"><h2>Empresas</h2><p className="muted">Apelidos separados por ; (ex.: Brainfarma;Neo Química) são convertidos automaticamente.</p>
    <Msg err={a.err} ok={a.ok} />
    {can(user, "admin", "editor") && <form className="card row-form" onSubmit={(e) => { e.preventDefault(); a.run(async () => { await api("/api/companies", { method: "POST", body: f }); setF({ name: "", aliases: "" }); await reload(); }, "Empresa criada"); }}>
      <input placeholder="Nome oficial" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
      <input placeholder="Apelidos (;)" value={f.aliases} onChange={(e) => setF({ ...f, aliases: e.target.value })} /><button>Adicionar</button></form>}
    <table><thead><tr><th>Empresa</th><th>Apelidos</th></tr></thead><tbody>{companies.map((c) => <tr key={c.id}><td>{c.name}</td><td className="muted">{c.aliases}</td></tr>)}</tbody></table></div>);
}

function Sources() {
  return (<div className="page"><h2>Onde consultar cada data</h2><p className="muted">A coleta é manual: abra a fonte, confirme a data e cole o link de evidência no cadastro.</p>
    <div className="tiles">{SOURCES.map((s, i) => (<a key={i} className="tile" href={sourceUrl(s, "")} target="_blank" rel="noopener noreferrer">
      <span className="pill">{EV_LABEL[s.key] || "Geral"}</span><b>{s.name}</b><span className="small">{s.what}</span><span className="small muted">{s.note}</span><span className="arrow">Abrir site →</span></a>))}</div></div>);
}

function Users({ user }) {
  const [rows, setRows] = useState(null); const [f, setF] = useState({ email: "", name: "", password: "", role: "editor" }); const a = useAsync();
  const load = useCallback(() => api("/api/users").then(setRows), []);
  useEffect(() => { a.run(load); }, [load]);
  return (<div className="page"><h2>Usuários</h2><Msg err={a.err} ok={a.ok} />
    <form className="card row-form" onSubmit={(e) => { e.preventDefault(); a.run(async () => { await api("/api/users", { method: "POST", body: f }); setF({ email: "", name: "", password: "", role: "editor" }); await load(); }, "Usuário criado"); }}>
      <input type="email" placeholder="email@libbs.com.br" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required />
      <input placeholder="Nome" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
      <input type="password" autoComplete="new-password" placeholder="Senha inicial (10+, maiúscula, número)" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required />
      <Sel value={f.role} onChange={(v) => setF({ ...f, role: v })} options={[{ v: "editor", l: "Editor" }, { v: "leitor", l: "Leitor" }, { v: "admin", l: "Admin" }]} /><button>Criar</button></form>
    {!rows ? <Skeleton rows={1} /> : <table><thead><tr><th>Nome</th><th>E-mail</th><th>Perfil</th><th>Ativo</th></tr></thead><tbody>{rows.map((r) => <tr key={r.id} className={r.active ? "" : "inactive"}>
      <td>{r.name}</td><td>{r.email}</td><td>{r.role}</td>
      <td><input type="checkbox" checked={!!r.active} disabled={r.id === user.id} onChange={() => a.run(async () => { await api(`/api/users/${r.id}/active?active=${!r.active}`, { method: "PUT" }); await load(); })} aria-label="Ativo" /></td></tr>)}</tbody></table>}</div>);
}

function Password() {
  const [f, setF] = useState({ current: "", new: "" }); const a = useAsync();
  return (<div className="page"><h2>Trocar senha</h2><Msg err={a.err} ok={a.ok} />
    <form className="card row-form" onSubmit={(e) => { e.preventDefault(); a.run(async () => { await api("/api/auth/password", { method: "POST", body: f }); setF({ current: "", new: "" }); }, "Senha alterada"); }}>
      <input type="password" autoComplete="current-password" placeholder="Senha atual" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} required />
      <input type="password" autoComplete="new-password" placeholder="Nova senha" value={f.new} onChange={(e) => setF({ ...f, new: e.target.value })} required /><button>Salvar</button></form></div>);
}

/* ---------------- Header ---------------- */
function Header({ tabs, page, go, user, logout }) {
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <a className="brand" href="/" onClick={(e) => { e.preventDefault(); go("timelines"); }}>
          <Logo /><span className="brand-divider" /><span className="brand-sub">Timeline Competitiva</span>
        </a>
        <nav className="nav" aria-label="Seções">
          {tabs.map(([k, l]) => <button key={k} className={page === k ? "active" : ""} aria-current={page === k ? "page" : undefined} onClick={() => go(k)}>{l}</button>)}
        </nav>
        <div className="user">
          <span className="avatar" aria-hidden="true">{initials(user.name)}</span>
          <span className="user-meta"><b className="small">{user.name}</b><small className="small">{user.role}</small></span>
          <button className="ghost" onClick={logout}>Sair</button>
        </div>
      </div>
    </header>);
}

/* ---------------- App ---------------- */
export default function App() {
  const [user, setUser] = useState(null); const [meta, setMeta] = useState(null); const [companies, setCompanies] = useState([]);
  const [page, setPage] = useState("timelines"); const [err, setErr] = useState("");
  const logout = useCallback(() => transition(() => { setToken(""); setUser(null); setMeta(null); }), []);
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
  const tabs = [["timelines", "Timelines"], ["bench", "Benchmarks"], ["hist", "Histórico"], ["comp", "Empresas"], ["src", "Fontes"],
    ...(user.role === "admin" ? [["users", "Usuários"]] : []), ["pwd", "Senha"]];
  return (
    <>
      <Header tabs={tabs} page={page} go={go} user={user} logout={logout} />
      <main key={page}>
        {page === "timelines" && <Molecules meta={meta} companies={companies} user={user} />}
        {page === "bench" && <Benchmarks />}
        {page === "hist" && <History meta={meta} companies={companies} user={user} />}
        {page === "comp" && <Companies companies={companies} reload={loadCompanies} user={user} />}
        {page === "src" && <Sources />}
        {page === "users" && <Users user={user} />}
        {page === "pwd" && <Password />}
      </main>
    </>);
}
