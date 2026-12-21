import type { Channel } from "@exora/shared";

export interface OutgoingMessage {
  channel: Channel;
  to: string;
  text: string;
  /** Same value on every retry. A real provider uses it to avoid sending twice. */
  idempotencyKey: string;
}
export interface Provider { send(m: OutgoingMessage): Promise<{ id: string }>; }
export type Providers = Record<Channel, Provider>;
