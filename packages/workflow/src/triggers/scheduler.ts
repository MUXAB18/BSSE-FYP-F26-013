import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@exora/db";
import { occurrencesBetween, type ScheduleDefinition } from "../schedule";
import { errText, inOrg, noLog, type Log } from "./db";
import type { StartPort } from "./dispatcher";
import { anchorOf, nextAt, rowDefinition, TriggerError } from "./sync";

export interface SchedulerOptions {
  workerId?: string;
  /** Schedules claimed per tick. */
  batch?: number;
  /** How long a claimed schedule is ours. A scheduler that dies mid-way loses it after this, and another picks it up. */
  lockMs?: number;
  /** After an outage, runs older than this are not listed one by one; they are summed up in one history entry. */
  lookbackMs?: number;
  log?: Log;
}
export interface SchedulerStats { claimed: number; fired: number; duplicates: number; missed: number; skipped: number; failed: number; completed: number }
const zero = (): SchedulerStats => ({ claimed: 0, fired: 0, duplicates: 0, missed: 0, skipped: 0, failed: 0, completed: 0 });
const PERMANENT = new Set(["not_found", "bad_trigger", "bad_payload", "unsupported", "forbidden"]);
type Note = { at: number; status: "FIRED" | "SKIPPED" | "MISSED" | "FAILED"; executionId?: string; note?: string };

/**
 * The scheduler. All of its state is in Postgres (`automation_schedules` and `schedule_executions`); the process keeps nothing.
 * Kill it, restart it, run two of them: a schedule is claimed with FOR UPDATE SKIP LOCKED and a lease, each occurrence starts its
 * execution under the key `schedule:<id>:<time>` (starting twice is harmless), and its history row is unique per (schedule, time).
 *
 * Missed runs (the scheduler was down, or the database was): the occurrences that came due are sorted into on time (within the schedule's
 * grace period) and late, and the schedule's misfire policy decides what happens to the late ones:
 *   SKIP       only occurrences that are still on time run; the rest are recorded as missed;
 *   FIRE_ONCE  the most recent due occurrence runs once (the catch-up run); earlier ones are recorded as missed;
 *   FIRE_ALL   every due occurrence runs, oldest first, at most `maxCatchUp` of the newest ones; any older are recorded as missed.
 * Then the schedule moves on to its next future occurrence. Time spent paused or switched off is never "missed".
 */
export class Scheduler {
  readonly workerId: string;
  private readonly batch: number; private readonly lockMs: number; private readonly lookbackMs: number; private readonly log: Log;
  constructor(private readonly prisma: PrismaClient, private readonly engine: StartPort, o: SchedulerOptions = {}) {
    this.workerId = o.workerId ?? `scheduler-${randomUUID().slice(0, 8)}`;
    this.batch = o.batch ?? 10; this.lockMs = o.lockMs ?? 60_000; this.lookbackMs = o.lookbackMs ?? 24 * 3_600_000; this.log = o.log ?? noLog;
  }

  /** One pass at `now` (default: the current time). */
  async tick(now: Date = new Date()): Promise<SchedulerStats> {
    const stats = zero();
    const claimed = await this.prisma.$queryRaw<{ id: string; org_id: string }[]>`
      UPDATE automation_schedules SET locked_until = ${new Date(now.getTime() + this.lockMs)}, locked_by = ${this.workerId}
      WHERE id IN (SELECT id FROM automation_schedules WHERE enabled AND completed_at IS NULL AND next_fire_at <= ${now} AND (locked_until IS NULL OR locked_until < ${now})
                   ORDER BY next_fire_at LIMIT ${this.batch} FOR UPDATE SKIP LOCKED)
      RETURNING id, org_id`;
    stats.claimed = claimed.length;
    for (const c of claimed) {
      try { await this.process(c.org_id, c.id, now, stats); }
      catch (e) {
        // Leave nextFireAt where it is; the lease runs out and the schedule is tried again. History rows already written are not repeated.
        this.log("error", "schedule could not be processed; it will be retried", { scheduleId: c.id, error: errText(e) });
        await this.prisma.$executeRaw`UPDATE automation_schedules SET locked_until = NULL, locked_by = NULL WHERE id = ${c.id}::uuid AND locked_by = ${this.workerId}`.catch(() => undefined);
      }
    }
    return stats;
  }

