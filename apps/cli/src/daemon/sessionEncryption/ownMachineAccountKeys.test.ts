import tweetnacl from 'tweetnacl';
import { describe, expect, it } from 'vitest';
import { createRequesterAccountKeyProofV1 } from '@happier-dev/protocol/crypto/accountKeyProofV1';

import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';

import { bindRequesterSessionCredentialScope, type AccountEncryptionCredentials, type StoredCredentials } from '@/persistence';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { admitOwnMachineAccount, attachOwnMachineAccountKeys, holdsCurrentAccountKeys, isSignedInOnAnotherAccountsMachine, type OwnMachineRequestEvidence } from './ownMachineAccountKeys';

const tokenFor = (sub: string, provenance?: object) => `e30.${Buffer.from(JSON.stringify({ sub, ...(provenance ? { provenance } : {}) })).toString('base64url')}.signature`;
const accountSignIn = { v: 1, kind: 'account', authority: 'present_user' };
const terminalSignIn = { v: 1, kind: 'terminal', authority: 'account_automation' };
const secret = new Uint8Array(32).fill(11);
const machineKey = deriveAccountMachineKeyFromRecoverySecret(secret);
const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
const contentRoot = deriveAccountContentRootV2(secret);
const requester: StoredCredentials = { token: tokenFor('owner', accountSignIn), encryption: null };
const installed = (encryption: AccountEncryptionCredentials | null, sub = 'owner') => ({ token: tokenFor(sub, terminalSignIn), encryption }) as StoredCredentials;
const request = { requestId: 'request', input: { directory: '/repo' } };
const prove = (sender: StoredCredentials, value: unknown = request) => ({ kind: 'request' as const,
  proven: { request: value, proof: createRequesterAccountKeyProofV1(value, resolveAccountProofKeys(sender)) } });
const paired = installed({ type: 'dataKey', publicKey, machineKey, contentRoot });
const attach = (daemon: StoredCredentials | null, signIn: StoredCredentials = requester, evidence: OwnMachineRequestEvidence = prove(paired)) =>
  attachOwnMachineAccountKeys({ requester: signIn, requesterAccountId: 'owner', installed: daemon, evidence });

it.each([
  ['a paired computer', { type: 'dataKey', publicKey, machineKey, contentRoot }],
  ['a computer signed in with the recovery key', { type: 'legacy', secret }],
] as const)('gives the person\'s sign-in the keys %s holds, without the recovery key', async (_name, encryption) => {
  const completed = await attach(installed(encryption));
  expect(completed.token).toBe(requester.token);
  expect(completed.encryption).toEqual({ type: 'dataKey', publicKey, machineKey, contentRoot });
});

it.each([
  ['a guest\'s Session, when Home names no owner', 'guest', 'machine-owner', undefined, false],
  ['a guest\'s Session, when Home names the owner', 'guest', 'machine-owner', 'machine-owner', false],
  ['the owner\'s own Session', 'owner', 'owner', undefined, true],
])('knows whose computer it is in %s', (_name, person, machineOwner, reportedOwner, own) => {
  const signIn = bindRequesterSessionCredentialScope(installed(null, person), { serverId: 'home', serverHttpBaseUrl: 'https://home.test',
    requesterSession: { sessionId: 'session', attribution: { serverId: 'home', accountId: person, machineId: 'machine', installationId: 'installation' },
      machineAdmission: { custodianAccountId: machineOwner, role: 'use' } } });
  expect(admitOwnMachineAccount(signIn, person, reportedOwner)).toBe(own);
});

it.each([
  ['a guest\'s Session', 'guest', { machineAdmission: { custodianAccountId: 'machine-owner', role: 'use' as const } }, true],
  ['a Session whose private file doesn\'t name the computer\'s owner', 'guest', {}, true],
  ['the owner\'s own Session', 'owner', { machineAdmission: { custodianAccountId: 'owner', role: 'manage' as const } }, false],
  ['a Session without a private file', 'owner', null, false],
])('uses the ordinary Agent home only for the computer\'s own person: %s', (_name, person, admission, another) => {
  const signIn = installed(null, person);
  expect(isSignedInOnAnotherAccountsMachine(admission ? bindRequesterSessionCredentialScope(signIn, { serverId: 'home',
    serverHttpBaseUrl: 'https://home.test', requesterSession: { sessionId: 'session', ...admission,
      attribution: { serverId: 'home', accountId: person, machineId: 'machine', installationId: 'installation' } } }) : signIn)).toBe(another);
});

it('gives the current root after a recovery-key replacement, never the recovery key', async () => {
  const recoveryLocator = new Uint8Array(32).fill(12);
  const daemon = installed({ type: 'legacy', secret, recoveryLocator, legacyContentKey: new Uint8Array(32).fill(13) });
  const completed = await attach(daemon, requester, prove(daemon));
  expect(completed.encryption).toEqual({ type: 'rotatedContent', contentRoot, recoveryLocator, legacyContentKey: new Uint8Array(32).fill(13) });
});

