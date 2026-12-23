import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { Prisma, tenantClient, type PrismaClient } from "@exora/db";
import { dpe } from "@exora/domain";
import {
  can, DPE_CONTRACT, SHARED_LOAD_MIN_EXPORTERS,
  type Assessment, type PredictionOk, type PredictionRequestInput, type PredictionResult, type PredictionTrigger, type Role,
} from "@exora/shared";
import { audit } from "./audit";
import { ApprovalsService, type Who } from "./approvals.service";
import { ReportsService } from "./reports.service";
import { PRISMA } from "./tokens";

/**
 * The Delivery Promise Engine, as the rest of the product uses it (docs/DELIVERY_PROMISE_ENGINE.md section 10, ADR-041).
 *
 * This service is the only place that turns stored records into an engine request and an engine answer back into stored records and a
 * decision about people. The forecast itself is `dpe.predictDelivery` (packages/domain): nothing here estimates a date.
 *
 *   gather the inputs the person is allowed to read  ->  predict  ->  store with provenance  ->  compare with the promise  ->
 *   decide whether a person should look  ->  (on request) ask for approval with the buyer message drafted  ->  (only after approval) release it.
 *
 * Privacy (AGENTS.md rule 2): every read goes through the tenant client, so only this company's rows can be read. Other companies' work
 * enters a forecast only as the anonymous totals of `shared_workshop_load()`, passed through `dpe.releaseSharedLoad`. A buyer sees only
 * `dpe.buyerEstimate`, built field by field; no vendor, workshop, capacity or probability.
 */
const DAY = 86_400_000;
const OPEN = ["confirmed", "in_production", "ready_to_ship"] as const;
const PRODUCTION_TYPES = new Set(["process", "packing"]);
const ISO = (d: Date) => d.toISOString().slice(0, 10);
const shiftDay = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const REPORT_TRIGGER = (predictionId: string) => `delivery-promise:${predictionId}`;
/** A key for one order inside a batch. Keys are stored in a 120-character column, so a long one is replaced by its hash (same input, same key). */
const subKey = (key: string, part: string) => { const k = `${key}:${part}`; return k.length <= 120 ? k : `h:${dpe.sha256(k)}`; };
/** Stale snapshots of other companies' load are ignored after this many days. */
const SHARED_FRESH_DAYS = 3;
/** Completed work this far back teaches the engine how fast each workshop really runs. */
const LEARN_WINDOW_DAYS = 180;
const BOOKING_WINDOW_DAYS = 90;

export interface PredictionView {
  id: string; orderId: string; orderCode: string;
  status: "ok" | "failed"; trigger: string; eventId: string | null;
  asOf: string; predictedAt: string; modelVersion: string;
  expectedDate: string | null; confidentDate: string | null; promisedShipDate: string | null; probabilityOnTime: number | null;
  risk: string | null; reviewNeeded: boolean; failureKind: string | null;
  result: PredictionResult; assessment: Assessment | null;
}

type Row = Prisma.DeliveryPredictionGetPayload<object>;
type StageRow = { id: string; seq: number; code: string; type: string; plannedRatePerDay: Prisma.Decimal | null };
type LotStageRow = { orderStageId: string; status: string; qtyDone: number; vendorId: string | null; sectionId: string | null; lotId: string };
type LotRow = { id: string; quantity: number; status: string; stages: LotStageRow[] };
type LineRow = { id: string; quantity: number; stages: StageRow[]; lots: LotRow[] };
type OrderRow = { id: string; code: string; status: string; customerId: string; requestedShipDate: Date | null; promisedShipDate: Date | null; createdAt: Date; lines: LineRow[] };
type Cap = Record<string, number>;

const capOf = (json: unknown): Cap => {
  const out: Cap = {};
  if (json && typeof json === "object") for (const [k, v] of Object.entries(json as Record<string, unknown>)) { const n = Number(v); if (Number.isFinite(n) && n > 0) out[k] = n; }
  return out;
};

