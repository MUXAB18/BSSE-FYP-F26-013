import { Inject, Injectable } from "@nestjs/common";
import { tenantClient, type PrismaClient } from "@exora/db";
import { PRISMA } from "./tokens";

/**
 * Reliability monitoring (Chunk 17, docs/SECURITY_REPORT.md). One call answers "is the automation engine healthy?" for the caller's company:
 * every check is a plain measurement from the database with a threshold, a status (ok, warning, critical) and a sentence a person can act on.
 * Nothing is cached and nothing is guessed: a check whose data is absent says "unknown" rather than "ok".
 */
/** A worker that has not reported for this long is treated as gone (the same figure operations.service.ts uses). */
const WORKER_STALE_MS = 60_000;
export type Level = "ok" | "warning" | "critical" | "unknown";
export interface Check { id: string; label: string; level: Level; value: number | null; unit: string; message: string }

export interface Thresholds {
  dbLatencyWarnMs: number; dbLatencyCritMs: number;
  queueWaitWarnMs: number; queueWaitCritMs: number;
  schedulerLagWarnMs: number; schedulerLagCritMs: number;
  eventLagWarnMs: number; eventLagCritMs: number;
  failureRateWarn: number; failureRateCrit: number; failureMinRuns: number;
  providerStaleMs: number;
}
export const DEFAULT_THRESHOLDS: Thresholds = {
  dbLatencyWarnMs: 250, dbLatencyCritMs: 1_500, queueWaitWarnMs: 2 * 60_000, queueWaitCritMs: 10 * 60_000, schedulerLagWarnMs: 2 * 60_000, schedulerLagCritMs: 10 * 60_000,
  eventLagWarnMs: 2 * 60_000, eventLagCritMs: 10 * 60_000, failureRateWarn: 0.1, failureRateCrit: 0.3, failureMinRuns: 5, providerStaleMs: 30 * 60_000,
};

/** What the database says right now. `null` means the check could not be made. */
export interface Snapshot {
  db: { ok: boolean; latencyMs: number | null };
  workers: { alive: number; total: number; newestHeartbeatAgeMs: number | null } | null;
  queue: { queued: number; oldestWaitMs: number; running: number; stuckLeases: number; retrying: number } | null;
  scheduler: { enabled: number; overdue: number; maxLagMs: number } | null;
  events: { backlog: number; oldestAgeMs: number; failedLastHour: number } | null;
  executions: { h1: { finished: number; failed: number }; h24: { finished: number; failed: number } } | null;
  providers: { total: number; down: number; stale: number; errors: string[] } | null;
  integrations: { total: number; needsAttention: number; expired: number } | null;
  deadLetters: { unresolved: number; oldestAgeMs: number } | null;
}

const grade = (v: number, warn: number, crit: number): Level => (v >= crit ? "critical" : v >= warn ? "warning" : "ok");
const mins = (ms: number) => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);
const pct = (r: number) => `${Math.round(r * 1000) / 10}%`;
const rank: Record<Level, number> = { ok: 0, unknown: 1, warning: 2, critical: 3 };

