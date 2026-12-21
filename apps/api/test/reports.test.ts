import type { PrismaClient } from "@exora/db";
import { seedReport } from "@exora/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { api, reset, startRig, stopRig, type Rig, type Who } from "./helpers";

let rig: Rig, prisma: PrismaClient, A: ReturnType<typeof api>;
beforeAll(async () => { rig = await startRig(); prisma = rig.prisma; A = api(rig); });
afterAll(() => stopRig(rig));
beforeEach(() => reset(rig));

/** A signed-up owner plus a customer in their organisation. */
async function seedOrg(name = "Musab") {
  const owner = await A.signup(name);
  const customer = await prisma.customer.create({ data: { orgId: owner.orgId, name: "Nordball Sport GmbH", email: "orders@nordball.example", phoneE164: "+4940555010" } });
  return { owner, customer };
}
const call = (who: Who | null, method: "GET" | "POST" | "PUT", url: string, payload?: object) => A.call(method, url, { token: who?.token, org: who?.orgId, body: payload });

describe("errors", () => {
  it("answers health without sign-in", async () => { expect((await call(null, "GET", "/v1/health")).json()).toEqual({ ok: true }); });
  it("answers bad input as a problem with reasons", async () => {
    const { owner } = await seedOrg();
    const r = await call(owner, "POST", "/v1/reports/not-a-uuid/approve", {});
    expect(r.statusCode).toBe(400);
    expect(r.headers["content-type"]).toContain("application/problem+json");
    expect(r.json().title).toBe("Invalid request");
  });
  it("refuses to start with a weak secret", async () => {
    const { createApp } = await import("../src/app");
    const { config } = await import("./helpers");
    await expect(createApp(prisma, { ...config, jwtSecret: "short" })).rejects.toThrow(/at least 32/);
  });
});

describe("approving a report", () => {
  it("queues one message per channel and one outbox row each, in one go", async () => {
    const { owner, customer } = await seedOrg();
    const report = await seedReport(prisma, owner.orgId, customer.id);
    await call(owner, "PUT", `/v1/customers/${customer.id}/channels`, { channels: ["email", "whatsapp"] });
    const r = await call(owner, "POST", `/v1/reports/${report.id}/approve`, {});
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.report.status).toBe("approved");
    expect(body.deliveries.map((d: { channel: string }) => d.channel).sort()).toEqual(["email", "whatsapp"]);
    expect(body.deliveries.every((d: { status: string }) => d.status === "queued")).toBe(true);
    expect(Object.keys(body.deliveries[0]).sort()).toEqual(["attempts", "channel", "createdAt", "customerId", "error", "fallbackFor", "id", "recipient", "reportId", "sentAt", "status"]);
    const stored = await prisma.reportDelivery.findFirstOrThrow({ where: { reportId: report.id } });
    expect(stored.text).toContain(`https://exora.test/track/${report.trackingToken}`);
    expect((await prisma.report.findUniqueOrThrow({ where: { id: report.id } })).approvedBy).toBe(owner.userId);
    expect((await prisma.outbox.findMany()).map((o) => o.topic).sort()).toEqual(["delivery.queued", "delivery.queued", "report.approved"]);
  });
  it("is safe to repeat and to race", async () => {
    const { owner, customer } = await seedOrg();
    const report = await seedReport(prisma, owner.orgId, customer.id);
    const results = await Promise.all(Array.from({ length: 6 }, () => call(owner, "POST", `/v1/reports/${report.id}/approve`, {})));
    expect(results.every((x) => x.statusCode === 200)).toBe(true);
    expect(await prisma.reportDelivery.count()).toBe(1);
    expect(await prisma.outbox.count({ where: { topic: "report.approved" } })).toBe(1);
  });
  it("cannot touch another organisation's report", async () => {
    const a = await seedOrg("Org A"), b = await seedOrg("Org B");
    const report = await seedReport(prisma, a.owner.orgId, a.customer.id);
    expect((await call(b.owner, "POST", `/v1/reports/${report.id}/approve`, {})).statusCode).toBe(404);
    expect((await call(b.owner, "GET", "/v1/reports")).json()).toEqual([]);
    expect((await call(b.owner, "GET", "/v1/deliveries")).json()).toEqual([]);
    expect((await call(b.owner, "PUT", `/v1/customers/${a.customer.id}/channels`, { channels: ["sms"] })).statusCode).toBe(404);
    expect((await prisma.report.findUniqueOrThrow({ where: { id: report.id } })).status).toBe("pending_approval");
  });
  it("holds back an edit that types a number", async () => {
    const { owner, customer } = await seedOrg();
    const report = await seedReport(prisma, owner.orgId, customer.id);
    const r = await call(owner, "POST", `/v1/reports/${report.id}/approve`, { template: "We finished 500 pieces." });
    expect(r.statusCode).toBe(422);
    expect(r.json().errors[0]).toContain("Typed number");
    expect(await prisma.reportDelivery.count()).toBe(0);
  });
  it("queues a message with no address, and the worker will fail it and fall back to email", async () => {
    const { owner, customer } = await seedOrg();
    await prisma.customer.update({ where: { id: customer.id }, data: { phoneE164: null } });
    const report = await seedReport(prisma, owner.orgId, customer.id);
    await call(owner, "PUT", `/v1/customers/${customer.id}/channels`, { channels: ["whatsapp"] });
    const r = (await call(owner, "POST", `/v1/reports/${report.id}/approve`, {})).json();
    expect(r.deliveries[0]).toMatchObject({ channel: "whatsapp", recipient: "", status: "queued" });
  });
  it("a rejected report cannot be approved", async () => {
    const { owner, customer } = await seedOrg();
    const report = await seedReport(prisma, owner.orgId, customer.id);
    expect((await call(owner, "POST", `/v1/reports/${report.id}/reject`, { reason: "Wrong lot" })).statusCode).toBe(200);
    expect((await call(owner, "POST", `/v1/reports/${report.id}/approve`, {})).statusCode).toBe(409);
    expect((await call(owner, "POST", `/v1/reports/${report.id}/reject`, { reason: "again" })).statusCode).toBe(409);
  });
});

describe("retrying a delivery", () => {
  it("re-queues a failed delivery once and ignores the rest", async () => {
    const { owner, customer } = await seedOrg();
    const report = await seedReport(prisma, owner.orgId, customer.id);
    const { deliveries } = (await call(owner, "POST", `/v1/reports/${report.id}/approve`, {})).json();
    expect((await call(owner, "POST", `/v1/deliveries/${deliveries[0].id}/retry`)).statusCode).toBe(409);
    await prisma.reportDelivery.update({ where: { id: deliveries[0].id }, data: { status: "failed", error: "boom", attempts: 3 } });
    expect((await call(owner, "POST", `/v1/deliveries/${deliveries[0].id}/retry`)).json().status).toBe("queued");
    expect(await prisma.outbox.count({ where: { topic: "delivery.queued" } })).toBe(2);
  });
});
