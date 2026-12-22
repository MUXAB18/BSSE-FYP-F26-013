/**
 * Permissions that belong to the automation console. Holding one through a company role is not enough: when the API has an administrator list
 * (`AUTOMATION_ADMINS`), only those people may use them, whatever their role (owner included). That covers everything the console does: reading
 * workflows and runs, creating and changing them, publishing, running, answering approvals, the queue, rules and linked accounts.
 * Strings, not `Permission`, so this list can name a permission before it exists everywhere. Add a new automation permission here.
 * Not on it: audit.read, which is the company's audit log and is not only about automation.
 */
export const ADMIN_ONLY_PERMISSIONS: ReadonlySet<string> = new Set([
  "workflows.read", "workflows.write", "workflows.publish", "workflows.run",
  "approvals.request", "approvals.decide", "approvals.manage",
  "operations.read", "operations.manage",
  "rules.read", "rules.manage",
  "agents.read", "agents.run", "agents.manage",
  "automations.manage", "integrations.manage",
]);
export const isAdminOnly = (permission: string): boolean => ADMIN_ONLY_PERMISSIONS.has(permission);
