import { createClient } from "@exora/db";
import { createProviders, loadRegistries, nodeModulesFromEnv } from "@exora/workflow";
import { AgentExecutor, AgentWorker } from "../../api/src/agent-executor";
import { AgentsService } from "../../api/src/agents.service";
import { ApprovalsService } from "../../api/src/approvals.service";
import { createBusinessPorts } from "../../api/src/business/ports";
import { InvoicesService } from "../../api/src/invoices.service";
import { RulesService } from "../../api/src/rules.service";
import { AnalyticsService } from "../../api/src/analytics.service";
import { evaluate, HealthService } from "../../api/src/health.service";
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
 *
 * The same process runs queued agent runs (Chunk 12, docs/AGENTS.md): AI_AGENTS ("on"; "off" skips them), AI_CONCURRENCY (2), AI_POLL_MS (1000),
 * AI_LEASE_MS (60000), AI_SWEEP_MS (15000), AI_HEALTH_MS (30000). Models come from the AI_* settings in .env.example. With none set, agents report "no model
 * is connected" and everything else works.
 */
try { process.loadEnvFile(new URL("../../../.env", import.meta.url).pathname); } catch { /* real env in CI and prod */ }
const num = (name: string, fallback: number) => { const v = process.env[name]; if (v === undefined || v === "") return fallback; const n = Number(v); if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number`); return n; };
const log = (level: string, message: string, data?: Record<string, unknown>) => console[level === "error" ? "error" : "log"](`${new Date().toISOString()} ${level.toUpperCase()} ${message}${data ? ` ${JSON.stringify(data)}` : ""}`);

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set (see .env.example)");
const prisma = createClient();

// Node types this worker can run: the built-ins, the quality and data nodes, the connector nodes (wired to the real
// business services through createBusinessPorts) and any FLOW_NODE_MODULES.
const { defs, impls } = await loadRegistries(nodeModulesFromEnv(), (m, d) => log("info", m, d), createBusinessPorts(prisma, { trackingBaseUrl: process.env.TRACKING_BASE_URL ?? "https://exora.example/track" }));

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
// Analytics rollup: rebuild the last few days for every company (docs/ANALYTICS.md). Older days do not change.
const analyticsSvc = new AnalyticsService(prisma);
every("analytics rollup", num("ANALYTICS_REFRESH_MS", 15 * 60_000), () => analyticsSvc.refreshAll({ days: num("ANALYTICS_REFRESH_DAYS", 3) }));

// Health watch: every company is checked against the same thresholds the API reports, and a check that is warning or critical is logged as an alert
// (once when it appears, again when it changes level, and a "recovered" line when it clears), so a log search for ALERT finds every problem.
const healthSvc = new HealthService(prisma), lastLevel = new Map<string, string>();
every("health watch", num("HEALTH_WATCH_MS", 60_000), async () => {
  const orgs = await prisma.organisation.findMany({ select: { id: true }, take: 500 });
  for (const o of orgs) {
    const { checks } = evaluate(await healthSvc.snapshot(o.id));
    for (const c of checks) {
      const key = `${o.id}:${c.id}`, was = lastLevel.get(key) ?? "ok", bad = c.level === "warning" || c.level === "critical";
      if (bad && was !== c.level) log(c.level === "critical" ? "error" : "warn", `ALERT ${c.id} ${c.level}`, { org: o.id, message: c.message });
      else if (!bad && (was === "warning" || was === "critical")) log("info", `ALERT cleared ${c.id}`, { org: o.id });
      lastLevel.set(key, c.level);
    }
  }
});

// Agent runs. The models come only from the server's environment (a company cannot point this at a URL), and with none configured the worker still starts.
let agentWorker: AgentWorker | null = null;
if ((process.env.AI_AGENTS ?? "on") !== "off") {
  const agentsSvc = new AgentsService(prisma);
  if (agentsSvc.settings.configError) log("warn", "AI settings are not valid, so no model is connected", { error: agentsSvc.settings.configError });
  const providers = agentsSvc.settings.configError ? createProviders({}) : createProviders(process.env);
  const executor = new AgentExecutor(prisma, agentsSvc, approvalsSvc, createBusinessPorts(prisma, { trackingBaseUrl: process.env.TRACKING_BASE_URL ?? "https://exora.example/track" }), providers, { workerId: process.env.AI_WORKER_ID ?? `agents-${process.pid}`, leaseMs: num("AI_LEASE_MS", 60_000), log });
  agentWorker = new AgentWorker(executor, { concurrency: num("AI_CONCURRENCY", 2), pollMs: num("AI_POLL_MS", 1_000), sweepMs: num("AI_SWEEP_MS", 15_000), healthMs: num("AI_HEALTH_MS", 30_000), log });
  agentWorker.start();
  log("info", "agent worker ready", { providers: providers.list().map((p) => p.id), concurrency: num("AI_CONCURRENCY", 2) });
}

let stopping = false;
const shutdown = async (signal: string) => {
  if (stopping) { log("warn", "second signal: exiting now; running jobs will be recovered by their lease expiring"); process.exit(1); }
  stopping = true;
  log("info", `${signal} received: finishing running jobs (up to ${num("FLOW_SHUTDOWN_MS", 25_000)} ms)`);
  try { periodic.forEach(clearInterval); await agentWorker?.stop(num("AI_SHUTDOWN_MS", 15_000)); await triggers?.stop(); const r = await runtime.stop({ timeoutMs: num("FLOW_SHUTDOWN_MS", 25_000) }); await prisma.$disconnect(); process.exit(r.abandoned ? 1 : 0); }
  catch (e) { log("error", "shutdown failed", { error: String(e) }); process.exit(1); }
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("unhandledRejection", (e) => log("error", "unhandled rejection", { error: String(e) }));
process.on("uncaughtException", (e) => { log("error", "uncaught exception", { error: String(e) }); void shutdown("uncaughtException"); });

await runtime.start();
triggers?.start();
log("info", "flow worker ready", { ...runtime.health(), triggers: triggers ? "on" : "off" });
