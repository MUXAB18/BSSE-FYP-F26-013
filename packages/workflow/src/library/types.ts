import type { GraphInput } from "../definition";

/**
 * The template library: ready-made workflows a company installs, fills in and tests before anything is switched on.
 * A template is code (it ships with the platform and a test checks every one against the real node registry), and installing one
 * creates an ordinary, editable draft workflow. Nothing here is a picture of a workflow.
 */

export const LIBRARY_CATEGORIES = [
  { id: "order_management", name: "Order management", blurb: "New orders, chat requests, missing details, changes and buyer sign-off." },
  { id: "production", name: "Production", blurb: "Stages, delays, daily summaries, vendor deadlines and escalation." },
  { id: "evidence", name: "Evidence", blurb: "Photos and counts from the floor: processing, verification, rejection and buyer reports." },
  { id: "delivery", name: "Delivery", blurb: "Risk to the promised date, recalculation, approved date changes and shipment news." },
  { id: "compliance", name: "Compliance", blurb: "Compliance document reminders and traceability export requests." },
  { id: "finance", name: "Finance", blurb: "Milestone invoice drafts, overdue payments and reconciliation." },
  { id: "reporting", name: "Reporting", blurb: "Weekly exporter report, vendor performance and buyer order reports." },
] as const;
export type LibraryCategory = (typeof LIBRARY_CATEGORIES)[number]["id"];

/** What a template could do that a person would want to know about before it goes live. */
export const RISK_KINDS = ["buyer_message", "business_record", "financial_document", "external_send"] as const;
export type RiskKind = (typeof RISK_KINDS)[number];
export const RISK_LABEL: Record<RiskKind, string> = {
  buyer_message: "Can lead to a message reaching a buyer",
  business_record: "Can lead to a change in an order or another business record",
  financial_document: "Can create or touch a financial document (invoice or payment reminder)",
  external_send: "Sends data to a web address outside Exora",
};

export type ParamType = "text" | "multiline" | "url" | "integer" | "number" | "choice" | "multichoice" | "time" | "weekday" | "uuid";
export type ParamValue = string | number | string[];

/** Where a setting lands in the copied graph. `at` is `config.<path>` or `inputs.<field>` (an expression); numbers in a path index a list. */
export interface ParamTarget {
  node: string;
  at: string;
  /** For an expression: the text to store, with `{{value}}` where the setting goes (a text is quoted safely, a number is written as is). */
  template?: string;
  /** Multiply a number first (hours to milliseconds). */
  scale?: number;
  /** Store the value inside a one-item list. */
  wrap?: "array";
}

export interface TemplateParam {
  key: string;
  label: string;
  help: string;
  type: ParamType;
  /** A setting with no default must be given before the workflow can be published. */
  required: boolean;
  default?: ParamValue;
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
  /** A value that works, used by the tests and shown as a hint. Never applied unless the person types it. */
  sample: ParamValue;
  targets: ParamTarget[];
}

export interface TemplateTrigger { kind: "event" | "schedule" | "webhook" | "manual"; summary: string }

export interface LibraryTemplate {
  id: `library:${string}`;
  name: string;
  description: string;
  category: LibraryCategory;
  trigger: TemplateTrigger;
  graph: GraphInput;
  /** The configuration the person is asked for when installing. */
  params: TemplateParam[];
  /** In words: what a person has to approve, and when. */
  approvals: string[];
  /** In words: what happens when a step fails, nobody answers or the data is incomplete. */
  failureHandling: string[];
  /** Raised when the graph or its settings change in a way an installed copy would notice. */
  version: number;
  /** What it does and, as important, what it does not do. Markdown. */
  documentation: string;
  /** Example data for the trigger, for testing a copy on paper (webhook and manual starts carry data the platform cannot make up). */
  testPayload?: Record<string, unknown>;
  /** Everything this template could lead to that deserves an explicit confirmation before publishing. Empty only when it touches nothing outside Exora's own reading and asking. */
  risks: RiskKind[];
}

/** What the API shows for a template; the graph comes separately. */
export interface TemplateSummary {
  id: string; name: string; description: string; category: LibraryCategory; trigger: TemplateTrigger; version: number; risks: RiskKind[];
  requiredParams: number; steps: number;
}
