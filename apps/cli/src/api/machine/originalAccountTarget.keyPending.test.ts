import { expect, it } from 'vitest';
import { RECIPIENT_KEY_PENDING_MESSAGE } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import { resolveOriginalAccountMachineTarget } from './originalAccountTarget';

it("tells a member what to do when another person's Machine doesn't have their key yet, keeping the typed code", async () => {
  const result = await resolveOriginalAccountMachineTarget({ actionId: 'session.spawn_new',
    machineId: 'teammate-machine', machines: [{ id: 'teammate-machine', label: 'Teammate', kind: 'persistent',
      managedMachineRef: null, installationId: 'installation', active: true, revokedAt: null, replacedByMachineId: null,
      access: { custodian: { accountId: 'teammate', displayName: 'Teammate' }, role: 'use',
        resourceMode: 'e2ee', accessState: 'key_pending', reason: 'recipient_key_pending' } }],
    accountId: 'member', accountMode: 'e2ee', authenticationKind: 'account',
    credentialProvenance: 'stored_session', managedAdmission: false, isCurrent: async () => true });
  expect(result).toMatchObject({ kind: 'refused', execution: { ok: false, errorCode: 'recipient_key_pending',
    error: RECIPIENT_KEY_PENDING_MESSAGE, effectAttempted: false,
    failureCause: { phase: 'dispatch.machine_selection', errorCode: 'recipient_key_pending' } } });
});

it('tells a person without access to a computer what to do, without saying whether it exists', async () => {
  const result = await resolveOriginalAccountMachineTarget({ actionId: 'session.spawn_new', machineId: 'somebody-elses-machine',
    machines: [], accountId: 'stranger', accountMode: 'plain', authenticationKind: 'account',
    credentialProvenance: 'stored_session', managedAdmission: false, isCurrent: async () => true });
  expect(result).toMatchObject({ kind: 'refused', execution: { errorCode: 'access_denied', effectAttempted: false,
    error: expect.stringMatching(/Ask its owner to share it with you\./u) } });
});
