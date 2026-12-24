import { parseKey, type PrismaClient } from "@exora/db";
import { fakeConnectors } from "./connectors/fake";
import { liveConnectors } from "./connectors/live";
import { withQuota } from "./quota";
import { fakeProviders } from "./providers/fake";
import { linkedProviders } from "./providers/linked";
import type { QueuePort } from "./queue/types";
import { registerHandlers } from "./worker";

/** Connectors, providers and queue handlers for delivering messages, as the environment describes them. */
export function setUpDelivery(prisma: PrismaClient, queue: QueuePort) {
  if (!process.env.ENCRYPTION_KEY) throw new Error("ENCRYPTION_KEY is not set. Generate one with: openssl rand -base64 32");
  // Stand-in for the provider's delivery webhook: tell the notify queue the message arrived.
  const fake = fakeProviders(async (_m, providerId) => { await queue.add({ queue: "notify", name: "delivery-receipt", data: { providerMessageId: providerId }, jobId: `receipt-${providerId}` }); });
  // Linked accounts (WhatsApp, Telegram, Facebook, Sheets, webhooks). Fake unless you say CONNECTORS=live, so a dev machine cannot message real people by accident.
  const live = process.env.CONNECTORS === "live";
  const raw = live ? liveConnectors({
    redirectUri: process.env.OAUTH_REDIRECT_URI ?? "http://localhost:4000/v1/connections/oauth/callback",   // the same default as the API, which sends the person to Google with it
    ...(process.env.META_APP_ID && process.env.META_APP_SECRET ? { meta: { appId: process.env.META_APP_ID, appSecret: process.env.META_APP_SECRET } } : {}),
    ...(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET ? { google: { clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET, ...(process.env.GOOGLE_REDIRECT_URI ? { redirectUri: process.env.GOOGLE_REDIRECT_URI } : {}) } } : {}),
    ...(process.env.MICROSOFT_CLIENT_ID && process.env.MICROSOFT_CLIENT_SECRET ? { microsoft: { clientId: process.env.MICROSOFT_CLIENT_ID, clientSecret: process.env.MICROSOFT_CLIENT_SECRET, tenant: process.env.MICROSOFT_TENANT || "common", ...(process.env.MICROSOFT_REDIRECT_URI ? { redirectUri: process.env.MICROSOFT_REDIRECT_URI } : {}) } } : {}),
    // Development only: lets an SMTP account point at a mail catcher on this machine. Refused everywhere else.
    ...(process.env.SMTP_ALLOW_PRIVATE === "1" && process.env.NODE_ENV !== "production" ? { allowPrivateSmtp: true } : {}),
  }) : fakeConnectors();
  const connectors = withQuota(prisma, raw);                       // free accounts have daily caps; stay under them
  // Live: report emails and WhatsApp go out through the organisation's own linked accounts. Anything else stays fake.
  const providers = live ? linkedProviders(prisma, connectors, parseKey(process.env.ENCRYPTION_KEY), fake) : fake;
  registerHandlers(prisma, queue, providers, { trackingBaseUrl: process.env.TRACKING_BASE_URL ?? "https://exora.example/track", encryptionKey: process.env.ENCRYPTION_KEY }, connectors);
  return { connectors, live };
}
