import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@exora/db";
import type { StartPort } from "./dispatcher";
import { TriggerRuntime } from "./runtime";
import { listSchedules, pauseSchedule, resumeSchedule, Scheduler, scheduleHistory } from "./scheduler";
import { setTriggerEnabled, syncTriggers } from "./sync";
import { addOutbox, connect, engineFor, executionsOf, KEY, publish, simpleGraph, world, type World } from "./testkit";

let prisma: PrismaClient, w: World;
beforeAll(() => { prisma = connect(); });
afterAll(() => prisma.$disconnect());
beforeEach(async () => { w = await world(prisma); });

const at = (s: string) => new Date(s);
const iso = (d: Date | null) => d?.toISOString() ?? null;
/** Publishes a schedule workflow and creates its schedule as of `since`. */
async function schedule(cfg: Record<string, unknown>, since = "2027-03-01T00:00:00Z", org = w.A) {
  const wf = await publish(prisma, w, simpleGraph("trigger.schedule", cfg), { org });
  const t = (await syncTriggers(prisma, org, wf, { encryptionKey: KEY, now: at(since) })).triggers[0];
  return { wf, triggerId: t.id, id: t.scheduleId! };
}
const row = (id: string) => prisma.automationSchedule.findUniqueOrThrow({ where: { id } });
const sched = (engine: StartPort = engineFor(prisma), o = {}) => new Scheduler(prisma, engine, o);
const history = async (id: string) => (await prisma.scheduleExecution.findMany({ where: { scheduleId: id }, orderBy: { fireAt: "asc" } })).map((h) => `${h.fireAt.toISOString().slice(0, 16)}Z ${h.status}`);
const scheduledFor = async (wf: string) => (await executionsOf(prisma, w.A, wf)).map((e) => (e.input as { scheduledFor: string }).scheduledFor.slice(0, 16) + "Z").sort();
function scripted(script: (n: number) => Error | "crash-after" | undefined) {
  const real = engineFor(prisma); let n = 0;
  return { calls: () => n, async start(org: string, req: Parameters<StartPort["start"]>[1]) { n++; const a = script(n); if (a instanceof Error) throw a; const r = await real.start(org, req); if (a === "crash-after") throw new Error("died after start"); return r; } } as StartPort & { calls: () => number };
}

