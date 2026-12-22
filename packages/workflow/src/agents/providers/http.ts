import { ProviderError } from "../provider";

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }) => Promise<{
  ok: boolean; status: number; text(): Promise<string>;
}>;

/** A reply larger than this is refused: no model needs to send four megabytes back to an agent. */
export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/**
 * One HTTP call to a model server with every failure turned into a ProviderError. `signal` is the run's cancellation;
 * `timeoutMs` is this call's own deadline. Which of the two fired decides "aborted" or "timeout".
 */
export async function callJson(fetchImpl: FetchLike, url: string, o: { method?: "GET" | "POST"; headers?: Record<string, string>; body?: unknown; timeoutMs: number; signal?: AbortSignal }): Promise<unknown> {
  const timeout = AbortSignal.timeout(o.timeoutMs);
  const signal = o.signal ? AbortSignal.any([o.signal, timeout]) : timeout;
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await fetchImpl(url, { method: o.method ?? "POST", headers: { "content-type": "application/json", ...o.headers }, ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}), signal });
  } catch (e) {
    if (o.signal?.aborted) throw new ProviderError("aborted", "The call was cancelled", false);
    if (timeout.aborted || (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError"))) throw new ProviderError("timeout", `The model did not answer within ${Math.round(o.timeoutMs / 1000)} seconds`);
    throw new ProviderError("unavailable", "The model server could not be reached");
  }
  let text: string;
  try { text = await res.text(); } catch {
    if (o.signal?.aborted) throw new ProviderError("aborted", "The call was cancelled", false);
    throw new ProviderError(timeout.aborted ? "timeout" : "unavailable", timeout.aborted ? "The model stopped answering" : "The connection to the model server dropped");
  }
  if (text.length > MAX_RESPONSE_BYTES) throw new ProviderError("bad_response", "The model server's answer was too large", false);
  if (!res.ok) {
    const detail = errorDetail(text);
    if (res.status === 401 || res.status === 403) throw new ProviderError("auth", "The model server refused the credentials", false);
    if (res.status === 404 && /model/i.test(detail)) throw new ProviderError("model_missing", `The model server does not have that model${detail ? `: ${detail}` : ""}`, false);
    if (res.status === 429) throw new ProviderError("rate_limited", "The model server asked us to slow down");
    if (res.status >= 500) throw new ProviderError("unavailable", `The model server failed (${res.status})`);
    throw new ProviderError("bad_response", `The model server refused the request (${res.status})${detail ? `: ${detail}` : ""}`, false);
  }
  try { return JSON.parse(text); } catch { throw new ProviderError("bad_response", "The model server's answer was not JSON", false); }
}

/** A short, safe piece of an error body: no keys, no long dumps. */
function errorDetail(body: string): string {
  try {
    const j = JSON.parse(body) as { error?: unknown; message?: unknown };
    const m = typeof j.error === "string" ? j.error : typeof (j.error as { message?: unknown } | undefined)?.message === "string" ? (j.error as { message: string }).message : typeof j.message === "string" ? j.message : "";
    // Anything that looks like a key or token is hidden before the text can be stored or shown.
    return m.replace(/\s+/g, " ").replace(/Bearer\s+\S+/gi, "Bearer [hidden]").replace(/\b(?:sk|pk|ak|key|tok)[-_][A-Za-z0-9_-]{6,}/gi, "[hidden]").replace(/[A-Za-z0-9_-]{24,}/g, "[hidden]").slice(0, 200);
  } catch { return ""; }
}

export const defaultFetch: FetchLike = (url, init) => fetch(url, init as RequestInit);
export const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const asNumber = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
