import { cookies } from "next/headers";
import { ACCESS, API, clearSession } from "@/lib/session";

/** Ends the session on the API (best effort) and always clears the cookies here. */
export async function POST() {
  const access = (await cookies()).get(ACCESS)?.value;
  if (access) await fetch(`${API}/auth/logout`, { method: "POST", headers: { authorization: `Bearer ${access}` }, cache: "no-store", signal: AbortSignal.timeout(4000) }).catch(() => undefined);
  await clearSession();
  return new Response(null, { status: 204 });
}
