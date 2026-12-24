import { randomBytes } from 'node:crypto';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '../crypto/accountPqEnrollment.js';
import { createAccountPqCurrentBindingSigningInput } from '../crypto/accountPqCurrentBinding.js';
import { computeContentPublicKeyFingerprint } from './identity/contentPublicKeyFingerprint.js';
import { MachineDataKeyPreparationErrorV1, prepareMachineDataKeyEnvelopesV1 } from './prepareMachineDataKeyEnvelopesV1.js';
import type { MachineAccessRecipientCensusResponseV1 } from './machineAccessV1.js';
import { expect, it } from 'vitest';
import { openAccountRecoveryHistoryV1, sealAccountRecoveryHistoryV1 } from '../auth/recoveryHistoryV1.js';
import { deriveAccountContentRootV2 } from '../crypto/keyDerivation.js';
import type { PrincipalRefV1 } from '../teams/principal.js';
import type { MachineMetadataFieldPortV1 } from './machineMetadataFieldV1.js';
import { machineOwnerShareAdmitsV1, openMachineOwnerShareStatementV1, updateMachineOwnerShareStatementV1 } from './machineOwnerShareStatementV1.js';
import { parseMachinePublishedMetadataV1 } from './machinePublishedContentV1.js';

it('reopens the owner’s share, moves a Team to Use, and withdraws its final route', async () => {
  const identity = { homeId: 'srv_home', accountId: 'owner', machineId: 'computer', installationId: 'installation' };
  const firstRoot = new Uint8Array(32).fill(17);
  const recoverySecret = new Uint8Array(32).fill(19);
  const currentRoot = deriveAccountContentRootV2(recoverySecret);
  let contentRoot = firstRoot;
  let rotated = false;
  let metadata: Record<string, unknown> = {
    host: 'workstation', platform: 'linux', happyCliVersion: '0.3',
    homeDir: '/home/alice', happyHomeDir: '/home/alice/.happier',
  };
  let metadataVersion = 0;
  let nonce = 0;
  const port: MachineMetadataFieldPortV1 = {
    read: async () => ({ status: 'ready', metadata, metadataVersion }),
    compareAndSwap: async input => {
      if (input.expectedMetadataVersion !== metadataVersion) return { status: 'conflict', metadata, metadataVersion };
      metadata = parseMachinePublishedMetadataV1(input.metadata);
      return { status: 'applied', metadata, metadataVersion: ++metadataVersion };
    },
  };
  const team: PrincipalRefV1 = { kind: 'team', teamId: 'engineering' };
  const person: PrincipalRefV1 = { kind: 'account', accountId: 'direct' };
  const randomBytes = (n: number) => new Uint8Array(n).fill(++nonce);
  const scope = { homeId: identity.homeId, accountId: identity.accountId, locator: new Uint8Array(32).fill(20) };
  const capsule = sealAccountRecoveryHistoryV1({ scope, recoverySecret, legacyContentKey: new Uint8Array(32).fill(22),
    legacySecretboxKey: new Uint8Array(32).fill(23), predecessorContentRoots: [firstRoot], randomBytes });
  const readHistory = async () => rotated ? openAccountRecoveryHistoryV1({ scope, capsule, contentRoot: currentRoot }) : null;
  const change = (change: Parameters<typeof updateMachineOwnerShareStatementV1>[0]['change'],
    readRemaining?: Parameters<typeof updateMachineOwnerShareStatementV1>[0]['readRemaining']) =>
    updateMachineOwnerShareStatementV1({ port, identity, contentRoot, change, randomBytes, readHistory, readRemaining });
  const read = () => openMachineOwnerShareStatementV1(metadata.ownerShareStatement, identity, contentRoot, readHistory);

  expect(await change({ principal: team, role: 'manage' })).toBe('applied');
  expect(await change({ principal: person, role: 'use' })).toBe('applied');
  expect(machineOwnerShareAdmitsV1(await read(), 'member', ['engineering'], 'manage')).toBe(true);
  expect(machineOwnerShareAdmitsV1(await read(), 'nonmember', ['other-team'], 'use')).toBe(false);
  expect(await openMachineOwnerShareStatementV1(metadata.ownerShareStatement, { ...identity, installationId: 'another-installation' }, contentRoot)).toBeNull();

  rotated = true;
  contentRoot = currentRoot;
  expect(machineOwnerShareAdmitsV1(await read(), 'member', ['engineering'], 'manage')).toBe(true);

  expect(await change({ principal: team, role: 'use' }, async () => ({ manage: [], use: [team, person] }))).toBe('applied');
  const revised = await openMachineOwnerShareStatementV1(metadata.ownerShareStatement, identity, currentRoot);
  expect(machineOwnerShareAdmitsV1(revised, 'member', ['engineering'], 'manage')).toBe(false);
  expect(revised?.use?.teamIds).toEqual(['engineering']);
  expect(await openMachineOwnerShareStatementV1(metadata.ownerShareStatement, identity, firstRoot)).toBeNull();
  expect(machineOwnerShareAdmitsV1(await read(), 'member', ['engineering'], 'use')).toBe(true);
  expect(await change({ principal: team }, async () => ({ manage: [], use: [person] }))).toBe('applied');
  expect(machineOwnerShareAdmitsV1(await read(), 'member', ['engineering'], 'use')).toBe(false);
  expect(machineOwnerShareAdmitsV1(await read(), 'direct', [], 'use')).toBe(true);

  contentRoot = new Uint8Array(32).fill(25);
  rotated = false;
  const invited: PrincipalRefV1 = { kind: 'team', teamId: 'invited' };
  const lostRecord = metadata.ownerShareStatement;
  expect(await change({ principal: person })).toBe('unchanged');
  expect(metadata.ownerShareStatement).toBe(lostRecord);
  expect(await change({ principal: invited, role: 'use' })).toBe('applied');
  expect(machineOwnerShareAdmitsV1(await read(), 'new-member', ['invited'], 'use')).toBe(true);
  expect(machineOwnerShareAdmitsV1(await read(), 'direct', [], 'use')).toBe(false);
});

