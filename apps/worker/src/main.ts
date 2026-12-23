import { createClient, parseKey } from "@exora/db";
import { fakeConnectors } from "./connectors/fake";
import { liveConnectors } from "./connectors/live";
import { withQuota } from "./quota";
import { fakeProviders } from "./providers/fake";
import { linkedProviders } from "./providers/linked";
import { BullQueue } from "./queue/bullmq";
import { MemoryQueue } from "./queue/memory";
import type { QueuePort } from "./queue/types";
import { EmailDispatcher } from "./email/dispatcher";
import { scheduleHealthChecks } from "./email/health";
import { relayOutbox } from "./relay";
import { registerHandlers } from "./worker";

try { process.loadEnvFile(new URL("../../../.env", import.meta.url).pathname); } catch { /* real env in CI and prod */ }
if (process.env.PROVIDERS !== "fake") throw new Error("Only PROVIDERS=fake exists so far. Real providers come next; refusing to start without an explicit PROVIDERS=fake.");

const prisma = createClient();
const redis = process.env.REDIS_URL;
const queue: QueuePort = redis ? new BullQueue(redis) : new MemoryQueue(1000);
// Stand-in for the provider's delivery webhook: tell the notify queue the message arrived.
const fake = fakeProviders(async (_m, providerId) => { await queue.add({ queue: "notify", name: "delivery-receipt", data: { providerMessageId: providerId }, jobId: `receipt-${providerId}` }); });
// Linked accounts (WhatsApp, Telegram, Facebook, Sheets, webhooks). Fake unless you say CONNECTORS=live, so a dev machine cannot message real people by accident.
if (!process.env.ENCRYPTION_KEY) throw new Error("ENCRYPTION_KEY is not set. Generate one with: openssl rand -base64 32");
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
console.log(`worker started: queue=${redis ? "bullmq" : "memory"} providers=fake connectors=${live ? "LIVE" : "fake"}`);

// Email: the queue is the email_messages table. Fake connectors "accept" it in development, so the whole feature can be tried with no account.
const emails = new EmailDispatcher(prisma, connectors, parseKey(process.env.ENCRYPTION_KEY), {
  batch: Number(process.env.EMAIL_BATCH) || 10,
  log: (level, message, fields) => { if (level !== "info" || fields?.claimed) console[level === "info" ? "log" : level](`email: ${message}`, fields ?? ""); },
});
let emailRun: Promise<unknown> = Promise.resolve();
const emailTick = async () => {
  if (stopping) return;
  try { await (emailRun = emails.run()); } catch (e) { console.error("email dispatch failed", (e as Error).message); }
  setTimeout(emailTick, Number(process.env.EMAIL_POLL_MS) || 1000);
};

// Every so often, look at the mailboxes that have not been checked lately (they refresh their sign-in as part of the check).
const healthTick = async () => {
  if (stopping) return;
  try { const n = await scheduleHealthChecks(prisma); if (n) console.log("email: health checks queued", { count: n }); } catch (e) { console.error("email health scheduling failed", (e as Error).message); }
  setTimeout(healthTick, Number(process.env.EMAIL_HEALTH_MS) || 10 * 60_000);
};

let stopping = false;
const tick = async () => {
  if (stopping) return;
  try { const n = await relayOutbox(prisma, queue); if (n) console.log(`relayed ${n} outbox rows`); if (queue instanceof MemoryQueue) await queue.drain(); }
  catch (e) { console.error("relay failed", e); }
  setTimeout(tick, 1000);
};
void tick();
void emailTick();
setTimeout(healthTick, 15_000);
// Stop taking new messages, let the ones in flight finish (each send has its own timeout), then close.
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, async () => { stopping = true; emails.stop(); await emailRun.catch(() => undefined); await queue.close(); await prisma.$disconnect(); process.exit(0); });
