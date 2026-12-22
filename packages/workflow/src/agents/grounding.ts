/**
 * "The LLM never writes numbers" (AGENTS.md rule 3), applied to agent output. A model may only repeat a number that it was given: it
 * appears in the task input or in a tool result. Anything else (a sum, a percentage, a count, a date it worked out) is refused and the
 * model is told which value, so it can quote the source instead. This is a check on the text, not proof of meaning; it stops invented
 * figures, not misread ones.
 */

const NUMBER = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;
const norm = (raw: string) => { const n = Number(raw.replace(/,/g, "")); return Number.isFinite(n) ? String(n) : raw; };

/** Every number written in a piece of text, in one normal form ("1,200" and "1200" and "01200" are the same number). */
export function numbersIn(text: string): string[] { return (text.match(NUMBER) ?? []).map(norm); }

/** The numbers that appear anywhere in these values (strings and numbers, at any depth). */
export function numbersOf(...values: unknown[]): Set<string> {
  const out = new Set<string>();
  const walk = (v: unknown, depth: number) => {
    if (depth > 12) return;
    if (typeof v === "number" && Number.isFinite(v)) out.add(String(v));
    else if (typeof v === "string") for (const n of numbersIn(v)) out.add(n);
    else if (Array.isArray(v)) for (const x of v) walk(x, depth + 1);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { for (const n of numbersIn(k)) out.add(n); walk(x, depth + 1); }
  };
  for (const v of values) walk(v, 0);
  return out;
}

export interface Ungrounded { path: string; value: string }

/** Numbers in `output` that are not in `known`. Fields named in `exemptKeys` (a confidence, say) may hold a number of the model's own. */
export function ungroundedNumbers(output: unknown, known: ReadonlySet<string>, exemptKeys: ReadonlySet<string> = new Set()): Ungrounded[] {
  const bad: Ungrounded[] = [];
  const walk = (v: unknown, path: string, key: string | null, depth: number) => {
    if (depth > 12 || bad.length >= 10) return;
    if (key && exemptKeys.has(key)) return;
    if (typeof v === "number") { if (Number.isFinite(v) && !known.has(String(v))) bad.push({ path, value: String(v) }); }
    else if (typeof v === "string") { for (const n of new Set(numbersIn(v))) if (!known.has(n)) bad.push({ path, value: n }); }
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`, key, depth + 1));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k, k, depth + 1);
  };
  walk(output, "", null, 0);
  return bad;
}
