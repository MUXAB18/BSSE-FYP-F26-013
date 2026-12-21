import { describe, expect, it } from "vitest";
import { approveReportBody, canMoveDelivery, setChannelsBody } from "./index";

describe("shared schemas", () => {
  it("allows only the documented delivery moves", () => {
    expect(canMoveDelivery("queued", "sent")).toBe(true);
    expect(canMoveDelivery("failed", "queued")).toBe(true);
    expect(canMoveDelivery("delivered", "queued")).toBe(false);
    expect(canMoveDelivery("queued", "delivered")).toBe(false);
  });
  it("rejects unknown fields and channels", () => {
    expect(approveReportBody.safeParse({ template: "x", extra: 1 }).success).toBe(false);
    expect(setChannelsBody.safeParse({ channels: ["fax"] }).success).toBe(false);
    expect(setChannelsBody.safeParse({ channels: ["email"] }).success).toBe(true);
  });
});
