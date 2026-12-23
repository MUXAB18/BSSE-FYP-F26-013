/**
 * UI-side types. Names follow docs/GLOSSARY.md and docs/DATA_MODEL.md.
 * They move to packages/shared (zod schemas) when the API exists.
 */
export type OrderStatus =
  | "draft" | "confirmed" | "in_production" | "ready_to_ship"
  | "shipped" | "closed" | "on_hold" | "cancelled";
export type Risk = "on_track" | "at_risk" | "late";
export type StageType = "process" | "qc_checkpoint" | "packing";
export type LotStageStatus = "pending" | "in_progress" | "done";
export type Currency = "USD" | "EUR" | "GBP";
export type Incoterm = "EXW" | "FOB" | "CIF" | "CFR" | "DAP" | "DDP";
export type ReportMode = "auto_send" | "approve_first" | "digest_only";
export type Disclosure = "private" | "pseudonymous" | "disclosed";
export type MilestoneStatus = "pending" | "due" | "overdue" | "partially_paid" | "paid";

export interface StageTemplate {
  code: string;
  name: string;
  nameUr: string;
  type: StageType;
  ratePerDay: number;
  outsourceable: boolean;
}
export interface ProductTemplate {
  id: string;
  name: string;
  category: string;
  stages: StageTemplate[];
}

export interface Assignee {
  type: "section" | "vendor";
  id: string;
}
export interface Section {
  id: string;
  name: string;
  stageCodes: string[];
  capacityPerDay: number;
}
export interface Attestation {
  kind: string;
  validUntil: string;
}
export interface Vendor {
  id: string;
  name: string;
  area: string;
  phone: string;
  capabilities: string[];
  capacityPerDay: number;
  /** Observed rate / expected rate. 1 = as planned. */
  rateRatio: number;
  onTimePct: number | null;
  rejectPct: number | null;
  appStatus: "joined" | "invited" | "offline";
  attestations: Attestation[];
  /** Details kept for the exporter only. Never shown to buyers. */
  contactPerson?: string;
  paymentTerms?: string;
  notes?: string;
  favourite?: boolean;
}

export interface Buyer {
  id: string;
  name: string;
  country: string;
  contactEmail: string;
  reportMode: ReportMode;
  disclosure: Disclosure;
  portalStatus: "active" | "invited" | "none";
  city: string;
  address: string;
  website: string;
  /** Picture chosen in this browser; an object URL until file storage exists. */
  photo?: string;
  since: string;
  favourite: boolean;
  /** Business details kept for invoicing and quoting. All optional. */
  taxId?: string;
  paymentTerms?: string;
  incoterm?: Incoterm;
  billingEmail?: string;
  notes?: string;
  tags?: string[];
  crm: CrmRecord;
}

export interface Contact { id: string; name: string; title: string; email: string; phone: string; }
export interface CrmTask { id: string; text: string; due: string; done: boolean; }
export interface CrmMessage { id: string; at: string; from: "us" | "them"; channel: "WhatsApp" | "Email" | "Call"; text: string; }
/** Everything we keep about a person or company we deal with. The first contact is the main one. */
export interface CrmRecord { contacts: Contact[]; tasks: CrmTask[]; messages: CrmMessage[]; }

export type LeadStage = "new" | "contacted" | "sampling" | "quoted" | "won" | "lost";
export interface Lead {
  id: string;
  company: string;
  country: string;
  city: string;
  /** Where the lead came from. The list to pick from is set in Settings > CRM. */
  source: string;
  stage: LeadStage;
  templateId: string;
  quantity: number;
  valueMinor: number;
  currency: Currency;
  owner: string;
  createdAt: string;
  /** Set when the lead becomes a customer. */
  buyerId: string | null;
  lostReason?: string;
  crm: CrmRecord;
}

export interface LotStage {
  code: string;
  status: LotStageStatus;
  qtyIn: number;
  qtyDone: number;
  qtyRejected: number;
  assignee: Assignee;
}
export interface Lot {
  id: string;
  lotNo: number;
  quantity: number;
  qrToken: string;
  stages: LotStage[];
}

export interface Receipt {
  id: string;
  amountMinor: number;
  receivedAt: string;
  reference: string;
}
export interface Milestone {
  id: string;
  label: string;
  amountMinor: number;
  dueDate: string | null;
  /** True when the money must arrive before goods leave. */
  beforeShipment: boolean;
  receipts: Receipt[];
  /** When the invoice was sent to the buyer. Not set until then. */
  sentAt?: string;
  /** When reminders were sent. */
  reminders?: string[];
}

