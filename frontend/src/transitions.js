// Transições entre páginas com a View Transitions API (Chrome/Edge 111+, Safari 18+, Firefox 144+).
// Navegador sem suporte ou usuário com "reduzir movimento" ativado: troca instantânea + fade leve via CSS.
import { flushSync } from "react-dom";

const reduceMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
export const supportsVT = typeof document !== "undefined" && "startViewTransition" in document;

if (supportsVT) document.documentElement.classList.add("vt");

/**
 * Executa uma troca de tela com animação.
 * @param {Function} update  função que altera o estado (ex.: () => setPage("bench"))
 * @param {"forward"|"back"|"fade"} dir  avançar (abrir molécula), voltar, ou só esmaecer (troca de aba)
 */
export function transition(update, dir = "fade") {
  if (!supportsVT || reduceMotion()) { update(); return; }
  document.documentElement.dataset.dir = dir;
  const vt = document.startViewTransition(() => flushSync(update));
  vt.finished.finally(() => { delete document.documentElement.dataset.dir; });
}
