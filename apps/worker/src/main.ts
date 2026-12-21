import { createClient, parseKey } from "@exora/db";
import { fakeConnectors } from "./connectors/fake";
import { liveConnectors } from "./connectors/live";
import { withQuota } from "./quota";
import { fakeProviders } from "./providers/fake";
import { linkedProviders } from "./providers/linked";
import { BullQueue } from "./queue/bullmq";
import { MemoryQueue } from "./queue/memory";
import type { QueuePort } from "./queue/types";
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
  redirectUri: process.env.OAUTH_REDIRECT_URI,
  ...(process.env.META_APP_ID && process.env.META_APP_SECRET ? { meta: { appId: process.env.META_APP_ID, appSecret: process.env.META_APP_SECRET } } : {}),
  ...(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET ? { google: { clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET } } : {}),
}) : fakeConnectors();
const connectors = withQuota(prisma, raw);                       // free accounts have daily caps; stay under them
// Live: report emails and WhatsApp go out through the organisation's own linked accounts. Anything else stays fake.
const providers = live ? linkedProviders(prisma, connectors, parseKey(process.env.ENCRYPTION_KEY), fake) : fake;
registerHandlers(prisma, queue, providers, { trackingBaseUrl: process.env.TRACKING_BASE_URL ?? "https://exora.example/track", encryptionKey: process.env.ENCRYPTION_KEY }, connectors);
console.log(`worker started: queue=${redis ? "bullmq" : "memory"} providers=fake connectors=${live ? "LIVE" : "fake"}`);

let stopping = false;
const tick = async () => {
  if (stopping) return;
  try { const n = await relayOutbox(prisma, queue); if (n) console.log(`relayed ${n} outbox rows`); if (queue instanceof MemoryQueue) await queue.drain(); }
  catch (e) { console.error("relay failed", e); }
  setTimeout(tick, 1000);
};
void tick();
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, async () => { stopping = true; await queue.close(); await prisma.$disconnect(); process.exit(0); });
