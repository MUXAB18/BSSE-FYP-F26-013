import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@exora/db";
import type { StartRequest, StartResult, TriggerKindName } from "../runtime/engine";
import { passesFilter, conditionList, type Condition } from "./conditions";
import { asSystem, errText, inOrg, noLog, type Log } from "./db";

/** The one thing the dispatcher needs from the execution engine. `ExecutionEngine` satisfies it; tests can pass a fake. */
export interface StartPort { start(orgId: string, req: StartRequest): Promise<StartResult> }

export interface DispatcherOptions {
  workerId?: string;
  /** Events claimed per round. */
  batch?: number;
  /** How long a claimed event is ours. If the dispatcher dies, the event is claimed again after this. */
  leaseMs?: number;
  /** Tries before an event is given up (each claim is one try, including a claim by a dispatcher that then crashed). */
  maxAttempts?: number;
  backoff?: { initialMs: number; maxMs: number };
  clock?: () => Date;
  log?: Log;
}
export interface DispatchStats { claimed: number; started: number; duplicates: number; skipped: number; retrying: number; failed: number; ignored: number; processed: number }
const zero = (): DispatchStats => ({ claimed: 0, started: 0, duplicates: 0, skipped: 0, retrying: 0, failed: 0, ignored: 0, processed: 0 });

interface Claimed { id: string; org_id: string; event_type: string; source_entity: string; source_entity_id: string; payload: Record<string, unknown>; correlation_id: string | null; attempts: number; target_trigger_id: string | null }
type FinalStatus = "PROCESSED" | "IGNORED" | "FAILED";
/** Engine refusals that retrying cannot fix. "not_runnable" (the workflow is paused or has no published version) is not a failure at all: nothing was due. */
const PERMANENT = new Set(["not_found", "bad_trigger", "bad_payload", "unsupported", "forbidden"]);

/**
 * Steps 2 to 7 of the event path.
 *  2. Claim waiting events (FOR UPDATE SKIP LOCKED plus a lease), so two dispatchers never hold the same event.
 *  3. Find the triggers that want it: subscribers of its topic, or the one trigger it was addressed to (webhook, manual run).
 *  4. Stay inside the event's company (every read and write below runs under that company's row-level security, and names org_id).
 *  5. Apply each trigger's conditions, then start the workflow. Starting uses the idempotency key `event:<event>:<trigger>`, so a
 *     retry, a crash and a second dispatcher can all try again and still produce exactly one execution.
 *  6. Record the result per trigger (`event_deliveries`) and per event.
 *  7. A trigger that failed for a reason that may pass is tried again with growing delays; after `maxAttempts` the event is marked FAILED and stays
 *     in the table, with the reason, for a person to look at.
 */
export class EventDispatcher {
  readonly workerId: string;
  private readonly batch: number; private readonly leaseMs: number; private readonly maxAttempts: number;
  private readonly backoff: { initialMs: number; maxMs: number };
  private readonly clock: () => Date;
  private readonly log: Log;

  constructor(private readonly prisma: PrismaClient, private readonly engine: StartPort, o: DispatcherOptions = {}) {
    this.workerId = o.workerId ?? `dispatcher-${randomUUID().slice(0, 8)}`;
    this.batch = o.batch ?? 20; this.leaseMs = o.leaseMs ?? 60_000; this.maxAttempts = o.maxAttempts ?? 8;
    this.backoff = o.backoff ?? { initialMs: 5_000, maxMs: 15 * 60_000 };
    this.clock = o.clock ?? (() => new Date()); this.log = o.log ?? noLog;
  }

  /** One round: claim up to `batch` waiting events and handle each. */
  async runOnce(): Promise<DispatchStats> {
    const stats = zero();
    const claimed = await this.claim(this.batch);
    stats.claimed = claimed.length;
    for (const ev of claimed) await this.handleSafely(ev, stats);
    return stats;
  }

