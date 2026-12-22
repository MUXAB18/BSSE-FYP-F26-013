import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDefaultRegistry, WorkflowVersioning, type GraphInput } from "@exora/workflow";
import { syncTriggers, signWebhook } from "@exora/workflow/triggers";
import { PrismaStore as Store } from "@exora/workflow/prisma";
import { api, config, reset, startRig, stopRig, type Rig, type Who } from "./helpers";

let r: Rig;
const KEY = Buffer.from(config.encryptionKey, "base64");
beforeAll(async () => { r = await startRig(); });
afterAll(() => stopRig(r));
beforeEach(() => reset(r));

const defs = createDefaultRegistry();
const nodeOf = (id: string, type: string, cfg: Record<string, unknown> = {}) => ({ id, type, name: id, config: cfg, inputs: {}, enabled: true, version: 1, position: { x: 0, y: 0 } });
const graph = (type: string, cfg: Record<string, unknown> = {}): GraphInput => ({ nodes: [nodeOf("start", type, cfg), nodeOf("done", "control.end")], edges: [{ from: "start", fromHandle: "default", to: "done", toHandle: "in" }] });
async function publish(who: Who, g: GraphInput) {
  const s = new WorkflowVersioning(new Store(r.prisma), defs);
  const wf = await s.createWorkflow(who.orgId, { name: `wf-${randomUUID().slice(0, 6)}`, ownerId: who.userId });
  await s.saveDraft(who.orgId, wf.id, g); await s.publish(who.orgId, wf.id, { publishedBy: who.userId });
  return wf.id;
}
async function webhook(who: Who) {
  const wf = await publish(who, graph("trigger.webhook"));
  const t = (await syncTriggers(r.prisma, who.orgId, wf, { encryptionKey: KEY })).triggers[0];
  return { wf, id: t.id, token: t.webhook!.token, secret: t.webhook!.secret };
}
function post(h: { token: string; secret: string }, body: unknown, o: { secret?: string; type?: string; delivery?: string } = {}) {
  const raw = typeof body === "string" ? body : JSON.stringify(body), ts = String(Math.floor(Date.now() / 1000));
  return r.app.inject({ method: "POST", url: `/v1/webhooks/${h.token}`, payload: raw, headers: { "content-type": o.type ?? "application/json", "x-exora-timestamp": ts, "x-exora-signature": signWebhook(o.secret ?? h.secret, ts, raw), ...(o.delivery ? { "x-exora-delivery": o.delivery } : {}) } });
}
const A = () => api(r);

describe("POST /v1/webhooks/:token", () => {
  it("accepts a signed call (the signature covers the exact bytes sent), stores the event, and logs it", async () => {
    const owner = await A().signup("Musab"), h = await webhook(owner);
    const res = await post(h, '{ "orderNo":"EX-9",  "qty" : 5 }');                  // odd spacing on purpose: only the raw bytes verify
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ accepted: true, duplicate: false });
    const ev = await r.prisma.automationEvent.findFirstOrThrow({ where: { orgId: owner.orgId } });
    expect(ev).toMatchObject({ eventType: "webhook.call", targetTriggerId: h.id, status: "RECEIVED" });
    expect(ev.payload).toMatchObject({ data: { orderNo: "EX-9", qty: 5 } });
    const log = await A().call("GET", `/v1/flow-triggers/${h.id}/deliveries`, { token: owner.token, org: owner.orgId });
    expect(log.json().items.map((x: { result: string }) => x.result)).toEqual(["ACCEPTED"]);
    expect(JSON.stringify(log.json())).not.toMatch(/EX-9|whsec_|sha256=/);
  });
  it("answers a repeated delivery with 200 and does not store it twice", async () => {
    const owner = await A().signup("Musab"), h = await webhook(owner);
    expect((await post(h, { a: 1 }, { delivery: "evt-1" })).statusCode).toBe(202);
    const again = await post(h, { a: 1 }, { delivery: "evt-1" });
    expect(again.statusCode).toBe(200); expect(again.json().duplicate).toBe(true);
    expect(await r.prisma.automationEvent.count()).toBe(1);
  });
  it("refuses a wrong signature, a wrong content type and an unknown URL, each with a short reply that gives nothing away", async () => {
    const owner = await A().signup("Musab"), h = await webhook(owner);
    const bad = await post(h, { a: 1 }, { secret: "whsec_wrong" });
    expect(bad.statusCode).toBe(401); expect(bad.json()).toEqual({ error: "bad_signature" });
    expect((await post(h, "a=1", { type: "text/plain" })).statusCode).toBe(415);
    expect((await post({ ...h, token: "n".repeat(43) }, { a: 1 })).statusCode).toBe(404);
    expect(await r.prisma.automationEvent.count()).toBe(0);
  });
  it("needs no sign-in (it is public) but is not an open door", async () => {
    const res = await r.app.inject({ method: "POST", url: `/v1/webhooks/${"z".repeat(43)}`, payload: "{}", headers: { "content-type": "application/json" } });
    expect(res.statusCode).toBe(404);
  });
});

