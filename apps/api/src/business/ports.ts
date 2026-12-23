import { HttpException } from "@nestjs/common";
import { tenantClient, type PrismaClient } from "@exora/db";
import { PortError, type BusinessPorts, type ConnectorRow as Row } from "@exora/workflow";
import { AgentsService } from "../agents.service";
import { ApprovalsService } from "../approvals.service";
import { DeliveryPromiseService } from "../delivery-promise.service";
import { InvoicesService } from "../invoices.service";
import { ReportsService } from "../reports.service";
import type { ApiConfig } from "../tokens";

/**
 * Connects the automation engine to the business services that already exist (ADR-032).
 *
 *  - Invoices and reports go through `InvoicesService` and `ReportsService`: the same code the REST controllers call,
 *    so money rules, numbering, audit rows and "already paid" checks are not written a second time here.
 *  - Orders, customers, lots, stages and vendors have no service yet, only tables. Those operations are plain
 *    tenant-scoped reads of stored columns (no rules, no derived figures, no writes). When an order service exists,
 *    these reads should move behind it.
 *
 * Lives in the API source tree because the services do; the worker imports it (both run with tsx).
 */
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : undefined);
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : undefined);
const num = (v: bigint | number | null | undefined) => Number(v ?? 0);
const drop = <T extends Row>(r: T): T => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined && v !== null)) as T;

/** Nest exceptions carry an HTTP status; the engine cares only whether trying again could help. */
function wrap(e: unknown): never {
  if (e instanceof PortError) throw e;
  if (e instanceof HttpException) {
    const s = e.getStatus();
    throw new PortError(s === 404 ? "not_found" : s === 409 ? "conflict" : s === 429 ? "unavailable" : s >= 400 && s < 500 ? "invalid" : "unavailable", e.message);
  }
  throw new PortError("unavailable", e instanceof Error ? e.message : "unknown error");
}
const guard = async <T>(f: () => Promise<T>): Promise<T> => { try { return await f(); } catch (e) { return wrap(e); } };

