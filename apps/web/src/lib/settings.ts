"use client";

import { DEFAULT_CRM, isCrm, cleanList, STANDARD_STAGE, type CrmPrefs } from "./crm-prefs";
import { DEFAULT_MENU, isMenu } from "./menu";
import { announcePrefs, resetLook, useStored } from "./prefs";
import { SETTINGS_KEYS, makeBackup, parseBackup } from "./backup";
import { LOOK, LOOK_KEYS, isHex, onColour } from "./look";
import { DEFAULT_REGIONAL, isRegional } from "./regional";
import { TODAY } from "./demo/catalog";
import { scoreLead } from "./domain/leads";
import type { Lead, LeadStage } from "./types";

export const useMenu = () => useStored("menu", DEFAULT_MENU, isMenu);
export const useRegional = () => useStored("regional", DEFAULT_REGIONAL, isRegional);
export const useCrm = () => useStored("crm", DEFAULT_CRM, isCrm);

interface AssistantPref { on: boolean }
const ASSISTANT_ON: AssistantPref = { on: true };
const isAssistant = (v: unknown): v is AssistantPref => !!v && typeof (v as AssistantPref).on === "boolean";
/** Whether the Exora AI chat button is shown in the bottom right corner. */
export const useAssistantPref = () => useStored("assistant", ASSISTANT_ON, isAssistant);

/** The name to show for a pipeline step: the person's own, or the standard one. */
export function useStageName(): (code: LeadStage) => string {
  const [crm] = useCrm();
  return (code) => (code === "lost" ? "Lost" : crm.stageNames[code]?.trim() || STANDARD_STAGE[code]);
}
/** The five pipeline steps with their current names. */
export function useStages(): { code: Exclude<LeadStage, "lost">; label: string }[] {
  const name = useStageName();
  return (Object.keys(STANDARD_STAGE) as Exclude<LeadStage, "lost">[]).map((code) => ({ code, label: name(code) }));
}
/** Scores a lead with the Hot and Warm cut-offs the person chose. */
export function useScorer() {
  const [crm] = useCrm();
  return (l: Lead) => scoreLead(l, TODAY, { hot: crm.hot, warm: crm.warm });
}
export { cleanList };
export type { CrmPrefs };

/** Reads the saved choices out of localStorage into a plain object. */
export function collectSettings(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of SETTINGS_KEYS) { try { const v = localStorage.getItem(`exora-${k}`); if (v) out[k] = v; } catch { /* unreadable: skipped */ } }
  return out;
}
export const settingsFile = () => JSON.stringify(makeBackup(collectSettings()), null, 2);

/** Writes a restored file's choices and applies the look straight away. */
export function applySettings(settings: Record<string, string>) {
  for (const k of SETTINGS_KEYS) { try { localStorage.removeItem(`exora-${k}`); } catch { /* ignore */ } }
  for (const [k, v] of Object.entries(settings)) { try { localStorage.setItem(`exora-${k}`, v); } catch { /* ignore */ } }
  const d = document.documentElement;
  for (const k of LOOK_KEYS) { const v = settings[k]; if ((LOOK[k] as readonly string[]).includes(v)) d.dataset[k] = v; else delete d.dataset[k]; }
  delete d.dataset.themeMode;
  if (settings.theme === "auto") { d.dataset.themeMode = "auto"; if (matchMedia("(prefers-color-scheme: dark)").matches) d.dataset.theme = "dark"; else delete d.dataset.theme; }
  const hex = settings["accent-custom"];
  if (d.dataset.accent === "custom" && isHex(hex)) { d.style.setProperty("--custom-accent", hex); d.style.setProperty("--custom-on", onColour(hex)); } else if (d.dataset.accent === "custom") delete d.dataset.accent;
  announcePrefs();
}
/** Forgets every choice and goes back to how the app first looked. */
export function resetAllSettings() {
  resetLook();
  for (const k of SETTINGS_KEYS) { try { localStorage.removeItem(`exora-${k}`); } catch { /* ignore */ } }
  announcePrefs();
}
export { parseBackup };
