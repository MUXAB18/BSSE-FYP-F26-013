import { describe, expect, it } from "vitest";
import type { AutomationBody, Provider } from "@exora/shared";
import { isPrivateIp, matches, MissingValue, renderTemplate, validateAutomation, webhookUrlProblem } from "./automation";

const A = "00000000-0000-4000-8000-00000000000a", B = "00000000-0000-4000-8000-00000000000b", S = "00000000-0000-4000-8000-00000000000c";
const conns = new Map<string, Provider>([[A, "telegram_bot"], [B, "webhook"], [S, "google_sheets"]]);
const def = (over: Partial<AutomationBody> = {}): AutomationBody => ({ name: "x", enabled: true, trigger: { event: "report.approved", conditions: [] }, actions: [{ type: "send_message", connectionId: A, to: "{{customer.phone}}", text: "Hi {{customer.name}}" }], ...over });

describe("templates", () => {
  it("fills placeholders and refuses a missing value instead of sending a blank", () => {
    expect(renderTemplate("Hi {{customer.name}}, see {{ trackingUrl }}", { customer: { name: "Nordball" }, trackingUrl: "https://t/x" })).toBe("Hi Nordball, see https://t/x");
    expect(() => renderTemplate("Hi {{customer.name}}", { customer: {} })).toThrow(MissingValue);
    expect(() => renderTemplate("Hi {{customer.name}}", { customer: { name: "" } })).toThrow(/customer\.name/);
  });
  it("does not run code or read inherited properties", () => {
    expect(() => renderTemplate("{{constructor.name}}", {})).toThrow(MissingValue);
    expect(renderTemplate("${1+1} {{a}}", { a: "ok" })).toBe("${1+1} ok");
    expect(() => renderTemplate("{{a.constructor}} {{a.__proto__}}", { a: {} })).toThrow(MissingValue);
  });
});

describe("conditions", () => {
  const ctx = { customer: { name: "Nordball Sport" }, order: { balance: 1200 }, report: { kind: "delay" } };
  it("evaluates every operator, all must hold", () => {
    expect(matches([{ field: "report.kind", op: "eq", value: "delay" }, { field: "order.balance", op: "gt", value: 1000 }], ctx)).toBe(true);
    expect(matches([{ field: "report.kind", op: "eq", value: "stage" }], ctx)).toBe(false);
    expect(matches([{ field: "customer.name", op: "contains", value: "nord" }], ctx)).toBe(true);
    expect(matches([{ field: "order.balance", op: "lt", value: 1000 }], ctx)).toBe(false);
    expect(matches([{ field: "nope", op: "exists" }], ctx)).toBe(false);
    expect(matches([{ field: "nope", op: "neq", value: "x" }], ctx)).toBe(true);
  });
});

describe("validation", () => {
  it("accepts a good definition", () => expect(validateAutomation(def(), conns)).toEqual([]));
  it("rejects fields that do not exist for the event, so a typo cannot ship", () => {
    expect(validateAutomation(def({ actions: [{ type: "send_message", connectionId: A, to: "x", text: "{{customer.vendor}}" }] }), conns)[0]).toMatch(/not available/);
    expect(validateAutomation(def({ trigger: { event: "report.approved", conditions: [{ field: "vendor.name", op: "exists" }] } }), conns)[0]).toMatch(/Condition field/);
  });
  it("rejects a step the connection cannot do, or a connection that is not there", () => {
    expect(validateAutomation(def({ actions: [{ type: "append_row", connectionId: A, spreadsheetId: "abcdef", tab: "T", values: ["x"] }] }), conns)[0]).toMatch(/cannot do/);
    expect(validateAutomation(def({ actions: [{ type: "call_webhook", connectionId: "00000000-0000-4000-8000-0000000000ff" }] }), conns)[0]).toMatch(/does not exist/);
  });
  it("lets a Telegram step use the bot's default chat but no one else", () => {
    expect(validateAutomation(def({ actions: [{ type: "send_message", connectionId: A, to: "", text: "x" }] }), conns)).toEqual([]);
    const mail = new Map<string, Provider>([[A, "email_smtp"]]);
    expect(validateAutomation(def({ actions: [{ type: "send_message", connectionId: A, to: "", text: "x" }] }), mail)[0]).toMatch(/who to send/);
  });
  it("allows data.* only for webhook events", () => {
    const hook = def({ trigger: { event: "webhook.received", conditions: [] }, actions: [{ type: "send_message", connectionId: A, to: "{{data.chat}}", text: "{{data.note}}" }] });
    expect(validateAutomation(hook, conns)).toEqual([]);
    expect(validateAutomation(def({ actions: [{ type: "send_message", connectionId: A, to: "x", text: "{{data.note}}" }] }), conns)).toHaveLength(1);
  });
});

describe("outbound webhook safety", () => {
  it("refuses local and private targets", () => {
    for (const u of ["http://example.com/x", "https://localhost/x", "https://127.0.0.1/x", "https://10.0.0.5/x", "https://192.168.1.1/x", "https://169.254.169.254/latest", "https://[::1]/x", "https://user:pw@example.com/x", "https://printer.local/x", "not a url"]) expect(webhookUrlProblem(u), u).not.toBeNull();
    expect(webhookUrlProblem("https://n8n.musab.example/webhook/abc")).toBeNull();
  });
  it("knows the private ranges", () => {
    for (const ip of ["10.1.1.1", "172.16.0.1", "172.31.255.1", "192.168.0.1", "127.0.0.1", "169.254.1.1", "100.64.0.1", "::1", "fd00::1", "::ffff:10.0.0.1", "0.0.0.0"]) expect(isPrivateIp(ip), ip).toBe(true);
    for (const ip of ["8.8.8.8", "172.32.0.1", "93.184.216.34"]) expect(isPrivateIp(ip), ip).toBe(false);
  });
});
