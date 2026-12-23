import { z } from "zod";

/**
 * The service contract of the Delivery Promise Engine (docs/DELIVERY_PROMISE_ENGINE.md §10, ADR-041).
 *
 * One request in, one result out. The engine is the Monte Carlo simulator in `@exora/domain` (`dpe`); this file only says what
 * goes in and what comes out, so the API, the automation connector and the tests all speak the same shape. Nothing here is a
 * Prisma model: the API builds a request from stored records and stores the result as a DTO.
 *
 * Time is always dates (YYYY-MM-DD). The engine counts working days (Sundays and listed holidays off); the adapter converts.
 * Identifiers are opaque references. A workshop is named by its id in the exporter's own company, never by its real name, and a
 * workshop that other exporters also use is described to the engine only by anonymous totals (`sharedLoad`), never by who or what.
 */

export const DPE_CONTRACT = "dpe-contract/1" as const;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A date as YYYY-MM-DD");
const ref = z.string().trim().min(1).max(64);
const stage = z.string().trim().min(1).max(40);
const pieces = z.number().int().min(0).max(10_000_000);
const unit = z.number().min(0).max(1);

// =============================================================================================================== events

/**
 * Why a prediction was asked for. Each automation kind names the real event that carries it (every one of them is written by code
 * that runs today; docs/TRIGGERS.md). `manual` and `scheduled` are a person at the console and a periodic sweep.
 */
export const PREDICTION_TRIGGERS = [
  "production_delay_detected", // delivery.risk_detected (a business rule found a delivery at risk)
  "stage_completed",           // production.stage_completed
  "vendor_assigned",           // vendor.assigned
  "vendor_capacity_changed",   // vendor.capacity_changed
  "order_quantity_changed",    // order.quantity_changed
  "buyer_delivery_change",     // order.updated with requestedShipDate among the changes
  "manual", "scheduled",
] as const;
export type PredictionTrigger = (typeof PREDICTION_TRIGGERS)[number];

/** Which event topic starts which kind of prediction. The only mapping; the workflow template and the API use it. */
export const TRIGGER_EVENTS: Record<Exclude<PredictionTrigger, "manual" | "scheduled">, string> = {
  production_delay_detected: "delivery.risk_detected",
  stage_completed: "production.stage_completed",
  vendor_assigned: "vendor.assigned",
  vendor_capacity_changed: "vendor.capacity_changed",
  order_quantity_changed: "order.quantity_changed",
  buyer_delivery_change: "order.updated",
};

// ============================================================================================================== request

export const assumption = z.object({
  code: z.string().max(60), severity: z.enum(["info", "warning"]), message: z.string().max(400),
}).strict();
export type Assumption = z.infer<typeof assumption>;

/** How fast a workshop really runs a stage, as a multiple of its declared capacity: exp(mu + sigma * N(0,1)). Missing = unknown. */
export const speedModel = z.object({ mu: z.number().min(-3).max(3), sigma: z.number().min(0).max(2) }).strict();
export type SpeedModelInput = z.infer<typeof speedModel>;

/** One place work is done: a workshop (vendor), an in-house section, or a placeholder when a stage has nobody assigned yet. */
export const workshopInput = z.object({
  ref,
  kind: z.enum(["vendor", "section", "unassigned"]),
  /** Vendor capacity input: declared pieces per day, per stage code. */
  capacity: z.record(stage, z.number().positive().max(1_000_000)),
  /** Uncertainty input: what we have learned about its real speed. A stage missing here is unknown and is assumed to run at its declared capacity, widely uncertain. */
  speed: z.record(stage, speedModel).default({}),
  /** How many days of recorded work stand behind each learned speed (data coverage). */
  speedDays: z.record(stage, z.number().int().min(0).max(100_000)).default({}),
  dailySigma: z.number().min(0).max(1).optional(),
  downProb: unit.optional(),
  /** True when other exporters use this workshop too and `workload.shared` may describe their combined queue. */
  shared: z.boolean().default(false),
}).strict();
export type WorkshopInput = z.infer<typeof workshopInput>;