describe('the Account key proof', () => {
  const refused = { errorCode: 'account_key_proof_required', effectAttempted: false };
  const other = installed({ type: 'dataKey', publicKey, machineKey: new Uint8Array(32).fill(15), contentRoot: new Uint8Array(32).fill(16) });

  it.each([
    ['is missing', { kind: 'request' as const, proven: { request } }],
    ['was made with another key', prove(other)],
    ['belongs to another request', { kind: 'request' as const, proven: { ...prove(paired).proven, request: { ...request, requestId: 'another' } } }],
  ])('is required even when both sign-ins name the same Account: it %s', async (_name, evidence) => {
    await expect(attach(paired, requester, evidence)).rejects.toMatchObject(refused);
  });

  it('accepts a sender paired on 0.2 before root delivery', async () => {
    const early = installed({ type: 'dataKey', publicKey, machineKey });
    await expect(attach(paired, requester, prove(early))).resolves.toMatchObject({
      encryption: { type: 'dataKey', publicKey, machineKey, contentRoot },
    });
  });

  it('checks a normal paired sender on a receiver that has only the predecessor key', async () => {
    const early = installed({ type: 'dataKey', publicKey, machineKey });
    await expect(attach(early, requester, prove(early))).resolves.toMatchObject({ encryption: early.encryption });
  });

  it('checks only the current root after the receiver replaces its recovery key', async () => {
    const replacementRoot = new Uint8Array(32).fill(13);
    const rotated = installed({ type: 'rotatedContent', contentRoot: replacementRoot, recoveryLocator: new Uint8Array(32).fill(12) });
    await expect(attach(rotated, requester, prove(paired))).rejects.toMatchObject(refused);
    await expect(attach(rotated, requester, prove(rotated))).resolves.toMatchObject({ encryption: rotated.encryption });
  });

  it('asks to pair the receiver again when only the sender has replaced its recovery key', async () => {
    const rotated = installed({ type: 'rotatedContent', contentRoot: new Uint8Array(32).fill(13),
      recoveryLocator: new Uint8Array(32).fill(12) });
    await expect(attach(paired, requester, prove(rotated))).rejects.toMatchObject({
      errorCode: 're_link_required', effectAttempted: false,
      error: expect.stringMatching(/pair this Machine again/u),
    });
  });

  it('requires a key in this computer\'s own private record', async () => {
    const custody = { kind: 'custody' as const };
    const record = { ...requester, encryption: { type: 'dataKey', publicKey, machineKey } } as StoredCredentials;
    await expect(attach(paired, record, custody)).resolves.toMatchObject({ encryption: { contentRoot } });
    await expect(attach(paired, requester, custody)).rejects.toMatchObject(refused);
  });
});

it.each([
  ['holds no keys', installed(null)],
  ['has no sign-in', null],
  ['is signed in to another Account', installed({ type: 'dataKey', publicKey, machineKey, contentRoot }, 'someone-else')],
])('refuses with the next step when the computer %s', async (_name, daemon) => {
  await expect(attach(daemon)).rejects.toMatchObject({ errorCode: 're_link_required', effectAttempted: false,
    error: expect.stringMatching(/pair this Machine again/u) });
});

it.each([
  ['an API token', 'hap_v1_11111111-1111-4111-8111-111111111111_fixture'],
  ['a restricted computer', tokenFor('owner', { v: 1, kind: 'restricted_machine', authority: 'account_automation' })],
])('never gives Account keys to %s', async (_name, token) => {
  const bearer: StoredCredentials = { token, encryption: null };
  await expect(attach(installed({ type: 'dataKey', publicKey, machineKey, contentRoot }), bearer)).resolves.toBe(bearer);
});

it('tells keys from before a recovery-key replacement apart from the current ones', async () => {
  const currentRoot = new Uint8Array(32).fill(14);
  const currentness = createAccountEncryptionCurrentnessFixture({ mode: 'e2ee', accountScopedWriteV2At: 1,
    contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publicKey),
    rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(await deriveAccountXWingDraft11PublicKey(currentRoot)) });
  const holds = (encryption: AccountEncryptionCredentials) => holdsCurrentAccountKeys(currentness, { ...requester, encryption } as StoredCredentials);
  await expect(holds({ type: 'dataKey', publicKey, machineKey, contentRoot })).resolves.toBe(false);
  await expect(holds({ type: 'rotatedContent', contentRoot: currentRoot, recoveryLocator: new Uint8Array(32).fill(12) })).resolves.toBe(true);
  const { rotatedContentKeyFingerprint: _rotated, ...before } = currentness;
  await expect(holdsCurrentAccountKeys(before, { ...requester, encryption: { type: 'dataKey', publicKey, machineKey } } as StoredCredentials)).resolves.toBe(true);
});
