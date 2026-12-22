"use client";

import { useRouter } from "next/navigation";
import { useCallback } from "react";
import { errorText } from "@/lib/automation/hooks";
import { useToast } from "@/lib/automation/toast";
import type { TriggerKind } from "@/lib/automation/types";

export const TRIGGER_LABEL: Record<TriggerKind, string> = { MANUAL: "Manual", EVENT: "Event", SCHEDULE: "Schedule", WEBHOOK: "Webhook" };
export const TRIGGER_OPTIONS: [string, string][] = [["", "Any trigger"], ["MANUAL", "Manual"], ["EVENT", "Event"], ["SCHEDULE", "Schedule"], ["WEBHOOK", "Webhook"]];
export const EXECUTION_STATUS_OPTIONS: [string, string][] = [["", "Any status"], ["COMPLETED", "Completed"], ["FAILED", "Failed"], ["RUNNING", "Running"], ["WAITING_APPROVAL", "Waiting approval"], ["QUEUED", "Queued"], ["RETRYING", "Retrying"], ["CANCELLED", "Cancelled"], ["TIMED_OUT", "Timed out"]];

/** Runs one action: toast on success, toast with the server's reason on failure. Returns whether it worked. */
export function useAct() {
  const toast = useToast();
  return useCallback(async (fn: () => Promise<unknown>, done: string): Promise<boolean> => {
    try { await fn(); toast.ok(done); return true; } catch (e) { toast.fail(errorText(e)); return false; }
  }, [toast]);
}
export function useGo() { const r = useRouter(); return (href: string) => r.push(href); }

/** A minimal graph that can be activated and run: a manual start that ends at once. Used for "Blank". */
export const BLANK_GRAPH = {
  nodes: [
    { id: "start", type: "trigger.manual", name: "Start", config: {}, inputs: {}, enabled: true, version: 1, position: { x: 0, y: 0 } },
    { id: "done", type: "control.end", name: "Finish", config: {}, inputs: {}, enabled: true, version: 1, position: { x: 240, y: 0 } },
  ],
  edges: [{ from: "start", fromHandle: "default", to: "done", toHandle: "in" }],
};
