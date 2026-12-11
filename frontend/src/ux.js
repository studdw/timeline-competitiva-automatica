// ux.js | Feedback visual no padrão do New Products Hub:
// - barra fina verde no topo quando uma chamada ao servidor passa de 250 ms (não pisca em respostas rápidas);
// - bolinha de carregando dentro do botão clicado, que fica travado contra clique duplo;
// - avisos (toasts) que aparecem no topo sem bloquear a tela e somem sozinhos.

let pending = 0, showTimer = null, bar = null;
function ensureBar() {
  if (bar || typeof document === "undefined") return bar;
  bar = document.createElement("div");
  bar.className = "top-progress"; bar.setAttribute("aria-hidden", "true");
  bar.innerHTML = "<span></span>";
  document.body.appendChild(bar);
  return bar;
}
export function startLoading() {
  pending++;
  if (pending === 1) {
    clearTimeout(showTimer);
    showTimer = setTimeout(() => { const b = ensureBar(); b && b.classList.add("on"); }, 250);
  }
}
export function stopLoading() {
  pending = Math.max(0, pending - 1);
  if (pending === 0) {
    clearTimeout(showTimer);
    if (bar && bar.classList.contains("on")) { bar.classList.add("done"); setTimeout(() => bar && bar.classList.remove("on", "done"), 300); }
  }
}

// Botão que disparou a ação: guarda o último clique (até 600 ms antes da chamada ao servidor)
let lastBtn = null, lastAt = 0;
if (typeof document !== "undefined") {
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("button");
    if (b && !b.classList.contains("link") && !b.closest(".nav") && !b.closest(".umenu-pop")) { lastBtn = b; lastAt = Date.now(); }
  }, true);
}
export function buttonBusy() {
  const b = lastBtn && Date.now() - lastAt < 600 ? lastBtn : null;
  lastBtn = null;
  if (!b || !b.isConnected || b.classList.contains("is-loading")) return () => {};
  const t = setTimeout(() => { b.classList.add("is-loading"); b.setAttribute("aria-busy", "true"); }, 150);
  const wasDisabled = b.disabled; b.disabled = true;
  return () => { clearTimeout(t); b.classList.remove("is-loading"); b.removeAttribute("aria-busy"); if (b.isConnected) b.disabled = wasDisabled; };
}

// Toasts
let host = null, seq = 0;
function ensureHost() {
  if (host || typeof document === "undefined") return host;
  host = document.createElement("div");
  host.className = "toast-host"; host.setAttribute("role", "status"); host.setAttribute("aria-live", "polite");
  document.body.appendChild(host);
  return host;
}
export function toast(message, type = "ok", ms = 4500) {
  const h = ensureHost(); if (!h || !message) return;
  const id = `t${++seq}`;
  const el = document.createElement("div");
  el.className = `toast ${type}`; el.id = id;
  const icon = type === "err" ? "!" : type === "warn" ? "!" : "✓";
  el.innerHTML = `<span class="toast-ic" aria-hidden="true">${icon}</span><span class="toast-tx"></span><button type="button" class="toast-x" aria-label="Fechar aviso">✕</button>`;
  el.querySelector(".toast-tx").textContent = String(message);
  const close = () => { el.classList.add("out"); setTimeout(() => el.remove(), 220); };
  el.querySelector(".toast-x").addEventListener("click", close);
  h.appendChild(el);
  while (h.children.length > 4) h.firstChild.remove();
  if (ms) setTimeout(close, type === "err" ? ms + 3000 : ms);
}
