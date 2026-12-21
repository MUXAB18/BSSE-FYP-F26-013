import { describe, expect, it } from "vitest";
import { z } from "zod";
import { checkImplementations, createDefaultRegistry, DefinitionRegistry, ImplementationRegistry, NO_RETRY, t, type NodeDefinition } from "./index";
import { testRegistry } from "./testkit";

const base = (over: Partial<NodeDefinition> = {}): NodeDefinition => ({
  type: "demo.thing", version: 1, compatibleFrom: 1, name: "Thing", category: "processing", description: "d", input: t.object({}), output: t.object({}),
  config: z.object({}), inputs: ["in"], outputs: ["default"], sideEffect: "none", timeoutMs: 1000, retry: NO_RETRY, execution: "handler", ...over,
});

describe("node registry", () => {
  it("registers a new node type without touching the engine, and lists it for an editor", () => {
    const r = createDefaultRegistry();
    const before = r.list().length;
    r.register(base());
    expect(r.list()).toHaveLength(before + 1);
    expect(r.get("demo.thing")?.category).toBe("processing");
    expect(r.list().every((d) => d.name && d.description && d.timeoutMs > 0 && d.retry.maxAttempts >= 1)).toBe(true);
  });
  it("refuses unusable definitions at start-up", () => {
    const r = new DefinitionRegistry();
    r.register(base());
    expect(() => r.register(base())).toThrow(/already registered/);
    expect(() => r.register(base({ type: "Bad Type" }))).toThrow(/lowercase/);
    expect(() => r.register(base({ type: "a.b", input: t.string() }))).toThrow(/object schema/);
    expect(() => r.register(base({ type: "a.c", version: 1, compatibleFrom: 3 }))).toThrow(/version/);
    expect(() => r.register(base({ type: "a.d", category: "terminal", outputs: ["default"] }))).toThrow(/terminal/);
    expect(() => r.register(base({ type: "a.e", category: "trigger", inputs: ["in"] }))).toThrow(/trigger/);
    expect(() => r.register(base({ type: "a.f", inputs: [] }))).toThrow(/input handle/);
    expect(() => r.register(base({ type: "a.g", sideEffect: "external", retry: { maxAttempts: 3, backoff: "fixed", initialMs: 1, maxMs: 1 } }))).toThrow(/ambiguous/);
  });
  it("outputs can depend on configuration", () => {
    const r = createDefaultRegistry();
    expect(r.outputOf("trigger.event", { topic: "report.approved" })).toMatchObject({ kind: "object" });
    expect(r.outputOf("trigger.event", { topic: "nothing.yet" }).kind).toBe("any");
  });
});

describe("definitions are separate from implementations", () => {
  it("every node that needs code has it, at the right version", () => {
    const { defs, impls } = testRegistry();
    expect(checkImplementations(defs, impls)).toEqual([]);
  });
  it("reports a definition with no handler, a version mismatch, a stray handler and a handler on an engine node", () => {
    const { defs, impls } = testRegistry();
    defs.register(base({ type: "demo.orphan" }));
    defs.register(base({ type: "demo.stale", version: 2 }));
    impls.register({ type: "demo.stale", version: 1, execute: () => ({ output: {} }) });
    impls.register({ type: "demo.ghost", version: 1, execute: () => ({ output: {} }) });
    impls.register({ type: "control.branch", version: 1, execute: () => ({ output: {} }) });
    const problems = checkImplementations(defs, impls).join("\n");
    expect(problems).toMatch(/demo.orphan has no implementation/);
    expect(problems).toMatch(/demo.stale is version 2 but its implementation is version 1/);
    expect(problems).toMatch(/demo.ghost has no definition/);
    expect(problems).toMatch(/control.branch is run by the engine/);
  });
  it("refuses a second handler for one type", () => {
    const { impls } = testRegistry();
    expect(() => impls.register({ type: "test.record", version: 2, execute: () => ({ output: {} }) })).toThrow(/already registered/);
  });
});
