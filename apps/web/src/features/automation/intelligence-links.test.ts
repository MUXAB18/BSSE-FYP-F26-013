import { describe, expect, it } from "vitest";
import { recordHref } from "./intelligence-links";

describe("links from a finding to its records", () => {
  it("opens the records that have a page, and does not invent a page for the rest", () => {
    expect(recordHref({ type: "execution", id: "abc" })).toBe("/automation/executions/abc");
    expect(recordHref({ type: "order", id: "o1" })).toBe("/orders/o1");
    for (const type of ["lot_stage", "event", "vendor", "approval", "invoice"] as const) expect(recordHref({ type, id: "x" }), type).toBeNull();
  });
});
