import { describe, expect, it } from "vitest";
import { compile, evalExpr, ExprError, inferType, t } from "./index";

const ctx = { trigger: { mode: "auto_send", qty: 40, tags: ["a", "b"], at: "2026-12-21T08:00:00.000Z", name: "  Nordball  " }, nodes: { v: { output: { passed: true } } } };
const NOW = new Date("2026-12-21T12:00:00.000Z");

describe("expressions: evaluation", () => {
  it("reads trigger payloads and earlier node outputs, compares and combines", () => {
    expect(evalExpr('trigger.mode == "auto_send" && nodes.v.output.passed', ctx)).toBe(true);
    expect(evalExpr("trigger.qty * 2 + 1 > 80", ctx)).toBe(true);
    expect(evalExpr('"b" in trigger.tags', ctx)).toBe(true);
    expect(evalExpr("len(trigger.tags) == 2 && coalesce(trigger.missing, 7) == 7", ctx)).toBe(true);
    expect(evalExpr("trigger.nope.deeper", ctx)).toBe(null);
  });
  it("strings", () => {
    expect(evalExpr("trim(trigger.name)", ctx)).toBe("Nordball");
    expect(evalExpr('upper(trim(trigger.name)) + "!"', ctx)).toBe("NORDBALL!");
    expect(evalExpr('replace("a-b-c", "-", "+")', ctx)).toBe("a+b+c");
    expect(evalExpr("substring(\"abcdef\", 1, 3)", ctx)).toBe("bc");
    expect(evalExpr('join(split("a,b,c", ","), " | ")', ctx)).toBe("a | b | c");
    expect(evalExpr('startsWith(trim(trigger.name), "Nord") && contains(trigger.name, "ball")', ctx)).toBe(true);
  });
  it("numbers", () => {
    expect(evalExpr("round(2.346, 2)", ctx)).toBe(2.35);
    expect(evalExpr("floor(2.9) + ceil(2.1) + abs(-4) + min(5, 3) + max(1, 2)", ctx)).toBe(2 + 3 + 4 + 3 + 2);
    expect(evalExpr("10 % 4", ctx)).toBe(2);
    expect(() => evalExpr("1 / 0", ctx)).toThrow(/zero/);
  });
  it("dates, with a fixed 'now' so a replay gives the same answer", () => {
    expect(evalExpr("now()", ctx, { now: NOW })).toBe("2026-12-21T12:00:00.000Z");
    expect(evalExpr("diffHours(now(), trigger.at)", ctx, { now: NOW })).toBe(4);
    expect(evalExpr("addDays(trigger.at, 2)", ctx)).toBe("2026-12-23T08:00:00.000Z");
    expect(evalExpr("after(now(), addHours(trigger.at, 3))", ctx, { now: NOW })).toBe(true);
    expect(evalExpr("before(now(), trigger.at)", ctx, { now: NOW })).toBe(false);
    expect(evalExpr("diffDays(date(\"2026-12-25\"), date(\"2026-12-21\"))", ctx)).toBe(4);
    expect(() => evalExpr("now()", ctx)).toThrow(/not available/);
    expect(() => evalExpr('date("not a date")', ctx)).toThrow(/valid date/);
  });
  it("is safe: no prototype access, no code, bounded", () => {
    expect(() => evalExpr("trigger.__proto__", ctx)).toThrow(ExprError);
    expect(() => evalExpr("constructor.prototype", ctx)).toThrow(ExprError);
    expect(() => evalExpr("process.exit(1)", ctx)).toThrow(ExprError);
    expect(() => evalExpr("toString()", ctx)).toThrow(ExprError);
    expect(() => evalExpr("(function(){})()", ctx)).toThrow(ExprError);
    expect(() => evalExpr("1 +", ctx)).toThrow(ExprError);
    expect(() => evalExpr("a".repeat(600), ctx)).toThrow(/longer/);
    expect(() => evalExpr(Array(150).fill("1").join("+"), ctx)).toThrow(/complex/);
    expect(evalExpr("toString", {})).toBe(null);
    expect(() => compile("replace(1, 2)")).toThrow(/arguments/);
  });
});

describe("expressions: type inference", () => {
  const scope = t.object({ trigger: t.req(t.object({ qty: t.req(t.number()), note: t.opt(t.string()), at: t.req(t.datetime()), lots: t.req(t.array(t.string())) })), nodes: t.req(t.object({})) });
  const infer = (src: string) => inferType(compile(src), scope);
  it("infers result kinds", () => {
    expect(infer("trigger.qty * 2").schema.kind).toBe("number");
    expect(infer('trigger.note + "!"').schema.kind).toBe("string");
    expect(infer("trigger.qty > 3 && true").schema.kind).toBe("boolean");
    expect(infer("addDays(trigger.at, 1)").schema.kind).toBe("datetime");
    expect(infer("split(\"a,b\", \",\")").schema).toEqual(t.array(t.string()));
    expect(infer("trigger.lots[0]").schema.kind).toBe("string");
  });
  it("finds mistakes before anything runs", () => {
    expect(infer("trigger.qtty").errors[0]).toMatch(/Unknown field/);
    expect(infer("trigger.qty + trigger.at").errors.length).toBeGreaterThan(0);
    expect(infer("lower(trigger.qty)").errors[0]).toMatch(/string is needed/);
    expect(infer("trigger.qty > trigger.note").errors[0]).toMatch(/Cannot compare/);
    expect(infer("diffDays(trigger.qty, trigger.at)").errors.length).toBeGreaterThan(0);
  });
  it("reports optional fields as possibly empty", () => {
    expect(infer("trigger.note").maybeMissing).toEqual(["trigger.note"]);
    expect(infer("trigger.qty").maybeMissing).toEqual([]);
  });
});
