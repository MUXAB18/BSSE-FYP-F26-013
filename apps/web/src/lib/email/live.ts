"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { api } from "@/lib/automation/api";

/**
 * Live email updates. One WebSocket per browser tab, shared by every screen that wants to know when an email or a mailbox changed.
 * The server sends only "this message is now accepted" style notes (no addresses, no text); a screen reacts by asking for the details
 * through its normal request. If the socket cannot be opened (a proxy that blocks it, a server without a database listener) every screen
 * keeps polling as before, so nothing depends on it. `useLiveStatus()` tells a screen which of the two it is in.
 */
export interface LiveNote { type: "message" | "account" | "resync" | "ready"; op?: string; id?: string; status?: string }
type Phase = "off" | "connecting" | "live";

const listeners = new Set<(n: LiveNote) => void>(), watchers = new Set<() => void>();
let phase: Phase = "off", users = 0, socket: WebSocket | null = null, timer: ReturnType<typeof setTimeout> | null = null, delay = 500, gaveUp = false;

function set(p: Phase) { if (phase !== p) { phase = p; watchers.forEach((w) => w()); } }
function emit(n: LiveNote) { listeners.forEach((l) => { try { l(n); } catch { /* one screen's mistake must not stop the others */ } }); }
function later(ms: number) { if (timer) clearTimeout(timer); timer = setTimeout(() => { timer = null; void open(); }, ms); }

async function open() {
  if (users === 0 || socket || gaveUp) return;
  set("connecting");
  let t: { ticket: string; url: string; live: boolean };
  try { t = await api.post("/email/live/ticket"); } catch { if (users > 0) { later(delay); delay = Math.min(delay * 2, 15_000); } return; }
  if (users === 0) return set("off");
  if (!t.live) { gaveUp = true; return set("off"); }            // the server has nothing to listen with: polling stays
  let ws: WebSocket;
  try { ws = new WebSocket(`${t.url}?ticket=${encodeURIComponent(t.ticket)}`); } catch { later(delay); delay = Math.min(delay * 2, 15_000); return; }
  socket = ws;
  ws.onmessage = (e) => {
    let n: LiveNote; try { n = JSON.parse(String(e.data)); } catch { return; }
    if (n.type === "ready") { delay = 500; set("live"); emit({ type: "resync" }); return; }   // anything missed while away is fetched again
    emit(n);
  };
  const lost = () => {
    if (socket !== ws) return;
    socket = null; set(users > 0 ? "connecting" : "off");
    if (users > 0) { later(delay); delay = Math.min(delay * 2, 15_000); }
  };
  ws.onclose = lost; ws.onerror = () => { try { ws.close(); } catch { /* already closed */ } };
}

/** Keeps the shared socket open while the caller is mounted. Returns the function that lets go. */
export function holdLive(): () => void {
  users++;
  if (users === 1) { gaveUp = false; delay = 500; void open(); }
  const wake = () => { if (document.visibilityState === "visible" && users > 0 && !socket && !gaveUp) { delay = 500; later(0); } };
  document.addEventListener("visibilitychange", wake); window.addEventListener("online", wake);
  return () => {
    document.removeEventListener("visibilitychange", wake); window.removeEventListener("online", wake);
    if (--users === 0) { if (timer) { clearTimeout(timer); timer = null; } const s = socket; socket = null; set("off"); try { s?.close(); } catch { /* gone */ } }
  };
}

export const onLive = (fn: (n: LiveNote) => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

/** True while the socket is open, so a screen can stop polling. */
export function useLiveStatus(): boolean {
  return useSyncExternalStore((cb) => { watchers.add(cb); return () => { watchers.delete(cb); }; }, () => phase === "live", () => false);
}

/** Calls `reload` shortly after a matching change (changes that arrive together become one reload), and again after a reconnect. */
export function useLiveReload(reload: () => void, kinds: ("message" | "account")[] = ["message", "account"]) {
  const r = useRef(reload);
  useEffect(() => { r.current = reload; });
  const key = kinds.join(",");
  useEffect(() => {
    const want = key.split(",");
    let t: ReturnType<typeof setTimeout> | null = null;
    const off = onLive((n) => {
      if (n.type !== "resync" && !want.includes(n.type)) return;
      if (t) return;
      t = setTimeout(() => { t = null; r.current(); }, 120);
    });
    return () => { off(); if (t) clearTimeout(t); };
  }, [key]);
}

/** Resolves after `ms`, or as soon as something happens to message `id`, whichever is first. */
export function sleepOrChange(ms: number, id: string): Promise<void> {
  return new Promise((res) => {
    let off = () => {};
    const t = setTimeout(() => { off(); res(); }, ms);
    off = onLive((n) => { if (n.type === "resync" || (n.type === "message" && n.id === id)) { clearTimeout(t); off(); res(); } });
  });
}
