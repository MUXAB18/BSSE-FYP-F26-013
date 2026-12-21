import type { Channel } from "@exora/shared";

export interface OutgoingMessage {
  channel: Channel;
  to: string;
  text: string;
  /** Same value on every retry. A real provider uses it to avoid sending twice. */
  idempotencyKey: string;
  /** Which organisation is sending, so a live provider can pick that organisation's own linked account. */
  orgId?: string;
}
export interface Provider { send(m: OutgoingMessage): Promise<{ id: string }>; }
export type Providers = Record<Channel, Provider>;
