import { startLoading, stopLoading, buttonBusy } from "./ux.js";

const BASE = (import.meta.env.VITE_API_URL || "http://localhost:8000").replace(/\/$/, "");
const KEY = "tc_token";

// "Mantenha conectado" marcado -> localStorage (30 dias); desmarcado -> sessionStorage (8 horas, some ao fechar a aba)
const store = {
  get: (s) => { try { return s.getItem(KEY) || ""; } catch { return ""; } },
  set: (s, v) => { try { s.setItem(KEY, v); } catch { /* navegador bloqueou */ } },
  del: (s) => { try { s.removeItem(KEY); } catch { /* ignore */ } },
};
const ls = typeof localStorage !== "undefined" ? localStorage : null;
const ss = typeof sessionStorage !== "undefined" ? sessionStorage : null;
let remembered = !!(ls && store.get(ls));
let token = (ls && store.get(ls)) || (ss && store.get(ss)) || "";
let onLogout = () => {};

const cache = new Map();
const inflight = new Map();
export const clearCache = () => cache.clear();

export function setToken(t, remember = remembered) {
  token = t; remembered = remember; clearCache();
  if (ls) store.del(ls); if (ss) store.del(ss);
  if (t) store.set(remember ? ls : ss, t);
}
export const hasToken = () => !!token;
export const setLogoutHandler = (fn) => { onLogout = fn; };
export const warmUp = () => fetch(BASE + "/api/health").catch(() => {});

function msg(detail) {
  if (Array.isArray(detail)) return detail.map((d) => `${(d.loc || []).slice(-1)[0]}: ${d.msg.replace("Value error, ", "")}`).join(" · ");
  return detail || "Erro inesperado";
}

async function request(path, { method = "GET", body, form, raw, quiet } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers["Content-Type"] = "application/json";
  const release = method !== "GET" || raw ? buttonBusy() : () => {};
  if (!quiet) startLoading();
  let res;
  try {
    res = await fetch(BASE + path, { method, headers, body: form || (body ? JSON.stringify(body) : undefined) });
  } catch {
    throw new Error("Sem conexão com o servidor. Verifique a internet ou tente de novo em alguns segundos.");
  } finally {
    if (!quiet) stopLoading();
    release();
  }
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
  if (inflight.has(path)) return inflight.get(path);
  const p = request(path, opts).then((r) => { cache.set(path, r); return r; }).finally(() => inflight.delete(path));
  inflight.set(path, p);
  return p;
}

async function saveBlob(res, filename) {
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export async function download(path, filename) {
  await saveBlob(await api(path, { raw: true }), filename);
}
export async function downloadPost(path, body, filename) {
  await saveBlob(await request(path, { method: "POST", body, raw: true }), filename);
}
