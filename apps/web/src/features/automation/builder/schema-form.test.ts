import { describe, expect, it } from "vitest";
import { formFields, missingRequired, readValue, showValue, type JsonSchema } from "./schema-form";

// Shapes as zod's toJSONSchema writes them for the real node configs.
const filter: JsonSchema = { type: "object", properties: { field: { type: "string", pattern: "^x" }, op: { type: "string", enum: ["eq", "gt"] }, value: { anyOf: [{ type: "string" }, { type: "number" }, { type: "boolean" }] } }, required: ["field", "op"] };
const wait: JsonSchema = { type: "object", properties: { ms: { type: "integer", minimum: 1000, maximum: 5000 }, loud: { type: "boolean" }, tags: { type: "array", items: { type: "string" } }, map: { type: "object", additionalProperties: { type: "string" } } }, required: ["ms"] };

describe("schema form", () => {
  it("picks a control per field and marks required ones", () => {
    const f = formFields(filter);
    expect(f.map((x) => [x.key, x.control.kind, x.required])).toEqual([["field", "text", true], ["op", "enum", true], ["value", "json", false]]);
    expect(formFields(wait).map((x) => x.control.kind)).toEqual(["number", "boolean", "lines", "record"]);
    expect(formFields(null)).toEqual([]);
  });
  it("lists what is still missing", () => {
    const f = formFields(filter);
    expect(missingRequired(f, { field: "a" })).toEqual(["op"]);
    expect(missingRequired(f, { field: "a", op: "eq" })).toEqual([]);
    expect(missingRequired(formFields({ type: "object", properties: { r: { type: "string", enum: ["a"], default: "a" } }, required: ["r"] }), {})).toEqual([]);
  });
  it("reads typed values, with limits and JSON errors", () => {
    const [ms, loud, tags, map] = formFields(wait).map((x) => x.control);
    expect(readValue(ms, "2000")).toEqual({ value: 2000 });
    expect(readValue(ms, "500").error).toMatch(/At least 1000/); expect(readValue(ms, "9999").error).toMatch(/At most/);
    expect(readValue(ms, "1500.5").error).toMatch(/whole/); expect(readValue(ms, "abc").error).toMatch(/number/); expect(readValue(ms, "")).toEqual({ value: undefined });
    expect(readValue(loud, true)).toEqual({ value: true });
    expect(readValue(tags, "a\n\n b ")).toEqual({ value: ["a", "b"] }); expect(readValue(tags, "")).toEqual({ value: undefined });
    expect(readValue(map, '{"a":"b"}')).toEqual({ value: { a: "b" } }); expect(readValue(map, "{").error).toMatch(/JSON/);
  });
  it("shows stored values as text", () => {
    const [, , tags, map] = formFields(wait).map((x) => x.control);
    expect(showValue(tags, ["a", "b"])).toBe("a\nb"); expect(showValue(map, { a: "b" })).toContain('"a": "b"'); expect(showValue(tags, undefined)).toBe("");
  });
});
