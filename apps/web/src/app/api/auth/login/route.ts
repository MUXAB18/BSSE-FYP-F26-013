import { cookies } from "next/headers";
import { z } from "zod";

const body = z.object({ email: z.string().trim().email().max(254), password: z.string().min(1).max(128), keep: z.boolean().optional() }).strict();
const API = process.env.API_URL ?? "http://127.0.0.1:4000/v1";

/**
 * Signs in through the Exora API. The browser never sees the tokens: they are kept in httpOnly cookies,
 * so page scripts cannot read them. The API is called from here (server side), which also avoids CORS.
 */
export async function POST(req: Request) {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Enter your work email and password." }, { status: 400 });
  const { email, password, keep } = parsed.data;
  let res: Response;
  try {
    res = await fetch(`${API}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }), cache: "no-store", signal: AbortSignal.timeout(8000) });
  } catch {
    return Response.json({ error: "Cannot reach the Exora server. Start the API, or open the demo workspace.", offline: true }, { status: 503 });
  }
  if (res.status === 401) return Response.json({ error: "Wrong email or password." }, { status: 401 });
  if (res.status === 429) return Response.json({ error: "Too many attempts. Try again in a few minutes." }, { status: 429 });
  if (!res.ok) return Response.json({ error: "Sign in failed. Try again." }, { status: 502 });
  const data = (await res.json()) as { user: { id: string; name: string; email: string }; tokens: { accessToken: string; refreshToken: string; expiresIn: number } };
  const jar = await cookies();
  const base = { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" } as const;
  jar.set("exora_access", data.tokens.accessToken, { ...base, maxAge: Math.max(60, data.tokens.expiresIn) });
  jar.set("exora_refresh", data.tokens.refreshToken, { ...base, ...(keep ? { maxAge: 60 * 60 * 24 * 30 } : {}) });
  return Response.json({ user: { name: data.user.name, email: data.user.email } });
}
