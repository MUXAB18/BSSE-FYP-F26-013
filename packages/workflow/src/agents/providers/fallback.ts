import { ProviderError, type ChatRequest, type ChatResponse, type ModelProvider, type ProviderHealth } from "../provider";

export interface FallbackOptions {
  /** The model name the backup provider serves (the main one's model name means nothing to it). */
  backupModel: string;
  /** How long the main provider gets before the backup takes over. The run's own deadline still applies. Default 20 s. */
  primaryTimeoutMs?: number;
  /** After the main provider fails, skip it for this long so every run does not wait on a broken model. Default 5 min. */
  cooldownMs?: number;
  /** Told once each time the backup takes over (never the prompt or the answer). */
  onFallback?: (info: { from: string; to: string; reason: string; cooldownMs: number }) => void;
  now?: () => number;
  /** Pause between retries when the backup says "slow down" (default 2 s, 5 s, 10 s). Injectable for tests. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

const naps = (ms: number, signal?: AbortSignal) => new Promise<void>((res) => { const t = setTimeout(res, ms); signal?.addEventListener("abort", () => { clearTimeout(t); res(); }, { once: true }); });
const WAITS = [2_000, 5_000, 10_000];

/** What makes the backup worth trying. A refused key or a cancelled run is not a reason: the backup would be refused too, or the person said stop. */
const FALLS_BACK_ON = new Set(["unavailable", "timeout", "rate_limited", "model_missing", "bad_response"]);

/**
 * A main provider (for example a local Ollama model) with a backup (for example a hosted API). The main one answers whenever it can.
 * When it is down, too slow or missing its model, the same request goes to the backup, and the main one is left alone for a while.
 *
 * It keeps the main provider's id, so agents configured for "local" keep working. Because a backup that is a hosted API sends prompts
 * off the machine, `kind` follows the backup: it is "external" whenever the backup is.
 */
export class FallbackProvider implements ModelProvider {
  readonly id: string;
  readonly kind: ModelProvider["kind"];
  readonly label: string;
  readonly capabilities: ModelProvider["capabilities"];
  private skipUntil = 0;
  private readonly now: () => number;
  private readonly primaryMs: number;
  private readonly cooldownMs: number;

  constructor(private readonly primary: ModelProvider, private readonly backup: ModelProvider, private readonly o: FallbackOptions) {
    this.id = primary.id;
    this.kind = backup.kind === "external" || primary.kind === "external" ? "external" : primary.kind;
    this.label = `${primary.label}, with ${backup.label} as backup`;
    this.capabilities = { tools: primary.capabilities.tools && backup.capabilities.tools, structuredOutput: primary.capabilities.structuredOutput && backup.capabilities.structuredOutput };
    this.now = o.now ?? Date.now;
    this.primaryMs = o.primaryTimeoutMs ?? 20_000;
    this.cooldownMs = o.cooldownMs ?? 300_000;
  }

  async chat(req: ChatRequest, signal?: AbortSignal): Promise<ChatResponse> {
    const started = this.now();
    let triedPrimary = false;
    if (this.now() >= this.skipUntil) {
      triedPrimary = true;
      try {
        return await this.primary.chat({ ...req, timeoutMs: Math.max(1, Math.min(req.timeoutMs, this.primaryMs)) }, signal);
      } catch (e) {
        if (!(e instanceof ProviderError) || !FALLS_BACK_ON.has(e.kind) || signal?.aborted) throw e;
        const cool = e.kind === "rate_limited" ? Math.min(this.cooldownMs, 60_000) : this.cooldownMs;
        this.skipUntil = this.now() + cool;
        this.o.onFallback?.({ from: this.primary.id, to: this.backup.id, reason: e.kind, cooldownMs: cool });
      }
    }
    // The backup gets what is left of the run's time, but never less than a few seconds. A free hosted API often says "slow down":
    // wait a little and ask again rather than failing the run for a limit that clears in seconds.
    for (let attempt = 0; ; attempt++) {
      const left = Math.max(5_000, req.timeoutMs - (this.now() - started));
      try {
        return await this.backup.chat({ ...req, model: this.o.backupModel, timeoutMs: Math.min(req.timeoutMs, left) }, signal);
      } catch (e) {
        const wait = WAITS[attempt];
        const keepWaiting = e instanceof ProviderError && e.kind === "rate_limited" && wait !== undefined && !signal?.aborted && left >= wait + 5_000;
        if (!keepWaiting) return this.lastResort(e, req, started, triedPrimary, signal);
        await (this.o.sleep ?? naps)(wait, signal);
      }
    }
  }

  /**
   * The backup could not answer either. If the main provider was being skipped (it failed a little while ago), it may well be back, so give it the
   * rest of the run's time as a last try. If it was already tried in this call, or the backup's trouble is not one a main provider would fix
   * (a refused key, a cancelled run), report the backup's error.
   */
  private async lastResort(err: unknown, req: ChatRequest, started: number, triedPrimary: boolean, signal?: AbortSignal): Promise<ChatResponse> {
    const retryable = err instanceof ProviderError && FALLS_BACK_ON.has(err.kind);
    const left = req.timeoutMs - (this.now() - started);
    if (triedPrimary || !retryable || signal?.aborted || left < 3_000) throw err;
    try {
      const r = await this.primary.chat({ ...req, timeoutMs: left }, signal);
      this.skipUntil = 0;                                  // it answered: stop skipping it
      return r;
    } catch { throw err; }
  }

  /** Healthy if either answers. The main provider's models are listed when it is up, so the screens show the model people expect. */
  async health(signal?: AbortSignal): Promise<ProviderHealth> {
    const [p, b] = await Promise.all([this.primary.health(signal), this.backup.health(signal)]);
    if (p.ok) return p;
    if (b.ok) return { ...b, models: b.models, error: undefined };
    return p;
  }
}
