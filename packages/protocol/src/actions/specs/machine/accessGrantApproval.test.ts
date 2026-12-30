import { describe, expect, it } from 'vitest';
import { getActionSpec } from '../../actionSpecs.js';
import { describeApprovalActionFields } from '../../actionApprovalPresentation.js';
import { buildApprovalSummary } from '../../executor/approvalPreparation.js';

describe('Machine sharing approval reading', () => {
  it.each([['restricted', 'Restricted'], ['full', 'Full']])('names the Account access as the sharing page does (%s)', (accessClass, value) => {
    const spec = getActionSpec('machines.access.grant.set');
    const actionArgs = spec.inputSchema.parse({ serverId: 'home', machineId: 'machine', principal: { kind: 'account', accountId: 'bob' }, level: 'view', accessClass });
    const { rows } = describeApprovalActionFields({ actionId: spec.id, actionArgs, status: 'pending' });
    expect(rows).toContainEqual(expect.objectContaining({ path: 'accessClass', title: 'Account access', value }));
  });

  it.each(['machines.access.grant.set', 'machines.access.grant.remove', 'machines.access.leave', 'machines.access.prepareKeys'] as const)(
    'keeps the Machine id out of the sentence %s stores', actionId => {
      const target = { serverId: 'home', machineId: '287a7444-7a0b-4a53-9f3c-5b1c0e1f7a11' };
      const principal = { kind: 'team', teamId: 'team-1' };
      const input = actionId === 'machines.access.grant.set' ? { ...target, principal, level: 'admin' }
        : actionId === 'machines.access.grant.remove' ? { ...target, principal } : target;
      expect(buildApprovalSummary(getActionSpec(actionId), input)).not.toContain(target.machineId);
    });
});