  private async process(orgId: string, scheduleId: string, now: Date, stats: SchedulerStats) {
    const s = await inOrg(this.prisma, orgId, (tx) => tx.automationSchedule.findFirst({ where: { id: scheduleId, orgId }, include: { trigger: { select: { nodeKey: true, enabled: true } } } }));
    if (!s || !s.nextFireAt) return;
    const def: ScheduleDefinition = rowDefinition(s), anchor = anchorOf(s);
    const first = s.nextFireAt.getTime(), nowMs = now.getTime();

    // which occurrences came due (the claim guarantees the stored one is not in the future)
    const notes: Note[] = [];
    const lookStart = nowMs - this.lookbackMs;
    let due: number[];
    if (first >= lookStart) due = [first, ...occurrencesBetween(def, first, nowMs, { anchor }, 2000).times];
    else {
      due = occurrencesBetween(def, lookStart, nowMs, { anchor }, 2000).times;
      notes.push({ at: first, status: "MISSED", note: `Runs from this time until ${new Date(lookStart).toISOString()} were missed and are not listed one by one (the scheduler was not running for more than ${Math.round(this.lookbackMs / 3_600_000)} hours)` });
    }

    const onTime = (t: number) => nowMs - t <= s.graceMs;
    let fire: number[];
    if (s.misfire === "SKIP") fire = due.filter(onTime);
    else if (s.misfire === "FIRE_ONCE") fire = due.length ? [due[due.length - 1]] : [];
    else fire = s.maxCatchUp > 0 ? due.slice(-s.maxCatchUp) : due.filter(onTime);
    const fireSet = new Set(fire);
    for (const t of due) if (!fireSet.has(t)) notes.push({ at: t, status: "MISSED", note: `Not run: it was ${Math.round((nowMs - t) / 1000)} s late and the schedule's rule is ${s.misfire}` });

    // run them, oldest first
    for (const t of fire) {
      const late = Math.max(0, nowMs - t);
      const iso = new Date(t).toISOString();
      try {
        const r = await this.engine.start(orgId, { workflowId: s.workflowId, triggerKind: "SCHEDULE", triggerNodeId: s.trigger.nodeKey ?? undefined, payload: { scheduledFor: iso }, idempotencyKey: `schedule:${s.id}:${iso}`, correlationId: `schedule:${s.id}`, priority: 0 });
        if (r.duplicate) stats.duplicates++; else stats.fired++;
        notes.push({ at: t, status: "FIRED", executionId: r.executionId, note: late > s.graceMs ? `Catch-up run, ${Math.round(late / 1000)} s after its time` : undefined });
      } catch (e) {
        const code = (e as { code?: string }).code ?? "";
        if (code === "not_runnable") { stats.skipped++; notes.push({ at: t, status: "SKIPPED", note: errText(e, 200) }); }
        else if (PERMANENT.has(code)) { stats.failed++; notes.push({ at: t, status: "FAILED", note: errText(e, 200) }); }
        else throw e;                                         // may pass: try the whole schedule again later
      }
    }
    stats.missed += notes.filter((n) => n.status === "MISSED").length;

    // history and the move to the next occurrence
    const next = nextAt(def, nowMs, anchor);
    await inOrg(this.prisma, orgId, async (tx) => {
      if (notes.length) await tx.scheduleExecution.createMany({ data: notes.map((n) => ({ orgId, scheduleId: s.id, fireAt: new Date(n.at), status: n.status, executionId: n.executionId ?? null, note: n.note ?? null, lateMs: Math.max(0, nowMs - n.at) })), skipDuplicates: true });
      const fired = notes.some((n) => n.status === "FIRED");
      await tx.automationSchedule.update({ where: { id: s.id }, data: { nextFireAt: next, ...(fired ? { lastFiredAt: now } : {}), lockedUntil: null, lockedBy: null, ...(next === null ? { completedAt: now, enabled: false } : {}) } });
    });
    if (next === null) stats.completed++;
  }
}

