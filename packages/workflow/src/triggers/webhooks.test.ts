import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@exora/db";
import { EventDispatcher } from "./dispatcher";
import { rotateWebhookSecret, rotateWebhookToken, setTriggerEnabled, syncTriggers } from "./sync";
import { signWebhook, WebhookReceiver, type WebhookOptions } from "./webhooks";
import { connect, engineFor, executionsOf, KEY, publish, simpleGraph, world, type World } from "./testkit";

let prisma: PrismaClient, w: World;
beforeAll(() => { prisma = connect(); });
afterAll(() => prisma.$disconnect());
beforeEach(async () => { w = await world(prisma); });

const T0 = new Date("2027-03-01T10:00:00Z");
let now = T0;
const clock = () => now;
const receiver = (o: Partial<WebhookOptions> = {}) => new WebhookReceiver(prisma, { encryptionKey: KEY, clock, ...o });

async function hook(org = w.A, cfg: Record<string, unknown> = {}) {
  const wf = await publish(prisma, w, simpleGraph("trigger.webhook", cfg), { org });
  const t = (await syncTriggers(prisma, org, wf, { encryptionKey: KEY })).triggers[0];
  return { wf, id: t.id, token: t.webhook!.token, secret: t.webhook!.secret };
}
const ts = (d = now) => String(Math.floor(d.getTime() / 1000));
interface Send { body?: unknown; raw?: string; secret: string; token: string; at?: Date; headers?: Record<string, string>; ip?: string; type?: string; sign?: boolean }
function send(r: WebhookReceiver, s: Send) {
  const raw = s.raw ?? JSON.stringify(s.body ?? { orderNo: "EX-1" });
  const stamp = ts(s.at ?? now);
  return r.receive({ token: s.token, rawBody: raw, ip: s.ip ?? "203.0.113.9", headers: { "content-type": s.type ?? "application/json", ...(s.sign === false ? {} : { "x-exora-timestamp": stamp, "x-exora-signature": signWebhook(s.secret, stamp, raw) }), ...(s.headers ?? {}) } });
}
const logOf = async (id: string) => (await prisma.webhookDelivery.findMany({ where: { triggerId: id }, orderBy: { createdAt: "asc" } })).map((l) => `${l.result}:${l.httpStatus}`);

describe("accepting a signed call", () => {
  beforeEach(() => { now = T0; });
  it("stores the event, logs the call, and later starts the workflow with the body", async () => {
    const h = await hook();
    const res = await send(receiver(), { ...h, body: { orderNo: "EX-7", qty: 120 } });
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ accepted: true, duplicate: false });
    const ev = await prisma.automationEvent.findFirstOrThrow({ where: { orgId: w.A } });
    expect(ev).toMatchObject({ eventType: "webhook.call", sourceEntity: "webhook_trigger", sourceEntityId: h.id, targetTriggerId: h.id, status: "RECEIVED" });
    expect(ev.payload).toEqual({ data: { orderNo: "EX-7", qty: 120 }, receivedAt: T0.toISOString() });
    expect(await logOf(h.id)).toEqual(["ACCEPTED:202"]);
    // the request did not wait for the workflow
    expect(await executionsOf(prisma, w.A, h.wf)).toHaveLength(0);
    await new EventDispatcher(prisma, engineFor(prisma), { backoff: { initialMs: 0, maxMs: 0 } }).runOnce();
    const [ex] = await executionsOf(prisma, w.A, h.wf);
    expect(ex).toMatchObject({ triggerKind: "WEBHOOK", status: "COMPLETED" });
    expect(ex.input).toEqual({ data: { orderNo: "EX-7", qty: 120 }, receivedAt: T0.toISOString() });
  });
  it("accepts a millisecond timestamp and a header written in capitals", async () => {
    const h = await hook(), raw = JSON.stringify({ a: 1 }), stamp = String(now.getTime());
    const res = await receiver().receive({ token: h.token, rawBody: Buffer.from(raw), headers: { "Content-Type": "application/json; charset=utf-8", "x-exora-timestamp": stamp, "x-exora-signature": signWebhook(h.secret, stamp, raw) } });
    expect(res.status).toBe(202);
  });
});

