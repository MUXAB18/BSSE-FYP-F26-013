import { resolveValue } from "./facts";

/** `{{order.code}}` in a message or label is replaced by that fact's value. A name only: nothing is computed, nothing is called. */
export const PLACEHOLDER = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)\s*\}\}/g;
export const templatePaths = (t: string): string[] => [...t.matchAll(PLACEHOLDER)].map((m) => m[1]!);
/** Braces that are not a well-formed placeholder (a typo such as `{{order.code}` ). */
export const strayBraces = (t: string): boolean => /\{\{|\}\}/.test(t.replace(PLACEHOLDER, ""));
const show = (v: unknown): string => v === null || v === undefined ? "n/a" : typeof v === "string" ? (/^\d{4}-\d{2}-\d{2}T/.test(v) ? v.slice(0, 10) : v) : typeof v === "number" || typeof v === "boolean" ? String(v) : "n/a";
export const renderTemplate = (t: string, facts: unknown, max = 500): string => t.replace(PLACEHOLDER, (_m, p: string) => show(resolveValue(facts, p))).slice(0, max);
