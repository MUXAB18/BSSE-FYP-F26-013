import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@exora/db";
import { EngineError } from "../runtime";
import type { StartPort } from "./dispatcher";
import { EventDispatcher } from "./dispatcher";
import { fireManual } from "./manual";
import { ingestOutbox } from "./ingest";
import { setTriggerEnabled, syncTriggers, TriggerError } from "./sync";
import { addOutbox, connect, engineFor, executionsOf, KEY, publish, simpleGraph, world, type World } from "./testkit";

let prisma: PrismaClient, w: World;
const engine = () => engineFor(prisma);
beforeAll(() => { prisma = connect(); });
afterAll(() => prisma.$disconnect());
beforeEach(async () => { w = await world(prisma); });

const FAST = { backoff: { initialMs: 0, maxMs: 0 } };
const order = (o: Record<string, unknown> = {}) => ({ orderId: randomUUID(), code: "EX-1", status: "shipped", previousStatus: "confirmed", changed: ["status"], totalAmountMinor: 5000, ...o });
/** Writes an outbox row (as a business operation would), copies it to an event, returns the event. */
async function emit(org: string, topic: string, payload: Record<string, unknown>, aggregate = randomUUID()) {
  const o = await addOutbox(prisma, org, topic, aggregate, payload);
  await ingestOutbox(prisma);
  return prisma.automationEvent.findFirstOrThrow({ where: { outboxId: o.id } });
}
async function onEvent(topic: string, cfg: Record<string, unknown> = {}, org = w.A) {
  const wf = await publish(prisma, w, simpleGraph("trigger.event", { topic, ...cfg }), { org });
  const r = await syncTriggers(prisma, org, wf, { encryptionKey: KEY });
  return { wf, trigger: r.triggers[0] };
}
const eventOf = (id: string) => prisma.automationEvent.findUniqueOrThrow({ where: { id } });
const deliveriesOf = (eventId: string) => prisma.eventDelivery.findMany({ where: { eventId }, orderBy: { createdAt: "asc" } });

/** An engine wrapper that can fail on chosen calls, and remembers every call. */
function scripted(script: (n: number, req: Parameters<StartPort["start"]>[1]) => Error | "crash-after" | undefined) {
  const real = engine(), calls: { orgId: string; req: Parameters<StartPort["start"]>[1] }[] = [];
  const port: StartPort & { calls: typeof calls } = { calls, async start(orgId, req) {
    calls.push({ orgId, req });
    const act = script(calls.length, req);
    if (act instanceof Error) throw act;
    const r = await real.start(orgId, req);
    if (act === "crash-after") throw new Error("process died after the workflow started");
    return r;
  } };
  return port;
}

