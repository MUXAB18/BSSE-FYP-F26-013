import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { apiFetch } from "@/lib/server/api";
import { clearSession, REFRESH, safeNext, setTokens } from "@/lib/session";

/** The short-lived access cookie expired: swap the refresh cookie for new tokens, then go back to the page. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const next = safeNext(url.searchParams.get("next"));
  const refreshToken = (await cookies()).get(REFRESH)?.value;
  const back = (to: string) => NextResponse.redirect(new URL(to, url));
  if (!refreshToken) return back(`/login?next=${encodeURIComponent(next)}`);
  try {
    const res = await apiFetch("/auth/refresh", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ refreshToken }), signal: AbortSignal.timeout(8000) });
    if (res.ok) {
      const { tokens } = (await res.json()) as { tokens: { accessToken: string; refreshToken: string; expiresIn: number } };
      await setTokens(tokens, true);
      return back(next);
    }
    if (res.status !== 401) return back(`/login?next=${encodeURIComponent(next)}&reason=server`);
  } catch {
    return back(`/login?next=${encodeURIComponent(next)}&reason=server`);
  }
  await clearSession();
  return back(`/login?next=${encodeURIComponent(next)}`);
}
