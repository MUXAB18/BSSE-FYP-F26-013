/** Which of the three mobile areas a company role belongs to. Mirrors packages/shared ROLES; the API still checks every call. */
export type Portal = 'vendor' | 'exporter' | 'client';
export const PORTALS: readonly Portal[] = ['vendor', 'exporter', 'client'];

const PORTAL_OF: Record<string, Portal> = {
  worker: 'vendor', vendor_worker: 'vendor', vendor_admin: 'vendor',
  owner: 'exporter', manager: 'exporter', supervisor: 'exporter',
  buyer_admin: 'client', buyer_viewer: 'client',
};

export interface Membership { orgId: string; orgName: string; role: string }

export const portalForRole = (role: string): Portal | null => PORTAL_OF[role] ?? null;

/** The membership to use for the portal the person signed in through, or null when their account does not belong there. */
export function pickMembership(ms: readonly Membership[], portal: Portal): (Membership & { portal: Portal }) | null {
  const m = ms.find((x) => portalForRole(x.role) === portal);
  return m ? { ...m, portal } : null;
}