/** One production stage of an order, in the order the work flows, with the workshop that does it and how much is already done. */
export const stageInput = z.object({ code: stage, workshopRef: ref, completedQty: pieces }).strict();
export type StageInput = z.infer<typeof stageInput>;

/** One of the exporter's own other open orders. It competes for the same workshops (processor sharing), so it slows this one down. */
export const ownOrderInput = z.object({
  ref, quantity: z.number().int().min(1).max(10_000_000), startDate: date.nullable().default(null), stages: z.array(stageInput).min(1).max(40),
}).strict();
export type OwnOrderInput = z.infer<typeof ownOrderInput>;

/**
 * Other exporters' combined queue at a shared workshop-stage: totals only. The API fills this from the privacy gate (`dpe.releaseSharedLoad`),
 * which releases a figure only when enough different exporters stand behind it and rounds it. There is no field that could carry a name,
 * an exporter id, an order or a buyer: the schema is strict, so a request that tries is rejected.
 */
export const sharedLoadInput = z.object({
  workshopRef: ref, stage, orders: z.number().int().min(1).max(100_000), pieces: z.number().int().min(0).max(100_000_000), exporters: z.number().int().min(1).max(100_000),
}).strict();
export type SharedLoadInput = z.infer<typeof sharedLoadInput>;

/** Orders not yet booked but expected, learned from the exporter's own recent orders. Without it forecasts run optimistic. */
export const backgroundInput = z.object({
  ratePerDay: z.number().min(0).max(50),
  from: date.optional(),
  shapes: z.array(z.object({ quantity: z.number().int().min(1).max(10_000_000), stages: z.array(z.object({ code: stage, workshopRef: ref }).strict()).min(1).max(40) }).strict()).max(150),
}).strict();

/** One line of the order: a quantity of one product, with its own chain of stages. An order is ready when every line is. */
export const orderLineInput = z.object({ ref, quantity: z.number().int().min(1).max(10_000_000), stages: z.array(stageInput).min(1).max(40) }).strict();
export type OrderLineInput = z.infer<typeof orderLineInput>;

export const predictionRequest = z.object({
  contract: z.literal(DPE_CONTRACT).default(DPE_CONTRACT),
  /** The date the data is current to. Today counts as a day still to work. */
  asOf: date,
  trigger: z.object({ kind: z.enum(PREDICTION_TRIGGERS), eventId: z.string().max(120).optional() }).strict(),
  /** Order scope: the one order being predicted, its dates, and its lines with their production stages (in the order the work flows). */
  scope: z.object({
    orderRef: ref, orderCode: z.string().trim().min(1).max(40),
    startDate: date.nullable().default(null), promisedShipDate: date.nullable().default(null), requestedShipDate: date.nullable().default(null),
    lines: z.array(orderLineInput).min(1).max(20),
  }).strict(),
  /** Vendor capacity and uncertainty inputs, for every workshop the order or its competitors use. */
  workshops: z.array(workshopInput).min(1).max(100),
  /** Workload information. */
  workload: z.object({
    own: z.array(ownOrderInput).max(300).default([]),
    shared: z.array(sharedLoadInput).max(400).default([]),
    /** How many shared figures the privacy gate held back (too few exporters behind them). A count: it names nothing. */
    sharedWithheld: z.number().int().min(0).max(100_000).default(0),
    background: backgroundInput.optional(),
  }).strict().default({ own: [], shared: [], sharedWithheld: 0 }),
  /** Uncertainty information for the parts that are not per workshop. */
  uncertainty: z.object({
    /** Median working days lost handing a lot to a different workshop, and its spread (log scale). */
    handoffMedianDays: z.number().min(0).max(10).default(1), handoffSigma: z.number().min(0).max(2).default(0.4),
    /** Speed assumed for a stage nobody has measured yet. */
    coldStart: speedModel.default({ mu: 0, sigma: 0.4 }),
    /** Fewest recorded days before a learned speed is trusted over the cold start. */
    minTrustedDays: z.number().int().min(1).max(100).default(3),
  }).strict().default({ handoffMedianDays: 1, handoffSigma: 0.4, coldStart: { mu: 0, sigma: 0.4 }, minTrustedDays: 3 }),
  /** What the caller had to assume while collecting the inputs (a capacity taken from the template, say). Copied into the result's assumptions. */
  notes: z.array(assumption).max(50).default([]),
  options: z.object({
    samples: z.number().int().min(50).max(4000).default(400),
    /** Fixed so the same request always gives the same answer. Left out, it is derived from the request itself. */
    seed: z.number().int().min(0).max(2 ** 32 - 1).optional(),
    horizonDays: z.number().int().min(20).max(400).default(240),
    /** Working days between the last stage finishing and the goods leaving. */
    shipLagDays: z.number().int().min(0).max(30).default(0),
    holidays: z.array(date).max(120).default([]),
    levels: z.array(z.number().min(0.5).max(0.99)).min(1).max(8).default([0.5, 0.85, 0.95]),
  }).strict().default({ samples: 400, horizonDays: 240, shipLagDays: 0, holidays: [], levels: [0.5, 0.85, 0.95] }),
}).strict();
export type PredictionRequest = z.infer<typeof predictionRequest>;
export type PredictionRequestInput = z.input<typeof predictionRequest>;

