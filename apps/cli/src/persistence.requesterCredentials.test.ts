import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tweetnacl from 'tweetnacl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret, openAccountScopedBlobCiphertext, resolveAccountContentSecretKey,
  sealAccountScopedBlobCiphertext, type AccountScopedContentCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { SessionRequesterBootstrapCredentialsV1Schema } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { ManagedWorkspaceRefV2WriteSchema } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { encodeBase64 } from '@/api/encryption';
import { WITHHELD_SESSION_ACCOUNT } from '@/agent/runtime/lifecycle/withheldSessionAccount';
import { configuration } from '@/configuration';
import { bindRequesterSessionCredentialScope, decodeStoredCredentials, encodeRequesterCredentials, encodeStoredCredentials,
  hasStoredSessionCredentialProvenance, isMachineCliSignIn, readStoredCredentials, readStoredCredentialsForServerId, sameSessionLaunchCredentials,
  sameStoredCredentials, type AccountEncryptionCredentials, type StoredCredentials } from '@/persistence';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import { createRequesterSessionCredentialCustody, createWorkspaceSyncManagedTargetCredentialCustody, retireRequesterSessionCredentialCustody } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { prepareManagedSessionProjectFilesSync } from '@/daemon/startup/prepareManagedSessionProjectFilesSync';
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

  const secret = new Uint8Array(32).fill(31);
  const machineKey = deriveAccountMachineKeyFromRecoverySecret(secret);
  const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
  const contentRoot = deriveAccountContentRootV2(secret);
  const rotated = { type: 'rotatedContent' as const, contentRoot, recoveryLocator: new Uint8Array(32).fill(32) };
  const signIns: ReadonlyArray<readonly [string, AccountEncryptionCredentials]> = [
    ['recovery key', { type: 'legacy', secret }],
    ['recovery key after a replacement', { type: 'legacy', secret, recoveryLocator: new Uint8Array(32).fill(32), legacyContentKey: new Uint8Array(32).fill(33) }],
    ['paired computer', { type: 'dataKey', publicKey, machineKey, contentRoot }],
    ['computer paired after a replacement', rotated],
  ];
  const carries = (value: string, key: Uint8Array) => value.includes(encodeBase64(key)) || value.includes(Buffer.from(key).toString('base64url'));

  it.each(signIns)('sends a Machine the sign-in and the public X-Wing key only (%s)', async (_label, encryption) => {
    const wire = await encodeRequesterCredentials({ token: 'bob-token', refreshCredential: 'refresh', encryption });
    expect(wire).toEqual({ token: 'bob-token', accountXWingPublicKey: encodeBase64(await deriveAccountXWingDraft11PublicKey(contentRoot)) });
    expect(decodeStoredCredentials(SessionRequesterBootstrapCredentialsV1Schema.parse(wire))?.encryption).toBeNull();
    // Boolean assertions: a failure must not print key material.
    for (const key of [secret, machineKey, contentRoot]) expect(carries(JSON.stringify(wire), key)).toBe(false);
  });

  it.each(signIns)('keeps keys on disk only for the Machine\'s own person, and never the recovery key (%s)', async (_label, encryption) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-requester-keys-'));
    directories.push(directory);
    const store = async (accountId: string, custodianAccountId: string) => {
      const custody = await createRequesterSessionCredentialCustody({ happyHomeDir: directory, sessionId: `${accountId}-session`,
        attribution: { serverId: configuration.activeServerId, accountId, machineId: 'machine', installationId: 'installation' },
        machineAdmission: { custodianAccountId, role: 'use' }, credentials: { token: `${accountId}-token`, encryption } });
      const contents = await readFile(custody.path, 'utf8');
      vi.stubEnv('HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE', custody.path);
      vi.stubEnv('HAPPIER_SESSION_REQUESTER_SESSION_ID', `${accountId}-session`);
      return { contents, child: await readStoredCredentials() };
    };
    const own = await store('owner', 'owner');
    expect(own.child?.encryption?.type).toBe(encryption.type === 'rotatedContent' ? 'rotatedContent' : 'dataKey');
    const guest = await store('guest', 'owner');
    expect(guest.child?.token).toBe('guest-token');
    expect(guest.child?.encryption).toBeNull();
    const publicRecipient = await deriveAccountXWingDraft11PublicKey(contentRoot);
    expect(guest.child?.accountXWingPublicKey).toEqual(publicRecipient);
    const launched = buildPluginSessionBindingInput({ credentials: guest.child }).credentials;
    expect(launched.accountXWingPublicKey).toEqual(publicRecipient);
    expect(launched.encryption).toBeNull();
    expect(carries(own.contents, secret)).toBe(false);
    for (const key of [secret, machineKey, contentRoot]) expect(carries(guest.contents, key)).toBe(false);
  });

  it.each(signIns)('keeps Project files Sync keys only for the Machine\'s own person (%s)', async (_label, encryption) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-requester-sync-keys-'));
    directories.push(directory);
    const store = async (accountId: string) => {
      const custody = await createWorkspaceSyncManagedTargetCredentialCustody({ happyHomeDir: directory, relationshipId: `${accountId}-sync`,
        attribution: { serverId: configuration.activeServerId, accountId, machineId: 'machine', installationId: 'installation' },
        workspace: ManagedWorkspaceRefV2WriteSchema.parse({ v: 2, kind: 'managed', id: 'workspace', serverId: 'srv_home', managedId: 'managed',
          rootPath: '/repo', controller: { machineId: 'machine', installationId: 'installation' }, createdAtMs: 1 }),
        homeServerIdentityId: 'srv_home', machineAdmission: { custodianAccountId: 'owner' },
        credentials: { token: `${accountId}-token`, encryption } });
      return await readFile(custody.path, 'utf8');
    };
    expect(decodeStoredCredentials(JSON.parse(await store('owner')).credentials)?.encryption?.type)
      .toBe(encryption.type === 'rotatedContent' ? 'rotatedContent' : 'dataKey');
    const guest = await store('guest');
    expect(decodeStoredCredentials(JSON.parse(guest).credentials)).toMatchObject({ token: 'guest-token', encryption: null });
    for (const key of [secret, machineKey, contentRoot]) expect(carries(guest, key)).toBe(false);
  });

  it.each([{ separationRequired: false, keeps: true }, { separationRequired: true, keeps: false }])(
    'reads whose Project files Sync it is from the isolated identity (separate=$separationRequired)', async ({ separationRequired, keeps }) => {
      const directory = await mkdtemp(join(tmpdir(), 'happier-requester-isolated-sync-'));
      directories.push(directory);
      const previousHome = configuration.happyHomeDir;
      Object.assign(configuration, { happyHomeDir: directory });
      try {
        const attribution = { serverId: configuration.activeServerId, accountId: 'person', machineId: 'machine', installationId: 'installation' };
        const workspace = ManagedWorkspaceRefV2WriteSchema.parse({ v: 2, kind: 'managed', id: 'workspace', serverId: 'srv_home', managedId: 'managed',
          rootPath: '/repo', controller: { machineId: 'machine', installationId: 'installation' }, createdAtMs: 1 });
        await prepareManagedSessionProjectFilesSync({ mode: 'keep_synced', requesterAccountId: 'person',
          credentials: { token: 'person-token', encryption: { type: 'dataKey', publicKey, machineKey, contentRoot } },
          targetManaged: { managedId: 'managed', controller: { machineId: 'machine', installationId: 'installation' } },
          sourceRootPath: '/source', targetRootPath: '/repo', sourceHomeServerIdentityId: 'srv_home',
          sourceExecutionIdentity: { kind: 'isolated', requester: attribution, separationRequired, homeServerIdentityId: 'srv_home' },
          runtime: async request => {
            await request.retainRelationship?.('isolated-sync', workspace);
            return { relationshipId: 'isolated-sync', targetWorkspace: { v: 2, kind: 'managed', serverId: 'srv_home', workspaceId: 'workspace',
              managedId: 'managed', controller: { machineId: 'machine', installationId: 'installation' }, rootPath: '/repo' } };
          } } as Parameters<typeof prepareManagedSessionProjectFilesSync>[0]);
        const files = (await readdir(directory, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile());
        const stored = await Promise.all(files.map(entry => readFile(join(entry.parentPath, entry.name), 'utf8')));
        expect(stored.some(text => text.includes('person-token'))).toBe(true);
        expect(stored.some(text => carries(text, machineKey))).toBe(keeps);
      } finally { Object.assign(configuration, { happyHomeDir: previousHome }); }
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

  it('still names the sign-in it was launched from after this computer saved the Account key', () => {
    const { contentRoot, ...older } = dataKey;
    const launched = launch(renewable(older));
    expect(sameSessionLaunchCredentials(launched, renewable(dataKey))).toBe(true);
    expect(sameSessionLaunchCredentials(launched, renewable({ ...dataKey, machineKey: bytes(9) }))).toBe(false);
    expect(sameSessionLaunchCredentials(launched, { ...renewable(dataKey), token: 'replacement-token' })).toBe(false);
    // A key that was there never goes away unnoticed.
    expect(sameSessionLaunchCredentials(launch(renewable(dataKey)), renewable(older))).toBe(false);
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
    { label: 'provenance', from: null, replaced: () => ({ ...renewable(null), credentialProvenance: 'api_token' }) },
    { label: 'Session scope', from: null, replaced: () => bindRequesterSessionCredentialScope(renewable(null),
      { serverId: 'another-home', serverHttpBaseUrl: 'https://another-home.test' }) },
  ])('refuses a replaced sign-in: $label', ({ from, replaced }) => {
    expect(sameSessionLaunchCredentials(launch(renewable(from)), replaced())).toBe(false);
  });

  it('goes on when the person turned encryption off or on again during the Session', () => {
    const history = () => store({ ...renewable(dataKey), encryption: dataKey, accountE2eeCustody: 'historical' });
    expect(sameSessionLaunchCredentials(launch(renewable(dataKey)), history())).toBe(true);
    expect(sameSessionLaunchCredentials(launch(history()), renewable(dataKey))).toBe(true);
    expect(sameSessionLaunchCredentials(launch(renewable({ ...dataKey, machineKey: bytes(9) })), history())).toBe(false);
  });
});

it('serializes a signed-in device for Machine requests without account key fields', async () => {
  const credential: StoredCredentials = {
    token: 'fixture-sign-in',
    encryption: { type: 'legacy', secret: new Uint8Array(32).fill(83) },
  };
  const wire = await encodeRequesterCredentials(credential);
  expect(Object.hasOwn(wire, 'encryption')).toBe(false);
  expect(Object.hasOwn(wire, 'rotatedContent')).toBe(false);
  expect(Object.hasOwn(wire, 'secret')).toBe(false);
});
