import { ROLE_PERMISSIONS, type Permission, type Role } from "@exora/shared";

/** The same role map the server uses (@exora/shared). It only decides what to show: every call is checked again by the API. */
export const roleCan = (role: string | null | undefined, p: Permission): boolean => !!role && ROLE_PERMISSIONS[role as Role]?.has(p) === true;
export const permissionsOf = (role: string | null | undefined): Permission[] => (role ? [...(ROLE_PERMISSIONS[role as Role] ?? [])] : []);
export type { Permission };
