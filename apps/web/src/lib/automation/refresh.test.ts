import { describe, expect, it, vi } from "vitest";
import { singleFlight, type Renewal } from "./refresh";

const fresh: Renewal = { accessToken: "a2", refreshToken: "r2", expiresIn: 900 };

describe("singleFlight", () => {
  it("sends one refresh token once, however many calls arrive together", async () => {
    const call = vi.fn(async () => fresh);
    const renew = singleFlight(call);
    const all = await Promise.all([renew("r1"), renew("r1"), renew("r1")]);
    expect(call).toHaveBeenCalledTimes(1);
    expect(all).toEqual([fresh, fresh, fresh]);
  });
  it("keeps answering the same for a late call that still holds the old cookie", async () => {
    let t = 0;
    const call = vi.fn(async () => fresh);
    const renew = singleFlight(call, 60_000, () => t);
    await renew("r1"); t = 30_000;
    expect(await renew("r1")).toBe(fresh);
    expect(call).toHaveBeenCalledTimes(1);
  });
  it("forgets an answer after the keep time", async () => {
    let t = 0;
    const call = vi.fn(async () => fresh);
    const renew = singleFlight(call, 60_000, () => t);
    await renew("r1"); t = 61_000; await renew("r1");
    expect(call).toHaveBeenCalledTimes(2);
  });
  it("keeps a denial too, so a dead session is not asked about again and again", async () => {
    const call = vi.fn(async (): Promise<Renewal> => "denied");
    const renew = singleFlight(call);
    expect(await renew("r1")).toBe("denied"); expect(await renew("r1")).toBe("denied");
    expect(call).toHaveBeenCalledTimes(1);
  });
  it("does not keep an offline answer or a failure: the next call asks again", async () => {
    const call = vi.fn<(t: string) => Promise<Renewal>>().mockResolvedValueOnce("offline").mockRejectedValueOnce(new Error("boom")).mockResolvedValue(fresh);
    const renew = singleFlight(call);
    expect(await renew("r1")).toBe("offline");
    await expect(renew("r1")).rejects.toThrow("boom");
    expect(await renew("r1")).toBe(fresh);
  });
  it("tells different refresh tokens apart", async () => {
    const call = vi.fn(async () => fresh);
    const renew = singleFlight(call);
    await renew("r1"); await renew("other");
    expect(call).toHaveBeenCalledTimes(2);
  });
});
