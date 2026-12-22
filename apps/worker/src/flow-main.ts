import { createClient } from "@exora/db";
import { loadRegistries, nodeModulesFromEnv } from "@exora/workflow";
import { ApprovalsService } from "../../api/src/approvals.service";
import { createBusinessPorts } from "../../api/src/business/ports";
import { InvoicesService } from "../../api/src/invoices.service";
import { RulesService } from "../../api/src/rules.service";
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

// Node types this worker can run: the built-ins, the quality and data nodes, the connector nodes (wired to the real
// business services through createBusinessPorts) and any FLOW_NODE_MODULES.
const { defs, impls } = await loadRegistries(nodeModulesFromEnv(), (m, d) => log("info", m, d), createBusinessPorts(prisma));

const engine = new ExecutionEngine(prisma, defs, impls, {
  permissions: new DbPermissions(prisma), random: Math.random, leaseMs: num("FLOW_LEASE_MS", 30_000), maxParallel: num("FLOW_MAX_PARALLEL_PER_EXECUTION", 4),
});
const runtime = new WorkerRuntime(prisma, engine, {
  workerId: process.env.FLOW_WORKER_ID, concurrency: num("FLOW_CONCURRENCY", 4), pollMs: num("FLOW_POLL_MS", 250), sweepMs: num("FLOW_SWEEP_MS", 5_000),
  maxRssMb: process.env.FLOW_MAX_RSS_MB ? num("FLOW_MAX_RSS_MB", 1024) : undefined, log, version: "flow-1",
});

const triggers = (process.env.FLOW_TRIGGERS ?? "on") === "off" ? null : new TriggerRuntime(prisma, engine, { pollMs: num("FLOW_TRIGGER_POLL_MS", 500), log });

// Two periodic jobs of the approval center and rules engine (Chunk 11). Each is safe to run from several workers at once: work is claimed under row locks
// and unique keys. Set the interval to 0 to switch one off.
const approvalsSvc = new ApprovalsService(prisma);
const rulesSvc = new RulesService(prisma, approvalsSvc, new InvoicesService(prisma));
const periodic: NodeJS.Timeout[] = [];
const every = (name: string, ms: number, job: () => Promise<unknown>) => {
  if (ms <= 0) return;
  let busy = false;
  const t = setInterval(() => { if (busy) return; busy = true; job().then((r) => { const o = r as Record<string, number>; if (Object.values(o).some((n) => n > 0)) log("info", `${name} ran`, o); }).catch((e) => log("error", `${name} failed`, { error: String(e) })).finally(() => { busy = false; }); }, ms);
  t.unref(); periodic.push(t);
};
every("approval expiry", num("APPROVAL_EXPIRY_MS", 30_000), () => approvalsSvc.expireDue({ limit: 200 }));
every("rules sweep", num("RULES_SWEEP_MS", 60_000), () => rulesSvc.sweepAll());

let stopping = false;
const shutdown = async (signal: string) => {
  if (stopping) { log("warn", "second signal: exiting now; running jobs will be recovered by their lease expiring"); process.exit(1); }
  stopping = true;
  log("info", `${signal} received: finishing running jobs (up to ${num("FLOW_SHUTDOWN_MS", 25_000)} ms)`);
  try { periodic.forEach(clearInterval); await triggers?.stop(); const r = await runtime.stop({ timeoutMs: num("FLOW_SHUTDOWN_MS", 25_000) }); await prisma.$disconnect(); process.exit(r.abandoned ? 1 : 0); }
  catch (e) { log("error", "shutdown failed", { error: String(e) }); process.exit(1); }
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("unhandledRejection", (e) => log("error", "unhandled rejection", { error: String(e) }));
process.on("uncaughtException", (e) => { log("error", "uncaught exception", { error: String(e) }); void shutdown("uncaughtException"); });

await runtime.start();
triggers?.start();
log("info", "flow worker ready", { ...runtime.health(), triggers: triggers ? "on" : "off" });
