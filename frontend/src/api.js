const BASE = (import.meta.env.VITE_API_URL || "http://localhost:8000").replace(/\/$/, "");
let token = sessionStorage.getItem("tc_token") || "";
let onLogout = () => {};

export const setToken = (t) => { token = t; t ? sessionStorage.setItem("tc_token", t) : sessionStorage.removeItem("tc_token"); };
export const hasToken = () => !!token;
export const setLogoutHandler = (fn) => { onLogout = fn; };

function msg(detail) {
  if (Array.isArray(detail)) return detail.map((d) => `${(d.loc || []).slice(-1)[0]}: ${d.msg.replace("Value error, ", "")}`).join(" · ");
  return detail || "Erro inesperado";
}

export async function api(path, { method = "GET", body, form, raw } = {}) {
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

export async function download(path, filename) {
  const res = await api(path, { raw: true });
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
