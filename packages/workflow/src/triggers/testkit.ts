import { randomUUID } from "node:crypto";
import { createClient, tenantClient, type PrismaClient } from "@exora/db";
import { resetDb, seedOrg, TEST_DATABASE_URL } from "@exora/db/testing";
import type { GraphInput } from "../definition";
import { PrismaStore } from "../prisma-store";
import { DbPermissions, ExecutionEngine } from "../runtime";
import { runtimeRegistry } from "../runtime/testkit";
import { edge, end, node } from "../testkit";
import { WorkflowVersioning } from "../versions";

/** Shared setup for the trigger tests: a database, two companies, an owner, and helpers to publish tiny workflows. */
export const { defs, impls } = runtimeRegistry();
export const KEY = Buffer.alloc(32, 9);
export const connect = (): PrismaClient => createClient(TEST_DATABASE_URL);

export interface World { A: string; B: string; owner: string; customerA: string; customerB: string }
export async function world(prisma: PrismaClient): Promise<World> {
  await resetDb(prisma);
  const a = await seedOrg(prisma, "Alpha"), b = await seedOrg(prisma, "Beta");
  const owner = (await prisma.user.create({ data: { name: "Owner", email: `${randomUUID()}@x.test` } })).id;
  await prisma.membership.createMany({ data: [{ orgId: a.org.id, userId: owner, role: "owner" }, { orgId: b.org.id, userId: owner, role: "owner" }] });
  return { A: a.org.id, B: b.org.id, owner, customerA: a.customer.id, customerB: b.customer.id };
}

export const engineFor = (prisma: PrismaClient) => new ExecutionEngine(prisma, defs, impls, { permissions: new DbPermissions(prisma) });

/** trigger -> end. The engine finishes such a run inside `start`, so no worker is needed. */
export const simpleGraph = (type: string, config: Record<string, unknown> = {}): GraphInput => ({ nodes: [node("start", type, { config }), end("done")], edges: [edge("start", "done")] });

export async function publish(prisma: PrismaClient, w: World, graph: GraphInput, o: { org?: string; name?: string } = {}): Promise<string> {
  const org = o.org ?? w.A, s = new WorkflowVersioning(new PrismaStore(prisma), defs);
  const wf = await s.createWorkflow(org, { name: o.name ?? `wf-${randomUUID().slice(0, 6)}`, ownerId: w.owner });
  await s.saveDraft(org, wf.id, graph);
  await s.publish(org, wf.id, { publishedBy: w.owner });
  return wf.id;
}

/** One order, line, stage, lot, lot stage and vendor, written through the tenant client. */
export async function seedProduction(prisma: PrismaClient, orgId: string, customerId: string, code = "EX-1") {
  const db = tenantClient(prisma, orgId);
  const order = await db.order.create({ data: { customerId, code } as never });
  const line = await db.orderLine.create({ data: { orderId: order.id, description: "Match ball", quantity: 500 } as never });
  const stage = await db.orderStage.create({ data: { orderLineId: line.id, seq: 1, code: "stitch", nameEn: "Stitching" } as never });
  const lot = await db.lot.create({ data: { orderLineId: line.id, lotNo: 1, quantity: 500, qrToken: `qr-${randomUUID()}` } as never });
  const lotStage = await db.lotStage.create({ data: { lotId: lot.id, orderStageId: stage.id, qtyIn: 500 } as never });
  const vendor = await db.vendor.create({ data: { legalName: "Real Legal Name Pvt Ltd", displayName: "Workshop 7" } as never });
  return { order, line, stage, lot, lotStage, vendor };
}

export const outboxOf = (prisma: PrismaClient, orgId: string, topic?: string) => prisma.outbox.findMany({ where: { orgId, ...(topic ? { topic } : {}) }, orderBy: { id: "asc" } });
export const addOutbox = (prisma: PrismaClient, orgId: string, topic: string, aggregateId: string, payload: Record<string, unknown>) =>
  prisma.outbox.create({ data: { orgId, topic, aggregateId, payload: payload as never } });
export const executionsOf = (prisma: PrismaClient, orgId: string, workflowId?: string) => prisma.workflowExecution.findMany({ where: { orgId, ...(workflowId ? { workflowId } : {}) }, orderBy: { createdAt: "asc" } });
export { seedOrg };
