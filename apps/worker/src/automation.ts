import { decryptSecret, encryptSecret, tenantClient, type PrismaClient } from "@exora/db";
import { matches, MissingValue, renderTemplate, type Ctx } from "@exora/domain";
import { actionSchema, triggerSchema, TOPICS, type Action, type RunDto } from "@exora/shared";
import { z } from "zod";
import { emailOptions, flagNeedsAttention } from "./connection-jobs";
import { AuthError, PermanentError, type ConnectionCtx, type Connectors, type Secret } from "./connectors/types";

export interface EngineDeps { prisma: PrismaClient; connectors: Connectors; key: Buffer; trackingBaseUrl: string }
export interface EventIn { orgId: string; topic: string; eventId: string; aggregateId: string; payload: Record<string, unknown> }
type Step = RunDto["steps"][number];
const actionsSchema = z.array(actionSchema);
const MAX_PER_EVENT = 20;

/**
 * What a rule may read. Built from allow-listed fields only (customer name and contact, the report headline, the
 * tracking link). Vendors, workers, prices and internal notes are never in here, so no template can leak them (rule 2).
 */
export async function buildContext(deps: EngineDeps, ev: EventIn): Promise<Ctx> {
  const db = tenantClient(deps.prisma, ev.orgId);
  const org = await deps.prisma.organisation.findUnique({ where: { id: ev.orgId } });
  const ctx: Ctx = { org: { name: org?.name ?? "" }, event: { at: new Date().toISOString() } };
  const customerOf = async (id: string | null | undefined) => { const c = id ? await db.customer.findUnique({ where: { id } }) : null; return { name: c?.name, email: c?.email, phone: c?.phoneE164 }; };
  if (ev.topic === TOPICS.reportApproved) {
    const r = await db.report.findUnique({ where: { id: ev.aggregateId } });
    if (r) { ctx.report = { id: r.id, kind: r.kind, trigger: r.trigger }; ctx.customer = await customerOf(r.customerId); ctx.trackingUrl = `${deps.trackingBaseUrl}/${r.trackingToken}`; }
  } else if (ev.topic === TOPICS.deliveryFailed || ev.topic === TOPICS.deliveryDelivered) {
    const d = await db.reportDelivery.findUnique({ where: { id: ev.aggregateId } });
    if (d) {
      const r = await db.report.findUnique({ where: { id: d.reportId } });
      ctx.delivery = { channel: d.channel, recipient: d.recipient, error: d.error ?? "" }; ctx.customer = await customerOf(d.customerId);
      if (r) ctx.trackingUrl = `${deps.trackingBaseUrl}/${r.trackingToken}`;
    }
  } else if (ev.topic === TOPICS.webhookReceived) ctx.data = ev.payload.data ?? {};
  else Object.assign(ctx, ev.payload);                                   // future modules put their own allow-listed fields in the payload
  return ctx;
}

async function openConnection(deps: EngineDeps, orgId: string, id: string): Promise<ConnectionCtx> {
  const db = tenantClient(deps.prisma, orgId);
  const c = await db.connection.findUnique({ where: { id } });
  if (!c) throw new PermanentError("The connection was deleted");
  if (c.status === "disconnected" || !c.secretEnc) throw new PermanentError(`${c.label} is disconnected`);
  if (c.status !== "connected") throw new PermanentError(`${c.label} needs attention: ${c.lastError ?? "check it on the Connections page"}`);
  return {
    id: c.id, orgId, provider: c.provider, externalId: c.externalId, meta: c.meta as Record<string, unknown>, secret: decryptSecret<Secret>(deps.key, c.secretEnc, c.id),
    persist: async (secret, expiresAt) => { await db.connection.updateMany({ where: { id: c.id }, data: { secretEnc: encryptSecret(deps.key, secret, c.id), ...(expiresAt ? { expiresAt } : {}) } }); },
  };
}

