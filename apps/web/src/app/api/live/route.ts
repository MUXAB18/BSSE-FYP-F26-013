import { upgradeWebSocket } from "@vercel/functions";
import type { RawData } from "ws";
import { apiFetch } from "@/lib/server/api";

/**
 * Live updates for the automation console, over a WebSocket (Vercel only; elsewhere the screens just keep refreshing).
 * The browser's first message, and one every 40 seconds after it, is `{ token, org }`: its Clerk session token and company.
 * Nothing is taken from cookies, so another site cannot open a useful connection. Every few seconds this asks the API, with
 * that token, whether anything changed; the API checks the sign-in, membership and permission each time. Only a hash is sent.
 */
export const maxDuration = 300;
const EVERY_MS = 4_000, FIRST_MESSAGE_MS = 10_000, LIFETIME_MS = 285_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: Request) {
  if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
  const origin = req.headers.get("origin");
  if (origin && new URL(origin).host !== req.headers.get("host")) return new Response("Forbidden", { status: 403 });

  return upgradeWebSocket((ws) => {
    let creds: { token: string; org: string } | null = null, last = "", busy = false, closed = false;
    const check = async () => {
      if (!creds || busy || closed) return;
      busy = true;
      try {
        const res = await apiFetch("/automation-stamp", { headers: { authorization: `Bearer ${creds.token}`, "x-org-id": creds.org } });
        if (res.status === 401 || res.status === 403) { ws.close(4401, "Sign in again"); return; }
        if (!res.ok) return;
        const { v } = (await res.json()) as { v: string };
        if (v !== last && !closed) { last = v; ws.send(JSON.stringify({ type: "stamp", v })); }
      } catch (e) { console.error("live check failed", e instanceof Error ? e.message : e); }
      finally { busy = false; }
    };
    const timer = setInterval(check, EVERY_MS);
    const silent = setTimeout(() => { if (!creds) ws.close(4408, "No sign-in received"); }, FIRST_MESSAGE_MS);
    const end = setTimeout(() => ws.close(1000, "Reconnect"), LIFETIME_MS);
    ws.on("message", (data: RawData) => {
      try {
        const m = JSON.parse(String(data)) as { token?: unknown; org?: unknown };
        if (typeof m.token !== "string" || typeof m.org !== "string" || !UUID.test(m.org)) return ws.close(4400, "Not understood");
        const first = !creds;
        creds = { token: m.token, org: m.org };
        if (first) void check();
      } catch { ws.close(4400, "Not understood"); }
    });
    ws.on("close", () => { closed = true; clearInterval(timer); clearTimeout(silent); clearTimeout(end); });
    ws.on("error", () => ws.terminate());
  }, { maxPayload: 16 * 1024 });
}
