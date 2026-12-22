import { API } from "@/lib/session";
import { callApi, problem, sameSiteRequest } from "@/lib/automation/server-session";

/**
 * The automation screens call the Exora API through here. The browser never holds an API token: this route reads the console's own httpOnly
 * cookies, renews them when they run out, and adds the company header. It adds no authority of its own: the API checks the token, the
 * membership and the permission on every call.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function forward(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  if (!path.length || path.some((s) => !s || s === "." || s === ".." || /[\\/]/.test(s))) return problem(400, "Not a valid path");
  if (req.method !== "GET" && !sameSiteRequest(req)) return problem(403, "This request did not come from the Exora web app");
  const org = req.headers.get("x-org-id");
  if (org && !UUID.test(org)) return problem(400, "The company id is not valid");
  const body = req.method === "GET" || req.method === "DELETE" ? "" : await req.text();
  const url = `${API}/${path.map(encodeURIComponent).join("/")}${new URL(req.url).search}`;
  const send = (access: string) => fetch(url, {
    method: req.method, cache: "no-store", signal: AbortSignal.timeout(25_000), body: body || undefined,
    headers: { authorization: `Bearer ${access}`, ...(org ? { "x-org-id": org } : {}), ...(body ? { "content-type": "application/json" } : {}), "user-agent": req.headers.get("user-agent") ?? "exora-web" },
  });
  let res: Response | null;
  try { res = await callApi(send); } catch { return problem(502, "The Exora server did not answer"); }
  if (!res) return problem(401, "Sign in to continue");
  const out = new Headers({ "cache-control": "no-store" });
  const type = res.headers.get("content-type");
  if (type) out.set("content-type", type);
  return new Response(res.status === 204 ? null : res.body, { status: res.status, headers: out });
}
export { forward as GET, forward as POST, forward as PUT, forward as PATCH, forward as DELETE };