describe("refusing calls that are not from the sender", () => {
  beforeEach(() => { now = T0; });
  it("refuses a missing, malformed, wrong or tampered signature, and stores nothing", async () => {
    const h = await hook(), r = receiver();
    expect((await send(r, { ...h, sign: false })).status).toBe(401);
    expect((await send(r, { ...h, headers: { "x-exora-signature": "sha256=zz" } })).status).toBe(401);
    expect((await send(r, { ...h, secret: "whsec_not-the-secret" })).status).toBe(401);
    const raw = JSON.stringify({ amount: 10 }), stamp = ts();
    const tampered = await r.receive({ token: h.token, rawBody: JSON.stringify({ amount: 1000000 }), ip: "1.1.1.1", headers: { "content-type": "application/json", "x-exora-timestamp": stamp, "x-exora-signature": signWebhook(h.secret, stamp, raw) } });
    expect(tampered.status).toBe(401);
    const otherTrigger = await hook();                                                                    // a valid secret, but for a different trigger
    expect((await send(r, { ...h, secret: otherTrigger.secret })).status).toBe(401);
    expect(await prisma.automationEvent.count()).toBe(0);
    expect(await logOf(h.id)).toEqual(Array(5).fill("BAD_SIGNATURE:401"));
  });
  it("refuses a correctly signed call whose timestamp is too old or too far ahead (replay protection)", async () => {
    const h = await hook(), r = receiver();
    const old = new Date(T0.getTime() - 6 * 60_000), future = new Date(T0.getTime() + 6 * 60_000);
    expect((await send(r, { ...h, at: old })).status).toBe(401);
    expect((await send(r, { ...h, at: future })).status).toBe(401);
    expect((await send(r, { ...h, at: new Date(T0.getTime() - 4 * 60_000) })).status).toBe(202);
    expect(await logOf(h.id)).toEqual(["STALE:401", "STALE:401", "ACCEPTED:202"]);
  });
  it("a captured request replayed later is refused even though its signature is genuine", async () => {
    const h = await hook(), r = receiver(), raw = JSON.stringify({ pay: 1 }), stamp = ts();
    const captured = { token: h.token, rawBody: raw, ip: "9.9.9.9", headers: { "content-type": "application/json", "x-exora-timestamp": stamp, "x-exora-signature": signWebhook(h.secret, stamp, raw) } };
    expect((await r.receive(captured)).status).toBe(202);
    now = new Date(T0.getTime() + 10 * 60_000);
    expect((await r.receive(captured)).status).toBe(401);
    expect(await prisma.automationEvent.count()).toBe(1);
  });
  it("answers 404 for an unknown, malformed or switched-off URL, without saying which", async () => {
    const h = await hook(), r = receiver();
    expect((await send(r, { ...h, token: "x".repeat(43) })).status).toBe(404);
    expect((await send(r, { ...h, token: "short" })).status).toBe(404);
    expect((await send(r, { ...h, token: "../../etc/passwd/........" })).status).toBe(404);
    await setTriggerEnabled(prisma, w.A, h.id, false);
    const off = await send(r, h);
    expect(off).toMatchObject({ status: 404, body: { error: "not_found" } });
    expect(await logOf(h.id)).toEqual(["DISABLED:404"]);
  });
  it("limits how fast one address can guess URLs", async () => {
    const r = receiver({ ipLimitPerMinute: 5 });
    const codes: number[] = [];
    for (let i = 0; i < 8; i++) codes.push((await r.receive({ token: randomUUID().replace(/-/g, "") + "ab", rawBody: "{}", headers: {}, ip: "198.51.100.7" })).status);
    expect(codes).toEqual([404, 404, 404, 404, 404, 429, 429, 429]);
    const other = await r.receive({ token: randomUUID().replace(/-/g, "") + "ab", rawBody: "{}", headers: {}, ip: "198.51.100.8" });
    expect(other.status).toBe(404);
  });
});

describe("validating the request", () => {
  beforeEach(() => { now = T0; });
  it.each([
    ["not JSON", { raw: "{oops" }, 400],
    ["a JSON array", { raw: "[1,2]" }, 400],
    ["a JSON string", { raw: '"hi"' }, 400],
    ["JSON null", { raw: "null" }, 400],
    ["the wrong content type", { type: "text/plain" }, 415],
    ["a body that is too large", { raw: JSON.stringify({ x: "a".repeat(2000) }) }, 413],
    ["JSON nested too deeply", { raw: "{\"a\":".repeat(25) + "1" + "}".repeat(25) }, 400],
  ] as [string, Partial<Send>, number][])("refuses %s", async (_n, s, status) => {
    const h = await hook();
    const res = await send(receiver({ maxBodyBytes: 1000 }), { ...h, ...s });
    expect(res.status).toBe(status);
    expect(await prisma.automationEvent.count()).toBe(0);
  });
  it("checks the size before the signature, so a huge unsigned body is cheap to refuse", async () => {
    const h = await hook();
    expect((await send(receiver({ maxBodyBytes: 100 }), { ...h, raw: "{" + '"a":1,'.repeat(100) + '"b":2}', sign: false })).status).toBe(413);
  });
});

