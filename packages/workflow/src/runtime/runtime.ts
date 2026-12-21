import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { claimJobs, completeJob, failJob, finishAttempt, heartbeatJob, markCrashedWorkers, registerWorker, startAttempt, stopWorker, workerBeat, type ClaimedJob, type PrismaClient } from "@exora/db";
import { NodeError, PermanentError } from "../handler";
import type { ExecutionEngine } from "./engine";

/** A kind of job besides the engine's own `run_node`. Register one per kind of background work. */
export interface JobKind {
  kind: string;
  /** The handler is stopped (its signal aborted, its result dropped) after this long. Default 60 s. */
  timeoutMs?: number;
  /** Delay before try n+1 is `min(maxMs, initialMs * 2^(n-1))`. Default 1 s, capped at 60 s. */
  retry?: { initialMs: number; maxMs: number };
  /**
   * Do the work. It may run more than once for the same job (a lost lease, a duplicate delivery), so it must be idempotent:
   * use `idempotencyKey`, which is the same on every delivery of this job. Throw `PermanentError` for "never will work".
   */
  handle(job: ClaimedJob, ctx: { signal: AbortSignal; workerId: string; idempotencyKey: string }): Promise<void> | void;
}

export interface RuntimeOptions {
  workerId?: string;
  /** Jobs run at the same time in this process. */
  concurrency?: number;
  queue?: string;
  /** How long a claimed job stays this worker's without a heartbeat. */
  leaseMs?: number;
  /** Wait between claims when the queue is empty. */
  pollMs?: number;
  /** How often this worker reports it is alive. */
  workerBeatMs?: number;
  /** How often to requeue lost jobs and look for dead workers. */
  sweepMs?: number;
  /** A worker silent for this long is reported unresponsive and then marked crashed. */
  staleWorkerMs?: number;
  /** Stop taking new jobs while the process uses more memory than this. */
  maxRssMb?: number;
  /** Base delay after a database error; doubles up to 5 s. */
  errorBackoffMs?: number;
  version?: string;
  /** Test seam for faults: replaces the claim query. */
  claim?: typeof claimJobs;
  log?: (level: "info" | "warn" | "error", message: string, data?: Record<string, unknown>) => void;
}

export type RuntimeState = "created" | "starting" | "running" | "draining" | "stopped";
export interface RuntimeHealth {
  workerId: string; state: RuntimeState;
  /** "degraded" while the database is failing; the worker keeps retrying and recovers by itself. */
  db: "ok" | "degraded";
  throttled: boolean; inFlight: number; concurrency: number;
  claimed: number; succeeded: number; failed: number;
  consecutiveErrors: number; lastError: string | null; startedAt: Date | null; uptimeMs: number; rssMb: number; kinds: string[];
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);
const BUILTIN = "run_node";

/**
 * An independently runnable worker: claims jobs from the database queue and runs them, either through the execution engine
 * (`run_node`) or through a registered job kind. Everything it holds in memory can be lost at any moment without losing a job:
 * jobs live in the database, and a job this worker leaves unfinished comes back when its lease expires.
 */
export class WorkerRuntime {
  readonly workerId: string;
  private readonly kinds = new Map<string, JobKind>();
  private readonly inflight = new Set<Promise<void>>();
  private state: RuntimeState = "created";
  private loopDone?: Promise<void>;
  private timers: NodeJS.Timeout[] = [];
  private wake?: () => void;
  private stats = { claimed: 0, succeeded: 0, failed: 0 };
  private errors = { consecutive: 0, last: null as string | null };
  private startedAt: Date | null = null;
  private sweeping = false;
  private readonly o: Required<Pick<RuntimeOptions, "concurrency" | "queue" | "pollMs" | "workerBeatMs" | "sweepMs" | "staleWorkerMs" | "errorBackoffMs">> & RuntimeOptions;

  constructor(private readonly prisma: PrismaClient, private readonly engine: ExecutionEngine, o: RuntimeOptions = {}) {
    this.o = { concurrency: 4, queue: "flow", pollMs: 250, workerBeatMs: 2_000, sweepMs: 5_000, staleWorkerMs: 15_000, errorBackoffMs: 100, ...o };
    if (this.o.concurrency < 1 || this.o.concurrency > 256) throw new Error("concurrency must be 1 to 256");
    this.workerId = o.workerId ?? `${hostname()}:${process.pid}:${randomUUID().slice(0, 6)}`;
  }

  /** Adds a kind of job this worker can run. Must be called before `start`. */
  register(k: JobKind): this {
    if (this.state !== "created") throw new Error("Register job kinds before starting the worker");
    if (k.kind === BUILTIN) throw new Error(`"${BUILTIN}" is handled by the execution engine`);
    if (!/^[a-z][a-z0-9_.]*$/.test(k.kind)) throw new Error(`Job kind "${k.kind}" must be lowercase words`);
    if (this.kinds.has(k.kind)) throw new Error(`Job kind ${k.kind} is already registered`);
    this.kinds.set(k.kind, k);
    return this;
  }