  /** Handle one particular event now (used right after a manual run or a webhook call), if no one else holds it. */
  async dispatchNow(eventId: string): Promise<DispatchStats> {
    const stats = zero();
    const claimed = await this.claim(1, eventId);
    stats.claimed = claimed.length;
    for (const ev of claimed) await this.handleSafely(ev, stats);
    return stats;
  }

  private async claim(limit: number, only?: string): Promise<Claimed[]> {
    return asSystem(this.prisma, "event-dispatch", (tx) => tx.$queryRaw<Claimed[]>`
      UPDATE automation_events SET locked_until = now() + (${this.leaseMs} * interval '1 millisecond'), locked_by = ${this.workerId}, attempts = attempts + 1
      WHERE id IN (
        SELECT id FROM automation_events
        WHERE status IN ('RECEIVED','MATCHED') AND next_attempt_at <= now() AND (locked_until IS NULL OR locked_until < now())
          ${only ? Prisma.sql`AND id = ${only}::uuid` : Prisma.empty}
        ORDER BY next_attempt_at, received_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
      RETURNING id, org_id, event_type, source_entity, source_entity_id, payload, correlation_id, attempts, target_trigger_id`);
  }

  private delay(attempt: number) { return Math.min(this.backoff.maxMs, this.backoff.initialMs * 2 ** Math.max(0, attempt - 1)); }

  private async handleSafely(ev: Claimed, stats: DispatchStats) {
    try { await this.handle(ev, stats); } catch (e) {
      // Something outside our control failed (the database, say). Give the event back with a delay; or give up if it keeps happening.
      this.log("error", "event dispatch failed", { eventId: ev.id, topic: ev.event_type, attempt: ev.attempts, error: errText(e) });
      try { await this.release(ev, errText(e), stats); } catch (e2) { this.log("error", "could not release event; its lease will expire", { eventId: ev.id, error: errText(e2) }); }
    }
  }

  private async release(ev: Claimed, error: string, stats: DispatchStats) {
    const giveUp = ev.attempts >= this.maxAttempts, now = this.clock();
    await inOrg(this.prisma, ev.org_id, (tx) => tx.automationEvent.update({ where: { id: ev.id }, data: giveUp
      ? { status: "FAILED", lastError: error, processedAt: now, lockedUntil: null, lockedBy: null }
      : { lastError: error, nextAttemptAt: new Date(now.getTime() + this.delay(ev.attempts)), lockedUntil: null, lockedBy: null } }));
    if (giveUp) stats.failed++; else stats.retrying++;
  }

