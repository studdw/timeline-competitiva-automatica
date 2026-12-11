import React, { useEffect, useRef, useState } from "react";
import { api, download } from "./api.js";

const ETAPA = { importacao: "Importação", bqv: "BQV", submissao: "Submissão", deferimento: "Registro", lancamento: "Lançamento" };
const COL = { area: "Área", company: "Empresa", product_name: "Produto", molecule: "Molécula", product_type: "Tipo",
  form: "Forma farmacêutica", priority: "Prioridade", import_date: "1ª importação", bqv_date: "BQV", submission_date: "Submissão",
  registration_date: "Registro", launch_date: "Lançamento", confirmed: "Confirmado", include: "Incluir", source: "Fonte", notes: "Observação" };
export const fmtD = (v) => { const d = typeof v === "string" ? v : v?.date; return d ? `${v?.estimated ? "~" : ""}${d.split("-").reverse().join("/")}` : "-"; };
export const datesText = (datas) => Object.entries(datas || {}).map(([k, v]) => `${ETAPA[k] || k} ${fmtD(v)}`).join(" · ") || "-";

/* Janela de importação: tutorial + padrões + conferência. Ao importar, fecha e chama onDone(resultado),
   que abre a tela de Concluído (ImportDone.jsx). */
export default function ImportCsv({ meta, onClose, onDone }) {
  const ref = useRef(null); const fileRef = useRef(null);
  const [file, setFile] = useState(null); const [drag, setDrag] = useState(false);
  const [opt, setOpt] = useState({ area: "", product_type: "", form: "", confirmed: false, source: "" });
  const [check, setCheck] = useState(null);
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  useEffect(() => { const d = ref.current; if (d && !d.open && d.showModal) d.showModal(); }, []);

  const send = async (dryRun) => {
    if (!file) return;
    setErr(""); setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      Object.entries(opt).forEach(([k, v]) => fd.append(k, String(v)));
      fd.append("dry_run", String(dryRun));
      const r = await api("/api/base/import", { method: "POST", form: fd });
      if (dryRun) setCheck(r);
      else { ref.current?.close?.(); onDone(r); }  // fecha a importação e abre o Concluído
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const pick = (f) => { if (!f) return; setFile(f); setCheck(null); setErr(""); };
  const set = (k) => (e) => { const v = e.target.type === "checkbox" ? e.target.checked : e.target.value; setOpt((o) => ({ ...o, [k]: v })); setCheck(null); };
  const total = check ? check.importadas + check.atualizadas : 0;

  return (
    <dialog ref={ref} className="modal modal-wide" aria-labelledby="imp-title"
      onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }} onClick={(e) => { if (e.target === ref.current && !busy) onClose(); }}>
      <div className="modal-body">
        <div className="modal-head"><h3 id="imp-title">Importar produtos (CSV)</h3>
          <button type="button" className="ghost icon" onClick={onClose} disabled={busy} aria-label="Fechar">✕</button></div>

        <ol className="imp-steps">
          <li><b>Prepare a planilha no Excel.</b> Pode usar a sua planilha de sempre (ex.: Laboratório, Produto, Molécula, Registro na Anvisa,
            Início da comercialização) ou o modelo pronto. Uma linha por produto; colunas que o sistema não usa são ignoradas.
            <div className="imp-row"><button type="button" className="ghost" onClick={() => download("/api/base/import/template", "modelo_base_de_dados.csv").catch((e) => setErr(e.message))}>⬇ Baixar modelo</button></div></li>
          <li><b>Salve como CSV.</b> No Excel: <i>Arquivo → Salvar como → "CSV UTF-8 (separado por vírgulas)"</i>. O sistema também aceita
            ponto e vírgula e o CSV comum do Excel.</li>
          <li><b>Escolha os padrões</b> para o que não estiver no arquivo (ex.: a sua planilha não tem a coluna Área).</li>
          <li><b>Selecione o arquivo e clique em Conferir.</b> Nada é gravado até você clicar em Importar.</li>
        </ol>

        <details className="legend imp-help"><summary>Como escrever datas, colunas aceitas e regras</summary>
          <dl>
            <div><dt>Datas</dt><dd>11/08/2025, 08/2025, ago/26, ago/2026 ou 2025-08-11. Mês sem dia vira dia 01. Coloque <b>~</b> na frente para marcar como estimada (ex.: ~ago/27).</dd></div>
            <div><dt>Colunas reconhecidas</dt><dd>Área · Laboratório/Empresa · Produto/Marca · Molécula/Princípio ativo · Tipo · Forma farmacêutica · Prioridade · 1ª importação · BQV · Submissão/Protocolo · Registro na Anvisa/Deferimento · Início da comercialização/Lançamento · Confirmado · Fonte · Observação.</dd></div>
            <div><dt>Linhas puladas</dt><dd>Linhas sem empresa e sem molécula (em branco, totais, médias) são ignoradas sem erro.</dd></div>
            <div><dt>Duplicados</dt><dd>Se o produto já existe (mesma área, empresa, molécula e produto), as datas são atualizadas, sem duplicar.</dd></div>
            <div><dt>Empresas</dt><dd>A empresa precisa estar cadastrada na aba Empresas (apelidos como "Ache" ou "Brainfarma" são reconhecidos).</dd></div>
          </dl>
        </details>

        <div className="grid-form imp-opts">
          <label className="field"><span className="lbl">Área (se o arquivo não tiver)</span>
            <select value={opt.area} onChange={set("area")}><option value="">Usar a coluna do arquivo</option>{meta.areas.map((a) => <option key={a}>{a}</option>)}</select></label>
          <label className="field"><span className="lbl">Tipo (se não tiver)</span>
            <select value={opt.product_type} onChange={set("product_type")}><option value="">Genérico</option>{meta.tipos.map((a) => <option key={a}>{a}</option>)}</select></label>
          <label className="field"><span className="lbl">Forma farmacêutica (se não tiver)</span>
            <select value={opt.form} onChange={set("form")}><option value="">Não informada</option>{meta.formas.filter((f) => f !== "Não informada").map((a) => <option key={a}>{a}</option>)}</select></label>
          <label className="field"><span className="lbl">Fonte (opcional)</span>
            <input value={opt.source} maxLength={200} placeholder="ex.: Planilha Aché - PMB" onChange={set("source")} /></label>
          <div className="field field-check"><span className="lbl">Situação</span>
            <label className="check"><input type="checkbox" checked={opt.confirmed} onChange={set("confirmed")} /><span>Datas já conferidas</span></label></div>
        </div>

        <div className={`dropzone ${drag ? "drag" : ""} ${file ? "has" : ""}`} role="button" tabIndex={0}
          onClick={() => fileRef.current?.click()} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileRef.current?.click(); } }}
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); pick(e.dataTransfer.files[0]); }}>
          <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={(e) => { pick(e.target.files[0]); e.target.value = ""; }} />
          {file ? <><b>📄 {file.name}</b><span className="small muted">Clique para trocar o arquivo</span></>
            : <><b>Arraste o arquivo CSV aqui</b><span className="small muted">ou clique para escolher</span></>}
        </div>

        {err && <div className="msg err" role="alert">{err}</div>}

        {check && (
          <div className="imp-result" aria-live="polite">
            <div className="imp-kpis">
              <span><b>{check.importadas}</b>serão criados</span>
              <span><b>{check.atualizadas}</b>serão atualizados</span>
              <span><b>{check.ignoradas}</b>linhas puladas</span>
              <span className={check.erros.length ? "bad" : ""}><b>{check.erros.length}</b>com erro</span>
            </div>
            <p className="small muted">Colunas reconhecidas: {check.colunas_reconhecidas.map((c) => COL[c] || c).join(", ")}
              {check.colunas_ignoradas.length > 0 && <> · ignoradas: {check.colunas_ignoradas.join(", ")}</>}</p>
            {check.previa.length > 0 && (
              <table className="imp-prev"><thead><tr><th>Linha</th><th>Ação</th><th>Empresa</th><th>Produto</th><th>Molécula</th><th>Área</th><th>Datas</th></tr></thead>
                <tbody>{check.previa.map((p) => <tr key={p.linha}><td>{p.linha}</td><td><span className={`pill ${p.acao === "novo" ? "green" : ""}`}>{p.acao === "novo" ? "novo" : "atualizar"}</span></td>
                  <td>{p.empresa}</td><td>{p.produto || "-"}</td><td>{p.molecula}</td><td>{p.area}</td><td className="small">{datesText(p.datas)}</td></tr>)}</tbody></table>)}
            {total > check.previa.length && <p className="small muted">Mostrando as primeiras {check.previa.length} de {total} linhas.</p>}
            {check.erros.length > 0 && <div className="msg warn"><b>Linhas com erro (ficam de fora; corrija no arquivo e importe de novo):</b>
              <ul className="warn-list">{check.erros.map((e, i) => <li key={i}>{e}</li>)}</ul></div>}
          </div>)}

        <div className="actions end imp-actions">
          <button type="button" className="ghost" onClick={onClose} disabled={busy}>Cancelar</button>
          <button type="button" className="ghost" disabled={!file || busy} onClick={() => send(true)}>{busy && !check ? "Conferindo..." : "Conferir arquivo"}</button>
          <button type="button" disabled={!check || busy || total === 0} onClick={() => send(false)}
            title={!check ? "Confira o arquivo primeiro" : ""}>{busy && check ? "Importando..." : `Importar ${total || ""} produtos`}</button>
        </div>
      </div>
    </dialog>);
}
