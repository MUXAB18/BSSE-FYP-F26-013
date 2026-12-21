import { describe, expect, it } from "vitest";
import * as backend from "@exora/domain";
import { EVENT_CATALOG, PROVIDER_CATALOG } from "@exora/shared";
import { buildFullData } from "../demo/data";
import { advance } from "./delivery";
import { BUILT_IN, contextFor, credentialProblems, EVENTS, matches, MissingValue, PROVIDERS, RECIPES, renderTemplate, runFlows, sampleContext, seedLinks, validateFlow } from "./flows";
import type { Flow } from "../types";

const AT = "2026-12-21T09:00";
const links = seedLinks(AT);
const flow = (over: Partial<Flow> = {}): Flow => ({ id: "f", name: "t", enabled: true, event: "report.approved", conditions: [], actions: [{ type: "send_message", accountId: "acc-tg", to: "-1", text: "Hi {{customer.name}}" }], ...over });

describe("the demo copy agrees with the backend", () => {
  it("has the same providers, abilities and prerequisites", () => {
    expect(PROVIDERS.filter((p) => !BUILT_IN.includes(p.id)).map((p) => p.id).sort()).toEqual(Object.keys(PROVIDER_CATALOG).sort());
    for (const p of PROVIDERS.filter((x) => !BUILT_IN.includes(x.id))) {
      const b = PROVIDER_CATALOG[p.id as keyof typeof PROVIDER_CATALOG];
      expect([p.cost, p.costNote, p.dailyLimit]).toEqual([b.cost, b.costNote, b.dailyLimit]);
      expect({ can: p.can, auth: p.auth, build: p.build, fields: p.fields, prerequisites: p.prerequisites, name: p.name }).toEqual({ can: b.can, auth: b.auth, build: b.build, fields: b.fields, prerequisites: b.prerequisites, name: b.name });
    }
  });
  it("has the same events and fields", () => { expect(EVENTS).toEqual(EVENT_CATALOG); });
  it("renders, matches and refuses the same way as the backend engine", () => {
    const cases: [string, Record<string, unknown>][] = [["Hi {{a.b}} and {{ c }}", { a: { b: "x" }, c: 5 }], ["{{a.constructor}}", { a: {} }], ["No fields", {}], ["{{missing}}", {}]];
    for (const [t, ctx] of cases) {
      const web = (() => { try { return renderTemplate(t, ctx); } catch (e) { return e instanceof MissingValue ? `ERR ${e.path}` : "?"; } })();
      const api = (() => { try { return backend.renderTemplate(t, ctx); } catch (e) { return e instanceof backend.MissingValue ? `ERR ${e.path}` : "?"; } })();
      expect(web, t).toBe(api);
    }
    const ctx = { n: 10, s: "Nordball" };
    for (const c of [{ field: "n", op: "gt", value: "5" }, { field: "n", op: "lt", value: "5" }, { field: "s", op: "contains", value: "nord" }, { field: "s", op: "eq", value: "x" }, { field: "z", op: "exists" }, { field: "z", op: "neq", value: "x" }] as const)
      expect(matches([c], ctx), JSON.stringify(c)).toBe(backend.matches([{ ...c, ...("value" in c ? { value: c.value } : {}) } as never], ctx));
  });
  it("rejects the credentials the API rejects", () => {
    expect(credentialProblems("telegram_bot", { botToken: "nope" })[0]).toMatch(/bot token/);
    expect(credentialProblems("telegram_bot", { botToken: "123456789:AAH-abcdefghijklmnopqrstuvwxyz012345" })).toEqual([]);
    expect(credentialProblems("webhook", { url: "http://x.example/h" })[0]).toMatch(/https/);
    expect(credentialProblems("webhook", { url: "https://127.0.0.1/h" })[0]).toMatch(/private/);
    expect(credentialProblems("webhook", { url: "https://n8n.musab.example/h" })).toEqual([]);
    expect(credentialProblems("email_smtp", { host: "h", port: "99999", user: "u", pass: "p", from: "a" })[0]).toMatch(/Port/);
  });
});