describe("duplicates", () => {
  beforeEach(() => { now = T0; });
  it("the same delivery id twice is stored once, and the second call says so", async () => {
    const h = await hook(), r = receiver();
    const a = await send(r, { ...h, headers: { "x-exora-delivery": "evt_123" } });
    const b = await send(r, { ...h, headers: { "x-exora-delivery": "evt_123" }, body: { orderNo: "different body, same id" } });
    expect(a.status).toBe(202); expect(b).toMatchObject({ status: 200, body: { accepted: true, duplicate: true, eventId: (a.body as { eventId: string }).eventId } });
    expect(await prisma.automationEvent.count()).toBe(1);
    expect(await logOf(h.id)).toEqual(["ACCEPTED:202", "DUPLICATE:200"]);
  });
  it("without a delivery id, an identical call (same body and timestamp) is a duplicate; a later one is not", async () => {
    const h = await hook(), r = receiver();
    expect((await send(r, h)).status).toBe(202);
    expect((await send(r, h)).status).toBe(200);
    now = new Date(T0.getTime() + 2000);
    expect((await send(r, h)).status).toBe(202);
    expect(await prisma.automationEvent.count()).toBe(2);
  });
  it("many simultaneous copies of one call make one event and one run", async () => {
    const h = await hook(), r = receiver();
    const results = await Promise.all(Array.from({ length: 12 }, () => send(r, { ...h, headers: { "x-exora-delivery": "same" } })));
    expect(results.filter((x) => x.status === 202)).toHaveLength(1);
    expect(results.filter((x) => x.status === 200)).toHaveLength(11);
    expect(await prisma.automationEvent.count()).toBe(1);
    await new EventDispatcher(prisma, engineFor(prisma)).runOnce();
    expect(await executionsOf(prisma, w.A, h.wf)).toHaveLength(1);
  });
  it("the same delivery id on two different webhooks is two different events", async () => {
    const a = await hook(), b = await hook(), r = receiver();
    expect((await send(r, { ...a, headers: { "x-exora-delivery": "evt_1" } })).status).toBe(202);
    expect((await send(r, { ...b, headers: { "x-exora-delivery": "evt_1" } })).status).toBe(202);
  });
});

describe("rate limiting", () => {
  beforeEach(() => { now = T0; });
  it("each webhook has its own limit per minute; the window then resets", async () => {
    const a = await hook(w.A, { ratePerMinute: 3 }), b = await hook(), r = receiver();
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await send(r, { ...a, headers: { "x-exora-delivery": `d${i}` } })).status);
    expect(codes).toEqual([202, 202, 202, 429, 429]);
    const limited = await send(r, { ...a, headers: { "x-exora-delivery": "d9" } });
    expect(limited.headers?.["retry-after"]).toBe("60");
    expect((await send(r, { ...b, headers: { "x-exora-delivery": "d0" } })).status).toBe(202);                // another webhook is unaffected
    now = new Date(T0.getTime() + 61_000);
    expect((await send(r, { ...a, headers: { "x-exora-delivery": "d10" } })).status).toBe(202);
    expect((await logOf(a.id)).filter((x) => x.startsWith("RATE_LIMITED")).length).toBe(3);
  });
  it("the limit is shared by every API process because it lives in the database", async () => {
    const h = await hook(w.A, { ratePerMinute: 2 });
    const other = new WebhookReceiver(connect(), { encryptionKey: KEY, clock });
    const codes = [(await send(receiver(), { ...h, headers: { "x-exora-delivery": "1" } })).status, (await send(other, { ...h, headers: { "x-exora-delivery": "2" } })).status, (await send(receiver(), { ...h, headers: { "x-exora-delivery": "3" } })).status, (await send(other, { ...h, headers: { "x-exora-delivery": "4" } })).status];
    expect(codes).toEqual([202, 202, 429, 429]);
  });
});

