export type Theme = "light" | "dark";
const preference = "wardia.appearance";

export function preferredTheme(): Theme {
  try {
    return localStorage.getItem(preference) === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function applyTheme(theme: Theme, persist = false) {
  document.documentElement.classList.toggle("dark", theme === "dark");
  document.documentElement.dataset.appearance = theme;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", theme === "dark" ? "#080f1c" : "#f1f1ec");
  if (persist) {
    try {
      localStorage.setItem(preference, theme);
    } catch {
      // The active page can still change appearance with storage disabled.
    }
  }
}