describe("running schedules", () => {
  it("fires at the due time with the scheduled time as input, records history, and moves to the next time", async () => {
    const s = await schedule({ kind: "daily", time: "09:00", timezone: "Asia/Karachi" });
    expect(iso((await row(s.id)).nextFireAt)).toBe("2027-03-01T04:00:00.000Z");
    expect(await sched().tick(at("2027-03-01T03:59:59Z"))).toMatchObject({ claimed: 0 });          // not due yet
    expect(await sched().tick(at("2027-03-01T04:00:00Z"))).toMatchObject({ claimed: 1, fired: 1, missed: 0 });
    const [ex] = await executionsOf(prisma, w.A, s.wf);
    expect(ex).toMatchObject({ triggerKind: "SCHEDULE", status: "COMPLETED", input: { scheduledFor: "2027-03-01T04:00:00.000Z" } });
    expect(ex.idempotencyKey).toBe(`schedule:${s.id}:2027-03-01T04:00:00.000Z`);
    const r = await row(s.id);
    expect(iso(r.nextFireAt)).toBe("2027-03-02T04:00:00.000Z");
    expect(iso(r.lastFiredAt)).toBe("2027-03-01T04:00:00.000Z");
    expect(r.lockedUntil).toBeNull();
    expect(await sched().tick(at("2027-03-01T04:00:00Z"))).toMatchObject({ claimed: 0 });          // the same moment again does nothing
    const [h] = await prisma.scheduleExecution.findMany({ where: { scheduleId: s.id } });
    expect(h).toMatchObject({ status: "FIRED", executionId: ex.id, lateMs: 0 });
  });

  it("two schedulers (or one called twice) at the same moment fire a run once", async () => {
    const s = await schedule({ kind: "cron", cron: "*/10 * * * *", timezone: "UTC" });
    const a = sched(), b = sched();
    const now = at("2027-03-01T00:10:00Z");
    const stats = await Promise.all([a.tick(now), b.tick(now), a.tick(now), b.tick(now)]);
    expect(stats.reduce((n, x) => n + x.fired, 0)).toBe(1);
    expect(await executionsOf(prisma, w.A, s.wf)).toHaveLength(1);
    expect(await history(s.id)).toEqual(["2027-03-01T00:10Z FIRED"]);
  });

  it("many schedules due together are all run, each once", async () => {
    const all = await Promise.all(Array.from({ length: 12 }, () => schedule({ kind: "cron", cron: "0 * * * *", timezone: "UTC" })));
    const a = sched(undefined, { batch: 3 }), b = sched(undefined, { batch: 3 });
    for (let i = 0; i < 4; i++) await Promise.all([a.tick(at("2027-03-01T01:00:00Z")), b.tick(at("2027-03-01T01:00:00Z"))]);
    for (const s of all) expect(await executionsOf(prisma, w.A, s.wf)).toHaveLength(1);
  });

  it("survives a restart: a brand-new process with a brand-new connection carries on from the database", async () => {
    const s = await schedule({ kind: "daily", time: "09:00", timezone: "Asia/Karachi" });
    await sched().tick(at("2027-03-01T04:00:00Z"));
    const fresh = connect();                                                                      // "the process was restarted"
    try {
      const again = new Scheduler(fresh, engineFor(fresh));
      expect(await again.tick(at("2027-03-01T05:00:00Z"))).toMatchObject({ claimed: 0 });
      expect(await again.tick(at("2027-03-02T04:00:00Z"))).toMatchObject({ claimed: 1, fired: 1 });
    } finally { await fresh.$disconnect(); }
    expect(await scheduledFor(s.wf)).toEqual(["2027-03-01T04:00Z", "2027-03-02T04:00Z"]);
  });

  it("a crash after the run started but before it was recorded is repaired on the next pass, with one run", async () => {
    const s = await schedule({ kind: "daily", time: "09:00", timezone: "Asia/Karachi" });
    const port = scripted((n) => (n === 1 ? "crash-after" : undefined));
    const sc = sched(port);
    const now = at("2027-03-01T04:00:00Z");
    expect(await sc.tick(now)).toMatchObject({ claimed: 1, fired: 0 });                               // failed part-way
    expect(await executionsOf(prisma, w.A, s.wf)).toHaveLength(1);
    expect(iso((await row(s.id)).nextFireAt)).toBe("2027-03-01T04:00:00.000Z");                          // not advanced
    expect((await row(s.id)).lockedUntil).toBeNull();                                                     // released for a retry
    expect(await sc.tick(now)).toMatchObject({ claimed: 1, duplicates: 1, fired: 0 });
    expect(await executionsOf(prisma, w.A, s.wf)).toHaveLength(1);
    expect(await history(s.id)).toEqual(["2027-03-01T04:00Z FIRED"]);
    expect(iso((await row(s.id)).nextFireAt)).toBe("2027-03-02T04:00:00.000Z");
  });

  it("a schedule claimed by a scheduler that died is taken over after its lock runs out, not before", async () => {
    const s = await schedule({ kind: "daily", time: "09:00", timezone: "Asia/Karachi" });
    const now = at("2027-03-01T04:00:00Z");
    await prisma.$executeRaw`UPDATE automation_schedules SET locked_until = ${at("2027-03-01T04:01:00Z")}, locked_by = 'dead' WHERE id = ${s.id}::uuid`;
    expect(await sched().tick(now)).toMatchObject({ claimed: 0 });
    expect(await sched().tick(at("2027-03-01T04:01:01Z"))).toMatchObject({ claimed: 1, fired: 1 });
  });

  it("an engine error that may pass leaves the schedule where it was to try again; a paused workflow is recorded as skipped", async () => {
    const s = await schedule({ kind: "daily", time: "09:00", timezone: "Asia/Karachi" });
    const port = scripted((n) => (n === 1 ? new Error("db down") : undefined));
    const sc = sched(port);
    await sc.tick(at("2027-03-01T04:00:00Z"));
    expect(await history(s.id)).toEqual([]);
    expect(await sc.tick(at("2027-03-01T04:00:05Z"))).toMatchObject({ fired: 1 });
    expect((await prisma.scheduleExecution.findFirstOrThrow({ where: { scheduleId: s.id } })).lateMs).toBe(5000);

    await prisma.workflow.updateMany({ where: { id: s.wf }, data: { status: "PAUSED" } });
    expect(await sched().tick(at("2027-03-02T04:00:00Z"))).toMatchObject({ skipped: 1, fired: 0 });
    expect(await history(s.id)).toEqual(["2027-03-01T04:00Z FIRED", "2027-03-02T04:00Z SKIPPED"]);
    expect(iso((await row(s.id)).nextFireAt)).toBe("2027-03-03T04:00:00.000Z");
  });
});

