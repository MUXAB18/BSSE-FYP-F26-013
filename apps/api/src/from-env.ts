import { createClient } from "@exora/db";
import { loadRegistries, nodeModulesFromEnv } from "@exora/workflow";
import { createApp } from "./app";
import { createClerkVerifier } from "./clerk";

/** The API as this process's environment describes it. Used by the standalone server (main.ts) and by the Next.js app. */
export async function createAppFromEnv() {
const jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret) throw new Error("JWT_SECRET is not set. Generate one with: openssl rand -base64 48");

const prisma = createClient();
// On Vercel the API is part of the web app, so its public address is the site's own, under /api.
const host = process.env.VERCEL_PROJECT_PRODUCTION_URL ?? process.env.VERCEL_URL;
const apiBase = process.env.API_BASE_URL ?? (host ? `https://${host}/api` : "http://localhost:4000");
// Clerk signs people in when CLERK_SECRET_KEY is set. Our own password sign-in stays on in development (AUTH_LEGACY=0 turns it off)
// and is off in production unless AUTH_LEGACY=1, so a production API accepts Clerk sessions only.
const clerkKey = process.env.CLERK_SECRET_KEY;
const legacyAuth = process.env.NODE_ENV === "production" ? process.env.AUTH_LEGACY === "1" : process.env.AUTH_LEGACY !== "0";
if (!clerkKey && !legacyAuth) throw new Error("No way to sign in: set CLERK_SECRET_KEY, or AUTH_LEGACY=1");
// The only people who may use automation. A blank value (as in .env.example) means "not set": development then uses the demo administrator,
// production has none, so nobody can until AUTOMATION_ADMINS names them.
const automationAdmins = (process.env.AUTOMATION_ADMINS?.trim() || (process.env.NODE_ENV === "production" ? "" : "admin@exora.com")).split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
const automationOnly = (process.env.AUTOMATION_ONLY_ACCOUNTS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
return createApp(prisma, {
  jwtSecret,
  legacyAuth,
  automationAdmins,
  automationOnly,
  ...(clerkKey ? { clerk: createClerkVerifier({ secretKey: clerkKey, ...(process.env.CLERK_JWT_KEY ? { jwtKey: process.env.CLERK_JWT_KEY } : {}), authorizedParties: (process.env.CLERK_AUTHORIZED_PARTIES ?? "").split(",").map((s) => s.trim()).filter(Boolean) }) } : {}),
  // Every route is rate limited per caller. RATE_LIMIT_PER_MIN (signed in) and RATE_LIMIT_ANON_PER_MIN (no token, by address); TRUST_PROXY=1 behind the web proxy so the address is the visitor's.
  rateLimit: { max: Number(process.env.RATE_LIMIT_PER_MIN ?? 1200), anonMax: Number(process.env.RATE_LIMIT_ANON_PER_MIN ?? 240), windowMs: 60_000 },
  trustProxy: process.env.TRUST_PROXY === "1" || !!process.env.VERCEL,
  trackingBaseUrl: process.env.TRACKING_BASE_URL ?? "https://exora.example/track",
  webBaseUrl: process.env.WEB_BASE_URL ?? (host ? `https://${host}` : "http://localhost:3000"),
  freeOnly: process.env.FREE_ONLY !== "false",
  flow: await loadRegistries(nodeModulesFromEnv(), (m, d) => console.log(m, d ?? "")),
  apiBaseUrl: apiBase,
  // LISTEN needs a direct connection: a pooled address (pgbouncer) cannot hold one.
  // Vercel functions cannot hold a socket or a LISTEN connection, so screens there keep polling.
  liveDatabaseUrl: process.env.VERCEL ? undefined : process.env.DIRECT_URL || process.env.DATABASE_URL,
  encryptionKey: process.env.ENCRYPTION_KEY ?? "",
  oauth: {
    redirectUri: process.env.OAUTH_REDIRECT_URI ?? `${apiBase}/v1/connections/oauth/callback`,
    fake: process.env.OAUTH_MODE === "fake",
    ...(process.env.META_APP_ID ? { meta: { appId: process.env.META_APP_ID } } : {}),
    ...(process.env.GOOGLE_CLIENT_ID ? { google: { clientId: process.env.GOOGLE_CLIENT_ID, ...(process.env.GOOGLE_REDIRECT_URI ? { redirectUri: process.env.GOOGLE_REDIRECT_URI } : {}) } } : {}),
    ...(process.env.MICROSOFT_CLIENT_ID ? { microsoft: { clientId: process.env.MICROSOFT_CLIENT_ID, tenant: process.env.MICROSOFT_TENANT || "common", ...(process.env.MICROSOFT_REDIRECT_URI ? { redirectUri: process.env.MICROSOFT_REDIRECT_URI } : {}) } } : {}),
  },
});
}
