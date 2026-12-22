import { z } from "zod";
import { cronDayMatches, CronError, parseCron, type Cron } from "./cron";
import { addDays, dayHasTransition, daysBetween, daysInMonth, isValidTimeZone, localToUtc, toLocal } from "./zone";

/**
 * When a schedule fires. One flat, validated shape (it is what the "Schedule" trigger node's config holds) that is turned into
 * a `ScheduleDefinition`, and `nextOccurrence` which answers the only question the scheduler ever asks: "what is the first
 * time after this instant?". Everything is a pure function of its inputs, so tests can walk through years of DST changes.
 */
export const SCHEDULE_KINDS = ["once", "interval", "daily", "weekly", "monthly", "cron"] as const;
export type ScheduleKindName = (typeof SCHEDULE_KINDS)[number];
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:MM, for example 09:30");
const isoInstant = z.string().datetime({ offset: true });

export const scheduleConfig = z.object({
  kind: z.enum(SCHEDULE_KINDS).default("cron"),
  /** cron */ cron: z.string().min(1).max(120).optional(),
  /** once: an exact instant (with its UTC offset) */ at: isoInstant.optional(),
  /** interval */ everyMinutes: z.number().int().min(1).max(525_600).optional(),
  /** daily, weekly, monthly: local time of day */ time: hhmm.optional(),
  /** daily: every n days */ everyDays: z.number().int().min(1).max(365).optional(),
  /** weekly: 0 = Sunday */ days: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
  /** monthly: 1-31 (a short month uses its last day) or "last" */ dayOfMonth: z.union([z.number().int().min(1).max(31), z.literal("last")]).optional(),
  timezone: z.string().min(1).max(64).default("Asia/Karachi"),
  startsAt: isoInstant.optional(), endsAt: isoInstant.optional(),
  misfire: z.enum(["SKIP", "FIRE_ONCE", "FIRE_ALL"]).default("FIRE_ONCE"),
  /** A run later than this counts as missed. */ graceMinutes: z.number().int().min(0).max(10_080).default(5),
  maxCatchUp: z.number().int().min(0).max(1000).default(10),
}).strict();
export type ScheduleConfig = z.input<typeof scheduleConfig>;

export type DbScheduleKind = "ONCE" | "INTERVAL" | "DAILY" | "WEEKLY" | "MONTHLY" | "CRON";
export interface ScheduleDefinition {
  kind: DbScheduleKind;
  spec: Record<string, unknown>;
  cron: string | null;
  timezone: string;
  startsAt: Date | null; endsAt: Date | null;
  misfire: "SKIP" | "FIRE_ONCE" | "FIRE_ALL";
  graceMs: number; maxCatchUp: number;
}

export class ScheduleError extends Error { constructor(message: string) { super(message); this.name = "ScheduleError"; } }
const need = (cond: unknown, msg: string) => { if (!cond) throw new ScheduleError(msg); };

