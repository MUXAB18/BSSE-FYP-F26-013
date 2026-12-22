import { randomBytes } from "node:crypto";
import { tenantClient, type PrismaClient } from "@exora/db";
import { BUILTIN_TEMPLATES, type loadRegistries } from "@exora/workflow";
import type { Actor } from "./flow-support";
import type { ApiConfig } from "./tokens";
import { WorkflowsService } from "./workflows.service";

/**
 * Gives a company the workflows the platform ships as built-in templates, as real drafts it can open in the builder, check and switch on.
 * A new company has none, so the Workflows page is empty until someone makes one. Nothing here runs: every workflow is a draft with a saved,
 * validated graph, and a person publishes it (or `activate` does: published, so its triggers are registered; it still only waits for its trigger).
 * A workflow that already has a template's name is left alone, so running this again is safe.
 * It goes through WorkflowsService, so versions, validation and the audit trail are the same as when a person does it in the console.
 */
export async function seedStarterFlows(prisma: PrismaClient, flow: Awaited<ReturnType<typeof loadRegistries>>, o: { orgId: string; userId: string; activate?: boolean }) {
  const config = { jwtSecret: "", trackingBaseUrl: "", webBaseUrl: "", encryptionKey: process.env.ENCRYPTION_KEY || randomBytes(32).toString("base64") } as ApiConfig;
  const svc = new WorkflowsService(prisma, config, flow);
  const actor = { userId: o.userId, sessionId: "seed", orgId: o.orgId, role: "owner", ip: null, userAgent: null } as unknown as Actor;
  const have = new Set((await tenantClient(prisma, o.orgId).workflow.findMany({ select: { name: true } })).map((w) => w.name));
  const created: string[] = [], skipped: string[] = [], activated: string[] = [];
  for (const t of BUILTIN_TEMPLATES) {
    if (have.has(t.name)) { skipped.push(t.name); continue; }
    const r = await svc.instantiate(actor, t.id, { name: t.name });
    const errors = r.issues.filter((i) => i.level === "error");
    if (errors.length) throw new Error(`The template "${t.name}" no longer validates: ${errors.map((i) => i.message).join("; ")}`);
    if (o.activate && !reachesOutside(t.graph.nodes, flow)) { await svc.publish(actor, r.workflow.id); activated.push(t.name); }
    created.push(t.name);
  }
  return { created, skipped, activated };
}

/**
 * A workflow that opens a web address or sends something to another system stays a draft even with `activate`: a person chooses the address first
 * (a template's example address is a placeholder), and only then should it start reaching out on a timer or on an event.
 */
const reachesOutside = (nodes: readonly { type: string }[], flow: Awaited<ReturnType<typeof loadRegistries>>) =>
  nodes.some((n) => n.type.startsWith("net.") || flow.defs.get(n.type)?.sideEffect === "external");
