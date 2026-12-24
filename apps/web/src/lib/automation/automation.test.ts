import { describe, expect, it } from "vitest";
import { queryString } from "./api";
import { actionLabel, dash, fillDays, duration, endOfDayIso, percent, relative, shortId, titleCase } from "./format";
import { permissionsOf, roleCan } from "./permissions";

describe("format", () => {
  it("shows durations in the largest sensible unit", () => {
    expect(duration(null)).toBe(dash);
    expect(duration(12)).toBe("12 ms");
    expect(duration(1500)).toBe("1.5 s");
    expect(duration(45_000)).toBe("45 s");
    expect(duration(125_000)).toBe("2 min 5 s");
    expect(duration(3_700_000)).toBe("1 h 1 min");
  });
  it("shows a dash instead of inventing a rate", () => {
    expect(percent(null)).toBe(dash);
    expect(percent(0.8333)).toBe("83.3%");
    expect(percent(1)).toBe("100%");
  });
  it("says how long ago or ahead, against a fixed clock", () => {
    const now = Date.parse("2026-12-22T12:00:00Z");
    expect(relative("2026-12-22T11:57:00Z", now)).toBe("3 min ago");
    expect(relative("2026-12-23T04:00:00Z", now)).toBe("in 16 h");
    expect(relative("2026-12-22T12:00:02Z", now)).toBe("just now");
    expect(relative(null, now)).toBe(dash);
  });
  it("makes ids, actions and enums readable", () => {
    expect(shortId("a3e6ddc5-1111-2222-3333-444444444444")).toBe("a3e6ddc5");
    expect(actionLabel("workflow.run_manual")).toBe("Workflow · run manual");
    expect(titleCase("WAITING_APPROVAL")).toBe("Waiting approval");
  });
  it("makes the end-of-day bound the start of the next day", () => {
    const s = new Date(endOfDayIso("2026-12-22")).getTime() - new Date("2026-12-22T00:00:00").getTime();
    expect(s).toBe(86_400_000);
  });
});

describe("queryString", () => {
  it("drops empty values and encodes the rest", () => {
    expect(queryString({ q: "a b", status: "", x: undefined, limit: 15 })).toBe("?q=a+b&limit=15");
    expect(queryString()).toBe("");
  });
});

describe("roles", () => {
  it("follows the shared permission map", () => {
    expect(roleCan("owner", "audit.read")).toBe(true);
    expect(roleCan("supervisor", "workflows.read")).toBe(true);
    expect(roleCan("supervisor", "workflows.write")).toBe(false);
    expect(roleCan("worker", "workflows.read")).toBe(false);
    expect(roleCan(null, "workflows.read")).toBe(false);
    expect(permissionsOf("worker")).toEqual(["progress.record", "notifications.read"]);
  });
});

describe("fillDays", () => {
  it("adds the quiet days so the chart axis is continuous", () => {
    const out = fillDays([{ day: "2026-12-21", total: 3, completed: 2, failed: 1 }], "2026-12-20T10:00:00Z", "2026-12-22T09:00:00Z");
    expect(out.map((d) => d.day)).toEqual(["2026-12-20", "2026-12-21", "2026-12-22"]);
    expect(out[0].total).toBe(0);
    expect(out[1].failed).toBe(1);
  });
});
