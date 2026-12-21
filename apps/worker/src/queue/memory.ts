import { MAX_ATTEMPTS, type Handler, type JobSpec, type QueuePort } from "./types";

/** In-process queue for development without Redis and for tests. Same contract as the BullMQ adapter. */
export class MemoryQueue implements QueuePort {
  private seen = new Set<string>();
  private pending: (JobSpec & { attempt: number })[] = [];
  private handlers = new Map<string, Handler>();
  /** Jobs that used all their attempts: the in-memory dead-letter queue. */
  readonly dead: { job: JobSpec; error: string }[] = [];
  constructor(private readonly backoffMs = 0) {}
  async add(job: JobSpec) { if (this.seen.has(job.jobId)) return; this.seen.add(job.jobId); this.pending.push({ ...job, attempt: 1 }); }
  process(queue: string, handler: Handler) { this.handlers.set(queue, handler); }
  /** Runs jobs until none are left, including retries and jobs the handlers add. */
  async drain() {
    while (this.pending.length) {
      const j = this.pending.shift()!, h = this.handlers.get(j.queue);
      if (!h) { this.dead.push({ job: j, error: `No handler for queue ${j.queue}` }); continue; }
      try { await h({ name: j.name, data: j.data, attempt: j.attempt, maxAttempts: MAX_ATTEMPTS }); }
      catch (e) {
        if (j.attempt >= MAX_ATTEMPTS) this.dead.push({ job: j, error: String(e instanceof Error ? e.message : e) });
        else { if (this.backoffMs) await new Promise((r) => setTimeout(r, this.backoffMs * 2 ** (j.attempt - 1))); this.pending.push({ ...j, attempt: j.attempt + 1 }); }
      }
    }
  }
  async close() { this.pending = []; }
}