describe("trigger management", () => {
  it("turns a published workflow's trigger nodes into triggers, each of its own kind", async () => {
    const ev = await onEvent("report.approved");
    expect(ev.trigger.kind).toBe("EVENT");
    const sub = await prisma.eventSubscription.findMany({ where: { orgId: w.A } });
    expect(sub.map((s) => [s.topic, s.active])).toEqual([["report.approved", true]]);

    const wh = await publish(prisma, w, simpleGraph("trigger.webhook", { ratePerMinute: 5 }));
    const made = (await syncTriggers(prisma, w.A, wh, { encryptionKey: KEY })).triggers[0];
    expect(made.kind).toBe("WEBHOOK");
    expect(made.webhook?.path).toBe(`/v1/webhooks/${made.webhook!.token}`);
    const row = await prisma.automationTrigger.findUniqueOrThrow({ where: { id: made.id } });
    expect(row.ratePerMinute).toBe(5);
    expect(JSON.stringify(row)).not.toContain(made.webhook!.token);                 // only a hash of the URL token is kept
    expect(row.webhookSecretEnc).toMatch(/^v1\./);                                   // the signing secret is stored encrypted, never in the clear
    expect(row.webhookSecretEnc).not.toContain(made.webhook!.secret);

    const sc = await publish(prisma, w, simpleGraph("trigger.schedule", { kind: "daily", time: "09:00", timezone: "Asia/Karachi" }));
    const s = (await syncTriggers(prisma, w.A, sc, { encryptionKey: KEY, now: new Date("2027-01-01T00:00:00Z") })).triggers[0];
    expect(s.kind).toBe("SCHEDULE");
    expect(s.nextFireAt?.toISOString()).toBe("2027-01-01T04:00:00.000Z");
    const mn = await publish(prisma, w, simpleGraph("trigger.manual"));
    expect((await syncTriggers(prisma, w.A, mn, { encryptionKey: KEY })).triggers[0].kind).toBe("MANUAL");
  });

  it("syncing again changes nothing and never issues a second webhook secret", async () => {
    const wh = await publish(prisma, w, simpleGraph("trigger.webhook"));
    const first = (await syncTriggers(prisma, w.A, wh, { encryptionKey: KEY })).triggers[0];
    const again = (await syncTriggers(prisma, w.A, wh, { encryptionKey: KEY })).triggers[0];
    expect(again).toMatchObject({ id: first.id, created: false });
    expect(again.webhook).toBeUndefined();
    expect(await prisma.automationTrigger.count()).toBe(1);
  });

  it("publishing a new version switches the old version's triggers off", async () => {
    const wf = await publish(prisma, w, simpleGraph("trigger.event", { topic: "report.approved" }));
    const v1 = (await syncTriggers(prisma, w.A, wf, { encryptionKey: KEY })).triggers[0];
    const { WorkflowVersioning } = await import("../versions"), { PrismaStore } = await import("../prisma-store"), { defs } = await import("./testkit");
    const s = new WorkflowVersioning(new PrismaStore(prisma), defs);
    await s.saveDraft(w.A, wf, simpleGraph("trigger.event", { topic: "delivery.failed" }));
    await s.publish(w.A, wf, { publishedBy: w.owner });
    const r = await syncTriggers(prisma, w.A, wf, { encryptionKey: KEY });
    expect(r.retired).toBe(1);
    expect((await prisma.automationTrigger.findUniqueOrThrow({ where: { id: v1.id } })).enabled).toBe(false);
    expect((await prisma.eventSubscription.findMany({ where: { triggerId: v1.id } })).every((x) => !x.active)).toBe(true);
    // the old topic no longer starts it, the new one does
    const old = await emit(w.A, "report.approved", { reportId: "r1" }), now = await emit(w.A, "delivery.failed", { channel: "email" });
    await new EventDispatcher(prisma, engine(), FAST).runOnce();
    expect((await eventOf(old.id)).status).toBe("IGNORED");
    expect((await eventOf(now.id)).status).toBe("PROCESSED");
  });

  it("a switched-off trigger does not fire, and fires again when switched on", async () => {
    const { trigger } = await onEvent("report.approved");
    await setTriggerEnabled(prisma, w.A, trigger.id, false);
    const off = await emit(w.A, "report.approved", { reportId: "r1" });
    await new EventDispatcher(prisma, engine(), FAST).runOnce();
    expect((await eventOf(off.id)).status).toBe("IGNORED");
    await setTriggerEnabled(prisma, w.A, trigger.id, true);
    const on = await emit(w.A, "report.approved", { reportId: "r2" });
    await new EventDispatcher(prisma, engine(), FAST).runOnce();
    expect((await eventOf(on.id)).status).toBe("PROCESSED");
    await expect(setTriggerEnabled(prisma, w.B, trigger.id, false)).rejects.toThrow(TriggerError);   // another company's trigger is not found
  });
});