/** `o.agents`: the agent service this process already has (so a workflow starts runs with the same settings as the screens); without it one is made from the environment. */
export function createBusinessPorts(prisma: PrismaClient, o: { agents?: AgentsService; trackingBaseUrl?: string; /** Tests move the clock. */ now?: () => Date } = {}): BusinessPorts {
  const invoices = new InvoicesService(prisma);
  const approvals = new ApprovalsService(prisma);
  const agents = o.agents ?? new AgentsService(prisma);
  // list() and deliveries() read only; the config (tracking links) is used by approve(), which no connector calls.
  // approve() builds the buyer's tracking link from trackingBaseUrl, which the delivery update (publish_update) uses; the worker passes TRACKING_BASE_URL.
  const reports = new ReportsService(prisma, { jwtSecret: "", trackingBaseUrl: o.trackingBaseUrl ?? "", webBaseUrl: "", encryptionKey: "" } as ApiConfig);
  const promise = new DeliveryPromiseService(prisma, approvals, reports);
  if (o.now) promise.now = o.now;
  const db = (orgId: string) => tenantClient(prisma, orgId);
  /** The person the workflow runs as, with their current role (a person who has left the team can do nothing). */
  const asWho = async (actor: { orgId: string; userId: string }) => {
    const role = await approvals.roleOf(actor.orgId, actor.userId);
    if (!role) throw new PortError("invalid", "The person this workflow runs as is no longer on the team");
    return { orgId: actor.orgId, userId: actor.userId, role };
  };
  // The services only read userId and orgId from the actor (for the audit row); the permission check already happened in the connector.

  const orderRow = (o: { id: string; code: string; status: string; customerId: string; customer: { name: string }; buyerPoNo: string | null; incoterm: string | null; requestedShipDate: Date | null; promisedShipDate: Date | null; currency: string; totalAmountMinor: bigint; notes: string | null; createdAt: Date; lines: { id: string; sku: string | null; description: string; quantity: number; unitPriceMinor: bigint; templateCode: string | null }[] }): Row => drop({
    id: o.id, code: o.code, status: o.status, customerId: o.customerId, customerName: o.customer.name, buyerPoNo: o.buyerPoNo, incoterm: o.incoterm,
    requestedShipDate: day(o.requestedShipDate), promisedShipDate: day(o.promisedShipDate), currency: o.currency, totalAmountMinor: num(o.totalAmountMinor), notes: o.notes, createdAt: iso(o.createdAt),
    lines: o.lines.map((l) => drop({ id: l.id, sku: l.sku, description: l.description, quantity: l.quantity, unitPriceMinor: num(l.unitPriceMinor), templateCode: l.templateCode })),
  });
  const orderWhere = (r: { id?: string; code?: string }) => (r.id ? { id: r.id } : { code: r.code });
  const stageSelect = { lot: { include: { orderLine: { include: { order: true } } } }, orderStage: true, vendor: true, section: true } as const;
  type StageRowSrc = { lot: { id: string; lotNo: number; orderLine: { description: string; order: { code: string } } }; orderStage: { seq: number; code: string; nameEn: string; type: string }; vendor: { displayName: string } | null; section: { name: string } | null; status: string; qtyIn: number; qtyDone: number; qtyRejected: number; qtyRework: number; startedAt: Date | null; completedAt: Date | null; assigneeType: string | null };
  const stageRow = (s: StageRowSrc): Row => drop({
    orderCode: s.lot.orderLine.order.code, lotId: s.lot.id, lotNo: s.lot.lotNo, lineDescription: s.lot.orderLine.description,
    seq: s.orderStage.seq, stageCode: s.orderStage.code, stageName: s.orderStage.nameEn, stageType: s.orderStage.type, status: s.status,
    qtyIn: s.qtyIn, qtyDone: s.qtyDone, qtyRejected: s.qtyRejected, qtyRework: s.qtyRework, startedAt: iso(s.startedAt), completedAt: iso(s.completedAt),
    assigneeType: s.assigneeType, assigneeName: s.vendor?.displayName ?? s.section?.name,
  });

  return {
    orders: {
      get: (orgId, ref) => guard(async () => {
        const o = await db(orgId).order.findFirst({ where: orderWhere(ref), include: { customer: true, lines: { orderBy: { createdAt: "asc" } } } } as never);
        return o ? orderRow(o as never) : null;
      }),
      list: (orgId, q) => guard(async () => {
        const rows = await db(orgId).order.findMany({ where: { ...(q.status ? { status: q.status } : {}), ...(q.customerId ? { customerId: q.customerId } : {}) }, include: { customer: true, lines: true }, orderBy: { createdAt: "desc" }, take: q.limit } as never);
        return (rows as never[]).map((o) => orderRow(o));
      }),
    },
    customers: {
      get: (orgId, id) => guard(async () => {
        const c = await db(orgId).customer.findFirst({ where: { id }, include: { channels: true } } as never) as unknown as { id: string; name: string; email: string | null; phoneE164: string | null; reportMode: string; createdAt: Date; channels: { channel: string; enabled: boolean }[] } | null;
        return c ? { ...drop({ id: c.id, name: c.name, email: c.email, phone: c.phoneE164, reportMode: c.reportMode, createdAt: iso(c.createdAt) }), channels: c.channels.map((x) => ({ channel: x.channel, enabled: x.enabled })).sort((a, b) => a.channel.localeCompare(b.channel)) } : null;
      }),
    },
    production: {
      progress: (orgId, ref) => guard(async () => {
        const o = await db(orgId).order.findFirst({ where: orderWhere(ref), select: { id: true, code: true, status: true } });
        if (!o) return null;
        const rows = await db(orgId).lotStage.findMany({ where: { lot: { orderLine: { orderId: o.id } } }, include: stageSelect, orderBy: [{ lot: { lotNo: "asc" } }, { orderStage: { seq: "asc" } }] } as never) as unknown as StageRowSrc[];
        const stages = rows.map(stageRow);
        return { order: o, lots: new Set(rows.map((r) => r.lot.id)).size, stagesTotal: stages.length, stagesDone: rows.filter((r) => r.status === "done").length, stages };
      }),
      outstanding: (orgId, q) => guard(async () => {
        const rows = await db(orgId).lotStage.findMany({
          where: { status: { in: ["pending", "in_progress"] }, lot: { status: { not: "cancelled" }, ...(q.orderId ? { orderLine: { orderId: q.orderId } } : {}) }, ...(q.vendorId ? { vendorId: q.vendorId } : {}) },
          include: stageSelect, orderBy: [{ lot: { createdAt: "asc" } }, { orderStage: { seq: "asc" } }], take: q.limit,
        } as never) as unknown as StageRowSrc[];
        return rows.map(stageRow);
      }),
      lotByQr: (orgId, token) => guard(async () => {
        const l = await db(orgId).lot.findFirst({ where: { qrToken: token }, include: { orderLine: { include: { order: true } } } } as never) as unknown as { id: string; lotNo: number; quantity: number; status: string; orderLine: { description: string; order: { id: string; code: string } } } | null;
        return l ? { lotId: l.id, lotNo: l.lotNo, quantity: l.quantity, status: l.status, orderId: l.orderLine.order.id, orderCode: l.orderLine.order.code, lineDescription: l.orderLine.description } : null;
      }),
    },
    vendors: {
      // legalName and contactPhone are deliberately not selected (AGENTS.md rule 2).
      get: (orgId, id) => guard(async () => {
        const v = await db(orgId).vendor.findFirst({ where: { id }, select: { id: true, displayName: true, area: true, capabilities: true, status: true, createdAt: true } } as never) as unknown as { id: string; displayName: string; area: string | null; capabilities: string[]; status: string; createdAt: Date } | null;
        return v ? drop({ id: v.id, displayName: v.displayName, area: v.area, capabilities: v.capabilities, status: v.status, createdAt: iso(v.createdAt) }) : null;
      }),
    },
    invoices: {
      list: (orgId, q) => guard(async () => (await invoices.list(orgId, q as never)).items as unknown as Row[]),
      get: (orgId, id) => guard(async () => { try { return (await invoices.get(orgId, id)) as unknown as Row; } catch (e) { if (e instanceof HttpException && e.getStatus() === 404) return null; throw e; } }),
      createDraft: (actor, i, key) => guard(async () => (await invoices.create({ ...actor, sessionId: "", role: "owner", ip: null, userAgent: null }, i, { idempotencyKey: key })) as unknown as Row),
      recordReminder: (actor, id, key) => guard(async () => (await invoices.send({ ...actor, sessionId: "", role: "owner", ip: null, userAgent: null }, id, true, { idempotencyKey: key })) as unknown as Row),
    },
    approvals: {
      request: (actor, i, key) => guard(async () => {
        const role = await approvals.roleOf(actor.orgId, actor.userId);
        if (!role) throw new PortError("invalid", "The person this workflow runs as is no longer on the team");
        const r = await approvals.create({ orgId: actor.orgId, userId: actor.userId, role }, {
          kind: i.kind, entityType: i.entityType, entityId: i.entityId, action: i.action, title: i.title, summary: i.summary, payload: {}, evidence: [],
          assigneeRole: i.assigneeRole, expiresInHours: i.expiresInHours, onExpiry: i.onExpiry, idempotencyKey: key,
        } as never, { source: "workflow", sourceRef: key.split(":")[0] });
        return drop({ id: r.id, kind: r.kind, entityType: r.entityType, entityId: r.entityId, status: r.status, assigneeRole: r.assigneeRole ?? undefined, escalationLevel: r.escalationLevel, expiresAt: r.expiresAt, decidedAt: r.decidedAt ?? undefined });
      }),
      status: (orgId, id) => guard(async () => (await approvals.status(orgId, id)) as Row | null),
    },
    agents: {
      // The agent service checks the person's role against the agent's scope, the input and the queue caps, exactly as for a person at the agent screens.
      request: (actor, i, key) => guard(async () => {
        const role = await approvals.roleOf(actor.orgId, actor.userId);
        if (!role) throw new PortError("invalid", "The person this workflow runs as is no longer on the team");
        const r = await agents.startRun({ orgId: actor.orgId, userId: actor.userId, role }, i.agentId, i.input, { mode: "live", idempotencyKey: key, source: "workflow" });
        return drop({ id: r.id, agentId: r.agentId, agentName: r.agentName, mode: r.mode, status: r.status, createdAt: r.createdAt, finishedAt: r.finishedAt ?? undefined });
      }),
      get: (actor, runId) => guard(async () => {
        const role = await approvals.roleOf(actor.orgId, actor.userId);
        if (!role) throw new PortError("invalid", "The person this workflow runs as is no longer on the team");
        try {
          const r = await agents.getRun({ orgId: actor.orgId, userId: actor.userId, role }, runId);
          return drop({
            id: r.id, agentId: r.agentId, agentName: r.agentName, mode: r.mode, status: r.status, createdAt: r.createdAt, finishedAt: r.finishedAt ?? undefined,
            result: r.status === "succeeded" ? (r.result ?? undefined) : undefined, errorKind: r.error?.kind, errorMessage: r.error?.message, approvalId: r.approval?.id, approvalStatus: r.approval?.status,
          });
        } catch (e) { if (e instanceof HttpException && e.getStatus() === 404) return null; throw e; }
      }),
    },
    delivery: {
      affected: (orgId, q) => guard(async () => (await promise.affected(orgId, { ...q, reason: q.reason as never })).items as unknown as Row[]),
      recalculate: (actor, i, key) => guard(async () => {
        const who = await asWho(actor);
        return (await promise.recalculate(who, { reason: i.reason as never, orderId: i.orderId, vendorId: i.vendorId, lotStageId: i.lotStageId, eventId: i.eventId, maxOrders: i.maxOrders, idempotencyKey: key })) as unknown as Row;
      }),
      requestReview: (actor, i, key) => guard(async () => {
        const who = await asWho(actor), items: Row[] = [];
        for (const id of i.predictionIds) {
          try { const r = await promise.requestReview(who, id, { expiresInHours: i.expiresInHours, idempotencyKey: key, sourceRef: "delivery-promise" }); items.push(drop({ predictionId: id, approvalId: r.approvalId, reportId: r.reportId ?? undefined, status: r.status, alreadyOpen: r.alreadyOpen })); }
          catch (e) {
            // One prediction that cannot be reviewed (no longer needs review, failed, no such prediction) must not hide the others; a missing permission is the same for all, so it stops here.
            if (e instanceof HttpException && e.getStatus() === 403) throw e;
            if (!(e instanceof HttpException)) throw e;
            items.push({ predictionId: id, error: e.message });
          }
        }
        return { count: items.length, items };
      }),
      publishUpdate: (actor, i) => guard(async () => (await promise.publishUpdate(await asWho(actor), i.approvalId)) as unknown as Row),
    },
    reports: {
      list: (orgId, q) => guard(async () => {
        const rows = await reports.list(orgId, q.status);
        return rows.filter((r) => !q.customerId || r.customerId === q.customerId).slice(0, q.limit)
          .map((r) => drop({ id: r.id, customerId: r.customerId, kind: r.kind, status: r.status, rejectReason: r.rejectReason, createdAt: iso(r.createdAt), approvedAt: iso(r.approvedAt) }));
      }),
    },
    deliveries: {
      list: (orgId, q) => guard(async () => (await reports.deliveries(orgId, q.status)).slice(0, q.limit)
        .map((d) => drop({ id: d.id, reportId: d.reportId, customerId: d.customerId, channel: d.channel, status: d.status, attempts: d.attempts, error: d.error, sentAt: iso(d.sentAt) }))),
    },
  };
}
