import { EMAIL_LIMITS, TEMPLATE_VARIABLES, TEMPLATE_VARIABLE_NAMES } from "@exora/shared";

/**
 * Pure email logic (docs/EMAIL_INTEGRATION.md): which `{{variables}}` a template uses, filling them in, and cleaning HTML.
 * No I/O. The same code runs when a template is saved, when it is previewed and when a message is built, so all three agree.
 */

/* ---------- variables ---------- */

const NAME = /^[a-z][a-z0-9_]{0,40}$/;
const STRICT = /\{\{\s*([a-z][a-z0-9_]{0,40})\s*\}\}/g;
const LOOSE = /\{\{([^{}]*)\}\}/g;
const SAMPLE = new Map<string, string>(TEMPLATE_VARIABLES.map((v) => [v.name, v.sample]));

/**
 * Every `{{...}}` in the given texts. `used` are names on the closed list; `unknown` is anything else, including look-alikes such as
 * `{{customer.name}}` or `{{ Customer_Name }}`, so a typo is found when the template is saved and not by a customer.
 */
export function templateVariables(...texts: string[]): { used: string[]; unknown: string[] } {
  const used = new Set<string>(), unknown = new Set<string>();
  for (const t of texts) {
    for (const m of t.matchAll(LOOSE)) {
      const raw = m[1]!.trim();
      if (NAME.test(raw) && TEMPLATE_VARIABLE_NAMES.has(raw)) used.add(raw);
      else unknown.add(raw.slice(0, 40) || "(empty)");
    }
  }
  return { used: [...used], unknown: [...unknown] };
}

/** A variable the template needs has no value. The send stops: a customer must never get "Hello " with a blank where the name belongs. */
export class MissingVariables extends Error {
  constructor(readonly names: string[]) { super(`No value for ${names.map((n) => `{{${n}}}`).join(", ")}, so nothing was sent`); this.name = "MissingVariables"; }
}
export class UnknownVariables extends Error {
  constructor(readonly names: string[]) { super(`Not a known variable: ${names.map((n) => `{{${n}}}`).join(", ")}`); this.name = "UnknownVariables"; }
}

export const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
// eslint-disable-next-line no-control-regex
const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s{2,}/g, " ").trim();

export interface EmailParts { subject: string; bodyHtml: string; bodyText: string }
export interface RenderedEmail { subject: string; html: string; text: string; /** Variables that had no value and were shown with a sample (preview only). */ samples: string[] }

/**
 * Fills a template. Values are escaped where they go into HTML, and the finished HTML is cleaned again, so a value such as
 * `<script>` or `javascript:` cannot become live markup. A name that is not on the list throws UnknownVariables; a name with no value
 * throws MissingVariables, unless `preview` is set, in which case a sample is shown and reported in `samples`.
 */
export function renderEmail(t: EmailParts, values: Record<string, string>, o: { preview?: boolean } = {}): RenderedEmail {
  const { unknown } = templateVariables(t.subject, t.bodyHtml, t.bodyText);
  if (unknown.length) throw new UnknownVariables(unknown);
  const missing = new Set<string>(), samples = new Set<string>();
  const get = (name: string): string => {
    const v = values[name];
    if (v !== undefined && v.trim() !== "") return v;
    if (o.preview) { samples.add(name); return SAMPLE.get(name) ?? ""; }
    missing.add(name); return "";
  };
  const fill = (s: string, enc: (v: string) => string) => s.replace(STRICT, (_m, n: string) => enc(get(n)));
  const subject = oneLine(fill(t.subject, oneLine)).slice(0, EMAIL_LIMITS.subject);
  const html = sanitizeEmailHtml(fill(t.bodyHtml, escapeHtml));
  const filledText = fill(t.bodyText, (v) => v);
  if (missing.size) throw new MissingVariables([...missing]);
  return { subject, html, text: filledText.trim() ? filledText : htmlToText(html), samples: [...samples] };
}

