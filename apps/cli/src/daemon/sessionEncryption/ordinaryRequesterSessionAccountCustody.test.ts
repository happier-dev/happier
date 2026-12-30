import { randomBytes } from 'node:crypto';
import { MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { MachinePublishedRowWireV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { resealAccountSettingsSecretsForWrite } from '@happier-dev/protocol/crypto/settingsSecretStringsV1';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { readAccountSettingsSecretValue } from '@/settings/secrets/settingsSecretsKey';
import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createProjectSessionRuntimeFixture } from '../testkit/projectSessionRuntimeFixture';
import { readHostAccountExecutionIdentity } from '../agentIsolation/agentIsolationAccountCustody';
import { createRequesterSessionCredentialCustody } from './requesterSessionCredentials';
import { captureOrdinaryRequesterSessionAccountCustodyForHost, readOrdinaryRequesterSessionAccountCustodyForHost, readOrdinaryRequesterSessionAccountOperationContextForHost } from './ordinaryRequesterSessionAccountCustody';
import { writeStoredCredentialsForServerId } from '@/persistence';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); resetActiveAccountSettingsSnapshotForTests(); });

it('qualifies the exact host installation from a compact Machine read and refuses a substituted installation', async () => {
  const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.signature`,
    encryption: null, credentialProvenance: 'stored_session' as const };
  const fixture = await createProjectSessionRuntimeFixture({ serverId: 'owner-profile', serverUrl: 'https://session-home.test',
    homeServerIdentityId: 'srv_canonical-owner-home', credentials });
  const { attribution, serverHttpBaseUrl, homeServerIdentityId } = fixture.bootstrap;
  const url = `${serverHttpBaseUrl}/v1/machines/${attribution.machineId}`;
  const published = MachinePublishedRowWireV1Schema.parse((await axios.get<{ machine: unknown }>(url)).data.machine);
  for (const installationId of [attribution.installationId, 'another-installation']) {
    vi.mocked(axios.get).mockResolvedValueOnce({ status: 200, data: { machine: {
      ...published, installationId, metadata: null, daemonState: null,
    } } });
  }
  const read = () => readHostAccountExecutionIdentity({ credentials, catalogCredentials: credentials, kind: 'agent',
    machineId: attribution.machineId, hostHomeServerIdentityId: homeServerIdentityId, serverHttpBaseUrl, isCurrent: fixture.isHomeCurrent });
  expect(await read()).toMatchObject({ kind: 'isolated', separationRequired: false });
  expect(await read()).toEqual({ kind: 'unknown', reason: 'requester_authority_unavailable' });
  expect(axios.get).toHaveBeenLastCalledWith(url,
    expect.objectContaining({ headers: expect.objectContaining({ Accept: MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 }) }));
});

it.each([
  'owner', 'guestUse', 'foreignSession', 'foreignAccount', 'foreignHome', 'retainedBirth',
  'ambientOtherAccount', 'legacyHome', 'outdatedSnapshot', 'rotatedSettings',
] as const)(
  'qualifies captured ordinary Session custody and Account context (%s)', async scenario => {
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'requester',
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' as const };
    let homeSettingsVersion = 0;
    const contentRoot = randomBytes(32);
    const recoveryLocator = randomBytes(32);
    const rotated = { ...credentials, encryption: { type: 'rotatedContent', contentRoot, recoveryLocator } } as const;
    const material = { type: 'contentRoot', contentRoot } as const;
    const policy = { writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), randomBytes };
    const nested = resealAccountSettingsSecretsForWrite({ _isSecretValue: true, value: 'synthetic-ready' },
      undefined, { material, ...policy })!;
    const currentSettingsContent = { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', material, ...policy,
      payload: { secrets: [{ id: 'terminal_current', name: 'Current', kind: 'token', createdAt: 1, updatedAt: 1,
        encryptedValue: nested }] } }) } as const;
    let rotatedCurrentness: Readonly<{ signingKeyFingerprint: string; rotatedContentKeyFingerprint: string }> | undefined;

    const fixture = await createProjectSessionRuntimeFixture({ serverId: 'owner-profile', serverUrl: 'https://session-home.test',
      homeServerIdentityId: 'srv_canonical-owner-home', credentials: { ...credentials },
      readAdditionalHttpResponse: async url => {
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
          mode: rotatedCurrentness ? 'e2ee' : 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
          ...rotatedCurrentness,
          ...(scenario === 'legacyHome' ? {} : { settingsVersion: homeSettingsVersion }),
        } };
        if (url.endsWith('/v2/account/settings')) return { status: 200, data: {
          content: rotatedCurrentness ? currentSettingsContent : { t: 'plain', v: {} }, version: homeSettingsVersion,
        } };
        return undefined;
      },
      ...(scenario === 'guestUse' ? { machineAccess: { custodianAccountId: 'company', role: 'use' as const } } : {}) });
    const attribution = fixture.bootstrap.attribution;
    const homeServerIdentityId = fixture.bootstrap.homeServerIdentityId!;
    const identity = await readHostAccountExecutionIdentity({ credentials, catalogCredentials: credentials,
      kind: 'agent', machineId: attribution.machineId, hostHomeServerIdentityId: homeServerIdentityId,
      serverHttpBaseUrl: fixture.bootstrap.serverHttpBaseUrl, isCurrent: fixture.isHomeCurrent });
    expect(identity).toMatchObject({ kind: 'isolated', separationRequired: scenario === 'guestUse' });
    if (identity.kind !== 'isolated') throw new Error('Authenticated host Account unavailable');
    const session = await fetchSessionById({ token: credentials.token, sessionId: scenario === 'foreignSession'
      ? 'different-session' : 'ordinary-session', serverUrl: fixture.bootstrap.serverHttpBaseUrl,
      reason: 'requester-binding' });
    if (!session) throw new Error('Captured Session unavailable');
    if (scenario === 'retainedBirth') await createRequesterSessionCredentialCustody({ happyHomeDir: fixture.directory,
      sessionId: 'ordinary-session', attribution, credentials: { ...credentials } });
    const captured = { session, homeServerIdentityId: scenario === 'foreignHome' ? 'other-home' : homeServerIdentityId,
      hostAccountAgent: { accountId: scenario === 'foreignAccount' ? 'other-account' : identity.requester.accountId,
        custodianAccountId: scenario === 'guestUse' ? 'company' : attribution.accountId, machineId: identity.requester.machineId,
        installationId: identity.requester.installationId } };
    const reads = vi.mocked(axios.get).mock.calls.length;
    const input = { happyHomeDir: fixture.directory,
      serverId: attribution.serverId, serverHttpBaseUrl: fixture.bootstrap.serverHttpBaseUrl,
      sessionId: 'ordinary-session', machineId: attribution.machineId,
      hostHomeServerIdentityId: homeServerIdentityId, sessionCustodianAccountId: captured.hostAccountAgent.custodianAccountId,
      credentials, attribution, isCurrent: fixture.isHomeCurrent,
      captured,
    };
    const custody = await readOrdinaryRequesterSessionAccountCustodyForHost(input);
    const needsPrivateSettings = scenario === 'ambientOtherAccount' || scenario === 'legacyHome' || scenario === 'outdatedSnapshot';
    const ordinaryOwner = scenario === 'owner' || scenario === 'rotatedSettings' || needsPrivateSettings;
    if (ordinaryOwner) expect(custody?.attribution).toEqual(attribution);
    else expect(custody).toBeNull();
    expect(vi.mocked(axios.get).mock.calls.length - reads).toBe(0);
    if (scenario === 'owner') {
      await writeStoredCredentialsForServerId(attribution.serverId, credentials);
      const admitted = await captureOrdinaryRequesterSessionAccountCustodyForHost(input);
      expect(admitted).not.toBeNull();
      await writeStoredCredentialsForServerId(attribution.serverId, { ...credentials, token: `${credentials.token}-renewed` });
      expect(await admitted!.isCurrent()).toBe(true);
    }
    const snapshot = fixture.bootstrap.accountSettingsContext;
    setActiveAccountSettingsSnapshot({ ...snapshot, ...(scenario === 'ambientOtherAccount' ? { scopeKey: 'another-account' } : {}) });
    if (scenario === 'outdatedSnapshot') homeSettingsVersion += 1;
    const settingsReads = () => vi.mocked(axios.get).mock.calls.filter(([url]) => /\/v[12]\/account\/settings$/u.test(String(url))).length;
    if (scenario === 'rotatedSettings') {
      rotatedCurrentness = {
        signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(recoveryLocator),
        rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(await deriveAccountXWingDraft11PublicKey(contentRoot)),
      };
      homeSettingsVersion++;
      await bootstrapAccountSettingsContext({ credentials: rotated, mode: 'blocking', refresh: 'force',
        expectedAccountEncryptionMode: 'e2ee', minSettingsVersion: homeSettingsVersion });
      const beforeSettings = settingsReads();
      const operation = await readOrdinaryRequesterSessionAccountOperationContextForHost({ ...input, credentials: rotated });
      const operationSnapshot = operation?.readSnapshot();
      if (!operation || !operationSnapshot) throw new Error('Current ordinary Settings custody was refused.');
      const retained = operationSnapshot.settings.secrets.find(secret => secret.id === 'terminal_current');
      expect(readAccountSettingsSecretValue(retained?.encryptedValue, operationSnapshot)).toBe('synthetic-ready');
      expect(settingsReads()).toBe(beforeSettings);
      operation.withdrawCatalog();
      return;
    }
    const beforeSettings = settingsReads();
    const operation = await readOrdinaryRequesterSessionAccountOperationContextForHost(input);
    if (ordinaryOwner) {
      expect(operation?.credentials.token).toBe(credentials.token);
      expect(operation?.readSnapshot()?.scopeKey).toBe(snapshot.scopeKey);
      expect(operation?.readSnapshot()?.settingsVersion).toBe(homeSettingsVersion);
      expect(operation?.machineAdmission).toMatchObject({ actorAccountId: attribution.accountId, custodianAccountId: attribution.accountId });
      operation?.withdrawCatalog();
    } else expect(operation).toBeNull();
    // The thin attachment path can borrow ready Settings from its exact Home.
    // Missing currentness evidence or a foreign incumbent requires a private snapshot.
    expect(settingsReads() - beforeSettings).toBe(needsPrivateSettings ? 1 : 0);
  });

it.each([
  { signIn: 'restricted_machine', ownerAccountId: 'guest', admitted: false },
  { signIn: 'restricted_machine', ownerAccountId: undefined, admitted: false },
  { signIn: 'restricted_machine', ownerAccountId: 'requester', admitted: true },
  { signIn: 'terminal', ownerAccountId: 'guest', admitted: false },
  { signIn: 'terminal', ownerAccountId: undefined, admitted: true },
] as const)("runs an Agent as the Machine's Account only in its own Session ($signIn, owner $ownerAccountId)",
  async ({ signIn, ownerAccountId, admitted }) => {
    const homeServerIdentityId = 'srv_canonical-owner-home';
    const fixture = await createProjectSessionRuntimeFixture({ serverId: 'owner-profile', serverUrl: 'https://session-home.test',
      homeServerIdentityId, readAdditionalHttpResponse: async url => url.endsWith('/v2/sessions/placed-session')
        // Home shows a Restricted sign-in each Session placed on its Machine as that Session's owner sees it.
        ? { status: 200, data: { session: createSessionRecordFixture({ id: 'placed-session', encryptionMode: 'plain', metadata: '{}',
          dataEncryptionKey: null, share: null, ...(ownerAccountId ? { ownerAccountId } : {}) }) } } : undefined });
    const { attribution, serverHttpBaseUrl } = fixture.bootstrap;
    const { accountId, machineId, installationId, serverId } = attribution;
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId, jti: 'machine-sign-in',
      provenance: { v: 1, kind: signIn, authority: 'account_automation' },
      ...(signIn === 'restricted_machine' ? { restrictedMachine: { v: 1, homeId: homeServerIdentityId, machineId, installationId } } : {}),
    })).toString('base64url')}.signature`;
    await writeStoredCredentialsForServerId(serverId, { token, encryption: null });
    const custody = await captureOrdinaryRequesterSessionAccountCustodyForHost({ happyHomeDir: fixture.directory, serverId,
      serverHttpBaseUrl, sessionId: 'placed-session', machineId, hostHomeServerIdentityId: homeServerIdentityId,
      sessionCustodianAccountId: accountId, credentials: { token, encryption: null }, isCurrent: fixture.isHomeCurrent });
    expect(custody?.attribution ?? null).toEqual(admitted ? attribution : null);
  });
