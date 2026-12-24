"use client";

import { useSyncExternalStore } from "react";

/**
 * One WebSocket per tab to /api/live, while the console is open and the tab is visible. The server sends a short stamp when
 * something changed; screens that refresh on a timer reload then, and slow their timer down while the socket is up. If the
 * socket cannot be opened, nothing changes: the timers carry on.
 */
export type TokenSource = () => Promise<string | null>;
const listeners = new Set<() => void>(), watchers = new Set<() => void>();
let live = false;
const setLive = (v: boolean) => { if (live !== v) { live = v; watchers.forEach((w) => w()); } };

export const onChange = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export function useLive(): boolean {
  return useSyncExternalStore((cb) => { watchers.add(cb); return () => { watchers.delete(cb); }; }, () => live, () => false);
}

/** How often a screen should still refresh on its own: rarely while live, since changes are pushed. */
export const pollEvery = (poll: number | undefined, isLive: boolean) => (poll && isLive ? Math.max(poll * 6, 120_000) : poll);

/** Opens the connection for one company. Returns the function that closes it. */
export function connectLive(org: string, token: TokenSource, open: (url: string) => WebSocket = (u) => new WebSocket(u)): () => void {
  let ws: WebSocket | null = null, stopped = false, failures = 0, last = "";
  let retry: ReturnType<typeof setTimeout> | undefined, keep: ReturnType<typeof setInterval> | undefined;

  const hello = async (s: WebSocket) => {
    const t = await token().catch(() => null);
    if (t && s === ws && s.readyState === 1) s.send(JSON.stringify({ token: t, org }));
  };
  const start = () => {
    if (stopped || ws || document.visibilityState !== "visible") return;
    const s = open(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/live`);
    ws = s;
    s.onopen = () => { void hello(s); keep = setInterval(() => void hello(s), 40_000); };
    s.onmessage = (e) => {
      let m: { type?: string; v?: string };
      try { m = JSON.parse(String(e.data)); } catch { return; }
      if (m.type !== "stamp" || !m.v) return;
      failures = 0;
      setLive(true);
      const changed = last !== "" && last !== m.v;
      last = m.v;
      if (changed) listeners.forEach((l) => l());
    };
    s.onclose = () => {
      if (s !== ws) return;
      ws = null; clearInterval(keep); setLive(false);
      // Five tries with no answer at all (a server or network without WebSockets): leave it to the timers.
      if (!stopped && ++failures <= 5) retry = setTimeout(start, Math.min(500 * 2 ** failures, 15_000));
    };
    s.onerror = () => s.close();
  };
  const drop = () => { const s = ws; ws = null; clearTimeout(retry); clearInterval(keep); setLive(false); s?.close(); };
  const seen = () => { if (document.visibilityState === "visible") { failures = 0; start(); } else drop(); };

  document.addEventListener("visibilitychange", seen);
  start();
  return () => { stopped = true; document.removeEventListener("visibilitychange", seen); drop(); };
}