it('preserves both edits when owner devices contend on the same record', async () => {
  const identity = { homeId: 'srv_home', accountId: 'owner', machineId: 'computer', installationId: 'installation' };
  const contentRoot = randomBytes(32);
  let metadata: Record<string, unknown> = {};
  let metadataVersion = 0;
  let arrive: () => void = () => {};
  const pairedReads = new Promise<void>(resolve => { arrive = resolve; });
  let firstReads = 0;
  const port: MachineMetadataFieldPortV1 = {
    read: async () => {
      const snapshot = { status: 'ready' as const, metadata, metadataVersion };
      if (firstReads < 2) {
        if (++firstReads === 2) arrive();
        await pairedReads;
      }
      return snapshot;
    },
    compareAndSwap: async write => {
      if (write.expectedMetadataVersion !== metadataVersion) return { status: 'conflict', metadata, metadataVersion };
      metadata = write.metadata;
      return { status: 'applied', metadata, metadataVersion: ++metadataVersion };
    },
  };
  const changed = await Promise.all(['alice', 'bob'].map(accountId => updateMachineOwnerShareStatementV1({
    port, identity, contentRoot, randomBytes, change: { principal: { kind: 'account', accountId }, role: 'use' },
  })));
  expect(changed).toEqual(['applied', 'applied']);
  const record = await openMachineOwnerShareStatementV1(metadata.ownerShareStatement, identity, contentRoot);
  expect(record?.use?.accountIds).toEqual(['alice', 'bob']);
});

it('takes out people and Teams Home no longer lists on the next change, and never adds or loses anybody else', async () => {
  const identity = { homeId: 'srv_home', accountId: 'owner', machineId: 'computer', installationId: 'installation' };
  const contentRoot = randomBytes(32);
  let metadata: Record<string, unknown> = {};
  let metadataVersion = 0;
  const port: MachineMetadataFieldPortV1 = {
    read: async () => ({ status: 'ready', metadata, metadataVersion }),
    compareAndSwap: async write => {
      metadata = write.metadata;
      return { status: 'applied', metadata, metadataVersion: ++metadataVersion };
    },
  };
  const person = (accountId: string): PrincipalRefV1 => ({ kind: 'account', accountId });
  const team = (teamId: string): PrincipalRefV1 => ({ kind: 'team', teamId });
  const listed = { use: [person('kept'), person('raised'), team('crew')], manage: [person('manager')] };
  const change = (change: Parameters<typeof updateMachineOwnerShareStatementV1>[0]['change'], list: typeof listed | null = listed) =>
    updateMachineOwnerShareStatementV1({ port, identity, contentRoot, randomBytes, change, readRemaining: async () => list });
  const record = async () => {
    const opened = await openMachineOwnerShareStatementV1(metadata.ownerShareStatement, identity, contentRoot);
    return { use: opened?.use ?? null, manage: opened?.manage ?? null };
  };
  await change({ principal: person('manager'), role: 'manage' });
  await change({ principal: person('kept'), role: 'use' });
  await change({ principal: person('raised'), role: 'use' });
  await change({ principal: team('crew'), role: 'use' });
  listed.use.push(person('gone'), team('left'));
  await change({ principal: person('gone'), role: 'use' });
  await change({ principal: team('left'), role: 'use' });

  // Removed at Home while the computer was off. 'raised' got Manage there, and 'unrecorded' was never recorded.
  listed.use = [person('kept'), person('unrecorded'), team('crew')];
  listed.manage.push(person('raised'));
  const before = await record();
  expect(before.use).toEqual({ v: 1, teamIds: ['crew', 'left'], accountIds: ['kept', 'raised', 'gone'] });

  // A list that can't be read takes nobody out, and the change itself still counts.
  expect(await change({ principal: person('new'), role: 'use' }, null)).toBe('applied');
  expect((await record()).use?.accountIds).toEqual(['kept', 'raised', 'gone', 'new']);

  expect(await change({ principal: person('new') })).toBe('applied');
  expect(await record()).toEqual({ use: { v: 1, teamIds: ['crew'], accountIds: ['kept', 'raised'] },
    manage: { v: 1, teamIds: [], accountIds: ['manager'] } });
});

