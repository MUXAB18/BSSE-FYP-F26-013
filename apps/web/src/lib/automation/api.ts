/**
 * The browser's connection to the Exora API (docs/AUTOMATION_API.md). Calls go to /api/exora/..., a route on this app that asks Clerk for the
 * signed-in person's session token (on the server) and forwards the call to the API. Scripts on the page never see an API token. The company
 * is named in X-Org-Id; the server checks membership on every call, so the header is a request, never proof.
 */
export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly problems: string[] = [], /** A machine-readable reason some refusals carry (for example `confirmation_required`). */ readonly code?: string) { super(message); this.name = "ApiError"; }
}

export const BASE = "/api/exora";
const ORG_KEY = "exora-automation-org";

let activeOrg: string | null = null;
export const orgStore = {
  get: () => activeOrg,
  set(id: string | null) { activeOrg = id; try { if (id) localStorage.setItem(ORG_KEY, id); else localStorage.removeItem(ORG_KEY); } catch { /* storage blocked: the choice lasts until reload */ } },
  remembered(): string | null { try { return localStorage.getItem(ORG_KEY); } catch { return null; } },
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
  let title = `The request failed (${res.status})`, problems: string[] = [], code: string | undefined;
  try {
    const j = (await res.json()) as { title?: string; message?: string; errors?: string[]; issues?: { code?: unknown } };
    title = j.title ?? j.message ?? title; problems = Array.isArray(j.errors) ? j.errors : [];
    if (j.issues && typeof j.issues === "object" && typeof j.issues.code === "string") code = j.issues.code;
  } catch { /* not JSON: keep the generic text */ }
  throw new ApiError(res.status, title, problems, code);
}

export interface RequestOptions { query?: Query; body?: unknown; signal?: AbortSignal; noCompany?: boolean }
export async function request<T>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, o: RequestOptions = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}${queryString(o.query)}`, {
      method, signal: o.signal, cache: "no-store",
      headers: { "x-exora-client": "web", ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(activeOrg && !o.noCompany ? { "x-org-id": activeOrg } : {}) },
      body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
    });
  } catch (e) {
    if (o.signal?.aborted) throw e;
    throw new ApiError(0, "Could not reach the Exora server.");
  }
  if (res.status === 401) window.dispatchEvent(new Event("exora:signed-out"));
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
