/**
 * Permissions that create or change automations. Holding one through a company role is not enough: when the API has an administrator list
 * (`AUTOMATION_ADMINS`), only those people may use them, whatever their role. Reading, running, approving and watching stay with the roles.
 * Strings, not `Permission`, so this list can name a permission before it exists everywhere. Add a new edit permission here.
 */
export const ADMIN_ONLY_PERMISSIONS: ReadonlySet<string> = new Set(["workflows.write", "workflows.publish", "automations.manage", "rules.manage"]);
export const isAdminOnly = (permission: string): boolean => ADMIN_ONLY_PERMISSIONS.has(permission);
