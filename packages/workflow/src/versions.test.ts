import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createClient, type PrismaClient } from "@exora/db";
import { resetDb, seedOrg, TEST_DATABASE_URL } from "@exora/db/testing";
import { advance, begin, diffGraphs, InMemoryStore, PublishError, StoreError, WorkflowVersioning, type GraphInput, type WorkflowStore } from "./index";
import { PrismaStore } from "./prisma-store";
import { edge, end, node, qualityGraph, rec, testRegistry } from "./testkit";

const { defs } = testRegistry();
const T = node("start", "trigger.manual");
const v1 = (): GraphInput => qualityGraph();
/** Same workflow with a different limit and a new final step. */
const v2 = (): GraphInput => {
  const g = qualityGraph() as { nodes: ReturnType<typeof node>[]; edges: ReturnType<typeof edge>[] };
  g.nodes[1] = node("rate", "quality.rejection_rate", { config: { thresholdPct: 2 }, inputs: { qtyIn: "trigger.qtyIn", qtyRejected: "trigger.qtyRejected" } });
  return g as GraphInput;
};

interface Env { store: WorkflowStore; svc: WorkflowVersioning; orgA: string; orgB: string; owner: string }

function contract(label: string, make: () => Promise<Env>) {
  describe(`versioning and tenant isolation: ${label}`, () => {
    let e: Env;
    beforeEach(async () => { e = await make(); });
    const create = (orgId = e?.orgA, name = "Quality alert") => e.svc.createWorkflow(orgId, { name, ownerId: e.owner });

    it("a draft can be saved unfinished; publishing an invalid one is refused with the problems", async () => {
      const w = await create();
      const { version, issues } = await e.svc.saveDraft(e.orgA, w.id, { nodes: [T, rec("a")], edges: [edge("start", "a")] });
      expect(version.status).toBe("DRAFT"); expect(issues.some((i) => i.code === "no_terminal")).toBe(true);
      const err = await e.svc.publish(e.orgA, w.id, { publishedBy: e.owner }).catch((x) => x);
      expect(err).toBeInstanceOf(PublishError); expect(err.code).toBe("invalid"); expect(err.issues.length).toBeGreaterThan(0);
      await expect(e.svc.saveDraft(e.orgA, w.id, { nodes: [], edges: [] })).rejects.toBeInstanceOf(PublishError);   // malformed is never saved
    });

    it("publish freezes the version, compiles the plan and activates it", async () => {
      const w = await create();
      await e.svc.saveDraft(e.orgA, w.id, v1());
      const pub = await e.svc.publish(e.orgA, w.id, { publishedBy: e.owner });
      expect(pub).toMatchObject({ status: "PUBLISHED", versionNo: 1 }); expect(pub.plan?.hash).toBe(pub.planHash);
      expect((await e.store.forOrg(e.orgA).getWorkflow(w.id))).toMatchObject({ status: "ACTIVE", activeVersionId: pub.id });
      const cur = await e.svc.current(e.orgA, w.id);
      expect(cur.version.id).toBe(pub.id);
      await expect(e.store.forOrg(e.orgA).publish(w.id, 1, { plan: pub.plan!, publishedBy: e.owner })).rejects.toBeInstanceOf(StoreError);   // already published
      await expect(e.svc.publish(e.orgA, w.id, { publishedBy: e.owner })).rejects.toMatchObject({ code: "no_draft" });
    });

    it("editing after publishing makes a NEW draft; the published version and running executions are untouched", async () => {
      const w = await create();
      await e.svc.saveDraft(e.orgA, w.id, v1());
      const first = await e.svc.publish(e.orgA, w.id, { publishedBy: e.owner });
      // an execution starts on version 1 and is pinned to it
      const pinned = await e.svc.pin(e.orgA, w.id, 1);
      let s = begin(pinned.plan, "start", { qtyIn: 100, qtyRejected: 3 }).state;
      s = advance(pinned.plan, advance(pinned.plan, s, { type: "node_started", nodeId: "rate" }).state, { type: "node_succeeded", nodeId: "rate", output: { ratePct: 3, exceeded: false } }).state;

      const draft = await e.svc.startDraft(e.orgA, w.id);
      expect(draft).toMatchObject({ versionNo: 2, status: "DRAFT" });
      await e.svc.saveDraft(e.orgA, w.id, v2());
      // while the draft exists the active version is still 1
      expect((await e.svc.current(e.orgA, w.id)).version.versionNo).toBe(1);
      const second = await e.svc.publish(e.orgA, w.id, { publishedBy: e.owner });
      expect(second.versionNo).toBe(2);
      expect((await e.svc.current(e.orgA, w.id)).version.versionNo).toBe(2);

      // version 1 is exactly as it was, and the in-flight execution carries on with ITS plan, limit 5, not 2
      const old = await e.svc.pin(e.orgA, w.id, 1);
      expect(old.plan.hash).toBe(first.planHash); expect(old.plan.nodes.rate.config.thresholdPct).toBe(5);
      expect((await e.svc.current(e.orgA, w.id)).plan.nodes.rate.config.thresholdPct).toBe(2);
      const r = advance(pinned.plan, s, { type: "node_started", nodeId: "check" });
      expect(r.state.nodes.check.status).toBe("running");
    });

    it("refuses to publish a draft that changes nothing", async () => {
      const w = await create();
      await e.svc.saveDraft(e.orgA, w.id, v1()); await e.svc.publish(e.orgA, w.id, { publishedBy: e.owner });
      await e.svc.startDraft(e.orgA, w.id);
      await expect(e.svc.publish(e.orgA, w.id, { publishedBy: e.owner })).rejects.toMatchObject({ code: "no_change" });
      const renamed = v1() as { nodes: ReturnType<typeof node>[] }; renamed.nodes[3] = { ...renamed.nodes[3], name: "Alert the manager", position: { x: 9, y: 9 } };
      await e.svc.saveDraft(e.orgA, w.id, renamed as GraphInput);
      await expect(e.svc.publish(e.orgA, w.id, { publishedBy: e.owner })).rejects.toMatchObject({ code: "no_change" });     // names and positions are not behaviour
    });

    it("keeps history and compares versions", async () => {
      const w = await create();
      await e.svc.saveDraft(e.orgA, w.id, v1(), {}, { changeNote: "first" }); await e.svc.publish(e.orgA, w.id, { publishedBy: e.owner });
      await e.svc.startDraft(e.orgA, w.id); await e.svc.saveDraft(e.orgA, w.id, v2(), {}, { changeNote: "tighter limit" }); await e.svc.publish(e.orgA, w.id, { publishedBy: e.owner });
      await e.svc.startDraft(e.orgA, w.id);
      const h = await e.svc.history(e.orgA, w.id);
      expect(h.map((x) => [x.versionNo, x.status, x.active])).toEqual([[3, "DRAFT", false], [2, "PUBLISHED", true], [1, "PUBLISHED", false]]);
      expect(h[1].changeNote).toBe("tighter limit"); expect(h[1].publishedBy).toBe(e.owner);
      const d = await e.svc.compare(e.orgA, w.id, 1, 2);
      expect(d.behaviourChanged).toBe(true);
      expect(d.nodes.changed).toEqual([{ id: "rate", fields: ["config"], behaviour: true }]);
      expect((await e.svc.compare(e.orgA, w.id, 2, 3)).behaviourChanged).toBe(false);
    });

    it("tenant isolation: another company can neither see nor change these workflows", async () => {
      const w = await create(e.orgA);
      await e.svc.saveDraft(e.orgA, w.id, v1()); await e.svc.publish(e.orgA, w.id, { publishedBy: e.owner });
      const b = e.store.forOrg(e.orgB);
      expect(await b.getWorkflow(w.id)).toBeNull();
      expect(await b.listWorkflows()).toEqual([]);
      expect(await b.getVersion(w.id, 1)).toBeNull();
      for (const attempt of [
        () => e.svc.saveDraft(e.orgB, w.id, v1()), () => e.svc.publish(e.orgB, w.id, { publishedBy: e.owner }), () => e.svc.history(e.orgB, w.id),
        () => e.svc.compare(e.orgB, w.id, 1, 1), () => e.svc.current(e.orgB, w.id), () => e.svc.pin(e.orgB, w.id, 1), () => e.svc.startDraft(e.orgB, w.id), () => b.setStatus(w.id, "ARCHIVED"),
      ]) await expect(attempt()).rejects.toBeInstanceOf(StoreError);
      expect((await e.store.forOrg(e.orgA).getWorkflow(w.id))?.status).toBe("ACTIVE");              // untouched
      expect((await e.svc.history(e.orgA, w.id)).length).toBe(1);
      // the same name is fine in the other company, and the two are independent
      const other = await create(e.orgB);
      expect(other.id).not.toBe(w.id);
      expect((await e.store.forOrg(e.orgA).listWorkflows()).map((x) => x.id)).toEqual([w.id]);
      await expect(create(e.orgA)).rejects.toMatchObject({ code: "conflict" });
    });
  });
}

