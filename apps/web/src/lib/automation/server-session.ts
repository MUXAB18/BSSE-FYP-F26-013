import "server-only";
import { cookies } from "next/headers";
import { API } from "@/lib/session";
import { singleFlight, type Renewal, type Tokens } from "./refresh";

/**
 * The automation console's own sign-in. It has its own cookies, apart from the Exora app's Clerk session and demo cookie, so signing in or out
 * of one never touches the other. The tokens are the API's password-account tokens (`POST /v1/auth/login`), kept httpOnly: page scripts never see them.
 */
export const ACCESS = "exora_auto_access", REFRESH = "exora_auto_refresh", KEEP = "exora_auto_keep";
const MONTH = 60 * 60 * 24 * 30;
const base = { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" } as const;

export async function setAutomationTokens(t: Tokens, keep: boolean) {
  const jar = await cookies();
  jar.set(ACCESS, t.accessToken, { ...base, maxAge: Math.max(60, t.expiresIn) });
  jar.set(REFRESH, t.refreshToken, { ...base, ...(keep ? { maxAge: MONTH } : {}) });
  jar.set(KEEP, keep ? "1" : "0", { ...base, ...(keep ? { maxAge: MONTH } : {}) });
}
export async function clearAutomationSession() {
  const jar = await cookies();
  for (const k of [ACCESS, REFRESH, KEEP]) jar.delete(k);
}

/** Creating an account makes a new company with the person as its owner. Open while developing; in production the server has to turn it on. */
export const signupOpen = () => process.env.NODE_ENV !== "production" || process.env.AUTOMATION_SIGNUP === "1";

/** Writes must come from our own pages: another site cannot add the custom header without our consent, and the origin has to match. */
export function sameSiteRequest(req: Request) {
  const origin = req.headers.get("origin");
  return req.headers.get("x-exora-client") === "web" && (!origin || new URL(origin).host === new URL(req.url).host);
}
export const problem = (status: number, title: string) => Response.json({ type: "about:blank", title, status }, { status, headers: { "content-type": "application/problem+json", "cache-control": "no-store" } });

const renew = singleFlight(async (refreshToken): Promise<Renewal> => {
  try {
    const res = await fetch(`${API}/auth/refresh`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ refreshToken }), cache: "no-store", signal: AbortSignal.timeout(8000) });
    if (res.ok) return ((await res.json()) as { tokens: Tokens }).tokens;
    // 401: the token was used, expired or revoked. 404: password sign-in is switched off on the server. Either way this session cannot continue.
    return res.status === 401 || res.status === 403 || res.status === 404 ? "denied" : "offline";
  } catch { return "offline"; }
});

/**
 * Runs one API call as the signed-in automation user. If the access cookie has run out it first swaps the refresh cookie for new tokens, and if the
 * API still says 401 it does that once and tries again. New tokens are saved to the cookies. Returns null when nobody is signed in, and throws
 * when the server could not be asked (the session is kept for next time).
 */
export async function callApi(send: (access: string) => Promise<Response>): Promise<Response | null> {
  const jar = await cookies();
  let access = jar.get(ACCESS)?.value ?? null;
  const refresh = jar.get(REFRESH)?.value ?? null;
  const keep = jar.get(KEEP)?.value === "1";
  let renewed: Tokens | null = null;
  const swap = async () => {
    if (!refresh) return false;
    const r = await renew(refresh);
    if (r === "offline") throw new Error("The Exora server did not answer");
    if (r === "denied") return false;
    renewed = r; access = r.accessToken; return true;
  };
  if (!access && !(await swap())) { await clearAutomationSession(); return null; }
  let res = await send(access!);
  if (res.status === 401 && !renewed) {
    if (await swap()) { await res.body?.cancel().catch(() => undefined); res = await send(access!); }
  }
  if (renewed) await setAutomationTokens(renewed, keep);
  if (res.status === 401) await clearAutomationSession();
  return res;
}
