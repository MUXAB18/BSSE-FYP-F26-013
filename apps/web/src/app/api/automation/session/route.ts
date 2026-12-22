import { z } from "zod";
import { API } from "@/lib/session";
import { callApi, clearAutomationSession, sameSiteRequest, setAutomationTokens } from "@/lib/automation/server-session";

const body = z.object({ email: z.string().trim().email().max(254), password: z.string().min(1).max(128), keep: z.boolean().optional() }).strict();
const refuse = () => Response.json({ error: "This request did not come from the Exora web app." }, { status: 403 });

/**
 * Signs in to the automation console with its own email and password (a password account on the Exora API). The tokens go into httpOnly cookies
 * for this console only. The API is called from here, on the server, so the browser never holds a token and there is no CORS.
 */
export async function POST(req: Request) {
  if (!sameSiteRequest(req)) return refuse();
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Enter your email and password." }, { status: 400 });
  const { email, password, keep } = parsed.data;
  let res: Response;
  try {
    res = await fetch(`${API}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }), cache: "no-store", signal: AbortSignal.timeout(8000) });
  } catch {
    return Response.json({ error: "Cannot reach the Exora server. Start the API and try again.", offline: true }, { status: 503 });
  }
  if (res.status === 401) return Response.json({ error: "Wrong email or password." }, { status: 401 });
  if (res.status === 429) return Response.json({ error: "Too many attempts. Try again in a few minutes." }, { status: 429 });
  if (res.status === 404) return Response.json({ error: "Password sign-in is switched off on this server (AUTH_LEGACY)." }, { status: 503 });
  if (!res.ok) return Response.json({ error: "Sign in failed. Try again." }, { status: 502 });
  const data = (await res.json()) as { user: { name: string; email: string }; tokens: { accessToken: string; refreshToken: string; expiresIn: number } };
  await setAutomationTokens(data.tokens, !!keep);
  return Response.json({ user: { name: data.user.name, email: data.user.email } });
}

/** Signs out: ends the session on the API (so the refresh token stops working) and clears this console's cookies. */
export async function DELETE(req: Request) {
  if (!sameSiteRequest(req)) return refuse();
  try { await callApi((access) => fetch(`${API}/auth/logout`, { method: "POST", headers: { authorization: `Bearer ${access}` }, cache: "no-store", signal: AbortSignal.timeout(8000) })); } catch { /* the server is away: the cookies are cleared anyway */ }
  await clearAutomationSession();
  return new Response(null, { status: 204 });
}
