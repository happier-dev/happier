import { installationKeyPairFixture } from './identity/installationRecipientV1.testkit.js';
import { describe, expect, it } from 'vitest';
import { encodeBase64 } from '../crypto/base64.js';
import { MachineAccessGrantsListResultV1Reader, MachineAccessMutationResultV1Reader, MachineAccessRefusalV1Reader, MachineAccessGrantsListResponseV1Schema, AccessibleMachineAccessV1Schema, MachineAvailabilityDiagnosticV1Schema, MachineAccessGrantSetInputV1Schema, MachineAccessGrantStoredReadV1Schema, MachineAccessLossCustodyRequestV1Schema, MachineAccessLossCustodyResponseV1Schema, MachineAdmissionVerifyResponseV1Schema } from './machineAccessV1.js';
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
    const key = installationKeyPairFixture();
    const destinationInstallation = { machineId: 'chosen-target', installationId: 'target-installation',
      installationMlDsa65PublicKey: encodeBase64(key.publicKey, 'base64url') };
    const response = { v: 1, ok: true, destinationInstallation };
    expect(MachineAdmissionVerifyResponseV1Schema.parse(response)).toEqual(response);
    expect(MachineAdmissionVerifyResponseV1Schema.parse({ v: 1, ok: true })).toEqual({ v: 1, ok: true });
    for (const destination of [
      { ...destinationInstallation, installationMlDsa65PublicKey: encodeBase64(new Uint8Array(32), 'base64url') },
      { ...destinationInstallation, installationMlDsa65PublicKey: 'not-a-key' },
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

describe('Machine access Home answers', () => {
  const custodian = { accountId: 'owner', displayName: 'Owner' };
  const principal = { kind: 'account', accountId: 'viewer' };
  const access = { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready', effectiveAccessClass: 'full' };
  const grant = { machineId: 'machine', principal, level: 'view', accessClass: 'full' };
  const audienceMember = { accountId: 'viewer', displayName: 'Viewer', readiness: 'ready', reason: null, canPrepareKeys: false };
  const grantRow = { ...grant, display: { name: 'Viewer' }, readiness: 'ready', audience: [audienceMember],
    removal: { losesAccessAccountIds: ['viewer'] } };
  const ownAccessSource = { principal, displayName: 'Viewer', accessClass: 'full', selfRestricted: false };
  const roster = { machineId: 'machine', custodian, machineAccessClass: 'full', access, canManage: false,
    grants: [grantRow], ownDirectGrant: true, ownAccessSources: [ownAccessSource], currentRequesterDisplayIdentities: [custodian] };
  const saved = { kind: 'saved', grant, readiness: 'ready', canPrepareKeys: false };
  const refused = { kind: 'refused', code: 'access_denied' };
  const extra = { futureDisplayField: true };

  it.each([
    ['roster', { ...roster, ...extra }],
    ['custodian', { ...roster, custodian: { ...custodian, ...extra } }],
    ['grant audience', { ...roster, grants: [{ ...grantRow, audience: [{ ...audienceMember, ...extra }] }] }],
    ['own access source', { ...roster, ownAccessSources: [{ ...ownAccessSource, ...extra }] }],
    ['requester display identity', { ...roster, currentRequesterDisplayIdentities: [{ ...custodian, ...extra }] }],
  ])('reads an additive %s field while the Home producer stays strict', (_field, answer) => {
    expect(MachineAccessGrantsListResponseV1Schema.parse(roster)).toEqual(roster);
    expect(MachineAccessGrantsListResponseV1Schema.safeParse(answer).success).toBe(false);
    expect(MachineAccessGrantsListResultV1Reader.parse(answer)).toEqual(roster);
  });

  it('reads an additive field on a saved grant', () => {
    expect(MachineAccessMutationResultV1Reader.parse({ ...saved, grant: { ...grant, ...extra } })).toEqual(saved);
  });

  it('carries a known Home refusal with an additive field', () => {
    expect(MachineAccessRefusalV1Reader.parse({ ...refused, ...extra })).toEqual(refused);
    expect(MachineAccessGrantsListResultV1Reader.parse({ ...refused, ...extra })).toEqual(refused);
    expect(MachineAccessMutationResultV1Reader.parse({ ...refused, ...extra })).toEqual(refused);
  });

  it.each([
    ['role', { ...roster, access: { ...access, role: 'future_role' }, ...extra }],
    ['access class', { ...roster, access: { ...access, effectiveAccessClass: 'future_class' }, ...extra }],
    ['readiness', { ...roster, grants: [{ ...grantRow, readiness: 'future_readiness' }], ...extra }],
    ['reason', { ...roster, grants: [{ ...grantRow, audience: [{ ...audienceMember, reason: 'future_reason' }] }], ...extra }],
    ['principal kind', { ...roster, ownAccessSources: [{ ...ownAccessSource, principal: { ...principal, kind: 'future_principal' } }], ...extra }],
    ['list result kind', { ...roster, kind: 'future_result', ...extra }],
    ['refusal code alongside a roster', { ...roster, ...refused, code: 'future_refusal', ...extra }],
  ])('refuses an unknown %s even with an additive field', (_fact, answer) => {
    expect(MachineAccessGrantsListResultV1Reader.safeParse(answer).success).toBe(false);
  });

  it('reads a Group name with other additive fields and keeps its label envelope exact', () => {
    const content = { t: 'plain', v: 'Group name' };
    const label = { content, recipientEnvelope: null };
    const groupName = { kind: 'available', label };
    const source = { ...ownAccessSource, principal: { kind: 'group', teamId: 'team', groupId: 'group' }, groupName };
    const answer = { ...roster, ownAccessSources: [source] };
    expect(MachineAccessGrantsListResultV1Reader.parse({ ...answer, ...extra })).toEqual(answer);
    expect(MachineAccessGrantsListResultV1Reader.safeParse({ ...answer, ...extra, ownAccessSources: [{
      ...source, groupName: { ...groupName, label: { ...label, content: { ...content, ...extra } } },
    }] }).success).toBe(false);
  });

  it('refuses an unknown mutation kind or Home refusal code', () => {
    expect(MachineAccessMutationResultV1Reader.safeParse({ ...saved, kind: 'future_result', ...extra }).success).toBe(false);
    expect(MachineAccessMutationResultV1Reader.safeParse({ ...refused, code: 'future_refusal', ...extra }).success).toBe(false);
    expect(MachineAccessRefusalV1Reader.safeParse({ ...refused, code: 'future_refusal', ...extra }).success).toBe(false);
  });
});
