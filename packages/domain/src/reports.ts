export type FactPack = Record<string, string>;
export type Segment = { kind: "text"; text: string } | { kind: "fact"; key: string; value: string | null };

export function segments(template: string, facts: FactPack): Segment[] {
  return template.split(/(\{\{\w+\}\})/g).filter(Boolean).map((part): Segment => {
    const key = /^\{\{(\w+)\}\}$/.exec(part)?.[1];
    return key ? { kind: "fact", key, value: facts[key] ?? null } : { kind: "text", text: part };
  });
}

export const render = (template: string, facts: FactPack) =>
  segments(template, facts).map((s) => (s.kind === "text" ? s.text : s.value ?? `[missing ${s.key}]`)).join("");

/**
 * AGENTS.md rule 3 and the vendor privacy rule. Returns the reasons a report may not go out.
 * Numbers may only come from facts, every placeholder must exist, and no vendor may be named.
 * (Same rules as apps/web/src/lib/domain/reports.ts; the web copy moves here when the web app uses this package.)
 */
export function validateReport(template: string, facts: FactPack, vendorNames: string[]): string[] {
  const errors: string[] = [];
  const parts = segments(template, facts);
  const typed = parts.filter((p) => p.kind === "text").map((p) => p.text).join(" ");
  const numbers = typed.match(/\p{Nd}[\p{Nd}.,]*/gu);
  if (numbers) errors.push(`Typed number "${numbers[0]}". Use a fact placeholder instead.`);
  for (const p of parts) if (p.kind === "fact" && p.value === null) errors.push(`Unknown fact {{${p.key}}}.`);
  const full = render(template, facts).toLowerCase();
  for (const name of vendorNames) if (full.includes(name.toLowerCase())) errors.push(`Names a vendor (${name}). Buyers must not see vendor names.`);
  if (!template.trim()) errors.push("The report is empty.");
  return errors;
}
