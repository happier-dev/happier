import { describe, expect, it } from 'vitest';
import { getActionSpec } from '../../actionSpecs.js';
import { describeApprovalActionFields } from '../../actionApprovalPresentation.js';

describe('Machine sharing approval reading', () => {
  it.each([['restricted', 'Restricted'], ['full', 'Full']])('names the Account access as the sharing page does (%s)', (accessClass, value) => {
    const spec = getActionSpec('machines.access.grant.set');
    const actionArgs = spec.inputSchema.parse({ serverId: 'home', machineId: 'machine', principal: { kind: 'account', accountId: 'bob' }, level: 'view', accessClass });
    const { rows } = describeApprovalActionFields({ actionId: spec.id, actionArgs, status: 'pending' });
    expect(rows).toContainEqual(expect.objectContaining({ path: 'accessClass', title: 'Account access', value }));
  });
});