describe("secrets and URLs", () => {
  beforeEach(() => { now = T0; });
  it("a rotated secret works for the old one during the grace period, then only the new one", async () => {
    const h = await hook(), r = receiver();
    const { secret: fresh, previousValidUntil } = await rotateWebhookSecret(prisma, w.A, h.id, { encryptionKey: KEY, graceMs: 60 * 60_000, now });
    expect(fresh).not.toBe(h.secret);
    expect(previousValidUntil?.toISOString()).toBe(new Date(T0.getTime() + 3_600_000).toISOString());
    expect((await send(r, { ...h, secret: fresh, headers: { "x-exora-delivery": "n1" } })).status).toBe(202);
    expect((await send(r, { ...h, secret: h.secret, headers: { "x-exora-delivery": "n2" } })).status).toBe(202);
    now = new Date(T0.getTime() + 2 * 3_600_000);
    expect((await send(r, { ...h, secret: h.secret, headers: { "x-exora-delivery": "n3" } })).status).toBe(401);
    expect((await send(r, { ...h, secret: fresh, headers: { "x-exora-delivery": "n4" } })).status).toBe(202);
  });
  it("rotating without a grace period cuts the old secret off at once", async () => {
    const h = await hook(), r = receiver();
    const { secret: fresh } = await rotateWebhookSecret(prisma, w.A, h.id, { encryptionKey: KEY, graceMs: 0, now });
    expect((await send(r, { ...h, secret: h.secret })).status).toBe(401);
    expect((await send(r, { ...h, secret: fresh })).status).toBe(202);
  });
  it("a rotated URL kills the old one immediately; another company cannot rotate it", async () => {
    const h = await hook(), r = receiver();
    await expect(rotateWebhookToken(prisma, w.B, h.id)).rejects.toThrow(/not found/);
    const fresh = await rotateWebhookToken(prisma, w.A, h.id);
    expect((await send(r, h)).status).toBe(404);
    expect((await send(r, { ...h, token: fresh.token })).status).toBe(202);
  });
  it("never writes the body, the signature, the URL token or the secret to the call log", async () => {
    const h = await hook(), r = receiver();
    await send(r, { ...h, body: { password: "hunter2-very-secret" } });
    await send(r, { ...h, secret: "whsec_wrong" });
    const dump = JSON.stringify(await prisma.webhookDelivery.findMany());
    for (const bad of ["hunter2", h.token, h.secret, "sha256=", "whsec_"]) expect(dump).not.toContain(bad);
    const { sourceHash } = await prisma.webhookDelivery.findFirstOrThrow();
    expect(sourceHash).toMatch(/^[0-9a-f]{16}$/);                                                      // a hash of the address, not the address
  });
  it("the call log cannot be edited or erased", async () => {
    const h = await hook();
    await send(receiver(), h);
    const row = await prisma.webhookDelivery.findFirstOrThrow();
    await expect(prisma.webhookDelivery.update({ where: { id: row.id }, data: { result: "DUPLICATE" } })).rejects.toThrow(/append-only/);
    await expect(prisma.webhookDelivery.delete({ where: { id: row.id } })).rejects.toThrow(/append-only/);
  });
});

describe("company boundaries", () => {
  beforeEach(() => { now = T0; });
  it("a webhook only ever creates events for the company that owns it", async () => {
    const a = await hook(w.A), b = await hook(w.B), r = receiver();
    await send(r, a); await send(r, b);
    expect((await prisma.automationEvent.findMany({ where: { sourceEntityId: a.id } })).map((e) => e.orgId)).toEqual([w.A]);
    expect((await prisma.automationEvent.findMany({ where: { sourceEntityId: b.id } })).map((e) => e.orgId)).toEqual([w.B]);
    expect(await prisma.webhookDelivery.count({ where: { orgId: w.A, triggerId: b.id } })).toBe(0);
    await new EventDispatcher(prisma, engineFor(prisma)).runOnce();
    expect(await executionsOf(prisma, w.A, a.wf)).toHaveLength(1);
    expect(await executionsOf(prisma, w.B, b.wf)).toHaveLength(1);
    expect(await executionsOf(prisma, w.A, b.wf)).toHaveLength(0);
  });
  it("company A's secret does not open company B's URL", async () => {
    const a = await hook(w.A), b = await hook(w.B);
    expect((await send(receiver(), { ...b, secret: a.secret })).status).toBe(401);
  });
});