describe("validation", () => {
  it("accepts the ready-made automations", () => {
    for (const r of RECIPES) {
      const acc = { ...links.accounts[0]!, id: "a1", provider: r.needs[0]! };
      expect(validateFlow({ ...r.make("a1"), name: r.title, conditions: r.make("a1").conditions }, [acc]), r.id).toEqual([]);
    }
  });
  it("catches made-up fields, wrong abilities and missing accounts", () => {
    expect(validateFlow(flow({ actions: [{ type: "send_message", accountId: "acc-tg", to: "x", text: "{{vendor.name}}" }] }), links.accounts)[0]).toMatch(/not available/);
    expect(validateFlow(flow({ actions: [{ type: "append_row", accountId: "acc-tg", tab: "T", values: ["x"] }] }), links.accounts)[0]).toMatch(/cannot do/);
    expect(validateFlow(flow({ actions: [{ type: "send_message", accountId: "", to: "x", text: "y" }] }), links.accounts)[0]).toMatch(/linked account/);
    expect(validateFlow(flow({ name: " " }), links.accounts)[0]).toMatch(/name/);
  });
});

describe("running", () => {
  const demo = buildFullData();
  const sent = demo.reports.find((r) => r.status === "sent")!;
  it("uses only allow-listed customer facts: never vendors, workers or prices", () => {
    const ctx = contextFor(demo, "report.approved", sent.id, AT)!;
    expect(Object.keys(ctx).sort()).toEqual(["customer", "event", "org", "report", "trackingUrl"]);
    expect(JSON.stringify(ctx)).not.toMatch(/vendor|worker|price|unitPrice/i);
    for (const v of demo.vendors) expect(JSON.stringify(ctx)).not.toContain(v.name);
  });
  it("runs matching automations once per event and logs what happened", () => {
    const ctx = contextFor(demo, "report.approved", sent.id, AT)!;
    const a = runFlows(links, "report.approved", "k1", ctx, AT), b = runFlows(a, "report.approved", "k1", ctx, AT);
    expect(b.runs).toHaveLength(a.runs.length);
    expect(a.runs.length).toBeGreaterThan(0);
    expect(a.sheets.Reports).toHaveLength(1);
    expect(a.sheets.Reports![0]![1]).toBe(ctx.customer && (ctx.customer as { name: string }).name);
  });
  it("skips a rule whose conditions fail and stops a step with a blank", () => {
    const only = (f: Flow) => ({ ...links, flows: [f] });
    const ctx = contextFor(demo, "report.approved", sent.id, AT)!;
    expect(runFlows(only(flow({ conditions: [{ field: "report.kind", op: "eq", value: "nope" }] })), "report.approved", "k", ctx, AT).runs).toHaveLength(0);
    const r = runFlows(only(flow({ actions: [{ type: "send_message", accountId: "acc-tg", to: "-1", text: "{{customer.phone}}" }] })), "report.approved", "k", { ...ctx, customer: { name: "x", phone: "" } }, AT);
    expect(r.runs[0]).toMatchObject({ status: "failed" });
    expect(r.runs[0]!.lines[0]).toMatch(/nothing was sent/);
  });
  it("a removed or unhealthy account stops the run with a reason", () => {
    const ctx = contextFor(demo, "report.approved", sent.id, AT)!;
    const gone = runFlows({ ...links, accounts: [] }, "report.approved", "k", ctx, AT);
    expect(gone.runs.every((r) => r.status === "failed")).toBe(true);
    expect(gone.runs[0]!.lines[0]).toMatch(/removed/);
  });
  it("sample values let the editor preview without data", () => {
    expect(renderTemplate("{{customer.name}} {{trackingUrl}}", sampleContext("report.approved"))).toBe("[customer.name] [trackingUrl]");
  });
  it("delivery events can be turned into context", () => {
    let d = demo.delivery;
    for (let i = 0; i < 4; i++) d = advance({ ...demo, delivery: d }, AT);
    const item = d.items.find((x) => x.status === "delivered");
    if (item) expect(contextFor({ ...demo, delivery: d }, "delivery.delivered", item.id, AT)).toMatchObject({ delivery: { channel: item.channel } });
  });
});

describe("built-in sheets", () => {
  it("are always connected, need no Google account, and cannot be removed", () => {
    const acc = links.accounts.find((a) => a.provider === "exora_sheets")!;
    expect(acc.status).toBe("connected");
    expect(BUILT_IN).toContain("exora_sheets");
    const log = RECIPES.find((r) => r.id === "log-sheet")!;
    expect(log.needs).toContain("exora_sheets");
    expect(validateFlow(log.make(acc.id), [acc])).toEqual([]);
  });
});
