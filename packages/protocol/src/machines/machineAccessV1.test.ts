import { describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { encodeBase64 } from '../crypto/base64.js';
import { MachineAccessGrantsListResponseV1Schema, AccessibleMachineAccessV1Schema, MachineAvailabilityDiagnosticV1Schema, MachineAccessGrantSetInputV1Schema, MachineAccessGrantStoredReadV1Schema, MachineAccessLossCustodyRequestV1Schema, MachineAccessLossCustodyResponseV1Schema, MachineAdmissionVerifyResponseV1Schema } from './machineAccessV1.js';
import { normalizeWorkflowActionThrownError } from '../actions/executor/workflowAccountActions.js';
import { requireMachineRequesterCustodyAccessV1, RESTRICTED_MACHINE_MESSAGE, RESTRICTED_MACHINE_REASON } from '../sessions/creation/requesterCustodyAccessV1.js';

describe('Machine access V1 admission boundaries', () => {
  it('distinguishes the Machine class from a self-restricted viewer in the share projection', () => {
    const custodian = { accountId: 'owner', displayName: 'Owner' };
    const response = { machineId: 'machine', custodian, machineAccessClass: 'full', canManage: false,
      access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready', effectiveAccessClass: 'restricted' },
      grants: [], ownDirectGrant: true,
      ownAccessSources: [{ principal: { kind: 'account', accountId: 'viewer' }, displayName: 'Viewer', accessClass: 'full', selfRestricted: true }] };
    expect(MachineAccessGrantsListResponseV1Schema.parse(response)).toEqual(response);
    expect(MachineAccessGrantsListResponseV1Schema.safeParse({ ...response, machineAccessClass: 'unknown' }).success).toBe(false);
    const { machineAccessClass, ...legacy } = response;
    expect(MachineAccessGrantsListResponseV1Schema.parse(legacy)).toEqual(legacy);
  });

  it('carries the setup Manage refusal and its matching recovery without admitting authored authority', () => {
    const diagnostic = { reason: 'machine_setup_requires_manage', requiredFact: 'machine_manage_role',
      remedy: 'request_machine_manage_access' };
    expect(MachineAvailabilityDiagnosticV1Schema.parse(diagnostic)).toEqual(diagnostic);
    expect(MachineAvailabilityDiagnosticV1Schema.safeParse({ ...diagnostic, role: 'manage' }).success).toBe(false);
    expect(MachineAvailabilityDiagnosticV1Schema.safeParse({ ...diagnostic, remedy: 'reconnect_machine' }).success).toBe(false);
  });
  it('preserves the exact destination installation in the existing admission response without adding a grant', () => {
    const key = tweetnacl.sign.keyPair();
    const destinationInstallation = { machineId: 'chosen-target', installationId: 'target-installation',
      installationPublicKey: encodeBase64(key.publicKey, 'base64url') };
    const response = { v: 1, ok: true, destinationInstallation };
    expect(MachineAdmissionVerifyResponseV1Schema.parse(response)).toEqual(response);
    expect(MachineAdmissionVerifyResponseV1Schema.parse({ v: 1, ok: true })).toEqual({ v: 1, ok: true });
    for (const destination of [
      { ...destinationInstallation, installationPublicKey: encodeBase64(new Uint8Array(31), 'base64url') },
      { ...destinationInstallation, installationPublicKey: 'not-a-key' },
      { ...destinationInstallation, actorAccountId: 'another-requester' },
      { ...destinationInstallation, role: 'manage' },
    ]) expect(MachineAdmissionVerifyResponseV1Schema.safeParse({ ...response, destinationInstallation: destination }).success).toBe(false);
  });
  it('preserves the independently admitted receiving tuple and role in the admission response', () => {
    const receivingMachineAdmission = { actorAccountId: 'original-requester', custodianAccountId: 'physical-owner',
      machineId: 'receiving-machine', installationId: 'receiving-installation', role: 'manage', encryptionMode: 'plain' };
    for (const role of ['manage', 'use']) {
      const response = { v: 1, ok: true, receivingMachineAdmission: { ...receivingMachineAdmission, role } };
      expect(MachineAdmissionVerifyResponseV1Schema.parse(response)).toEqual(response);
    }
    expect(MachineAdmissionVerifyResponseV1Schema.parse({ v: 1, ok: true })).toEqual({ v: 1, ok: true });
    for (const admission of [
      { ...receivingMachineAdmission, actorAccountId: '' },
      { ...receivingMachineAdmission, machineId: '' },
      { ...receivingMachineAdmission, installationId: '' },
      { ...receivingMachineAdmission, role: 'owner' },
      { ...receivingMachineAdmission, authority: 'present_user' },
    ]) expect(MachineAdmissionVerifyResponseV1Schema.safeParse({ v: 1, ok: true, receivingMachineAdmission: admission }).success).toBe(false);
  });
  it('accepts only a cleanup subject and actual settled or incomplete custody results', () => {
    expect(MachineAccessLossCustodyRequestV1Schema.parse({ v: 1, subjectAccountId: 'bob' }))
      .toEqual({ v: 1, subjectAccountId: 'bob' });
    expect(MachineAccessLossCustodyRequestV1Schema.parse({ v: 1, subjectAccountId: 'bob', remainingRole: 'use' }))
      .toEqual({ v: 1, subjectAccountId: 'bob', remainingRole: 'use' });
    expect(MachineAccessLossCustodyRequestV1Schema.safeParse({ v: 1, subjectAccountId: 'bob', remainingRole: 'manage' }).success).toBe(false);
    for (const role of [{}, { remainingRole: 'use' }]) {
      const restricted = { v: 1, subjectAccountId: 'bob', ...role, remainingClass: 'restricted' };
      expect(MachineAccessLossCustodyRequestV1Schema.parse(restricted)).toEqual(restricted);
    }
    expect(MachineAccessLossCustodyRequestV1Schema.safeParse({ v: 1, subjectAccountId: 'bob', remainingClass: 'full' }).success).toBe(false);
    expect(MachineAccessLossCustodyRequestV1Schema.parse({ v: 1, kind: 'requesters' }))
      .toEqual({ v: 1, kind: 'requesters' });
    expect(MachineAccessLossCustodyRequestV1Schema.safeParse({ v: 1, kind: 'requesters', subjectAccountId: 'bob' }).success).toBe(false);
    for (const extra of [{ actorAccountId: 'alice' }, { serverId: 'another-home' }, { installationId: 'replacement' }]) {
      expect(MachineAccessLossCustodyRequestV1Schema.safeParse({ v: 1, subjectAccountId: 'bob', ...extra }).success).toBe(false);
    }
    expect(MachineAccessLossCustodyResponseV1Schema.safeParse({ kind: 'settled' }).success).toBe(true);
    expect(MachineAccessLossCustodyResponseV1Schema.safeParse({ kind: 'incomplete' }).success).toBe(true);
    expect(MachineAccessLossCustodyResponseV1Schema.safeParse({ kind: 'requested' }).success).toBe(false);
    expect(MachineAccessLossCustodyResponseV1Schema.safeParse({ kind: 'settled', subjectAccountId: 'bob' }).success).toBe(false);
  });
  const input = { serverId: 'home', machineId: 'machine', principal: { kind: 'account', accountId: 'recipient' }, level: 'view' };
  it('rejects unsupported Edit and author supplied actor/key proof recursively', () => {
    expect(MachineAccessGrantSetInputV1Schema.safeParse(input).success).toBe(true);
    for (const value of [
      { ...input, level: 'edit' },
      { ...input, actorAccountId: 'owner' },
      { ...input, recipientKeyEnvelopes: [] },
      { ...input, principal: { ...input.principal, custodianAccountId: 'owner' } },
    ]) expect(MachineAccessGrantSetInputV1Schema.safeParse(value).success).toBe(false);
  });
  it('drops additive stored grant fields while preserving the known authority', () => {
    expect(MachineAccessGrantStoredReadV1Schema.parse({ machineId: 'machine', principal: { kind: 'account', accountId: 'recipient', extra: true }, level: 'admin', extra: true }))
      .toEqual({ machineId: 'machine', principal: { kind: 'account', accountId: 'recipient' }, level: 'admin' });
  });
});


describe('requester custody admission', () => {
  it.each([null, undefined])('keeps an absent Machine unavailable (%s)', async machine => {
    await expect(requireMachineRequesterCustodyAccessV1({ requesterAccountId: 'requester', accountEncryptionMode: 'plain', machine })).resolves.toBe('unavailable');
  });
  it('says that a Machine is Restricted, and says it for no other refusal', async () => {
    const refuse = async (accessClass: unknown) => normalizeWorkflowActionThrownError(await requireMachineRequesterCustodyAccessV1({
      requesterAccountId: 'requester', accountEncryptionMode: 'plain', machine: { accessClass } }).catch((error: unknown) => error));
    expect(await refuse('restricted')).toMatchObject({ errorCode: 'access_denied', error: RESTRICTED_MACHINE_MESSAGE,
      failureCause: { errorCode: 'access_denied', nativeErrorReason: RESTRICTED_MACHINE_REASON } });
    expect((await refuse('unknown')).failureCause).not.toHaveProperty('nativeErrorReason');
  });
  it('refuses a present row without access facts', async () => {
    await expect(requireMachineRequesterCustodyAccessV1({ requesterAccountId: 'requester', accountEncryptionMode: 'plain', machine: {} }))
      .rejects.toMatchObject({ code: 'access_denied' });
  });
  it.each(['full', 'restricted', undefined, 'unknown', null, 42, {}])('qualifies foreign and own custody for class %s', async effectiveAccessClass => {
    const access = AccessibleMachineAccessV1Schema.parse({ custodian: { accountId: 'custodian', displayName: 'Owner' },
      role: 'use', resourceMode: 'plain', accessState: 'ready' });
    const decide = (requesterAccountId: string) => requireMachineRequesterCustodyAccessV1({ requesterAccountId, accountEncryptionMode: 'plain',
      machine: { access, accessClass: effectiveAccessClass } });
    if (effectiveAccessClass === 'full') {
      await expect(decide('custodian')).resolves.toBe('local');
      await expect(decide('requester')).resolves.toBe('deliver');
    } else {
      await expect(decide('custodian')).rejects.toMatchObject({ code: 'access_denied' });
      await expect(decide('requester')).rejects.toMatchObject({ code: 'access_denied' });
    }
  });
  it.each([
    { sessionStart: undefined, reason: 'account_upgrade_required' },
    { sessionStart: 'scoped' as const, reason: undefined },
  ])('refuses an encrypted Account\'s custody on another person\'s Machine (Home says $sessionStart)', async ({ sessionStart, reason }) => {
    const access = AccessibleMachineAccessV1Schema.parse({ custodian: { accountId: 'custodian', displayName: 'Owner' },
      role: 'use', resourceMode: 'e2ee', accessState: 'ready', ...(sessionStart ? { sessionStart } : {}) });
    const decide = (requesterAccountId: string) => requireMachineRequesterCustodyAccessV1({ requesterAccountId,
      accountEncryptionMode: 'e2ee', machine: { access, accessClass: 'full' } });
    await expect(decide('custodian')).resolves.toBe('local');
    await expect(decide('requester')).rejects.toMatchObject({ code: 'pq_account_foreign_machine', effectAttempted: false,
      failureCause: expect.objectContaining(reason ? { nativeErrorReason: reason } : { errorCode: 'pq_account_foreign_machine' }) });
  });
  it('lets an encrypted Account send what is sealed for one start only where the Home starts it without the Account key', async () => {
    const decide = (sessionStart: 'scoped' | undefined, accessClass: 'full' | 'restricted',
      scopedStart = true, kind: 'persistent' | 'ephemeral_session_runner' = 'persistent') => requireMachineRequesterCustodyAccessV1({
      requesterAccountId: 'requester', accountEncryptionMode: 'e2ee', scopedStart, machine: { accessClass, kind,
        access: AccessibleMachineAccessV1Schema.parse({ custodian: { accountId: 'custodian', displayName: 'Owner' },
          role: 'use', resourceMode: 'e2ee', accessState: 'ready', ...(sessionStart ? { sessionStart } : {}) }) } });
    await expect(decide('scoped', 'full')).resolves.toBe('deliver');
    await expect(decide(undefined, 'full')).rejects.toMatchObject({ code: 'pq_account_foreign_machine' });
    await expect(decide('scoped', 'restricted')).resolves.toBe('deliver');
    await expect(decide('scoped', 'restricted', false)).rejects.toMatchObject({ code: 'access_denied' });
    await expect(decide(undefined, 'restricted')).rejects.toMatchObject({ code: 'access_denied' });
    await expect(decide('scoped', 'restricted', true, 'ephemeral_session_runner'))
      .rejects.toMatchObject({ code: 'access_denied' });
  });
  it('refuses ephemeral requester custody even with Full access and matching custodian', async () => {
    const access = AccessibleMachineAccessV1Schema.parse({ custodian: { accountId: 'custodian', displayName: 'Owner' },
      role: 'use', resourceMode: 'plain', accessState: 'ready' });
    for (const requesterAccountId of ['custodian', 'requester']) {
      await expect(requireMachineRequesterCustodyAccessV1({ requesterAccountId, accountEncryptionMode: 'plain',
        machine: { access, accessClass: 'full', kind: 'ephemeral_session_runner' } }))
        .rejects.toMatchObject({ code: 'access_denied' });
    }
  });
});
