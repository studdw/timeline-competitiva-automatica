const BASE = (import.meta.env.VITE_API_URL || "http://localhost:8000").replace(/\/$/, "");
let token = sessionStorage.getItem("tc_token") || "";
let onLogout = () => {};

// Cache em memória das leituras (GET): trocar de aba/voltar para uma molécula fica instantâneo.
// Qualquer alteração (POST/PUT/DELETE) limpa o cache, então nunca mostra dado velho.
const cache = new Map();
const inflight = new Map();
export const clearCache = () => cache.clear();

export const setToken = (t) => { token = t; clearCache(); t ? sessionStorage.setItem("tc_token", t) : sessionStorage.removeItem("tc_token"); };
export const hasToken = () => !!token;
export const setLogoutHandler = (fn) => { onLogout = fn; };

// "Acorda" o backend do Render (plano free dorme) assim que a tela abre
export const warmUp = () => fetch(BASE + "/api/health").catch(() => {});

function msg(detail) {
  if (Array.isArray(detail)) return detail.map((d) => `${(d.loc || []).slice(-1)[0]}: ${d.msg.replace("Value error, ", "")}`).join(" · ");
  return detail || "Erro inesperado";
}

async function request(path, { method = "GET", body, form, raw } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers["Content-Type"] = "application/json";
  const res = await fetch(BASE + path, { method, headers, body: form || (body ? JSON.stringify(body) : undefined) });
  if (res.status === 401 && path !== "/api/auth/login") { setToken(""); onLogout(); throw new Error("Sessão expirada. Entre novamente."); }
  if (!res.ok) {
    let d; try { d = (await res.json()).detail; } catch { d = res.statusText; }
    throw new Error(msg(d));
  }
  return raw ? res : res.json();
}

export async function api(path, opts = {}) {
  const method = opts.method || "GET";
  if (method !== "GET") { const r = await request(path, opts); clearCache(); return r; }
  if (opts.raw || opts.fresh) return request(path, opts);
  if (cache.has(path)) return cache.get(path);
  if (inflight.has(path)) return inflight.get(path); // evita chamadas duplicadas simultâneas
  const p = request(path, opts).then((r) => { cache.set(path, r); return r; }).finally(() => inflight.delete(path));
  inflight.set(path, p);
  return p;
}

export async function download(path, filename) {
  const res = await api(path, { raw: true });
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