describe("missed runs", () => {
  // Hourly in UTC; the scheduler was down from 00:00 and comes back at 06:30. The runs at 01:00 ... 06:00 are due; 06:00 is 30 minutes late.
  const hourly = (misfire: string, extra: Record<string, unknown> = {}) => schedule({ kind: "cron", cron: "0 * * * *", timezone: "UTC", misfire, ...extra });
  const back = at("2027-03-01T06:30:00Z");

  it("SKIP: late runs are not made up; they are recorded as missed", async () => {
    const s = await hourly("SKIP");
    expect(await sched().tick(back)).toMatchObject({ fired: 0, missed: 6 });
    expect(await executionsOf(prisma, w.A, s.wf)).toHaveLength(0);
    expect(await history(s.id)).toEqual(["01:00", "02:00", "03:00", "04:00", "05:00", "06:00"].map((h) => `2027-03-01T${h}Z MISSED`));
    expect(iso((await row(s.id)).nextFireAt)).toBe("2027-03-01T07:00:00.000Z");
  });
  it("SKIP still runs an occurrence that is within the grace period", async () => {
    const s = await hourly("SKIP");
    expect(await sched().tick(at("2027-03-01T06:03:00Z"))).toMatchObject({ fired: 1, missed: 5 });
    expect(await scheduledFor(s.wf)).toEqual(["2027-03-01T06:00Z"]);
  });
  it("FIRE_ONCE: one catch-up run for the latest due time; the others are missed", async () => {
    const s = await hourly("FIRE_ONCE");
    expect(await sched().tick(back)).toMatchObject({ fired: 1, missed: 5 });
    expect(await scheduledFor(s.wf)).toEqual(["2027-03-01T06:00Z"]);
    const fired = await prisma.scheduleExecution.findFirstOrThrow({ where: { scheduleId: s.id, status: "FIRED" } });
    expect(fired).toMatchObject({ lateMs: 30 * 60_000 });
    expect(fired.note).toMatch(/Catch-up run, 1800 s after its time/);
    expect((await history(s.id)).filter((h) => h.endsWith("MISSED"))).toHaveLength(5);
  });
  it("FIRE_ALL: every due run is made up, oldest first, up to the catch-up limit", async () => {
    const s = await hourly("FIRE_ALL", { maxCatchUp: 4 });
    expect(await sched().tick(back)).toMatchObject({ fired: 4, missed: 2 });
    expect(await scheduledFor(s.wf)).toEqual(["2027-03-01T03:00Z", "2027-03-01T04:00Z", "2027-03-01T05:00Z", "2027-03-01T06:00Z"]);
    expect(await history(s.id)).toEqual(["01:00 MISSED", "02:00 MISSED", "03:00 FIRED", "04:00 FIRED", "05:00 FIRED", "06:00 FIRED"].map((x) => `2027-03-01T${x.slice(0, 5)}Z ${x.slice(6)}`));
    const order = (await executionsOf(prisma, w.A, s.wf)).map((e) => (e.input as { scheduledFor: string }).scheduledFor.slice(11, 13));
    expect(order).toEqual(["03", "04", "05", "06"]);
  });
  it("a long outage is summed up in one entry instead of thousands", async () => {
    const s = await hourly("FIRE_ONCE");
    const stats = await sched(undefined, { lookbackMs: 24 * 3_600_000 }).tick(at("2027-03-04T00:30:00Z"));      // 71.5 hours later
    expect(stats.fired).toBe(1);
    const h = await prisma.scheduleExecution.findMany({ where: { scheduleId: s.id }, orderBy: { fireAt: "asc" } });
    expect(h).toHaveLength(25);                                                                                    // 1 summary + 23 missed + 1 run
    expect(h[0]).toMatchObject({ status: "MISSED", note: expect.stringContaining("not listed one by one") });
    expect(iso(h[24].fireAt)).toBe("2027-03-04T00:00:00.000Z");
    expect(h[24].status).toBe("FIRED");
    expect(iso((await row(s.id)).nextFireAt)).toBe("2027-03-04T01:00:00.000Z");
  });
  it("making up missed runs twice is impossible: the second pass finds nothing due", async () => {
    const s = await hourly("FIRE_ALL");
    await sched().tick(back);
    expect(await sched().tick(back)).toMatchObject({ claimed: 0 });
    expect(await executionsOf(prisma, w.A, s.wf)).toHaveLength(6);
  });
});

