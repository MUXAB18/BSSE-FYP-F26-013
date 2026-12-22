import { cookies } from "next/headers";
import { ACCESS, API, REFRESH, setTokens } from "@/lib/session";

/**
 * The automation screens call the Exora API through here. The browser holds only httpOnly cookies it cannot read, so this route
 * (server side) adds the bearer token and the company header, refreshes an expired token once, and passes the answer back. It adds no
 * authority of its own: the API checks the token, the membership and the permission on every call.
 */
type Tokens = { accessToken: string; refreshToken: string; expiresIn: number };
const problem = (status: number, title: string) => Response.json({ type: "about:blank", title, status }, { status, headers: { "content-type": "application/problem+json", "cache-control": "no-store" } });

// A refresh token works once. Several calls arrive together when a page loads, so they share one refresh, and a call that carries the
// old token a moment later reuses its result instead of presenting a used token (which the API treats as theft and signs everyone out).
const flights = new Map<string, Promise<Tokens | null>>();
const done = new Map<string, { at: number; tokens: Tokens | null }>();
function refreshOnce(token: string): Promise<Tokens | null> {
  const recent = done.get(token);
  if (recent && Date.now() - recent.at < 20_000) return Promise.resolve(recent.tokens);
  let f = flights.get(token);
  if (!f) {
    f = (async () => {
      try {
        const res = await fetch(`${API}/auth/refresh`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ refreshToken: token }), cache: "no-store", signal: AbortSignal.timeout(8000) });
        return res.ok ? ((await res.json()) as { tokens: Tokens }).tokens : null;
      } catch { return null; }
    })().then((t) => { done.set(token, { at: Date.now(), tokens: t }); if (done.size > 200) for (const [k, v] of done) if (Date.now() - v.at > 60_000) done.delete(k); return t; }).finally(() => flights.delete(token));
    flights.set(token, f);
  }
  return f;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function forward(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  if (!path.length || path.some((s) => !s || s === "." || s === ".." || /[\\/]/.test(s))) return problem(400, "Not a valid path");
  // Writes must come from our own pages: a custom header cannot be added by another site without our consent, and the origin must match.
  if (req.method !== "GET") {
    const origin = req.headers.get("origin");
    if (req.headers.get("x-exora-client") !== "web" || (origin && new URL(origin).host !== new URL(req.url).host)) return problem(403, "This request did not come from the Exora web app");
  }
  const org = req.headers.get("x-org-id");
  if (org && !UUID.test(org)) return problem(400, "The company id is not valid");
  const body = req.method === "GET" || req.method === "DELETE" ? "" : await req.text();
  const url = `${API}/${path.map(encodeURIComponent).join("/")}${new URL(req.url).search}`;
  const send = (access: string) => fetch(url, {
    method: req.method, cache: "no-store", signal: AbortSignal.timeout(25_000), body: body || undefined,
    headers: { authorization: `Bearer ${access}`, ...(org ? { "x-org-id": org } : {}), ...(body ? { "content-type": "application/json" } : {}), "user-agent": req.headers.get("user-agent") ?? "exora-web" },
  });

  const jar = await cookies();
  let access = jar.get(ACCESS)?.value;
  const refresh = jar.get(REFRESH)?.value;
  let rotated: Tokens | null = null;
  if (!access && refresh) { rotated = await refreshOnce(refresh); access = rotated?.accessToken; }
  if (!access) return problem(401, "Sign in to continue");
  let res: Response;
  try {
    res = await send(access);
    if (res.status === 401 && refresh && !rotated) { rotated = await refreshOnce(refresh); if (rotated) res = await send(rotated.accessToken); }
  } catch { return problem(502, "The Exora server did not answer"); }
  if (rotated) await setTokens(rotated, true);
  const out = new Headers({ "cache-control": "no-store" });
  const type = res.headers.get("content-type");
  if (type) out.set("content-type", type);
  return new Response(res.status === 204 ? null : res.body, { status: res.status, headers: out });
}
export { forward as GET, forward as POST, forward as PUT, forward as PATCH, forward as DELETE };
