import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1, computeAccountRecoveryHistoryDigestV1, createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { sealAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { MachineContentKeyTransitionInputV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { configuration, reloadConfiguration } from '@/configuration';
import { adoptServerProfileHomeConnectionDescriptor, addServerProfile } from '@/server/serverProfiles';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { createArtifactOwnerRecipientFixture } from './artifacts/accountArtifactStore.testkit';
import { ApiClient } from './api';
import { decodeBase64, decrypt, encodeBase64, encrypt, getRandomBytes } from './encryption';
import predecessor from './machine/machineLegacyContent.predecessor.fixture.json';

// Home HTTP is mocked, but custody still reads the authenticated fixture Account subject.
const ownerToken = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
const serverUrl = 'https://machine-recovery.test';
const homeId = 'srv_machine_recovery';

async function mockMachineHome(readRow: () => { id: string }, accountSecret: Uint8Array) {
  const accountRecipient = await createArtifactOwnerRecipientFixture({ homeId, accountId: 'owner', accountSecret });
  const get = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
    const row = readRow();
    const path = new URL(url).pathname;
    const machinePath = `/v1/machines/${row.id}`;
    if (path === machinePath) return { status: 200, data: { machine: row } };
    if (path === `${machinePath}/content-key/transition`) return { status: 200, data: { machine: row, accountRecipient } };
    expect(path).toBe('/v1/account/encryption');
    return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
  });
  onTestFinished(() => { get.mockRestore(); });
}