  private async handle(ev: Claimed, stats: DispatchStats) {
    const orgId = ev.org_id, now = this.clock();
    if (ev.attempts > this.maxAttempts) {   // claimed again and again by dispatchers that died with it: stop
      await this.release(ev, "Given up: dispatchers kept stopping while handling this event", stats); return;
    }

    // 3 + 4: who wants it, and do they still want it after their conditions
    const wanted = await inOrg(this.prisma, orgId, async (tx) => {
      const triggers = ev.target_trigger_id
        ? await tx.automationTrigger.findMany({ where: { orgId, id: ev.target_trigger_id }, include: { version: { select: { workflowId: true } } } })
        : (await tx.eventSubscription.findMany({ where: { orgId, topic: ev.event_type, active: true, trigger: { enabled: true, kind: "EVENT" } }, include: { trigger: { include: { version: { select: { workflowId: true } } } } } })).map((s) => s.trigger);
      const rows = triggers.map((t) => {
        if (!t.enabled) return { orgId, eventId: ev.id, triggerId: t.id, status: "SKIPPED" as const, lastError: "The trigger is switched off" };
        const cfg = (t.config ?? {}) as { conditions?: unknown; match?: "all" | "any" };
        let conditions: readonly Condition[] = [];
        try { conditions = conditionList.parse(cfg.conditions ?? []); } catch { return { orgId, eventId: ev.id, triggerId: t.id, status: "FAILED" as const, lastError: "The trigger's conditions are not valid" }; }
        const r = passesFilter({ conditions, match: cfg.match, filter: t.filter }, ev.payload, now);
        return r.ok ? { orgId, eventId: ev.id, triggerId: t.id, status: "PENDING" as const, lastError: null } : { orgId, eventId: ev.id, triggerId: t.id, status: "SKIPPED" as const, lastError: r.reason };
      });
      if (rows.length) await tx.eventDelivery.createMany({ data: rows, skipDuplicates: true });
      return tx.eventDelivery.findMany({ where: { orgId, eventId: ev.id }, include: { trigger: { select: { id: true, kind: true, nodeKey: true, enabled: true, version: { select: { workflowId: true } } } } } });
    });

    // 5 + 6: start each workflow that is due (outside any database transaction: starting has its own)
    let retryable = 0;
    for (const d of wanted) {
      if (d.status !== "PENDING") continue;
      const t = d.trigger;
      try {
        const r = await this.engine.start(orgId, { workflowId: t.version.workflowId, triggerKind: t.kind as TriggerKindName, triggerNodeId: t.nodeKey ?? undefined, payload: ev.payload, idempotencyKey: `event:${ev.id}:${t.id}`, correlationId: ev.correlation_id ?? ev.id });
        await inOrg(this.prisma, orgId, async (tx) => {
          await tx.eventDelivery.update({ where: { eventId_triggerId: { eventId: ev.id, triggerId: t.id } }, data: { status: "DELIVERED", executionId: r.executionId, deliveredAt: this.clock(), attempts: { increment: 1 }, lastError: null } });
          await tx.automationTrigger.update({ where: { id: t.id }, data: { lastFiredAt: this.clock() } });
        });
        if (r.duplicate) stats.duplicates++; else stats.started++;
      } catch (e) {
        const code = (e as { code?: string }).code ?? "";
        const msg = errText(e, 300);
        const status = code === "not_runnable" ? "SKIPPED" : PERMANENT.has(code) ? "FAILED" : "PENDING";
        if (status === "PENDING") retryable++;
        if (status === "SKIPPED") stats.skipped++;
        await inOrg(this.prisma, orgId, (tx) => tx.eventDelivery.update({ where: { eventId_triggerId: { eventId: ev.id, triggerId: t.id } }, data: { status, lastError: msg, attempts: { increment: 1 } } }));
        this.log(status === "PENDING" ? "warn" : "info", "event could not start a workflow", { eventId: ev.id, triggerId: t.id, code, status, error: msg });
      }
    }

    // 6 + 7: settle the event
    const gaveUp = retryable > 0 && ev.attempts >= this.maxAttempts;
    await inOrg(this.prisma, orgId, async (tx) => {
      if (gaveUp) await tx.eventDelivery.updateMany({ where: { orgId, eventId: ev.id, status: "PENDING" }, data: { status: "FAILED", lastError: `Gave up after ${ev.attempts} tries` } });
      const all = await tx.eventDelivery.findMany({ where: { orgId, eventId: ev.id }, select: { status: true, lastError: true } });
      const count = (s: string) => all.filter((d) => d.status === s).length;
      if (count("PENDING") > 0) {
        const lastError = all.find((d) => d.status === "PENDING")?.lastError ?? null;
        await tx.automationEvent.update({ where: { id: ev.id }, data: { status: "MATCHED", lastError, nextAttemptAt: new Date(this.clock().getTime() + this.delay(ev.attempts)), lockedUntil: null, lockedBy: null } });
        stats.retrying++; return;
      }
      const final: FinalStatus = count("FAILED") > 0 ? "FAILED" : count("DELIVERED") > 0 ? "PROCESSED" : "IGNORED";
      await tx.automationEvent.update({ where: { id: ev.id }, data: { status: final, processedAt: this.clock(), lastError: final === "FAILED" ? (all.find((d) => d.status === "FAILED")?.lastError ?? null) : null, lockedUntil: null, lockedBy: null } });
      if (final === "FAILED") stats.failed++; else if (final === "IGNORED") stats.ignored++; else stats.processed++;
    });
  }
}
