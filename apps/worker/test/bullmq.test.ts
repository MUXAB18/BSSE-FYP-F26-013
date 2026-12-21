import { Redis } from "ioredis";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BullQueue } from "../src/queue/bullmq";

/** Needs a real Redis (REDIS_URL, default redis://localhost:6379). Skipped, with a reason, when there is none. */
const url = process.env.REDIS_URL ?? "redis://localhost:6379";
let up = false;
beforeAll(async () => {
  const r = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 1, retryStrategy: () => null });
  r.on("error", () => {});
  try { await r.connect(); up = (await r.ping()) === "PONG"; } catch { up = false; } finally { r.disconnect(); }
});
const wait = async (fn: () => boolean, ms = 8000) => { const t = Date.now(); while (!fn() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 25)); return fn(); };

describe("BullMQ adapter on real Redis", () => {
  let q: BullQueue;
  const prefix = `exora-test-${randomUUID().slice(0, 8)}`;
  afterAll(async () => { await q?.close(); });

  it("runs a job, ignores a repeated job id, and retries with backoff", async (ctx) => {
    if (!up) return ctx.skip();
    q = new BullQueue(url, { prefix, backoffMs: 20 });
    const seen: { id: string; attempt: number }[] = [];
    q.process("notify", async (j) => {
      seen.push({ id: String(j.data.id), attempt: j.attempt });
      if (j.data.id === "flaky" && j.attempt < 3) throw new Error("try again");
    });
    await q.add({ queue: "notify", name: "x", data: { id: "once" }, jobId: "job-once" });
    await q.add({ queue: "notify", name: "x", data: { id: "once" }, jobId: "job-once" });
    await q.add({ queue: "notify", name: "x", data: { id: "flaky" }, jobId: "job-flaky" });
    expect(await wait(() => seen.some((s) => s.id === "flaky" && s.attempt === 3))).toBe(true);
    await new Promise((r) => setTimeout(r, 300));
    expect(seen.filter((s) => s.id === "once")).toHaveLength(1);
    expect(seen.filter((s) => s.id === "flaky").map((s) => s.attempt)).toEqual([1, 2, 3]);
  });
});