describe("dispatching events to workflows", () => {
  it("starts the workflow with the event's fields, records the delivery, and marks the event processed", async () => {
    const { wf } = await onEvent("report.approved");
    const ev = await emit(w.A, "report.approved", { reportId: "r-42" });
    const stats = await new EventDispatcher(prisma, engine(), FAST).runOnce();
    expect(stats).toMatchObject({ claimed: 1, started: 1, processed: 1 });
    const [ex] = await executionsOf(prisma, w.A, wf);
    expect(ex).toMatchObject({ triggerKind: "EVENT", idempotencyKey: `event:${ev.id}:${(await deliveriesOf(ev.id))[0].triggerId}`, status: "COMPLETED" });
    expect(ex.input).toEqual({ reportId: "r-42" });
    const [d] = await deliveriesOf(ev.id);
    expect(d).toMatchObject({ status: "DELIVERED", executionId: ex.id, attempts: 1 });
    expect(await eventOf(ev.id)).toMatchObject({ status: "PROCESSED", lockedUntil: null });
    expect((await prisma.automationTrigger.findUniqueOrThrow({ where: { id: d.triggerId } })).lastFiredAt).not.toBeNull();
  });

  it("an event nobody subscribes to is ignored, not failed", async () => {
    const ev = await emit(w.A, "delivery.failed", { channel: "email" });
    expect(await new EventDispatcher(prisma, engine(), FAST).runOnce()).toMatchObject({ claimed: 1, ignored: 1 });
    expect((await eventOf(ev.id)).status).toBe("IGNORED");
  });

  it("applies conditions (all / any) and a filter expression", async () => {
    const shipped = await onEvent("order.updated", { conditions: [{ path: "status", op: "eq", value: "shipped" }, { path: "changed", op: "contains", value: "status" }] });
    const big = await onEvent("order.updated", { filter: "trigger.totalAmountMinor > 10000" });
    const either = await onEvent("order.updated", { match: "any", conditions: [{ path: "status", op: "in", value: ["on_hold", "cancelled"] }, { path: "totalAmountMinor", op: "gte", value: 5000 }] });
    const e1 = await emit(w.A, "order.updated", order({ status: "shipped", totalAmountMinor: 5000 }));
    const e2 = await emit(w.A, "order.updated", order({ status: "confirmed", totalAmountMinor: 20000 }));
    await new EventDispatcher(prisma, engine(), FAST).runOnce();
    const ran = async (wf: string) => (await executionsOf(prisma, w.A, wf)).length;
    expect([await ran(shipped.wf), await ran(big.wf), await ran(either.wf)]).toEqual([1, 1, 2]);
    const d1 = await deliveriesOf(e1.id), skipped = d1.filter((d) => d.status === "SKIPPED");
    expect(skipped).toHaveLength(1);                                                              // the "big" filter
    expect(skipped[0].lastError).toMatch(/filter expression is false/);
    const d2 = await deliveriesOf(e2.id);
    expect(d2.find((d) => d.status === "SKIPPED" && /condition not met: status eq/.test(d.lastError ?? ""))).toBeTruthy();
  });

  it("never lets one company's event reach another company's workflow", async () => {
    const a = await onEvent("report.approved", {}, w.A);
    const b = await onEvent("report.approved", {}, w.B);
    await emit(w.B, "report.approved", { reportId: "rb" });
    await new EventDispatcher(prisma, engine(), FAST).runOnce();
    expect(await executionsOf(prisma, w.A, a.wf)).toHaveLength(0);
    expect(await executionsOf(prisma, w.B, b.wf)).toHaveLength(1);
    expect((await prisma.workflowExecution.findMany({ where: { workflowId: a.wf } }))).toHaveLength(0);
  });

  it("two dispatchers working at once start each workflow exactly once per event", async () => {
    const { wf } = await onEvent("report.approved");
    for (let i = 0; i < 30; i++) await emit(w.A, "report.approved", { reportId: `r${i}` });
    const d1 = new EventDispatcher(prisma, engine(), { ...FAST, batch: 4 }), d2 = new EventDispatcher(prisma, engine(), { ...FAST, batch: 4 });
    for (let i = 0; i < 6; i++) await Promise.all([d1.runOnce(), d2.runOnce(), d1.runOnce()]);
    expect(await executionsOf(prisma, w.A, wf)).toHaveLength(30);
    expect(await prisma.automationEvent.count({ where: { status: "PROCESSED" } })).toBe(30);
    expect(await prisma.eventDelivery.count()).toBe(30);
  });

  it("handling the same event again (a replay) cannot start a second run", async () => {
    const { wf } = await onEvent("report.approved");
    const ev = await emit(w.A, "report.approved", { reportId: "r1" });
    const d = new EventDispatcher(prisma, engine(), FAST);
    await d.runOnce();
    await prisma.$executeRaw`UPDATE automation_events SET status = 'RECEIVED', processed_at = NULL WHERE id = ${ev.id}::uuid`;      // an operator re-queues it
    await prisma.$executeRaw`UPDATE event_deliveries SET status = 'PENDING', execution_id = NULL, delivered_at = NULL WHERE event_id = ${ev.id}::uuid`;
    const again = await d.runOnce();
    expect(again).toMatchObject({ duplicates: 1, started: 0 });
    expect(await executionsOf(prisma, w.A, wf)).toHaveLength(1);
  });

  it("retries a failed start with growing delays, then succeeds", async () => {
    const { wf } = await onEvent("report.approved");
    const ev = await emit(w.A, "report.approved", { reportId: "r1" });
    const port = scripted((n) => (n <= 2 ? new Error("database connection reset") : undefined));
    const d = new EventDispatcher(prisma, port, { backoff: { initialMs: 60_000, maxMs: 600_000 } });
    expect(await d.runOnce()).toMatchObject({ claimed: 1, retrying: 1 });
    let e = await eventOf(ev.id);
    expect(e).toMatchObject({ status: "MATCHED", attempts: 1, lastError: "database connection reset", lockedUntil: null });
    expect(e.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 50_000);
    expect(await d.runOnce()).toMatchObject({ claimed: 0 });                                       // not due yet: nothing happens
    await prisma.$executeRaw`UPDATE automation_events SET next_attempt_at = now() WHERE id = ${ev.id}::uuid`;
    expect(await d.runOnce()).toMatchObject({ claimed: 1, retrying: 1 });
    e = await eventOf(ev.id);
    expect(e.attempts).toBe(2);
    expect(e.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 100_000);                        // the second delay is longer (120 s)
    await prisma.$executeRaw`UPDATE automation_events SET next_attempt_at = now() WHERE id = ${ev.id}::uuid`;
    expect(await d.runOnce()).toMatchObject({ started: 1, processed: 1 });
    expect(await executionsOf(prisma, w.A, wf)).toHaveLength(1);
    expect((await deliveriesOf(ev.id))[0]).toMatchObject({ status: "DELIVERED", attempts: 3 });
  });

  it("gives up after the maximum number of tries and keeps the reason", async () => {
    await onEvent("report.approved");
    const ev = await emit(w.A, "report.approved", { reportId: "r1" });
    const port = scripted(() => new Error("provider down"));
    const d = new EventDispatcher(prisma, port, { ...FAST, maxAttempts: 3 });
    for (let i = 0; i < 5; i++) await d.runOnce();
    expect(port.calls).toHaveLength(3);
    expect(await eventOf(ev.id)).toMatchObject({ status: "FAILED", attempts: 3, lastError: expect.stringContaining("Gave up after 3 tries") });
    expect((await deliveriesOf(ev.id))[0]).toMatchObject({ status: "FAILED", attempts: 3 });
    expect((await eventOf(ev.id)).processedAt).not.toBeNull();
  });

  it("does not retry what can never work, and treats a paused workflow as nothing due", async () => {
    await onEvent("report.approved");
    const bad = await emit(w.A, "report.approved", {});                                              // no reportId: does not match what the workflow expects
    const port = scripted(() => undefined);
    await new EventDispatcher(prisma, port, FAST).runOnce();
    expect(port.calls).toHaveLength(1);
    expect(await eventOf(bad.id)).toMatchObject({ status: "FAILED", attempts: 1 });
    expect((await deliveriesOf(bad.id))[0]).toMatchObject({ status: "FAILED", lastError: expect.stringMatching(/does not match/) });

    await prisma.workflow.updateMany({ where: { orgId: w.A }, data: { status: "PAUSED" } });
    const paused = await emit(w.A, "report.approved", { reportId: "r2" });
    await new EventDispatcher(prisma, engine(), FAST).runOnce();
    expect(await eventOf(paused.id)).toMatchObject({ status: "IGNORED" });
    expect((await deliveriesOf(paused.id))[0]).toMatchObject({ status: "SKIPPED", lastError: expect.stringMatching(/paused/) });
    expect(await prisma.workflowExecution.count()).toBe(0);
  });

  it("a crash after the workflow started, before the result was saved, still ends with one run", async () => {
    const { wf } = await onEvent("report.approved");
    const ev = await emit(w.A, "report.approved", { reportId: "r1" });
    const port = scripted((n) => (n === 1 ? "crash-after" : undefined));
    const d = new EventDispatcher(prisma, port, FAST);
    expect(await d.runOnce()).toMatchObject({ retrying: 1 });
    expect(await executionsOf(prisma, w.A, wf)).toHaveLength(1);                                       // it did start
    expect((await deliveriesOf(ev.id))[0].status).toBe("PENDING");                                     // but we never recorded that
    expect(await d.runOnce()).toMatchObject({ duplicates: 1, processed: 1 });
    expect(await executionsOf(prisma, w.A, wf)).toHaveLength(1);
    expect((await deliveriesOf(ev.id))[0]).toMatchObject({ status: "DELIVERED" });
  });

  it("an event held by a dispatcher that died is picked up once its lease runs out, and not before", async () => {
    const { wf } = await onEvent("report.approved");
    const ev = await emit(w.A, "report.approved", { reportId: "r1" });
    // dispatcher 1 claims the event and "dies": it never finishes
    await prisma.$executeRaw`UPDATE automation_events SET locked_until = now() + interval '1 hour', locked_by = 'dead', attempts = 1 WHERE id = ${ev.id}::uuid`;
    const d = new EventDispatcher(prisma, engine(), FAST);
    expect(await d.runOnce()).toMatchObject({ claimed: 0 });
    await prisma.$executeRaw`UPDATE automation_events SET locked_until = now() - interval '1 second' WHERE id = ${ev.id}::uuid`;
    expect(await d.runOnce()).toMatchObject({ claimed: 1, started: 1 });
    expect(await executionsOf(prisma, w.A, wf)).toHaveLength(1);
    expect((await eventOf(ev.id)).attempts).toBe(2);
  });

  it("an event that keeps killing its dispatchers is given up on instead of looping forever", async () => {
    await onEvent("report.approved");
    const ev = await emit(w.A, "report.approved", { reportId: "r1" });
    await prisma.$executeRaw`UPDATE automation_events SET attempts = 8 WHERE id = ${ev.id}::uuid`;
    const port = scripted(() => undefined);
    await new EventDispatcher(prisma, port, { ...FAST, maxAttempts: 8 }).runOnce();
    expect(port.calls).toHaveLength(0);
    expect(await eventOf(ev.id)).toMatchObject({ status: "FAILED", lastError: expect.stringContaining("kept stopping") });
  });

  it("one event can start several workflows; a failure in one is retried alone", async () => {
    const one = await onEvent("report.approved"), two = await onEvent("report.approved");
    const ev = await emit(w.A, "report.approved", { reportId: "r1" });
    let failedOnce = false;
    const port = scripted((_n, req) => { if (req.workflowId === two.wf && !failedOnce) { failedOnce = true; return new Error("temporary"); } return undefined; });
    const d = new EventDispatcher(prisma, port, FAST);
    expect(await d.runOnce()).toMatchObject({ started: 1, retrying: 1 });
    expect(await d.runOnce()).toMatchObject({ started: 1, processed: 1 });
    expect(await executionsOf(prisma, w.A, one.wf)).toHaveLength(1);
    expect(await executionsOf(prisma, w.A, two.wf)).toHaveLength(1);
    expect(port.calls.filter((c) => c.req.workflowId === one.wf)).toHaveLength(1);                     // the one that worked was not started again
    expect((await deliveriesOf(ev.id)).map((x) => x.status)).toEqual(["DELIVERED", "DELIVERED"]);
  });
});

