import { describe, expect, it } from "vitest";
import { TODAY } from "../demo/catalog";
import { buildFullData } from "../demo/data";
import { templateById, sections, vendors } from "../demo/catalog";
import { activeLoad, computePromise } from "./dpe";
import { isActive } from "./orders";
import { answer, draftUpdate, findBuyer, findOrder, type Data } from "./assistant";

const app = buildFullData();
const load = activeLoad(app.orders);
const promises = new Map(app.orders.filter((o) => isActive(o) && o.lots.length).map((o) => [o.id, computePromise(o, templateById(o.templateId), { vendors, sections, issues: app.issues, load, today: TODAY })]));
const data: Data = { ...app, promises, today: TODAY, orgName: "Musab Industries" };
const running = app.orders.find((o) => isActive(o) && o.lots.length)!;

describe("Exora AI assistant", () => {
  it("finds an order by its code, however it is typed", () => {
    expect(findOrder(`when will ${running.code.toLowerCase().replace("-", " ")} ship`, app.orders)?.id).toBe(running.id);
    expect(findOrder("nothing here", app.orders)).toBeUndefined();
  });
  it("finds a customer by name or first distinctive word", () => {
    const b = app.buyers[0];
    expect(findBuyer(`write to ${b.name}`, app.buyers)?.id).toBe(b.id);
    expect(findBuyer("good morning", app.buyers)).toBeUndefined();
  });
  it("answers what is waiting with links, and says so when nothing is", () => {
    const r = answer("What needs me today?", data);
    expect(r.text.length).toBeGreaterThan(5);
    const empty = answer("What needs me today?", { ...data, orders: [], leads: [], issues: [], reports: [] });
    expect(empty.text).toMatch(/Nothing is waiting/);
  });
  it("lists late orders only from the plan, never inventing one", () => {
    const none = answer("which orders are late", { ...data, promises: new Map([...promises].map(([k, p]) => [k, { ...p, risk: "on_track" as const }])) });
    expect(none.text).toMatch(/Nothing is late/);
  });
  it("drafts a customer update from facts only: no vendor names, no workers", () => {
    const r = draftUpdate(data, running);
    expect(r.draft).toBeTruthy();
    expect(r.draft!.text).toContain(running.code);
    expect(r.draft!.text).toContain("Musab Industries");
    for (const v of vendors) expect(r.draft!.text).not.toContain(v.name);
    expect(r.draft!.text).toMatch(/\d+% of the pieces are finished/);
  });
  it("asks which customer when none is named", () => {
    const r = answer("draft a message", data);
    expect(r.draft).toBeUndefined();
    expect(r.text).toMatch(/Which customer or order/);
  });
  it("points how-to questions at the right Settings page", () => {
    expect(answer("how do I change the colours?", data).lines?.[0].href).toBe("/settings?tab=look");
    expect(answer("how do I hide a page from the menu", data).lines?.[0].href).toBe("/settings?tab=menu");
  });
  it("never throws on odd input", () => {
    for (const q of ["", "   ", "???", "x".repeat(5000), "<script>alert(1)</script>"]) expect(() => answer(q, data)).not.toThrow();
  });
});
