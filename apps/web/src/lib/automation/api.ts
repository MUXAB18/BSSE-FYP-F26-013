/**
 * The browser's connection to the Exora API (docs/AUTOMATION_API.md). Requests go to /exora-api/..., which Next forwards to the API
 * (next.config.ts). Tokens live in sessionStorage, so closing the tab signs out. The company is named in X-Org-Id, and the server
 * checks membership on every call: the header is a request, never proof.
 */
export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly problems: string[] = []) { super(message); this.name = "ApiError"; }
}

export interface Tokens { accessToken: string; refreshToken: string }
export interface Stored { tokens: Tokens; orgId: string | null }
const KEY = "exora-automation-session";
export const BASE = "/exora-api/v1";

export const storage = {
  read(): Stored | null {
    try { const raw = sessionStorage.getItem(KEY); return raw ? (JSON.parse(raw) as Stored) : null; } catch { return null; }
  },
  write(v: Stored | null) {
    try { if (v) sessionStorage.setItem(KEY, JSON.stringify(v)); else sessionStorage.removeItem(KEY); } catch { /* storage blocked: the session lasts until reload */ }
  },
};

type Query = Record<string, string | number | boolean | undefined | null>;
export const queryString = (q?: Query) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q ?? {})) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

/** One place that turns a failed response (RFC 7807 problem+json from the API) into an ApiError with a sentence a person can read. */
async function fail(res: Response): Promise<never> {
  let title = `The request failed (${res.status})`, problems: string[] = [];
  try {
    const j = (await res.json()) as { title?: string; message?: string; errors?: string[] };
    title = j.title ?? j.message ?? title; problems = Array.isArray(j.errors) ? j.errors : [];
  } catch { /* not JSON: keep the generic text */ }
  throw new ApiError(res.status, title, problems);
}

let refreshing: Promise<Tokens | null> | null = null;
/** Exchanges the refresh token once; parallel callers share the one attempt, because each refresh token works a single time. */
async function refresh(): Promise<Tokens | null> {
  const s = storage.read();
  if (!s) return null;
  refreshing ??= (async () => {
    try {
      const res = await fetch(`${BASE}/auth/refresh`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ refreshToken: s.tokens.refreshToken }) });
      if (!res.ok) { storage.write(null); return null; }
      const { tokens } = (await res.json()) as { tokens: Tokens };
      storage.write({ ...s, tokens });
      return tokens;
    } catch { return null; } finally { setTimeout(() => { refreshing = null; }, 0); }
  })();
  return refreshing;
}

export interface RequestOptions { query?: Query; body?: unknown; signal?: AbortSignal; anonymous?: boolean }
export async function request<T>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, o: RequestOptions = {}): Promise<T> {
  const send = (tokens: Tokens | null, orgId: string | null) => fetch(`${BASE}${path}${queryString(o.query)}`, {
    method, signal: o.signal, cache: "no-store",
    headers: { ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(tokens && !o.anonymous ? { authorization: `Bearer ${tokens.accessToken}` } : {}), ...(orgId && !o.anonymous ? { "x-org-id": orgId } : {}) },
    body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
  });
  const s = storage.read();
  let res = await send(s?.tokens ?? null, s?.orgId ?? null);
  if (res.status === 401 && s && !o.anonymous) {
    const t = await refresh();
    if (t) res = await send(t, s.orgId);
    else window.dispatchEvent(new Event("exora:signed-out"));
  }
  if (!res.ok) return fail(res);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export const api = {
  get: <T>(path: string, query?: Query, signal?: AbortSignal) => request<T>("GET", path, { query, signal }),
  post: <T>(path: string, body?: unknown) => request<T>("POST", path, { body: body ?? {} }),
  put: <T>(path: string, body?: unknown) => request<T>("PUT", path, { body }),
  patch: <T>(path: string, body?: unknown) => request<T>("PATCH", path, { body }),
  del: <T = void>(path: string) => request<T>("DELETE", path),
};
