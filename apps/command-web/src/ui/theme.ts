/**
 * Light / dark theme for Command web. "system" follows the OS setting; "light" and "dark" pin it
 * with data-theme on <html>, which the stylesheet's tokens key off. The choice is a per-browser
 * convenience kept in localStorage (and works without it).
 */
export type ThemePref = "system" | "light" | "dark";
const KEY = "beacongrid.theme";
const listeners = new Set<() => void>();
const media = () => window.matchMedia("(prefers-color-scheme: dark)");

export function themePref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

export function resolvedTheme(): "light" | "dark" {
  const p = themePref();
  return p === "system" ? (media().matches ? "dark" : "light") : p;
}

export function applyTheme(): void {
  const p = themePref();
  if (p === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = p;
}

export function setThemePref(p: ThemePref): void {
  try {
    if (p === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, p);
  } catch {
    /* storage unavailable: applies for this page only */
  }
  applyTheme();
  if (p !== "system") document.documentElement.dataset.theme = p;
  listeners.forEach((fn) => fn());
}

export function onThemeChange(fn: () => void): () => void {
  listeners.add(fn);
  const m = media();
  m.addEventListener("change", fn);
  return () => {
    listeners.delete(fn);
    m.removeEventListener("change", fn);
  };
}

/** Current value of a CSS custom property, for canvas drawing (the map). */
export const cssVar = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();
