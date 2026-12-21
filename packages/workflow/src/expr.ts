import { lookup, t, type Schema } from "./schema";
/**
 * Exora's own expression language for workflow conditions, filters and decision rules.
 * No eval, no Function, no property access outside the data it is given. Bounded in size and in work done.
 *
 *   trigger.customer.reportMode == "auto_send" && nodes.verify.output.passed
 *   len(nodes.facts.output.lots) > 0 || coalesce(trigger.urgent, false)
 *
 * Operators (low to high precedence): ||  &&  == !=  < <= > >= in  + -  * / %  ! -(unary).
 */
export class ExprError extends Error {
  constructor(message: string, readonly at = -1) { super(message); this.name = "ExprError"; }
}

export const EXPR_LIMITS = { sourceChars: 500, astNodes: 200, steps: 2000, pathDepth: 8 } as const;

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type Ast =
  | { k: "lit"; v: Json }
  | { k: "path"; parts: (string | number)[] }
  | { k: "un"; op: "!" | "-"; a: Ast }
  | { k: "bin"; op: string; a: Ast; b: Ast }
  | { k: "call"; fn: string; args: Ast[] }
  | { k: "list"; items: Ast[] };

type Tok = { t: "num" | "str" | "id" | "op" | "end"; v: string; at: number };
const OPS = ["&&", "||", "==", "!=", "<=", ">=", "<", ">", "+", "-", "*", "/", "%", "!", "(", ")", "[", "]", ",", "."];
const BLOCKED = new Set(["__proto__", "constructor", "prototype"]);

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === " " || c === "\t" || c === "\n") { i++; continue; }
    if (/[0-9]/.test(c)) { const m = /^\d+(\.\d+)?/.exec(src.slice(i))!; out.push({ t: "num", v: m[0], at: i }); i += m[0].length; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1, s = "";
      while (j < src.length && src[j] !== c) { if (src[j] === "\\" && j + 1 < src.length) { j++; s += src[j] === "n" ? "\n" : src[j]; } else s += src[j]; j++; }
      if (src[j] !== c) throw new ExprError("Unterminated string", i);
      out.push({ t: "str", v: s, at: i }); i = j + 1; continue;
    }
    if (/[A-Za-z_]/.test(c)) { const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!; out.push({ t: "id", v: m[0], at: i }); i += m[0].length; continue; }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new ExprError(`Unexpected character "${c}"`, i);
    out.push({ t: "op", v: op, at: i }); i += op.length;
  }
  out.push({ t: "end", v: "", at: src.length });
  return out;
}

type Kind = "any" | "string" | "number" | "boolean" | "datetime" | "array";
interface FnSig { args: readonly Kind[]; /** Arguments from this position on are optional. */ optionalFrom?: number; variadic?: boolean; returns: (argTypes: Schema[]) => Schema }
const num = t.number(), str = t.string(), bool = t.boolean(), dt = t.datetime();
/** Every function an expression may call. Adding one means adding it here and in `callFn` below, nowhere else. */
export const FUNCTIONS: Record<string, FnSig> = {
  len: { args: ["any"], returns: () => num },
  lower: { args: ["string"], returns: () => str }, upper: { args: ["string"], returns: () => str }, trim: { args: ["string"], returns: () => str },
  contains: { args: ["any", "any"], returns: () => bool },
  startsWith: { args: ["string", "string"], returns: () => bool }, endsWith: { args: ["string", "string"], returns: () => bool },
  replace: { args: ["string", "string", "string"], returns: () => str },
  substring: { args: ["string", "number", "number"], optionalFrom: 2, returns: () => str },
  split: { args: ["string", "string"], returns: () => t.array(str) },
  join: { args: ["array", "string"], optionalFrom: 1, returns: () => str },
  coalesce: { args: ["any"], variadic: true, returns: (a) => a[0] ?? t.any() },
  exists: { args: ["any"], returns: () => bool },
  number: { args: ["any"], returns: () => num }, string: { args: ["any"], returns: () => str },
  min: { args: ["number"], variadic: true, returns: () => num }, max: { args: ["number"], variadic: true, returns: () => num },
  abs: { args: ["number"], returns: () => num }, floor: { args: ["number"], returns: () => num }, ceil: { args: ["number"], returns: () => num },
  round: { args: ["number", "number"], optionalFrom: 1, returns: () => num },
  now: { args: [], returns: () => dt }, date: { args: ["any"], returns: () => dt },
  addDays: { args: ["datetime", "number"], returns: () => dt }, addHours: { args: ["datetime", "number"], returns: () => dt },
  diffDays: { args: ["datetime", "datetime"], returns: () => num }, diffHours: { args: ["datetime", "datetime"], returns: () => num },
  before: { args: ["datetime", "datetime"], returns: () => bool }, after: { args: ["datetime", "datetime"], returns: () => bool },
};

