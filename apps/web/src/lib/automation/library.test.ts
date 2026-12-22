import { describe, expect, it } from "vitest";
import { checkAll, checkValue, configToSend, initialValues, lacking, listCategories, type LibraryParam, type LibrarySummary } from "./library";

const P = (over: Partial<LibraryParam>): LibraryParam => ({ key: "k", label: "K", help: "h", type: "text", required: false, sample: "x", ...over });

describe("library settings, as the console checks them before asking the server", () => {
  it("starts each setting at its default, and a needed one with no default empty", () => {
    const ps = [P({ key: "a", type: "integer", default: 48 }), P({ key: "b", type: "url", required: true }), P({ key: "c", type: "multichoice", default: ["x"], options: [{ value: "x", label: "X" }] }), P({ key: "d", type: "multichoice", options: [] })];
    expect(initialValues(ps)).toEqual({ a: "48", b: "", c: ["x"], d: [] });
  });
  it("flags a needed setting nobody gave, but not an optional one", () => {
    expect(checkValue(P({ type: "url", required: true }), "")).toMatch(/needed/);
    expect(checkValue(P({ type: "url", required: true }), undefined)).toMatch(/needed/);
    expect(checkValue(P({ type: "integer", required: false, default: 5 }), "")).toBe("");
    expect(checkValue(P({ type: "integer", required: true, default: 5 }), "")).toBe("");
  });
  it("applies the same rules as the server for each kind", () => {
    expect(checkValue(P({ type: "url" }), "http://x.example")).toMatch(/https/);
    expect(checkValue(P({ type: "url" }), "https://user:pw@x.example")).toMatch(/user name/);
    expect(checkValue(P({ type: "url" }), "nope")).toMatch(/not a web address/);
    expect(checkValue(P({ type: "url" }), "https://hooks.example.org/x")).toBe("");
    expect(checkValue(P({ type: "integer", min: 1, max: 10 }), "0")).toBe("At least 1");
    expect(checkValue(P({ type: "integer", min: 1, max: 10 }), "11")).toBe("At most 10");
    expect(checkValue(P({ type: "integer" }), "1.5")).toMatch(/whole/);
    expect(checkValue(P({ type: "number" }), "abc")).toMatch(/number/);
    expect(checkValue(P({ type: "number", min: 0 }), "2.5")).toBe("");
    expect(checkValue(P({ type: "time" }), "25:00")).toMatch(/24-hour/);
    expect(checkValue(P({ type: "time" }), "07:30")).toBe("");
    expect(checkValue(P({ type: "weekday" }), "7")).toMatch(/day/);
    expect(checkValue(P({ type: "weekday" }), "0")).toBe("");
    expect(checkValue(P({ type: "choice", options: [{ value: "en", label: "English" }] }), "fr")).toMatch(/Choose/);
    expect(checkValue(P({ type: "multichoice", options: [{ value: "a", label: "A" }] }), ["b"])).toMatch(/Choose/);
    expect(checkValue(P({ type: "uuid" }), "not-an-id")).toMatch(/exactly/);
    expect(checkValue(P({ type: "uuid" }), "3d6a1f0e-6f0b-4c1c-8a55-0a5f3c2b9e11")).toBe("");
    expect(checkValue(P({ type: "text", max: 5 }), "toolong")).toMatch(/At most 5/);
  });
  it("checks every setting at once", () => {
    const ps = [P({ key: "u", type: "url", required: true }), P({ key: "h", type: "integer", default: 48, min: 1 })];
    expect(Object.keys(checkAll(ps, { u: "", h: "0" })).sort()).toEqual(["h", "u"]);
    expect(checkAll(ps, { u: "https://a.example", h: "5" })).toEqual({});
  });
  it("sends only what was filled in, numbers as numbers, and leaves the rest to the template's defaults", () => {
    const ps = [P({ key: "u", type: "url" }), P({ key: "h", type: "integer" }), P({ key: "d", type: "weekday" }), P({ key: "t", type: "text" }), P({ key: "m", type: "multichoice" })];
    expect(configToSend(ps, { u: " https://a.example ", h: "48", d: "5", t: "", m: ["a"] })).toEqual({ u: "https://a.example", h: 48, d: 5, m: ["a"] });
    expect(configToSend(ps, { u: "", h: "", d: "", t: "  ", m: [] })).toEqual({});
  });
  it("lists the permissions someone lacks, and groups the shelf by category in the server's order", () => {
    expect(lacking(["workflows.write", "integrations.manage"], (p) => (p as string) === "workflows.write")).toEqual(["integrations.manage"]);
    const T = (id: string, category: string) => ({ id, category }) as LibrarySummary;
    const g = listCategories([T("1", "finance"), T("2", "orders"), T("3", "finance")], [{ id: "orders", name: "Orders", blurb: "" }, { id: "finance", name: "Finance", blurb: "" }, { id: "empty", name: "Empty", blurb: "" }]);
    expect(g.map((c) => [c.id, c.items.map((i) => i.id)])).toEqual([["orders", ["2"]], ["finance", ["1", "3"]]]);
  });
});
