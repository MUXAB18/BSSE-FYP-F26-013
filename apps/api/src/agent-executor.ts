import { type PrismaClient, Prisma } from "@exora/db";
import { createApprovalBody } from "@exora/shared";
import {
  AgentRunner, createToolRegistry, resolveAgent,
  type AgentDefinition, type BusinessPorts, type EffectiveAgent, type ModelProvider, type ProviderRegistry, type RunOutcome, type StepRecord, type ToolRegistry,
} from "@exora/workflow";
import { DbPermissions } from "@exora/workflow/runtime";
import { AgentsService } from "./agents.service";
import { ApprovalsService } from "./approvals.service";
import { audit } from "./audit";

type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];
type RunRow = Prisma.AgentRunGetPayload<object>;

/** How many of one company's runs may be in progress at once. A company with a long queue cannot take every worker. */
export const MAX_RUNNING_PER_ORG = 3;
const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

export interface ExecutorOptions {
  workerId: string;
  /** How long a claimed run stays claimed without a heartbeat. A worker that dies is noticed after this. */
  leaseMs?: number;
  /** How often a running run checks whether someone asked to cancel it. */
  cancelPollMs?: number;
  now?: () => Date;
  log?: (level: "info" | "warn" | "error", message: string, data?: Record<string, unknown>) => void;
  tools?: ToolRegistry;
}

/**
 * Runs queued agent runs (Chunk 12, docs/AGENTS.md). One run is claimed under a row lock with a lease, executed by AgentRunner against the model provider the
 * operator configured, and its result is stored with its steps. A result that needs a person goes to the approval center; nothing else is ever done with it.
 * Safe to run from several workers at once: a run is claimed once, and a worker that dies loses its claim when the lease runs out.
 */
