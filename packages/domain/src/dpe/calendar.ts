/**
 * Working days. The engine counts in *working-day numbers* (day 1 is the first working day of the world);
 * this maps those numbers to real dates and back. Sundays are off; holidays (Eid and so on) are listed.
 */
export interface Calendar {
  /** ISO date of working day 1. */
  origin: string;
  holidays?: ReadonlySet<string>;
}

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
const off = (cal: Calendar, d: string) => new Date(ms(d)).getUTCDay() === 0 || !!cal.holidays?.has(d);

/** Date of working day `n` (n >= 1). Day 1 is the first working day on or after `origin`. */
export function dateOf(cal: Calendar, n: number): string {
  let t = ms(cal.origin), left = Math.max(1, Math.floor(n));
  for (;;) { const d = iso(t); if (!off(cal, d) && --left === 0) return d; t += DAY; }
}

/** Working-day number of a date: how many working days from the origin up to and including it (0 or less before the origin). */
export function dayOf(cal: Calendar, date: string): number {
  const a = ms(cal.origin), b = ms(date);
  if (b < a) { let n = 0; for (let t = b; t < a; t += DAY) if (!off(cal, iso(t))) n--; return n; }
  let n = 0;
  for (let t = a; t <= b; t += DAY) if (!off(cal, iso(t))) n++;
  return n;
}
