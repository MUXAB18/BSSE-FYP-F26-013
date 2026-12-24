import { describe, expect, it } from 'vitest';

import { pickMembership, portalForRole } from './roles';

describe('portals', () => {
  it('maps every mobile role to one portal', () => {
    expect(['worker', 'vendor_worker', 'vendor_admin'].map(portalForRole)).toEqual(['vendor', 'vendor', 'vendor']);
    expect(['owner', 'manager', 'supervisor'].map(portalForRole)).toEqual(['exporter', 'exporter', 'exporter']);
    expect(['buyer_admin', 'buyer_viewer'].map(portalForRole)).toEqual(['client', 'client']);
  });
  it('has no portal for QC agents or platform admins', () => {
    expect(portalForRole('qc_agent')).toBeNull();
    expect(portalForRole('platform_admin')).toBeNull();
  });
  it('picks the membership that fits the chosen portal, or none', () => {
    const ms = [{ orgId: 'a', orgName: 'A', role: 'manager' }, { orgId: 'b', orgName: 'B', role: 'vendor_worker' }];
    expect(pickMembership(ms, 'vendor')?.orgId).toBe('b');
    expect(pickMembership(ms, 'exporter')?.orgId).toBe('a');
    expect(pickMembership(ms, 'client')).toBeNull();
  });
});