export class AgentExecutor {
  private readonly now: () => Date;
  private readonly leaseMs: number;
  private readonly cancelPollMs: number;
  private readonly tools: ToolRegistry;
  private readonly perms: DbPermissions;
  private readonly log: NonNullable<ExecutorOptions["log"]>;
  constructor(
    private readonly prisma: PrismaClient, private readonly agents: AgentsService, private readonly approvals: ApprovalsService, private readonly ports: BusinessPorts,
    private readonly providers: ProviderRegistry, private readonly opts: ExecutorOptions,
  ) {
    this.now = opts.now ?? (() => new Date());
    this.leaseMs = opts.leaseMs ?? 60_000;
    this.cancelPollMs = opts.cancelPollMs ?? 1_000;
    this.tools = opts.tools ?? agents.registry.tools ?? createToolRegistry();
    this.perms = new DbPermissions(prisma);
    this.log = opts.log ?? (() => undefined);
  }
  private tx<T>(orgId: string, fn: (tx: Tx) => Promise<T>) {
    return this.prisma.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`; return fn(tx); }, { timeout: 20_000, maxWait: 10_000 });
  }
  private system<T>(purpose: string, fn: (tx: Tx) => Promise<T>) {
    return this.prisma.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.system', ${purpose}, true)`; return fn(tx); }, { timeout: 20_000, maxWait: 10_000 });
  }

  // ---- claiming ----------------------------------------------------------------------------------------------------------------

  /** Takes the oldest waiting run that nobody else holds, respecting the per-company limit. Null when there is nothing to do. */
  async claim(): Promise<RunRow | null> {
    const candidates = await this.system("agent-runs", (tx) => tx.$queryRaw<{ id: string; org_id: string }[]>`SELECT id, org_id FROM agent_runs WHERE status = 'queued' ORDER BY created_at, id LIMIT 25`);
    for (const c of candidates) {
      const got = await this.tx(c.org_id, async (tx) => {
        if ((await tx.agentRun.count({ where: { orgId: c.org_id, status: "running" } })) >= MAX_RUNNING_PER_ORG) return null;
        const hit = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM agent_runs WHERE id = ${c.id}::uuid AND org_id = ${c.org_id}::uuid AND status = 'queued' FOR UPDATE SKIP LOCKED`;
        if (!hit.length) return null;
        const at = this.now();
        return tx.agentRun.update({ where: { id: c.id }, data: { status: "running", workerId: this.opts.workerId, startedAt: at, leaseUntil: new Date(at.getTime() + this.leaseMs) } });
      });
      if (got) return got;
    }
    return null;
  }

  /** Marks runs whose worker stopped (the lease ran out) as failed. A run only reads, so re-running it is the owner's choice, not ours. */
  async recoverStale(): Promise<number> {
    const at = this.now();
    const stale = await this.system("agent-runs", (tx) => tx.$queryRaw<{ id: string; org_id: string }[]>`SELECT id, org_id FROM agent_runs WHERE status = 'running' AND lease_until < ${at}::timestamptz LIMIT 50`);
    let n = 0;
    for (const s of stale) {
      n += await this.tx(s.org_id, async (tx) => {
        const hit = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM agent_runs WHERE id = ${s.id}::uuid AND org_id = ${s.org_id}::uuid AND status = 'running' AND lease_until < ${at}::timestamptz FOR UPDATE SKIP LOCKED`;
        if (!hit.length) return 0;
        const r = await tx.agentRun.update({ where: { id: s.id }, data: { status: "failed", errorKind: "worker_lost", errorMessage: "The worker that was running this stopped before it finished. Run it again", finishedAt: at } });
        await this.announce(tx, r, "failed", "worker_lost", null);
        await audit(tx, { orgId: s.org_id, action: "agent.run_finished", entity: "agent_run", entityId: s.id, meta: { agent: r.agentKey, status: "failed", errorKind: "worker_lost" } });
        return 1;
      });
    }
    if (n) this.log("warn", "agent runs recovered", { count: n });
    return n;
  }

  // ---- running -----------------------------------------------------------------------------------------------------------------

  /** Claims and runs one run. Returns false when there was nothing to claim. */
  async runOnce(signal?: AbortSignal): Promise<boolean> {
    const run = await this.claim();
    if (!run) return false;
    try { await this.execute(run, signal); } catch (e) {
      // Whatever went wrong inside (a database problem, a bug), the run must not stay "running" under a live lease.
      this.log("error", "agent run crashed", { runId: run.id, error: msg(e) });
      await this.finish(run, failed("internal_error", "The run stopped because of an internal error"), null).catch(() => undefined);
    }
    return true;
  }

  async execute(run: RunRow, external?: AbortSignal): Promise<RunRow> {
    const def = this.agents.registry.get(run.agentKey);
    if (!def) return this.finish(run, failed("unknown_agent", "This agent no longer exists"), null);
    const cfgRow = await this.tx(run.orgId, (tx) => tx.agentConfig.findUnique({ where: { orgId_agentKey: { orgId: run.orgId, agentKey: run.agentKey } } }));
    const cfg = AgentsService.toOrgConfig(cfgRow), eff = resolveAgent(def, cfg, this.agents.defaults());
    if (cfg.status === "paused" || (run.mode === "live" && cfg.status !== "active")) return this.finish(run, { ...failed("agent_not_active", `The agent was ${cfg.status === "paused" ? "paused" : "switched off"} before this run started`), status: "cancelled" }, eff);
    if (run.cancelRequestedAt) return this.finish(run, { ...failed("cancelled", "Cancelled before it started"), status: "cancelled" }, eff);
    await this.tx(run.orgId, (tx) => tx.agentRun.update({ where: { id: run.id }, data: { effective: this.snapshot(eff, cfg.version ?? 0) as unknown as Prisma.InputJsonValue } }));

    const ctl = new AbortController();
    const onExternal = () => ctl.abort("cancelled");
    if (external?.aborted) onExternal(); else external?.addEventListener("abort", onExternal, { once: true });
    let cancelled = false;
    const tick = async () => {
      try {
        const at = this.now();
        const flag = await this.tx(run.orgId, async (tx) => {
          await tx.agentRun.updateMany({ where: { id: run.id, workerId: this.opts.workerId, status: "running" }, data: { leaseUntil: new Date(at.getTime() + this.leaseMs) } });
          return tx.agentRun.findFirst({ where: { id: run.id }, select: { cancelRequestedAt: true } });
        });
        if (flag?.cancelRequestedAt && !cancelled) { cancelled = true; ctl.abort("cancelled"); }
      } catch { /* the next tick tries again; a lost lease is noticed by finish() */ }
    };
    const timer = setInterval(() => { void tick(); }, this.cancelPollMs);

    // Steps are written in order, as they happen, so the history of a long run can be watched. A write that fails never decides the run.
    let chain: Promise<unknown> = Promise.resolve();
    const onStep = (s: StepRecord) => { chain = chain.then(() => this.writeStep(run, s)).catch(() => undefined); };
    try {
      const provider: ModelProvider | undefined = eff.provider ? this.providers.get(eff.provider) : undefined;
      const outcome = await new AgentRunner({
        provider, tools: this.tools, ports: this.ports, permissions: (o, u) => this.perms.permissionsOf(o, u), onStep, isCancelled: () => cancelled, signal: ctl.signal,
      }).run(def, eff, { runId: run.id, orgId: run.orgId, actorUserId: run.actorUserId, input: run.input, now: this.now() });
      await chain;
      const approvalId = await this.handoff(run, def, eff, outcome);
      return await this.finish(run, outcome, eff, approvalId);
    } finally { clearInterval(timer); external?.removeEventListener("abort", onExternal); }
  }

  private snapshot(eff: EffectiveAgent, version: number) {
    return { provider: eff.provider, model: eff.model, temperature: eff.temperature, maxOutputTokens: eff.maxOutputTokens, timeoutMs: eff.timeoutMs, limits: eff.limits, tools: eff.tools.map((g) => g.tool), disabledTools: eff.disabledTools, handoff: eff.handoff, configVersion: version };
  }
  private async writeStep(run: RunRow, s: StepRecord) {
    const detail = JSON.stringify(s.detail ?? {}).length <= 4_000 ? s.detail : { truncated: true };
    await this.tx(run.orgId, (tx) => tx.agentRunStep.create({ data: { orgId: run.orgId, runId: run.id, seq: s.seq, kind: s.kind, name: clip(s.name, 80), status: s.status, durationMs: Math.max(0, Math.round(s.durationMs)), detail: detail as Prisma.InputJsonValue } }));
  }

  // ---- handing the result to a person ---------------------------------------------------------------------------------------------

  /** Whether this result must be seen by a person: the agent always needs one (and the result says there is something to send), or the company asked for approval. */
  private needsPerson(def: AgentDefinition, eff: EffectiveAgent, result: unknown): boolean {
    if (!eff.handoff.required) return false;
    try { return def.handoffWhen ? def.handoffWhen(result as never) : true; } catch { return true; }
  }

  /**
   * Asks the approval center for a decision about the result. The request is about the run (an `agent_run`), is not from any person, and approving it
   * releases the result: it changes no record. The idempotency key makes a retry find the same request.
   */
  private async handoff(run: RunRow, def: AgentDefinition, eff: EffectiveAgent, outcome: RunOutcome): Promise<string | { error: string } | null> {
    if (run.mode !== "live" || outcome.status !== "succeeded" || !this.needsPerson(def, eff, outcome.result)) return null;
    let d: { title: string; action: string; summary?: string };
    try { d = def.describe(outcome.result as never); } catch { d = { title: `${def.name}: a result is ready for review`, action: "Review this result" }; }
    const small = JSON.stringify(outcome.result).length <= 6_000;
    try {
      const body = createApprovalBody.parse({
        kind: eff.handoff.kind, entityType: "agent_run", entityId: run.id, action: clip(d.action || "Review this result", 200), title: clip(d.title || def.name, 120), summary: d.summary ? clip(d.summary, 1000) : undefined,
        payload: { agentId: def.id, runId: run.id, ...(small ? { result: outcome.result } : { resultTruncated: true }) }, idempotencyKey: `agent:${run.id}`,
      });
      const a = await this.approvals.create({ orgId: run.orgId, userId: null, role: null }, body, { source: "agent", sourceRef: run.id });
      return a.id;
    } catch (e) { return { error: msg(e) }; }
  }

  // ---- finishing ----------------------------------------------------------------------------------------------------------------

  private async announce(tx: Tx, r: RunRow, status: string, errorKind: string | null, approvalId: string | null) {
    if (r.mode !== "live") return;
    await tx.outbox.create({ data: { orgId: r.orgId, topic: "agent.run_completed", aggregateId: r.id, payload: { runId: r.id, agentId: r.agentKey, status, ...(errorKind ? { errorKind } : {}), ...(approvalId ? { approvalId } : {}) } as Prisma.InputJsonValue } });
  }

  /** Stores the outcome. Only the worker that holds the run may finish it; a run that was recovered or cancelled meanwhile is left as it is. */
  async finish(run: RunRow, outcome: RunOutcome, eff: EffectiveAgent | null, handoff: string | { error: string } | null = null): Promise<RunRow> {
    const at = this.now(), approvalId = typeof handoff === "string" ? handoff : null, handoffError = handoff && typeof handoff === "object" ? handoff.error : null;
    const errorKind = handoffError ? "handoff_failed" : outcome.error?.kind ?? null;
    const errorMessage = handoffError ? `The result is ready, but it could not be sent for review: ${handoffError}` : outcome.error?.message ?? null;
    return this.tx(run.orgId, async (tx) => {
      const hit = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM agent_runs WHERE id = ${run.id}::uuid AND org_id = ${run.orgId}::uuid AND status = 'running' AND worker_id = ${this.opts.workerId} FOR UPDATE`;
      if (!hit.length) return (await tx.agentRun.findFirstOrThrow({ where: { id: run.id } }));
      const usage = outcome.usage as unknown as Prisma.InputJsonValue;
      const r = await tx.agentRun.update({ where: { id: run.id }, data: {
        status: outcome.status, result: outcome.status === "succeeded" ? (outcome.result as Prisma.InputJsonValue) : Prisma.DbNull, errorKind, errorMessage, usage,
        ...(eff ? { effective: { ...this.snapshot(eff, run.configVersion), withheldTools: outcome.withheldTools } as unknown as Prisma.InputJsonValue } : {}),
        approvalId, finishedAt: at, leaseUntil: null,
      } });
      await this.announce(tx, r, outcome.status, errorKind, approvalId);
      await audit(tx, { orgId: run.orgId, actorUserId: null, action: run.mode === "test" ? "agent.test_finished" : "agent.run_finished", entity: "agent_run", entityId: run.id, meta: {
        agent: run.agentKey, status: outcome.status, ...(errorKind ? { errorKind } : {}), modelCalls: outcome.usage.modelCalls, toolCalls: outcome.usage.toolCalls, deniedTools: outcome.usage.deniedTools, ...(approvalId ? { approvalId } : {}),
      } });
      return r;
    });
  }

  // ---- model health ---------------------------------------------------------------------------------------------------------------

  /** Asks every configured provider whether it is up and writes what it saw. Runs in the worker so a web request never waits on a model server. */
  async checkHealth(): Promise<number> {
    const list = this.providers.list();
    for (const p of list) {
      const t0 = Date.now();
      let h: Awaited<ReturnType<ModelProvider["health"]>>;
      try { h = await p.health(); } catch (e) { h = { ok: false, models: [], error: { kind: "unavailable", message: msg(e) } } as never; }
      const at = this.now(), data = {
        kind: p.kind, label: p.label, ok: h.ok, latencyMs: Math.max(0, Date.now() - t0), models: (h.models ?? []).slice(0, 50) as Prisma.InputJsonValue,
        errorKind: h.error?.kind ?? null, errorMessage: h.error ? clip(h.error.message, 300) : null, checkedAt: at,
      };
      await this.prisma.aiProviderStatus.upsert({ where: { providerId: p.id }, create: { providerId: p.id, ...data }, update: data });
    }
    await this.prisma.aiProviderStatus.deleteMany({ where: { providerId: { notIn: list.map((p) => p.id) } } });
    return list.length;
  }
}

const emptyUsage = () => ({ modelCalls: 0, toolCalls: 0, deniedTools: 0, repairs: 0, inputTokens: 0, outputTokens: 0, durationMs: 0 });
const failed = (kind: string, message: string): RunOutcome => ({ status: "failed", error: { kind: kind as never, message }, usage: emptyUsage(), withheldTools: [] });

export interface AgentWorkerOptions { concurrency: number; pollMs: number; sweepMs: number; healthMs: number; log: NonNullable<ExecutorOptions["log"]> }

/** The loop around AgentExecutor: claims runs while there is room, checks provider health and recovers dead runs on timers, and stops cleanly. */
export class AgentWorker {
  private active = new Set<Promise<void>>();
  private stopping = false;
  private timers: NodeJS.Timeout[] = [];
  private wake: (() => void) | null = null;
  private readonly ctl = new AbortController();
  constructor(private readonly ex: AgentExecutor, private readonly o: AgentWorkerOptions) {}

  start(): void {
    const every = (ms: number, job: () => Promise<unknown>, name: string) => {
      if (ms <= 0) return;
      let busy = false;
      const t = setInterval(() => { if (busy) return; busy = true; job().catch((e) => this.o.log("error", `${name} failed`, { error: msg(e) })).finally(() => { busy = false; }); }, ms);
      t.unref(); this.timers.push(t);
    };
    void this.ex.checkHealth().catch((e) => this.o.log("error", "health check failed", { error: msg(e) }));
    every(this.o.healthMs, () => this.ex.checkHealth(), "health check");
    every(this.o.sweepMs, () => this.ex.recoverStale(), "stale run sweep");
    void this.loop();
  }
  private async loop() {
    while (!this.stopping) {
      let worked = false;
      while (!this.stopping && this.active.size < this.o.concurrency) {
        let got = false;
        try { got = await this.claimAndRun(); } catch (e) { this.o.log("error", "claim failed", { error: msg(e) }); }
        if (!got) break;
        worked = true;
      }
      if (!worked) await new Promise<void>((res) => { const t = setTimeout(res, this.o.pollMs); this.wake = () => { clearTimeout(t); res(); }; });
    }
  }
  /** Claims a run and starts it in the background. Resolves true when one was started. */
  private async claimAndRun(): Promise<boolean> {
    const run = await this.ex.claim();
    if (!run) return false;
    const p = this.ex.execute(run, this.ctl.signal).then(() => undefined, (e) => this.o.log("error", "agent run crashed", { runId: run.id, error: msg(e) })).finally(() => { this.active.delete(p); this.wake?.(); });
    this.active.add(p);
    return true;
  }
  /** Stops claiming, gives running runs `graceMs` to finish, then aborts them (they end as cancelled). */
  async stop(graceMs = 20_000): Promise<void> {
    this.stopping = true; this.wake?.(); this.timers.forEach(clearInterval);
    const done = Promise.allSettled([...this.active]);
    const timedOut = await Promise.race([done.then(() => false), new Promise<boolean>((r) => setTimeout(() => r(true), graceMs))]);
    if (timedOut) { this.ctl.abort("shutdown"); await Promise.race([done, new Promise((r) => setTimeout(r, 5_000))]); }
  }
  get running(): number { return this.active.size; }
}