/** Runs one step. Returns a short note for the run log. A permanent failure throws PermanentError; anything else is retried. */
async function perform(deps: EngineDeps, ev: EventIn, a: Action, ctx: Ctx, key: string): Promise<string> {
  let c: ConnectionCtx;
  try {
    c = await openConnection(deps, ev.orgId, a.connectionId);
    switch (a.type) {
      case "send_message": {
        const to = renderTemplate(a.to, ctx), text = renderTemplate(a.text, ctx);
        const email = c.provider === "gmail" || c.provider === "email_smtp" ? await emailOptions(deps.prisma, ev.orgId, { subject: a.subject ? renderTemplate(a.subject, ctx) : undefined, replyTo: a.replyTo ? renderTemplate(a.replyTo, ctx) : undefined }) : undefined;
        const r = await deps.connectors.send(c, { to, text, key, ...(email ? { email } : {}) });
        return `Sent to ${to || "the default chat"} (${r.id})`;
      }
      case "post_page": { const r = await deps.connectors.post(c, { text: renderTemplate(a.text, ctx), ...(a.imageUrl ? { imageUrl: a.imageUrl } : {}), key }); return `Posted (${r.id})`; }
      case "append_row": { const r = await deps.connectors.appendRow(c, { spreadsheetId: renderTemplate(a.spreadsheetId, ctx), tab: renderTemplate(a.tab, ctx), values: a.values.map((v) => renderTemplate(v, ctx)), key }); return `Row added (${r.id})`; }
      case "call_webhook": { const r = await deps.connectors.callWebhook(c, { topic: ev.topic, payload: ctx as Record<string, unknown>, key }); return `Webhook called (${r.id})`; }
    }
  } catch (e) {
    if (e instanceof MissingValue) throw new PermanentError(`${e.message}, so nothing was sent`);
    if (e instanceof AuthError) await flagNeedsAttention(deps.prisma, ev.orgId, a.connectionId, e.message);
    throw e;
  }
}

/**
 * Finds the automations that want this event and runs them. Safe to call again for the same event: the run row is
 * unique per (automation, event), finished runs are skipped, and an interrupted run resumes after its last finished
 * step. Each step carries a key derived from the run, so a provider that honours idempotency will not act twice.
 */
export async function runAutomationsForEvent(deps: EngineDeps, ev: EventIn, finalAttempt = true): Promise<{ automationId: string; status: string }[]> {
  const db = tenantClient(deps.prisma, ev.orgId);
  const all = ev.topic === TOPICS.webhookReceived
    ? await db.automation.findMany({ where: { id: String(ev.payload.automationId ?? ""), enabled: true } })
    : await db.automation.findMany({ where: { enabled: true, trigger: { path: ["event"], equals: ev.topic } }, take: MAX_PER_EVENT });
  const ctx = await buildContext(deps, ev);
  const out: { automationId: string; status: string }[] = [];
  let retry: unknown;

  for (const auto of all) {
    const trig = triggerSchema.safeParse(auto.trigger), acts = actionsSchema.safeParse(auto.actions);
    if (!trig.success || !acts.success) { out.push({ automationId: auto.id, status: "invalid" }); continue; }
    if (trig.data.event !== ev.topic || !matches(trig.data.conditions, ctx)) { out.push({ automationId: auto.id, status: "skipped" }); continue; }

    let run = await db.automationRun.findFirst({ where: { automationId: auto.id, eventId: ev.eventId } });
    if (!run) {
      try { run = await db.automationRun.create({ data: { automationId: auto.id, eventId: ev.eventId, topic: ev.topic } as never }); }
      catch (e) { if ((e as { code?: string }).code !== "P2002") throw e; run = await db.automationRun.findFirst({ where: { automationId: auto.id, eventId: ev.eventId } }); }
    }
    if (!run || run.status !== "running") { out.push({ automationId: auto.id, status: run?.status ?? "skipped" }); continue; }

    const steps = [...(run.steps as Step[])];
    const save = (extra: { status?: string; error?: string | null; finishedAt?: Date } = {}) => db.automationRun.updateMany({ where: { id: run!.id }, data: { steps, ...extra } as never });
    let status = "succeeded";
    for (let i = 0; i < acts.data.length; i++) {
      if (steps.some((s) => s.index === i && s.status === "done")) continue;
      const a = acts.data[i]!;
      try {
        const detail = await perform(deps, ev, a, ctx, `${run.id}:${i}`);
        steps.push({ index: i, type: a.type, status: "done", detail }); await save();
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        if (e instanceof PermanentError || finalAttempt) {
          steps.push({ index: i, type: a.type, status: "failed", detail: message });
          await save({ status: "failed", error: `Step ${i + 1}: ${message}`, finishedAt: new Date() }); status = "failed"; break;
        }
        await save(); retry = e; status = "retrying"; break;       // keep progress; the queue will call us again
      }
    }
    if (status === "succeeded") await save({ status: "succeeded", error: null, finishedAt: new Date() });
    out.push({ automationId: auto.id, status });
  }
  if (retry) throw retry;
  return out;
}
