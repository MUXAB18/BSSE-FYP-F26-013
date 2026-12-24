import { after } from "next/server";
import { API } from "@/lib/session";

/**
 * How the web app reaches the Exora API. With API_URL set it is a separate server. Otherwise, on Vercel, the same NestJS API runs
 * inside this app: requests are handed to it directly, without going over the network.
 */
export const inProcess = !process.env.API_URL && !!(process.env.VERCEL || process.env.API_IN_PROCESS);

let app: Promise<Awaited<ReturnType<typeof import("@exora/api/src/from-env").createAppFromEnv>>> | undefined;
const nest = () => (app ??= import("@exora/api/src/from-env").then((m) => m.createAppFromEnv()).catch((e) => { app = undefined; throw e; }));

/** Work that a write has just queued (a workflow to start, a message to send) runs straight after the response. */
let running = false;
export function runQueuedWorkAfter() {
  after(async () => {
    if (running) return;
    running = true;
    try { await (await import("@exora/worker/src/tick")).tick({ budgetMs: 25_000, log: (m, d) => console.error(m, d) }); }
    catch (e) { console.error("queued work failed", e instanceof Error ? e.message : e); }
    finally { running = false; }
  });
}

/** `path` starts with the API's /v1 part already removed, for example "/health" or "/workflows?limit=5". */
export async function apiFetch(path: string, init: { method?: string; headers?: Record<string, string>; body?: Uint8Array | string; signal?: AbortSignal } = {}): Promise<Response> {
  const method = init.method ?? "GET";
  if (!inProcess) return fetch(`${API}${path}`, { method, headers: init.headers, body: init.body as BodyInit | undefined, signal: init.signal, cache: "no-store" });
  const res = await (await nest()).getHttpAdapter().getInstance().inject({ method: method as "GET", url: `/v1${path}`, headers: init.headers, payload: typeof init.body === "string" || !init.body ? init.body : Buffer.from(init.body) });
  if (method !== "GET" && method !== "HEAD" && res.statusCode < 400) runQueuedWorkAfter();
  const headers = new Headers();
  for (const [name, value] of Object.entries(res.headers)) for (const one of [value].flat()) if (one !== undefined && !["content-length", "transfer-encoding", "connection"].includes(name)) headers.append(name, String(one));
  return new Response([204, 304].includes(res.statusCode) ? null : new Uint8Array(res.rawPayload), { status: res.statusCode, headers });
}
