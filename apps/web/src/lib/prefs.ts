"use client";

import { useMemo, useSyncExternalStore } from "react";

const EVENT = "exora-pref";
const listen = (cb: () => void) => { window.addEventListener(EVENT, cb); return () => window.removeEventListener(EVENT, cb); };
const save = (key: string, v: string) => {
  try { localStorage.setItem(`exora-${key}`, v); } catch { /* private mode: the choice lasts for this visit */ }
  window.dispatchEvent(new Event(EVENT));
};

/** A look preference kept on <html data-*> and in localStorage, so CSS can use it before React runs. "" is the default. */
export function usePref(key: "theme" | "nav" | "accent" | "density"): [string, (v: string) => void] {
  const value = useSyncExternalStore(listen, () => document.documentElement.dataset[key] ?? "", () => "");
  return [value, (v) => {
    if (v) document.documentElement.dataset[key] = v; else delete document.documentElement.dataset[key];
    save(key, v);
  }];
}

/** A JSON preference in localStorage. Anything unreadable or of the wrong shape falls back to the default. */
export function useStored<T>(key: string, fallback: T, ok: (v: unknown) => v is T): [T, (v: T) => void] {
  const raw = useSyncExternalStore(listen, () => { try { return localStorage.getItem(`exora-${key}`); } catch { return null; } }, () => null);
  const value = useMemo(() => {
    try { const v: unknown = JSON.parse(raw ?? "null"); return ok(v) ? v : fallback; } catch { return fallback; }
  }, [raw, fallback, ok]);
  return [value, (v) => save(key, JSON.stringify(v))];
}