/** Checks a config and turns it into a definition. Throws ScheduleError with a sentence a person can act on. */
export function toDefinition(input: unknown, now: Date = new Date()): ScheduleDefinition {
  const r = scheduleConfig.safeParse(input);
  if (!r.success) throw new ScheduleError(r.error.issues.map((i) => `${i.path.join(".") || "schedule"}: ${i.message}`).join("; "));
  const c = r.data;
  need(isValidTimeZone(c.timezone), `"${c.timezone}" is not a time zone name (use a name such as Asia/Karachi or Europe/Berlin)`);
  const startsAt = c.startsAt ? new Date(c.startsAt) : null, endsAt = c.endsAt ? new Date(c.endsAt) : null;
  need(!startsAt || !endsAt || endsAt > startsAt, "The end date must be after the start date");
  need(!endsAt || endsAt > now, "The end date has already passed");
  const base = { timezone: c.timezone, startsAt, endsAt, misfire: c.misfire, graceMs: c.graceMinutes * 60_000, maxCatchUp: c.maxCatchUp };
  const only = (allowed: string[]) => {
    const given = (["cron", "at", "everyMinutes", "time", "everyDays", "days", "dayOfMonth"] as const).filter((k) => c[k] !== undefined && !allowed.includes(k));
    need(given.length === 0, `A ${c.kind} schedule does not use: ${given.join(", ")}`);
  };
  let def: ScheduleDefinition;
  switch (c.kind) {
    case "cron": {
      need(c.cron, "A cron schedule needs the cron expression"); only(["cron"]);
      try { parseCron(c.cron!); } catch (e) { if (e instanceof CronError) throw new ScheduleError(e.message); throw e; }
      def = { ...base, kind: "CRON", spec: {}, cron: c.cron!.trim() }; break;
    }
    case "once": {
      need(c.at, "A one-time schedule needs the time it runs at"); only(["at"]);
      need(new Date(c.at!) > now, "That time has already passed");
      def = { ...base, kind: "ONCE", spec: { at: new Date(c.at!).toISOString() }, cron: null }; break;
    }
    case "interval": {
      need(c.everyMinutes, "An interval schedule needs everyMinutes"); only(["everyMinutes"]);
      def = { ...base, kind: "INTERVAL", spec: { everyMinutes: c.everyMinutes }, cron: null }; break;
    }
    case "daily": {
      need(c.time, "A daily schedule needs the time of day"); only(["time", "everyDays"]);
      def = { ...base, kind: "DAILY", spec: { time: c.time, everyDays: c.everyDays ?? 1 }, cron: null }; break;
    }
    case "weekly": {
      need(c.time && c.days, "A weekly schedule needs the days and the time of day"); only(["time", "days"]);
      def = { ...base, kind: "WEEKLY", spec: { time: c.time, days: [...new Set(c.days!)].sort() }, cron: null }; break;
    }
    case "monthly": {
      need(c.time && c.dayOfMonth !== undefined, "A monthly schedule needs the day of the month and the time of day"); only(["time", "dayOfMonth"]);
      def = { ...base, kind: "MONTHLY", spec: { time: c.time, dayOfMonth: c.dayOfMonth }, cron: null }; break;
    }
  }
  need(nextOccurrence(def, now.getTime(), { anchor: now }) !== null, "This schedule would never run (check the dates and the end date)");
  return def;
}

const MAX_DAYS = 366 * 8;
interface DayRule { dayOk: (year: number, month: number, day: number, weekday: number) => boolean; times: { hour: number; minute: number }[] }

/** First instant after `afterMs` on a day that passes `rule.dayOk`, at one of `rule.times` (local, in `tz`). */
function nextOnDays(tz: string, afterMs: number, limitMs: number, rule: DayRule): number | null {
  const start = toLocal(tz, afterMs);
  const first = addDays(start.year, start.month, start.day, -1);
  for (let i = 0; i < MAX_DAYS; i++) {
    const day = addDays(first.year, first.month, first.day, i);
    if (!rule.dayOk(day.year, day.month, day.day, day.weekday)) continue;
    // On a day without a clock change, local times and instants are in the same order, so we can stop at the first hit.
    const odd = dayHasTransition(tz, day.year, day.month, day.day);
    let best: number | null = null;
    for (const t of rule.times) {
      const utc = localToUtc(tz, day.year, day.month, day.day, t.hour, t.minute);
      if (utc > afterMs && (best === null || utc < best)) { best = utc; if (!odd) break; }
    }
    if (best !== null) return best <= limitMs ? best : null;
    if (Date.UTC(day.year, day.month - 1, day.day) - 2 * 86_400_000 > limitMs) return null;
  }
  return null;
}

const timeOf = (hhmmText: string) => ({ hour: +hhmmText.slice(0, 2), minute: +hhmmText.slice(3, 5) });
const FAR = 8.64e15;

