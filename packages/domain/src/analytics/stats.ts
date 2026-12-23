/**
 * The formulas behind the analytics (docs/ANALYTICS.md). Pure: no I/O, no clock. The SQL in the API computes the same things set-wise
 * over stored records; these functions are the specification the SQL is tested against, and they do the final arithmetic on rolled-up counts.
 */

/** numerator / denominator, or null when there is nothing to divide by (an empty period is not "0%"). */
export const rate = (num: number, den: number): number | null => (den > 0 ? num / den : null);
export const mean = (xs: readonly number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Linear interpolation between the closest ranks: the same definition as SQL percentile_cont. */
export function percentile(xs: readonly number[], p: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), r = (s.length - 1) * Math.min(1, Math.max(0, p)), lo = Math.floor(r), hi = Math.ceil(r);
  return s[lo]! + (s[hi]! - s[lo]!) * (r - lo);
}
export const median = (xs: readonly number[]) => percentile(xs, 0.5);

// ------------------------------------------------------------------------------------------------ histograms

/** Quarter-octave buckets: the upper edge is 2^(1/4) (19%) above the lower, so an estimate is within that of the truth. */
export const BUCKETS_PER_OCTAVE = 4;
export const bucketOf = (v: number) => Math.floor(Math.log2(Math.max(v, 1)) * BUCKETS_PER_OCTAVE);
export const bucketLow = (b: number) => 2 ** (b / BUCKETS_PER_OCTAVE);
export type Histogram = Record<string, number>;
export const histogram = (xs: readonly number[]): Histogram => { const h: Histogram = {}; for (const x of xs) { const k = String(bucketOf(x)); h[k] = (h[k] ?? 0) + 1; } return h; };
export function mergeHistograms(hs: readonly (Histogram | null | undefined)[]): Histogram {
  const out: Histogram = {};
  for (const h of hs) if (h) for (const [k, c] of Object.entries(h)) out[k] = (out[k] ?? 0) + Number(c);
  return out;
}
/**
 * The p-quantile read off a merged histogram, interpolating geometrically inside the bucket that holds it. An estimate: it is within one bucket
 * width (about 19% of the value) of the exact quantile, and exact for a histogram of a single value up to that bound.
 */
export function histogramQuantile(h: Histogram, p: number): number | null {
  const ks = Object.keys(h).map(Number).sort((a, b) => a - b), total = ks.reduce((n, k) => n + Number(h[String(k)]), 0);
  if (!total) return null;
  const target = Math.min(1, Math.max(0, p)) * total;
  let seen = 0;
  for (const k of ks) {
    const c = Number(h[String(k)]);
    if (seen + c >= target) { const f = c ? Math.min(1, Math.max(0, (target - seen) / c)) : 0; return bucketLow(k) * 2 ** (f / BUCKETS_PER_OCTAVE); }
    seen += c;
  }
  const last = ks[ks.length - 1]!;
  return bucketLow(last + 1);
}

// ------------------------------------------------------------------------------------------------ time zones

/** The calendar day (YYYY-MM-DD) an instant falls on in a time zone. */
export function localDay(at: Date, timeZone: string): string {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at);
  const g = (t: string) => p.find((x) => x.type === t)!.value;
  return `${g("year")}-${g("month")}-${g("day")}`;
}
const offsetMs = (at: Date, timeZone: string) => {
  const p = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(at);
  const g = (t: string) => Number(p.find((x) => x.type === t)!.value);
  return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second")) - Math.floor(at.getTime() / 1000) * 1000;
};
/** The instant a local day starts in a time zone (midnight there), correct across daylight-saving changes. */
export function dayStart(day: string, timeZone: string): Date {
  const wall = Date.parse(`${day}T00:00:00Z`);
  let t = wall - offsetMs(new Date(wall), timeZone);
  t = wall - offsetMs(new Date(t), timeZone);
  return new Date(t);
}
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
/** Every day from `from` to `to`, both included. */
export function dayRange(from: string, to: string): string[] { const out: string[] = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push(d); return out; }
/** The UTC window [start, end) that covers local days from..to inclusive. */
export const periodWindow = (from: string, to: string, timeZone: string) => ({ start: dayStart(from, timeZone), end: dayStart(addDays(to, 1), timeZone) });

