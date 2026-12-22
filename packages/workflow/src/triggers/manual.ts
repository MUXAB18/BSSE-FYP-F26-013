import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@exora/db";
import { inOrg } from "./db";
import type { EventDispatcher } from "./dispatcher";
import { TriggerError } from "./sync";

/**
 * A person (or the API on their behalf) starts a workflow by hand. It is recorded as an event addressed to the workflow's
 * manual trigger, so a manual run is stored, retried, deduplicated and listed exactly like every other kind of start.
 * `requestId` makes the call repeatable: pressing Run twice with the same id starts one execution.
 */
export interface ManualRun { workflowId: string; payload?: Record<string, unknown>; triggerNodeId?: string; requestId?: string }
const MAX_BYTES = 256 * 1024;

export async function fireManual(prisma: PrismaClient, orgId: string, run: ManualRun, dispatcher?: EventDispatcher): Promise<{ eventId: string; duplicate: boolean }> {
  const payload = run.payload ?? {};
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) throw new TriggerError("The payload must be an object", "conflict");
  if (JSON.stringify(payload).length > MAX_BYTES) throw new TriggerError("The payload is too large", "conflict");
  const out = await inOrg(prisma, orgId, async (tx) => {
    const wf = await tx.workflow.findFirst({ where: { id: run.workflowId, orgId } });
    if (!wf) throw new TriggerError("Workflow not found", "not_found");
    if (!wf.activeVersionId) throw new TriggerError("The workflow has no published version", "no_version");
    const triggers = await tx.automationTrigger.findMany({ where: { orgId, kind: "MANUAL", enabled: true, versionId: wf.activeVersionId, ...(run.triggerNodeId ? { nodeKey: run.triggerNodeId } : {}) } });
    if (triggers.length === 0) throw new TriggerError("This workflow has no switched-on manual trigger", "wrong_kind");
    if (triggers.length > 1) throw new TriggerError("This workflow has several manual triggers: say which one", "conflict");
    const t = triggers[0], key = `manual:${t.id}:${run.requestId ?? randomUUID()}`;
    const prior = await tx.automationEvent.findFirst({ where: { orgId, dedupeKey: key }, select: { id: true } });
    if (prior) return { eventId: prior.id, duplicate: true };
    const ev = await tx.automationEvent.create({ data: { orgId, eventType: "manual.run", sourceEntity: "workflow", sourceEntityId: wf.id, targetTriggerId: t.id, dedupeKey: key, payload: payload as never, correlationId: null } });
    return { eventId: ev.id, duplicate: false };
  });
  if (dispatcher) await dispatcher.dispatchNow(out.eventId).catch(() => undefined);   // best effort; the loop picks it up otherwise
  return out;
}