export function parse(src: string): Ast {
  if (src.length > EXPR_LIMITS.sourceChars) throw new ExprError(`Expression is longer than ${EXPR_LIMITS.sourceChars} characters`);
  const toks = tokenize(src);
  let p = 0, count = 0;
  const peek = () => toks[p];
  const isOp = (v: string) => peek().t === "op" && peek().v === v;
  const eat = (v: string) => { if (!isOp(v)) throw new ExprError(`Expected "${v}"`, peek().at); p++; };
  const node = <T extends Ast>(a: T): T => { if (++count > EXPR_LIMITS.astNodes) throw new ExprError("Expression is too complex"); return a; };

  const level = (ops: string[], next: () => Ast): Ast => {
    let a = next();
    while (peek().t === "op" && ops.includes(peek().v) || (ops.includes("in") && peek().t === "id" && peek().v === "in")) {
      const op = toks[p++].v;
      a = node({ k: "bin", op, a, b: next() });
    }
    return a;
  };
  const primary = (): Ast => {
    const t = peek();
    if (t.t === "num") { p++; return node({ k: "lit", v: Number(t.v) }); }
    if (t.t === "str") { p++; return node({ k: "lit", v: t.v }); }
    if (isOp("(")) { p++; const e = or(); eat(")"); return e; }
    if (isOp("[")) { p++; const items: Ast[] = []; while (!isOp("]")) { items.push(or()); if (isOp(",")) p++; else break; } eat("]"); return node({ k: "list", items }); }
    if (t.t === "id") {
      p++;
      if (t.v === "true" || t.v === "false") return node({ k: "lit", v: t.v === "true" });
      if (t.v === "null") return node({ k: "lit", v: null });
      if (isOp("(")) {
        const sig = FUNCTIONS[t.v];
        if (!sig || !Object.hasOwn(FUNCTIONS, t.v)) throw new ExprError(`Unknown function ${t.v}`, t.at);
        p++; const args: Ast[] = [];
        while (!isOp(")")) { args.push(or()); if (isOp(",")) p++; else break; }
        eat(")");
        const lo = sig.variadic ? 1 : sig.optionalFrom ?? sig.args.length, hi = sig.variadic ? 8 : sig.args.length;
        if (args.length < lo || args.length > hi) throw new ExprError(`${t.v} takes ${lo === hi ? lo : `${lo} to ${hi}`} arguments`, t.at);
        return node({ k: "call", fn: t.v, args });
      }
      const parts: (string | number)[] = [t.v];
      for (;;) {
        if (isOp(".")) { p++; const n = peek(); if (n.t !== "id") throw new ExprError("Expected a name after \".\"", n.at); p++; parts.push(n.v); }
        else if (isOp("[")) { p++; const n = peek(); if (n.t === "num") parts.push(Number(n.v)); else if (n.t === "str") parts.push(n.v); else throw new ExprError("Expected an index", n.at); p++; eat("]"); }
        else break;
      }
      if (parts.length > EXPR_LIMITS.pathDepth) throw new ExprError("Path is too deep", t.at);
      if (parts.some((x) => typeof x === "string" && BLOCKED.has(x))) throw new ExprError("That name is not allowed", t.at);
      return node({ k: "path", parts });
    }
    throw new ExprError(t.t === "end" ? "Expression ended early" : `Unexpected "${t.v}"`, t.at);
  };
  const unary = (): Ast => { if (isOp("!") || isOp("-")) { const op = toks[p++].v as "!" | "-"; return node({ k: "un", op, a: unary() }); } return primary(); };
  const mul = () => level(["*", "/", "%"], unary);
  const add = () => level(["+", "-"], mul);
  const cmp = () => level(["<", "<=", ">", ">=", "in"], add);
  const eq = () => level(["==", "!="], cmp);
  const and = () => level(["&&"], eq);
  const or = (): Ast => level(["||"], and);
  const ast = or();
  if (peek().t !== "end") throw new ExprError(`Unexpected "${peek().v}"`, peek().at);
  return ast;
}

