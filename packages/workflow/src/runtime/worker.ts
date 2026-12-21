import { claimJobs, type PrismaClient } from "@exora/db";
import type { ExecutionEngine, JobResult } from "./engine";

/**
 * The loop that claims queued node jobs and hands them to the engine. Many of these can run at once, in one process or
 * many: the queue's `SKIP LOCKED` claim hands each job to exactly one of them.
 */
export interface WorkerOptions { workerId: string; concurrency?: number; pollMs?: number; sweepEveryMs?: number }

export class WorkflowWorker {
  private running = false;
  private loop?: Promise<void>;
  private lastSweep = 0;
  readonly results: Record<string, number> = {};
  constructor(private readonly prisma: PrismaClient, private readonly engine: ExecutionEngine, private readonly o: WorkerOptions) {}

  /** Claims up to `concurrency` jobs and runs them side by side. Returns how many it ran. */
  async runOnce(): Promise<number> {
    const jobs = await claimJobs(this.prisma, { workerId: this.o.workerId, limit: this.o.concurrency ?? 4, leaseMs: this.engine.leaseMs });
    const results = await Promise.all(jobs.map((j) => this.engine.runJob(j, this.o.workerId).catch((e): JobResult => { this.results.error = (this.results.error ?? 0) + 1; console.error("workflow job failed", j.id, e); return "failed"; })));
    for (const r of results) this.results[r] = (this.results[r] ?? 0) + 1;
    return jobs.length;
  }

  /** Runs until `done()` is true or the time is up. For tests and one-shot tools. */
  async runUntil(done: () => Promise<boolean>, timeoutMs = 15_000, idleMs = 10) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (await done()) return true;
      if ((await this.runOnce()) === 0) { await this.engine.sweep(); await new Promise((r) => setTimeout(r, idleMs)); }
    }
    return done();
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.loop = (async () => {
      while (this.running) {
        try {
          if (Date.now() - this.lastSweep > (this.o.sweepEveryMs ?? 5_000)) { this.lastSweep = Date.now(); await this.engine.sweep(); }
          if ((await this.runOnce()) === 0) await new Promise((r) => setTimeout(r, this.o.pollMs ?? 250));
        } catch (e) { console.error("workflow worker loop", e); await new Promise((r) => setTimeout(r, 1_000)); }
      }
    })();
  }
  async stop() { this.running = false; await this.loop; }
}
