import { randomUUID } from "node:crypto";
import { heartbeatJob, type ClaimedJob, type PrismaClient } from "@exora/db";
import type { ExecutionStatusValue } from "@exora/shared";
import { NODE } from "../builtins";
import { type Json, ExprError } from "../expr";
import { NodeError, type NodeContext } from "../handler";
import { resolveInputs, UnsupportedPlanError } from "../interpret";
import type { Plan, PlanNode } from "../plan";
import { redact, redactBound } from "../redact";
import { checkImplementations, type DefinitionRegistry, type ImplementationRegistry, type NodeDefinition } from "../registry";
import { conforms } from "../schema";
import { EngineError, SimulatedCrash, StaleLeaseError } from "./errors";
import type { PermissionPort } from "./permissions";
import { Work, type ExRow, type NodeRow, type Tx } from "./work";

export interface EngineOptions {
  permissions: PermissionPort;
  clock?: () => Date;
  /** 0..1. Used only to spread retries out; the default (always 0.5) adds no jitter, so tests are exact. */
  random?: () => number;
  /** How many nodes of ONE execution may run at the same moment. */
  maxParallel?: number;
  /** Most node attempts one execution may use in total (a runaway guard). */
  maxNodeRuns?: number;
  /** Default whole-execution deadline. */
  executionTimeoutMs?: number;
  /** How long a claimed job stays ours without a heartbeat. */
  leaseMs?: number;
  heartbeatMs?: number;
  /** Test seam: called after each phase of a job. Throw `SimulatedCrash` to model a process that dies right there. */
  hook?: (phase: "prepared" | "handled", job: ClaimedJob) => void | Promise<void>;
}

export type JobResult = "done" | "failed" | "retry" | "deferred" | "stale" | "void" | "crashed";
export type TriggerKindName = "MANUAL" | "EVENT" | "SCHEDULE" | "WEBHOOK";
const TRIGGER_NODE: Record<TriggerKindName, string> = { MANUAL: NODE.triggerManual, EVENT: NODE.triggerEvent, SCHEDULE: NODE.triggerSchedule, WEBHOOK: NODE.triggerWebhook };
const MAX_PAYLOAD_BYTES = 256 * 1024;
const DAY = 86_400_000;

export interface StartRequest {
  workflowId: string; triggerKind: TriggerKindName;
  /** Needed when the workflow has several triggers of the same kind. */
  triggerNodeId?: string;
  payload?: unknown;
  /** The same value for the same cause (an event id, a schedule tick) makes starting twice harmless. */
  idempotencyKey: string;
  correlationId?: string; shadow?: boolean; priority?: number; startedBy?: string; timeoutMs?: number;
  /** Run an exact published version instead of the active one (rehearsal, replay). */
  versionNo?: number;
}
export interface StartResult { executionId: string; duplicate: boolean; status: ExecutionStatusValue }

type Outcome =
  | { kind: "ok"; output: Json; port?: string }
  | { kind: "error"; error: "retryable" | "permanent" | "ambiguous" | "timeout" | "cancelled" | "lost"; message: string };
interface Prep { d: PlanNode; def: NodeDefinition; input: Record<string, Json>; config: Record<string, unknown>; ctx: Omit<NodeContext, "signal" | "log">; logs: { level: string; message: string; data?: Record<string, Json> }[] }

class AbortedError extends Error { constructor(readonly reason: "timeout" | "cancelled" | "lost") { super(reason); } }
const holds = (def: NodeDefinition) => (def.sideEffect === "external" || def.sideEffect === "write") && (def.onAmbiguous ?? "hold") === "hold";
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 1000);

/**
 * The workflow execution engine. All of an execution's state lives in Postgres. Every change takes the execution row's lock,
 * rebuilds the pure interpreter's state from the database, applies one event, and writes the whole result in the same
 * transaction. A worker can therefore die at any moment: nothing is half-written, and the job queue's lease puts the
 * unfinished work back so another worker carries on. See docs/WORKFLOW_ENGINE.md for the guarantees and their limits.
 */
export class ExecutionEngine {
  readonly clock: () => Date;
  readonly leaseMs: number;
  private readonly random: () => number;
  private readonly maxParallel: number;
  private readonly maxNodeRuns: number;
  private readonly executionTimeoutMs: number;
  private readonly heartbeatMs: number;

  constructor(private readonly prisma: PrismaClient, private readonly defs: DefinitionRegistry, private readonly impls: ImplementationRegistry, private readonly o: EngineOptions) {
    const problems = checkImplementations(defs, impls);
    if (problems.length) throw new Error(`The node registries do not match:\n- ${problems.join("\n- ")}`);
    this.clock = o.clock ?? (() => new Date());
    this.random = o.random ?? (() => 0.5);
    this.maxParallel = o.maxParallel ?? 4;
    this.maxNodeRuns = o.maxNodeRuns ?? 500;
    this.executionTimeoutMs = o.executionTimeoutMs ?? 7 * DAY;
    this.leaseMs = o.leaseMs ?? 30_000;
    this.heartbeatMs = o.heartbeatMs ?? Math.max(50, Math.floor(this.leaseMs / 3));
  }

