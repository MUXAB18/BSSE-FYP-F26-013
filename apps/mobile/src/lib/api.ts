import { defaultApiUrl } from '@/lib/config';

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) { super(message); }
}
export class NetworkError extends Error {}

export interface Tokens { accessToken: string; refreshToken: string; expiresIn: number }
export interface TokenStore { get(): Tokens | null; set(t: Tokens | null): void }

let baseUrl = defaultApiUrl();
export const setBaseUrl = (u: string) => { baseUrl = u.replace(/\/+$/, ''); };
export const getBaseUrl = () => baseUrl;

/** The company the signed-in person is acting in. Every company route needs it as X-Org-Id. */
let orgId: string | null = null;
export const setOrg = (id: string | null) => { orgId = id; };

let store: TokenStore = (() => { let t: Tokens | null = null; return { get: () => t, set: (n) => { t = n; } }; })();
let onSignedOut: (() => void) | null = null;
export function bindAuth(s: TokenStore, signedOut: () => void) { store = s; onSignedOut = signedOut; }

async function raw(path: string, init: RequestInit & { token?: string | null }): Promise<Response> {
  const headers: Record<string, string> = { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers as Record<string, string> | undefined) };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  if (init.token && orgId) headers['X-Org-Id'] = orgId;
  try { return await fetch(`${baseUrl}${path}`, { ...init, headers }); } catch { throw new NetworkError('network'); }
}

async function toError(res: Response): Promise<ApiError> {
  let msg = res.statusText, code: string | undefined;
  try { const j = (await res.json()) as { detail?: string; title?: string; message?: string; code?: string }; msg = j.detail ?? j.message ?? j.title ?? msg; code = j.code; } catch { /* not JSON */ }
  return new ApiError(res.status, msg, code);
}

let refreshing: Promise<boolean> | null = null;
/** Rotating refresh tokens work once, so concurrent 401s must share one refresh call. */
function refresh(): Promise<boolean> {
  refreshing ??= (async () => {
    const t = store.get();
    if (!t) return false;
    try {
      const res = await raw('/v1/auth/refresh', { method: 'POST', body: JSON.stringify({ refreshToken: t.refreshToken }) });
      if (!res.ok) { if (res.status === 401) { store.set(null); onSignedOut?.(); } return false; }
      const j = (await res.json()) as { tokens: Tokens };
      store.set(j.tokens);
      return true;
    } catch { return false; } finally { setTimeout(() => { refreshing = null; }, 0); }
  })();
  return refreshing;
}

export async function api<T>(path: string, opts: { method?: string; body?: unknown; idempotencyKey?: string; auth?: boolean } = {}): Promise<T> {
  const auth = opts.auth !== false;
  const init = (): RequestInit & { token?: string | null } => ({
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
    headers: opts.idempotencyKey ? { 'Idempotency-Key': opts.idempotencyKey } : {},
    token: auth ? store.get()?.accessToken : null,
  });
  let res = await raw(path, init());
  if (res.status === 401 && auth && (await refresh())) res = await raw(path, init());
  if (!res.ok) throw await toError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}
