/**
 * Removes secrets before anything is written to a log or shown in a node's recorded input. Two rules: a value whose
 * key looks sensitive is replaced, and any text that looks like a token is masked wherever it appears. This is a
 * safety net, not a licence: handlers must still never return or log secrets, and node config cannot hold them.
 */
const SENSITIVE_KEY = /pass(word|wd)?|secret|token|authorization|api[-_]?key|credential|private[-_]?key|bearer|cookie|otp|cvv|iban|card[-_]?number|account[-_]?number/i;
const TOKENISH: [RegExp, string][] = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [redacted]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, "[redacted jwt]"],
  [/\b(sk|pk|rk|xox[abp]|ghp|gho|AKIA)[-_A-Za-z0-9]{12,}\b/g, "[redacted key]"],
  [/(?<=[?&](?:token|key|secret|sig|signature)=)[^&\s]+/gi, "[redacted]"],
  // "password: hunter2", "token=abc123", "api_key = xyz" written in running text (an error message, a log line, a note): keep the label, drop the value.
  [/\b(password|passwd|pwd|secret|token|api[-_]?key|access[-_]?key|client[-_]?secret)(\s*[:=]\s*)(?!\[redacted)[^\s,;&"'\]})]{3,}/gi, "$1$2[redacted]"],
];
export const REDACTED = "[redacted]";
const MAX_DEPTH = 8, MAX_STRING = 2_000, MAX_ITEMS = 100;

export function redact(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") {
    let s = value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
    for (const [re, to] of TOKENISH) s = s.replace(re, to);
    return s;
  }
  if (depth >= MAX_DEPTH) return "[too deep]";
  if (Array.isArray(value)) return value.slice(0, MAX_ITEMS).map((v) => redact(v, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, MAX_ITEMS)) out[k] = SENSITIVE_KEY.test(k) ? REDACTED : redact(v, depth + 1);
    return out;
  }
  return String(value);
}

/**
 * A node's recorded input, with every field redacted whose binding expression reads from a sensitive-looking path
 * (`trigger.password` bound to a field called `note` would otherwise slip through, because only the value is known here).
 */
export function redactBound(bindings: Record<string, string>, values: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values)) out[k] = SENSITIVE_KEY.test(k) || SENSITIVE_KEY.test(bindings[k] ?? "") ? REDACTED : redact(v);
  return out;
}

const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const NON_GLOBAL = TOKENISH.map(([re]) => new RegExp(re.source, re.flags.replace("g", "")));
/** True when any text inside the value looks like a credential (a bearer token, a JWT, an API key, a private key). Used on what a model wrote, which must never repeat one. */
export function containsSecret(value: unknown, depth = 0): boolean {
  if (typeof value === "string") return PRIVATE_KEY.test(value) || NON_GLOBAL.some((re) => re.test(value));
  if (depth > 12 || value === null || typeof value !== "object") return false;
  return (Array.isArray(value) ? value : Object.values(value as Record<string, unknown>)).some((v) => containsSecret(v, depth + 1));
}
