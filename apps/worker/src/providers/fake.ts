import { randomUUID } from "node:crypto";
import type { OutgoingMessage, Provider, Providers } from "./types";

/**
 * PROVIDERS=fake. Records what it was asked to send and never touches the network.
 * `failNext` makes the next calls throw, to exercise retries; `onAccepted` stands in for the delivery webhook.
 */
export class FakeProvider implements Provider {
  readonly sent: (OutgoingMessage & { id: string })[] = [];
  failNext = 0;
  failWith = "Provider is unavailable";
  constructor(private readonly onAccepted?: (m: OutgoingMessage, id: string) => Promise<void> | void) {}
  async send(m: OutgoingMessage) {
    if (this.failNext > 0) { this.failNext--; throw new Error(this.failWith); }
    // Like real providers, the same idempotency key returns the first result instead of sending again.
    const again = this.sent.find((x) => x.idempotencyKey === m.idempotencyKey);
    if (again) return { id: again.id };
    const id = `fake-${randomUUID()}`;
    this.sent.push({ ...m, id });
    await this.onAccepted?.(m, id);
    return { id };
  }
}
export const fakeProviders = (onAccepted?: FakeProvider["onAccepted"]): Providers & { fakes: Record<string, FakeProvider> } => {
  const fakes = { email: new FakeProvider(onAccepted), whatsapp: new FakeProvider(onAccepted), sms: new FakeProvider(onAccepted), portal: new FakeProvider(onAccepted) };
  return { ...fakes, fakes };
};