// =============================================================================================================== result



/** What the prediction rests on. Stored with it, so every figure can be traced to its inputs. */
export const provenance = z.object({
  /** SHA-256 of the canonical request (never of the seed alone): the same request always gives the same hash. */
  requestHash: z.string().regex(/^[0-9a-f]{64}$/),
  seed: z.number().int(), samples: z.number().int(), horizonDays: z.number().int(),
  engine: z.object({ name: z.literal("exora-dpe"), version: z.string(), method: z.string() }).strict(),
  trigger: z.object({ kind: z.enum(PREDICTION_TRIGGERS), eventId: z.string().optional() }).strict(),
  /** Data coverage: how much of the answer is measured and how much is assumed. */
  coverage: z.object({
    stages: z.number().int(), stagesWithCapacity: z.number().int(), stagesMeasured: z.number().int(), stagesColdStart: z.number().int(), measuredDays: z.number().int(),
    ownOrdersCompeting: z.number().int(), sharedStagesUsed: z.number().int(), sharedStagesWithheld: z.number().int(), backgroundUsed: z.boolean(),
  }).strict(),
  /** What may have been left out of the shared figures and why, as counts only. */
  sharedLoad: z.object({ minExporters: z.number().int(), released: z.number().int(), withheld: z.number().int() }).strict(),
}).strict();
export type Provenance = z.infer<typeof provenance>;

export const predictionOk = z.object({
  status: z.literal("ok"),
  contract: z.literal(DPE_CONTRACT),
  modelVersion: z.string(),
  predictedAt: z.string(),
  asOf: date,
  order: z.object({ ref, code: z.string() }).strict(),
  /** The dates the answer is to be compared with, copied from the request. */
  commitment: z.object({ promisedShipDate: date.nullable(), requestedShipDate: date.nullable() }).strict(),
  /** When the order is ready to ship. Quantiles use working-day dates; null means beyond the horizon. */
  distribution: z.object({
    samples: z.number().int(), horizonDays: z.number().int(),
    quantiles: z.array(z.object({ level: z.number(), date: date.nullable() }).strict()),
    /** P(ready to ship by the end of that date). Always includes the promised and requested dates, so the comparison reads them exactly. */
    curve: z.array(z.object({ date, p: unit }).strict()),
    meanDate: date.nullable(),
    probabilityBeyondHorizon: unit,
  }).strict(),
  assumptions: z.array(assumption),
  provenance,
}).strict();
export type PredictionOk = z.infer<typeof predictionOk>;

export const FAILURE_KINDS = ["invalid_input", "insufficient_data", "engine_error"] as const;
export const predictionFailed = z.object({
  status: z.literal("failed"),
  contract: z.literal(DPE_CONTRACT),
  modelVersion: z.string(),
  predictedAt: z.string(),
  asOf: date.optional(),
  order: z.object({ ref: z.string().max(64), code: z.string().max(40) }).strict().optional(),
  failure: z.object({ kind: z.enum(FAILURE_KINDS), message: z.string().max(500) }).strict(),
  assumptions: z.array(assumption).default([]),
}).strict();
export type PredictionFailed = z.infer<typeof predictionFailed>;