  // ---------------------------------------------------------------------------------------------------- plumbing

  private tx<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`; return fn(tx); }, { timeout: 30_000, maxWait: 15_000 });
  }

  private async load(tx: Tx, orgId: string, executionId: string): Promise<Work | null> {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM workflow_executions WHERE org_id = ${orgId}::uuid AND id = ${executionId}::uuid FOR UPDATE`;
    if (!locked.length) return null;
    const ex = await tx.workflowExecution.findFirstOrThrow({ where: { id: executionId, orgId }, include: { version: { select: { plan: true, versionNo: true, runAsUserId: true } } } });
    const rows = new Map<string, NodeRow>((await tx.nodeExecution.findMany({ where: { orgId, executionId } })).map((r) => [r.nodeKey, { id: r.id, nodeKey: r.nodeKey, status: r.status, attempt: r.attempt, startedAt: r.startedAt }]));
    return new Work(ex as unknown as ExRow, ex.version.plan as unknown as Plan, (ex.state as never) ?? null, rows, { versionNo: ex.version.versionNo, runAsUserId: ex.version.runAsUserId }, this.clock);
  }

  /** Locks one execution, hands its Work to `fn`, and writes whatever `fn` did, all in one transaction. */
  private locked<T>(orgId: string, executionId: string, fn: (tx: Tx, w: Work) => Promise<T>): Promise<T | null> {
    return this.tx(orgId, async (tx) => {
      const w = await this.load(tx, orgId, executionId);
      if (!w) return null;
      const r = await fn(tx, w);
      await w.flush(tx);
      return r;
    });
  }

  // ---------------------------------------------------------------------------------------------------- start

  /** Creates an execution of the workflow's published version and queues whatever can run first. Starting twice with one key makes one execution. */
  async start(orgId: string, req: StartRequest): Promise<StartResult> {
    try { return await this.startOnce(orgId, req); } catch (e) {
      if ((e as { code?: string }).code === "P2002") return this.existing(orgId, req);   // two starts raced; the database let one through
      throw e;
    }
  }
  private async existing(orgId: string, req: StartRequest): Promise<StartResult> {
    const ex = await this.tx(orgId, (tx) => tx.workflowExecution.findFirst({ where: { orgId, workflowId: req.workflowId, idempotencyKey: req.idempotencyKey }, select: { id: true, status: true } }));
    if (!ex) throw new EngineError("Execution vanished while starting", "conflict");
    return { executionId: ex.id, duplicate: true, status: ex.status };
  }

  private async startOnce(orgId: string, req: StartRequest): Promise<StartResult> {
    return this.tx(orgId, async (tx) => {
      const dup = await tx.workflowExecution.findFirst({ where: { orgId, workflowId: req.workflowId, idempotencyKey: req.idempotencyKey }, select: { id: true, status: true } });
      if (dup) return { executionId: dup.id, duplicate: true, status: dup.status };

      const wf = await tx.workflow.findFirst({ where: { id: req.workflowId, orgId } });
      if (!wf) throw new EngineError("Workflow not found", "not_found");
      if (wf.status !== "ACTIVE") throw new EngineError(`The workflow is ${wf.status.toLowerCase()}, so it cannot start`, "not_runnable");
      const version = await tx.workflowVersion.findFirst({ where: req.versionNo ? { orgId, workflowId: wf.id, versionNo: req.versionNo } : { orgId, id: wf.activeVersionId ?? "" } });
      if (!version || version.status !== "PUBLISHED" || !version.plan) throw new EngineError("No published version to run", "not_runnable");
      const plan = version.plan as unknown as Plan;

      // which trigger starts it
      const type = TRIGGER_NODE[req.triggerKind];
      const candidates = plan.entries.filter((id) => plan.nodes[id].type === type && (!req.triggerNodeId || id === req.triggerNodeId));
      if (candidates.length !== 1) throw new EngineError(candidates.length ? "This workflow has several triggers of that kind: say which one" : `This workflow has no enabled ${req.triggerKind.toLowerCase()} trigger`, "bad_trigger");
      const entry = candidates[0];

      // trigger input: size, then shape
      const payload = (req.payload ?? {}) as Json;
      if (JSON.stringify(payload).length > MAX_PAYLOAD_BYTES) throw new EngineError("The trigger payload is too large", "bad_payload");
      const problems = conforms(plan.nodes[entry].outputSchema, payload, "trigger");
      if (problems.length) throw new EngineError("The trigger input does not match what this workflow expects", "bad_payload", problems);

      const now = this.clock();
      const ex = await tx.workflowExecution.create({ data: {
        orgId, workflowId: wf.id, versionId: version.id, triggerKind: req.triggerKind, idempotencyKey: req.idempotencyKey,
        correlationId: req.correlationId ?? randomUUID(), shadow: req.shadow ?? false, priority: req.priority ?? 0, input: redact(payload) as never,
        startedBy: req.startedBy ?? null, deadlineAt: new Date(now.getTime() + (req.timeoutMs ?? this.executionTimeoutMs)),
      } });
      await tx.nodeExecution.createMany({ data: Object.values(plan.nodes).map((n) => ({ orgId, executionId: ex.id, nodeKey: n.id, nodeType: n.type })) });
      await tx.$queryRaw`SELECT id FROM workflow_executions WHERE id = ${ex.id}::uuid FOR UPDATE`;
      const rows = new Map<string, NodeRow>((await tx.nodeExecution.findMany({ where: { orgId, executionId: ex.id } })).map((r) => [r.nodeKey, { id: r.id, nodeKey: r.nodeKey, status: r.status, attempt: r.attempt, startedAt: r.startedAt }]));
      // `now` is fixed here and stored as the start time, so now() means the same thing in every later step and replay
      const w = new Work(ex as unknown as ExRow, plan, null, rows, { versionNo: version.versionNo, runAsUserId: version.runAsUserId }, this.clock, now);
      w.log("INFO", "execution.started", { workflow: wf.name, version: version.versionNo, trigger: req.triggerKind, entry, correlationId: ex.correlationId, shadow: ex.shadow, payload: redact(payload) });
      try { w.start(entry, payload); } catch (e) { if (e instanceof UnsupportedPlanError) throw new EngineError(e.message, "unsupported"); throw e; }
      await w.flush(tx);
      return { executionId: ex.id, duplicate: false, status: w.ex.status };
    });
  }

  // ---------------------------------------------------------------------------------------------------- run one job

  /** Carries out one claimed `run_node` job: prepare (locked), run the handler (not locked), finish (locked). */
  async runJob(job: ClaimedJob, workerId: string): Promise<JobResult> {
    const nodeId = String((job.payload as { nodeId?: string })?.nodeId ?? "");
    let prep: Prep | JobResult;
    try { prep = await this.prepare(job, workerId, nodeId); } catch (e) { if (e instanceof StaleLeaseError) return "stale"; throw e; }
    if (typeof prep === "string") return prep;
    await this.o.hook?.("prepared", job);
    const outcome = await this.execute(prep, job, nodeId);
    await this.o.hook?.("handled", job);
    try { return await this.finish(job, nodeId, prep, outcome); } catch (e) {
      if (e instanceof StaleLeaseError) {
        // someone else owns the job now (or it was cancelled): drop our result, but leave a trace that it existed
        if (outcome.kind === "ok") await this.tx(job.orgId, (tx) => tx.executionLog.create({ data: { orgId: job.orgId, executionId: job.executionId, level: "WARN", message: "node.result_discarded", data: { node: nodeId, reason: "lease lost or execution no longer running" } } })).catch(() => undefined);
        return "stale";
      }
      throw e;
    }
  }

  private async checkLease(tx: Tx, job: ClaimedJob) {
    const r = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM automation_jobs WHERE id = ${job.id}::uuid AND status = 'RUNNING' AND lease_token = ${job.leaseToken}::uuid AND leased_until > now() FOR UPDATE`;
    if (!r.length) throw new StaleLeaseError();
  }

  private async closeJob(tx: Tx, job: ClaimedJob, status: "COMPLETED" | "CANCELLED" | "DEAD", error?: string) {
    await tx.automationJob.update({ where: { id: job.id }, data: { status, lastError: error ?? null, completedAt: this.clock() } });
  }

  private async attemptDone(tx: Tx, job: ClaimedJob, outcome: "SUCCESS" | "RETRYABLE_ERROR" | "PERMANENT_ERROR" | "AMBIGUOUS", error?: string) {
    await tx.jobAttempt.updateMany({ where: { orgId: job.orgId, jobId: job.id, attemptNo: job.attempts }, data: { outcome, error: error ?? null, finishedAt: this.clock() } });
  }

  private async prepare(job: ClaimedJob, workerId: string, nodeId: string): Promise<Prep | JobResult> {
    const r = await this.locked<Prep | JobResult>(job.orgId, job.executionId, async (tx, w) => {
      await this.checkLease(tx, job);
      const row = w.rows.get(nodeId), d = w.plan.nodes[nodeId], ns = w.state.nodes[nodeId];
      if (!row || !d || !ns) { await this.closeJob(tx, job, "COMPLETED", "unknown node"); return "void"; }
      if (!w.active || (ns.status !== "ready" && ns.status !== "running")) { await this.closeJob(tx, job, "CANCELLED", "nothing left to run"); return "void"; }
      if (w.ex.deadlineAt && w.ex.deadlineAt.getTime() < this.clock().getTime()) {
        await this.closeOpen(tx, w); w.terminate("TIMED_OUT", "The execution passed its deadline"); w.log("ERROR", "execution.timed_out", {}); return "void";
      }

      // a node that cannot run fails now, explicitly, with the reason recorded
      const failNow = async (message: string, kind: "permanent" | "ambiguous" = "permanent"): Promise<JobResult> => {
        w.fail(nodeId, message, kind);
        await this.attemptStart(tx, job, workerId);
        if (kind === "ambiguous") { await this.dead(tx, w, job, nodeId, "ambiguous", message); await this.attemptDone(tx, job, "AMBIGUOUS", message); }
        else { await this.closeJob(tx, job, "COMPLETED", message); await this.attemptDone(tx, job, "PERMANENT_ERROR", message); }
        return "failed";
      };

      const def = this.defs.get(d.type) as NodeDefinition | undefined;                                  // 1. load its definition
      if (!def) return failNow(`Node type ${d.type} is not registered`);
      if (d.version < def.compatibleFrom) return failNow(`${d.type} version ${d.version} is no longer supported`);

      const recovering = row.status === "RUNNING";                                                      // a lost lease left it running
      if (recovering && d.execution === "handler" && holds(def)) {
        w.log("WARN", "node.ambiguous", { node: nodeId, reason: "a previous attempt may already have acted" }, nodeId);
        return failNow("A previous attempt was interrupted and may already have acted. A person must check before it is repeated.", "ambiguous");
      }

      if (d.type === NODE.wait) {                                                                       // timers have nothing to execute: being claimed means the time has come
        w.apply({ type: "node_started", nodeId }); w.apply({ type: "node_succeeded", nodeId, output: {} });
        await this.closeJob(tx, job, "COMPLETED"); return "done";
      }
      if (d.execution !== "handler") return failNow(`${d.type} is not run through the queue`);

      const cfg = def.config.safeParse(d.config);                                                       // 2. validate configuration
      if (!cfg.success) return failNow(`Invalid configuration: ${cfg.error.issues.map((i) => `${i.path.join(".") || "config"}: ${i.message}`).join("; ")}`);
      let input: Record<string, Json>;                                                                  // 3. resolve input references
      try { input = resolveInputs(w.plan, w.state, nodeId, { now: w.now }); } catch (e) { return failNow(`Could not resolve inputs: ${e instanceof ExprError ? e.message : msg(e)}`); }
      const bad = conforms(d.inputSchema, input, "input");
      if (bad.length) return failNow(`Inputs do not match what the node needs: ${bad.join("; ")}`);

      const granted = w.version.runAsUserId ? await this.o.permissions.permissionsOf(w.ex.orgId, w.version.runAsUserId) : new Set<string>();
      if (d.permission && !granted.has(d.permission)) return failNow(`Permission denied: running as this workflow's publisher needs "${d.permission}"`);   // 4. permissions

      const runs = [...w.rows.values()].reduce((n, x) => n + x.attempt, 0);                             // 5. execution limits
      if (runs >= this.maxNodeRuns) return failNow(`This execution used its limit of ${this.maxNodeRuns} node attempts`);
      const running = [...w.rows.values()].filter((x) => x.status === "RUNNING" && x.nodeKey !== nodeId).length;
      if (running >= this.maxParallel) {
        // too many siblings already running: hand the job back without counting it as a try
        await tx.automationJob.update({ where: { id: job.id }, data: { status: "QUEUED", leaseToken: null, leasedBy: null, leasedUntil: null, attempts: { decrement: 1 }, availableAt: new Date(this.clock().getTime() + 25) } });
        return "deferred";
      }

      if (ns.status === "ready") w.apply({ type: "node_started", nodeId });                              // 6. mark it RUNNING
      w.override.set(nodeId, "RUNNING");
      w.patches.set(nodeId, { attempt: job.attempts, input: redactBound(d.inputs, input), error: null, errorKind: null });
      await tx.jobAttempt.updateMany({ where: { orgId: job.orgId, jobId: job.id, outcome: null, attemptNo: { lt: job.attempts } }, data: { outcome: "LEASE_EXPIRED", finishedAt: this.clock() } });
      await this.attemptStart(tx, job, workerId);
      if (recovering) w.log("WARN", "node.recovered", { node: nodeId, attempt: job.attempts }, nodeId);

      const outputs: Record<string, unknown> = {};
      for (const [id, n] of Object.entries(w.state.nodes)) if (n.status === "succeeded") outputs[id] = n.output ?? null;
      const trig = w.trigger;
      return {
        d, def, input, config: cfg.data as Record<string, unknown>, logs: [],
        ctx: {
          orgId: w.ex.orgId, executionId: w.ex.id, workflowId: w.ex.workflowId, workflowVersion: w.version.versionNo, correlationId: w.ex.correlationId ?? w.ex.id,
          trigger: { kind: trig.kind, nodeId: trig.nodeId, payload: Object.freeze(structuredClone(trig.payload)) },
          outputs: Object.freeze(structuredClone(outputs)),
          permissions: { userId: w.version.runAsUserId, has: (p: string) => granted.has(p) },
          nodeId, attempt: job.attempts, shadow: w.ex.shadow, now: w.now, idempotencyKey: `${w.ex.id}:${nodeId}`,
        },
      };
    });
    return r ?? "void";
  }

  private async attemptStart(tx: Tx, job: ClaimedJob, workerId: string) {
    await tx.jobAttempt.createMany({ skipDuplicates: true, data: [{ orgId: job.orgId, jobId: job.id, attemptNo: job.attempts, workerId }] });
  }

  private async dead(tx: Tx, w: Work, job: ClaimedJob, nodeId: string, reason: string, error: string) {
    await this.closeJob(tx, job, "DEAD", error);
    w.dead.push({ jobId: job.id, reason, error, snapshot: { jobId: job.id, executionId: job.executionId, node: nodeId, attempts: job.attempts, maxAttempts: job.maxAttempts, kind: job.kind } });
  }

  /** Runs the handler outside any transaction, with a timeout, a heartbeat that keeps the lease, and cancellation. */
  private async execute(prep: Prep, job: ClaimedJob, nodeId: string): Promise<Outcome> {
    const impl = this.impls.get(prep.d.type)!;
    const ac = new AbortController();
    let why: "timeout" | "cancelled" | "lost" | null = null;
    const abort = (r: "timeout" | "cancelled" | "lost") => { if (!why) { why = r; ac.abort(new AbortedError(r)); } };
    const aborted = new Promise<never>((_, rej) => ac.signal.addEventListener("abort", () => rej(new AbortedError(why!)), { once: true }));
    aborted.catch(() => undefined);
    const timer = setTimeout(() => abort("timeout"), prep.d.timeoutMs);
    const beat = setInterval(() => { void this.heartbeat(job).then((s) => { if (s !== "ok") abort(s); }, () => undefined); }, this.heartbeatMs);
    const ctx: NodeContext = { ...prep.ctx, signal: ac.signal, log: (level, message, data) => { prep.logs.push({ level, message, data }); } };
    try {
      const out = await Promise.race([Promise.resolve().then(() => impl.execute(ctx, prep.input as never, prep.config as never)), aborted]);
      if (why) throw new AbortedError(why);
      return { kind: "ok", output: (out.output ?? {}) as Json, port: out.port };
    } catch (e) {
      if (e instanceof AbortedError) return { kind: "error", error: e.reason, message: e.reason === "timeout" ? `Timed out after ${prep.d.timeoutMs} ms` : e.reason === "cancelled" ? "Cancelled" : "The lease was lost" };
      if (e instanceof NodeError) return { kind: "error", error: e.kind, message: e.message.slice(0, 1000) };
      return { kind: "error", error: "retryable", message: `Unexpected error: ${msg(e)}` };
    } finally { clearTimeout(timer); clearInterval(beat); }
  }

  private heartbeat(job: ClaimedJob) { return heartbeatJob(this.prisma, job, this.leaseMs); }

  private backoff(d: PlanNode, attempt: number): number {
    const p = d.retry, base = p.backoff === "fixed" ? p.initialMs : Math.min(p.maxMs, p.initialMs * 2 ** (attempt - 1));
    return Math.max(0, Math.round(base * (1 + (this.random() - 0.5) * 0.2)));
  }

  private async finish(job: ClaimedJob, nodeId: string, prep: Prep, outcome: Outcome): Promise<JobResult> {
    const r = await this.locked<JobResult>(job.orgId, job.executionId, async (tx, w) => {
      await this.checkLease(tx, job);
      const ns = w.state.nodes[nodeId], d = prep.d;
      if (!w.active || !ns || ns.status !== "running") { await this.closeJob(tx, job, "CANCELLED", "execution no longer running"); return "void"; }
      for (const l of prep.logs) w.log(l.level.toUpperCase() as "INFO", `handler.${l.level}`, { message: l.message, ...(l.data ?? {}) }, nodeId);

      let result = outcome;
      if (result.kind === "ok") {                                                                       // 8. validate output
        const port = result.port ?? "default";
        if (!prep.def.outputs.includes(port)) result = { kind: "error", error: "permanent", message: `The handler chose output "${port}", which ${d.type} does not have` };
        else {
          const bad = conforms(d.outputSchema, result.output, "output");
          if (bad.length) result = { kind: "error", error: "permanent", message: `The handler's output does not match its definition: ${bad.join("; ")}` };
        }
      }
      if (result.kind === "ok") {                                                                       // 9-10. persist and update dependants
        w.apply({ type: "node_succeeded", nodeId, output: result.output, ports: [result.port ?? "default"] });
        await this.closeJob(tx, job, "COMPLETED"); await this.attemptDone(tx, job, "SUCCESS");
        return "done";
      }
      let { error, message } = result;
      if (error === "timeout" && holds(prep.def)) error = "ambiguous";                                   // it may have acted before it timed out
      if (error === "cancelled" || error === "lost") { await this.closeJob(tx, job, "CANCELLED", message); return "void"; }

      if ((error === "retryable" || error === "timeout") && job.attempts < d.retry.maxAttempts) {       // controlled retry with backoff
        const delay = this.backoff(d, job.attempts);
        w.override.set(nodeId, "RETRYING");
        w.patches.set(nodeId, { error: message, errorKind: error });
        w.log("WARN", "retry.scheduled", { node: nodeId, attempt: job.attempts, of: d.retry.maxAttempts, delayMs: delay, error: redact(message), kind: error }, nodeId);
        await tx.automationJob.update({ where: { id: job.id }, data: { status: "RETRYING", leaseToken: null, leasedBy: null, leasedUntil: null, availableAt: new Date(this.clock().getTime() + delay), lastError: message } });
        await this.attemptDone(tx, job, "RETRYABLE_ERROR", message);
        return "retry";
      }
      if (error === "ambiguous") {
        w.fail(nodeId, message, "ambiguous"); await this.dead(tx, w, job, nodeId, "ambiguous", message); await this.attemptDone(tx, job, "AMBIGUOUS", message);
      } else if (error === "permanent") {
        w.fail(nodeId, message, "permanent"); await this.closeJob(tx, job, "COMPLETED", message); await this.attemptDone(tx, job, "PERMANENT_ERROR", message);
      } else {                                                                                          // out of attempts: dead-letter it so a person can see and requeue
        w.fail(nodeId, `${message} (gave up after ${job.attempts} attempts)`, error === "timeout" ? "timeout" : "retryable");
        await this.dead(tx, w, job, nodeId, "attempts_exhausted", message); await this.attemptDone(tx, job, "RETRYABLE_ERROR", message);
      }
      return "failed";
    });
    return r ?? "void";
  }

  // ---------------------------------------------------------------------------------------------------- cancel, approvals

  /** Cancels jobs and approvals that belong to a finished execution. */
  private async closeOpen(tx: Tx, w: Work) {
    const now = this.clock();
    await tx.automationJob.updateMany({ where: { orgId: w.ex.orgId, executionId: w.ex.id, status: { in: ["QUEUED", "RETRYING", "RUNNING"] } }, data: { status: "CANCELLED", completedAt: now } });
    await tx.automationApproval.updateMany({ where: { orgId: w.ex.orgId, executionId: w.ex.id, status: "PENDING" }, data: { status: "CANCELLED", decidedAt: now } });
  }

  /** Stops an execution: nothing queued will run, a running handler is told to stop, and its late result is discarded. */
  async cancel(orgId: string, executionId: string, o: { by?: string; reason?: string } = {}): Promise<{ status: ExecutionStatusValue; changed: boolean }> {
    const r = await this.locked(orgId, executionId, async (tx, w) => {
      if (!w.active) return { status: w.ex.status, changed: false };
      await this.closeOpen(tx, w);
      w.terminate("CANCELLED", o.reason ?? "Cancelled");
      w.log("WARN", "execution.cancelled", { by: o.by ?? null, reason: redact(o.reason ?? null) });
      return { status: "CANCELLED" as ExecutionStatusValue, changed: true };
    });
    if (!r) throw new EngineError("Execution not found", "not_found");
    return r;
  }

  /** A person's answer to an approval. The execution carries on down `approved` or `rejected`. */
  async decideApproval(orgId: string, approvalId: string, userId: string, outcome: "APPROVED" | "REJECTED", comment?: string): Promise<{ status: string }> {
    const found = await this.tx(orgId, (tx) => tx.automationApproval.findFirst({ where: { id: approvalId, orgId }, include: { nodeExecution: { select: { nodeKey: true } } } }));
    if (!found) throw new EngineError("Approval not found", "not_found");
    const role = await this.o.permissions.roleOf(orgId, userId);
    if (!role) throw new EngineError("Only members of this company can decide", "forbidden");
    if (found.assigneeUserId ? found.assigneeUserId !== userId : role !== found.assigneeRole && role !== "owner") throw new EngineError("This approval is not assigned to you", "forbidden");
    const r = await this.locked(orgId, found.executionId, async (tx, w) => {
      const a = await tx.automationApproval.findFirst({ where: { id: approvalId, orgId } });
      if (!a || a.status !== "PENDING") throw new EngineError("This approval has already been decided", "conflict");
      const dup = await tx.approvalDecision.findFirst({ where: { orgId, approvalId, decidedBy: userId } });
      if (dup) throw new EngineError("You already answered this approval", "conflict");
      await tx.approvalDecision.create({ data: { orgId, approvalId, decidedBy: userId, outcome, comment: comment ?? null } });
      const decisions = await tx.approvalDecision.findMany({ where: { orgId, approvalId } });
      const approved = decisions.filter((x) => x.outcome === "APPROVED").length;
      const final = outcome === "REJECTED" ? "REJECTED" : approved >= a.requiredCount ? "APPROVED" : null;
      if (!final) return { status: "PENDING" };
      await tx.automationApproval.update({ where: { id: a.id }, data: { status: final, decidedAt: this.clock() } });
      const port = final === "APPROVED" ? "approved" : "rejected";
      w.apply({ type: "node_succeeded", nodeId: found.nodeExecution.nodeKey, output: { decision: port, decidedBy: userId, ...(comment ? { comment } : {}) }, ports: [port] });
      return { status: final };
    });
    if (!r) throw new EngineError("Execution not found", "not_found");
    return r;
  }

  // ---------------------------------------------------------------------------------------------------- recovery

  /**
   * Housekeeping that makes the system self-healing; run it on a timer in every worker (it is safe to run in many at once).
   * It puts back jobs whose worker died, gives up on jobs that used all their attempts, re-creates a job a crash might have
   * lost, expires approvals nobody answered, and times out executions past their deadline.
   */
  async sweep(): Promise<{ requeued: number; gaveUp: number; orphans: number; approvalsExpired: number; timedOut: number }> {
    const out = { requeued: 0, gaveUp: 0, orphans: 0, approvalsExpired: 0, timedOut: 0 };
    // 1. jobs whose worker went silent go back to the queue (the lost attempt stays counted)
    out.requeued = await this.prisma.$executeRaw`UPDATE automation_jobs SET status = 'QUEUED', lease_token = NULL, leased_by = NULL, leased_until = NULL, updated_at = now()
      WHERE id IN (SELECT id FROM automation_jobs WHERE status = 'RUNNING' AND leased_until < now() AND attempts < max_attempts FOR UPDATE SKIP LOCKED)`;
    // 2. jobs that crashed workers too many times: fail the node and dead-letter the job
    const spent = await this.prisma.$queryRaw<{ id: string; org_id: string; execution_id: string }[]>`SELECT id, org_id, execution_id FROM automation_jobs
      WHERE (status IN ('QUEUED','RETRYING') AND attempts >= max_attempts) OR (status = 'RUNNING' AND leased_until < now() AND attempts >= max_attempts) LIMIT 100`;
    for (const j of spent) {
      const done = await this.locked(j.org_id, j.execution_id, async (tx, w) => {
        const job = await tx.automationJob.findFirst({ where: { id: j.id, orgId: j.org_id } });
        if (!job || !["QUEUED", "RETRYING", "RUNNING"].includes(job.status)) return false;
        const nodeId = String((job.payload as { nodeId?: string }).nodeId);
        if (job.status !== "RUNNING") await tx.automationJob.update({ where: { id: job.id }, data: { status: "RUNNING", leaseToken: randomUUID(), leasedBy: "sweeper", leasedUntil: new Date(Date.now() + 60_000) } });   // QUEUED -> DEAD is not a legal move; go through RUNNING
        const msg = "Gave up: the job used all its attempts (the worker kept dying or the lease kept expiring)";
        if (w.active && w.state.nodes[nodeId] && ["ready", "running"].includes(w.state.nodes[nodeId].status)) w.fail(nodeId, msg, "ambiguous");
        await tx.automationJob.update({ where: { id: job.id }, data: { status: "DEAD", lastError: msg, completedAt: this.clock() } });
        w.dead.push({ jobId: job.id, reason: "attempts_exhausted", error: msg, snapshot: { jobId: job.id, executionId: job.executionId, node: nodeId, attempts: job.attempts, maxAttempts: job.maxAttempts } });
        return true;
      });
      if (done) out.gaveUp++;
    }
    // 3. per company (executions are row-level secured, so each company is looked at on its own)
    const orgs = await this.prisma.organisation.findMany({ select: { id: true } });
    for (const { id: orgId } of orgs) {
      const q = await this.tx(orgId, async (tx) => ({
        orphans: await tx.$queryRaw<{ execution_id: string }[]>`SELECT DISTINCT ne.execution_id FROM node_executions ne JOIN workflow_executions we ON we.id = ne.execution_id AND we.org_id = ne.org_id
          WHERE ne.org_id = ${orgId}::uuid AND ne.status = 'QUEUED' AND we.status IN ('RUNNING','WAITING_APPROVAL')
            AND NOT EXISTS (SELECT 1 FROM automation_jobs j WHERE j.node_execution_id = ne.id AND j.status IN ('QUEUED','RUNNING','RETRYING'))`,
        due: await tx.automationApproval.findMany({ where: { orgId, status: "PENDING", dueAt: { lt: this.clock() } }, include: { nodeExecution: { select: { nodeKey: true } } }, take: 100 }),
        late: await tx.workflowExecution.findMany({ where: { orgId, status: { in: ["RUNNING", "WAITING_APPROVAL", "QUEUED"] }, deadlineAt: { lt: this.clock() } }, select: { id: true }, take: 100 }),
      }));
      for (const o of q.orphans) await this.locked(orgId, o.execution_id, async (_tx, w) => {
        for (const [id, n] of Object.entries(w.state.nodes)) if (n.status === "ready" && w.plan.nodes[id].execution === "handler" && w.rows.get(id)?.status === "QUEUED") { w.jobs.push({ nodeId: id, availableAt: this.clock() }); w.dirty = true; out.orphans++; }
      });
      for (const a of q.due) {
        const done = await this.locked(orgId, a.executionId, async (tx, w) => {
          const cur = await tx.automationApproval.findFirst({ where: { id: a.id, orgId } });
          if (!cur || cur.status !== "PENDING" || !w.active) return false;
          const nodeId = a.nodeExecution.nodeKey;
          const hasTimeoutPath = cur.onTimeout === "escalate" && w.plan.nodes[nodeId].out.some((e) => w.plan.edges[e].fromHandle === "timeout");
          const port = hasTimeoutPath ? "timeout" : "rejected";
          await tx.automationApproval.update({ where: { id: a.id }, data: { status: "EXPIRED", decidedAt: this.clock() } });
          w.log("WARN", "approval.expired", { node: nodeId, port }, nodeId);
          w.apply({ type: "node_succeeded", nodeId, output: { decision: port }, ports: [port] });
          return true;
        });
        if (done) out.approvalsExpired++;
      }
      for (const e of q.late) {
        const done = await this.locked(orgId, e.id, async (tx, w) => {
          if (!w.active || !w.ex.deadlineAt || w.ex.deadlineAt.getTime() >= this.clock().getTime()) return false;
          await this.closeOpen(tx, w); w.terminate("TIMED_OUT", "The execution passed its deadline"); w.log("ERROR", "execution.timed_out", {});
          return true;
        });
        if (done) out.timedOut++;
      }
    }
    return out;
  }

  // ---------------------------------------------------------------------------------------------------- reading results

  /** Everything recorded about one execution: its nodes in plan order, the timeline, approvals and job attempts. */
  async getExecution(orgId: string, executionId: string) {
    return this.tx(orgId, async (tx) => {
      const ex = await tx.workflowExecution.findFirst({ where: { id: executionId, orgId }, include: { version: { select: { versionNo: true, plan: true } }, workflow: { select: { name: true } } } });
      if (!ex) return null;
      const order = (ex.version.plan as unknown as Plan).order;
      const [nodes, logs, approvals, jobs, dead] = await Promise.all([
        tx.nodeExecution.findMany({ where: { orgId, executionId } }),
        tx.executionLog.findMany({ where: { orgId, executionId }, orderBy: { id: "asc" } }),
        tx.automationApproval.findMany({ where: { orgId, executionId }, include: { decisions: true } }),
        tx.automationJob.findMany({ where: { orgId, executionId }, include: { attemptLog: { orderBy: { attemptNo: "asc" } } } }),
        tx.deadLetterJob.findMany({ where: { orgId, executionId } }),
      ]);
      return {
        execution: { id: ex.id, workflowId: ex.workflowId, workflowName: ex.workflow.name, versionId: ex.versionId, versionNo: ex.version.versionNo, status: ex.status, triggerKind: ex.triggerKind, correlationId: ex.correlationId, shadow: ex.shadow,
          input: ex.input, output: ex.output, error: ex.error, createdAt: ex.createdAt, startedAt: ex.startedAt, finishedAt: ex.finishedAt, deadlineAt: ex.deadlineAt },
        nodes: [...nodes].sort((a, b) => order.indexOf(a.nodeKey) - order.indexOf(b.nodeKey)).map((n) => ({ id: n.nodeKey, type: n.nodeType, status: n.status, attempt: n.attempt, input: n.input, output: n.output, error: n.error, errorKind: n.errorKind, startedAt: n.startedAt, finishedAt: n.finishedAt })),
        logs: logs.map((l) => ({ id: Number(l.id), at: l.at, level: l.level, message: l.message, nodeExecutionId: l.nodeExecutionId, data: l.data })),
        approvals, jobs, deadLetters: dead,
      };
    });
  }

  /** Jobs that ran out of attempts or need a person, newest first. */
  async listDeadLetters(orgId: string, o: { includeResolved?: boolean } = {}) {
    return this.tx(orgId, (tx) => tx.deadLetterJob.findMany({ where: { orgId, ...(o.includeResolved ? {} : { resolvedAt: null }) }, orderBy: { diedAt: "desc" }, take: 200 }));
  }
  /** Records that a person looked at a dead letter and what they decided. The failed execution itself stays as it is: start a new one to retry. */
  async resolveDeadLetter(orgId: string, deadLetterId: string, userId: string, resolution: string) {
    const r = await this.tx(orgId, (tx) => tx.deadLetterJob.updateMany({ where: { id: deadLetterId, orgId, resolvedAt: null }, data: { resolvedAt: this.clock(), resolution: `${resolution} (by ${userId})`.slice(0, 500) } }));
    if (r.count !== 1) throw new EngineError("Dead letter not found or already resolved", "not_found");
  }

  async listExecutions(orgId: string, workflowId: string, limit = 50) {
    return this.tx(orgId, (tx) => tx.workflowExecution.findMany({ where: { orgId, workflowId }, orderBy: { createdAt: "desc" }, take: Math.min(limit, 200), select: { id: true, status: true, triggerKind: true, createdAt: true, finishedAt: true, versionId: true } }));
  }
}

export { SimulatedCrash };