describe("manual triggers", () => {
  it("starts a run once however many times the same request arrives", async () => {
    const wf = await publish(prisma, w, simpleGraph("trigger.manual"));
    await syncTriggers(prisma, w.A, wf, { encryptionKey: KEY });
    const d = new EventDispatcher(prisma, engine(), FAST);
    const a = await fireManual(prisma, w.A, { workflowId: wf, payload: { note: "go" }, requestId: "press-1" }, d);
    const b = await fireManual(prisma, w.A, { workflowId: wf, payload: { note: "go" }, requestId: "press-1" }, d);
    expect(a.duplicate).toBe(false); expect(b).toEqual({ eventId: a.eventId, duplicate: true });
    const ex = await executionsOf(prisma, w.A, wf);
    expect(ex).toHaveLength(1);
    expect(ex[0]).toMatchObject({ triggerKind: "MANUAL", input: { note: "go" } });
    await fireManual(prisma, w.A, { workflowId: wf, requestId: "press-2" }, d);
    expect(await executionsOf(prisma, w.A, wf)).toHaveLength(2);
  });
  it("leaves a manual run waiting if it cannot start right now, and the loop finishes it", async () => {
    const wf = await publish(prisma, w, simpleGraph("trigger.manual"));
    await syncTriggers(prisma, w.A, wf, { encryptionKey: KEY });
    const { eventId } = await fireManual(prisma, w.A, { workflowId: wf });
    expect((await eventOf(eventId)).status).toBe("RECEIVED");
    await new EventDispatcher(prisma, engine(), FAST).runOnce();
    expect((await eventOf(eventId)).status).toBe("PROCESSED");
  });
  it("refuses unknown workflows, workflows of another company, a missing manual trigger, and bad payloads", async () => {
    const wf = await publish(prisma, w, simpleGraph("trigger.manual"));
    await syncTriggers(prisma, w.A, wf, { encryptionKey: KEY });
    await expect(fireManual(prisma, w.B, { workflowId: wf })).rejects.toThrow(/not found/);
    await expect(fireManual(prisma, w.A, { workflowId: randomUUID() })).rejects.toThrow(/not found/);
    await expect(fireManual(prisma, w.A, { workflowId: wf, payload: [] as never })).rejects.toThrow(/object/);
    const ev = await onEvent("report.approved");
    await expect(fireManual(prisma, w.A, { workflowId: ev.wf })).rejects.toThrow(/no switched-on manual trigger/);
  });
});
