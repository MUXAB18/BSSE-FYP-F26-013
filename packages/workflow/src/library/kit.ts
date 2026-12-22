import type { EdgeDef, GraphInput } from "../definition";
import { edge as plainEdge, node } from "../testkit-nodes";
import type { ParamTarget, TemplateParam } from "./types";

/** Small constructors for the library's graphs. A step has a name a person can read on the canvas; the plain `node` helper names it after its id. */
export const step = (id: string, name: string, type: string, extra: Parameters<typeof node>[2] = {}) => ({ ...node(id, type, extra), name });
export const finish = (id: string, name: string, outcome: "success" | "failure" = "success") => ({ ...node(id, "control.end", outcome === "success" ? {} : { config: { outcome } }), name });
export const edge = (from: string, to: string, fromHandle = "default"): EdgeDef => plainEdge(from, to, fromHandle);
/** The run could not read or send: it takes this path instead of failing the whole run. */
export const onError = (from: string, to: string) => edge(from, to, "on_error");

/** A person decides. `title` and `summary` are expressions. Wait and role come from the shared settings below. */
export const ask = (id: string, name: string, title: string, summary?: string, defaults: { role?: "owner" | "manager" | "supervisor"; hours?: number; escalate?: boolean } = {}) =>
  step(id, name, "approval.human", {
    config: { assigneeRole: defaults.role ?? "manager", timeoutMs: (defaults.hours ?? 48) * 3_600_000, onTimeout: defaults.escalate ? "escalate" : "reject" },
    inputs: { title, ...(summary ? { summary } : {}) },
  });

/** The three ways a person's question can end, wired to three ends. */
export function answers(from: string, ends: { approved: string; rejected: string; timeout: string }): EdgeDef[] {
  return [edge(from, ends.approved, "approved"), edge(from, ends.rejected, "rejected"), edge(from, ends.timeout, "timeout")];
}

export const ROLE_OPTIONS = [{ value: "owner", label: "Owner" }, { value: "manager", label: "Manager" }, { value: "supervisor", label: "Supervisor" }];
export const LANGUAGE_OPTIONS = [{ value: "en", label: "English" }, { value: "ur", label: "Urdu" }];
export const WEEKDAY_OPTIONS = [{ value: "1", label: "Monday" }, { value: "2", label: "Tuesday" }, { value: "3", label: "Wednesday" }, { value: "4", label: "Thursday" }, { value: "5", label: "Friday" }, { value: "6", label: "Saturday" }, { value: "0", label: "Sunday" }];

/** "Who decides" and "how long to wait" for every question a template asks a person. */
export function askParams(ids: string[], defaults: { role?: "owner" | "manager" | "supervisor"; hours?: number } = {}): TemplateParam[] {
  return [
    { key: "assignee", label: "Who decides", help: "The role asked to answer. If nobody with that role can, the approval center says so.", type: "choice", required: false, default: defaults.role ?? "manager", options: ROLE_OPTIONS, sample: "owner",
      targets: ids.map((node): ParamTarget => ({ node, at: "config.assigneeRole" })) },
    { key: "waitHours", label: "Hours to wait for an answer", help: "After this long without an answer the question closes as not answered; the run ends as failed.", type: "integer", required: false, default: defaults.hours ?? 48, min: 1, max: 720, sample: 24,
      targets: ids.map((node): ParamTarget => ({ node, at: "config.timeoutMs", scale: 3_600_000 })) },
  ];
}

export const timeParam = (node: string, def = "09:00", label = "Time of day"): TemplateParam =>
  ({ key: "time", label, help: "Local time in the company's time zone (24-hour, for example 09:00).", type: "time", required: false, default: def, sample: "07:30", targets: [{ node, at: "config.time" }] });
export const weekdayParam = (node: string, def = "1", label = "Day of the week"): TemplateParam =>
  ({ key: "weekday", label, help: "The day the run starts.", type: "weekday", required: false, default: def, options: WEEKDAY_OPTIONS, sample: "5", targets: [{ node, at: "config.days", wrap: "array" }] });
export const urlParam = (key: string, label: string, help: string, targets: ParamTarget[]): TemplateParam =>
  ({ key, label, help, type: "url", required: true, sample: "https://hooks.example.org/exora", targets });
export const languageParam = (targets: ParamTarget[], def = "en"): TemplateParam =>
  ({ key: "language", label: "Language of the result", help: "The language the AI agent writes in.", type: "choice", required: false, default: def, options: LANGUAGE_OPTIONS, sample: "ur", targets });

export interface Draft { graph: GraphInput }

/** The documentation every template carries: what it does and, as important, what it does not do. */
export function doc(intro: string, does: string[], doesNot: string[], notes: string[] = []): string {
  return [intro, "", "## What it does", ...does.map((d, i) => `${i + 1}. ${d}`), "", "## What it does not do", ...doesNot.map((d) => `- ${d}`), ...(notes.length ? ["", "## Good to know", ...notes.map((n) => `- ${n}`)] : [])].join("\n");
}