/** The data paths an expression reads, as dotted strings. Used to check that a node only reads upstream outputs. */
export function pathsOf(ast: Ast, out: (string | number)[][] = []): (string | number)[][] {
  switch (ast.k) {
    case "path": out.push(ast.parts); break;
    case "un": pathsOf(ast.a, out); break;
    case "bin": pathsOf(ast.a, out); pathsOf(ast.b, out); break;
    case "call": ast.args.forEach((a) => pathsOf(a, out)); break;
    case "list": ast.items.forEach((a) => pathsOf(a, out)); break;
  }
  return out;
}

const truthy = (v: Json | undefined) => v !== null && v !== undefined && v !== false && v !== 0 && v !== "";

export interface EvalOptions {
  /** The instant `now()` returns. The runtime passes the execution's start, so a replay computes the same answers. */
  now?: Date;
}

const toDate = (v: Json | undefined, what: string): Date => {
  const d = typeof v === "string" || typeof v === "number" ? new Date(v) : null;
  if (!d || Number.isNaN(d.getTime())) throw new ExprError(`${what} needs a valid date`);
  return d;
};
const iso = (d: Date) => d.toISOString();

export function evaluate(ast: Ast, ctx: Record<string, unknown>, opts: EvalOptions = {}): Json {
  let steps = 0;
  const tick = () => { if (++steps > EXPR_LIMITS.steps) throw new ExprError("Expression took too many steps"); };
  const num = (v: Json | undefined, what: string): number => { if (typeof v !== "number" || Number.isNaN(v)) throw new ExprError(`${what} needs a number`); return v; };
  const run = (a: Ast): Json => {
    tick();
    switch (a.k) {
      case "lit": return a.v;
      case "list": return a.items.map(run);
      case "path": {
        let cur: unknown = ctx;
        for (const part of a.parts) {
          if (cur === null || cur === undefined || typeof cur !== "object") return null;
          if (typeof part === "string" && !Object.hasOwn(cur, part)) return null;
          cur = (cur as Record<string | number, unknown>)[part];
        }
        return (cur === undefined ? null : cur) as Json;
      }
      case "un": { const v = run(a.a); return a.op === "!" ? !truthy(v) : -num(v, "-"); }
      case "bin": {
        if (a.op === "&&") { const l = run(a.a); return truthy(l) ? truthy(run(a.b)) : false; }
        if (a.op === "||") { const l = run(a.a); return truthy(l) ? true : truthy(run(a.b)); }
        const l = run(a.a), r = run(a.b);
        switch (a.op) {
          case "==": return JSON.stringify(l) === JSON.stringify(r);
          case "!=": return JSON.stringify(l) !== JSON.stringify(r);
          case "<": case "<=": case ">": case ">=": {
            if (typeof l === "number" && typeof r === "number") return a.op === "<" ? l < r : a.op === "<=" ? l <= r : a.op === ">" ? l > r : l >= r;
            if (typeof l === "string" && typeof r === "string") return a.op === "<" ? l < r : a.op === "<=" ? l <= r : a.op === ">" ? l > r : l >= r;
            return false;
          }
          case "in": return Array.isArray(r) ? r.some((x) => JSON.stringify(x) === JSON.stringify(l)) : typeof r === "string" && typeof l === "string" ? r.includes(l) : false;
          case "+": return typeof l === "string" || typeof r === "string" ? `${l ?? ""}${r ?? ""}` : num(l, "+") + num(r, "+");
          case "-": return num(l, "-") - num(r, "-");
          case "*": return num(l, "*") * num(r, "*");
          case "/": { const d = num(r, "/"); if (d === 0) throw new ExprError("Division by zero"); return num(l, "/") / d; }
          case "%": { const d = num(r, "%"); if (d === 0) throw new ExprError("Division by zero"); return num(l, "%") % d; }
        }
        throw new ExprError(`Unknown operator ${a.op}`);
      }
      case "call": {
        const v = a.args.map(run);
        switch (a.fn) {
          case "len": return typeof v[0] === "string" || Array.isArray(v[0]) ? v[0].length : v[0] && typeof v[0] === "object" ? Object.keys(v[0]).length : 0;
          case "lower": return String(v[0] ?? "").toLowerCase();
          case "upper": return String(v[0] ?? "").toUpperCase();
          case "trim": return String(v[0] ?? "").trim();
          case "contains": return typeof v[0] === "string" ? v[0].includes(String(v[1] ?? "")) : Array.isArray(v[0]) ? v[0].some((x) => JSON.stringify(x) === JSON.stringify(v[1])) : false;
          case "startsWith": return String(v[0] ?? "").startsWith(String(v[1] ?? ""));
          case "endsWith": return String(v[0] ?? "").endsWith(String(v[1] ?? ""));
          case "replace": return String(v[0] ?? "").split(String(v[1] ?? "")).join(String(v[2] ?? ""));   // plain text, never a pattern
          case "substring": return String(v[0] ?? "").substring(num(v[1], "substring"), v[2] === undefined ? undefined : num(v[2], "substring"));
          case "split": return String(v[0] ?? "").split(String(v[1] ?? "")).slice(0, 1000);
          case "join": return Array.isArray(v[0]) ? v[0].map((x) => (typeof x === "object" ? JSON.stringify(x) : String(x ?? ""))).join(v[1] === undefined ? "," : String(v[1])) : "";
          case "coalesce": return v.find((x) => x !== null && x !== undefined) ?? null;
          case "exists": return v[0] !== null && v[0] !== undefined;
          case "number": { const n = Number(v[0]); return Number.isNaN(n) ? null : n; }
          case "string": return v[0] === null || v[0] === undefined ? "" : typeof v[0] === "object" ? JSON.stringify(v[0]) : String(v[0]);
          case "min": return Math.min(...v.map((x) => num(x, "min")));
          case "max": return Math.max(...v.map((x) => num(x, "max")));
          case "abs": return Math.abs(num(v[0], "abs"));
          case "floor": return Math.floor(num(v[0], "floor"));
          case "ceil": return Math.ceil(num(v[0], "ceil"));
          case "round": { const d = v[1] === undefined ? 0 : num(v[1], "round"); const m = 10 ** Math.min(Math.max(d, 0), 10); return Math.round(num(v[0], "round") * m) / m; }
          case "now": if (!opts.now) throw new ExprError("now() is not available here"); return iso(opts.now);
          case "date": return iso(toDate(v[0], "date"));
          case "addDays": return iso(new Date(toDate(v[0], "addDays").getTime() + num(v[1], "addDays") * 86_400_000));
          case "addHours": return iso(new Date(toDate(v[0], "addHours").getTime() + num(v[1], "addHours") * 3_600_000));
          case "diffDays": return (toDate(v[0], "diffDays").getTime() - toDate(v[1], "diffDays").getTime()) / 86_400_000;
          case "diffHours": return (toDate(v[0], "diffHours").getTime() - toDate(v[1], "diffHours").getTime()) / 3_600_000;
          case "before": return toDate(v[0], "before").getTime() < toDate(v[1], "before").getTime();
          case "after": return toDate(v[0], "after").getTime() > toDate(v[1], "after").getTime();
        }
        throw new ExprError(`Unknown function ${a.fn}`);
      }
    }
  };
  return run(ast);
}

