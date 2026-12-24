import { createClient, parseKey } from "@exora/db";
import { createProviders, loadRegistries, nodeModulesFromEnv } from "@exora/workflow";
import { DbPermissions, ExecutionEngine, WorkerRuntime } from "@exora/workflow/runtime";
import { TriggerRuntime } from "@exora/workflow/triggers";
import { AgentExecutor } from "../../api/src/agent-executor";
import { AgentsService } from "../../api/src/agents.service";
import { AnalyticsService } from "../../api/src/analytics.service";
import { ApprovalsService } from "../../api/src/approvals.service";
import { createBusinessPorts } from "../../api/src/business/ports";
import { InvoicesService } from "../../api/src/invoices.service";
import { RulesService } from "../../api/src/rules.service";
import { setUpDelivery } from "./delivery";
import { EmailDispatcher } from "./email/dispatcher";
import { scheduleHealthChecks } from "./email/health";
import { MemoryQueue } from "./queue/memory";
import { relayOutbox } from "./relay";
import { recordShortRun } from "./short-run";

/**
 * One short burst of everything the two long-running workers do, for hosts that cannot keep a process alive (Vercel).
 * Every claim is made under row locks and leases, so bursts may overlap each other and the long-running workers.
 */
export interface TickOptions { budgetMs?: number; housekeeping?: boolean; log?: (message: string, data?: Record<string, unknown>) => void }
export interface TickResult { rounds: number; jobs: number; started: number; agentRuns: number; errors: string[] }

async function build() {
  const prisma = createClient();
  const ports = createBusinessPorts(prisma, { trackingBaseUrl: process.env.TRACKING_BASE_URL ?? "https://exora.example/track" });
  const { defs, impls } = await loadRegistries(nodeModulesFromEnv(), () => undefined, ports);
  const engine = new ExecutionEngine(prisma, defs, impls, { permissions: new DbPermissions(prisma), random: Math.random, leaseMs: 30_000, maxParallel: 4 });
  const runtime = new WorkerRuntime(prisma, engine, { workerId: `burst-${process.pid}`, concurrency: 4, version: "flow-1" });
  const triggers = new TriggerRuntime(prisma, engine);
  const approvals = new ApprovalsService(prisma);
  const agents = new AgentsService(prisma);
  const providers = agents.settings.configError ? createProviders({}) : createProviders(process.env);
  const executor = new AgentExecutor(prisma, agents, approvals, ports, providers, { workerId: `agents-burst-${process.pid}`, leaseMs: 60_000, log: () => undefined });
  // Message delivery only has a fake provider so far, so it runs only when the environment says that is intended (as in main.ts).
  let delivery: { queue: MemoryQueue; emails: EmailDispatcher } | null = null;
  if (process.env.PROVIDERS === "fake" && process.env.ENCRYPTION_KEY) {
    const queue = new MemoryQueue(0);
    const { connectors } = setUpDelivery(prisma, queue);
    delivery = { queue, emails: new EmailDispatcher(prisma, connectors, parseKey(process.env.ENCRYPTION_KEY), { batch: 10 }) };
  }
  const rules = new RulesService(prisma, approvals, new InvoicesService(prisma));
  return { prisma, engine, runtime, triggers, approvals, rules, analytics: new AnalyticsService(prisma), executor, delivery };
}

let built: ReturnType<typeof build> | undefined;

export async function tick(o: TickOptions = {}): Promise<TickResult> {
  const w = await (built ??= build().catch((e) => { built = undefined; throw e; }));
  const startedAt = new Date(), end = startedAt.getTime() + (o.budgetMs ?? 25_000);
  const before = w.runtime.health();
  const out: TickResult = { rounds: 0, jobs: 0, started: 0, agentRuns: 0, errors: [] };
  const step = async <T>(name: string, run: () => Promise<T>): Promise<T | null> => {
    try { return await run(); }
    catch (e) { const message = `${name}: ${e instanceof Error ? e.message : String(e)}`; out.errors.push(message); o.log?.("tick step failed", { error: message }); return null; }
  };

  if (o.housekeeping) {
    await step("sweep", () => w.engine.sweep());
    await step("stale agent runs", () => w.executor.recoverStale());
    await step("approval expiry", () => w.approvals.expireDue({ limit: 200 }));
    await step("rules sweep", () => w.rules.sweepAll());
    if (w.delivery) await step("mailbox health", () => scheduleHealthChecks(w.prisma));
  }

  let busy = true;
  while (busy && Date.now() < end) {
    busy = false; out.rounds++;
    const round = await step("triggers", () => w.triggers.round());
    if (round) { out.started += round.started + round.scheduled; busy ||= round.busy; }
    const jobs = (await step("jobs", () => w.runtime.runOnce())) ?? 0;
    out.jobs += jobs; busy ||= jobs > 0;
    const run = await step("agent claim", () => w.executor.claim());
    if (run) { await step("agent run", () => w.executor.execute(run, AbortSignal.timeout(Math.max(5_000, end - Date.now())))); out.agentRuns++; busy = true; }
    if (w.delivery) {
      const { queue, emails } = w.delivery;
      const relayed = (await step("outbox relay", () => relayOutbox(w.prisma, queue))) ?? 0;
      await step("deliveries", () => queue.drain());
      const sent = await step("emails", () => emails.run());
      busy ||= relayed > 0 || (sent?.claimed ?? 0) > 0;
    }
  }

  // Rebuilding reports is the slowest job, so it goes last and only if there is time left.
  if (o.housekeeping && Date.now() < end) await step("analytics", () => w.analytics.refreshAll({ days: 3 }));

  const after = w.runtime.health();
  await step("record run", () => recordShortRun(w.prisma, { startedAt, jobs: out.jobs, succeeded: after.succeeded - before.succeeded, failed: after.failed - before.failed, kinds: after.kinds, error: out.errors[0] }));
  return out;
}