describe("pause, resume, end dates", () => {
  it("a paused schedule does not run, and resuming starts from now without counting the pause as missed", async () => {
    const s = await schedule({ kind: "daily", time: "09:00", timezone: "UTC" });
    const paused = await pauseSchedule(prisma, w.A, s.id, at("2027-03-01T12:00:00Z"));
    expect(paused).toMatchObject({ enabled: false, paused: true });
    expect(await sched().tick(at("2027-03-05T10:00:00Z"))).toMatchObject({ claimed: 0 });
    const resumed = await resumeSchedule(prisma, w.A, s.id, at("2027-03-05T12:00:00Z"));
    expect(resumed).toMatchObject({ enabled: true, paused: false });
    expect(iso(resumed.nextFireAt)).toBe("2027-03-06T09:00:00.000Z");
    expect(await sched().tick(at("2027-03-05T13:00:00Z"))).toMatchObject({ claimed: 0 });
    expect(await sched().tick(at("2027-03-06T09:00:00Z"))).toMatchObject({ fired: 1, missed: 0 });
    expect(await history(s.id)).toEqual(["2027-03-06T09:00Z FIRED"]);
  });
  it("switching the trigger off and on behaves the same, and does not undo a person's pause", async () => {
    const s = await schedule({ kind: "daily", time: "09:00", timezone: "UTC" });
    await setTriggerEnabled(prisma, w.A, s.triggerId, false, at("2027-03-01T00:00:00Z"));
    expect(await sched().tick(at("2027-03-03T10:00:00Z"))).toMatchObject({ claimed: 0 });
    await setTriggerEnabled(prisma, w.A, s.triggerId, true, at("2027-03-03T12:00:00Z"));
    expect(iso((await row(s.id)).nextFireAt)).toBe("2027-03-04T09:00:00.000Z");
    await pauseSchedule(prisma, w.A, s.id, at("2027-03-03T13:00:00Z"));
    await setTriggerEnabled(prisma, w.A, s.triggerId, false); await setTriggerEnabled(prisma, w.A, s.triggerId, true);
    expect((await row(s.id)).enabled).toBe(false);
  });
  it("only the owning company can pause, resume or read history", async () => {
    const s = await schedule({ kind: "daily", time: "09:00", timezone: "UTC" });
    await expect(pauseSchedule(prisma, w.B, s.id)).rejects.toThrow(/not found/);
    await expect(resumeSchedule(prisma, w.B, s.id)).rejects.toThrow(/not found/);
    expect(await listSchedules(prisma, w.B)).toEqual([]);
    expect(await scheduleHistory(prisma, w.B, s.id)).toEqual([]);
    expect(await listSchedules(prisma, w.A, { workflowId: s.wf })).toHaveLength(1);
  });
  it("stops after the end date: the last run happens, then the schedule is finished", async () => {
    const s = await schedule({ kind: "daily", time: "09:00", timezone: "UTC", endsAt: "2027-03-03T09:00:00Z" });
    await sched().tick(at("2027-03-01T09:00:00Z")); await sched().tick(at("2027-03-02T09:00:00Z"));
    expect(await sched().tick(at("2027-03-03T09:00:00Z"))).toMatchObject({ fired: 1, completed: 1 });
    const r = await row(s.id);
    expect(r).toMatchObject({ enabled: false, nextFireAt: null }); expect(r.completedAt).not.toBeNull();
    expect(await sched().tick(at("2027-03-09T09:00:00Z"))).toMatchObject({ claimed: 0 });
    expect(await scheduledFor(s.wf)).toHaveLength(3);
    await expect(resumeSchedule(prisma, w.A, s.id)).rejects.toThrow(/finished/);
    await expect(pauseSchedule(prisma, w.A, s.id)).rejects.toThrow(/finished/);
  });
  it("does not start before the start date", async () => {
    const s = await schedule({ kind: "daily", time: "09:00", timezone: "UTC", startsAt: "2027-03-10T00:00:00Z" });
    expect(iso((await row(s.id)).nextFireAt)).toBe("2027-03-10T09:00:00.000Z");
    expect(await sched().tick(at("2027-03-09T12:00:00Z"))).toMatchObject({ claimed: 0 });
  });
  it("a one-time schedule runs once and is finished", async () => {
    const s = await schedule({ kind: "once", at: "2027-03-05T09:00:00+05:00", timezone: "Asia/Karachi" });
    expect(iso((await row(s.id)).nextFireAt)).toBe("2027-03-05T04:00:00.000Z");
    expect(await sched().tick(at("2027-03-05T04:00:00Z"))).toMatchObject({ fired: 1, completed: 1 });
    expect(await sched().tick(at("2027-03-06T04:00:00Z"))).toMatchObject({ claimed: 0 });
    expect(await history(s.id)).toEqual(["2027-03-05T04:00Z FIRED"]);
  });
  it("a one-time schedule that was missed completely is handled by its rule, then finished", async () => {
    const s = await schedule({ kind: "once", at: "2027-03-05T09:00:00Z", timezone: "UTC", misfire: "SKIP" });
    expect(await sched().tick(at("2027-03-05T12:00:00Z"))).toMatchObject({ fired: 0, missed: 1, completed: 1 });
    expect((await row(s.id)).completedAt).not.toBeNull();
  });
  it("the history cannot be rewritten", async () => {
    const s = await schedule({ kind: "daily", time: "09:00", timezone: "UTC" });
    await sched().tick(at("2027-03-01T09:00:00Z"));
    const h = await prisma.scheduleExecution.findFirstOrThrow({ where: { scheduleId: s.id } });
    await expect(prisma.scheduleExecution.update({ where: { id: h.id }, data: { status: "MISSED" } })).rejects.toThrow(/append-only/);
    await expect(prisma.scheduleExecution.delete({ where: { id: h.id } })).rejects.toThrow(/append-only/);
    const list = await scheduleHistory(prisma, w.A, s.id);
    expect(list[0]).toMatchObject({ status: "FIRED", lateMs: 0 });
  });
});