/** One owner's pass over a Team member they named and one they did not. */
async function ownerKeyPass() {
  const identity = { homeId: 'srv_home', accountId: 'owner', machineId: 'computer', installationId: 'installation' };
  const contentRoot = randomBytes(32);
  const dataKey = randomBytes(32);
  let metadata: Record<string, unknown> = {
    host: 'workstation', platform: 'linux', happyCliVersion: '0.3',
    homeDir: '/home/alice', happyHomeDir: '/home/alice/.happier',
  };
  const team: PrincipalRefV1 = { kind: 'team', teamId: 'engineering' };
  await updateMachineOwnerShareStatementV1({ identity, contentRoot, randomBytes,
    change: { principal: team, role: 'use' },
    port: {
      read: async () => ({ status: 'ready', metadata, metadataVersion: 0 }),
      compareAndSwap: async write => {
        metadata = parseMachinePublishedMetadataV1(write.metadata);
        return { status: 'applied', metadata, metadataVersion: 1 };
      },
    },
  });
  const candidates = await Promise.all(['engineering', 'sales'].map(async teamId => {
    const recipientAccountId = `member-${teamId}`;
    const proof = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
      accountId: recipientAccountId, homeId: identity.homeId, recoverySecret: randomBytes(32), randomBytes,
    });
    return { recipientAccountId, teamIds: [teamId], signedXWingRecipient: proof, recipientEd25519Pk: proof.binding.ed25519Pk,
      contentKey: { status: 'unavailable' as const, reason: 'encryption_setup_required' as const },
      contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(createAccountPqCurrentBindingSigningInput(proof.binding)),
      encryptedDataKey: null, recipientContentPublicKeyFingerprint: null };
  }));
  const committed: string[] = [];
  const page = {
    machineId: identity.machineId, installationId: identity.installationId, custodianAccountId: identity.accountId, encryptionMode: 'e2ee',
    machineOwnerEnvelopeFingerprint: 'a'.repeat(64), callerDataEncryptionKey: 'fixture-envelope', nextCursor: null,
    content: { metadata: 'opened through the cipher boundary', metadataVersion: 1, daemonState: null, daemonStateVersion: 0 },
    recipients: candidates,
  } satisfies MachineAccessRecipientCensusResponseV1 & { installationId: string };
  const pass = { machineId: identity.machineId, homeId: identity.homeId, isScopeCurrent: () => true,
    shareOwner: { accountId: identity.accountId, contentRoot },
    transport: {
      fetchPage: async () => ({ ...page, recipients: candidates.filter(item => !committed.includes(item.recipientAccountId)) }),
      patchPage: async (request: Parameters<Parameters<typeof prepareMachineDataKeyEnvelopesV1>[0]['transport']['patchPage']>[0]) => {
        const appliedRecipientAccountIds = request.recipientKeyEnvelopes.map(item => item.recipientAccountId);
        committed.push(...appliedRecipientAccountIds);
        return { appliedRecipientAccountIds, skippedRecipientAccountIds: [] };
      },
    },
    resolveTransferableDataKey: async () => dataKey, decodeStoredContent: async () => metadata, randomBytes,
  };
  return { pass, page, committed };
}

it('delivers the computer key to the named Team member on the owner’s next pass', async () => {
  const { pass, committed } = await ownerKeyPass();
  expect(await prepareMachineDataKeyEnvelopesV1(pass)).toEqual({ kind: 'prepared' });
  expect(committed).toEqual(['member-engineering']);
});

it.each([
  { change: 'the computer reports its state', keyChanges: false, delivered: ['member-engineering'], result: { kind: 'prepared' } },
  { change: 'the computer gets another key', keyChanges: true, delivered: [], result: { kind: 'unavailable', code: 'machine_key_changed' } },
])('when $change while keys are prepared, delivers only the key it began with', async ({ keyChanges, delivered, result }) => {
  const { pass, page, committed } = await ownerKeyPass();
  let current = page;
  const outcome = await prepareMachineDataKeyEnvelopesV1({ ...pass, transport: {
    fetchPage: async () => ({ ...current, recipients: (await pass.transport.fetchPage()).recipients }),
    // Home commits only against the record the pass read.
    patchPage: async request => {
      if (current === page) current = { ...page, content: { ...page.content, daemonStateVersion: page.content.daemonStateVersion + 1 },
        ...(keyChanges ? { machineOwnerEnvelopeFingerprint: 'b'.repeat(64), callerDataEncryptionKey: 'another-envelope' } : {}) };
      if (request.expectedDaemonStateVersion !== current.content.daemonStateVersion) throw new MachineDataKeyPreparationErrorV1('machine_key_changed');
      return await pass.transport.patchPage(request);
    },
  } });
  expect({ outcome, committed }).toEqual({ outcome: result, committed: delivered });
});
