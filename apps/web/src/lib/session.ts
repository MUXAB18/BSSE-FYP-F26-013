import { cookies } from "next/headers";

/** Where the API lives. Called from the server only. */
export const API = process.env.API_URL ?? "http://127.0.0.1:4000/v1";
export const ACCESS = "exora_access", REFRESH = "exora_refresh", DEMO = "exora_demo";

/** Only same-site paths, so a crafted link cannot send someone to another site after sign-in. */
export const safeNext = (n: string | null | undefined) => (n && n.startsWith("/") && !n.startsWith("//") && !n.startsWith("/\\") ? n : "/dashboard");

const base = { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" } as const;

export async function setTokens(t: { accessToken: string; refreshToken: string; expiresIn: number }, keep: boolean) {
  const jar = await cookies();
  jar.set(ACCESS, t.accessToken, { ...base, maxAge: Math.max(60, t.expiresIn) });
  jar.set(REFRESH, t.refreshToken, { ...base, ...(keep ? { maxAge: 60 * 60 * 24 * 30 } : {}) });
  jar.delete(DEMO);
}
export async function clearSession() {
  const jar = await cookies();
  for (const k of [ACCESS, REFRESH, DEMO]) jar.delete(k);
}
