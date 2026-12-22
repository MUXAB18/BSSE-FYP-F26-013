import { describe, expect, it } from "vitest";
import { BUILTIN_TEMPLATES } from "./templates";
import { compilePlan } from "./plan";
import { loadRegistries } from "./registries";
import { validateGraph } from "./validate";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

describe("built-in templates", async () => {
  const { defs } = await loadRegistries();
  it("have unique ids and names", () => {
    expect(new Set(BUILTIN_TEMPLATES.map((t) => t.id)).size).toBe(BUILTIN_TEMPLATES.length);
    expect(new Set(BUILTIN_TEMPLATES.map((t) => t.name)).size).toBe(BUILTIN_TEMPLATES.length);
  });
  it.each(BUILTIN_TEMPLATES.map((t) => [t.id, t] as const))("%s validates with no errors and compiles to a plan", (_id, t) => {
    const r = validateGraph(t.graph, defs);
    expect(r.issues.filter((i) => i.level === "error"), JSON.stringify(r.issues)).toEqual([]);
    expect(compilePlan(t.graph, defs).ok).toBe(true);
  });
});

/**
 * The boundary rule of docs/AUTOMATION_API.md: the automation engine does not write business records itself. Orders, lots,
 * vendors, customers, reports and progress entries are changed only by the code that owns them; automation reads facts and asks
 * those services (through ports) to act. This test fails if code in the workflow package writes one of those tables directly.
 */
describe("business service boundary", () => {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") && !p.endsWith(".test.ts") && !p.endsWith("testkit.ts") ? [p] : []; });
  const business = "order|orderLine|orderStage|lot|lotStage|vendor|customer|report|reportDelivery|progressEvent|section";
  const writes = new RegExp(`\\.(${business})\\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\\(`);
  it("no file in packages/workflow/src writes a business table", () => {
    const offenders = walk(new URL(".", import.meta.url).pathname).filter((f) => writes.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});