// ------------------------------------------------------------------------------------------------ business formulas

/**
 * Is a stage late? Expected days = quantity in / planned rate per day. Late = took more than expected + grace days.
 * Null when it cannot be judged (no planned rate, no quantity), which is different from "not late".
 */
export function stageDelay(durationDays: number, qtyIn: number, plannedRatePerDay: number | null | undefined, graceDays = 1): { expectedDays: number; delayed: boolean } | null {
  if (!plannedRatePerDay || plannedRatePerDay <= 0 || qtyIn <= 0 || !Number.isFinite(durationDays)) return null;
  const expectedDays = qtyIn / plannedRatePerDay;
  return { expectedDays, delayed: durationDays > expectedDays + graceDays };
}

export interface TimedStage { code: string; seq: number; startedAt: Date | null; completedAt: Date | null; status: "pending" | "in_progress" | "done" | "skipped" }
const hours = (a: Date, b: Date) => (b.getTime() - a.getTime()) / 3_600_000;
export const stageHours = (s: TimedStage) => (s.status === "done" && s.startedAt && s.completedAt && s.completedAt >= s.startedAt ? hours(s.startedAt, s.completedAt) : null);

/** Production cycle time of a lot: first start to last completion, once every stage is done or skipped. Null otherwise. */
export function cycleHours(stages: readonly TimedStage[]): number | null {
  if (!stages.length || stages.some((s) => s.status !== "done" && s.status !== "skipped")) return null;
  const starts = stages.filter((s) => s.status === "done" && s.startedAt).map((s) => s.startedAt!.getTime());
  const ends = stages.filter((s) => s.status === "done" && s.completedAt).map((s) => s.completedAt!.getTime());
  if (!starts.length || !ends.length) return null;
  const h = (Math.max(...ends) - Math.min(...starts)) / 3_600_000;
  return h >= 0 ? h : null;
}

/** The stage with the longest duration among at least two timed stages; ties go to the earlier stage. */
export function bottleneck(stages: readonly TimedStage[]): string | null {
  const timed = stages.map((s) => ({ s, h: stageHours(s) })).filter((x): x is { s: TimedStage; h: number } => x.h !== null);
  if (timed.length < 2) return null;
  timed.sort((a, b) => b.h - a.h || a.s.seq - b.s.seq);
  return timed[0]!.s.code;
}

export type PaymentState = "paid_on_time" | "paid_late" | "overdue" | "open" | "no_due_date";
/**
 * One milestone invoice. Paid = non-voided receipts add up to at least the amount; the paid day is the day of the receipt that reached it.
 * `today` is the current day in the company's time zone.
 */
export function paymentState(inv: { amountMinor: bigint | number; dueDate: string | null }, receipts: readonly { day: string; amountMinor: bigint | number; voided?: boolean }[], today: string): { state: PaymentState; paidOn: string | null; daysLate: number } {
  const amount = BigInt(inv.amountMinor);
  const live = receipts.filter((r) => !r.voided).sort((a, b) => a.day.localeCompare(b.day));
  let sum = BigInt(0), paidOn: string | null = null;
  for (const r of live) { sum += BigInt(r.amountMinor); if (sum >= amount) { paidOn = r.day; break; } }
  if (!inv.dueDate) return { state: "no_due_date", paidOn, daysLate: 0 };
  if (paidOn) { const late = daysBetween(inv.dueDate, paidOn); return late > 0 ? { state: "paid_late", paidOn, daysLate: late } : { state: "paid_on_time", paidOn, daysLate: 0 }; }
  return today > inv.dueDate ? { state: "overdue", paidOn: null, daysLate: daysBetween(inv.dueDate, today) } : { state: "open", paidOn: null, daysLate: 0 };
}

/** Shipped on or before the promise? Both are days in the company's time zone. Null when nothing was promised. */
export const shippedOnTime = (shippedDay: string, promised: string | null): boolean | null => (promised ? shippedDay <= promised : null);