describe('ApiClient Machine content-key preparation', () => {
  let releaseProfile: (() => Promise<void>) | undefined;
  afterEach(async () => { await releaseProfile?.(); releaseProfile = undefined; });
  beforeEach(async () => {
    const home = await createTempDir('machine-preparation-');
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
    releaseProfile = async () => { env.restore(); reloadConfiguration(); await removeTempDir(home); };
    env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
    reloadConfiguration();
    const profile = await addServerProfile({ name: 'recovery home', serverUrl, webappUrl: serverUrl, use: true });
    await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: profile.id, observation: 'exact', descriptor: {
      v: 1, homeServerIdentityId: homeId, canonicalServerUrl: serverUrl, revision: 1, endpoints: [{ kind: 'https', url: serverUrl }],
    } });
    reloadConfiguration();
    expect(configuration.activeServerId).toBe(profile.id);
  });

  it('converts an unwrapped rotated owner Machine using authenticated recovery history', async () => {
    const oldSecret = new Uint8Array(32).fill(17);
    const recoverySecret = new Uint8Array(32).fill(28);
    const legacyContentKey = deriveAccountMachineKeyFromRecoverySecret(oldSecret);
    const contentRoot = deriveAccountContentRootV2(recoverySecret);
    const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
    const locator = tweetnacl.sign.keyPair.fromSeed(oldSecret).publicKey;
    const xWing = await deriveAccountXWingDraft11PublicKey(contentRoot);
    const wire = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
    const capsule = sealAccountRecoveryHistoryV1({ scope: { homeId, accountId: 'owner', locator }, recoverySecret,
      legacyContentKey, legacySecretboxKey: oldSecret, predecessorContentRoots: [deriveAccountContentRootV2(oldSecret)], randomBytes: getRandomBytes });
    const binding = { v: 2 as const, homeId, accountId: 'owner', ed25519Pk: wire(locator), xWingDraft11Pk: wire(xWing),
      mlDsa65Pk: wire(await deriveAccountMlDsa65PublicKey(signingSeed)), previousBindingDigest: wire(new Uint8Array(32).fill(13)),
      historyDigest: computeAccountRecoveryHistoryDigestV1(capsule), expectedPasswordRevision: null, passwordEnvelopeDigest: null };
    const possessionSignature = wire(await signAccountMlDsa65(createAccountRecoveryRotationPossessionSigningInputV1(binding), signingSeed, getRandomBytes));
    const metadata = { host: 'old-host', homeDir: '/home/owner', platform: 'linux', happyCliVersion: 'test', happyHomeDir: '/home/owner/.happier',
      retained: { private: 'original raw value' } };
    const daemonState = { status: 'running', pid: 42 };
    let row: { id: string; storageMode: 'e2ee'; managedMachineRef: null; dataEncryptionKey: string | null; metadata: string; metadataVersion: number; daemonState: string | null; daemonStateVersion: number } = {
      id: 'rotated-machine', storageMode: 'e2ee', managedMachineRef: null, dataEncryptionKey: null, metadataVersion: 4, daemonStateVersion: 3,
      metadata: encodeBase64(encrypt(legacyContentKey, 'dataKey', metadata)),
      daemonState: encodeBase64(encrypt(legacyContentKey, 'dataKey', daemonState)),
    };
    const machinePath = '/v1/machines/rotated-machine';
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === machinePath) return { status: 200, data: { machine: row } };
      if (path === `${machinePath}/content-key/transition`) return { status: 200, data: { machine: row,
        accountRecipient: { signedXWingRecipient: { binding, possessionSignature }, recipientEd25519Pk: binding.ed25519Pk } } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'e2ee', version: 1, updatedAt: 1,
        signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(locator), contentKeyFingerprint: null,
        accountScopedWriteV2At: 1, rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(xWing) } };
      expect(path).toBe('/v1/account/encryption');
      return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
    });
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      expect(String(url)).toBe(`${serverUrl}/v1/features/authenticated`);
      expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${ownerToken}`);
      return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } });
    });
    let writes = 0;
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url: string, raw, options) => {
      expect(options?.headers?.Authorization).toBe(`Bearer ${ownerToken}`);
      if (new URL(url).pathname === ACCOUNT_RECOVERY_HISTORY_PATH_V1) {
        expect(raw).toEqual({ homeId, accountId: 'owner', locator: wire(locator) });
        return { status: 200, data: { binding, possessionSignature, historyCapsule: wire(capsule) } };
      }
      expect(new URL(url).pathname).toBe(`${machinePath}/content-key/transition`);
      const proposal = MachineContentKeyTransitionInputV1Schema.parse(raw);
      expect(proposal.expected).toEqual({ dataEncryptionKey: null, metadataVersion: 4, daemonStateVersion: 3 });
      writes++;
      row = { ...row, ...proposal.next, metadataVersion: 5, daemonStateVersion: 4 };
      return { status: 200, data: { kind: 'committed', machine: row } };
    });
    onTestFinished(() => { get.mockRestore(); post.mockRestore(); fetch.mockRestore(); });
    const api = await ApiClient.create({ token: ownerToken, encryption: { type: 'rotatedContent', contentRoot, recoveryLocator: locator } });
    const converted = await api.prepareMachineContentKey(row.id);
    if (converted.encryptionMode !== 'e2ee') throw new Error('Expected independently encrypted Machine');
    expect(converted.encryptionKey).not.toEqual(legacyContentKey);
    expect(decrypt(converted.encryptionKey, 'dataKey', decodeBase64(row.metadata))).toEqual(metadata);
    expect(row.daemonState && decrypt(converted.encryptionKey, 'dataKey', decodeBase64(row.daemonState))).toEqual(daemonState);
    expect(writes).toBe(1);

  });

  it.each(['legacy', 'resource'] as const)('refuses a withheld %s metadata projection before preparing a key', async keyKind => {
    const machineKey = new Uint8Array(32).fill(17);
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    const row = { id: 'withheld', storageMode: 'e2ee', metadata: null, metadataVersion: 0,
      daemonState: null, daemonStateVersion: 0, dataEncryptionKey: keyKind === 'legacy' ? null
        : encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: new Uint8Array(32).fill(31), recipientPublicKey: publicKey, randomBytes: getRandomBytes })) };
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => url.endsWith('/v1/machines/withheld')
      ? { status: 200, data: { machine: row } } : { status: 200, data: { mode: 'e2ee', updatedAt: 1 } });
    const post = vi.spyOn(axios, 'post').mockRejectedValue(new Error('Unexpected transition'));
    onTestFinished(() => { get.mockRestore(); post.mockRestore(); });
    const api = await ApiClient.create({ token: ownerToken, encryption: { type: 'dataKey', machineKey, publicKey } });
    await expect(api.prepareMachineContentKey(row.id)).rejects.toMatchObject({ code: 'machine_content_key_unavailable' });
    expect(post).not.toHaveBeenCalled();
  });
  it('reads the published predecessor data-key Machine before any content-key conversion', async () => {
    const fixture = predecessor.rows.find(row => row.credentialKind === 'dataKey');
    if (!fixture?.accountPublicKey) throw new Error('Missing published predecessor data-key fixture');
    const machineKey = decodeBase64(fixture.accountSecret);
    await mockMachineHome(() => ({ ...fixture.machine, managedMachineRef: null }), machineKey);
    const api = await ApiClient.create({
      token: ownerToken,
      encryption: { type: 'dataKey', machineKey, publicKey: decodeBase64(fixture.accountPublicKey) },
    });

    await expect(api.getMachine(fixture.machine.id)).resolves.toMatchObject({
      id: fixture.machine.id,
      encryptionMode: 'e2ee',
      metadata: { host: predecessor.openedMetadata.host, displayName: predecessor.openedMetadata.displayName },
      daemonState: predecessor.openedDaemonState,
    });
  });

  it.each(predecessor.rows.flatMap(fixture => ['committed', 'lost-ack'].map(reply => ({ ...fixture, reply }))))('reconstructs a fresh reader of predecessor $credentialKind content after $reply conversion without replay', async (fixture) => {
    let row = fixture.machine;
    const secret = decodeBase64(fixture.accountSecret);
    await mockMachineHome(() => row, secret);
    const post = vi.spyOn(axios, 'post').mockImplementation(async (_url: string, input) => {
      const transition = MachineContentKeyTransitionInputV1Schema.parse(input);
      if (transition.next.daemonState === null) throw new Error('Transition dropped the existing daemon content');
      row = { ...row, ...transition.next, daemonState: transition.next.daemonState,
        metadataVersion: row.metadataVersion + 1, daemonStateVersion: row.daemonStateVersion + 1 };
      if (fixture.reply === 'lost-ack') throw new Error('Acknowledgement dropped after commit');
      return { status: 200, data: { kind: 'committed', machine: row } };
    });
    onTestFinished(() => { post.mockRestore(); });
    const credential = { token: ownerToken, encryption: fixture.credentialKind === 'legacy'
      ? { type: 'legacy' as const, secret }
      : { type: 'dataKey' as const, machineKey: secret, publicKey: decodeBase64(fixture.accountPublicKey!), contentRoot: deriveAccountContentRootV2(secret) } };
    const api = await ApiClient.create(credential);
    const converted = await api.prepareMachineContentKey(row.id);
    if (converted.encryptionMode === 'plain') throw new Error('Expected encrypted Machine');
    expect(converted.encryptionKey).not.toEqual(secret);
    expect(decrypt(converted.encryptionKey, 'dataKey', decodeBase64(row.metadata))).toEqual(predecessor.openedMetadata);
    expect(decrypt(converted.encryptionKey, 'dataKey', decodeBase64(row.daemonState))).toEqual(predecessor.openedDaemonState);
    expect(converted).toMatchObject({ metadataVersion: 5, daemonStateVersion: 4 });
    expect(post).toHaveBeenCalledOnce();

    // Reconstruct only from the persisted credentials and published row, as after
    // daemon restart: the converting client's in-memory key cannot help this read.
    const restarted = await ApiClient.create(structuredClone(credential));
    const reopened = await restarted.prepareMachineContentKey(row.id);
    if (reopened.encryptionMode === 'plain') throw new Error('Expected encrypted Machine');
    expect(reopened.encryptionKey).toEqual(converted.encryptionKey);
    expect(reopened).toMatchObject({ metadataVersion: 5, daemonStateVersion: 4,
      dataEncryptionKey: row.dataEncryptionKey, daemonState: predecessor.openedDaemonState });
    expect(decrypt(reopened.encryptionKey, 'dataKey', decodeBase64(row.metadata))).toEqual(predecessor.openedMetadata);
    expect(decrypt(reopened.encryptionKey, 'dataKey', decodeBase64(row.daemonState))).toEqual(predecessor.openedDaemonState);
    expect(post).toHaveBeenCalledOnce();
  });
  it.each([
    ['legacy', 'committed'], ['legacy', 'lost-ack'], ['dataKey', 'committed'], ['dataKey', 'lost-ack'],
  ] as const)('preserves legacy %s content and adopts %s without replay', async (type, reply) => {
    const secret = new Uint8Array(32).fill(17);
    const machineKey = type === 'legacy' ? deriveAccountMachineKeyFromRecoverySecret(secret) : secret;
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    const oldKey = type === 'legacy' ? secret : machineKey;
    const metadata = { host: 'old-host', homeDir: '/home/owner', platform: 'linux', happyCliVersion: 'test', happyHomeDir: '/home/owner/.happier',
      displayName: 'User edit', finitePolicyV1: { accepting: false, runAtMost: 2 } };
    const completeMetadata = { ...metadata, legacyExtension: { preserve: 'entire old blob' } };
    const daemonState = { status: 'running', pid: 42 };
    let row = { id: 'legacy-machine', storageMode: 'e2ee' as const,
      dataEncryptionKey: type === 'legacy' ? null : encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: machineKey, recipientPublicKey: publicKey, randomBytes: getRandomBytes })),
      metadata: encodeBase64(encrypt(oldKey, type, completeMetadata)), metadataVersion: 4,
      daemonState: encodeBase64(encrypt(oldKey, type, daemonState)), daemonStateVersion: 3 };
    await mockMachineHome(() => row, secret);
    const post = vi.spyOn(axios, 'post').mockImplementation(async (_url: string, input) => {
      const transition = MachineContentKeyTransitionInputV1Schema.parse(input);
      expect(transition.expected).toEqual({ dataEncryptionKey: row.dataEncryptionKey, metadataVersion: 4, daemonStateVersion: 3 });
      if (transition.next.daemonState === null) throw new Error('Transition dropped the existing daemon content');
      row = { ...row, ...transition.next, daemonState: transition.next.daemonState, metadataVersion: 5, daemonStateVersion: 4 };
      if (reply === 'committed') return { status: 200, data: { kind: 'committed', machine: row } };
      throw new Error('Acknowledgement dropped after commit');
    });
    onTestFinished(() => { post.mockRestore(); });
    const api = await ApiClient.create({ token: ownerToken, encryption: type === 'legacy'
      ? { type, secret } : { type, machineKey, publicKey, contentRoot: deriveAccountContentRootV2(secret) } });
    const adopted = await api.prepareMachineContentKey(row.id);
    expect(adopted).toMatchObject({ metadata, daemonState, metadataVersion: 5, daemonStateVersion: 4,
      encryptionVariant: 'dataKey', dataEncryptionKey: row.dataEncryptionKey });
    if (adopted.encryptionMode === 'plain') throw new Error('Expected E2EE context');
    expect(adopted.encryptionKey).not.toEqual(oldKey);
    expect(decrypt(adopted.encryptionKey, 'dataKey', decodeBase64(row.metadata))).toEqual(completeMetadata);
    expect(decrypt(adopted.encryptionKey, 'dataKey', decodeBase64(row.daemonState))).toEqual(daemonState);
    expect(post).toHaveBeenCalledOnce();
    expect(await api.prepareMachineContentKey(row.id)).toMatchObject({ metadata, daemonState,
      encryptionKey: adopted.encryptionKey, dataEncryptionKey: row.dataEncryptionKey });
    expect(post).toHaveBeenCalledOnce();
  });

  it.each(['unchanged', 'edited-after-commit'] as const)('reports an unknown outcome when observation is %s, not the exact transmitted proposal', async (observation) => {
    const machineKey = new Uint8Array(32).fill(13);
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    let row: { id: string; storageMode: 'e2ee'; dataEncryptionKey: string | null; metadata: string; metadataVersion: number; daemonState: string | null; daemonStateVersion: number } = { id: 'unconfirmed', storageMode: 'e2ee', dataEncryptionKey: null,
      metadata: encodeBase64(encrypt(machineKey, 'dataKey', { host: 'old-host', homeDir: '/home/owner', platform: 'linux',
        happyCliVersion: 'test', happyHomeDir: '/home/owner/.happier' })), metadataVersion: 1,
      daemonState: null, daemonStateVersion: 0 };
    await mockMachineHome(() => row, machineKey);
    const post = vi.spyOn(axios, 'post').mockImplementation(async (_url: string, input) => {
      const transition = MachineContentKeyTransitionInputV1Schema.parse(input);
      if (observation === 'edited-after-commit') {
        row = { ...row, ...transition.next, metadata: 'a-later-published-content',
          metadataVersion: transition.expected.metadataVersion + 2, daemonStateVersion: transition.expected.daemonStateVersion + 1 };
      }
      throw new Error('Response lost');
    });
    onTestFinished(() => { post.mockRestore(); });
    const api = await ApiClient.create({ token: ownerToken, encryption: { type: 'dataKey', machineKey, publicKey,
      contentRoot: deriveAccountContentRootV2(machineKey) } });
    await expect(api.prepareMachineContentKey(row.id)).rejects.toMatchObject({ code: 'machine_content_key_outcome_unknown' });
    expect(post).toHaveBeenCalledOnce();
  });
});