/* ---------- plain text <-> HTML ---------- */

/** Plain text to simple, safe HTML: everything escaped first, then web links made clickable, blank lines become paragraphs. */
export function textToHtml(text: string): string {
  const para = text.replace(/\r\n?/g, "\n").trim().split(/\n{2,}/).map((p) => {
    const safe = escapeHtml(p).replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]/g, (u) => `<a href="${u}">${u}</a>`).replace(/\n/g, "<br>");
    return `<p style="margin:0 0 12px">${safe}</p>`;
  }).join("");
  return `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1a1a1a">${para}</body></html>`;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", colon: ":", tab: "\t", newline: "\n" };
/** Decodes the entities a browser would decode before it looks at a URL, so `&#106;avascript:` is seen for what it is. */
function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1]!.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    return Object.hasOwn(ENTITIES, e.toLowerCase()) ? ENTITIES[e.toLowerCase()]! : m;
  });
}
const stripTags = (s: string) => s.replace(/<[^>]*>/g, "");

/** A readable plain-text version of (already cleaned) HTML, for the text part of a message. */
export function htmlToText(html: string): string {
  const t = html
    .replace(/<(script|style|head|title)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<a\b[^>]*?\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, inner: string) => {
      const label = decodeEntities(stripTags(inner)).trim(), h = decodeEntities(href);
      return !label || label === h ? h : `${label} (${h})`;
    })
    .replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|h[1-6]|table|blockquote|pre|ul|ol)>/gi, "\n\n").replace(/<\/tr>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "- ").replace(/<\/li>/gi, "\n").replace(/<\/t[dh]>/gi, "\t").replace(/<hr\b[^>]*>/gi, "\n---\n");
  return decodeEntities(stripTags(t)).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/* ---------- HTML cleaning ---------- */

const ALLOWED: Record<string, readonly string[]> = {
  a: ["href", "title"], img: ["src", "alt", "width", "height"], table: ["width", "border", "cellpadding", "cellspacing", "align"],
  td: ["colspan", "rowspan", "align", "valign", "width", "height"], th: ["colspan", "rowspan", "align", "valign", "width", "height"],
  p: ["align"], div: ["align"], h1: ["align"], h2: ["align"], h3: ["align"], h4: ["align"],
  span: [], b: [], strong: [], i: [], em: [], u: [], s: [], small: [], sup: [], sub: [], br: [], hr: [], ul: [], ol: [], li: [],
  blockquote: [], pre: [], code: [], thead: [], tbody: [], tfoot: [], tr: [],
};
const GLOBAL_ATTRS = new Set(["style", "dir", "lang"]);
const VOID = new Set(["br", "hr", "img"]);
/** Dropped together with everything inside them. Any other tag that is not allowed is dropped but its text stays (so a void tag such as `embed` takes nothing with it). */
const DROP_WITH_CONTENT = new Set(["script", "style", "iframe", "object", "noscript", "template", "svg", "math", "head", "title", "textarea", "select"]);
const STYLE_PROPS = new Set(["color", "background-color", "background", "font", "font-size", "font-family", "font-weight", "font-style", "text-align", "text-decoration", "line-height", "letter-spacing",
  "margin", "margin-top", "margin-right", "margin-bottom", "margin-left", "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
  "border", "border-top", "border-right", "border-bottom", "border-left", "border-radius", "border-collapse", "border-spacing", "border-color", "border-width", "border-style",
  "width", "max-width", "min-width", "height", "vertical-align", "white-space", "word-break", "direction"]);
const MAX_DEPTH = 100;

