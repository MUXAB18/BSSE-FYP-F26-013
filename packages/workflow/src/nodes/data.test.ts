import { describe, expect, it } from "vitest";
import { checkImplementations, nodeCatalog, PermanentError, type NodeContext } from "../index";
import { testRegistry } from "../testkit";

const ctx = {} as unknown as NodeContext;
const { defs, impls } = testRegistry();
const run = async (type: string, input: unknown, config: unknown) => (impls.get(type)!.execute({ ...ctx, log() {} } as unknown as NodeContext, input as never, defs.get(type)!.config.parse(config) as never));

describe("data nodes", () => {
  it("are registered with matching implementations", () => { expect(checkImplementations(defs, impls)).toEqual([]); });
  it("map fields copies and renames, leaving out what is missing", async () => {
    expect(await run("data.map_fields", { source: { a: 1, buyer: { country: "DE" } } }, { mapping: { qty: "a", country: "buyer.country", nope: "x.y" } })).toEqual({ output: { qty: 1, country: "DE" } });
    expect(defs.get("data.map_fields")!.config.safeParse({ mapping: {} }).success).toBe(false);
  });
  it("filter keeps matching items and rejects an incomplete comparison", async () => {
    const items = [{ qty: 5, s: "red" }, { qty: 20, s: "blue" }, { s: "red" }];
    expect(await run("data.filter", { items }, { field: "qty", op: "gt", value: 10 })).toEqual({ output: { items: [items[1]], count: 1 } });
    expect(await run("data.filter", { items }, { field: "s", op: "eq", value: "red" })).toMatchObject({ output: { count: 2 } });
    expect(await run("data.filter", { items }, { field: "qty", op: "exists" })).toMatchObject({ output: { count: 2 } });
    expect(defs.get("data.filter")!.validate!({ field: "qty", op: "gt" } as never, {})).toHaveLength(1);
    await expect(run("data.filter", { items: "x" }, { field: "qty", op: "exists" })).rejects.toBeInstanceOf(PermanentError);
  });
  it("filter keeps items whose field is missing, and items whose date is older than some hours", async () => {
    const items = [{ id: 1, po: "A", reminders: [], at: "2027-01-01T00:00:00Z" }, { id: 2, reminders: [{}], at: "2027-01-10T11:00:00Z" }, { id: 3, po: "  ", at: "not a date" }, { id: 4, po: null }];
    const withNow = (now: string) => ({ ...ctx, log() {}, now: new Date(now) }) as unknown as NodeContext;
    const exec = async (cfg: unknown, now = "2027-01-10T12:00:00Z") => impls.get("data.filter")!.execute(withNow(now), { items } as never, defs.get("data.filter")!.config.parse(cfg) as never) as Promise<{ output: { items: { id: number }[]; count: number } }>;
    expect((await exec({ field: "po", op: "missing" })).output.items.map((i) => i.id)).toEqual([2, 3, 4]);
    expect((await exec({ field: "reminders", op: "missing" })).output.items.map((i) => i.id)).toEqual([1, 3, 4]);
    expect((await exec({ field: "at", op: "older_than_hours", value: 48 })).output.items.map((i) => i.id)).toEqual([1]);
    expect((await exec({ field: "at", op: "older_than_hours", value: 0.5 })).output.items.map((i) => i.id)).toEqual([1, 2]);
    expect((await exec({ field: "at", op: "older_than_hours", value: 48 }, "2027-01-02T00:00:00Z")).output.count).toBe(0);
    expect(defs.get("data.filter")!.validate!({ field: "at", op: "older_than_hours" } as never, {})).toHaveLength(1);
    expect(defs.get("data.filter")!.validate!({ field: "at", op: "older_than_hours", value: "soon" } as never, {})).toHaveLength(1);
    expect(defs.get("data.filter")!.validate!({ field: "po", op: "missing" } as never, {})).toEqual([]);
  });
  it("set values builds an object from fixed values, on top of an optional source", async () => {
    expect(await run("data.set_fields", { source: { orderId: "o1", language: "en" } }, { values: { language: "ur", purpose: "status_update", urgent: true, count: 3 } })).toEqual({ output: { orderId: "o1", language: "ur", purpose: "status_update", urgent: true, count: 3 } });
    expect(await run("data.set_fields", {}, { values: { focus: "overview" } })).toEqual({ output: { focus: "overview" } });
    expect(await run("data.set_fields", { source: ["not", "an", "object"] }, { values: { a: "b" } })).toEqual({ output: { a: "b" } });
    expect(defs.get("data.set_fields")!.config.safeParse({ values: {} }).success).toBe(false);
    expect(defs.get("data.set_fields")!.config.safeParse({ values: { "bad name": "x" } }).success).toBe(false);
    expect(defs.get("data.set_fields")!.config.safeParse({ values: { a: { nested: 1 } } }).success).toBe(false);
  });
  it("aggregate counts, sums, averages and refuses an empty min", async () => {
    const items = [{ q: 2 }, { q: 4 }, { q: "x" }, {}];
    expect(await run("data.aggregate", { items }, { op: "count" })).toEqual({ output: { value: 4, count: 4 } });
    expect(await run("data.aggregate", { items }, { op: "sum", field: "q" })).toEqual({ output: { value: 6, count: 2 } });
    expect(await run("data.aggregate", { items }, { op: "avg", field: "q" })).toEqual({ output: { value: 3, count: 2 } });
    expect(await run("data.aggregate", { items: [] }, { op: "sum", field: "q" })).toEqual({ output: { value: 0, count: 0 } });
    await expect(run("data.aggregate", { items: [] }, { op: "max", field: "q" })).rejects.toBeInstanceOf(PermanentError);
    expect(defs.get("data.aggregate")!.validate!({ op: "sum" } as never, {})).toHaveLength(1);
  });
  it("validate picks valid or invalid and names what is missing", async () => {
    expect(await run("data.validate", { data: { a: "x", b: 0 } }, { required: ["a", "b"] })).toEqual({ output: { missing: [] }, port: "valid" });
    expect(await run("data.validate", { data: { a: " ", b: null } }, { required: ["a", "b", "c"] })).toEqual({ output: { missing: ["a", "b", "c"] }, port: "invalid" });
  });
});

describe("node catalog", () => {
  const cat = nodeCatalog(defs, impls);
  it("lists every registered type once, all runnable, with a config JSON Schema", () => {
    expect(cat.map((c) => c.type)).toEqual(defs.list().map((d) => d.type));
    expect(cat.every((c) => c.runnable)).toBe(true);
    const wait = cat.find((c) => c.type === "control.wait")!;
    expect(wait.configSchema).toMatchObject({ type: "object", properties: { ms: { type: "integer" } } });
    expect(wait.inputs).toEqual(["in"]); expect(wait.outputs).toEqual(["default"]);
    expect(cat.find((c) => c.type === "approval.human")!.configDefaults).toMatchObject({ assigneeRole: "manager" });
    expect(cat.find((c) => c.type === "trigger.event")!.outputDependsOnConfig).toBe(true);
  });
  it("marks a type runnable only when its implementation matches", () => {
    const { defs: d2, impls: i2 } = testRegistry();
    const broken = nodeCatalog(d2, { get: () => undefined } as never);
    expect(broken.find((c) => c.type === "data.filter")!.runnable).toBe(false);
    expect(broken.find((c) => c.type === "control.wait")!.runnable).toBe(true);
    void i2;
  });
});
