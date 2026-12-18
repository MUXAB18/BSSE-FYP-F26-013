import type { OrderEvent } from "../types";

/** Per-order hash chain (docs/TRACEABILITY_PRIVACY.md). Works in the browser and in Node. */
const GENESIS = "0".repeat(64);

async function sha256(text: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const payload = (e: OrderEvent) => JSON.stringify([e.seq, e.at, e.type, e.text, e.actor]);

export async function buildChain(events: OrderEvent[], from = GENESIS): Promise<string[]> {
  const out: string[] = [];
  let prev = from;
  for (const e of events) out.push((prev = await sha256(prev + payload(e))));
  return out;
}

/** Returns the seq of the first event that does not match, or null when the chain is intact. */
export async function firstBroken(events: OrderEvent[], hashes: string[]): Promise<number | null> {
  const fresh = await buildChain(events);
  const i = fresh.findIndex((h, n) => h !== hashes[n]);
  if (i >= 0) return events[i].seq;
  return events.length === hashes.length ? null : events.length + 1;
}