// eslint-disable-next-line no-control-regex
const URL_NOISE = /[\u0000-\u0020\u007f-\u009f\u00ad\u200b-\u200f\u2028\u2029\ufeff]/g;
const escAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escText = (s: string) => s.replace(/&(?![a-zA-Z0-9#]{1,32};)/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A web link, mail or phone link. A value that starts with a placeholder passes here and is checked again once it has its real value. */
function urlOk(value: string, schemes: RegExp): boolean {
  const v = value.replace(URL_NOISE, "");
  return v.length > 0 && v.length <= 2000 && (v.startsWith("{{") || schemes.test(v));
}
function cleanStyle(value: string): string | null {
  const keep: string[] = [];
  for (const decl of value.split(";")) {
    const i = decl.indexOf(":");
    if (i < 1) continue;
    const prop = decl.slice(0, i).trim().toLowerCase(), val = decl.slice(i + 1).trim();
    if (!STYLE_PROPS.has(prop) || !val || val.length > 200) continue;
    if (/url\s*\(|expression|javascript|@import|behavior|binding|\\|[<>]/i.test(val)) continue;
    if (!/^[\w\s#.,%()"'/+\-!]*$/.test(val)) continue;
    keep.push(`${prop}:${val}`);
  }
  return keep.length ? keep.join(";") : null;
}
/** The cleaned attribute as ` name="value"`, or null when it is not allowed or its value is not safe. */
function cleanAttr(tag: string, rawName: string, raw: string): string | null {
  const name = rawName.toLowerCase();
  if (!(ALLOWED[tag]?.includes(name) || GLOBAL_ATTRS.has(name))) return null;
  let v = decodeEntities(raw);
  switch (name) {
    case "href": if (!urlOk(v, /^(https?:|mailto:|tel:)/i)) return null; v = v.replace(URL_NOISE, ""); break;
    case "src": if (!urlOk(v, /^https:/i)) return null; v = v.replace(URL_NOISE, ""); break;
    case "style": { const s = cleanStyle(v); if (!s) return null; v = s; break; }
    case "dir": if (!/^(ltr|rtl|auto)$/i.test(v)) return null; break;
    case "lang": if (!/^[a-zA-Z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/.test(v)) return null; break;
    case "width": case "height": if (!/^\d{1,4}%?$/.test(v)) return null; break;
    case "colspan": case "rowspan": case "border": case "cellpadding": case "cellspacing": if (!/^\d{1,3}$/.test(v)) return null; break;
    case "align": if (!/^(left|right|center|justify)$/i.test(v)) return null; break;
    case "valign": if (!/^(top|middle|bottom|baseline)$/i.test(v)) return null; break;
    case "alt": case "title": v = oneLine(v).slice(0, 300); break;
    default: return null;
  }
  return ` ${name}="${escAttr(v)}"`;
}

interface Tag { closing: boolean; name: string; attrs: [string, string][]; selfClose: boolean; end: number }
/** No real tag is longer than this. A cap keeps a flood of broken tags (`<a <a <a ...`) from costing a rescan to the end of the input each. */
const MAX_TAG_LENGTH = 2000;
const isSpace = (c: number) => c === 32 || c === 9 || c === 10 || c === 13 || c === 12;
const isLetter = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isAlnum = (c: number) => isLetter(c) || (c >= 48 && c <= 57);
/**
 * Reads one tag that starts at `i`. A single left-to-right pass with no backtracking and a length cap, so hostile input cannot make it slow.
 * Returns null when it is not a well-formed tag (a stray `<`, a quote that never closes, a tag that is too long); the caller then treats the `<` as text.
 */
function readTag(s: string, i: number): Tag | null {
  const limit = Math.min(s.length, i + MAX_TAG_LENGTH);
  let p = i + 1;
  const closing = s[p] === "/";
  if (closing) p++;
  const nameStart = p;
  while (p < limit && isAlnum(s.charCodeAt(p))) p++;
  if (p === nameStart || !isLetter(s.charCodeAt(nameStart))) return null;
  const name = s.slice(nameStart, p).toLowerCase();
  const attrs: [string, string][] = [];
  let selfClose = false;
  while (p < limit) {
    while (p < limit && isSpace(s.charCodeAt(p))) p++;
    if (p >= limit) return null;
    const c = s[p];
    if (c === ">") return { closing, name, attrs, selfClose, end: p + 1 };
    if (c === "/") { selfClose = true; p++; continue; }
    const a = p;
    while (p < limit && !isSpace(s.charCodeAt(p)) && s[p] !== "=" && s[p] !== ">" && s[p] !== "/" && s[p] !== "<") p++;
    if (p === a) return null;
    const attrName = s.slice(a, p);
    while (p < limit && isSpace(s.charCodeAt(p))) p++;
    let value = "";
    if (s[p] === "=") {
      p++;
      while (p < limit && isSpace(s.charCodeAt(p))) p++;
      const q = s[p];
      if (q === '"' || q === "'") { const close = s.indexOf(q, p + 1); if (close === -1 || close >= limit) return null; value = s.slice(p + 1, close); p = close + 1; }
      else { const v = p; while (p < limit && !isSpace(s.charCodeAt(p)) && s[p] !== ">") p++; value = s.slice(v, p); }
    }
    if (attrs.length < 40) attrs.push([attrName, value]);
  }
  return null;
}

/**
 * Cleans HTML for an email: keeps a fixed set of tags and attributes, drops scripts, styles, frames, forms and event handlers,
 * allows only http(s), mailto and tel links, https images and a short list of harmless style properties. The output is built
 * from the pieces that passed, never by deleting from the input, so what is not on the list cannot slip through. Applying it twice changes nothing.
 */
export function sanitizeEmailHtml(input: string): string {
  const out: string[] = [], stack: string[] = [];
  const n = input.length;
  let i = 0;
  while (i < n) {
    const lt = input.indexOf("<", i);
    if (lt === -1) { out.push(escText(input.slice(i))); break; }
    if (lt > i) out.push(escText(input.slice(i, lt)));
    i = lt;
    if (input.startsWith("<!--", i)) { const e = input.indexOf("-->", i + 4); i = e === -1 ? n : e + 3; continue; }
    if (input[i + 1] === "!" || input[i + 1] === "?") { const e = input.indexOf(">", i); i = e === -1 ? n : e + 1; continue; }
    const tag = readTag(input, i);
    if (!tag) { out.push("&lt;"); i++; continue; }
    i = tag.end;
    if (DROP_WITH_CONTENT.has(tag.name)) {
      if (!tag.closing && !tag.selfClose) { const rest = input.slice(i).search(new RegExp(`</${tag.name}\\b`, "i")); if (rest === -1) i = n; else { const e = input.indexOf(">", i + rest); i = e === -1 ? n : e + 1; } }
      continue;
    }
    if (!Object.hasOwn(ALLOWED, tag.name)) continue;
    if (tag.closing) {
      const at = stack.lastIndexOf(tag.name);
      if (at === -1) continue;
      while (stack.length > at) out.push(`</${stack.pop()}>`);
      continue;
    }
    if (!VOID.has(tag.name) && stack.length >= MAX_DEPTH) continue;
    const attrs = tag.attrs.map(([k, v]) => cleanAttr(tag.name, k, v)).filter((x): x is string => x !== null);
    if (tag.name === "img" && !attrs.some((a) => a.startsWith(" src="))) continue;
    out.push(`<${tag.name}${attrs.join("")}>`);
    if (VOID.has(tag.name)) continue;
    if (tag.selfClose) out.push(`</${tag.name}>`); else stack.push(tag.name);
  }
  while (stack.length) out.push(`</${stack.pop()}>`);
  return out.join("");
}

/* ---------- addresses ---------- */

/** The address inside "Name <a@b.c>", or the text itself when it is already a bare address. */
export function bareAddress(from: string): string {
  const m = /<([^<>]+)>\s*$/.exec(from);
  return (m ? m[1]! : from).trim();
}
