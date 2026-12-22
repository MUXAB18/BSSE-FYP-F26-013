import type { Schema } from "./schema";
import { BUSINESS_EVENTS } from "./triggers/events";

/**
 * The business events a workflow can be started by, and the fields each one carries. A module that emits an event
 * registers its payload shape here, which is what lets the validator check `trigger.reportId` before anything runs.
 * Payloads hold allow-listed fields only (AGENTS.md rule 2).
 */
export class EventCatalog {
  private readonly events = new Map<string, Schema>();
  register(topic: string, payload: Schema): this {
    if (!/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/.test(topic)) throw new Error(`Event topic "${topic}" must be lowercase dotted words`);
    if (this.events.has(topic)) throw new Error(`Event ${topic} is already registered`);
    if (payload.kind !== "object") throw new Error(`Event ${topic}: payload must be an object schema`);
    this.events.set(topic, payload);
    return this;
  }
  get(topic: string): Schema | undefined { return this.events.get(topic); }
  list(): string[] { return [...this.events.keys()].sort(); }
}

/** The events the platform emits today (see BUSINESS_EVENTS, which also says which code writes each one). */
export function platformEvents(): EventCatalog {
  const c = new EventCatalog();
  for (const e of BUSINESS_EVENTS) c.register(e.topic, e.payload);
  return c;
}
