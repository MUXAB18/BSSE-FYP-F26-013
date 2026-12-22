import { describe, expect, it } from "vitest";
import { roleCan } from "../../lib/automation/permissions";
import { AUTOMATION_NAV, isActive } from "./nav";

const items = AUTOMATION_NAV.flatMap((g) => g.items);

describe("the automation sidebar", () => {
  it("lights up only the page's own item: Agent runs is not also AI agents", () => {
    const on = (path: string) => items.filter((i) => isActive(path, i.href)).map((i) => i.label);
    expect(on("/automation/agents")).toEqual(["AI agents"]);
    expect(on("/automation/agents/delivery-risk")).toEqual(["AI agents"]);
    expect(on("/automation/agents/runs")).toEqual(["Agent runs"]);
    expect(on("/automation/agents/runs/0b9d3a5c-1111-4222-8333-444455556666")).toEqual(["Agent runs"]);
    expect(on("/automation/models")).toEqual(["Models"]);
    expect(on("/automation")).toEqual(["Overview"]);
    expect(on("/automation/executions/abc")).toEqual(["Executions"]);
  });
  it("lists the agent pages without a Soon badge, and keeps each behind the right permission", () => {
    for (const label of ["AI agents", "Agent runs", "Models"]) {
      const i = items.find((x) => x.label === label)!;
      expect(i, label).toBeTruthy(); expect(i.soon, label).toBeUndefined(); expect(i.needs, label).toBe("agents.read");
    }
    expect(items.find((i) => i.label === "Business rules")?.soon).toBe(true);
  });
  it("shows the agent pages to the roles that may read agents, and to no one else", () => {
    expect(["owner", "manager", "supervisor"].map((r) => roleCan(r, "agents.read"))).toEqual([true, true, true]);
    expect(roleCan("worker", "agents.read")).toBe(false);
    expect(roleCan("supervisor", "agents.manage")).toBe(false);
    expect(roleCan("manager", "agents.manage")).toBe(true);
  });
  it("has one item per address", () => { expect(new Set(items.map((i) => i.href)).size).toBe(items.length); });
});
