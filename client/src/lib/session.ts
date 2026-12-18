import { COOKIE_NAME } from "@shared/const";

export function sessionHeaders(): Record<string, string> {
  try {
    const prefix = COOKIE_NAME + "=";
    const cookie = sessionStorage.getItem("manus-cookie")?.split(";")
      .map(value => value.trim()).find(value => value.startsWith(prefix));
    const token = cookie?.slice(prefix.length);
    if (token) return { Authorization: "Bearer " + token };
  } catch { /* Cookie-only browser. */ }
  return {};
}

export function returnToLogin() {
  try { sessionStorage.removeItem("manus-cookie"); } catch {}
  try { localStorage.removeItem("manus-runtime-user-info"); } catch {}
  if (window.location.pathname !== "/login") window.location.replace("/login");
}