contract("in memory", async () => {
  const store = new InMemoryStore();
  return { store, svc: new WorkflowVersioning(store, defs), orgA: randomUUID(), orgB: randomUUID(), owner: randomUUID() };
});

describe("version comparison", () => {
  it("separates cosmetic changes from behaviour changes", () => {
    const a = (v1() as { nodes: ReturnType<typeof node>[]; edges: ReturnType<typeof edge>[] });
    const parse = (g: GraphInput) => (new WorkflowVersioning(new InMemoryStore(), defs), g as never);
    const cosmetic = structuredClone(a); cosmetic.nodes[0] = { ...cosmetic.nodes[0], name: "Begin", position: { x: 5, y: 5 } };
    const g0 = { nodes: a.nodes.map((n) => ({ ...n })), edges: a.edges }, g1 = { nodes: cosmetic.nodes, edges: cosmetic.edges };
    const d = diffGraphs(parse(g0 as GraphInput), parse(g1 as GraphInput));
    expect(d.behaviourChanged).toBe(false); expect(d.nodes.changed[0]).toEqual({ id: "start", fields: ["name", "position"], behaviour: false });
    const added = diffGraphs(g0 as never, { nodes: [...g0.nodes, end("extra")], edges: [...g0.edges, edge("alert", "extra")] } as never);
    expect(added.nodes.added).toEqual(["extra"]); expect(added.edges.added).toEqual(["alert.default>extra.in"]); expect(added.behaviourChanged).toBe(true);
    const cond = diffGraphs(g0 as never, { nodes: g0.nodes, edges: g0.edges.map((x, i) => (i === 0 ? { ...x, condition: "true" } : x)) } as never);
    expect(cond.edges.changed).toEqual(["start.default>rate.in"]);
  });
});

