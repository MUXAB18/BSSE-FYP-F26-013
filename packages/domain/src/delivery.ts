import type { Channel } from "@exora/shared";
import { render, validateReport, type FactPack } from "./reports";

export interface Recipient { email: string | null; phoneE164: string | null; }

/** Where a message to this customer goes on a channel. Empty means nothing is on file. */
export function addressFor(channel: Channel, c: Recipient): string {
  if (channel === "email") return c.email ?? "";
  if (channel === "portal") return "portal";
  return c.phoneE164 ?? "";
}

/**
 * The words that go out on one channel. The tracking link is a fact like any other, so the
 * validator still blocks typed numbers and vendor names. Short channels keep two paragraphs and the link.
 */
export function messageFor(channel: Channel, template: string, facts: FactPack, trackingUrl: string, vendorNames: string[]): { text: string } | { error: string } {
  const full = `${template}\n\nTrack this order any time: {{link}}`;
  const all = { ...facts, link: trackingUrl };
  const errors = validateReport(full, all, vendorNames);
  if (errors.length) return { error: errors[0] };
  const text = render(full, all);
  return { text: channel === "email" || channel === "portal" ? text : `${text.split("\n\n").slice(0, 2).join("\n\n")}\n\nTrack: ${trackingUrl}` };
}
