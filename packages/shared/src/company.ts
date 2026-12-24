import { z } from "zod";
import { DEFAULT_ORDER_STAGES } from "./orders";

/** What is asked when a company is created, and how it shapes the account (F-ORD-01). */
export const EXPORTER_TYPES = ["sports_goods", "surgical_instruments", "leather", "garments", "other"] as const;
export type ExporterType = (typeof EXPORTER_TYPES)[number];
export const EXPORTER_TYPE_LABELS: Record<ExporterType, string> = {
  sports_goods: "Sports goods", surgical_instruments: "Surgical instruments", leather: "Leather goods", garments: "Garments and textiles", other: "Something else",
};

const qty = z.number().int().min(1).max(10_000_000).optional();
const howMany = z.number().int().min(0).max(100_000).optional();
export const companyProfileFields = { exporterType: z.enum(EXPORTER_TYPES).optional(), usualOrderQty: qty, largestOrderQty: qty, buyerCount: howMany, workshopCount: howMany };

export interface CompanyProfileDto { exporterType: ExporterType | null; usualOrderQty: number | null; largestOrderQty: number | null; buyerCount: number | null; workshopCount: number | null }

type Stage = { code: string; nameEn: string; nameUr: string; type: "process" | "qc_checkpoint" | "packing" };
const s = (code: string, nameEn: string, nameUr: string, type: Stage["type"] = "process"): Stage => ({ code, nameEn, nameUr, type });
const qc = s("qc", "Quality check", "کوالٹی چیک", "qc_checkpoint"), pack = s("pack", "Packing", "پیکنگ", "packing");
const cut = s("cut", "Cutting", "کٹنگ"), stitch = s("stitch", "Stitching", "سلائی");

/** The production steps a new order starts with, by what the company makes. */
export function orderStagesFor(type: string | null | undefined): readonly Stage[] {
  switch (type) {
    case "surgical_instruments": return [s("forge", "Forging", "فورجنگ"), s("grind", "Grinding", "گرائنڈنگ"), s("polish", "Polishing", "پالش"), qc, pack];
    case "leather": return [cut, stitch, s("finish", "Finishing", "فنشنگ"), qc, pack];
    case "garments": return [cut, stitch, s("embroider", "Printing and embroidery", "پرنٹنگ اور کڑھائی"), s("finish", "Finishing", "فنشنگ"), qc, pack];
    default: return DEFAULT_ORDER_STAGES;
  }
}