export const predictionResult = z.discriminatedUnion("status", [predictionOk, predictionFailed]);
export type PredictionResult = z.infer<typeof predictionResult>;

// ============================================================================================ comparison and review

export const RISKS = ["on_track", "at_risk", "late", "no_commitment"] as const;
export type Risk = (typeof RISKS)[number];

/** When the answer is worth a person's time. Defaults are in docs/DELIVERY_PROMISE_ENGINE.md §10.4. */
export const reviewPolicy = z.object({
  /** On track at or above this chance of making the promised date. */
  onTrackAtLeast: z.number().min(0.5).max(0.99).default(0.85),
  /** Late below this chance. In between: at risk. */
  lateBelow: z.number().min(0.05).max(0.9).default(0.5),
  /** A move of the expected date by this many calendar days counts as news. */
  materialMoveDays: z.number().int().min(1).max(30).default(2),
  /** The "confident by" level used for the second date. */
  confidentLevel: z.number().min(0.6).max(0.99).default(0.85),
  /** Below this share of stages measured, a warning about thin data is added. */
  thinDataBelow: z.number().min(0).max(1).default(0.5),
}).strict();
export type ReviewPolicy = z.infer<typeof reviewPolicy>;

export const REVIEW_REASONS = ["promise_unlikely", "promise_at_risk", "worse_than_before", "expected_date_moved", "buyer_asked_earlier", "no_previous_prediction"] as const;
export const assessment = z.object({
  commitment: z.object({ promisedShipDate: date.nullable(), requestedShipDate: date.nullable() }).strict(),
  expectedDate: date.nullable(), confidentDate: date.nullable(),
  probabilityOnTime: unit.nullable(),
  risk: z.enum(RISKS),
  /** Calendar days the confident date is after the promised date (negative = before). */
  slipDays: z.number().int().nullable(),
  previous: z.object({ risk: z.enum(RISKS), expectedDate: date.nullable(), movedDays: z.number().int().nullable() }).strict().nullable(),
  review: z.object({
    needed: z.boolean(),
    reasons: z.array(z.object({ code: z.enum(REVIEW_REASONS), message: z.string().max(300) }).strict()),
    /** Why a review that might have been asked for was not (for example: nothing changed since the last one). */
    heldBack: z.string().max(200).nullable(),
  }).strict(),
  warnings: z.array(assumption),
}).strict();
export type Assessment = z.infer<typeof assessment>;

// =========================================================================================================== buyer view

/**
 * The only shape a buyer ever sees of a prediction (AGENTS.md rule 2). An allow-list: no workshop, no vendor (named or not), no capacity,
 * no workload, no assumption text, no probabilities. Two dates and a plain status. Parsed strictly, so an extra key is an error, not a leak.
 */
export const buyerDeliveryEstimate = z.object({
  orderCode: z.string().max(40),
  status: z.enum(["on_track", "at_risk", "late"]),
  expectedDate: date,
  confidentDate: date.nullable(),
  promisedShipDate: date.nullable(),
  asOf: date,
}).strict();
export type BuyerDeliveryEstimate = z.infer<typeof buyerDeliveryEstimate>;

// ===================================================================================================== API shapes

export const predictBody = z.object({ trigger: z.enum(PREDICTION_TRIGGERS).default("manual"), eventId: z.string().max(120).optional(), samples: z.number().int().min(50).max(4000).optional() }).strict();
export const requestReviewBody = z.object({ predictionId: z.string().uuid(), expiresInHours: z.number().int().min(1).max(720).default(72) }).strict();
export const publishUpdateBody = z.object({ approvalId: z.string().uuid() }).strict();
export const SHARED_LOAD_MIN_EXPORTERS = 3;
export const workshopKey = z.string().regex(/^[a-z0-9][a-z0-9-]{2,60}$/, "A workshop code such as sialkot-unit-17");
