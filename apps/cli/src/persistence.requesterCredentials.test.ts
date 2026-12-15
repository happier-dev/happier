import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tweetnacl from 'tweetnacl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { resolveTerminalProvisioningMaterial } from '@/auth/terminalProvisioningMaterial';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { SessionRequesterBootstrapCredentialsV1Schema } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { openSessionDataEncryptionKey } from '@/api/client/openSessionDataEncryptionKey';
import { encodeBase64 } from '@/api/encryption';
import { WITHHELD_SESSION_ACCOUNT } from '@/agent/runtime/lifecycle/withheldSessionAccount';
import { encryptSessionPayload, openSessionEncryptionContextFromCredentials } from '@/session/transport/encryption/sessionEncryptionContext';
import { configuration } from '@/configuration';
import { decodeStoredCredentials, encodeRequesterCredentials, encodeStoredCredentials, hasStoredSessionCredentialProvenance,
  readStoredCredentials, readStoredCredentialsForServerId, type StoredCredentials } from '@/persistence';
import { createRequesterSessionCredentialCustody, retireRequesterSessionCredentialCustody } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { resolveAbsentSessionControlEnvKeys, stripSessionControlEnvOverrides } from '@/session/runtime/control/sessionControlEnvironment';

describe('requester Session private credential custody', () => {
  const directories: string[] = [];
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true })));
  });

  it.each([
    { label: 'explicit requester custody is missing', selected: (directory: string) => join(directory, 'missing-bob.key') },
    { label: 'the Session has no sign-in on this Machine', selected: () => WITHHELD_SESSION_ACCOUNT },
  ])('never falls back to custodian credentials when $label', async ({ selected }) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-requester-credentials-'));
    directories.push(directory);
    const original = configuration.privateKeyFile;
    Object.assign(configuration, { privateKeyFile: join(directory, 'alice.key') });
    await writeFile(configuration.privateKeyFile, JSON.stringify({ token: 'alice-private-bearer' }));
    try {
      expect((await readStoredCredentials())?.token).toBe('alice-private-bearer');
      vi.stubEnv('HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE', selected(directory));
      expect(await readStoredCredentials()).toBeNull();
      expect(await readStoredCredentialsForServerId(configuration.activeServerId)).toBeNull();
    } finally { Object.assign(configuration, { privateKeyFile: original }); }
  });

  it('keeps private custody bound to the exact Session and retires only its admitted tuple', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-requester-custody-'));
    directories.push(directory);
    const binding = { happyHomeDir: directory, sessionId: 'bob-session', attribution: {
      serverId: configuration.activeServerId, accountId: 'bob', machineId: 'alice-machine', installationId: 'current-installation',
    } };
    const custody = await createRequesterSessionCredentialCustody({ ...binding, credentials: { token: 'bob-token', encryption: null } });
    vi.stubEnv('HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE', custody.path);
    vi.stubEnv('HAPPIER_SESSION_REQUESTER_SESSION_ID', 'another-session');
    expect(await readStoredCredentials()).toBeNull();
    vi.stubEnv('HAPPIER_SESSION_REQUESTER_SESSION_ID', binding.sessionId);
    const child = await readStoredCredentials();
    expect(child?.token).toBe('bob-token');
    expect(hasStoredSessionCredentialProvenance(child)).toBe(false);
    expect(hasStoredSessionCredentialProvenance({ token: 'person-token', encryption: null,
      credentialProvenance: 'stored_session' })).toBe(true);
    const selected = await readStoredCredentialsForServerId(configuration.activeServerId);
    expect(selected?.requesterSessionCredentialScope?.requesterSession?.sessionId).toBe(binding.sessionId);
    expect(await readStoredCredentialsForServerId('another-home')).toBeNull();
    vi.stubEnv('HAPPIER_TOKEN', `hap_v1_11111111-1111-4111-8111-111111111111_${'A'.repeat(43)}`);
    expect((await readStoredCredentials({ serverId: configuration.activeServerId }))?.token).toBe('bob-token');
    expect(await readStoredCredentials({ serverId: 'another-home' })).toBeNull();
    expect(await retireRequesterSessionCredentialCustody({ ...binding, attribution: { ...binding.attribution, accountId: 'alice' } })).toBe(false);
    expect((await readStoredCredentials())?.token).toBe('bob-token');
    expect(await retireRequesterSessionCredentialCustody(binding)).toBe(true);
    expect(await readStoredCredentials()).toBeNull();
  });

  it('hands another person\'s Machine the guest\'s content key, which the host persists and opens Session content with, never the recovery secret', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-requester-recovery-'));
    directories.push(directory);
    const recoverySecret = tweetnacl.randomBytes(32);
    const guest: StoredCredentials = { token: 'bob-token', encryption: { type: 'legacy', secret: recoverySecret } };
    // Guest device -> private wire -> host codec -> host custody file -> Session child.
    const wire = SessionRequesterBootstrapCredentialsV1Schema.parse(encodeRequesterCredentials(guest));
    const received = decodeStoredCredentials(JSON.parse(JSON.stringify(wire)) as unknown);
    if (!received) throw new Error('Host refused the guest credentials');
    const binding = { happyHomeDir: directory, sessionId: 'bob-session', attribution: {
      serverId: configuration.activeServerId, accountId: 'bob', machineId: 'alice-machine', installationId: 'current-installation',
    } };
    const custody = await createRequesterSessionCredentialCustody({ ...binding, credentials: received });
    const persisted = await readFile(custody.path, 'utf8');
    // Boolean assertions: a failure must not print key material.
    expect(persisted.includes(encodeBase64(recoverySecret))).toBe(false);
    expect(persisted.includes(Buffer.from(recoverySecret).toString('base64url'))).toBe(false);
    expect('secret' in (JSON.parse(persisted) as { credentials: Record<string, unknown> }).credentials).toBe(false);

    vi.stubEnv('HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE', custody.path);
    vi.stubEnv('HAPPIER_SESSION_REQUESTER_SESSION_ID', binding.sessionId);
    const child = await readStoredCredentials();
    if (!child) throw new Error('Missing guest Session credentials');
    const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(recoverySecret)).publicKey;
    const sessionKey = tweetnacl.randomBytes(32);
    const envelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey: sessionKey, recipientPublicKey: contentPublicKey,
      randomBytes: tweetnacl.randomBytes }));
    expect(openSessionDataEncryptionKey({ credential: child, encryptedDataEncryptionKeyBase64: envelope })).toEqual(sessionKey);
    await expect(openSessionEncryptionContextFromCredentials(child, {
      id: binding.sessionId, dataEncryptionKey: envelope,
    })).resolves.toEqual({ encryptionVariant: 'dataKey', encryptionKey: sessionKey });
    await expect(openSessionEncryptionContextFromCredentials(child, {
      id: 'alice-session', dataEncryptionKey: envelope,
    })).resolves.toBeNull();

    const layoutOneRow = {
      id: binding.sessionId, metadataLayoutVersion: 1,
      metadata: encryptSessionPayload({
        ctx: { encryptionVariant: 'dataKey', encryptionKey: sessionKey }, payload: { v: 1 },
      }),
      dataEncryptionKey: envelope,
    };
    expect((await openSessionEncryptionContextFromCredentials(child, layoutOneRow)) !== null).toBe(true);
    const foreignEnvelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'session', suite: 'legacy', dataKey: tweetnacl.randomBytes(32),
      recipientPublicKey: contentPublicKey, randomBytes: tweetnacl.randomBytes,
    }));
    expect((await openSessionEncryptionContextFromCredentials(child, {
      ...layoutOneRow, dataEncryptionKey: foreignEnvelope,
    })) === null).toBe(true);
  });

  it('sends a content-key-only guest\'s credentials byte-identical to what it stores', () => {
    const guest: StoredCredentials = { token: 'bob-token', encryption: { type: 'dataKey',
      publicKey: new Uint8Array(32).fill(8), machineKey: new Uint8Array(32).fill(7) } };
    expect(JSON.stringify(encodeRequesterCredentials(guest))).toBe(JSON.stringify(encodeStoredCredentials(guest)));
  });

  it.each(['dataKey', 'legacy'] as const)('leaves the root behind when sending a %s requester credential', async type => {
    const recoverySecret = tweetnacl.randomBytes(32);
    const machineKey = deriveAccountMachineKeyFromRecoverySecret(recoverySecret);
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    const contentRoot = deriveAccountContentRootV2(recoverySecret);
    const guest: StoredCredentials = { token: 'bob-token', encryption: type === 'legacy'
      ? { type, secret: recoverySecret } : { type, publicKey, machineKey, contentRoot } };
    const wire = encodeRequesterCredentials(guest);
    expect(Object.hasOwn(wire.encryption ?? {}, 'contentRoot')).toBe(false);
    const received = decodeStoredCredentials(SessionRequesterBootstrapCredentialsV1Schema.parse(wire));
    if (!received) throw new Error('Host refused the predecessor credential');
    await expect(resolveTerminalProvisioningMaterial(received, {
      mode: 'e2ee', contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publicKey),
    })).rejects.toMatchObject({ code: 're_link_required' });
  });

  it('omits rotated content on a foreign or unverified Machine', () => {
    const credentials: StoredCredentials = { token: 'requester-fixture', encryption: { type: 'rotatedContent',
      contentRoot: tweetnacl.randomBytes(32), recoveryLocator: tweetnacl.randomBytes(32),
    } };
    const foreign = { requesterAccountId: 'requester', targetOwnerAccountId: 'custodian' };
    expect(() => encodeRequesterCredentials(credentials, foreign)).toThrow(expect.objectContaining({ code: 're_link_required' }));
    expect(() => encodeRequesterCredentials(credentials)).toThrow(expect.objectContaining({ code: 're_link_required' }));
  });

  it('round-trips the rotated key on a verified same-Account Machine', () => {
    const contentRoot = tweetnacl.randomBytes(32);
    const recoveryLocator = tweetnacl.randomBytes(32);
    const credentials: StoredCredentials = {
      token: 'requester-fixture', refreshCredential: 'refresh-fixture',
      encryption: { type: 'rotatedContent', contentRoot, recoveryLocator },
    };
    const wire = SessionRequesterBootstrapCredentialsV1Schema.parse(encodeRequesterCredentials(credentials, {
      requesterAccountId: 'requester', targetOwnerAccountId: 'requester',
    }));
    const received = decodeStoredCredentials(wire);

    expect(received?.encryption?.type).toBe('rotatedContent');
    if (received?.encryption?.type !== 'rotatedContent') throw new Error('Requester lost its current Account key');
    expect(Buffer.from(received.encryption.contentRoot).equals(Buffer.from(contentRoot))).toBe(true);
    expect(Buffer.from(received.encryption.recoveryLocator).equals(Buffer.from(recoveryLocator))).toBe(true);
    expect(received.refreshCredential).toBeUndefined();
    expect(SessionRequesterBootstrapCredentialsV1Schema.safeParse({
      ...wire, encryption: { publicKey: 'AA==', machineKey: 'AA==' },
    }).success).toBe(false);
    expect(encodeRequesterCredentials({ ...credentials, accountE2eeCustody: 'historical' })).toEqual({ token: credentials.token });
  });

  it('rejects caller credential-path overrides and clears inherited requester custody from ordinary children', () => {
    expect(stripSessionControlEnvOverrides({ HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: '/forged',
      HAPPIER_SESSION_REQUESTER_SESSION_ID: 'forged', USER_SETTING: 'retained' })).toEqual({ USER_SETTING: 'retained' });
    expect(resolveAbsentSessionControlEnvKeys({})).toEqual(expect.arrayContaining([
      'HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE', 'HAPPIER_SESSION_REQUESTER_SESSION_ID',
    ]));
  });
});
