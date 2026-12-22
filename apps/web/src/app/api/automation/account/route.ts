import { connection } from "next/server";
import { signupBody } from "@exora/shared";
import { API } from "@/lib/session";
import { sameSiteRequest, setAutomationTokens, signupOpen } from "@/lib/automation/server-session";

const FIELD: Record<string, string> = { name: "Enter your name.", email: "Enter a valid email address.", orgName: "Enter your company name (at least 2 letters)." };

/** Whether this server lets people create an automation account from the sign-in screen. */
export async function GET() {
  await connection();
  return Response.json({ open: signupOpen() }, { headers: { "cache-control": "no-store" } });
}

/** Creates an automation account and its company (the person is the owner), then signs them in with the console's own cookies. */
export async function POST(req: Request) {
  if (!sameSiteRequest(req)) return Response.json({ error: "This request did not come from the Exora web app." }, { status: 403 });
  if (!signupOpen()) return Response.json({ error: "Creating accounts is switched off on this server. Ask your company owner to invite you." }, { status: 403 });
  const parsed = signupBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    const errors: Record<string, string> = {};
    for (const i of parsed.error.issues) { const k = String(i.path[0] ?? "form"); errors[k] ??= k === "password" ? i.message : FIELD[k] ?? "Check this and try again."; }
    return Response.json({ errors }, { status: 400 });
  }
  let res: Response;
  try {
    res = await fetch(`${API}/auth/signup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(parsed.data), cache: "no-store", signal: AbortSignal.timeout(10_000) });
  } catch {
    return Response.json({ error: "Cannot reach the Exora server. Start the API and try again.", offline: true }, { status: 503 });
  }
  if (res.status === 409) return Response.json({ errors: { email: "An account with this email already exists. Sign in instead." } }, { status: 409 });
  if (res.status === 404) return Response.json({ error: "Password accounts are switched off on this server (AUTH_LEGACY)." }, { status: 503 });
  if (!res.ok) return Response.json({ error: "Could not create the account. Try again." }, { status: 502 });
  const data = (await res.json()) as { user: { name: string; email: string }; tokens: { accessToken: string; refreshToken: string; expiresIn: number } };
  await setAutomationTokens(data.tokens, true);
  return Response.json({ user: { name: data.user.name, email: data.user.email } }, { status: 201 });
}
