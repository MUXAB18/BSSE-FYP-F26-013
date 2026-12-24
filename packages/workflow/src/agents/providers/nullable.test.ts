import { describe, expect, it } from "vitest";
import { allowNullOptionals, dropNullOptionals } from "./nullable";
import { OllamaProvider } from "./ollama";
import { OpenAiCompatProvider } from "./openai-compat";

const schema = { type: "object", properties: {
  orderId: { type: "string" }, days: { type: "integer" }, mode: { type: "string", enum: ["a", "b"] },
  filter: { type: "object", properties: { vendor: { type: "string" }, region: { type: "string" } }, required: ["region"] },
  tags: { type: "array", items: { type: "object", properties: { n: { type: "string" } } } },
  pick: { anyOf: [{ type: "string" }, { type: "number" }] },
}, required: ["orderId"] };

describe("null in optional tool fields", () => {
  it("lets the server accept null for optional fields only", () => {
    const s = allowNullOptionals(schema) as any;
    expect(s.properties.orderId.type).toBe("string");                         // required: strict
    expect(s.properties.days.type).toEqual(["integer", "null"]);
    expect(s.properties.mode.enum).toEqual(["a", "b", null]);
    expect(s.properties.filter.properties.vendor.type).toEqual(["string", "null"]);
    expect(s.properties.filter.properties.region.type).toBe("string");        // required inside a nested object
    expect(s.properties.tags.items.properties.n.type).toEqual(["string", "null"]);
    expect(s.properties.pick.anyOf).toContainEqual({ type: "null" });
  });
  it("does not change the schema it was given", () => {
    const before = JSON.stringify(schema); allowNullOptionals(schema); expect(JSON.stringify(schema)).toBe(before);
  });
  it("treats a null in an optional field as not given, at any depth", () => {
    expect(dropNullOptionals({ orderId: "O1", days: null, filter: { vendor: null, region: "EU" }, tags: [{ n: null }] }, schema))
      .toEqual({ orderId: "O1", filter: { region: "EU" }, tags: [{}] });
  });
  it("leaves a null in a required field, and unknown fields, for the real validation to report", () => {
    expect(dropNullOptionals({ orderId: null, extra: null }, schema)).toEqual({ orderId: null, extra: null });
  });
});

describe("JSON-only reply is not combined with tools", () => {
  const seen: any[] = [];
  const fetchImpl: any = async (_u: string, init: { body?: string }) => { seen.push(JSON.parse(init.body ?? "{}")); return { ok: true, status: 200, text: async () => JSON.stringify({ message: { content: "x" }, choices: [{ message: { content: "x" }, finish_reason: "stop" }] }) }; };
  const tool = { name: "t", description: "d", parameters: { type: "object", properties: {} } };
  const base = { model: "m", messages: [{ role: "user" as const, content: "hi" }], timeoutMs: 5000, responseSchema: { type: "object" } };
  it.each([["ollama", new OllamaProvider("http://x", fetchImpl), "format"], ["openai", new OpenAiCompatProvider("http://x", "k", { fetchImpl }), "response_format"]] as const)("%s", async (_n, p, key) => {
    seen.length = 0;
    await p.chat({ ...base, tools: [tool] } as any);
    await p.chat({ ...base } as any);
    expect(seen[0][key]).toBeUndefined();
    expect(seen[1][key]).toBeDefined();
  });
});
