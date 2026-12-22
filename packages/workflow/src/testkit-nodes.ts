import type { EdgeDef } from "./definition";

/** Small constructors for graphs written in code (the built-in templates). */
export const node = (id: string, type: string, extra: { config?: Record<string, unknown>; inputs?: Record<string, string> } = {}) =>
  ({ id, type, name: id, config: extra.config ?? {}, inputs: extra.inputs ?? {}, enabled: true, version: 1, position: { x: 0, y: 0 } });
export const edge = (from: string, to: string, fromHandle = "default", toHandle = "in"): EdgeDef => ({ from, fromHandle, to, toHandle });
export const end = (id: string) => node(id, "control.end");
