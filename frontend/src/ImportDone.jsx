import React, { useEffect, useMemo, useRef, useState } from "react";
import { datesText } from "./ImportCsv.jsx";
import "./importDone.css";

/* Tela de "Importação concluída": aparece no lugar da janela de importação e mostra tudo o que entrou. */
export default function ImportDone({ result, onClose, onShowInBase, onImportAgain }) {
  const ref = useRef(null);
  const [filter, setFilter] = useState("todos");
  useEffect(() => { const d = ref.current; if (d && !d.open && d.showModal) d.showModal(); }, []);
  const itens = result.itens || [];
  const shown = useMemo(() => itens.filter((i) => filter === "todos" || i.acao === filter), [itens, filter]);
  const total = result.importadas + result.atualizadas;
  const hasErr = result.erros.length > 0;

  const report = () => {
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [["Linha", "Ação", "Empresa", "Produto", "Molécula", "Área", "Tipo", "Forma", "Datas"],
      ...itens.map((i) => [i.linha, i.acao, i.empresa, i.produto, i.molecula, i.area, i.tipo, i.forma, datesText(i.datas)]),
      ...(hasErr ? [[], ["Erros"], ...result.erros.map((e) => [e])] : [])];
    const url = URL.createObjectURL(new Blob(["\ufeff" + lines.map((l) => l.map(esc).join(";")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a"); a.href = url; a.download = `importacao_${(result.arquivo || "csv").replace(/\.csv$/i, "")}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <dialog ref={ref} className="modal modal-wide done-modal" aria-labelledby="done-title"
      onCancel={(e) => { e.preventDefault(); onClose(); }} onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="modal-body">
        <div className="done-hero">
          <span className={`done-check ${hasErr ? "warn" : ""}`} aria-hidden="true">{hasErr ? "!" : "✓"}</span>
          <div>
            <h3 id="done-title">{hasErr ? "Importação concluída com avisos" : "Importação concluída"}</h3>
            <p className="muted small">{result.arquivo && <>📄 {result.arquivo} · </>}{total} {total === 1 ? "produto entrou" : "produtos entraram"} na Base de dados.</p>
          </div>
          <button type="button" className="ghost icon done-x" onClick={onClose} aria-label="Fechar">✕</button>
        </div>

        <div className="imp-kpis done-kpis">
          <span className="k-new"><b>{result.importadas}</b>novos</span>
          <span className="k-upd"><b>{result.atualizadas}</b>atualizados</span>
          <span><b>{result.ignoradas}</b>linhas puladas</span>
          <span className={hasErr ? "bad" : ""}><b>{result.erros.length}</b>com erro</span>
        </div>

        {itens.length > 0 && <>
          <div className="done-bar">
            <b>O que foi importado</b>
            <div className="chips" role="group" aria-label="Filtrar">
              {[["todos", `Todos (${itens.length})`], ["novo", `Novos (${result.importadas})`], ["atualizado", `Atualizados (${result.atualizadas})`]].map(([k, l]) => (
                <button key={k} type="button" className={`chip ${filter === k ? "on" : ""}`} aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}</button>))}
            </div>
          </div>
          <div className="done-table">
            <table><thead><tr><th>Linha</th><th>Situação</th><th>Empresa</th><th>Produto</th><th>Molécula</th><th>Área</th><th>Forma</th><th>Datas</th></tr></thead>
              <tbody>{shown.map((i) => <tr key={`${i.linha}-${i.id}`}>
                <td>{i.linha}</td><td><span className={`pill ${i.acao === "novo" ? "green" : "upd"}`}>{i.acao}</span></td>
                <td>{i.empresa}</td><td>{i.produto || <span className="muted">-</span>}</td><td>{i.molecula}</td><td>{i.area}</td>
                <td className={i.forma === "Não informada" ? "muted" : ""}>{i.forma}</td><td className="small nowrap">{datesText(i.datas)}</td></tr>)}</tbody></table>
          </div>
        </>}

        {hasErr && <div className="msg warn"><b>Estas linhas ficaram de fora (corrija no arquivo e importe só elas de novo):</b>
          <ul className="warn-list">{result.erros.map((e, i) => <li key={i}>{e}</li>)}</ul></div>}

        {itens.some((i) => i.forma === "Não informada") && <p className="small muted">Dica: produtos com forma "Não informada" entram no cálculo pela área inteira.
          Preencha a forma farmacêutica na Base de dados para melhorar as estimativas.</p>}

        <div className="actions end imp-actions">
          <button type="button" className="ghost" onClick={report}>⬇ Baixar relatório</button>
          <button type="button" className="ghost" onClick={onImportAgain}>Importar outro arquivo</button>
          <button type="button" onClick={onShowInBase} disabled={!itens.length}>Ver na Base de dados</button>
        </div>
      </div>
    </dialog>);
}