/**
 * The first occurrence strictly after `afterMs`, inside the schedule's start and end dates, or null when there is none.
 * `anchor` is where an interval or "every n days" schedule counts from when it has no start date (normally its creation time).
 */
export function nextOccurrence(def: ScheduleDefinition, afterMs: number, o: { anchor: Date }): number | null {
  const from = def.startsAt ? Math.max(afterMs, def.startsAt.getTime() - 1) : afterMs;
  const limit = def.endsAt ? def.endsAt.getTime() : FAR;
  const tz = def.timezone, spec = def.spec as Record<string, unknown>;
  let r: number | null;
  switch (def.kind) {
    case "ONCE": { const at = new Date(spec.at as string).getTime(); r = at > from ? at : null; break; }
    case "INTERVAL": {
      const step = (spec.everyMinutes as number) * 60_000, anchor = (def.startsAt ?? o.anchor).getTime();
      r = from < anchor ? anchor : anchor + (Math.floor((from - anchor) / step) + 1) * step; break;
    }
    case "DAILY": {
      const every = (spec.everyDays as number) ?? 1, anchorLocal = toLocal(tz, (def.startsAt ?? o.anchor).getTime());
      r = nextOnDays(tz, from, limit, { times: [timeOf(spec.time as string)], dayOk: (y, m, d) => every === 1 || (() => { const n = daysBetween({ year: anchorLocal.year, month: anchorLocal.month, day: anchorLocal.day }, { year: y, month: m, day: d }); return n >= 0 && n % every === 0; })() });
      break;
    }
    case "WEEKLY": { const days = new Set(spec.days as number[]); r = nextOnDays(tz, from, limit, { times: [timeOf(spec.time as string)], dayOk: (_y, _m, _d, w) => days.has(w) }); break; }
    case "MONTHLY": {
      const dom = spec.dayOfMonth as number | "last";
      r = nextOnDays(tz, from, limit, { times: [timeOf(spec.time as string)], dayOk: (y, m, d) => d === (dom === "last" ? daysInMonth(y, m) : Math.min(dom, daysInMonth(y, m))) });
      break;
    }
    case "CRON": {
      const c: Cron = parseCron(def.cron!);
      r = nextOnDays(tz, from, limit, { times: c.hours.flatMap((hour) => c.minutes.map((minute) => ({ hour, minute }))), dayOk: (_y, m, d, w) => cronDayMatches(c, m, d, w) });
      break;
    }
  }
  return r !== null && r <= limit ? r : null;
}

/** Occurrences in (afterMs, upToMs], oldest first, at most `limit` of them. */
export function occurrencesBetween(def: ScheduleDefinition, afterMs: number, upToMs: number, o: { anchor: Date }, limit = 1000): { times: number[]; truncated: boolean } {
  const times: number[] = [];
  let cur = afterMs;
  for (;;) {
    const n = nextOccurrence(def, cur, o);
    if (n === null || n > upToMs) return { times, truncated: false };
    if (times.length >= limit) return { times, truncated: true };
    times.push(n); cur = n;
  }
}

/** A short plain description, for logs and (later) the dashboard. */
export function describeSchedule(def: ScheduleDefinition): string {
  const s = def.spec as Record<string, unknown>, tz = def.timezone;
  const dn = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  switch (def.kind) {
    case "ONCE": return `once at ${s.at as string}`;
    case "INTERVAL": return `every ${s.everyMinutes as number} minute(s)`;
    case "DAILY": return `${(s.everyDays as number) > 1 ? `every ${s.everyDays as number} days` : "every day"} at ${s.time as string} (${tz})`;
    case "WEEKLY": return `every ${(s.days as number[]).map((d) => dn[d]).join(", ")} at ${s.time as string} (${tz})`;
    case "MONTHLY": return `on day ${s.dayOfMonth as string | number} of every month at ${s.time as string} (${tz})`;
    case "CRON": return `cron "${def.cron}" (${tz})`;
  }
}
