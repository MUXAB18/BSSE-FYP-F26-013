import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectLive, onChange, pollEvery } from "./live";

class FakeSocket {
  readyState = 1; sent: string[] = [];
  onopen?: () => void; onmessage?: (e: { data: string }) => void; onclose?: () => void; onerror?: () => void;
  send(s: string) { this.sent.push(s); }
  close() { this.onclose?.(); }
  stamp(v: string) { this.onmessage!({ data: JSON.stringify({ type: "stamp", v }) }); }
}

describe("live connection", () => {
  const doc = { visibilityState: "visible", addEventListener: vi.fn(), removeEventListener: vi.fn() };
  beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("document", doc); vi.stubGlobal("location", { protocol: "https:", host: "exora.test" }); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  const rig = () => {
    const sockets: FakeSocket[] = [];
    const stop = connectLive("org-1", async () => "tok", () => { const s = new FakeSocket(); sockets.push(s); return s as unknown as WebSocket; });
    return { sockets, stop };
  };

  it("signs in on open and tells screens only when the stamp changes, across reconnects too", async () => {
    const seen = vi.fn(), off = onChange(seen), r = rig();
    r.sockets[0]!.onopen!(); await vi.advanceTimersByTimeAsync(0);
    expect(JSON.parse(r.sockets[0]!.sent[0]!)).toEqual({ token: "tok", org: "org-1" });
    r.sockets[0]!.stamp("a"); r.sockets[0]!.stamp("a");
    expect(seen).not.toHaveBeenCalled();
    r.sockets[0]!.stamp("b");
    expect(seen).toHaveBeenCalledTimes(1);
    r.sockets[0]!.close(); await vi.advanceTimersByTimeAsync(2_000);
    r.sockets[1]!.stamp("c");
    expect(seen).toHaveBeenCalledTimes(2);
    off(); r.stop();
  });

  it("gives up after repeated failures, leaving the timers to do the work", async () => {
    const r = rig();
    for (let i = 0; i < 10; i++) { r.sockets.at(-1)!.close(); await vi.advanceTimersByTimeAsync(20_000); }
    expect(r.sockets).toHaveLength(6);
    r.stop();
  });

  it("slows the backup timer only while live", () => {
    expect(pollEvery(10_000, false)).toBe(10_000);
    expect(pollEvery(10_000, true)).toBe(120_000);
    expect(pollEvery(undefined, true)).toBeUndefined();
  });
});
