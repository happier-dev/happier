import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tweetnacl from 'tweetnacl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret, openAccountScopedBlobCiphertext, resolveAccountContentSecretKey,
  sealAccountScopedBlobCiphertext, type AccountScopedContentCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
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
import { bindRequesterSessionCredentialScope, decodeStoredCredentials, encodeRequesterCredentials, encodeStoredCredentials,
  hasStoredSessionCredentialProvenance, isMachineCliSignIn, readStoredCredentials, readStoredCredentialsForServerId, sameSessionLaunchCredentials,
  sameStoredCredentials, type AccountEncryptionCredentials, type StoredCredentials } from '@/persistence';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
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
    // The same kind of sign-in a recovery-key login stores: in a guest's custody it's never this computer's own.
    const bobToken = `hdr.${Buffer.from(JSON.stringify({ sub: 'bob', provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.sig`;
    const custody = await createRequesterSessionCredentialCustody({ ...binding, credentials: { token: bobToken, encryption: null } });
    vi.stubEnv('HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE', custody.path);
    vi.stubEnv('HAPPIER_SESSION_REQUESTER_SESSION_ID', 'another-session');
    expect(await readStoredCredentials()).toBeNull();
    vi.stubEnv('HAPPIER_SESSION_REQUESTER_SESSION_ID', binding.sessionId);
    const child = await readStoredCredentials();
    expect(child?.token).toBe(bobToken);
    expect(hasStoredSessionCredentialProvenance(child)).toBe(false);
    expect(isMachineCliSignIn(child)).toBe(false);
    expect(isMachineCliSignIn({ token: bobToken, encryption: null, credentialProvenance: 'stored_session' })).toBe(true);
    expect(hasStoredSessionCredentialProvenance({ token: 'person-token', encryption: null,
      credentialProvenance: 'stored_session' })).toBe(true);
    const selected = await readStoredCredentialsForServerId(configuration.activeServerId);
    expect(selected?.requesterSessionCredentialScope?.requesterSession?.sessionId).toBe(binding.sessionId);
    expect(await readStoredCredentialsForServerId('another-home')).toBeNull();
    vi.stubEnv('HAPPIER_TOKEN', `hap_v1_11111111-1111-4111-8111-111111111111_${'A'.repeat(43)}`);
    expect((await readStoredCredentials({ serverId: configuration.activeServerId }))?.token).toBe(bobToken);
    expect(await readStoredCredentials({ serverId: 'another-home' })).toBeNull();
    expect(await retireRequesterSessionCredentialCustody({ ...binding, attribution: { ...binding.attribution, accountId: 'alice' } })).toBe(false);
    expect((await readStoredCredentials())?.token).toBe(bobToken);
    expect(await retireRequesterSessionCredentialCustody(binding)).toBe(true);
    expect(await readStoredCredentials()).toBeNull();
  });

  it('hands another person\'s Machine the guest\'s content key, which the host persists and opens Session content with, never the recovery secret', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-requester-recovery-'));
    directories.push(directory);
    const recoverySecret = tweetnacl.randomBytes(32);
    const guest: StoredCredentials = { token: 'bob-token', encryption: { type: 'legacy', secret: recoverySecret } };
    // Guest device -> private wire -> host codec -> host custody file -> Session child.
    const wire = SessionRequesterBootstrapCredentialsV1Schema.parse(await encodeRequesterCredentials(guest));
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

  it('sends a content-key-only guest\'s credentials byte-identical to what it stores', async () => {
    const guest: StoredCredentials = { token: 'bob-token', encryption: { type: 'dataKey',
      publicKey: new Uint8Array(32).fill(8), machineKey: new Uint8Array(32).fill(7) } };
    expect(JSON.stringify(await encodeRequesterCredentials(guest))).toBe(JSON.stringify(encodeStoredCredentials(guest)));
  });

  it.each(['dataKey', 'legacy'] as const)('leaves the root behind when sending a %s requester credential', async type => {
    const recoverySecret = tweetnacl.randomBytes(32);
    const machineKey = deriveAccountMachineKeyFromRecoverySecret(recoverySecret);
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    const contentRoot = deriveAccountContentRootV2(recoverySecret);
    const guest: StoredCredentials = { token: 'bob-token', encryption: type === 'legacy'
      ? { type, secret: recoverySecret } : { type, publicKey, machineKey, contentRoot } };
    const wire = await encodeRequesterCredentials(guest);
    expect(Object.hasOwn(wire.encryption ?? {}, 'contentRoot')).toBe(false);
    const received = decodeStoredCredentials(SessionRequesterBootstrapCredentialsV1Schema.parse(wire));
    if (!received) throw new Error('Host refused the predecessor credential');
    await expect(resolveTerminalProvisioningMaterial(received, {
      mode: 'e2ee', contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publicKey),
    })).rejects.toMatchObject({ code: 're_link_required' });
  });

  it('omits rotated content on a foreign or unverified Machine', async () => {
    const credentials: StoredCredentials = { token: 'requester-fixture', encryption: { type: 'rotatedContent',
      contentRoot: tweetnacl.randomBytes(32), recoveryLocator: tweetnacl.randomBytes(32),
    } };
    const foreign = { requesterAccountId: 'requester', targetOwnerAccountId: 'custodian' };
    await expect(encodeRequesterCredentials(credentials, foreign)).resolves.toEqual({ token: 'requester-fixture' });
    await expect(encodeRequesterCredentials(credentials)).resolves.toEqual({ token: 'requester-fixture' });
  });

  it('round-trips the rotated key on a verified same-Account Machine', async () => {
    const contentRoot = tweetnacl.randomBytes(32);
    const recoveryLocator = tweetnacl.randomBytes(32);
    const credentials: StoredCredentials = {
      token: 'requester-fixture', refreshCredential: 'refresh-fixture',
      encryption: { type: 'rotatedContent', contentRoot, recoveryLocator },
    };
    const wire = SessionRequesterBootstrapCredentialsV1Schema.parse(await encodeRequesterCredentials(credentials, {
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
    expect(await encodeRequesterCredentials({ ...credentials, accountE2eeCustody: 'historical' })).toEqual({ token: credentials.token });
  });

  it('rejects caller credential-path overrides and clears inherited requester custody from ordinary children', () => {
    expect(stripSessionControlEnvOverrides({ HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: '/forged',
      HAPPIER_SESSION_REQUESTER_SESSION_ID: 'forged', USER_SETTING: 'retained' })).toEqual({ USER_SETTING: 'retained' });
    expect(resolveAbsentSessionControlEnvKeys({})).toEqual(expect.arrayContaining([
      'HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE', 'HAPPIER_SESSION_REQUESTER_SESSION_ID',
    ]));
  });
});

describe('a Session launch copy of the stored sign-in', () => {
  const bytes = (value: number) => new Uint8Array(32).fill(value);
  const store = (credentials: StoredCredentials): StoredCredentials => {
    const stored = decodeStoredCredentials(encodeStoredCredentials(credentials));
    if (!stored) throw new Error('Stored sign-in fixture is unreadable');
    return stored;
  };
  const renewable = (encryption: AccountEncryptionCredentials | null, refreshCredential = 'refresh-1') =>
    store({ token: 'owner-token', refreshCredential, encryption });
  const launch = (stored: StoredCredentials) =>
    buildPluginSessionBindingInput({ credentials: stored, directory: tmpdir() }).credentials;
  const dataKey = { type: 'dataKey' as const, publicKey: bytes(1), machineKey: bytes(2), contentRoot: bytes(3) };
  const legacy = { type: 'legacy' as const, secret: bytes(4), recoveryLocator: bytes(5), legacyContentKey: bytes(6) };
  const rotated = { type: 'rotatedContent' as const, contentRoot: bytes(7), recoveryLocator: bytes(8) };

  it.each([
    { label: 'plain', encryption: null },
    { label: 'content key', encryption: dataKey },
    { label: 'recovery secret', encryption: legacy },
    { label: 'rotated content', encryption: rotated },
  ])('still names a renewable $label sign-in it was launched from', ({ encryption }) => {
    const stored = renewable(encryption);
    const launched = launch(stored);
    expect(launched).not.toHaveProperty('refreshCredential');
    expect(sameSessionLaunchCredentials(launched, stored)).toBe(true);
    // The refresh owners keep comparing the whole stored credential.
    expect(sameStoredCredentials(launched, stored)).toBe(false);
    expect(sameStoredCredentials(stored, renewable(encryption, 'refresh-2'))).toBe(false);
  });

  describe('after a recovery-key rotation', () => {
    const originalContentKey = deriveAccountMachineKeyFromRecoverySecret(bytes(4));
    const currentRoot = deriveAccountContentRootV2(bytes(5));
    const original = { type: 'dataKey' as const, machineKey: originalContentKey };
    const rotatedSignIn = () => store({ token: 'owner-token',
      encryption: { type: 'legacy', secret: bytes(5), recoveryLocator: bytes(6), legacyContentKey: originalContentKey } });
    const seal = (material: AccountScopedContentCryptoMaterial, accountScopedWriteV2At: number | null) =>
      sealAccountScopedBlobCiphertext({ kind: 'account_settings', material, payload: { fixture: 'value' },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At }), randomBytes: tweetnacl.randomBytes });
    const open = (material: AccountScopedContentCryptoMaterial, ciphertext: string) =>
      openAccountScopedBlobCiphertext({ kind: 'account_settings', material, ciphertext })?.value;

    it('opens older content, refuses to seal in the older format, and seals content another device opens', () => {
      const stored = rotatedSignIn();
      const launched = launch(stored);
      if (stored.encryption?.type !== 'legacy' || launched.encryption?.type !== 'legacy') throw new Error('Recovery sign-in expected');
      // Boolean assertions: a failure must not print key material.
      expect(Buffer.from(resolveAccountContentSecretKey(stored.encryption)).equals(originalContentKey)).toBe(true);
      expect(Buffer.from(resolveAccountContentSecretKey(launched.encryption)).equals(originalContentKey)).toBe(true);
      const older = seal(original, null);
      const secondDevice = { type: 'contentRoot' as const, contentRoot: currentRoot };
      for (const signIn of [stored, launched]) {
        const material = resolveCliAccountScopedCryptoMaterial({ encryption: signIn.encryption })!;
        expect(open(material, older)).toEqual({ fixture: 'value' });
        expect(() => seal(material, null)).toThrow(expect.objectContaining({ code: 're_link_required' }));
        expect(open(secondDevice, seal(material, 1))).toEqual({ fixture: 'value' });
      }
    });

    it('still refuses to seal in the older format when the original content key is missing', () => {
      const stored = store({ token: 'owner-token', encryption: { type: 'legacy', secret: bytes(5), recoveryLocator: bytes(6) } });
      expect(() => seal(resolveCliAccountScopedCryptoMaterial({ encryption: launch(stored).encryption })!, null))
        .toThrow(expect.objectContaining({ code: 're_link_required' }));
    });

    it('keeps the recovery locator, recovery secret and current root off another person\'s Machine', async () => {
      const wire = SessionRequesterBootstrapCredentialsV1Schema.parse(await encodeRequesterCredentials(rotatedSignIn(),
        { requesterAccountId: 'bob', targetOwnerAccountId: 'alice' }));
      const received = decodeStoredCredentials(JSON.parse(JSON.stringify(wire)) as unknown);
      if (!received) throw new Error('Host refused the guest credentials');
      const launched = launch(received);
      expect(launched.encryption?.type).toBe('dataKey');
      expect(Object.keys(launched.encryption ?? {}).sort()).toEqual(['machineKey', 'publicKey', 'type']);
      const carried = Object.values(launched.encryption ?? {}).filter(value => value instanceof Uint8Array);
      expect([bytes(5), bytes(6), currentRoot].some(secret => carried.some(value => Buffer.from(value).equals(secret)))).toBe(false);
    });
  });

  it.each<{ label: string; from: AccountEncryptionCredentials | null; replaced: () => StoredCredentials | null }>([
    { label: 'removed', from: dataKey, replaced: () => null },
    { label: 'token', from: dataKey, replaced: () => ({ ...renewable(dataKey), token: 'replacement-token' }) },
    { label: 'content key', from: dataKey, replaced: () => renewable({ ...dataKey, machineKey: bytes(9) }) },
    { label: 'content root', from: dataKey, replaced: () => renewable({ ...dataKey, contentRoot: bytes(9) }) },
    { label: 'recovery secret', from: legacy, replaced: () => renewable({ ...legacy, secret: bytes(9) }) },
    { label: 'key type', from: legacy, replaced: () => renewable(dataKey) },
    { label: 'keys dropped', from: dataKey, replaced: () => renewable(null) },
    { label: 'keys added', from: null, replaced: () => renewable(dataKey) },
    { label: 'key custody', from: dataKey, replaced: () => store({ ...renewable(dataKey), encryption: dataKey, accountE2eeCustody: 'historical' }) },
    { label: 'provenance', from: null, replaced: () => ({ ...renewable(null), credentialProvenance: 'api_token' }) },
    { label: 'Session scope', from: null, replaced: () => bindRequesterSessionCredentialScope(renewable(null),
      { serverId: 'another-home', serverHttpBaseUrl: 'https://another-home.test' }) },
  ])('refuses a replaced sign-in: $label', ({ from, replaced }) => {
    expect(sameSessionLaunchCredentials(launch(renewable(from)), replaced())).toBe(false);
  });
});
