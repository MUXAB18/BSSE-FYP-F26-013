export interface Tokens { accessToken: string; refreshToken: string; expiresIn: number }
/** What asking for new tokens came to: new tokens, "denied" (the session is over: sign in again), or "offline" (the server did not answer: try again later, keep the session). */
export type Renewal = Tokens | "denied" | "offline";

/**
 * The API swaps a refresh token for new ones exactly once, and treats a second use as theft: it ends the whole session. A page makes
 * several calls at the same moment, so when the short-lived access cookie runs out they all arrive holding the same refresh token.
 * This lets the first call ask and gives everyone the same answer for `keepMs`, so the token is never sent twice. Answers are kept in
 * this server's memory, which is enough for one server; several servers would need a shared store.
 */
export function singleFlight(call: (refreshToken: string) => Promise<Renewal>, keepMs = 60_000, now: () => number = Date.now) {
  const seen = new Map<string, { at: number; result: Promise<Renewal> }>();
  return (refreshToken: string): Promise<Renewal> => {
    const t = now();
    for (const [k, v] of seen) if (t - v.at > keepMs) seen.delete(k);
    const hit = seen.get(refreshToken);
    if (hit) return hit.result;
    const result = call(refreshToken).then(
      (r) => { if (r === "offline") seen.delete(refreshToken); return r; },
      (e) => { seen.delete(refreshToken); throw e; },
    );
    seen.set(refreshToken, { at: t, result });
    return result;
  };
}
