import { companyProfileFields } from "./company";
import { z } from "zod";

export const ROLES = ["owner", "manager", "supervisor", "worker", "vendor_admin", "vendor_worker", "buyer_admin", "buyer_viewer", "qc_agent", "platform_admin"] as const;
export const roleSchema = z.enum(ROLES);
export type Role = z.infer<typeof roleSchema>;

/**
 * docs/SECURITY.md §3 as code. A permission is a plain yes or no here. The "own" and "section" limits in the
 * matrix (a worker sees only their tasks) are checked where the data is read, when orders arrive.
 * The UI may hide buttons with this map, but the API check is the only one that counts.
 */
export const PERMISSIONS = [
  "org.settings", "team.manage", "templates.manage", "orders.read", "orders.write", "progress.record", "vendors.read",
  "payments.read", "payments.receipt", "reports.read", "reports.approve", "customers.manage", "disclosure.manage", "audit.read",
  "integrations.manage", "automations.manage",
  // Workflow automation (Chunk 07). read: see workflows and runs. write: edit drafts and templates. publish: activate, pause, archive.
  // run: start and cancel executions. approvals.decide: answer approvals assigned to you. operations.read: queue and workers. operations.manage: resolve stuck jobs.
  "workflows.read", "workflows.write", "workflows.publish", "workflows.run", "approvals.decide", "operations.read", "operations.manage",
  // Approval center and business rules (Chunk 11). request: ask for a decision. decide (above): answer one assigned to you. manage: see every request,
  // reassign, escalate, cancel. rules.read: see rules and test them. rules.manage: write, activate and switch off rules.
  "approvals.request", "approvals.manage", "rules.read", "rules.manage",
  // Agent framework (Chunk 12). read: see agents, runs and model health. run: start and test an agent, cancel a run. manage: choose models, switch agents on, pause them, narrow their tools.
  "agents.read", "agents.run", "agents.manage",
  // Email (docs/EMAIL_INTEGRATION.md). accounts: connect and manage your own mailboxes. send: write and send email, use templates. templates: create and change templates.
  // read: see the email you sent. manage: company-wide: shared mailboxes, everyone's email, cancel and retry anyone's.
  "email.accounts", "email.send", "email.templates", "email.rules", "email.read", "email.manage",
  // Analytics (Chunk 16). read: the seven dashboards and insights. manage: recompute the rollups and set the company time zone.
  "analytics.read", "analytics.manage",
  // Mobile app. notifications.read: your own in-app alerts. buyer.read: the client app's projected view of your own orders (the person must also be linked to a customer).
  "notifications.read", "buyer.read",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const owner: Permission[] = [...PERMISSIONS];
const manager: Permission[] = ["team.manage", "templates.manage", "orders.read", "orders.write", "progress.record", "vendors.read", "payments.read", "payments.receipt", "reports.read", "reports.approve", "customers.manage", "automations.manage",
  "workflows.read", "workflows.write", "workflows.publish", "workflows.run", "approvals.decide", "operations.read", "operations.manage",
  "approvals.request", "approvals.manage", "rules.read", "rules.manage", "agents.read", "agents.run", "agents.manage",
  // A manager does the everyday email work (own mailboxes, writing, templates, their own activity). Company-wide control (shared mailboxes,
  // everyone's email, other people's mailboxes) is the owner's: email.manage.
  "email.accounts", "email.send", "email.templates", "email.rules", "email.read",
  "analytics.read", "notifications.read"];

export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  owner: new Set(owner),
  manager: new Set(manager),
  supervisor: new Set<Permission>(["orders.read", "progress.record", "vendors.read", "workflows.read", "approvals.decide", "approvals.request", "agents.read", "agents.run", "notifications.read"]),
  worker: new Set<Permission>(["progress.record", "notifications.read"]),
  vendor_admin: new Set<Permission>(["team.manage", "progress.record", "notifications.read"]),
  vendor_worker: new Set<Permission>(["progress.record", "notifications.read"]),
  buyer_admin: new Set<Permission>(["team.manage", "payments.read", "buyer.read", "notifications.read"]),
  buyer_viewer: new Set<Permission>(["payments.read", "buyer.read", "notifications.read"]),
  qc_agent: new Set<Permission>([]),
  platform_admin: new Set<Permission>(["team.manage", "audit.read"]),
};
export const can = (role: Role, p: Permission) => ROLE_PERMISSIONS[role].has(p);

/** Roles an organisation can invite people into. Owners come from sign-up, and platform admins never come from an invite. */
export const INVITABLE_ROLES: readonly Role[] = ROLES.filter((r) => r !== "owner" && r !== "platform_admin");

/**
 * Who may give or change whose role. An owner can set any invitable role. A manager can too but cannot
 * touch an owner. Vendor and buyer admins manage only their own kind. Everyone else manages nobody.
 */
export function canAssignRole(actor: Role, target: Role): boolean {
  if (!INVITABLE_ROLES.includes(target)) return false;
  if (actor === "owner" || actor === "manager") return true;
  if (actor === "vendor_admin") return target === "vendor_admin" || target === "vendor_worker";
  if (actor === "buyer_admin") return target === "buyer_admin" || target === "buyer_viewer";
  return false;
}
/** May `actor` change or remove a member who currently has `current`? Nobody below an owner can touch an owner. */
export const canManageMember = (actor: Role, current: Role) => (current === "owner" ? actor === "owner" : canAssignRole(actor, current));

// ------------------------------------------------------------------ auth bodies

export const emailSchema = z.string().trim().toLowerCase().email().max(254);
/** ASVS L1: at least 10 characters. Very common passwords are refused as well. */
const COMMON = new Set(["password12", "password123", "1234567890", "12345678910", "qwertyuiop", "iloveyou12", "letmein1234", "admin12345", "welcome123", "passw0rd123", "pakistan123", "sialkot123"]);
export const passwordSchema = z.string().min(10, "Use at least 10 characters").max(128)
  .refine((p) => !COMMON.has(p.toLowerCase()), "That password is too common")
  .refine((p) => new Set(p).size >= 4, "Use more different characters");

export const signupBody = z.object({ name: z.string().trim().min(1).max(100), email: emailSchema, password: passwordSchema, orgName: z.string().trim().min(2).max(120) }).strict();
export const onboardBody = z.object({ orgName: z.string().trim().min(2).max(120), ...companyProfileFields }).strict();
export const loginBody = z.object({ email: emailSchema, password: z.string().min(1).max(128) }).strict();
export const refreshBody = z.object({ refreshToken: z.string().min(20).max(200) }).strict();
export const inviteBody = z.object({ email: emailSchema, role: roleSchema }).strict();
export const acceptInviteBody = z.object({ token: z.string().min(20).max(200), name: z.string().trim().min(1).max(100).optional(), password: passwordSchema.optional() }).strict();
export const changeRoleBody = z.object({ role: roleSchema }).strict();