describe("time zones and daylight saving, end to end", () => {
  async function walk(cfg: Record<string, unknown>, since: string, days: number) {
    const s = await schedule(cfg, since), sc = sched(), seen: string[] = [];
    await prisma.$executeRaw`UPDATE automation_schedules SET enabled = false WHERE id <> ${s.id}::uuid`;       // earlier walks in the same test must not interfere
    for (let i = 0; i < days; i++) {
      const next = (await row(s.id)).nextFireAt!;
      seen.push(next.toISOString().slice(0, 16) + "Z");
      expect(await sc.tick(next)).toMatchObject({ fired: 1, missed: 0 });                                    // each run is on time, never doubled or lost
    }
    return { seen, wf: s.wf };
  }
  it("09:00 Berlin stays 09:00 local across the clock change in March", async () => {
    const { seen } = await walk({ kind: "daily", time: "09:00", timezone: "Europe/Berlin" }, "2027-03-26T12:00:00Z", 4);
    expect(seen).toEqual(["2027-03-27T08:00Z", "2027-03-28T07:00Z", "2027-03-29T07:00Z", "2027-03-30T07:00Z"]);
  });
  it("02:30 Berlin runs on the day that hour does not exist (at 03:30) and once on the day it happens twice", async () => {
    const spring = await walk({ kind: "daily", time: "02:30", timezone: "Europe/Berlin" }, "2027-03-27T12:00:00Z", 2);
    expect(spring.seen).toEqual(["2027-03-28T01:30Z", "2027-03-29T00:30Z"]);
    const autumn = await walk({ kind: "daily", time: "02:30", timezone: "Europe/Berlin" }, "2027-10-30T12:00:00Z", 3);
    expect(autumn.seen).toEqual(["2027-10-31T00:30Z", "2027-11-01T01:30Z", "2027-11-02T01:30Z"]);
  });
  it("New York and Karachi, same wall-clock time, different instants", async () => {
    const ny = await walk({ kind: "daily", time: "09:00", timezone: "America/New_York" }, "2027-03-12T15:00:00Z", 4);
    expect(ny.seen).toEqual(["2027-03-13T14:00Z", "2027-03-14T13:00Z", "2027-03-15T13:00Z", "2027-03-16T13:00Z"]);
    const pk = await walk({ kind: "daily", time: "09:00", timezone: "Asia/Karachi" }, "2027-03-12T12:00:00Z", 3);
    expect(pk.seen).toEqual(["2027-03-13T04:00Z", "2027-03-14T04:00Z", "2027-03-15T04:00Z"]);
  });
  it("monthly on the last day follows the calendar, and weekly follows the local weekday", async () => {
    const m = await walk({ kind: "monthly", dayOfMonth: "last", time: "08:00", timezone: "UTC" }, "2027-01-15T00:00:00Z", 3);
    expect(m.seen).toEqual(["2027-01-31T08:00Z", "2027-02-28T08:00Z", "2027-03-31T08:00Z"]);
    const wk = await walk({ kind: "weekly", days: [1, 4], time: "10:00", timezone: "Asia/Karachi" }, "2027-03-01T00:00:00Z", 4);
    expect(wk.seen).toEqual(["2027-03-01T05:00Z", "2027-03-04T05:00Z", "2027-03-08T05:00Z", "2027-03-11T05:00Z"]);   // Mon, Thu, Mon, Thu
  });
});

