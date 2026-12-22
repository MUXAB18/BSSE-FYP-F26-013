/**
 * Five-field cron: minute hour day-of-month month day-of-week. Supports `*`, lists (1,15), ranges (1-5), steps (*\/10, 1-30/5),
 * month names (JAN) and weekday names (MON), Sunday as 0 or 7, `?` as `*`, and @hourly @daily @weekly @monthly @yearly.
 * When both day-of-month and day-of-week are restricted, a day matches if EITHER does (standard cron behaviour).
 * Seconds and year fields, and the L / W / # extensions, are not supported and are refused with a message.
 */
export class CronError extends Error { constructor(message: string) { super(message); this.name = "CronError"; } }

export interface Cron { minutes: number[]; hours: number[]; doms: Set<number>; months: Set<number>; dows: Set<number>; domAny: boolean; dowAny: boolean; source: string }

const ALIASES: Record<string, string> = { "@hourly": "0 * * * *", "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@weekly": "0 0 * * 0", "@monthly": "0 0 1 * *", "@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *" };
const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const DAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

function field(src: string, name: string, min: number, max: number, names?: string[]): { values: number[]; any: boolean } {
  const out = new Set<number>();
  let any = false;
  const num = (s: string): number => {
    if (names) { const i = names.indexOf(s.toUpperCase()); if (i >= 0) return i + (name === "month" ? 1 : 0); }
    if (!/^\d+$/.test(s)) throw new CronError(`The ${name} field has "${s}", which is not a number${names ? " or name" : ""}`);
    return Number(s);
  };
  for (const part of src.split(",")) {
    if (part === "") throw new CronError(`The ${name} field has an empty item`);
    const [range, stepText, extra] = part.split("/");
    if (extra !== undefined) throw new CronError(`The ${name} field "${part}" has more than one "/"`);
    const step = stepText === undefined ? 1 : Number(stepText);
    if (stepText !== undefined && (!/^\d+$/.test(stepText) || step < 1)) throw new CronError(`The ${name} field has a bad step "${stepText}"`);
    let lo: number, hi: number;
    if (range === "*" || range === "?") { lo = min; hi = max; if (stepText === undefined) any = true; }
    else if (range.includes("-")) { const [a, b, c] = range.split("-"); if (c !== undefined) throw new CronError(`The ${name} field "${range}" is not a range`); lo = num(a); hi = num(b); }
    else { lo = num(range); hi = stepText === undefined ? lo : max; }
    if (lo < min || hi > max || lo > hi) throw new CronError(`The ${name} field "${part}" is outside ${min}-${max}`);
    for (let v = lo; v <= hi; v += step) out.add(name === "day of week" && v === 7 ? 0 : v);
  }
  return { values: [...out].sort((a, b) => a - b), any };
}

export function parseCron(source: string): Cron {
  if (typeof source !== "string") throw new CronError("A cron expression is text");
  const text = (ALIASES[source.trim().toLowerCase()] ?? source).trim().replace(/\s+/g, " ");
  if (text.length > 120) throw new CronError("The cron expression is too long");
  const f = text.split(" ");
  if (f.length === 6 || f.length === 7) throw new CronError("Use 5 fields (minute hour day month weekday); seconds and years are not supported");
  if (f.length !== 5) throw new CronError(`A cron expression has 5 fields, this has ${f.length}`);
  if (/[LW#]/i.test(f[2] + f[4].replace(/\b(SUN|MON|TUE|WED|THU|FRI|SAT)\b/gi, ""))) throw new CronError("The L, W and # extensions are not supported");
  const minute = field(f[0], "minute", 0, 59), hour = field(f[1], "hour", 0, 23), dom = field(f[2], "day of month", 1, 31);
  const month = field(f[3], "month", 1, 12, MONTHS), dow = field(f[4], "day of week", 0, 7, DAYS);
  return { minutes: minute.values, hours: hour.values, doms: new Set(dom.values), months: new Set(month.values), dows: new Set(dow.values), domAny: dom.any, dowAny: dow.any, source: text };
}

/** Does this calendar day match the day-of-month / month / day-of-week parts? */
export function cronDayMatches(c: Cron, month: number, day: number, weekday: number): boolean {
  if (!c.months.has(month)) return false;
  const d = c.doms.has(day), w = c.dows.has(weekday);
  if (c.domAny && c.dowAny) return true;
  if (c.domAny) return w;
  if (c.dowAny) return d;
  return d || w;
}