describe("managing triggers", () => {
  it("lists triggers, switches one off (its URL then answers 404) and on again, and audits it", async () => {
    const owner = await A().signup("Musab"), h = await webhook(owner);
    const list = (await A().call("GET", "/v1/flow-triggers", { token: owner.token, org: owner.orgId })).json().items;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: h.id, kind: "WEBHOOK", enabled: true, workflowId: h.wf, current: true, webhook: { ratePerMinute: 60 } });
    expect(JSON.stringify(list)).not.toContain(h.token);
    expect((await A().call("POST", `/v1/flow-triggers/${h.id}/disable`, { token: owner.token, org: owner.orgId })).statusCode).toBe(204);
    expect((await post(h, { a: 1 })).statusCode).toBe(404);
    expect((await A().call("POST", `/v1/flow-triggers/${h.id}/enable`, { token: owner.token, org: owner.orgId })).statusCode).toBe(204);
    expect((await post(h, { a: 1 })).statusCode).toBe(202);
    expect((await r.prisma.auditLog.findMany({ where: { orgId: owner.orgId }, orderBy: { id: "asc" } })).map((l) => l.action)).toEqual(expect.arrayContaining(["trigger.disable", "trigger.enable"]));
  });
  it("rotates the secret (shown once, old one works for the grace period) and the URL (old one stops at once)", async () => {
    const owner = await A().signup("Musab"), h = await webhook(owner), call = (p: string, b?: object) => A().call("POST", p, { token: owner.token, org: owner.orgId, body: b });
    const rot = await call(`/v1/flow-triggers/${h.id}/rotate-secret`, { graceHours: 1 });
    expect(rot.statusCode).toBe(200);
    const fresh = rot.json().secret as string;
    expect(fresh).toMatch(/^whsec_/); expect(rot.json().previousSecretValidUntil).toBeTruthy();
    expect((await post(h, { a: 1 }, { secret: fresh, delivery: "1" })).statusCode).toBe(202);
    expect((await post(h, { a: 2 }, { secret: h.secret, delivery: "2" })).statusCode).toBe(202);
    expect((await call(`/v1/flow-triggers/${h.id}/rotate-secret`, { graceHours: 0 })).statusCode).toBe(200);
    expect((await post(h, { a: 3 }, { secret: fresh, delivery: "3" })).statusCode).toBe(401);                 // the middle secret was cut off at once
    const url = await call(`/v1/flow-triggers/${h.id}/rotate-url`);
    expect(url.json().url).toMatch(/^https:\/\/api\.test\/v1\/webhooks\//);
    expect((await post(h, { a: 4 })).statusCode).toBe(404);
  });
  it("keeps companies apart and needs the permission", async () => {
    const a = await A().signup("Alice"), b = await A().signup("Bruno"), h = await webhook(a);
    const worker = await A().addMember(a, "worker", "Wally");
    for (const [method, path] of [["POST", `/v1/flow-triggers/${h.id}/disable`], ["POST", `/v1/flow-triggers/${h.id}/rotate-secret`], ["POST", `/v1/flow-triggers/${h.id}/rotate-url`]] as const) {
      expect((await A().call(method, path, { token: b.token, org: b.orgId })).statusCode, `${path} as another company`).toBe(404);
      expect((await A().call(method, path, { token: worker.token, org: a.orgId })).statusCode, `${path} as a worker`).toBe(403);
    }
    expect((await A().call("GET", "/v1/flow-triggers", { token: b.token, org: b.orgId })).json().items).toEqual([]);
    expect((await A().call("GET", "/v1/flow-triggers", { token: worker.token, org: a.orgId })).statusCode).toBe(403);
    expect((await A().call("GET", "/v1/flow-triggers")).statusCode).toBe(401);
    expect((await A().call("GET", `/v1/flow-triggers/${h.id}/deliveries`, { token: b.token, org: b.orgId })).statusCode).toBe(404);
    expect((await post(h, { a: 1 })).statusCode).toBe(202);                                                  // and the trigger was never touched
  });
  it("lists only events that something in the application really emits", async () => {
    const owner = await A().signup("Musab");
    const cat = (await A().call("GET", "/v1/event-catalog", { token: owner.token, org: owner.orgId })).json() as { topic: string; source: { kind: string } }[];
    expect(cat.map((e) => e.topic)).toEqual(expect.arrayContaining(["report.approved", "order.created", "order.approved", "production.stage_completed", "vendor.assigned", "progress.recorded"]));
    expect(cat.map((e) => e.topic)).not.toContain("invoice.generated");
    expect(cat.every((e) => ["api", "worker", "database"].includes(e.source.kind))).toBe(true);
  });
});