describe("the trigger service as a whole", () => {
  it("one round moves an outbox row to a started workflow and fires a due schedule", async () => {
    const ev = await publish(prisma, w, simpleGraph("trigger.event", { topic: "report.approved" }));
    await syncTriggers(prisma, w.A, ev, { encryptionKey: KEY });
    const s = await schedule({ kind: "daily", time: "09:00", timezone: "UTC" }, "2027-03-01T00:00:00Z");
    await addOutbox(prisma, w.A, "report.approved", randomUUID(), { reportId: "r1" });
    const rt = new TriggerRuntime(prisma, engineFor(prisma), { dispatcher: { backoff: { initialMs: 0, maxMs: 0 } } });
    expect(await rt.round(at("2027-03-01T09:00:00Z"))).toMatchObject({ ingested: 1, started: 1, scheduled: 1, busy: true });
    expect(await executionsOf(prisma, w.A, ev)).toHaveLength(1);
    expect(await executionsOf(prisma, w.A, s.wf)).toHaveLength(1);
    // The engine's own "workflow finished" rows are looked at once (and are not business events, so they are skipped); then it is quiet.
    expect(await rt.round(at("2027-03-01T09:00:01Z"))).toMatchObject({ ingested: 0, started: 0, scheduled: 0 });
    expect(await rt.round(at("2027-03-01T09:00:02Z"))).toMatchObject({ busy: false });
  });
  it("runs by itself in the background and stops cleanly", async () => {
    const ev = await publish(prisma, w, simpleGraph("trigger.event", { topic: "report.approved" }));
    await syncTriggers(prisma, w.A, ev, { encryptionKey: KEY });
    const rt = new TriggerRuntime(prisma, engineFor(prisma), { pollMs: 20, dispatcher: { backoff: { initialMs: 0, maxMs: 0 } } });
    rt.start();
    try {
      await addOutbox(prisma, w.A, "report.approved", randomUUID(), { reportId: "r1" });
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline && (await executionsOf(prisma, w.A, ev)).length === 0) await new Promise((r) => setTimeout(r, 30));
      expect(await executionsOf(prisma, w.A, ev)).toHaveLength(1);
      expect(rt.health()).toMatchObject({ state: "running", db: "ok" });
    } finally { await rt.stop(); }
    expect(rt.health().state).toBe("stopped");
  });
});
