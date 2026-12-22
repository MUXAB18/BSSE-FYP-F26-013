/**
 * Time zones without a library. Everything the scheduler stores is an absolute instant (UTC); a person's "9 o'clock in
 * Berlin" is turned into an instant here, with the zone's own rules for summer time.
 *
 * Two awkward cases, decided once and applied everywhere:
 *  - A local time that does not exist (the hour skipped when clocks go forward) happens at the first instant after the gap:
 *    02:30 on the day clocks jump 02:00 -> 03:00 runs at 03:30. A daily job is never skipped.
 *  - A local time that happens twice (the hour repeated when clocks go back) happens once, the first time.
 */
const formats = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", weekday: "short" });
    formats.set(tz, f);
  }
  return f;
}

export function isValidTimeZone(tz: string): boolean {
  if (typeof tz !== "string" || tz.length === 0 || tz.length > 64) return false;
  try { fmt(tz); return true; } catch { return false; }
}

export interface LocalParts { year: number; month: number; day: number; hour: number; minute: number; second: number; /** 0 = Sunday */ weekday: number }
const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function toLocal(tz: string, utcMs: number): LocalParts {
  const p: Record<string, string> = {};
  for (const part of fmt(tz).formatToParts(new Date(utcMs))) p[part.type] = part.value;
  return { year: +p.year, month: +p.month, day: +p.day, hour: +p.hour % 24, minute: +p.minute, second: +p.second, weekday: WEEKDAY[p.weekday] ?? 0 };
}

/** Local clock minus UTC, in ms, at that instant. */
export function offsetMs(tz: string, utcMs: number): number {
  const l = toLocal(tz, utcMs);
  return Date.UTC(l.year, l.month - 1, l.day, l.hour, l.minute, l.second) - Math.floor(utcMs / 1000) * 1000;
}

const H = 3_600_000;
/** The instant at which the wall clock in `tz` shows this date and time. See the two rules at the top of the file. */
export function localToUtc(tz: string, year: number, month: number, day: number, hour: number, minute: number): number {
  const wall = Date.UTC(year, month - 1, day, hour, minute, 0);
  const before = offsetMs(tz, wall - 24 * H), after = offsetMs(tz, wall + 24 * H);
  const valid = [...new Set([before, after])].map((o) => wall - o).filter((utc) => offsetMs(tz, utc) === wall - utc);
  if (valid.length === 0) return wall - before;                 // inside the skipped hour: first instant after the gap
  return Math.min(...valid);                                   // repeated hour: the first time
}

export const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
export function addDays(y: number, m: number, d: number, n: number): { year: number; month: number; day: number; weekday: number } {
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate(), weekday: t.getUTCDay() };
}
/** Whole days from one calendar date to another (no time zone involved). */
export const daysBetween = (a: { year: number; month: number; day: number }, b: { year: number; month: number; day: number }) =>
  Math.round((Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / 86_400_000);

/** True when the zone changes its clock somewhere in the local calendar day (so times within it may be skipped or repeated). */
export function dayHasTransition(tz: string, y: number, m: number, d: number): boolean {
  const wall = Date.UTC(y, m - 1, d, 0, 0, 0);
  return offsetMs(tz, wall - 15 * H) !== offsetMs(tz, wall + 24 * H + 15 * H);
}
