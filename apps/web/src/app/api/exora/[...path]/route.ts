import { auth } from "@clerk/nextjs/server";
import { apiFetch } from "@/lib/server/api";

/**
 * The automation screens call the Exora API through here. The browser never holds an API token: this route (server side) asks Clerk for the
 * signed-in person's session token and adds it with the company header. It adds no authority of its own: the API checks the token, the
 * membership and the permission on every call.
 */
const problem = (status: number, title: string) => Response.json({ type: "about:blank", title, status }, { status, headers: { "content-type": "application/problem+json", "cache-control": "no-store" } });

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
  const url = `/${path.map(encodeURIComponent).join("/")}${new URL(req.url).search}`;
  const send = (access: string) => apiFetch(url, {
    method: req.method, signal: AbortSignal.timeout(25_000), body: body || undefined,
    headers: { authorization: `Bearer ${access}`, ...(org ? { "x-org-id": org } : {}), ...(body ? { "content-type": "application/json" } : {}), "user-agent": req.headers.get("user-agent") ?? "exora-web" },
  });

  const { userId, getToken } = await auth();
  const access = userId ? await getToken() : null;
  if (!access) return problem(401, "Sign in to continue");
  let res: Response;
  try { res = await send(access); } catch { return problem(502, "The Exora server did not answer"); }
  const out = new Headers({ "cache-control": "no-store" });
  const type = res.headers.get("content-type");
  if (type) out.set("content-type", type);
  return new Response(res.status === 204 ? null : res.body, { status: res.status, headers: out });
}
export const maxDuration = 60;
export { forward as GET, forward as POST, forward as PUT, forward as PATCH, forward as DELETE };