const cache = new Map<string, Ast>();
/** Parse once, reuse. Cache is bounded so a hostile workflow cannot grow it without limit. */
export function compile(src: string): Ast {
  const hit = cache.get(src);
  if (hit) return hit;
  const ast = parse(src);
  if (cache.size > 2000) cache.clear();
  cache.set(src, ast);
  return ast;
}
export const evalExpr = (src: string, ctx: Record<string, unknown>, opts?: EvalOptions): Json => evaluate(compile(src), ctx, opts);
export const test = (src: string, ctx: Record<string, unknown>, opts?: EvalOptions): boolean => truthy(evalExpr(src, ctx, opts));

/**
 * Works out what an expression produces without running it, given the shape of the data it can read.
 * Used at design time: it finds misspelt fields, wrong argument types and values that do not fit the node they feed.
 * `errors` are certain mistakes; `maybeMissing` lists paths that exist but are optional (the value may be null).
 */
export function inferType(ast: Ast, scope: Schema): { schema: Schema; errors: string[]; maybeMissing: string[] } {
  const errors: string[] = [], maybeMissing: string[] = [];
  const kindOk = (s: Schema, want: Kind) => want === "any" || s.kind === "any" || s.kind === want || (want === "datetime" && s.kind === "string") || (want === "string" && s.kind === "datetime");
  const go = (a: Ast): Schema => {
    switch (a.k) {
      case "lit": return a.v === null ? t.any() : typeof a.v === "string" ? t.string() : typeof a.v === "number" ? t.number() : typeof a.v === "boolean" ? t.boolean() : t.any();
      case "list": { const items = a.items.map(go); return t.array(items[0] ?? t.any()); }
      case "path": {
        const r = lookup(scope, a.parts);
        if (!r) { errors.push(`Unknown field ${a.parts.join(".")}`); return t.any(); }
        if (r.optional && r.schema.kind !== "any") maybeMissing.push(a.parts.join("."));
        return r.schema;
      }
      case "un": { const x = go(a.a); if (a.op === "-" && !kindOk(x, "number")) errors.push("- needs a number"); return a.op === "!" ? t.boolean() : t.number(); }
      case "bin": {
        const l = go(a.a), r = go(a.b);
        if (["&&", "||", "==", "!=", "in"].includes(a.op)) return t.boolean();
        if (["<", "<=", ">", ">="].includes(a.op)) {
          const ok = (l.kind === "any" || r.kind === "any") || (kindOk(l, "number") && kindOk(r, "number") && l.kind === r.kind) || (["string", "datetime"].includes(l.kind) && ["string", "datetime"].includes(r.kind));
          if (!ok) errors.push(`Cannot compare ${describe2(l)} with ${describe2(r)}`);
          return t.boolean();
        }
        if (a.op === "+") {
          if (l.kind === "string" || r.kind === "string") return t.string();
          if ((l.kind === "any" || l.kind === "number") && (r.kind === "any" || r.kind === "number")) return l.kind === "any" && r.kind === "any" ? t.any() : t.number();
          errors.push(`Cannot add ${describe2(l)} and ${describe2(r)}`); return t.any();
        }
        if (!kindOk(l, "number") || !kindOk(r, "number") || l.kind === "datetime" || r.kind === "datetime") errors.push(`${a.op} needs numbers`);
        return t.number();
      }
      case "call": {
        const sig = FUNCTIONS[a.fn], types = a.args.map(go);
        types.forEach((x, i) => { const want = sig.variadic ? sig.args[0] : sig.args[i]; if (want && !kindOk(x, want)) errors.push(`${a.fn}: argument ${i + 1} is ${describe2(x)} but ${want} is needed`); });
        return sig.returns(types);
      }
    }
  };
  const schema = go(ast);
  return { schema, errors, maybeMissing };
}
const describe2 = (s: Schema) => s.kind === "array" ? "a list" : s.kind === "object" ? "an object" : s.kind;