export interface OrderEvent {
  seq: number;
  at: string;
  type: string;
  text: string;
  actor: string;
}

export interface Order {
  id: string;
  code: string;
  buyerPoNo: string;
  buyerId: string;
  status: OrderStatus;
  templateId: string;
  description: string;
  quantity: number;
  unitPriceMinor: number;
  currency: Currency;
  incoterm: Incoterm;
  paymentTerms: string;
  requestedShipDate: string;
  promisedShipDate: string | null;
  notes: string;
  lots: Lot[];
  milestones: Milestone[];
  events: OrderEvent[];
}

export interface Issue {
  id: string;
  orderId: string;
  kind: "material" | "machine" | "quality" | "labour" | "count_mismatch";
  severity: "low" | "medium" | "high";
  description: string;
  delayDays: number;
  reportedBy: string;
  reportedAt: string;
  status: "open" | "resolved";
}

export type FactPack = Record<string, string>;
export interface Report {
  id: string;
  orderId: string;
  buyerId: string;
  kind: "stage" | "delay" | "payment_reminder";
  trigger: string;
  createdAt: string;
  status: "pending_approval" | "sent" | "rejected";
  /** Text with {{fact}} placeholders. The writer never types a number. */
  template: string;
  facts: FactPack;
  rejectReason?: string;
}

export interface AppNotification {
  id: string;
  title: string;
  body: string;
  href: string;
  at: string;
  read: boolean;
}
export interface Member {
  id: string;
  name: string;
  contact: string;
  role: "owner" | "manager" | "supervisor" | "worker";
  status: "active" | "invited";
  photo?: string;
}

export interface AppData {
  orders: Order[];
  buyers: Buyer[];
  leads: Lead[];
  vendors: Vendor[];
  sections: Section[];
  issues: Issue[];
  reports: Report[];
  notifications: AppNotification[];
  members: Member[];
  /** Pieces finished per day across all stages, oldest first; last = today. */
  dailyOutput: { date: string; qty: number }[];
  /** CRM assistant (F-CRM-05 to F-CRM-09): which rules are on, what they did, and suggestions put away. */
  crmAuto: CrmAuto;
  /** Report delivery (F-AI-04, F-NTF-04): which channels each customer gets, and the outbox. */
  delivery: DeliveryState;
  /** Linked accounts and automations (F-INT-01 to F-INT-04). */
  links: LinksState;
}
export type ProviderId = "whatsapp_cloud" | "facebook_page" | "instagram" | "telegram_bot" | "email_smtp" | "gmail" | "outlook" | "google_sheets" | "exora_sheets" | "webhook";
export interface LinkedAccount { id: string; provider: ProviderId; label: string; status: "connected" | "needs_attention"; /** Non-secret display text, never a credential. */ detail: string; at: string; }
export type FlowCondition = { field: string; op: "eq" | "neq" | "contains" | "gt" | "lt" | "exists"; value?: string };
export type FlowAction =
  | { type: "send_message"; accountId: string; to: string; text: string }
  | { type: "post_page"; accountId: string; text: string; imageUrl?: string }
  | { type: "append_row"; accountId: string; tab: string; values: string[] }
  | { type: "call_webhook"; accountId: string };
export interface Flow { id: string; name: string; enabled: boolean; event: string; conditions: FlowCondition[]; actions: FlowAction[]; }
export interface FlowRun { id: string; flowId: string; flowName: string; event: string; at: string; status: "succeeded" | "failed"; lines: string[]; }
export interface LinksState { accounts: LinkedAccount[]; flows: Flow[]; runs: FlowRun[]; /** Rows appended to in-app sheets, keyed by tab name. */ sheets: Record<string, string[][]>; }
export type Channel = "email" | "whatsapp" | "sms" | "portal";
export type DeliveryStatus = "queued" | "sent" | "delivered" | "failed";
export interface Delivery {
  id: string;
  reportId: string;
  buyerId: string;
  channel: Channel;
  /** Where it went, for example an email address. Empty when none was on file. */
  to: string;
  status: DeliveryStatus;
  attempts: number;
  at: string;
  error?: string;
  /** Set when this copy was sent because another channel failed. */
  fallbackFor?: Channel;
  text: string;
}
export interface DeliveryState { prefs: Record<string, Channel[]>; items: Delivery[]; }
export type CrmRuleId = "new_lead" | "unanswered" | "quiet_lead" | "quote_chase" | "payment_overdue";
export interface CrmAuto {
  rules: Record<CrmRuleId, boolean>;
  log: { id: string; at: string; rule: CrmRuleId; name: string; text: string }[];
  dismissed: string[];
}