describe("running by hand, schedules, events", () => {
  it("POST /v1/workflows/:id/run records a manual start once per request id", async () => {
    const owner = await A().signup("Musab"), wf = await publish(owner, graph("trigger.manual"));
    await syncTriggers(r.prisma, owner.orgId, wf, { encryptionKey: KEY });
    const run = (body: object) => A().call("POST", `/v1/workflows/${wf}/run`, { token: owner.token, org: owner.orgId, body });
    const a = await run({ payload: { note: "go" }, requestId: "p1" }), b = await run({ payload: { note: "go" }, requestId: "p1" });
    expect(a.statusCode).toBe(202); expect(a.json().duplicate).toBe(false);
    expect(b.json()).toEqual({ eventId: a.json().eventId, duplicate: true });
    expect((await run({ payload: "nope" })).statusCode).toBe(400);
    expect((await run({ surprise: 1 })).statusCode).toBe(400);
    const other = await A().signup("Other");
    expect((await A().call("POST", `/v1/workflows/${wf}/run`, { token: other.token, org: other.orgId, body: {} })).statusCode).toBe(404);
    const events = (await A().call("GET", "/v1/flow-events?status=RECEIVED", { token: owner.token, org: owner.orgId })).json().items;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "manual.run", status: "RECEIVED" });
  });
  it("lists schedules and pauses, resumes and reads the history of one", async () => {
    const owner = await A().signup("Musab"), wf = await publish(owner, graph("trigger.schedule", { kind: "daily", time: "09:00", timezone: "Asia/Karachi" }));
    await syncTriggers(r.prisma, owner.orgId, wf, { encryptionKey: KEY, now: new Date("2027-03-01T00:00:00Z") });
    const call = (m: "GET" | "POST", p: string, who = owner) => A().call(m, p, { token: who.token, org: who.orgId });
    const [s] = (await call("GET", `/v1/flow-schedules?workflowId=${wf}`)).json();
    expect(s).toMatchObject({ kind: "DAILY", timezone: "Asia/Karachi", enabled: true, paused: false, nextFireAt: "2027-03-01T04:00:00.000Z" });
    expect(s.workflowName).toMatch(/^wf-/);
    expect((await call("POST", `/v1/flow-schedules/${s.id}/pause`)).json()).toMatchObject({ enabled: false, paused: true });
    const resumed = (await call("POST", `/v1/flow-schedules/${s.id}/resume`)).json();
    expect(resumed).toMatchObject({ enabled: true, paused: false });
    expect((await call("GET", `/v1/flow-schedules/${s.id}/history`)).json().items).toEqual([]);
    const other = await A().signup("Other");
    expect((await call("POST", `/v1/flow-schedules/${s.id}/pause`, other)).statusCode).toBe(404);
    expect((await call("GET", `/v1/flow-schedules/${s.id}/history`, other)).statusCode).toBe(404);
    expect((await call("GET", "/v1/flow-schedules", other)).json()).toEqual([]);
    expect((await call("GET", "/v1/flow-triggers")).json().items[0]).toMatchObject({ kind: "SCHEDULE", schedule: { id: s.id, kind: "DAILY" } });
  });
});
