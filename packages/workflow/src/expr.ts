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

const FUNCTIONS: Record<string, number | [number, number]> = {
  len: 1, lower: 1, upper: 1, contains: 2, startsWith: 2, endsWith: 2, coalesce: [1, 8], exists: 1, number: 1, string: 1, min: [1, 8], max: [1, 8], abs: 1,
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
        const arity = FUNCTIONS[t.v];
        if (!arity) throw new ExprError(`Unknown function ${t.v}`, t.at);
        p++; const args: Ast[] = [];
        while (!isOp(")")) { args.push(or()); if (isOp(",")) p++; else break; }
        eat(")");
        const [lo, hi] = typeof arity === "number" ? [arity, arity] : arity;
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

export function evaluate(ast: Ast, ctx: Record<string, unknown>): Json {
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
          case "contains": return typeof v[0] === "string" ? v[0].includes(String(v[1] ?? "")) : Array.isArray(v[0]) ? v[0].some((x) => JSON.stringify(x) === JSON.stringify(v[1])) : false;
          case "startsWith": return String(v[0] ?? "").startsWith(String(v[1] ?? ""));
          case "endsWith": return String(v[0] ?? "").endsWith(String(v[1] ?? ""));
          case "coalesce": return v.find((x) => x !== null && x !== undefined) ?? null;
          case "exists": return v[0] !== null && v[0] !== undefined;
          case "number": { const n = Number(v[0]); return Number.isNaN(n) ? null : n; }
          case "string": return v[0] === null || v[0] === undefined ? "" : typeof v[0] === "object" ? JSON.stringify(v[0]) : String(v[0]);
          case "min": return Math.min(...v.map((x) => num(x, "min")));
          case "max": return Math.max(...v.map((x) => num(x, "max")));
          case "abs": return Math.abs(num(v[0], "abs"));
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
export const evalExpr = (src: string, ctx: Record<string, unknown>): Json => evaluate(compile(src), ctx);
export const test = (src: string, ctx: Record<string, unknown>): boolean => truthy(evalExpr(src, ctx));