/** Pure: a snapshot and thresholds in, checks out. Tested without a database. */
export function evaluate(s: Snapshot, t: Thresholds = DEFAULT_THRESHOLDS): { status: Level; checks: Check[] } {
  const c: Check[] = [];
  const add = (id: string, label: string, level: Level, value: number | null, unit: string, message: string) => c.push({ id, label, level, value, unit, message });

  if (!s.db.ok) add("database", "Database", "critical", null, "ms", "The database did not answer. Nothing can be saved or run until it does.");
  else add("database", "Database", grade(s.db.latencyMs ?? 0, t.dbLatencyWarnMs, t.dbLatencyCritMs), s.db.latencyMs, "ms", `Answered in ${s.db.latencyMs} ms.`);

  if (!s.workers) add("workers", "Workers", "unknown", null, "workers", "Worker status could not be read.");
  else if (s.workers.alive === 0) add("workers", "Workers", "critical", 0, "workers", "No worker is running, so no workflow will start or finish. Start the flow worker.");
  else add("workers", "Workers", "ok", s.workers.alive, "workers", `${s.workers.alive} worker${s.workers.alive === 1 ? "" : "s"} reporting (last heartbeat ${mins(s.workers.newestHeartbeatAgeMs ?? 0)} ago).`);

  if (!s.queue) add("queue", "Job queue", "unknown", null, "ms", "Queue status could not be read.");
  else {
    const lvl = s.queue.stuckLeases > 0 ? ((grade(s.queue.oldestWaitMs, t.queueWaitWarnMs, t.queueWaitCritMs) === "critical") ? "critical" : "warning") : grade(s.queue.oldestWaitMs, t.queueWaitWarnMs, t.queueWaitCritMs);
    add("queue", "Job queue", lvl, s.queue.oldestWaitMs, "ms", s.queue.queued === 0 && !s.queue.stuckLeases ? "Nothing is waiting." : `${s.queue.queued} waiting (oldest ${mins(s.queue.oldestWaitMs)}), ${s.queue.running} running, ${s.queue.retrying} retrying${s.queue.stuckLeases ? `, ${s.queue.stuckLeases} with an expired lease (the sweep will recover them)` : ""}.`);
  }

  if (!s.scheduler) add("scheduler", "Scheduler", "unknown", null, "ms", "Scheduler status could not be read.");
  else add("scheduler", "Scheduler", grade(s.scheduler.maxLagMs, t.schedulerLagWarnMs, t.schedulerLagCritMs), s.scheduler.maxLagMs, "ms",
    s.scheduler.overdue ? `${s.scheduler.overdue} of ${s.scheduler.enabled} schedules are overdue by up to ${mins(s.scheduler.maxLagMs)}.` : `${s.scheduler.enabled} schedule${s.scheduler.enabled === 1 ? "" : "s"} on time.`);

  if (!s.events) add("events", "Event processing", "unknown", null, "ms", "Event status could not be read.");
  else {
    const lvl = grade(s.events.oldestAgeMs, t.eventLagWarnMs, t.eventLagCritMs);
    add("events", "Event processing", lvl === "ok" && s.events.failedLastHour > 0 ? "warning" : lvl, s.events.oldestAgeMs, "ms",
      `${s.events.backlog} event${s.events.backlog === 1 ? "" : "s"} waiting${s.events.backlog ? ` (oldest ${mins(s.events.oldestAgeMs)})` : ""}; ${s.events.failedLastHour} failed in the last hour.`);
  }

  if (!s.executions) add("failures", "Execution failures", "unknown", null, "ratio", "Execution results could not be read.");
  else {
    const w = s.executions.h1.finished >= t.failureMinRuns ? s.executions.h1 : s.executions.h24, label = w === s.executions.h1 ? "last hour" : "last 24 hours";
    if (w.finished < t.failureMinRuns) add("failures", "Execution failures", "ok", null, "ratio", `Too few finished runs to judge (${w.finished} in 24 hours).`);
    else { const r = w.failed / w.finished; add("failures", "Execution failures", grade(r, t.failureRateWarn, t.failureRateCrit), Math.round(r * 1000) / 1000, "ratio", `${w.failed} of ${w.finished} runs failed in the ${label} (${pct(r)}).`); }
  }

  if (!s.providers) add("ai", "AI provider", "unknown", null, "providers", "AI provider status could not be read.");
  else if (s.providers.total === 0) add("ai", "AI provider", "unknown", null, "providers", "No AI provider has been checked yet. Agents will report that no model is connected.");
  else add("ai", "AI provider", s.providers.down === s.providers.total ? "critical" : s.providers.down || s.providers.stale ? "warning" : "ok", s.providers.down, "providers",
    s.providers.down ? `${s.providers.down} of ${s.providers.total} providers are not answering${s.providers.errors.length ? ` (${s.providers.errors.slice(0, 2).join("; ")})` : ""}.` : s.providers.stale ? `${s.providers.stale} provider check${s.providers.stale === 1 ? " is" : "s are"} out of date.` : `${s.providers.total} provider${s.providers.total === 1 ? "" : "s"} answering.`);

  if (!s.integrations) add("integrations", "Integrations", "unknown", null, "accounts", "Linked account status could not be read.");
  else add("integrations", "Integrations", s.integrations.needsAttention || s.integrations.expired ? "warning" : "ok", s.integrations.needsAttention + s.integrations.expired, "accounts",
    s.integrations.needsAttention || s.integrations.expired ? `${s.integrations.needsAttention} linked account${s.integrations.needsAttention === 1 ? "" : "s"} need attention, ${s.integrations.expired} expired.` : `${s.integrations.total} linked account${s.integrations.total === 1 ? "" : "s"} connected.`);

  if (!s.deadLetters) add("dead_letters", "Dead letters", "unknown", null, "jobs", "Dead letters could not be read.");
  else add("dead_letters", "Dead letters", s.deadLetters.unresolved === 0 ? "ok" : s.deadLetters.oldestAgeMs > 24 * 3_600_000 || s.deadLetters.unresolved >= 10 ? "critical" : "warning", s.deadLetters.unresolved, "jobs",
    s.deadLetters.unresolved === 0 ? "No job has given up." : `${s.deadLetters.unresolved} job${s.deadLetters.unresolved === 1 ? " has" : "s have"} given up and need${s.deadLetters.unresolved === 1 ? "s" : ""} a person (oldest ${mins(s.deadLetters.oldestAgeMs)}).`);

  const status = c.reduce<Level>((worst, x) => (rank[x.level] > rank[worst] ? x.level : worst), "ok");
  return { status, checks: c };
}

