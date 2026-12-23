import { afterEach, describe, expect, it } from "vitest";
import { makeBackup, parseBackup, SETTINGS_KEYS } from "./backup";
import { cleanList, DEFAULT_CRM, isCrm, withUsed } from "./crm-prefs";
import { buildFullData } from "./demo/data";
import { TODAY } from "./demo/catalog";
import { scoreLead } from "./domain/leads";
import { fmtDate, fmtFull, fmtRange, fmtTime, money, num, setRegional, startOfWeek, weekdayNames } from "./format";
import { DEFAULT_LAYOUT, inColumn, isLayout, moveCard } from "./home";
import { isHex, LOOK, onColour } from "./look";
import { ALWAYS_SHOWN, arrange, DEFAULT_MENU, isMenu, moveItem, toggleHidden, visible } from "./menu";
import { DEFAULT_REGIONAL, isRegional, regionalKey } from "./regional";

const items = [["/a", "A"], ["/b", "B"], ["/dashboard", "Home"], ["/c", "C"]] as const;
const hrefs = (xs: readonly (readonly [string, ...unknown[]])[]) => xs.map((x) => x[0]);

describe("menu choices", () => {
  it("keeps the standard order until the person moves something", () => {
    expect(hrefs(arrange(items, DEFAULT_MENU))).toEqual(["/a", "/b", "/dashboard", "/c"]);
  });
  it("puts moved pages first and leaves the rest in place after them", () => {
    expect(hrefs(arrange(items, { ...DEFAULT_MENU, order: ["/c", "/a"] }))).toEqual(["/c", "/a", "/b", "/dashboard"]);
  });
  it("hides pages but never Home", () => {
    const m = { ...DEFAULT_MENU, hidden: ["/b", "/dashboard"] };
    expect(hrefs(visible(items, m))).toEqual(["/a", "/dashboard", "/c"]);
    expect(toggleHidden(DEFAULT_MENU, ALWAYS_SHOWN[0])).toBe(DEFAULT_MENU);
    expect(toggleHidden(DEFAULT_MENU, "/a").hidden).toEqual(["/a"]);
    expect(toggleHidden({ ...DEFAULT_MENU, hidden: ["/a"] }, "/a").hidden).toEqual([]);
  });
  it("moves a page inside its own group only", () => {
    expect(moveItem([["/a", "/b"], ["/c", "/d"]], "/b", -1)).toEqual(["/b", "/a", "/c", "/d"]);
    expect(moveItem([["/a", "/b"], ["/c", "/d"]], "/a", -1)).toEqual(["/a", "/b", "/c", "/d"]);
    expect(moveItem([["/a", "/b"], ["/c", "/d"]], "/c", 1)).toEqual(["/a", "/b", "/d", "/c"]);
  });
  it("rejects a saved menu with the wrong shape", () => {
    expect(isMenu(DEFAULT_MENU)).toBe(true);
    expect(isMenu({ ...DEFAULT_MENU, start: "dashboard" })).toBe(false);
    expect(isMenu({ ...DEFAULT_MENU, hidden: [1] })).toBe(false);
    expect(isMenu(null)).toBe(false);
  });
});

describe("dates and numbers", () => {
  afterEach(() => setRegional(DEFAULT_REGIONAL));
  it("writes dates in the chosen style", () => {
    expect(fmtDate("2027-02-14")).toBe("14 Feb");
    setRegional({ ...DEFAULT_REGIONAL, date: "MMM d" }); expect(fmtDate("2027-02-14")).toBe("Feb 14");
    setRegional({ ...DEFAULT_REGIONAL, date: "dd/mm" }); expect(fmtDate("2027-02-14")).toBe("14/02");
    setRegional({ ...DEFAULT_REGIONAL, date: "mm/dd" }); expect(fmtDate("2027-02-14")).toBe("02/14");
    expect(fmtDate(null)).toBe("Not set");
  });
  it("adds the year when asked", () => {
    expect(fmtFull("2027-08-14")).toBe("14 Aug 2027");
    setRegional({ ...DEFAULT_REGIONAL, date: "mm/dd" }); expect(fmtFull("2027-08-14")).toBe("08/14/2027");
    setRegional({ ...DEFAULT_REGIONAL, date: "MMM d" }); expect(fmtFull("2027-08-14")).toBe("Aug 14, 2027");
  });
  it("writes ranges in the chosen style", () => {
    expect(fmtRange("2027-02-10", "2027-02-14")).toBe("10–14 Feb");
    setRegional({ ...DEFAULT_REGIONAL, date: "MMM d" }); expect(fmtRange("2027-02-10", "2027-02-14")).toBe("Feb 10–14");
    setRegional({ ...DEFAULT_REGIONAL, date: "dd/mm" }); expect(fmtRange("2027-02-10", "2027-02-14")).toBe("10/02 – 14/02");
  });
  it("writes times in 24 or 12 hours", () => {
    expect(fmtTime("14:30")).toBe("14:30");
    setRegional({ ...DEFAULT_REGIONAL, time: "12h" });
    expect(fmtTime("14:30")).toBe("2:30 pm"); expect(fmtTime("00:05")).toBe("12:05 am"); expect(fmtTime("12:00")).toBe("12:00 pm");
  });
  it("separates thousands the chosen way", () => {
    expect(num(1234567)).toBe("1,234,567");
    setRegional({ ...DEFAULT_REGIONAL, number: "de-DE" }); expect(num(1234567)).toBe("1.234.567");
    setRegional({ ...DEFAULT_REGIONAL, number: "en-IN" }); expect(num(1234567)).toBe("12,34,567");
    expect(money(1234500, "USD")).toContain("12,345");
  });
  it("starts the week on the chosen day", () => {
    const wed = "2027-02-10";
    expect(startOfWeek(wed)).toBe("2027-02-08");
    expect(weekdayNames()[0]).toBe("Mon");
    setRegional({ ...DEFAULT_REGIONAL, weekStart: 0 }); expect(startOfWeek(wed)).toBe("2027-02-07"); expect(weekdayNames()).toEqual(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]);
    setRegional({ ...DEFAULT_REGIONAL, weekStart: 6 }); expect(startOfWeek(wed)).toBe("2027-02-06"); expect(startOfWeek("2027-02-06")).toBe("2027-02-06");
  });
  it("checks saved formats and notices a change", () => {
    expect(isRegional(DEFAULT_REGIONAL)).toBe(true);
    expect(isRegional({ ...DEFAULT_REGIONAL, weekStart: 3 })).toBe(false);
    expect(isRegional({ ...DEFAULT_REGIONAL, currency: "PKR" })).toBe(false);
    expect(regionalKey(DEFAULT_REGIONAL)).not.toBe(regionalKey({ ...DEFAULT_REGIONAL, currency: "EUR" }));
  });
});

