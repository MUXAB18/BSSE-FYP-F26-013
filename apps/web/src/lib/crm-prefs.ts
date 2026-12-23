import type { LeadStage } from "./types";

/** Where a lead can come from. The person can change this list in Settings > CRM. */
export const DEFAULT_SOURCES = ["Trade fair", "Website", "Referral", "LinkedIn", "Marketplace"];
export interface CrmPrefs {
  /** Own names for the pipeline steps. A step with no name here keeps its standard name. */
  stageNames: Partial<Record<LeadStage, string>>;
  sources: string[];
  /** Days until the first follow-up task of a new lead. */
  followUpDays: number;
  /** A lead scores "Hot" from this many points and "Warm" from the lower one. */
  hot: number;
  warm: number;
}
export const DEFAULT_CRM: CrmPrefs = { stageNames: {}, sources: DEFAULT_SOURCES, followUpDays: 1, hot: 75, warm: 50 };

export const isCrm = (v: unknown): v is CrmPrefs => {
  const c = v as CrmPrefs | null;
  const n = (x: unknown, lo: number, hi: number) => typeof x === "number" && Number.isInteger(x) && x >= lo && x <= hi;
  return !!c && typeof c.stageNames === "object" && c.stageNames !== null && Object.values(c.stageNames).every((x) => typeof x === "string")
    && Array.isArray(c.sources) && c.sources.every((x) => typeof x === "string") && n(c.followUpDays, 0, 60) && n(c.hot, 1, 100) && n(c.warm, 1, 100) && c.warm < c.hot;
};

/** Trimmed, no blanks, no repeats (any capitals), at most `max` entries. */
export function cleanList(list: string[], max = 12): string[] {
  const seen = new Set<string>();
  return list.map((x) => x.trim().replace(/\s+/g, " ")).filter((x) => { const k = x.toLowerCase(); if (!x || seen.has(k)) return false; seen.add(k); return true; }).slice(0, max);
}
/** The source list plus any source that existing leads already use, so nothing becomes unfilterable. */
export const withUsed = (sources: string[], used: string[]) => cleanList([...sources, ...used], 40);
/** The standard name of each pipeline step, used when no own name is set. */
export const STANDARD_STAGE: Record<Exclude<LeadStage, "lost">, string> = { new: "New", contacted: "Contacted", sampling: "Sample sent", quoted: "Quoted", won: "Won" };
export const STAGE_NAME_MAX = 20;
