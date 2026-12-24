import { z } from "zod";

/** Order creation and the order life cycle (F-ORD-01..03). Money is in minor units; quantities are whole pieces. */
export const ORDER_STATUSES = ["draft", "confirmed", "in_production", "ready_to_ship", "shipped", "closed", "on_hold", "cancelled"] as const;
export type OrderStatusValue = (typeof ORDER_STATUSES)[number];
/** F-ORD-02: only these moves are allowed. A held order goes back to where work can continue. */
export const ORDER_TRANSITIONS: Record<OrderStatusValue, readonly OrderStatusValue[]> = {
  draft: ["confirmed", "cancelled"],
  confirmed: ["in_production", "on_hold", "cancelled"],
  in_production: ["ready_to_ship", "on_hold", "cancelled"],
  ready_to_ship: ["shipped", "in_production", "on_hold", "cancelled"],
  shipped: ["closed"],
  on_hold: ["confirmed", "in_production", "cancelled"],
  closed: [],
  cancelled: [],
};
export const MAX_LOTS_PER_ORDER = 200;
export const DEFAULT_ORDER_STAGES = [
  { code: "cut", nameEn: "Cutting", nameUr: "کٹنگ", type: "process" },
  { code: "print", nameEn: "Printing", nameUr: "پرنٹنگ", type: "process" },
  { code: "stitch", nameEn: "Stitching", nameUr: "سلائی", type: "process" },
  { code: "qc", nameEn: "Quality check", nameUr: "کوالٹی چیک", type: "qc_checkpoint" },
  { code: "pack", nameEn: "Packing", nameUr: "پیکنگ", type: "packing" },
] as const;

const text = (max: number, min = 1) => z.string().trim().min(min).max(max);
const day = z.string().regex(/^\d{4}-\d\d-\d\d$/, "Use the date format YYYY-MM-DD").refine((v) => !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v), "That date does not exist");

export const createCustomerBody = z.object({ name: text(120), email: z.string().trim().email().max(200).optional() }).strict();
export const createOrderStage = z.object({ code: text(30), nameEn: text(60), nameUr: text(60).optional(), type: z.enum(["process", "qc_checkpoint", "transfer", "packing", "shipment"]).default("process") }).strict();
export const createOrderLine = z.object({
  description: text(200), sku: text(60).optional(),
  quantity: z.number().int().min(1).max(1_000_000),
  unitPriceMinor: z.number().int().min(0).max(100_000_000).default(0),
  lotSize: z.number().int().min(1).max(1_000_000),
  stages: z.array(createOrderStage).min(1).max(10).refine((s) => new Set(s.map((x) => x.code)).size === s.length, "Each stage needs its own code").optional(),
}).strict();
export const createOrderBody = z.object({
  customerId: z.string().uuid(),
  buyerPoNo: text(60),
  incoterm: z.enum(["EXW", "FOB", "CIF", "CFR", "DAP", "DDP"]).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).default("USD"),
  requestedShipDate: day.optional(),
  notes: text(1000).optional(),
  lines: z.array(createOrderLine).min(1).max(20),
}).strict().refine((o) => o.lines.reduce((n, l) => n + Math.ceil(l.quantity / l.lotSize), 0) <= MAX_LOTS_PER_ORDER, { message: `An order can have at most ${MAX_LOTS_PER_ORDER} lots. Use a larger lot size`, path: ["lines"] });
export const orderStatusBody = z.object({ status: z.enum(ORDER_STATUSES) }).strict();

export interface CustomerOption { id: string; name: string }
export interface OrderSummaryDto { id: string; code: string; buyerPoNo: string | null; status: OrderStatusValue; customerName: string; quantity: number; currency: string; totalAmountMinor: number; requestedShipDate: string | null; createdAt: string }
export type EvidenceStatus = "pending" | "approved" | "rejected" | "changes_requested" | "expired" | "cancelled";
export interface ProgressEntryDto {
  id: string; kind: string; qty: number; occurredAt: string; note: string | null; lotNo: number; stageName: string; photoFileIds: string[];
  /** Present when this entry carried photos that someone has to check. */
  verification: { approvalId: string; status: EvidenceStatus; comment: string | null } | null;
}
export interface OrderDetailDto extends OrderSummaryDto {
  incoterm: string | null; notes: string | null; nextStatuses: readonly OrderStatusValue[];
  lines: { id: string; description: string; sku: string | null; quantity: number; unitPriceMinor: number; stages: { name: string; lots: number; lotsDone: number; qtyDone: number; qtyRejected: number }[]; lots: { id: string; lotNo: number; quantity: number; qrToken: string; status: string }[] }[];
  progress: ProgressEntryDto[];
}
