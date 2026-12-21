import type { PrismaClient } from "@exora/db";
import { EXECUTION_TRANSITIONS, type ExecutionStatusValue } from "@exora/shared";
import { NODE } from "../builtins";
import type { Json } from "../expr";
import { advance, begin, initState, resolveInputs, type Command, type Event, type ExecState } from "../interpret";
import type { Plan } from "../plan";
import { redact, redactBound } from "../redact";

export type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];
export type Level = "DEBUG" | "INFO" | "WARN" | "ERROR";
export interface ExRow {
  id: string; orgId: string; workflowId: string; versionId: string; status: ExecutionStatusValue; triggerKind: string; idempotencyKey: string;
  correlationId: string | null; shadow: boolean; priority: number; input: unknown; startedBy: string | null; revision: number;
  createdAt: Date; startedAt: Date | null; deadlineAt: Date | null;
}
export interface NodeRow { id: string; nodeKey: string; status: ExecutionStatusValue; attempt: number; startedAt: Date | null }
export interface VersionInfo { versionNo: number; runAsUserId: string | null }
interface LogEntry { nodeId?: string; level: Level; message: string; data: Record<string, unknown> }
interface JobReq { nodeId: string; availableAt: Date }
interface ApprovalReq { nodeId: string; title: string; summary?: string; assigneeRole: string; dueAt: Date; onTimeout: string }
interface DeadReq { jobId: string; reason: string; error: string; snapshot: Record<string, unknown> }
interface Final { status: ExecutionStatusValue; error?: string | null; output?: Record<string, unknown> }
interface Patch { attempt?: number; input?: unknown; startedAt?: Date; error?: string | null; errorKind?: string | null }
const j = (v: unknown) => v as never;

/** Shortest legal chain of database statuses from `from` to `to` (the transition trigger allows nothing else). */
export function statusPath(from: ExecutionStatusValue, to: ExecutionStatusValue): ExecutionStatusValue[] {
  if (from === to) return [];
  const prev = new Map<string, ExecutionStatusValue | null>([[from, null]]);
  const queue: ExecutionStatusValue[] = [from];
  while (queue.length) {
    const s = queue.shift()!;
    for (const n of EXECUTION_TRANSITIONS[s]) if (!prev.has(n)) { prev.set(n, s); queue.push(n); }
  }
  if (!prev.has(to)) throw new Error(`No legal status path ${from} -> ${to}`);
  const out: ExecutionStatusValue[] = [];
  for (let s: ExecutionStatusValue | null = to; s && s !== from; s = prev.get(s) ?? null) out.unshift(s);
  return out;
}

/**
 * One locked view of one execution. Everything that changes an execution goes through here: events are applied to the pure
 * interpreter, and `flush` writes the whole outcome (node rows, jobs, approvals, logs, execution row) in the caller's
 * transaction. The caller holds the execution row lock, so two workers can never interleave on the same execution.
 */
export class Work {
  state: ExecState;
  readonly logs: LogEntry[] = [];
  readonly jobs: JobReq[] = [];
  readonly approvals: ApprovalReq[] = [];
  readonly dead: DeadReq[] = [];
  readonly patches = new Map<string, Patch>();
  readonly override = new Map<string, ExecutionStatusValue>();
  readonly errorKinds = new Map<string, string>();
  final?: Final;
  dirty = false;
  private ready: string[] = [];
  private finishStatus?: "succeeded" | "failed" | "cancelled";

  constructor(readonly ex: ExRow, readonly plan: Plan, state: ExecState | null, readonly rows: Map<string, NodeRow>, readonly version: VersionInfo, private readonly clock: () => Date, private readonly fixedNow?: Date) {
    this.state = state ?? initState(plan, "");
  }

  /** Fixed for the whole execution so a replay or a retry evaluates `now()` the same way. */
  get now(): Date { return this.fixedNow ?? this.ex.startedAt ?? this.ex.createdAt; }
  get active(): boolean { return this.state.status === "running" && !this.final; }
  get trigger() { return { kind: this.ex.triggerKind, nodeId: this.state.entry, payload: (this.state.nodes[this.state.entry]?.output ?? null) as Record<string, unknown> | null }; }

