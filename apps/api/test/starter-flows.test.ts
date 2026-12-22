import { randomUUID } from "node:crypto";
import { tenantClient, type PrismaClient } from "@exora/db";
import { BUILTIN_TEMPLATES, loadRegistries } from "@exora/workflow";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedStarterFlows } from "../src/starter-flows";
import { api, reset, startRig, stopRig, type Rig } from "./helpers";

let rig: Rig, prisma: PrismaClient, A: ReturnType<typeof api>;
beforeAll(async () => { rig = await startRig(); prisma = rig.prisma; A = api(rig); });
afterAll(() => stopRig(rig));
beforeEach(() => reset(rig));

describe("starter workflows for a new company (npm run db:seed:flows)", () => {
  it("fills an empty Workflows page with drafts that open, validate and are listed like any other workflow", async () => {
    const owner = await A.signup("Musab", `owner-${randomUUID().slice(0, 6)}@example.test`);
    const as = { token: owner.token, org: owner.orgId };
    expect((await A.call("GET", "/v1/workflows", as)).json().items).toEqual([]);

    const flow = await loadRegistries();
    const first = await seedStarterFlows(prisma, flow, { orgId: owner.orgId, userId: owner.userId });
    expect(first.created.sort()).toEqual(BUILTIN_TEMPLATES.map((t) => t.name).sort());
    expect(first.skipped).toEqual([]);

    const list = (await A.call("GET", "/v1/workflows", as)).json();
    expect(list.items).toHaveLength(BUILTIN_TEMPLATES.length);
    for (const w of list.items) expect(w).toMatchObject({ status: "DRAFT" });
    // every one has a saved draft in the builder, with no errors, and nothing has been started
    for (const w of list.items) {
      const d = (await A.call("GET", `/v1/workflows/${w.id}`, as)).json();
      expect(d.name).toBe(w.name);
      const v = await A.call("GET", `/v1/workflows/${w.id}/versions/1`, as);
      expect(v.statusCode, v.body).toBe(200);
      expect(v.json()).toMatchObject({ versionNo: 1, status: "DRAFT" });
      expect(v.json().graph.nodes.length).toBeGreaterThan(1);
      const check = await A.call("POST", `/v1/workflows/${w.id}/validate`, { ...as, body: {} });
      expect(check.statusCode, check.body).toBe(200);
      expect(check.json().issues.filter((i: { level: string }) => i.level === "error"), w.name).toEqual([]);
    }
    expect((await A.call("GET", "/v1/executions", as)).json().items).toEqual([]);
    expect(await tenantClient(prisma, owner.orgId).auditLog.count({ where: { action: "workflow.create" } })).toBe(BUILTIN_TEMPLATES.length);
  });

  it("changes nothing when run again, and does not overwrite a workflow someone already has", async () => {
    const owner = await A.signup("Musab", `owner-${randomUUID().slice(0, 6)}@example.test`);
    const as = { token: owner.token, org: owner.orgId };
    const flow = await loadRegistries();
    const mine = BUILTIN_TEMPLATES[0].name;
    expect((await A.call("POST", "/v1/workflows", { ...as, body: { name: mine, description: "mine" } })).statusCode).toBe(201);
    const run = await seedStarterFlows(prisma, flow, { orgId: owner.orgId, userId: owner.userId });
    expect(run.skipped).toEqual([mine]); expect(run.created).toHaveLength(BUILTIN_TEMPLATES.length - 1);
    expect((await seedStarterFlows(prisma, flow, { orgId: owner.orgId, userId: owner.userId })).created).toEqual([]);
    const list = (await A.call("GET", "/v1/workflows", as)).json().items;
    expect(list).toHaveLength(BUILTIN_TEMPLATES.length);
    expect(list.find((w: { name: string }) => w.name === mine)).toMatchObject({ description: "mine" });
  });

  it("puts them only in the company it was told, never in another", async () => {
    const a = await A.signup("A", `a-${randomUUID().slice(0, 6)}@example.test`), b = await A.signup("B", `b-${randomUUID().slice(0, 6)}@example.test`);
    await seedStarterFlows(prisma, await loadRegistries(), { orgId: a.orgId, userId: a.userId });
    expect((await A.call("GET", "/v1/workflows", { token: b.token, org: b.orgId })).json().items).toEqual([]);
    expect((await A.call("GET", "/v1/workflows", { token: a.token, org: a.orgId })).json().items).toHaveLength(BUILTIN_TEMPLATES.length);
  });

  it("can also switch them on: published, active, with their triggers registered, and still nothing running", async () => {
    const owner = await A.signup("Musab", `owner-${randomUUID().slice(0, 6)}@example.test`);
    const as = { token: owner.token, org: owner.orgId };
    const r = await seedStarterFlows(prisma, await loadRegistries(), { orgId: owner.orgId, userId: owner.userId, activate: true });
    expect(r.created).toHaveLength(BUILTIN_TEMPLATES.length);
    const list = (await A.call("GET", "/v1/workflows", as)).json().items;
    const flow = await loadRegistries();
    const outward = new Set(BUILTIN_TEMPLATES.filter((t) => t.graph.nodes.some((n) => n.type.startsWith("net.") || flow.defs.get(n.type)?.sideEffect === "external")).map((t) => t.name));
    expect(outward.size).toBeGreaterThan(0);                                                       // there are such templates, and they are the ones left as drafts
    for (const w of list) expect(w, w.name).toMatchObject({ status: outward.has(w.name) ? "DRAFT" : "ACTIVE" });
    expect(list.filter((w: { status: string }) => w.status === "ACTIVE").length).toBe(BUILTIN_TEMPLATES.length - outward.size);
    expect(list.filter((w: { status: string }) => w.status === "ACTIVE").every((w: { triggerKinds: string[] }) => w.triggerKinds.length >= 1)).toBe(true);
    expect((await A.call("GET", "/v1/executions", as)).json().items).toEqual([]);
    expect(await tenantClient(prisma, owner.orgId).auditLog.count({ where: { action: "workflow.publish" } })).toBe(BUILTIN_TEMPLATES.length - outward.size);
  });
});
