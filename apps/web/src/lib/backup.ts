/** A saved copy of the settings a person chose, so they can keep it, move it to another browser or go back to it. */
export const SETTINGS_KEYS = [
  "theme", "accent", "accent-custom", "density", "radius", "bg", "glass", "motion", "contrast", "text",
  "menu", "regional", "crm", "assistant", "dashboard", "order-views",
] as const;
const MAX_VALUE = 50_000;

export interface Backup { app: "exora"; version: 1; savedAt: string; settings: Record<string, string> }

export const makeBackup = (settings: Record<string, string>, now = new Date()): Backup => ({ app: "exora", version: 1, savedAt: now.toISOString(), settings });

/** Reads a saved file. Only known settings are kept; anything else in the file is dropped. */
export function parseBackup(text: string): { ok: true; settings: Record<string, string> } | { ok: false; error: string } {
  let data: unknown;
  try { data = JSON.parse(text); } catch { return { ok: false, error: "This is not a settings file. Choose a file saved from Exora." }; }
  const b = data as Partial<Backup> | null;
  if (!b || b.app !== "exora" || typeof b.settings !== "object" || b.settings === null || Array.isArray(b.settings)) return { ok: false, error: "This file was not saved from Exora settings." };
  if (b.version !== 1) return { ok: false, error: "This file is from a newer version of Exora." };
  const settings: Record<string, string> = {};
  for (const k of SETTINGS_KEYS) {
    const v = (b.settings as Record<string, unknown>)[k];
    if (typeof v === "string" && v.length <= MAX_VALUE) settings[k] = v;
  }
  return Object.keys(settings).length ? { ok: true, settings } : { ok: false, error: "The file has no settings in it." };
}
