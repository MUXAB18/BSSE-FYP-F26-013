import { clearSession } from "@/lib/session";

/** Clears the demo workspace and any old password-sign-in cookies. Clerk ends its own session in the browser (see the sign-out button). */
export async function POST() {
  await clearSession();
  return new Response(null, { status: 204 });
}
