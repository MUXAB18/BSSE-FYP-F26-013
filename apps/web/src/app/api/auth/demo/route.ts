import { cookies } from "next/headers";
import { ACCESS, DEMO, REFRESH } from "@/lib/session";

/** Opens the sample-data workspace without an account. A browser-session cookie, nothing else. */
export async function POST() {
  const jar = await cookies();
  jar.delete(ACCESS); jar.delete(REFRESH);
  jar.set(DEMO, "1", { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" });
  return new Response(null, { status: 204 });
}