  private log(level: "info" | "warn" | "error", message: string, data?: Record<string, unknown>) { this.o.log?.(level, message, data); }
  get kindNames() { return [BUILTIN, ...this.kinds.keys()]; }

  health(): RuntimeHealth {
    return { workerId: this.workerId, state: this.state, db: this.errors.consecutive > 0 ? "degraded" : "ok", throttled: this.throttled(), inFlight: this.inflight.size, concurrency: this.o.concurrency,
      ...this.stats, consecutiveErrors: this.errors.consecutive, lastError: this.errors.last, startedAt: this.startedAt, uptimeMs: this.startedAt ? Date.now() - this.startedAt.getTime() : 0,
      rssMb: Math.round(process.memoryUsage().rss / 1048576), kinds: this.kindNames };
  }

  private throttled() { return !!this.o.maxRssMb && process.memoryUsage().rss > this.o.maxRssMb * 1048576; }
  private ok() { this.errors.consecutive = 0; }
  private bad(where: string, e: unknown) { this.errors.consecutive++; this.errors.last = `${where}: ${msg(e)}`; this.log("warn", `${where} failed`, { error: msg(e), consecutive: this.errors.consecutive }); }

  // ---------------------------------------------------------------------------------------------------- lifecycle

  /** Registers this worker and starts claiming. Returns once the loops are running; a database that is down at this moment is retried, not fatal. */
  async start(): Promise<void> {
    if (this.state !== "created") throw new Error(`Cannot start a worker that is ${this.state}`);
    this.state = "starting"; this.startedAt = new Date();
    for (let i = 0; ; i++) {                                                   // graceful startup: wait for the database instead of crashing
      try { await registerWorker(this.prisma, { id: this.workerId, host: hostname(), pid: process.pid, concurrency: this.o.concurrency, kinds: this.kindNames, version: this.o.version }); break; }
      catch (e) { this.bad("register", e); if (i >= 60) throw e; await sleep(Math.min(5_000, this.o.errorBackoffMs * 2 ** Math.min(i, 6))); }
    }
    this.ok();
    this.state = "running";
    await this.beat();
    this.timers.push(setInterval(() => void this.beat(), this.o.workerBeatMs), setInterval(() => void this.sweep(), this.o.sweepMs));
    this.loopDone = this.loop();
    this.log("info", "worker started", { workerId: this.workerId, concurrency: this.o.concurrency, kinds: this.kindNames });
  }

  /**
   * Graceful shutdown: stop taking jobs, let the ones in flight finish (up to `timeoutMs`), report STOPPED. Jobs still running
   * when the time is up are not abandoned silently: their leases simply expire and another worker recovers them, exactly as after a crash.
   */
  async stop(o: { timeoutMs?: number } = {}): Promise<{ drained: boolean; abandoned: number }> {
    if (this.state === "stopped" || this.state === "created") return { drained: true, abandoned: 0 };
    this.state = "draining";
    this.wake?.();
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    await this.beat();
    await this.loopDone;
    let timer: NodeJS.Timeout | undefined;
    const timedOut = await Promise.race([Promise.allSettled([...this.inflight]).then(() => false), new Promise<boolean>((r) => { timer = setTimeout(() => r(true), o.timeoutMs ?? 30_000); })]);
    clearTimeout(timer);
    const abandoned = this.inflight.size;
    await this.beat();                                                         // final counters, while the row still says DRAINING
    this.state = "stopped";
    await stopWorker(this.prisma, this.workerId, abandoned ? `stopped with ${abandoned} job(s) still running; their leases will expire` : undefined).catch((e) => this.bad("stop", e));
    this.log("info", "worker stopped", { drained: !timedOut, abandoned });
    return { drained: !timedOut, abandoned };
  }

  private async beat() {
    try { await workerBeat(this.prisma, this.workerId, { status: this.state === "draining" ? "DRAINING" : "RUNNING", inFlight: this.inflight.size, claimed: this.stats.claimed, succeeded: this.stats.succeeded, failed: this.stats.failed, lastError: this.errors.last }); this.ok(); }
    catch (e) { this.bad("heartbeat", e); }
  }

  /** Recovery that every worker performs (it is safe to run in many at once). */
  private async sweep() {
    if (this.sweeping || this.state !== "running") return;
    this.sweeping = true;
    try {
      const r = await this.engine.sweep();
      const crashed = await markCrashedWorkers(this.prisma, this.o.staleWorkerMs);
      if (crashed.length) this.log("warn", "workers marked crashed", { crashed });
      if (r.requeued || r.gaveUp || r.orphans || r.timedOut || r.approvalsExpired) this.log("info", "sweep", r);
      this.ok();
    } catch (e) { this.bad("sweep", e); } finally { this.sweeping = false; }
  }