// ---- management -----------------------------------------------------------------------------------------------------
export interface ScheduleView { id: string; workflowId: string; triggerId: string; kind: string; spec: unknown; cron: string | null; timezone: string; startsAt: Date | null; endsAt: Date | null; misfire: string; enabled: boolean; paused: boolean; completed: boolean; nextFireAt: Date | null; lastFiredAt: Date | null }
const view = (s: { id: string; workflowId: string; triggerId: string; kind: string; spec: unknown; cron: string | null; timezone: string; startsAt: Date | null; endsAt: Date | null; misfire: string; enabled: boolean; pausedAt: Date | null; completedAt: Date | null; nextFireAt: Date | null; lastFiredAt: Date | null }): ScheduleView =>
  ({ id: s.id, workflowId: s.workflowId, triggerId: s.triggerId, kind: s.kind, spec: s.spec, cron: s.cron, timezone: s.timezone, startsAt: s.startsAt, endsAt: s.endsAt, misfire: s.misfire, enabled: s.enabled, paused: s.pausedAt !== null, completed: s.completedAt !== null, nextFireAt: s.nextFireAt, lastFiredAt: s.lastFiredAt });

export async function listSchedules(prisma: PrismaClient, orgId: string, f: { workflowId?: string } = {}): Promise<ScheduleView[]> {
  return (await inOrg(prisma, orgId, (tx) => tx.automationSchedule.findMany({ where: { orgId, ...(f.workflowId ? { workflowId: f.workflowId } : {}) }, orderBy: { createdAt: "asc" } }))).map(view);
}

export async function pauseSchedule(prisma: PrismaClient, orgId: string, scheduleId: string, now: Date = new Date()): Promise<ScheduleView> {
  return inOrg(prisma, orgId, async (tx) => {
    const s = await tx.automationSchedule.findFirst({ where: { id: scheduleId, orgId } });
    if (!s) throw new TriggerError("Schedule not found", "not_found");
    if (s.completedAt) throw new TriggerError("The schedule has finished and cannot be paused", "conflict");
    return view(await tx.automationSchedule.update({ where: { id: s.id }, data: { enabled: false, pausedAt: s.pausedAt ?? now } }));
  });
}

/** Resumes counting from now: the time it was paused is not treated as missed. */
export async function resumeSchedule(prisma: PrismaClient, orgId: string, scheduleId: string, now: Date = new Date()): Promise<ScheduleView> {
  return inOrg(prisma, orgId, async (tx) => {
    const s = await tx.automationSchedule.findFirst({ where: { id: scheduleId, orgId }, include: { trigger: { select: { enabled: true } } } });
    if (!s) throw new TriggerError("Schedule not found", "not_found");
    if (s.completedAt) throw new TriggerError("The schedule has finished and cannot be resumed", "conflict");
    const next = nextAt(rowDefinition(s), now.getTime(), anchorOf(s));
    if (next === null) return view(await tx.automationSchedule.update({ where: { id: s.id }, data: { enabled: false, completedAt: now, nextFireAt: null } }));
    return view(await tx.automationSchedule.update({ where: { id: s.id }, data: { enabled: s.trigger.enabled, pausedAt: null, nextFireAt: next, lockedUntil: null, lockedBy: null } }));
  });
}

export interface ScheduleHistoryEntry { fireAt: Date; status: string; executionId: string | null; note: string | null; lateMs: number | null; recordedAt: Date }
export async function scheduleHistory(prisma: PrismaClient, orgId: string, scheduleId: string, limit = 50): Promise<ScheduleHistoryEntry[]> {
  const rows = await inOrg(prisma, orgId, (tx) => tx.scheduleExecution.findMany({ where: { orgId, scheduleId }, orderBy: { fireAt: "desc" }, take: Math.min(Math.max(1, limit), 500) }));
  return rows.map((r) => ({ fireAt: r.fireAt, status: r.status, executionId: r.executionId, note: r.note, lateMs: r.lateMs, recordedAt: r.createdAt }));
}
