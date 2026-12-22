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