  private async loop() {
    while (this.state === "running") {
      let got = 0;
      try {
        const free = this.o.concurrency - this.inflight.size;
        if (free > 0 && !this.throttled()) {
          const jobs = await (this.o.claim ?? claimJobs)(this.prisma, { workerId: this.workerId, limit: free, leaseMs: this.engine.leaseMs, queue: this.o.queue, kinds: this.kindNames });
          for (const j of jobs) { this.stats.claimed++; this.launch(j); }
          got = jobs.length;
        }
        this.ok();
      } catch (e) {
        this.bad("claim", e);
        await this.idle(Math.min(5_000, this.o.errorBackoffMs * 2 ** Math.min(this.errors.consecutive, 6)));
        continue;
      }
      if (got === 0 || this.inflight.size >= this.o.concurrency) await this.idle(this.o.pollMs);
    }
  }

  /** Sleeps, but wakes early when a job finishes (a slot opened) or the worker is told to stop. */
  private idle(ms: number) { return new Promise<void>((r) => { const t = setTimeout(done, ms); this.wake = done; function done() { clearTimeout(t); r(); } }); }

  /** Claims once and waits for those jobs to finish. For tests and one-shot tools; do not mix with `start`. */
  async runOnce(): Promise<number> {
    const jobs = await (this.o.claim ?? claimJobs)(this.prisma, { workerId: this.workerId, limit: this.o.concurrency, leaseMs: this.engine.leaseMs, queue: this.o.queue, kinds: this.kindNames });
    for (const j of jobs) { this.stats.claimed++; this.launch(j); }
    await Promise.allSettled([...this.inflight]);
    return jobs.length;
  }

  private launch(job: ClaimedJob) {
    const p: Promise<void> = this.process(job).catch((e) => { this.stats.failed++; this.bad(`job ${job.id}`, e); }).finally(() => { this.inflight.delete(p); this.wake?.(); });
    this.inflight.add(p);
  }

  // ---------------------------------------------------------------------------------------------------- one job

  private async process(job: ClaimedJob): Promise<void> {
    if (job.kind === BUILTIN) {
      const r = await this.engine.runJob(job, this.workerId);          // the real execution engine
      if (r === "done" || r === "void" || r === "deferred") this.stats.succeeded++; else if (r === "failed") this.stats.failed++;
      return;
    }
    const k = this.kinds.get(job.kind);
    if (!k) { await failJob(this.prisma, job, { error: `This worker has no handler for "${job.kind}"`, retryInMs: null, reason: "no_handler" }); this.stats.failed++; return; }
    await this.runKind(job, k);
  }

  private async runKind(job: ClaimedJob, k: JobKind) {
    await startAttempt(this.prisma, job, this.workerId);
    const ac = new AbortController();
    let why: "timeout" | "cancelled" | "lost" | null = null;
    const abort = (r: "timeout" | "cancelled" | "lost") => { if (!why) { why = r; ac.abort(); } };
    const aborted = new Promise<never>((_, rej) => ac.signal.addEventListener("abort", () => rej(new Error(why!)), { once: true }));
    aborted.catch(() => undefined);
    const timer = setTimeout(() => abort("timeout"), k.timeoutMs ?? 60_000);
    const beat = setInterval(() => { void heartbeatJob(this.prisma, job, this.engine.leaseMs).then((s) => { if (s !== "ok") abort(s); }, () => undefined); }, Math.max(50, Math.floor(this.engine.leaseMs / 3)));
    try {
      await Promise.race([Promise.resolve().then(() => k.handle(job, { signal: ac.signal, workerId: this.workerId, idempotencyKey: job.id })), aborted]);
      if (why) throw new Error(why);
      if (await completeJob(this.prisma, job.id, job.leaseToken)) { await finishAttempt(this.prisma, job, "SUCCESS"); this.stats.succeeded++; }
      else this.log("warn", "result dropped: the lease was lost", { job: job.id });          // someone else owns it now; they will finish it
    } catch (e) {
      if (why === "cancelled" || why === "lost") { this.log("info", `job ${why}`, { job: job.id }); return; }
      const permanent = e instanceof PermanentError, error = why === "timeout" ? `Timed out after ${k.timeoutMs ?? 60_000} ms` : msg(e);
      const r = k.retry ?? { initialMs: 1_000, maxMs: 60_000 };
      const delay = permanent || (e instanceof NodeError && e.kind === "ambiguous") ? null : Math.min(r.maxMs, r.initialMs * 2 ** (job.attempts - 1));
      const out = await failJob(this.prisma, job, { error, retryInMs: delay, reason: permanent ? "permanent" : undefined });
      await finishAttempt(this.prisma, job, permanent ? "PERMANENT_ERROR" : "RETRYABLE_ERROR", error);
      this.stats.failed++;
      this.log("warn", `job ${out === "RETRYING" ? "will retry" : out === "DEAD" ? "dead-lettered" : "failure dropped (stale lease)"}`, { job: job.id, kind: job.kind, attempt: job.attempts, error });
    } finally { clearTimeout(timer); clearInterval(beat); }
  }
}