  log(level: Level, message: string, data: Record<string, unknown> = {}, nodeId?: string) { this.logs.push({ nodeId, level, message, data }); this.dirty = true; }

  /** Applies one event. Returns false when it changed nothing (a duplicate or late event). */
  apply(ev: Event): boolean {
    const before = this.state, r = advance(this.plan, before, ev, { now: this.now });
    if (!r.changed) return false;
    this.state = r.state; this.dirty = true;
    this.logChanges(before, r.state);
    for (const c of r.commands) this.collect(c);
    return true;
  }

  /** Starts a brand-new execution at its trigger. */
  start(entry: string, payload: Json) {
    const before = initState(this.plan, entry), r = begin(this.plan, entry, payload);
    this.state = r.state; this.dirty = true;
    this.logChanges(before, r.state);
    for (const c of r.commands) this.collect(c);
  }

  private collect(c: Command) { if (c.kind === "run_node") this.ready.push(c.nodeId); else this.finishStatus = c.status; }

  private logChanges(before: ExecState, after: ExecState) {
    for (const [id, n] of Object.entries(after.nodes)) {
      const was = before.nodes[id]?.status;
      if (was === n.status) continue;
      const name = this.plan.nodes[id].name;
      if (n.status === "running") this.log("INFO", "node.started", { node: id, name, type: this.plan.nodes[id].type }, id);
      else if (n.status === "succeeded") {
        this.log("INFO", "node.completed", { node: id, name, output: redact(n.output ?? null) }, id);
        const port = n.ports?.[0];
        if (port && (port !== "default" || this.plan.nodes[id].category === "conditional")) this.log("INFO", "branch.selected", { node: id, name, port }, id);
      } else if (n.status === "failed") this.log("ERROR", "node.failed", { node: id, name, error: redact(n.error ?? ""), handled: !!n.handled }, id);
      else if (n.status === "skipped") this.log("DEBUG", "node.skipped", { node: id, name }, id);
      else if (n.status === "cancelled") this.log("DEBUG", "node.cancelled", { node: id, name }, id);
    }
  }

  fail(nodeId: string, error: string, kind: string) {
    this.errorKinds.set(nodeId, kind);
    this.apply({ type: "node_failed", nodeId, error });
  }

  /** Cancels or times out the whole execution. Returns false when it had already finished. */
  terminate(status: "CANCELLED" | "TIMED_OUT", reason: string): boolean {
    if (!this.active) return false;
    this.state = { ...this.state }; // the interpreter clones on apply; this keeps `before` intact for logging
    const before = this.state;
    const r = advance(this.plan, before, { type: "cancel" });
    this.state = r.state; this.dirty = true;
    this.logChanges(before, r.state);
    this.final = { status, error: reason };
    this.finishStatus = status === "CANCELLED" ? "cancelled" : "failed";
    this.ready = [];
    return true;
  }

  /** Runs everything the engine itself does (control nodes, approvals, timers) and queues jobs for the rest, until nothing more can start. */
  dispatch() {
    while (this.ready.length && this.active) {
      const id = this.ready.shift()!, n = this.state.nodes[id], d = this.plan.nodes[id];
      if (!n || n.status !== "ready") continue;
      if (d.execution === "handler") { this.jobs.push({ nodeId: id, availableAt: this.clock() }); continue; }
      if (d.type === NODE.wait) { this.jobs.push({ nodeId: id, availableAt: new Date(this.clock().getTime() + Number(d.config.ms)) }); this.log("INFO", "wait.scheduled", { node: id, ms: d.config.ms }, id); continue; }
      if (d.type === NODE.approval) { this.requestApproval(id); continue; }
      if (d.type === NODE.loop) { this.fail(id, "Repeat nodes cannot run yet", "permanent"); continue; }
      this.apply({ type: "node_started", nodeId: id });
      this.apply({ type: "node_succeeded", nodeId: id, output: {} });
    }
  }