describe("Postgres store", () => {
  let prisma: PrismaClient;
  beforeAll(() => { prisma = createClient(TEST_DATABASE_URL); });
  afterAll(() => prisma.$disconnect());
  contract("postgres", async () => {
    await resetDb(prisma);
    const a = await seedOrg(prisma, "A"), b = await seedOrg(prisma, "B");
    const owner = await prisma.user.create({ data: { name: "Owner", email: `${randomUUID()}@x.test` } });
    const store = new PrismaStore(prisma);
    return { store, svc: new WorkflowVersioning(store, defs), orgA: a.org.id, orgB: b.org.id, owner: owner.id };
  });

  it("the database itself refuses to change a published version, its nodes or its connections", async () => {
    await resetDb(prisma);
    const a = await seedOrg(prisma, "A"), owner = await prisma.user.create({ data: { name: "O", email: `${randomUUID()}@x.test` } });
    const store = new PrismaStore(prisma), svc = new WorkflowVersioning(store, defs);
    const w = await svc.createWorkflow(a.org.id, { name: "W", ownerId: owner.id });
    await svc.saveDraft(a.org.id, w.id, v1()); const pub = await svc.publish(a.org.id, w.id, { publishedBy: owner.id });
    await expect(prisma.workflowNode.updateMany({ where: { versionId: pub.id }, data: { config: { thresholdPct: 99 } } })).rejects.toThrow();
    await expect(prisma.workflowNode.deleteMany({ where: { versionId: pub.id } })).rejects.toThrow();
    await expect(prisma.workflowConnection.deleteMany({ where: { versionId: pub.id } })).rejects.toThrow();
    await expect(prisma.workflowVersion.update({ where: { id: pub.id }, data: { plan: { tampered: true } } })).rejects.toThrow();
    // and what was saved reads back the same: handles, inputs, version, enabled, position, conditions
    const back = (await store.forOrg(a.org.id).getVersion(w.id, 1))!;
    expect(back.graph.nodes.find((n) => n.id === "rate")).toMatchObject({ inputs: { qtyIn: "trigger.qtyIn" }, version: 1, enabled: true, config: { thresholdPct: 5 } });
    expect(back.graph.edges.find((x) => x.from === "check" && x.fromHandle === "true")).toMatchObject({ to: "alert", toHandle: "in" });
  });
});
