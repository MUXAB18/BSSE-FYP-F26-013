import { createClient, listWorkers, queueOverview } from "@exora/db";

/** Prints the queue and worker status once: `npm run flow:status`. Read-only. */
try { process.loadEnvFile(new URL("../../../.env", import.meta.url).pathname); } catch { /* real env */ }
const prisma = createClient();
try {
  const [o, w] = await Promise.all([queueOverview(prisma), listWorkers(prisma, { includeStopped: false })]);
  console.log("Queue");
  console.log(`  by status       ${JSON.stringify(o.counts)}`);
  console.log(`  ready now       ${o.ready.count} (oldest waited ${o.ready.oldestWaitMs} ms), scheduled later: ${o.scheduled}, stuck (lease expired): ${o.stuck}`);
  console.log(`  start latency   p50 ${o.latencyMs.p50} ms, p95 ${o.latencyMs.p95} ms, max ${o.latencyMs.max} ms over ${o.latencyMs.samples} jobs`);
  console.log(`  retries         ${o.retries.jobsRetried} jobs retried, ${o.retries.averageAttempts} attempts on average, dead letters waiting: ${o.deadLetters.unresolved}`);
  console.log(`Workers (${w.length})`);
  for (const x of w) console.log(`  ${x.id}  ${x.health}  ${x.inFlight}/${x.concurrency} busy  heartbeat ${Math.round(x.heartbeatAgeMs / 1000)}s ago  ok:${x.succeeded} failed:${x.failed}${x.lastError ? `  last error: ${x.lastError}` : ""}`);
} finally { await prisma.$disconnect(); }
