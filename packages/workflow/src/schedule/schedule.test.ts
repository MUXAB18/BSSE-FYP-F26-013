import { describe, expect, it } from "vitest";
import { CronError, nextOccurrence, occurrencesBetween, parseCron, ScheduleError, toDefinition, toLocal, localToUtc, isValidTimeZone, describeSchedule, type ScheduleConfig } from "./index";

const NOW = new Date("2027-01-01T00:00:00Z");
const def = (c: ScheduleConfig) => toDefinition(c, NOW);
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
const next = (c: ScheduleConfig, after: string) => iso(nextOccurrence(def(c), Date.parse(after), { anchor: NOW }));
const local = (tz: string, ms: number) => { const l = toLocal(tz, ms); return `${l.year}-${String(l.month).padStart(2, "0")}-${String(l.day).padStart(2, "0")} ${String(l.hour).padStart(2, "0")}:${String(l.minute).padStart(2, "0")}`; };

describe("time zones", () => {
  it("knows valid and invalid zone names", () => {
    expect(isValidTimeZone("Asia/Karachi")).toBe(true);
    expect(isValidTimeZone("Europe/Berlin")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
  });
  it("converts a wall-clock time to the right instant, with and without summer time", () => {
    expect(iso(localToUtc("Asia/Karachi", 2027, 6, 1, 9, 0))).toBe("2027-06-01T04:00:00.000Z");
    expect(iso(localToUtc("Europe/Berlin", 2027, 1, 15, 9, 0))).toBe("2027-01-15T08:00:00.000Z");   // CET, +1
    expect(iso(localToUtc("Europe/Berlin", 2027, 7, 15, 9, 0))).toBe("2027-07-15T07:00:00.000Z");   // CEST, +2
    expect(iso(localToUtc("America/New_York", 2027, 1, 15, 9, 0))).toBe("2027-01-15T14:00:00.000Z");
    expect(iso(localToUtc("America/New_York", 2027, 7, 15, 9, 0))).toBe("2027-07-15T13:00:00.000Z");
  });
  it("a time in the skipped hour happens right after the gap; a repeated time happens once, the first time", () => {
    expect(iso(localToUtc("Europe/Berlin", 2027, 3, 28, 2, 30))).toBe("2027-03-28T01:30:00.000Z");   // 03:30 CEST
    expect(iso(localToUtc("America/New_York", 2027, 3, 14, 2, 30))).toBe("2027-03-14T07:30:00.000Z"); // 03:30 EDT
    expect(iso(localToUtc("Europe/Berlin", 2027, 10, 31, 2, 30))).toBe("2027-10-31T00:30:00.000Z");   // the first 02:30, still CEST
    expect(iso(localToUtc("America/New_York", 2027, 11, 7, 1, 30))).toBe("2027-11-07T05:30:00.000Z"); // the first 01:30, still EDT
  });
  it("round-trips ordinary wall-clock times in several zones", () => {
    for (const tz of ["Asia/Karachi", "Europe/Berlin", "America/New_York", "Australia/Sydney", "Asia/Kolkata", "Pacific/Auckland"]) {
      for (let day = 0; day < 400; day += 7) {
        const utc = Date.UTC(2027, 0, 1 + day, 10, 0, 0);
        const l = toLocal(tz, utc);
        if (l.hour === 0 && l.minute === 0) continue;
        expect(localToUtc(tz, l.year, l.month, l.day, l.hour, l.minute), `${tz} day ${day}`).toBe(utc);
      }
    }
  });
});

describe("cron", () => {
  it("parses the usual forms", () => {
    const c = parseCron("*/15 9-17 * * MON-FRI");
    expect(c.minutes).toEqual([0, 15, 30, 45]);
    expect(c.hours).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect([...c.dows]).toEqual([1, 2, 3, 4, 5]);
    expect(parseCron("0 0 * * 7").dows.has(0)).toBe(true);
    expect(parseCron("@daily").hours).toEqual([0]);
    expect(parseCron("0 8 1,15 JAN,JUL *").months.size).toBe(2);
  });
  it.each(["61 * * * *", "* * * *", "* * * * * *", "0 0 L * *", "0 24 * * *", "*/0 * * * *", "a b c d e", "0 0 * 13 *", "5-1 * * * *", "1//2 * * * *", ""])("refuses %j", (bad) => {
    expect(() => parseCron(bad)).toThrow(CronError);
  });
  it("finds the next time for ordinary expressions", () => {
    const tz = "Asia/Karachi";
    expect(next({ kind: "cron", cron: "*/15 * * * *", timezone: tz }, "2027-01-01T00:07:00Z")).toBe("2027-01-01T00:15:00.000Z");
    expect(next({ kind: "cron", cron: "0 9 * * MON-FRI", timezone: tz }, "2027-01-01T04:00:00Z")).toBe("2027-01-04T04:00:00.000Z");   // Fri 09:00 PKT has just passed: next is Monday
    expect(next({ kind: "cron", cron: "0 0 1 * *", timezone: tz }, "2027-01-01T00:00:00Z")).toBe("2027-01-31T19:00:00.000Z");      // 1 Feb 00:00 PKT
    expect(next({ kind: "cron", cron: "30 23 31 12 *", timezone: tz }, "2027-01-01T00:00:00Z")).toBe("2027-12-31T18:30:00.000Z");
  });
  it("day-of-month and day-of-week together mean either (standard cron)", () => {
    const d = def({ kind: "cron", cron: "0 0 13 * FRI", timezone: "UTC" });
    const days = occurrencesBetween(d, Date.parse("2027-02-01T00:00:00Z"), Date.parse("2027-02-28T23:59:59Z"), { anchor: NOW }).times.map((t) => iso(t)!.slice(0, 10));
    expect(days).toEqual(["2027-02-05", "2027-02-12", "2027-02-13", "2027-02-19", "2027-02-26"]);
  });
  it("a schedule that can never run is refused when it is created", () => {
    expect(() => def({ kind: "cron", cron: "0 0 30 2 *", timezone: "UTC" })).toThrow(/never run/);
  });
});

describe("daylight saving", () => {
  const berlin = { timezone: "Europe/Berlin" };
  it("a daily 09:00 job stays at 09:00 local when the clocks change", () => {
    const d = def({ kind: "daily", time: "09:00", ...berlin });
    const t = occurrencesBetween(d, Date.parse("2027-03-26T12:00:00Z"), Date.parse("2027-03-30T12:00:00Z"), { anchor: NOW }).times;
    expect(t.map((x) => iso(x))).toEqual(["2027-03-27T08:00:00.000Z", "2027-03-28T07:00:00.000Z", "2027-03-29T07:00:00.000Z", "2027-03-30T07:00:00.000Z"]);
    expect(t.map((x) => local("Europe/Berlin", x).slice(11))).toEqual(["09:00", "09:00", "09:00", "09:00"]);
  });
  it("a daily 02:30 job is not skipped on the day that hour does not exist, and is not doubled when it repeats", () => {
    const d = def({ kind: "daily", time: "02:30", ...berlin });
    const spring = occurrencesBetween(d, Date.parse("2027-03-27T12:00:00Z"), Date.parse("2027-03-29T12:00:00Z"), { anchor: NOW }).times.map((x) => iso(x));
    expect(spring).toEqual(["2027-03-28T01:30:00.000Z", "2027-03-29T00:30:00.000Z"]);            // 03:30 CEST on the 28th, 02:30 CEST on the 29th
    const autumn = occurrencesBetween(d, Date.parse("2027-10-30T12:00:00Z"), Date.parse("2027-11-01T12:00:00Z"), { anchor: NOW }).times.map((x) => iso(x));
    expect(autumn).toEqual(["2027-10-31T00:30:00.000Z", "2027-11-01T01:30:00.000Z"]);            // once on the 31st, then 02:30 CET
  });
  it("a whole year of daily runs has 365 occurrences, all at the same local time, in New York", () => {
    const d = def({ kind: "daily", time: "09:00", timezone: "America/New_York" });
    const t = occurrencesBetween(d, Date.parse("2027-01-01T00:00:00Z"), Date.parse("2028-01-01T00:00:00Z"), { anchor: NOW }, 2000);
    expect(t.times.length).toBe(365);
    expect(new Set(t.times.map((x) => local("America/New_York", x).slice(11)))).toEqual(new Set(["09:00"]));
  });
  it("a quarter-hourly cron has a real gap on the spring day and keeps order and uniqueness", () => {
    const d = def({ kind: "cron", cron: "*/15 1-4 * * *", timezone: "Europe/Berlin" });
    const t = occurrencesBetween(d, Date.parse("2027-03-27T23:00:00Z"), Date.parse("2027-03-28T05:00:00Z"), { anchor: NOW }).times;
    expect(t.length).toBe(new Set(t).size);
    expect([...t].sort((a, b) => a - b)).toEqual(t);
    // 01:00-01:45 CET (4 runs) + 02:00-02:45 shifted to 03:00.. + real 03:xx + 04:xx: no run is lost, none is duplicated
    expect(t.map((x) => local("Europe/Berlin", x).slice(11))).toEqual(["01:00", "01:15", "01:30", "01:45", "03:00", "03:15", "03:30", "03:45", "04:00", "04:15", "04:30", "04:45"]);
  });
  it("a zone without summer time never shifts", () => {
    const d = def({ kind: "daily", time: "09:00", timezone: "Asia/Karachi" });
    const t = occurrencesBetween(d, Date.parse("2027-01-01T00:00:00Z"), Date.parse("2027-12-31T00:00:00Z"), { anchor: NOW }, 1000).times;
    expect(new Set(t.map((x) => iso(x)!.slice(11)))).toEqual(new Set(["04:00:00.000Z"]));
  });
});

describe("schedule kinds", () => {
  it("weekly runs on the chosen days only", () => {
    const d = def({ kind: "weekly", days: [1, 3, 5], time: "10:00", timezone: "America/New_York" });
    const t = occurrencesBetween(d, Date.parse("2027-03-01T00:00:00Z"), Date.parse("2027-03-15T00:00:00Z"), { anchor: NOW }).times;
    expect(t.map((x) => `${toLocal("America/New_York", x).weekday}@${local("America/New_York", x)}`)).toEqual(["1@2027-03-01 10:00", "3@2027-03-03 10:00", "5@2027-03-05 10:00", "1@2027-03-08 10:00", "3@2027-03-10 10:00", "5@2027-03-12 10:00"]);
  });
  it("monthly: a day that a short month lacks uses the last day; 'last' always does", () => {
    const m31 = def({ kind: "monthly", dayOfMonth: 31, time: "08:00", timezone: "UTC" });
    expect(occurrencesBetween(m31, Date.parse("2027-01-15T00:00:00Z"), Date.parse("2027-05-15T00:00:00Z"), { anchor: NOW }).times.map((x) => iso(x)!.slice(0, 10))).toEqual(["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]);
    const last = def({ kind: "monthly", dayOfMonth: "last", time: "08:00", timezone: "UTC" });
    expect(occurrencesBetween(last, Date.parse("2028-01-15T00:00:00Z"), Date.parse("2028-03-15T00:00:00Z"), { anchor: NOW }).times.map((x) => iso(x)!.slice(0, 10))).toEqual(["2028-01-31", "2028-02-29"]);   // 2028 is a leap year
  });
  it("daily every 3 days counts from the start date", () => {
    const d = def({ kind: "daily", time: "09:00", everyDays: 3, timezone: "UTC", startsAt: "2027-02-01T00:00:00Z" });
    expect(occurrencesBetween(d, Date.parse("2027-01-01T00:00:00Z"), Date.parse("2027-02-12T00:00:00Z"), { anchor: NOW }).times.map((x) => iso(x)!.slice(0, 10))).toEqual(["2027-02-01", "2027-02-04", "2027-02-07", "2027-02-10"]);
  });
  it("interval counts from its anchor", () => {
    const d = def({ kind: "interval", everyMinutes: 90, timezone: "UTC", startsAt: "2027-02-01T10:00:00Z" });
    expect(iso(nextOccurrence(d, Date.parse("2027-01-01T00:00:00Z"), { anchor: NOW }))).toBe("2027-02-01T10:00:00.000Z");
    expect(iso(nextOccurrence(d, Date.parse("2027-02-01T10:00:00Z"), { anchor: NOW }))).toBe("2027-02-01T11:30:00.000Z");
    expect(iso(nextOccurrence(d, Date.parse("2027-02-01T11:31:00Z"), { anchor: NOW }))).toBe("2027-02-01T13:00:00.000Z");
  });
  it("once runs one time and then never again", () => {
    const d = def({ kind: "once", at: "2027-03-01T09:00:00+05:00", timezone: "Asia/Karachi" });
    expect(iso(nextOccurrence(d, Date.parse("2027-01-01T00:00:00Z"), { anchor: NOW }))).toBe("2027-03-01T04:00:00.000Z");
    expect(nextOccurrence(d, Date.parse("2027-03-01T04:00:00Z"), { anchor: NOW })).toBeNull();
  });
  it("start and end dates bound the run times (the end is inclusive)", () => {
    const d = def({ kind: "daily", time: "09:00", timezone: "UTC", startsAt: "2027-02-10T00:00:00Z", endsAt: "2027-02-12T09:00:00Z" });
    const t = occurrencesBetween(d, Date.parse("2027-01-01T00:00:00Z"), Date.parse("2027-12-31T00:00:00Z"), { anchor: NOW }).times.map((x) => iso(x));
    expect(t).toEqual(["2027-02-10T09:00:00.000Z", "2027-02-11T09:00:00.000Z", "2027-02-12T09:00:00.000Z"]);
  });
  it("describes itself in plain words", () => {
    expect(describeSchedule(def({ kind: "weekly", days: [1, 5], time: "09:00", timezone: "Asia/Karachi" }))).toBe("every Monday, Friday at 09:00 (Asia/Karachi)");
  });
});

describe("validation", () => {
  it.each([
    [{ kind: "daily", time: "25:00" }, /HH:MM/],
    [{ kind: "daily" }, /needs the time/],
    [{ kind: "weekly", time: "09:00" }, /days/],
    [{ kind: "cron", cron: "* * * *" }, /5 fields/],
    [{ kind: "cron", cron: "0 0 * * *", time: "09:00" }, /does not use: time/],
    [{ kind: "once", at: "2026-01-01T00:00:00Z" }, /already passed/],
    [{ kind: "once", at: "tomorrow" }, /at/],
    [{ kind: "interval", everyMinutes: 0 }, /everyMinutes/],
    [{ kind: "daily", time: "09:00", timezone: "Nowhere/Land" }, /time zone/],
    [{ kind: "daily", time: "09:00", startsAt: "2027-03-01T00:00:00Z", endsAt: "2027-02-01T00:00:00Z" }, /end date must be after/],
    [{ kind: "daily", time: "09:00", endsAt: "2026-06-01T00:00:00Z" }, /already passed/],
    [{ kind: "daily", time: "09:00", surprise: 1 }, /surprise|Unrecognized/],
  ] as [ScheduleConfig, RegExp][])("refuses %j", (c, re) => {
    expect(() => def(c)).toThrow(ScheduleError);
    expect(() => def(c)).toThrow(re);
  });
  it("accepts the old cron-only config shape", () => {
    expect(def({ cron: "0 9 * * *", timezone: "Asia/Karachi" }).kind).toBe("CRON");
  });
});