/** Alerts are the checks that are not ok, worst first. */
export const alertsOf = (checks: Check[]) => checks.filter((x) => x.level === "warning" || x.level === "critical").sort((a, b) => rank[b.level] - rank[a.level]);

@Injectable()
export class HealthService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  async ping(): Promise<{ ok: boolean; latencyMs: number | null }> {
    const t0 = Date.now();
    try { await Promise.race([this.prisma.$queryRaw`SELECT 1`, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 3_000))]); return { ok: true, latencyMs: Date.now() - t0 }; }
    catch { return { ok: false, latencyMs: null }; }
  }

  /** Each measurement is separate, so one failing query makes that check "unknown" instead of hiding all the others. */
  async snapshot(orgId: string, now = new Date()): Promise<Snapshot> {
    const db = tenantClient(this.prisma, orgId), t = now.getTime(), ago = (ms: number) => new Date(t - ms);
    const part = async <T>(f: () => Promise<T>): Promise<T | null> => { try { return await f(); } catch { return null; } };
    const [dbPing, workers, queue, scheduler, events, executions, providers, integrations, deadLetters] = await Promise.all([
      this.ping(),
      part(async () => {
        const rows = await this.prisma.automationWorker.findMany({ where: { lastHeartbeatAt: { gte: ago(86_400_000) }, status: { in: ["STARTING", "RUNNING", "DRAINING"] } }, select: { lastHeartbeatAt: true } });
        const alive = rows.filter((w) => t - w.lastHeartbeatAt.getTime() <= WORKER_STALE_MS);
        return { alive: alive.length, total: rows.length, newestHeartbeatAgeMs: rows.length ? Math.min(...rows.map((w) => t - w.lastHeartbeatAt.getTime())) : null };
      }),
      part(async () => {
        const [queued, oldest, running, stuck, retrying] = await Promise.all([
          db.automationJob.count({ where: { status: "QUEUED", availableAt: { lte: now } } }),
          db.automationJob.findFirst({ where: { status: "QUEUED", availableAt: { lte: now } }, orderBy: { availableAt: "asc" }, select: { availableAt: true } }),
          db.automationJob.count({ where: { status: "RUNNING" } }),
          db.automationJob.count({ where: { status: "RUNNING", leasedUntil: { lt: now } } }),
          db.automationJob.count({ where: { status: "RETRYING" } }),
        ]);
        return { queued, oldestWaitMs: oldest ? Math.max(0, t - oldest.availableAt.getTime()) : 0, running, stuckLeases: stuck, retrying };
      }),
      part(async () => {
        const [enabled, over] = await Promise.all([
          db.automationSchedule.count({ where: { enabled: true, pausedAt: null, completedAt: null } }),
          db.automationSchedule.findMany({ where: { enabled: true, pausedAt: null, completedAt: null, nextFireAt: { lt: ago(60_000) } }, select: { nextFireAt: true }, take: 500 }),
        ]);
        return { enabled, overdue: over.length, maxLagMs: over.length ? Math.max(...over.map((o) => t - o.nextFireAt!.getTime())) : 0 };
      }),
      part(async () => {
        const [backlog, oldest, failed] = await Promise.all([
          db.automationEvent.count({ where: { status: { in: ["RECEIVED", "MATCHED"] }, receivedAt: { lt: ago(30_000) } } }),
          db.automationEvent.findFirst({ where: { status: { in: ["RECEIVED", "MATCHED"] } }, orderBy: { receivedAt: "asc" }, select: { receivedAt: true } }),
          db.automationEvent.count({ where: { status: "FAILED", receivedAt: { gte: ago(3_600_000) } } }),
        ]);
        return { backlog, oldestAgeMs: oldest ? Math.max(0, t - oldest.receivedAt.getTime()) : 0, failedLastHour: failed };
      }),
      part(async () => {
        const win = async (ms: number) => {
          const rows = await db.workflowExecution.groupBy({ by: ["status"], where: { finishedAt: { gte: ago(ms) }, status: { in: ["COMPLETED", "FAILED", "TIMED_OUT"] } }, _count: { _all: true } });
          const n = (s: string) => rows.find((r) => r.status === s)?._count._all ?? 0;
          return { finished: n("COMPLETED") + n("FAILED") + n("TIMED_OUT"), failed: n("FAILED") + n("TIMED_OUT") };
        };
        return { h1: await win(3_600_000), h24: await win(86_400_000) };
      }),
      part(async () => {
        const rows = await this.prisma.aiProviderStatus.findMany();
        return { total: rows.length, down: rows.filter((r) => !r.ok).length, stale: rows.filter((r) => t - r.checkedAt.getTime() > DEFAULT_THRESHOLDS.providerStaleMs).length, errors: rows.filter((r) => !r.ok && r.errorMessage).map((r) => `${r.label}: ${r.errorMessage}`.slice(0, 120)) };
      }),
      part(async () => {
        const rows = await db.connection.groupBy({ by: ["status"], _count: { _all: true } });
        const expired = await db.connection.count({ where: { status: "connected", expiresAt: { lt: now } } });
        const n = (s: string) => rows.find((r) => r.status === s)?._count._all ?? 0;
        return { total: rows.reduce((a, r) => a + r._count._all, 0), needsAttention: n("needs_attention"), expired };
      }),
      part(async () => {
        const [unresolved, oldest] = await Promise.all([db.deadLetterJob.count({ where: { resolvedAt: null } }), db.deadLetterJob.findFirst({ where: { resolvedAt: null }, orderBy: { diedAt: "asc" }, select: { diedAt: true } })]);
        return { unresolved, oldestAgeMs: oldest ? Math.max(0, t - oldest.diedAt.getTime()) : 0 };
      }),
    ]);
    return { db: dbPing, workers, queue, scheduler, events, executions, providers, integrations, deadLetters };
  }

  async report(orgId: string, now = new Date()) {
    const snap = await this.snapshot(orgId, now), { status, checks } = evaluate(snap);
    return { status, checkedAt: now.toISOString(), checks, alerts: alertsOf(checks) };
  }
}

