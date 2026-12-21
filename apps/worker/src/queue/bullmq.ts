import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { MAX_ATTEMPTS, type Handler, type JobSpec, type QueuePort } from "./types";

/**
 * BullMQ on Redis (ADR-006). Retries use exponential backoff and failed jobs stay in the failed set,
 * which is the dead-letter queue the admin console will read. `jobId` makes adding a job idempotent.
 */
export class BullQueue implements QueuePort {
  private readonly connection: Redis;
  private readonly queues = new Map<string, Queue>();
  private readonly workers: Worker[] = [];
  constructor(redisUrl: string, private readonly opts: { prefix?: string; backoffMs?: number } = {}) { this.connection = new Redis(redisUrl, { maxRetriesPerRequest: null }); }
  private q(name: string) {
    let q = this.queues.get(name);
    if (!q) { q = new Queue(name, { connection: this.connection, ...(this.opts.prefix ? { prefix: this.opts.prefix } : {}) }); this.queues.set(name, q); }
    return q;
  }
  async add(j: JobSpec) {
    await this.q(j.queue).add(j.name, j.data, { jobId: j.jobId, attempts: MAX_ATTEMPTS, backoff: { type: "exponential", delay: this.opts.backoffMs ?? 2000 }, removeOnComplete: { age: 86_400 }, removeOnFail: false });
  }
  process(queue: string, handler: Handler) {
    this.workers.push(new Worker(queue, (job) => handler({ name: job.name, data: job.data as Record<string, unknown>, attempt: job.attemptsMade + 1, maxAttempts: MAX_ATTEMPTS }), { connection: this.connection, concurrency: 5, ...(this.opts.prefix ? { prefix: this.opts.prefix } : {}) }));
  }
  async close() { await Promise.all([...this.workers.map((w) => w.close()), ...[...this.queues.values()].map((q) => q.close())]); this.connection.disconnect(); }
}