describe("CRM choices", () => {
  it("cleans a list of sources: trims, drops blanks and repeats, caps the length", () => {
    expect(cleanList(["  Trade  fair ", "trade fair", "", "Web"])).toEqual(["Trade fair", "Web"]);
    expect(cleanList(Array.from({ length: 30 }, (_, i) => `s${i}`), 12)).toHaveLength(12);
  });
  it("keeps a source existing leads use, so it can still be filtered", () => {
    expect(withUsed(["Web"], ["Fair", "web"])).toEqual(["Web", "Fair"]);
  });
  it("only accepts sane CRM settings", () => {
    expect(isCrm(DEFAULT_CRM)).toBe(true);
    expect(isCrm({ ...DEFAULT_CRM, hot: 40, warm: 50 })).toBe(false);
    expect(isCrm({ ...DEFAULT_CRM, followUpDays: -1 })).toBe(false);
    expect(isCrm({ ...DEFAULT_CRM, stageNames: { new: 5 } })).toBe(false);
  });
  it("scores a lead against the chosen Hot and Warm cut-offs", () => {
    const l = buildFullData().leads.find((x) => x.stage !== "lost")!;
    const s = scoreLead(l, TODAY);
    expect(scoreLead(l, TODAY, { hot: s.score, warm: 1 }).grade).toBe("Hot");
    expect(scoreLead(l, TODAY, { hot: s.score + 1, warm: s.score }).grade).toBe("Warm");
    expect(scoreLead(l, TODAY, { hot: s.score + 2, warm: s.score + 1 }).grade).toBe("Cold");
  });
});

describe("home cards", () => {
  it("moves a card inside its column and nowhere else", () => {
    const first = inColumn(DEFAULT_LAYOUT, "main")[0];
    expect(moveCard(DEFAULT_LAYOUT, "main", first, -1)).toBe(DEFAULT_LAYOUT);
    const moved = moveCard(DEFAULT_LAYOUT, "main", first, 1);
    expect(inColumn(moved, "main")[1]).toBe(first);
    expect(inColumn(moved, "side")).toEqual(inColumn(DEFAULT_LAYOUT, "side"));
    expect(isLayout(moved)).toBe(true);
    expect(isLayout({ order: ["todos"], hidden: [] })).toBe(false);
  });
});

describe("saved settings file", () => {
  it("round-trips and keeps only known settings", () => {
    const file = JSON.stringify(makeBackup({ accent: "sky", regional: "{}" }, new Date("2027-02-10T00:00:00Z")));
    const r = parseBackup(file);
    expect(r).toEqual({ ok: true, settings: { accent: "sky", regional: "{}" } });
    const noisy = JSON.stringify({ app: "exora", version: 1, settings: { accent: "sky", token: "secret", "exora-x": "1" } });
    expect(parseBackup(noisy)).toEqual({ ok: true, settings: { accent: "sky" } });
  });
  it("refuses files that are not Exora settings", () => {
    for (const t of ["not json", "[]", "null", JSON.stringify({ app: "other", version: 1, settings: {} }), JSON.stringify({ app: "exora", version: 2, settings: { accent: "x" } }), JSON.stringify({ app: "exora", version: 1, settings: {} }), JSON.stringify({ app: "exora", version: 1, settings: [] })])
      expect(parseBackup(t).ok).toBe(false);
  });
  it("never reads a huge value, and only lists settings that exist", () => {
    const big = JSON.stringify({ app: "exora", version: 1, settings: { menu: "x".repeat(60_000) } });
    expect(parseBackup(big).ok).toBe(false);
    expect(SETTINGS_KEYS).toContain("crm");
    expect(new Set(SETTINGS_KEYS).size).toBe(SETTINGS_KEYS.length);
  });
});

describe("look choices", () => {
  it("accepts only six-digit hex colours and picks readable text for them", () => {
    expect(isHex("#ffcb21")).toBe(true);
    for (const v of ["ffcb21", "#fff", "#ggg000", "red", "#ffcb2100", null, 5]) expect(isHex(v)).toBe(false);
    expect(onColour("#ffffff")).toBe("#1f2227");
    expect(onColour("#101010")).toBe("#ffffff");
  });
  it("keeps the first-paint list in step with the choices the page understands", () => {
    expect(Object.keys(LOOK).sort()).toEqual(["accent", "bg", "contrast", "density", "glass", "motion", "radius", "text", "theme"]);
  });
});