@Injectable()
export class DeliveryPromiseService {
  /** Tests move time with this. */
  now: () => Date = () => new Date();
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(ApprovalsService) private readonly approvals: ApprovalsService,
    @Inject(ReportsService) private readonly reports: ReportsService,
  ) {}
  private db(orgId: string) { return tenantClient(this.prisma, orgId); }

  /** The person must be allowed to see orders and vendors (their capacity is an input). An automation acts as a person, so it is held to the same. */
  private async allowed(who: Who, ...perms: Parameters<typeof can>[1][]): Promise<Role> {
    const role = who.role ?? (who.userId ? await this.approvals.roleOf(who.orgId, who.userId) : null);
    if (!role) throw new ForbiddenException("The person this runs as is no longer on the team");
    for (const p of perms) if (!can(role, p)) throw new ForbiddenException(`This needs the "${p}" permission`);
    return role;
  }

  // =============================================================================================================== which orders

  /** Step 1: the orders a change touches. Only open orders (confirmed, in production, ready to ship) have a delivery still to promise. */
  async affected(orgId: string, q: { reason: PredictionTrigger; orderId?: string; vendorId?: string; lotStageId?: string; limit?: number }) {
    const db = this.db(orgId), take = Math.min(200, Math.max(1, q.limit ?? 50));
    let where: Prisma.OrderWhereInput = { status: { in: [...OPEN] } };
    if (q.reason === "vendor_capacity_changed") {
      if (!q.vendorId) throw new UnprocessableEntityException("A capacity change names a vendor (vendorId)");
      where = { ...where, lines: { some: { lots: { some: { status: { not: "cancelled" }, stages: { some: { vendorId: q.vendorId, status: { in: ["pending", "in_progress"] } } } } } } } };
    } else if (q.lotStageId && !q.orderId) {
      const ls = await db.lotStage.findFirst({ where: { id: q.lotStageId }, include: { lot: { include: { orderLine: true } } } } as never) as unknown as { lot: { orderLine: { orderId: string } } } | null;
      if (!ls) return { items: [], count: 0 };
      where = { ...where, id: ls.lot.orderLine.orderId };
    } else if (q.orderId) where = { ...where, id: q.orderId };
    else throw new UnprocessableEntityException("Say which order, vendor or lot stage changed");
    const rows = await db.order.findMany({ where, orderBy: { createdAt: "desc" }, take });
    const items = rows.map((o) => ({ orderId: o.id, orderCode: o.code, status: o.status, ...(o.promisedShipDate ? { promisedShipDate: ISO(o.promisedShipDate) } : {}) }));
    return { items, count: items.length };
  }

  /**
   * Steps 1 to 6 for every order a change touches: find them, predict each, store, compare, decide. One order failing does not stop the others, and a
   * failed prediction is a stored result, not an error (the answer says which orders could not be predicted and why). At most `maxOrders` orders
   * are done in one call; `truncated` says there were more, so a person (or the next event) can finish the rest.
   */
  async recalculate(who: Who, q: { reason: PredictionTrigger; orderId?: string; vendorId?: string; lotStageId?: string; eventId?: string; maxOrders?: number; idempotencyKey?: string }) {
    await this.allowed(who, "orders.read", "vendors.read");
    const max = Math.min(50, Math.max(1, q.maxOrders ?? 20));
    const found = await this.affected(who.orgId, { reason: q.reason, orderId: q.orderId, vendorId: q.vendorId, lotStageId: q.lotStageId, limit: max + 1 });
    const truncated = found.items.length > max, targets = found.items.slice(0, max);
    const items: { predictionId: string; orderId: string; orderCode: string; status: "ok" | "failed"; risk?: string; reviewNeeded: boolean; expectedDate?: string; confidentDate?: string; promisedShipDate?: string; probabilityOnTime?: number; failureKind?: string; failureMessage?: string }[] = [];
    for (const t of targets) {
      let v: PredictionView;
      try { v = await this.predict(who, t.orderId, { trigger: q.reason, eventId: q.eventId, idempotencyKey: q.idempotencyKey ? subKey(q.idempotencyKey, t.orderId) : undefined }); }
      catch (e) {
        if (e instanceof ForbiddenException) throw e;
        items.push({ predictionId: "", orderId: t.orderId, orderCode: t.orderCode, status: "failed", reviewNeeded: false, failureKind: "engine_error", failureMessage: (e instanceof Error ? e.message : "The prediction could not be made").slice(0, 300) });
        continue;
      }
      const fail = v.result.status === "failed" ? v.result.failure : null;
      items.push({
        predictionId: v.id, orderId: v.orderId, orderCode: v.orderCode, status: v.status, reviewNeeded: v.reviewNeeded,
        ...(v.risk ? { risk: v.risk } : {}), ...(v.expectedDate ? { expectedDate: v.expectedDate } : {}), ...(v.confidentDate ? { confidentDate: v.confidentDate } : {}),
        ...(v.promisedShipDate ? { promisedShipDate: v.promisedShipDate } : {}), ...(v.probabilityOnTime !== null ? { probabilityOnTime: v.probabilityOnTime } : {}),
        ...(fail ? { failureKind: fail.kind, failureMessage: fail.message.slice(0, 300) } : {}),
      });
    }
    const review = items.filter((i) => i.reviewNeeded && i.predictionId);
    return { count: items.length, truncated, failed: items.filter((i) => i.status === "failed").length, reviewCount: review.length, reviewPredictionIds: review.map((i) => i.predictionId), items };
  }

  // ================================================================================================================= predicting

  /** Steps 2 to 6: collect the inputs, ask the engine, store the answer with what it rests on, compare it with the promise. */
  async predict(who: Who, orderId: string, o: { trigger?: PredictionTrigger; eventId?: string; samples?: number; idempotencyKey?: string } = {}): Promise<PredictionView> {
    await this.allowed(who, "orders.read", "vendors.read");
    const db = this.db(who.orgId);
    if (o.idempotencyKey) { const prior = await db.deliveryPrediction.findFirst({ where: { idempotencyKey: o.idempotencyKey } }); if (prior) return this.view(prior); }
    const order = await db.order.findFirst({ where: { id: orderId } });
    if (!order) throw new NotFoundException("Order not found");
    const at = this.now(), trigger = o.trigger ?? "manual";

    let request: PredictionRequestInput | null = null, result: PredictionResult;
    if (!(OPEN as readonly string[]).includes(order.status)) {
      result = { status: "failed", contract: DPE_CONTRACT, modelVersion: dpe.MODEL_VERSION, predictedAt: at.toISOString(), asOf: ISO(at), order: { ref: order.id, code: order.code },
        failure: { kind: "invalid_input", message: `Order ${order.code} is ${order.status.replace("_", " ")}: there is no delivery left to predict.` }, assumptions: [] };
    } else {
      try {
        request = await this.gather(who.orgId, order.id, { trigger, eventId: o.eventId, samples: o.samples, at });
        result = dpe.predictDelivery(request, at);
      } catch (e) {
        result = { status: "failed", contract: DPE_CONTRACT, modelVersion: dpe.MODEL_VERSION, predictedAt: at.toISOString(), asOf: ISO(at), order: { ref: order.id, code: order.code },
          failure: { kind: e instanceof UnprocessableEntityException ? "insufficient_data" : "engine_error", message: (e instanceof Error ? e.message : "The inputs could not be collected").slice(0, 400) }, assumptions: [] };
      }
    }

    const previous = result.status === "ok" ? await this.previous(who.orgId, order.id) : null;
    const assessment = result.status === "ok" ? dpe.assess(result, previous) : null;
    const row = await this.store(who, order.id, { trigger, eventId: o.eventId, key: o.idempotencyKey, request, result, assessment });
    await audit(this.prisma, { orgId: who.orgId, actorUserId: who.userId, action: "delivery.predicted", entity: "order", entityId: order.id,
      meta: { predictionId: row.id, trigger, status: result.status, risk: assessment?.risk ?? null, reviewNeeded: !!assessment?.review.needed } });
    return this.view(row);
  }

  private async previous(orgId: string, orderId: string): Promise<dpe.PreviousPrediction | null> {
    const p = await this.db(orgId).deliveryPrediction.findFirst({ where: { orderId, status: "ok" }, orderBy: { createdAt: "desc" } });
    if (!p?.risk) return null;
    return { risk: p.risk as dpe.PreviousPrediction["risk"], expectedDate: p.expectedDate ? ISO(p.expectedDate) : null };
  }

  private async store(who: Who, orderId: string, s: { trigger: string; eventId?: string; key?: string; request: PredictionRequestInput | null; result: PredictionResult; assessment: Assessment | null }): Promise<Row> {
    const db = this.db(who.orgId), r = s.result, a = s.assessment;
    try {
      return await db.deliveryPrediction.create({ data: {
        orderId, status: r.status, trigger: s.trigger, eventId: s.eventId ?? null, idempotencyKey: s.key ?? null, requestedBy: who.userId ?? null,
        modelVersion: r.modelVersion, asOf: new Date(`${r.asOf ?? ISO(this.now())}T00:00:00Z`), predictedAt: new Date(r.predictedAt),
        requestHash: r.status === "ok" ? r.provenance.requestHash : null,
        expectedDate: a?.expectedDate ? new Date(`${a.expectedDate}T00:00:00Z`) : null, confidentDate: a?.confidentDate ? new Date(`${a.confidentDate}T00:00:00Z`) : null,
        promisedShipDate: a?.commitment.promisedShipDate ? new Date(`${a.commitment.promisedShipDate}T00:00:00Z`) : null,
        probabilityOnTime: a?.probabilityOnTime ?? null, risk: a?.risk ?? null, reviewNeeded: !!a?.review.needed, failureKind: r.status === "failed" ? r.failure.kind : null,
        input: (s.request ?? {}) as Prisma.InputJsonValue, result: r as unknown as Prisma.InputJsonValue, assessment: (a ?? Prisma.JsonNull) as Prisma.InputJsonValue,
      } as never });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" && s.key) { const prior = await db.deliveryPrediction.findFirst({ where: { idempotencyKey: s.key } }); if (prior) return prior; }
      throw e;
    }
  }

  private async view(row: Row): Promise<PredictionView> {
    const order = await this.db(row.orgId).order.findFirst({ where: { id: row.orderId }, select: { code: true } });
    return {
      id: row.id, orderId: row.orderId, orderCode: order?.code ?? "", status: row.status as "ok" | "failed", trigger: row.trigger, eventId: row.eventId, asOf: ISO(row.asOf), predictedAt: row.predictedAt.toISOString(), modelVersion: row.modelVersion,
      expectedDate: row.expectedDate ? ISO(row.expectedDate) : null, confidentDate: row.confidentDate ? ISO(row.confidentDate) : null, promisedShipDate: row.promisedShipDate ? ISO(row.promisedShipDate) : null,
      probabilityOnTime: row.probabilityOnTime === null ? null : Number(row.probabilityOnTime), risk: row.risk, reviewNeeded: row.reviewNeeded, failureKind: row.failureKind,
      result: row.result as unknown as PredictionResult, assessment: (row.assessment as unknown as Assessment | null) ?? null,
    };
  }

  async list(who: Who, orderId: string, limit = 20) {
    await this.allowed(who, "orders.read");
    const rows = await this.db(who.orgId).deliveryPrediction.findMany({ where: { orderId }, orderBy: { createdAt: "desc" }, take: Math.min(100, Math.max(1, limit)) });
    return { items: await Promise.all(rows.map((r) => this.view(r))) };
  }
  async get(who: Who, id: string): Promise<PredictionView> {
    await this.allowed(who, "orders.read");
    const row = await this.db(who.orgId).deliveryPrediction.findFirst({ where: { id } });
    if (!row) throw new NotFoundException("Prediction not found");
    return this.view(row);
  }

  // ============================================================================================================== collecting inputs

  /**
   * Builds the engine request from this company's stored records. Everything is read through the tenant client. What could not be measured
   * is not invented: it is left out and noted, and the engine says so in its assumptions.
   */
  async gather(orgId: string, orderId: string, o: { trigger: PredictionTrigger; eventId?: string; samples?: number; at: Date }): Promise<PredictionRequestInput> {
    const db = this.db(orgId), asOf = ISO(o.at), notes: { code: string; severity: "info" | "warning"; message: string }[] = [];
    const include = { lines: { include: { stages: { orderBy: { seq: "asc" } }, lots: { include: { stages: true } } }, orderBy: { createdAt: "asc" } } } as const;
    const target = await db.order.findFirst({ where: { id: orderId }, include } as never) as unknown as OrderRow | null;
    if (!target) throw new NotFoundException("Order not found");
    const recentSince = new Date(o.at.getTime() - BOOKING_WINDOW_DAYS * DAY);
    const others = await db.order.findMany({ where: { id: { not: orderId }, OR: [{ status: { in: [...OPEN] } }, { createdAt: { gte: recentSince }, status: { notIn: ["draft", "cancelled"] } }] }, include, orderBy: { createdAt: "desc" }, take: 600 } as never) as unknown as OrderRow[];
    // Capacity is a vendor input: legal name and phone are never selected.
    const vendors = await db.vendor.findMany({ select: { id: true, capacityPerDay: true, workshopKey: true } } as never) as unknown as { id: string; capacityPerDay: unknown; workshopKey: string | null }[];
    const sections = await db.section.findMany({ select: { id: true, capacityPerDay: true } } as never) as unknown as { id: string; capacityPerDay: unknown }[];
    const decl = new Map<string, Cap>([...vendors.map((v) => [v.id, capOf(v.capacityPerDay)] as const), ...sections.map((s) => [s.id, capOf(s.capacityPerDay)] as const)]);
    const kindOf = new Map<string, "vendor" | "section">([...vendors.map((v) => [v.id, "vendor"] as const), ...sections.map((s) => [s.id, "section"] as const)]);
    const keyOf = new Map(vendors.filter((v) => v.workshopKey).map((v) => [v.id, v.workshopKey!]));

    // ---- workshops used: declared capacity, falling back to the template's planned rate ---------------------------------------------------
    const shops = new Map<string, { ref: string; kind: "vendor" | "section" | "unassigned"; capacity: Cap }>();
    const fromTemplate = new Set<string>();
    const shop = (ref: string, kind: "vendor" | "section" | "unassigned") => shops.get(ref) ?? shops.set(ref, { ref, kind, capacity: {} }).get(ref)!;

    /** The chain of a line: stages in order, each at the workshop with the most pieces still to do (or the one that did it), and how many pieces are done. */
    const chain = (order: OrderRow, line: LineRow, forScope: boolean) => {
      const out: { code: string; workshopRef: string; completedQty: number }[] = [];
      for (const st of line.stages) {
        if (!PRODUCTION_TYPES.has(st.type)) continue;
        const lots = line.lots.filter((l) => l.status !== "cancelled");
        const done = lots.reduce((n, l) => { const ls = l.stages.find((x) => x.orderStageId === st.id); return n + (ls ? (ls.status === "skipped" ? l.quantity : Math.min(ls.qtyDone, l.quantity)) : 0); }, 0);
        const tally = new Map<string, number>();
        for (const l of lots) { const ls = l.stages.find((x) => x.orderStageId === st.id); const ref = ls?.vendorId ?? ls?.sectionId; if (ls && ref && ls.status !== "skipped") tally.set(ref, (tally.get(ref) ?? 0) + Math.max(0, l.quantity - (ls.status === "done" ? l.quantity : ls.qtyDone)) + 1e-6); }
        const ref = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
        const planned = st.plannedRatePerDay ? Number(st.plannedRatePerDay) : 0;
        if (!ref) {
          if (!forScope) continue;                                               // a competitor stage nobody is doing yet competes with nobody
          const w = shop(`unassigned:${order.id}:${st.code}`, "unassigned");
          if (planned > 0) w.capacity[st.code] = planned;
          out.push({ code: st.code, workshopRef: w.ref, completedQty: Math.min(done, line.quantity) });
          continue;
        }
        const w = shop(ref, kindOf.get(ref) ?? "vendor");
        const own = decl.get(ref)?.[st.code];
        if (own) w.capacity[st.code] = own;
        else if (planned > 0 && !w.capacity[st.code]) { w.capacity[st.code] = planned; fromTemplate.add(`${st.code}`); }
        out.push({ code: st.code, workshopRef: ref, completedQty: Math.min(done, line.quantity) });
      }
      return out;
    };
    const skippedTypes = target.lines.some((l) => l.stages.some((s) => !PRODUCTION_TYPES.has(s.type)));
    if (skippedTypes) notes.push({ code: "stage_types_skipped", severity: "info", message: "Quality checkpoints, transfers and shipment steps are not modelled as production stages." });

    const lines = target.lines.map((l) => ({ ref: l.id, quantity: l.quantity, stages: chain(target, l, true) })).filter((l) => l.stages.length);
    if (!lines.length) throw new UnprocessableEntityException(`Order ${target.code} has no production stages to predict (no lines with process or packing stages).`);

    const own = others.filter((x) => (OPEN as readonly string[]).includes(x.status)).flatMap((x) => x.lines.map((l, i) => ({ order: x, line: l, i }))).slice(0, 300)
      .map(({ order, line, i }) => {
        const first = line.lots.flatMap((l) => l.stages).map((s) => s as unknown as { startedAt?: Date | null }).find((s) => s.startedAt)?.startedAt;
        return { ref: `${order.id}#${i}`, quantity: line.quantity, startDate: first ? ISO(first) : null, stages: chain(order, line, false) };
      }).filter((x) => x.stages.length);

    const placed: dpe.PlacedLine[] = others.filter((x) => x.createdAt >= recentSince).flatMap((x) => x.lines.map((l) => ({ bookedOn: ISO(x.createdAt), quantity: l.quantity, stages: chain(x, l, false).map((s) => ({ code: s.code, workshopRef: s.workshopRef })) })));
    const background = dpe.backgroundFromHistory(placed, asOf, BOOKING_WINDOW_DAYS);
    if (fromTemplate.size) notes.push({ code: "capacity_from_template", severity: "warning", message: `No daily capacity is recorded for stage(s) ${[...fromTemplate].sort().map((c) => `"${c}"`).join(", ")} at the workshop that does them: the order template's planned rate is used instead.` });

    // ---- how fast each workshop really runs: from completed busy periods ----------------------------------------------------------------
    const learned = await this.learnSpeeds(orgId, o.at, shops);

    // ---- other companies' queue at shared workshops: publish ours, read the totals of the others ---------------------------------------------
    const myKeys = [...new Set([...shops.keys()].map((r) => keyOf.get(r)).filter((k): k is string => !!k))];
    let shared: { workshopRef: string; stage: string; orders: number; pieces: number; exporters: number }[] = [], withheld = 0;
    if (myKeys.length) {
      await this.publishLoad(orgId, asOf, others.concat([target]), keyOf);
      const g = await this.sharedLoad(orgId, myKeys, asOf);
      const released = dpe.releaseSharedLoad(g.rows.flatMap((r) => [...shops.keys()].filter((ref) => keyOf.get(ref) === r.workshop_key).map((ref) => ({ workshopRef: ref, stage: r.stage_code, orders: r.orders, pieces: Number(r.pieces), exporters: r.exporters }))));
      shared = released.released; withheld = released.withheld;
    }

    const workshops = [...shops.values()].filter((w) => Object.keys(w.capacity).length || w.kind !== "unassigned").slice(0, 100).map((w) => ({
      ref: w.ref, kind: w.kind, capacity: w.capacity, speed: learned.speed.get(w.ref) ?? {}, speedDays: learned.days.get(w.ref) ?? {}, shared: keyOf.has(w.ref),
    }));

    return {
      asOf, trigger: { kind: o.trigger, ...(o.eventId ? { eventId: o.eventId } : {}) },
      scope: { orderRef: target.id, orderCode: target.code, startDate: null, promisedShipDate: target.promisedShipDate ? ISO(target.promisedShipDate) : null, requestedShipDate: target.requestedShipDate ? ISO(target.requestedShipDate) : null, lines },
      workshops, workload: { own, shared, sharedWithheld: withheld, ...(background ? { background } : {}) }, notes,
      options: { samples: o.samples ?? 400, horizonDays: 240, shipLagDays: 0, holidays: [], levels: [0.5, 0.85, 0.95] },
    } as PredictionRequestInput;
  }

  /**
   * Learns each workshop's real speed from finished work, with the engine's own learner (`dpe.learn`). The record holds when each lot stage
   * started and finished and how many pieces it passed, not daily taps, so: the lot stages of one workshop and stage that overlap in time are
   * merged into one busy period; pieces passed divided by working days in the period, over the declared capacity, is that period's speed factor
   * (the workshop was busy throughout, so it is a saturated reading). One reading per busy period. Periods still running are left out.
   */
  private async learnSpeeds(orgId: string, at: Date, shops: Map<string, { ref: string; kind: string; capacity: Cap }>) {
    const speed = new Map<string, Record<string, { mu: number; sigma: number }>>(), days = new Map<string, Record<string, number>>();
    const since = new Date(at.getTime() - LEARN_WINDOW_DAYS * DAY);
    const refs = [...shops.values()].filter((w) => w.kind !== "unassigned").map((w) => w.ref);
    if (!refs.length) return { speed, days };
    const done = await this.db(orgId).lotStage.findMany({
      where: { status: "done", startedAt: { not: null }, completedAt: { gte: since }, OR: [{ vendorId: { in: refs } }, { sectionId: { in: refs } }] },
      include: { orderStage: { select: { code: true } } },
    } as never) as unknown as { vendorId: string | null; sectionId: string | null; startedAt: Date; completedAt: Date; qtyDone: number; orderStage: { code: string } }[];
    const cal = { origin: shiftDay(ISO(since), -7) };
    const runs = new Map<string, { s: number; e: number; qty: number }[]>();
    for (const r of done) {
      const ref = r.vendorId ?? r.sectionId!; const w = shops.get(ref); if (!w || !(w.capacity[r.orderStage.code]! > 0) || r.qtyDone <= 0) continue;
      const key = `${ref}\u0000${r.orderStage.code}`;
      (runs.get(key) ?? runs.set(key, []).get(key)!).push({ s: dpe.dayOf(cal, ISO(r.startedAt)), e: Math.max(dpe.dayOf(cal, ISO(r.completedAt)), dpe.dayOf(cal, ISO(r.startedAt))), qty: r.qtyDone });
    }
    const obs: dpe.Observation[] = [];
    for (const [key, list] of runs) {
      const [ref, code] = key.split("\u0000") as [string, string];
      list.sort((a, b) => a.s - b.s);
      let cur: { s: number; e: number; qty: number } | null = null;
      const flush = () => { if (!cur) return; const d = cur.e - cur.s + 1; obs.push({ day: cur.e, workshopId: ref, stage: code, output: cur.qty / d, saturated: true }); const m = days.get(ref) ?? days.set(ref, {}).get(ref)!; m[code] = (m[code] ?? 0) + d; };
      for (const r of list) { if (cur && r.s <= cur.e + 1) { cur.e = Math.max(cur.e, r.e); cur.qty += r.qty; } else { flush(); cur = { ...r }; } }
      flush();
    }
    if (!obs.length) return { speed, days };
    const model: dpe.Workshop[] = [...shops.values()].filter((w) => w.kind !== "unassigned").map((w) => ({ id: w.ref, capacity: w.capacity, speed: {}, dailySigma: 0.3, downProb: 0.05 }));
    for (const w of dpe.learn(model, obs, { priorDaily: 0.3, minDays: 1 })) {
      const d = days.get(w.id); if (!d) continue;
      speed.set(w.id, Object.fromEntries(Object.keys(d).map((code) => [code, { mu: w.speed[code]!.mu, sigma: Math.max(0.08, w.speed[code]!.sigma) }])));
    }
    return { speed, days };
  }

  /** Writes this company's own waiting work at shared workshops as two numbers per workshop stage (and zero where it had some before), replacing today's rows. */
  private async publishLoad(orgId: string, asOf: string, orders: OrderRow[], keyOf: Map<string, string>) {
    const tally = new Map<string, { orders: Set<string>; pieces: number }>();
    for (const order of orders) {
      if (!(OPEN as readonly string[]).includes(order.status)) continue;
      for (const line of order.lines) {
        const code = new Map(line.stages.map((s) => [s.id, s.code]));
        for (const lot of line.lots) {
          if (lot.status === "cancelled") continue;
          for (const ls of lot.stages) {
            const key = ls.vendorId ? keyOf.get(ls.vendorId) : undefined, c = code.get(ls.orderStageId);
            if (!key || !c || (ls.status !== "pending" && ls.status !== "in_progress")) continue;
            const t = tally.get(`${key}\u0000${c}`) ?? tally.set(`${key}\u0000${c}`, { orders: new Set(), pieces: 0 }).get(`${key}\u0000${c}`)!;
            t.orders.add(order.id); t.pieces += Math.max(0, lot.quantity - ls.qtyDone);
          }
        }
      }
    }
    const keys = [...new Set(keyOf.values())], date = new Date(`${asOf}T00:00:00Z`), since = new Date(`${shiftDay(asOf, -SHARED_FRESH_DAYS)}T00:00:00Z`);
    const db = this.db(orgId);
    const earlier = await db.workshopLoadSnapshot.findMany({ where: { workshopKey: { in: keys }, asOf: { gte: since } }, select: { workshopKey: true, stageCode: true } } as never) as unknown as { workshopKey: string; stageCode: string }[];
    const rows = new Map<string, { workshopKey: string; stageCode: string; orders: number; pieces: number }>();
    for (const e of earlier) rows.set(`${e.workshopKey}\u0000${e.stageCode}`, { workshopKey: e.workshopKey, stageCode: e.stageCode, orders: 0, pieces: 0 });
    for (const [k, t] of tally) { const [workshopKey, stageCode] = k.split("\u0000") as [string, string]; rows.set(k, { workshopKey, stageCode, orders: t.orders.size, pieces: t.pieces }); }
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`;
      await tx.workshopLoadSnapshot.deleteMany({ where: { orgId, workshopKey: { in: keys }, asOf: date } });
      if (rows.size) await tx.workshopLoadSnapshot.createMany({ data: [...rows.values()].map((r) => ({ orgId, asOf: date, ...r })) });
    });
  }

  /** Totals over the OTHER companies at these workshops, from the database function that refuses to answer when too few stand behind a total. */
  private async sharedLoad(orgId: string, keys: string[], asOf: string) {
    const since = shiftDay(asOf, -SHARED_FRESH_DAYS);
    const rows = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`;
      return tx.$queryRaw<{ workshop_key: string; stage_code: string; orders: number; pieces: bigint; exporters: number }[]>`SELECT * FROM shared_workshop_load(${orgId}::uuid, ${keys}::text[], ${since}::date, ${SHARED_LOAD_MIN_EXPORTERS})`;
    });
    return { rows };
  }

  // =========================================================================================================== review and the buyer

  /**
   * Step 7: ask staff. Drafts the buyer update (a report waiting for approval, worded from placeholders, checked by the report validator) and
   * opens an approval for the order. Nothing reaches the buyer: the report stays pending until `publishUpdate` finds the approval approved.
   */
  async requestReview(who: Who, predictionId: string, o: { expiresInHours?: number; idempotencyKey?: string; sourceRef?: string; source?: "user" | "workflow" } = {}) {
    await this.allowed(who, "orders.read", "approvals.request");
    const db = this.db(who.orgId);
    const p = await db.deliveryPrediction.findFirst({ where: { id: predictionId } });
    if (!p) throw new NotFoundException("Prediction not found");
    if (p.status !== "ok") throw new ConflictException("That prediction failed, so there is nothing to review");
    const result = p.result as unknown as PredictionOk, a = p.assessment as unknown as Assessment;
    if (!a.review.needed) throw new ConflictException(a.review.heldBack ?? "This prediction needs no review");
    if (o.idempotencyKey) { const prior = await db.approvalRequest.findFirst({ where: { idempotencyKey: subKey(o.idempotencyKey, p.id) } }); if (prior) return { approvalId: prior.id, reportId: (prior.payload as { reportId?: string | null }).reportId ?? null, alreadyOpen: false, status: prior.status }; }
    const open = await db.approvalRequest.findFirst({ where: { kind: "delivery_date_change", entityType: "order", entityId: p.orderId, status: { in: ["pending", "changes_requested"] } } });
    if (open) return { approvalId: open.id, reportId: (open.payload as { reportId?: string | null }).reportId ?? null, alreadyOpen: true, status: open.status };

    const order = await db.order.findFirst({ where: { id: p.orderId } });
    if (!order) throw new NotFoundException("Order not found");
    const estimate = dpe.buyerEstimate(result, a);
    let reportId: string | null = null;
    if (estimate) {
      const u = dpe.buyerUpdate(estimate);
      if (u.errors.length) throw new UnprocessableEntityException(`The buyer message did not pass the report checks: ${u.errors[0]}`);
      const trigger = REPORT_TRIGGER(p.id);
      const existing = await db.report.findFirst({ where: { customerId: order.customerId, trigger, status: "pending_approval" } });
      reportId = existing?.id ?? (await db.report.create({ data: { customerId: order.customerId, kind: "delay", trigger, template: u.template, facts: u.facts, status: "pending_approval" } as never })).id;
    }
    try {
      const pct = a.probabilityOnTime === null ? null : Math.round(a.probabilityOnTime * 100);
      const r = await this.approvals.create({ ...who, role: who.role ?? (await this.approvals.roleOf(who.orgId, who.userId!)) }, {
        kind: "delivery_date_change", entityType: "order", entityId: p.orderId,
        action: reportId ? `Tell the buyer the updated delivery estimate for order ${order.code}` : `Review the delivery outlook for order ${order.code}`,
        title: `Delivery outlook: ${a.risk.replace("_", " ")}`.slice(0, 120),
        summary: `${a.review.reasons.map((x) => x.message).join(" ")}${pct === null ? "" : ` Chance of making the promised date: ${pct}%.`}`.slice(0, 1000),
        payload: { predictionId: p.id, reportId, risk: a.risk, expectedDate: a.expectedDate, confidentDate: a.confidentDate, promisedShipDate: a.commitment.promisedShipDate, reasons: a.review.reasons.map((x) => x.code) },
        evidence: [{ kind: "record", label: "Prediction", ref: p.id }, ...(reportId ? [{ kind: "record" as const, label: "Draft buyer message", ref: reportId }] : [])],
        assigneeRole: "manager", expiresInHours: o.expiresInHours ?? 72, onExpiry: "expire", idempotencyKey: o.idempotencyKey ? subKey(o.idempotencyKey, p.id) : undefined,
      } as never, { source: o.source ?? "workflow", sourceRef: o.sourceRef ?? "delivery-promise" });
      await audit(this.prisma, { orgId: who.orgId, actorUserId: who.userId, action: "delivery.review_requested", entity: "order", entityId: p.orderId, meta: { predictionId: p.id, approvalId: r.id, reportId } });
      return { approvalId: r.id, reportId, alreadyOpen: false, status: r.status };
    } catch (e) {
      if (reportId) await this.reports.reject(who.orgId, reportId, "Superseded: the review could not be requested").catch(() => undefined);
      if (e instanceof ConflictException) {
        const now = await db.approvalRequest.findFirst({ where: { kind: "delivery_date_change", entityType: "order", entityId: p.orderId, status: { in: ["pending", "changes_requested"] } } });
        if (now) return { approvalId: now.id, reportId: (now.payload as { reportId?: string | null }).reportId ?? null, alreadyOpen: true, status: now.status };
      }
      throw e;
    }
  }

  /**
   * Step 8: release the buyer update, and only if every gate holds. The approval must be approved (not pending, rejected, sent back, expired or
   * cancelled), by a person who may approve buyer messages, about this prediction and this draft, and no newer prediction may have changed the
   * outlook since. Then the draft is approved through the report service, which queues the messages the buyer's channels allow.
   */
  async publishUpdate(who: Who, approvalId: string) {
    await this.allowed(who, "reports.approve");
    const status = await this.approvals.status(who.orgId, approvalId);
    if (!status) throw new NotFoundException("Approval not found");
    const db = this.db(who.orgId);
    const ap = await db.approvalRequest.findFirst({ where: { id: approvalId } });
    if (!ap) throw new NotFoundException("Approval not found");
    if (ap.kind !== "delivery_date_change" || ap.entityType !== "order") throw new UnprocessableEntityException("That approval is not about a delivery update");
    if (ap.status !== "approved") throw new ConflictException(`This approval is ${ap.status.replace("_", " ")}, not approved. Nothing was sent to the buyer.`);
    const decider = ap.decidedBy ? await this.approvals.roleOf(who.orgId, ap.decidedBy) : null;
    if (!decider || !can(decider, "reports.approve")) throw new ForbiddenException("The person who approved this may not approve messages to buyers. Nothing was sent.");
    const pl = ap.payload as { predictionId?: string; reportId?: string | null; risk?: string; expectedDate?: string | null };
    if (!pl.predictionId) throw new UnprocessableEntityException("This approval does not name a prediction");
    if (!pl.reportId) throw new ConflictException("There is no buyer message to send for this approval (the outlook had no date to tell the buyer).");
    const p = await db.deliveryPrediction.findFirst({ where: { id: pl.predictionId, orderId: ap.entityId } });
    if (!p) throw new NotFoundException("Prediction not found for this order");
    const order = await db.order.findFirst({ where: { id: ap.entityId } });
    const report = await db.report.findFirst({ where: { id: pl.reportId } });
    if (!order || !report || report.customerId !== order.customerId || report.trigger !== REPORT_TRIGGER(p.id)) throw new UnprocessableEntityException("The draft buyer message does not belong to this approval");
    // A newer answer that changes the outlook means what was approved is out of date.
    const newer = await db.deliveryPrediction.findFirst({ where: { orderId: p.orderId, status: "ok", createdAt: { gt: p.createdAt } }, orderBy: { createdAt: "desc" } });
    if (newer) {
      const moved = newer.expectedDate && p.expectedDate ? Math.abs(Math.round((newer.expectedDate.getTime() - p.expectedDate.getTime()) / DAY)) : 0;
      if (newer.risk !== p.risk || moved >= 2) throw new ConflictException("A newer prediction changes the outlook since this was approved. Nothing was sent: review the new one.");
    }
    if (report.status === "rejected") throw new ConflictException("The draft buyer message was rejected. Nothing was sent.");
    const sent = await this.reports.approve(who.orgId, ap.decidedBy, report.id);
    await audit(this.prisma, { orgId: who.orgId, actorUserId: who.userId, action: "delivery.update_published", entity: "order", entityId: p.orderId, meta: { predictionId: p.id, approvalId, reportId: report.id, replay: sent.replay } });
    return { published: true, replay: sent.replay, reportId: report.id, approvalId, deliveries: sent.deliveries.map((d) => ({ channel: d.channel, status: d.status })) };
  }
}