  private requestApproval(id: string) {
    const d = this.plan.nodes[id];
    let input: Record<string, Json>;
    try { input = resolveInputs(this.plan, this.state, id, { now: this.now }); } catch (e) { return this.fail(id, `Could not read approval inputs: ${(e as Error).message}`, "permanent"); }
    this.apply({ type: "node_started", nodeId: id });
    this.apply({ type: "node_waiting", nodeId: id });
    const dueAt = new Date(this.clock().getTime() + Number(d.config.timeoutMs));
    this.approvals.push({ nodeId: id, title: String(input.title ?? d.name).slice(0, 200), summary: input.summary ? String(input.summary).slice(0, 2000) : undefined, assigneeRole: String(d.config.assigneeRole), dueAt, onTimeout: String(d.config.onTimeout) });
    this.patches.set(id, { ...this.patches.get(id), input: redactBound(d.inputs, input) });
    this.log("INFO", "approval.requested", { node: id, title: redact(input.title ?? null), assigneeRole: d.config.assigneeRole, dueAt: dueAt.toISOString() }, id);
  }

  /** Decides what the execution row should say, and what it finished as. */
  private finalize() {
    if (this.final || !this.finishStatus) return;
    const nodes = this.state.nodes;
    if (this.finishStatus === "succeeded") {
      const ends = Object.keys(nodes).filter((id) => this.plan.nodes[id].type === NODE.end && nodes[id].status === "succeeded");
      const failedEnd = ends.find((id) => this.plan.nodes[id].config.outcome === "failure");
      this.final = failedEnd
        ? { status: "FAILED", error: `Ended with failure at "${this.plan.nodes[failedEnd].name}"`, output: { reached: ends } }
        : { status: "COMPLETED", output: { reached: ends } };
    } else if (this.finishStatus === "failed") {
      const bad = Object.entries(nodes).find(([, n]) => n.status === "failed" && !n.handled);
      this.final = { status: "FAILED", error: bad ? `${this.plan.nodes[bad[0]].name}: ${bad[1].error}` : "Failed", output: {} };
    } else this.final = { status: "CANCELLED" };
    if (this.final.status === "COMPLETED") this.log("INFO", "execution.completed", { reached: this.final.output?.reached ?? [] });
    else if (this.final.status === "FAILED") this.log("ERROR", "execution.failed", { error: redact(this.final.error ?? "") });
  }

  private dbStatus(id: string, row: NodeRow): ExecutionStatusValue {
    const o = this.override.get(id); if (o) return o;
    const n = this.state.nodes[id];
    switch (n.status) {
      case "pending": return "PENDING";
      case "ready": return "QUEUED";
      case "running": return row.status === "RETRYING" ? "RETRYING" : "RUNNING";
      case "waiting": return "WAITING_APPROVAL";
      case "succeeded": return "COMPLETED";
      case "failed": return this.errorKinds.get(id) === "timeout" ? "TIMED_OUT" : "FAILED";
      default: return "CANCELLED";
    }
  }

