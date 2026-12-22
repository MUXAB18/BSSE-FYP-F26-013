import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { createClient } from "@exora/db";
import { createDefaultRegistry, ImplementationRegistry, registerQualityNodes, type DefinitionRegistry } from "@exora/workflow";
import { DbPermissions, ExecutionEngine, WorkerRuntime } from "@exora/workflow/runtime";
import { TriggerRuntime } from "@exora/workflow/triggers";

/**
 * The workflow worker process. It claims jobs from the database queue and runs them through the execution engine.
 * It holds nothing that cannot be lost: kill it at any moment and another worker (or this one, restarted) picks up.
 *
 *   npm run dev:flow-worker                       start one worker (Ctrl-C stops it gracefully)
 *   FLOW_CONCURRENCY=8 npm run dev:flow-worker    more jobs at once
 *
 * Settings (environment): DATABASE_URL, FLOW_WORKER_ID, FLOW_CONCURRENCY (4), FLOW_POLL_MS (250), FLOW_LEASE_MS (30000),
 * FLOW_SWEEP_MS (5000), FLOW_MAX_RSS_MB (none), FLOW_SHUTDOWN_MS (25000), FLOW_MAX_PARALLEL_PER_EXECUTION (4),
 * FLOW_NODE_MODULES (comma separated files that export default (defs, impls) => void, to add node types),
 * FLOW_TRIGGERS (on; "off" runs only the job worker), FLOW_TRIGGER_POLL_MS (500). The trigger service copies business events into
 * the event store, starts the workflows that subscribe to them, and fires due schedules (docs/TRIGGERS.md). Any number may run at once.
 */
try { process.loadEnvFile(new URL("../../../.env", import.meta.url).pathname); } catch { /* real env in CI and prod */ }
const num = (name: string, fallback: number) => { const v = process.env[name]; if (v === undefined || v === "") return fallback; const n = Number(v); if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number`); return n; };
const log = (level: string, message: string, data?: Record<string, unknown>) => console[level === "error" ? "error" : "log"](`${new Date().toISOString()} ${level.toUpperCase()} ${message}${data ? ` ${JSON.stringify(data)}` : ""}`);

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set (see .env.example)");
const prisma = createClient();

// Node types this worker can run. The built-in control nodes and the example node are always there; others are added by modules.
const defs: DefinitionRegistry = createDefaultRegistry();
const impls = new ImplementationRegistry();
registerQualityNodes(defs, impls);
for (const file of (process.env.FLOW_NODE_MODULES ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
  const mod = (await import(pathToFileURL(resolve(file)).href)) as { default?: (d: DefinitionRegistry, i: ImplementationRegistry) => void };
  if (typeof mod.default !== "function") throw new Error(`${file} must export default (defs, impls) => void`);
  mod.default(defs, impls);
  log("info", "node module loaded", { file });
}

const engine = new ExecutionEngine(prisma, defs, impls, {
  permissions: new DbPermissions(prisma), random: Math.random, leaseMs: num("FLOW_LEASE_MS", 30_000), maxParallel: num("FLOW_MAX_PARALLEL_PER_EXECUTION", 4),
});
const runtime = new WorkerRuntime(prisma, engine, {
  workerId: process.env.FLOW_WORKER_ID, concurrency: num("FLOW_CONCURRENCY", 4), pollMs: num("FLOW_POLL_MS", 250), sweepMs: num("FLOW_SWEEP_MS", 5_000),
  maxRssMb: process.env.FLOW_MAX_RSS_MB ? num("FLOW_MAX_RSS_MB", 1024) : undefined, log, version: "flow-1",
});

const triggers = (process.env.FLOW_TRIGGERS ?? "on") === "off" ? null : new TriggerRuntime(prisma, engine, { pollMs: num("FLOW_TRIGGER_POLL_MS", 500), log });

let stopping = false;
const shutdown = async (signal: string) => {
  if (stopping) { log("warn", "second signal: exiting now; running jobs will be recovered by their lease expiring"); process.exit(1); }
  stopping = true;
  log("info", `${signal} received: finishing running jobs (up to ${num("FLOW_SHUTDOWN_MS", 25_000)} ms)`);
  try { await triggers?.stop(); const r = await runtime.stop({ timeoutMs: num("FLOW_SHUTDOWN_MS", 25_000) }); await prisma.$disconnect(); process.exit(r.abandoned ? 1 : 0); }
  catch (e) { log("error", "shutdown failed", { error: String(e) }); process.exit(1); }
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("unhandledRejection", (e) => log("error", "unhandled rejection", { error: String(e) }));
process.on("uncaughtException", (e) => { log("error", "uncaught exception", { error: String(e) }); void shutdown("uncaughtException"); });

await runtime.start();
triggers?.start();
log("info", "flow worker ready", { ...runtime.health(), triggers: triggers ? "on" : "off" });
