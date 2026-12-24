import { createClient, parseKey } from "@exora/db";
import { BullQueue } from "./queue/bullmq";
import { MemoryQueue } from "./queue/memory";
import type { QueuePort } from "./queue/types";
import { EmailDispatcher } from "./email/dispatcher";
import { scheduleHealthChecks } from "./email/health";
import { relayOutbox } from "./relay";
import { setUpDelivery } from "./delivery";

try { process.loadEnvFile(new URL("../../../.env", import.meta.url).pathname); } catch { /* real env in CI and prod */ }
if (process.env.PROVIDERS !== "fake") throw new Error("Only PROVIDERS=fake exists so far. Real providers come next; refusing to start without an explicit PROVIDERS=fake.");

const prisma = createClient();
const redis = process.env.REDIS_URL;
const queue: QueuePort = redis ? new BullQueue(redis) : new MemoryQueue(1000);
const { connectors, live } = setUpDelivery(prisma, queue);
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
