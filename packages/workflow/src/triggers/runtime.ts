import type { PrismaClient } from "@exora/db";
import { EventDispatcher, type DispatcherOptions, type StartPort } from "./dispatcher";
import { errText, noLog, sleep, type Log } from "./db";
import { ingestOutbox } from "./ingest";
import { pruneRateLimits } from "./rate-limit";
import { Scheduler, type SchedulerOptions } from "./scheduler";

export interface TriggerRuntimeOptions {
  /** Wait between rounds when there was nothing to do. */
  pollMs?: number;
  /** Base wait after a database error; doubles up to 10 s. */
  errorBackoffMs?: number;
  dispatcher?: DispatcherOptions; scheduler?: SchedulerOptions;
  log?: Log;
}
export interface TriggerRuntimeHealth { state: "created" | "running" | "stopped"; db: "ok" | "degraded"; rounds: number; ingested: number; started: number; scheduled: number; lastError: string | null }

/**
 * The trigger service: one loop that moves events and schedules forward. Each round: copy new outbox rows into events, dispatch
 * waiting events, run due schedules. It holds nothing that cannot be lost; any number of these may run at once (claims are in the database).
 */
export class TriggerRuntime {
  readonly dispatcher: EventDispatcher; readonly scheduler: Scheduler;
  private state: TriggerRuntimeHealth["state"] = "created"; private db: TriggerRuntimeHealth["db"] = "ok";
  private loop: Promise<void> | null = null; private wake: (() => void) | null = null;
  private counters = { rounds: 0, ingested: 0, started: 0, scheduled: 0 }; private lastError: string | null = null; private lastPrune = 0;
  private readonly log: Log;
  constructor(private readonly prisma: PrismaClient, engine: StartPort, private readonly o: TriggerRuntimeOptions = {}) {
    this.log = o.log ?? noLog;
    this.dispatcher = new EventDispatcher(prisma, engine, { log: this.log, ...o.dispatcher });
    this.scheduler = new Scheduler(prisma, engine, { log: this.log, ...o.scheduler });
  }

  /** One round of everything. Returns how much work there was. Tests call this instead of waiting for the loop. */
  async round(now: Date = new Date()): Promise<{ ingested: number; started: number; scheduled: number; busy: boolean }> {
    const ing = await ingestOutbox(this.prisma, { log: this.log });
    const d = await this.dispatcher.runOnce();
    const s = await this.scheduler.tick(now);
    if (now.getTime() - this.lastPrune > 3_600_000) { this.lastPrune = now.getTime(); await pruneRateLimits(this.prisma, new Date(now.getTime() - 3_600_000)).catch(() => undefined); }
    this.counters.rounds++; this.counters.ingested += ing.ingested; this.counters.started += d.started; this.counters.scheduled += s.fired;
    return { ingested: ing.ingested, started: d.started, scheduled: s.fired, busy: ing.seen > 0 || d.claimed > 0 || s.claimed > 0 };
  }

  start(): void {
    if (this.state === "running") return;
    this.state = "running";
    this.loop = this.run();
  }
  private async run() {
    let backoff = this.o.errorBackoffMs ?? 500;
    while (this.state === "running") {
      let busy = false;
      try { busy = (await this.round()).busy; this.db = "ok"; backoff = this.o.errorBackoffMs ?? 500; }
      catch (e) { this.db = "degraded"; this.lastError = errText(e); this.log("error", "trigger round failed", { error: this.lastError }); await this.nap(backoff); backoff = Math.min(10_000, backoff * 2); continue; }
      if (!busy) await this.nap(this.o.pollMs ?? 500);
    }
  }
  private nap(ms: number) { return Promise.race([sleep(ms), new Promise<void>((r) => { this.wake = r; })]); }

  /** Finishes the round in progress, then stops. */
  async stop(): Promise<void> {
    if (this.state !== "running") return;
    this.state = "stopped"; this.wake?.();
    await this.loop;
  }
  health(): TriggerRuntimeHealth { return { state: this.state, db: this.db, ...this.counters, lastError: this.lastError }; }
}