  /** Writes everything this Work collected. Called once, inside the transaction that holds the execution lock. */
  async flush(tx: Tx) {
    if (!this.dirty && !this.override.size && !this.patches.size) return;
    this.dispatchPending();
    this.finalize();
    const orgId = this.ex.orgId, exId = this.ex.id;

    // 1. node rows, one legal step at a time
    for (const [id, n] of Object.entries(this.state.nodes)) {
      const row = this.rows.get(id); if (!row) continue;
      const patch = this.patches.get(id) ?? {}, target = this.dbStatus(id, row), steps = statusPath(row.status, target);
      if (!steps.length && !Object.keys(patch).length) continue;
      const now = this.clock();
      const data: Record<string, unknown> = { ...patch, input: patch.input === undefined ? undefined : j(patch.input) };
      const toRunning = steps.includes("RUNNING") || target === "RUNNING";
      if (toRunning && !row.startedAt && !data.startedAt) data.startedAt = now;
      const terminal = ["COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"].includes(target);
      if (terminal && steps.length) {
        data.finishedAt = now;
        if (target === "COMPLETED") data.output = j(redact(n.output ?? {}));
        if (target === "FAILED" || target === "TIMED_OUT") { data.error = String(redact(n.error ?? "")); data.errorKind = this.errorKinds.get(id) ?? "permanent"; }
        if (target === "CANCELLED") data.errorKind = n.status === "skipped" ? "skipped" : "cancelled";
      }
      for (let i = 0; i < steps.length; i++) {
        const last = i === steps.length - 1;
        const r = await tx.nodeExecution.updateMany({ where: { id: row.id, orgId, status: i === 0 ? row.status : steps[i - 1] }, data: j({ status: steps[i], ...(last ? data : {}) }) });
        if (r.count !== 1) throw new Error(`Node ${id} was changed by someone else (expected ${i === 0 ? row.status : steps[i - 1]})`);
      }
      if (!steps.length) await tx.nodeExecution.updateMany({ where: { id: row.id, orgId }, data: j(data) });
      row.status = target; if (patch.attempt !== undefined) row.attempt = patch.attempt; if (data.startedAt) row.startedAt = data.startedAt as Date;
    }
    this.patches.clear(); this.override.clear();

    // 2. approvals the engine opened
    for (const a of this.approvals.splice(0)) {
      const row = this.rows.get(a.nodeId)!;
      await tx.automationApproval.create({ data: { orgId, executionId: exId, nodeExecutionId: row.id, title: a.title, summary: a.summary, assigneeRole: j(a.assigneeRole), dueAt: a.dueAt, onTimeout: a.onTimeout } });
    }
    // 3. jobs (idempotent: the key is the same however often this runs)
    for (const q of this.jobs.splice(0)) {
      const row = this.rows.get(q.nodeId)!, d = this.plan.nodes[q.nodeId];
      await tx.automationJob.createMany({ skipDuplicates: true, data: [{
        orgId, executionId: exId, nodeExecutionId: row.id, kind: "run_node", payload: { nodeId: q.nodeId }, priority: this.ex.priority, availableAt: q.availableAt,
        // the policy's tries, plus room for attempts lost to a crashed worker (those are not the node's fault)
        maxAttempts: d.retry.maxAttempts + 2, idempotencyKey: `${exId}:${q.nodeId}:run`,
      }] });
    }
    // 4. dead letters
    for (const d of this.dead.splice(0)) await tx.deadLetterJob.createMany({ skipDuplicates: true, data: [{ orgId, jobId: d.jobId, executionId: exId, reason: d.reason, error: d.error, snapshot: j(d.snapshot) }] });
    // 5. logs
    const logs = this.logs.splice(0);
    if (logs.length) await tx.executionLog.createMany({ data: logs.map((l) => ({ orgId, executionId: exId, nodeExecutionId: l.nodeId ? this.rows.get(l.nodeId)?.id ?? null : null, level: l.level, message: l.message, data: j(redact(l.data)) })) });

    // 6. the execution row
    const patch: Record<string, unknown> = { state: j(this.state), revision: { increment: 1 } };
    const now = this.clock();
    let target: ExecutionStatusValue;
    if (this.final) {
      target = this.final.status; patch.finishedAt = now; patch.expiresAt = new Date(now.getTime() + 90 * 86400_000);
      patch.output = j(this.final.output ?? {}); patch.error = this.final.error ?? null;
    } else {
      const states = Object.values(this.state.nodes).map((n) => n.status);
      const waiting = states.includes("waiting"), busy = states.some((s) => s === "ready" || s === "running");
      target = waiting && !busy ? "WAITING_APPROVAL" : "RUNNING";
    }
    const steps = statusPath(this.ex.status, target);
    for (let i = 0; i < steps.length; i++) {
      const from = i === 0 ? this.ex.status : steps[i - 1];
      const extra: Record<string, unknown> = steps[i] === "QUEUED" ? { queuedAt: now } : steps[i] === "RUNNING" && !this.ex.startedAt ? { startedAt: this.now } : {};
      const last = i === steps.length - 1;
      const r = await tx.workflowExecution.updateMany({ where: { id: exId, orgId, status: from }, data: j({ status: steps[i], ...extra, ...(last ? patch : {}) }) });
      if (r.count !== 1) throw new Error("The execution was changed by someone else");
      if (extra.startedAt) this.ex.startedAt = extra.startedAt as Date;
    }
    if (!steps.length) await tx.workflowExecution.updateMany({ where: { id: exId, orgId }, data: j(patch) });
    this.ex.status = target;
    if (this.final) await tx.outbox.create({ data: { orgId, topic: "workflow.execution.finished", aggregateId: exId, payload: { executionId: exId, workflowId: this.ex.workflowId, status: target } } });
    this.dirty = false;
  }

  private dispatchPending() { this.dispatch(); }
}
