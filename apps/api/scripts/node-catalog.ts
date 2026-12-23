/** Prints the node catalog as Markdown from the live registry, so docs/NODE_CATALOG.md can never drift from the code. Usage: npx tsx scripts/node-catalog.ts > ../../docs/NODE_CATALOG.md */
import { loadRegistries } from "@exora/workflow";
import { nodeCatalog } from "../../../packages/workflow/src/catalog";

const { defs, impls } = await loadRegistries([], undefined, undefined as never);
const all = nodeCatalog(defs, impls);
const by = new Map<string, typeof all>();
for (const e of all) by.set(e.category, [...(by.get(e.category) ?? []), e]);
const cell = (s: string) => s.replace(/\|/g, "/").replace(/\s+/g, " ").trim();
const lines: string[] = [
  "# Workflow node catalog", "",
  "> Generated from the live node registry by `apps/api/scripts/node-catalog.ts` (`npx tsx scripts/node-catalog.ts`). Do not edit by hand; regenerate. The same data is served by `GET /v1/node-types`, including each node's full config JSON schema.", "",
  `${all.length} node types, ${all.filter((e) => e.runnable).length} runnable. **Runnable** means the engine runs it or a handler is registered at the right version; only runnable nodes can be published. **Effect**: \`none\` (pure), \`read\`, \`write\` (changes business data through an existing service), \`external\` (sends something out). **Approval**: the node always stops for a person.`, "",
];
for (const [cat, list] of [...by.entries()].sort()) {
  lines.push(`## ${cat} (${list.length})`, "", "| Type | Name | What it does | Outputs | Effect | Permission | Approval | Runnable |", "|---|---|---|---|---|---|---|---|");
  for (const e of list.sort((a, b) => a.type.localeCompare(b.type))) lines.push(`| \`${e.type}\` | ${cell(e.name)} | ${cell(e.description).slice(0, 220)} | ${e.outputs.join(", ")} | ${e.sideEffect} | ${e.permission ?? ""} | ${e.requiresApproval ? "yes" : ""} | ${e.runnable ? "yes" : "no"} |`);
  lines.push("");
}
console.log(lines.join("\n"));
