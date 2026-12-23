"use client";

import { useMemo, useSyncExternalStore } from "react";
import { isHex, LOOK, LOOK_KEYS, onColour, type LookKey } from "./look";

const EVENT = "exora-pref";
const listen = (cb: () => void) => { window.addEventListener(EVENT, cb); return () => window.removeEventListener(EVENT, cb); };
const save = (key: string, v: string) => {
  try { if (v) localStorage.setItem(`exora-${key}`, v); else localStorage.removeItem(`exora-${key}`); } catch { /* private mode: the choice lasts for this visit */ }
  window.dispatchEvent(new Event(EVENT));
};
const root = () => document.documentElement;

/** A look preference kept on <html data-*> and in localStorage, so CSS can use it before React runs. "" is the default. */
export function usePref(key: LookKey): [string, (v: string) => void] {
  const value = useSyncExternalStore(listen, () => root().dataset[key] ?? "", () => "");
  return [value, (v) => {
    if (key === "theme") delete root().dataset.themeMode; // choosing a theme by hand ends "match my device"
    if (v) root().dataset[key] = v; else delete root().dataset[key];
    save(key, v);
  }];
}

export type ThemeMode = "light" | "dark" | "auto";
const prefersDark = () => typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
const resolveAuto = () => { if (prefersDark()) root().dataset.theme = "dark"; else delete root().dataset.theme; };

/** Light, dark, or follow the device. The page itself only ever sees data-theme="dark" or nothing. */
export function useThemeMode(): [ThemeMode, (m: ThemeMode) => void] {
  const mode = useSyncExternalStore<ThemeMode>(listen, () => (root().dataset.themeMode === "auto" ? "auto" : root().dataset.theme === "dark" ? "dark" : "light"), () => "light");
  return [mode, (m) => {
    if (m === "auto") { root().dataset.themeMode = "auto"; resolveAuto(); save("theme", "auto"); return; }
    delete root().dataset.themeMode;
    if (m === "dark") root().dataset.theme = "dark"; else delete root().dataset.theme;
    save("theme", m === "dark" ? "dark" : "");
  }];
}
/** Follows the device while "match my device" is chosen. Returns the cleanup. */
export function watchDeviceTheme() {
  const q = matchMedia("(prefers-color-scheme: dark)");
  const on = () => { if (root().dataset.themeMode === "auto") { resolveAuto(); window.dispatchEvent(new Event(EVENT)); } };
  q.addEventListener("change", on);
  return () => q.removeEventListener("change", on);
}

/** The colour picked as a custom accent, or "" when there is none. */
export function useCustomAccent(): [string, (hex: string) => void] {
  const hex = useSyncExternalStore(listen, () => { try { const v = localStorage.getItem("exora-accent-custom"); return isHex(v) ? v : ""; } catch { return ""; } }, () => "");
  return [hex, (v) => {
    if (!isHex(v)) return;
    root().style.setProperty("--custom-accent", v); root().style.setProperty("--custom-on", onColour(v));
    root().dataset.accent = "custom";
    try { localStorage.setItem("exora-accent-custom", v); } catch { /* kept for this visit only */ }
    save("accent", "custom");
  }];
}

/** Puts every look choice back to the default. */
export function resetLook() {
  for (const k of LOOK_KEYS) { delete root().dataset[k]; try { localStorage.removeItem(`exora-${k}`); } catch { /* nothing to clear */ } }
  delete root().dataset.themeMode;
  root().style.removeProperty("--custom-accent"); root().style.removeProperty("--custom-on");
  try { localStorage.removeItem("exora-accent-custom"); } catch { /* nothing to clear */ }
  window.dispatchEvent(new Event(EVENT));
}
export { LOOK };

/** A JSON preference in localStorage. Anything unreadable or of the wrong shape falls back to the default. */
export function useStored<T>(key: string, fallback: T, ok: (v: unknown) => v is T): [T, (v: T) => void] {
  const raw = useSyncExternalStore(listen, () => { try { return localStorage.getItem(`exora-${key}`); } catch { return null; } }, () => null);
  const value = useMemo(() => {
    try { const v: unknown = JSON.parse(raw ?? "null"); return ok(v) ? v : fallback; } catch { return fallback; }
  }, [raw, fallback, ok]);
  return [value, (v) => save(key, JSON.stringify(v))];
}

/** Tells every open screen that stored settings changed (used after a restore). */
export const announcePrefs = () => window.dispatchEvent(new Event(EVENT));
