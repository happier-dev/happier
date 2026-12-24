import { resolveCliAccountScopedPredecessorMaterial } from '@/auth/accountScopedCryptoMaterial';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountSettingsSchema, FeaturesResponseSchema } from '@happier-dev/protocol';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, deriveAccountMachineKeyFromRecoverySecret, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { enrollAccountFromRecoverySecretV1, type AccountPqEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { SavedSecretResourceEnvelopeCensusRecipientV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { openSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { SharedSavedSecretPromoteInputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { deriveSavedSecretImportResourceIdV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { AccountSettingsPersistedObjectSchema } from '@happier-dev/protocol/account/settings/accountSettingsPersistedObject';
import { deriveSettingsSecretsKeySetV1, encryptSecretStringV1 } from '@happier-dev/protocol/crypto/settingsSecretStringsV1';
import { PROFILE_ROWS_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1, sealConnectedAccountCatalogContentV1, openConnectedAccountCatalogContentV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { machinePresetActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import tweetnacl from 'tweetnacl';
import type { StoredCredentials } from '@/persistence';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { openResourceDataKeyEnvelope } from '@/api/encryption/resourceDataKey';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { deriveSettingsSecretsReadKeysForCredentials } from './settingsSecretsKey';
import { createSavedSecretMaterializerFromSnapshotV1 } from './savedSecretCatalog';
import { createInvocationSavedSecretOperationContextV1, type SavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { refreshSavedSecretCatalogForOperation } from "./hydrateSavedSecretCatalog";
import * as savedSecretOperations from './hydrateSavedSecretCatalog';
import * as savedSecretCatalogAdmissions from './savedSecretCatalogRead';
import { createCliPersonalSavedSecretActionExecute } from './personalSavedSecretActionHost';
import * as resourceDataKeys from '@/api/encryption/resourceDataKey';

async function createOwnerRecipientFixture(homeId: string, accountId: string, recoverySecret: Uint8Array) {
  const accountKey = deriveAccountMachineKeyFromRecoverySecret(recoverySecret);
  const publicKey = tweetnacl.box.keyPair.fromSecretKey(accountKey).publicKey;
  accountKey.fill(0);
  const ed25519Pk = encodeBase64(tweetnacl.sign.keyPair.fromSeed(recoverySecret).publicKey, 'base64url');
  let signedXWingRecipient: AccountPqEnrollmentV1 | undefined;
  {
    const facts = { homeId, accountId, ed25519Pk, predecessorInstallations: [] };
    await enrollAccountFromRecoverySecretV1({ ...facts, recoverySecret,
      randomBytes: length => new Uint8Array(length).fill(61),
      credentialIsCurrent: async () => true,
      mutate: async request => {
        if (request.operation === 'prepare_pq_enrollment') return { status: 'ready', ...facts };
        const { mlDsa65Pk, xWingDraft11Pk, incumbentSignature, possessionSignature } = request;
        signedXWingRecipient = { binding: { v: 1, ...facts, mlDsa65Pk, xWingDraft11Pk }, incumbentSignature, possessionSignature };
        return { status: 'enrolled', enrollment: signedXWingRecipient };
      },
    });
    if (!signedXWingRecipient) throw new Error('fixture_missing_enrolled_recipient');
  }
  const recipient = SavedSecretResourceEnvelopeCensusRecipientV1Schema.parse({
    account: { kind: 'account', accountId, firstName: 'Owner', lastName: null, username: null, avatarUrl: null },
    readiness: { status: 'available', contentPublicKey: encodeBase64(publicKey),
      contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(publicKey) },
    envelopeStatus: 'missing', recipientEd25519Pk: ed25519Pk, signedXWingRecipient,
  });
  return {
    recipient,
    census(body: unknown) {
      expect(body).toEqual({ owner: { kind: 'account', accountId } });
      return { status: 200, data: { contentEncryptionMode: 'e2ee', recipients: [recipient] } };
    },
  };
}

// HTTP and credential persistence are process-external boundaries; all import decisions remain real.
vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: Object.assign(actual.default.create(), { get: vi.fn(), post: vi.fn() }) };
});
const persistenceBoundary = vi.hoisted(() => ({ readStoredCredentials: vi.fn() }));
vi.mock('@/persistence', async importOriginal => ({ ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials: persistenceBoundary.readStoredCredentials }));

describe('Saved Secret reads and current writes beside released Settings', () => {
  beforeEach(() => {
    resetActiveAccountSettingsSnapshotForTests();
    vi.mocked(axios.get).mockReset();
    vi.mocked(axios.post).mockReset();
    persistenceBoundary.readStoredCredentials.mockReset();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetActiveAccountSettingsSnapshotForTests();
    vi.unstubAllGlobals();
  });

  /** An Account whose secrets are still where 0.2 kept them; the first was sealed by a key the Account no longer has. */
  async function olderSecretsHome(mode: 'plain' | 'e2ee', options: Readonly<{ refusing?: boolean; settings?: Readonly<Record<string, unknown>>;
    machineAdmission?: SavedSecretOperationContextV1['machineAdmission'] }> = {}) {
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'import-account' })).toString('base64url')}.signature`;
    const recoverySecret = new Uint8Array(32).fill(4);
    const credentials: StoredCredentials = { token, encryption: mode === 'plain' ? null : { type: 'legacy', secret: recoverySecret } };
    const material = resolveCliAccountScopedPredecessorMaterial(credentials);
    const recipient = material?.type === 'legacy' ? await createOwnerRecipientFixture('srv_older_home', 'import-account', material.secret) : null;
    const otherDevice = deriveSettingsSecretsKeySetV1({ type: 'legacy', secret: new Uint8Array(32).fill(90) }).writeKey;
    const older = (id: string, name: string, value: string, key = material && deriveSettingsSecretsKeySetV1(material).writeKey) => ({
      id, name, kind: 'apiKey' as const, createdAt: 1, updatedAt: 2, encryptedValue: { _isSecretValue: true as const,
        ...(key ? { encryptedValue: encryptSecretStringV1(value, key, length => new Uint8Array(length).fill(12)) } : { value }) } });
    const lost = older('lost', 'Key from a lost device', 'made-up-lost', otherDevice);
    let raw: Readonly<Record<string, unknown>> = { secrets: [lost, older('second', 'Second key', 'made-up-second'), older('third', 'Third key', 'made-up-third')], ...options.settings };
    let version = 4;
    const resources: Record<string, unknown>[] = [];
    const promoted: string[] = [];
    const absent = { status: 200, data: { status: 'absent' } };
    const rows = new Map<string, unknown>();
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(FeaturesResponseSchema.parse({
      features: { teams: { enabled: true } }, capabilities: { serverIdentity: { serverIdentityId: 'srv_older_home' } } }))));
    persistenceBoundary.readStoredCredentials.mockResolvedValue(credentials);
    vi.mocked(axios.get).mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode, version: 1, settingsVersion: version,
        signingKeyFingerprint: null, contentKeyFingerprint: material ? convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
          createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }).contentPublicKeyFingerprint) : null, updatedAt: 1,
        recipientEnvelopeReadiness: mode === 'plain' ? { status: 'unavailable', reason: 'plain_account' } : { status: 'available' } } };
      if (path === '/v2/account/settings') return { status: 200, data: { version, content: material
        ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
          kind: 'account_settings', material, payload: raw, randomBytes: length => new Uint8Array(length).fill(11) }) } : { t: 'plain', v: raw } } };
      if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      if (path === PROFILE_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: [], nextCursor: null, complete: true,
        diagnostics: [], referenceGuardRevision: 3, transferControl: { status: 'absent' } } };
      if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return { status: 200, data: { status: 'ready', revision: 3 } };
      if (path === '/v1/artifacts') return { status: 200, data: [] };
      if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: [] } };
      if (path === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources } };
      if (path === '/v1/account/saved-secrets/resources') return { status: 200, data: { resources: resources.map(row => row.entry) } };
      if (rows.has(path)) return { status: 200, data: rows.get(path) };
      return path.startsWith('/v1/account/') ? absent : { status: 404, data: { error: 'not_found' } };
    });
    vi.mocked(axios.post).mockImplementation(async (url, body) => {
      const path = new URL(String(url)).pathname;
      if (path === PRIVATE_LABEL_RECIPIENT_CENSUS_PATH && recipient) return recipient.census(body);
      if (path === machinePresetActionEndpointPathV1('machines.presets.list')) return { status: 200, data: { kind: 'listed', presets: [] } };
      if (path === managedMachineActionEndpointPathV1('machines.managed.list')) return { status: 200, data: { machines: [] } };
      if (path.startsWith('/v1/account/entity-rows/')) {
        rows.set(path, { status: 'present', revision: 1, content: (body as Readonly<{ content: unknown }>).content });
        return { status: 200, data: { status: 'updated', revision: 1, cursor: 1 } };
      }
      if (path === '/v2/account/settings') {
        raw = (body as Readonly<{ content: Readonly<{ v: typeof raw }> }>).content.v;
        return { status: 200, data: { success: true, version: ++version } };
      }
      expect(path).toBe('/v1/account/saved-secrets/resources/promote');
      if (options.refusing) return { status: 503, data: { error: 'temporarily_unavailable' } };
      const input = SharedSavedSecretPromoteInputV1Schema.parse(body);
      expect(input.expectedSettingsVersion).toBe(version);
      raw = AccountSettingsPersistedObjectSchema.parse(input.nextSettings?.t === 'plain' ? input.nextSettings.v
        : openAccountScopedBlobCiphertext({ kind: 'account_settings', material: material!, ciphertext: input.nextSettings!.c })?.value);
      promoted.push(input.displayName);
      const envelope = input.keyEnvelopes?.[0];
      resources.push({ resourceId: input.resourceId, encryptionMode: mode, storedContent: input.storedContent,
        recipientEnvelope: envelope ? { encryptedDataKey: envelope.encryptedDataKey,
          recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint } : null,
        entry: { ref: `happier:shared-secret:v1:${input.resourceId}`, source: 'shared_resource', relationship: 'owner',
          ownerAccountId: 'import-account', name: input.displayName, kind: input.kind, revision: 1, materialStatus: 'ready',
          capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } });
      return { status: 200, data: { resourceId: input.resourceId, settingsVersion: ++version } };
    });
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://older-home.example',
      machineAdmission: options.machineAdmission, isCurrent: async () => true, snapshot: { source: 'network', settings: AccountSettingsSchema.parse(raw), rawSettings: raw, settingsVersion: version,
        loadedAtMs: 1, scopeKey: resolveAccountSettingsScopeKeyForToken(token), settingsSecretsReadKeys: deriveSettingsSecretsReadKeysForCredentials(credentials) } });
    const execute = createCliPersonalSavedSecretActionExecute({ credentials, operationContext,
      home: async () => { throw new Error('A list changes nothing itself'); } });
    return { lost, promoted, readRaw: () => raw, credentials, operationContext,
      list: (context: ActionExecutorContext = { surface: 'cli', authority: 'present_user' }) => execute({ actionId: 'secrets.list', input: {}, context }) };
  }

  const byPerson: ActionExecutorContext = { surface: 'cli', authority: 'present_user' };
  const byAgent: ActionExecutorContext = { surface: 'agent', authority: 'account_automation',
    actionCaller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 } };
  const usesSecond = {
    mcpServersSettingsV1: { v: 1, strictMode: false, bindings: [], servers: [{ id: 'old-server', name: 'old-server', transport: 'stdio',
      stdio: { command: 'server', args: [] }, env: { TOKEN: { t: 'savedSecret', secretId: 'second' } }, createdAt: 1, updatedAt: 1 }] },
    connectedAccountServiceConfigurationsV1: { v: 1, entries: [{ service: { pluginId: 'happier.provider.openai', localId: 'openai' },
      modeId: 'api-key', revision: '1', values: {}, secretRefs: { apiKey: 'second' } }] },
  };
  type OlderSecretsHome = Awaited<ReturnType<typeof olderSecretsHome>>;
  const readers = {
    'MCP servers': async (home: OlderSecretsHome, context: ActionExecutorContext) => {
      const { createCliMcpServerActionExecuteV1 } = await import('@/session/actions/cliActionDeps/createCliMcpServerActionDeps');
      return createCliMcpServerActionExecuteV1({ credentials: home.credentials, serverId: 'older-home', serverHttpBaseUrl: 'https://older-home.example',
        operationContext: home.operationContext, callMachineAction: async () => { throw new Error('A list calls no Machine'); },
      })({ actionId: 'mcp.servers.list', input: {}, context });
    },
    'connected accounts': async (home: OlderSecretsHome) => {
      const { createCliConnectedAccountCatalogStore } = await import('@/settings/connectedAccounts/connectedAccountCatalogStore');
      return createCliConnectedAccountCatalogStore({ credentials: home.credentials, operationContext: home.operationContext }).readCatalog('configurations');
    },
  };

  it.each(Object.keys(readers) as (keyof typeof readers)[])('%s: both a person and an Agent leave the released secrets for the App opening', async reader => {
    const home = await olderSecretsHome('plain', { settings: usesSecond });
    await readers[reader](home, byAgent);
    await readers[reader](home, byPerson);
    expect(home.promoted).toEqual([]);
    expect(home.readRaw().secrets).toHaveLength(3);
  });

  it.each(['plain', 'e2ee'] as const)('never opens a retained personal secret through the ordinary %s operation', async mode => {
    const home = await olderSecretsHome(mode);
    const snapshot = await refreshSavedSecretCatalogForOperation({ expectedScopeKey: resolveAccountSettingsScopeKeyForToken(home.credentials.token),
      operationContext: home.operationContext, references: [{ ref: 'second' }] });
    const materializer = createSavedSecretMaterializerFromSnapshotV1(snapshot);
    expect(materializer.resolve('second')).toEqual({ status: 'missing' });
    expect(home.promoted).toEqual([]);
    expect(home.readRaw().secrets).toHaveLength(3);
  });

  it.each(['plain', 'e2ee'] as const)('selects two new %s secrets in one catalog transaction despite unrelated Settings drift', async mode => {
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'batch-account' })).toString('base64url')}.signature`;
    const credentials: StoredCredentials = { token, encryption: mode === 'plain' ? null : { type: 'legacy', secret: new Uint8Array(32).fill(4) } };
    const material = resolveCliAccountScopedPredecessorMaterial(credentials);
    const ownerRecipient = material?.type === 'legacy' ? await createOwnerRecipientFixture('srv_batch_home', 'batch-account', material.secret) : null;
    const scopeKey = resolveAccountSettingsScopeKeyForToken(token);
    const raw = { preferredLanguage: 'fr', futureSibling: { preserved: true } };
    const context = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://batch-home.example',
      snapshot: { source: 'network', settings: AccountSettingsSchema.parse(raw), rawSettings: raw, settingsVersion: 4,
        loadedAtMs: 1, scopeKey, settingsSecretsReadKeys: deriveSettingsSecretsReadKeysForCredentials(credentials) }, isCurrent: async () => true });
    const preparedSavedSecrets = ['first', 'second'].map(id => ({ id, record: { id, name: id, kind: 'token' as const,
      createdAt: 1, updatedAt: 1, encryptedValue: material ? { _isSecretValue: true as const,
        encryptedValue: encryptSecretStringV1(`${id}-private`, deriveSettingsSecretsKeySetV1(material).writeKey,
          length => new Uint8Array(length).fill(12)) } : { _isSecretValue: true as const, value: `${id}-private` } } }));
    const record = { key: 'configurations' as const, value: { v: 1 as const, entries: [{ service: { pluginId: 'fixture.service', localId: 'api' },
      modeId: 'api_key', revision: 'r1', values: {}, secretRefs: { first: 'first', second: 'second' } }] } };
    const currentContent = sealConnectedAccountCatalogContentV1({ writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }), mode, material,
      record: { key: 'configurations', value: { v: 1, entries: [] } } });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(FeaturesResponseSchema.parse({
      features: { teams: { enabled: true } }, capabilities: { serverIdentity: { serverIdentityId: 'srv_batch_home' } },
    }))));
    vi.mocked(axios.get).mockImplementation(async url => {
      expect(new URL(String(url)).origin).toBe('https://batch-home.example');
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode, version: 1, settingsVersion: 9,
        signingKeyFingerprint: null, contentKeyFingerprint: material ? convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
          createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }).contentPublicKeyFingerprint) : null,
        updatedAt: 1, recipientEnvelopeReadiness: mode === 'plain' ? { status: 'unavailable', reason: 'plain_account' } : { status: 'available' } } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
      if (path === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/configurations`) {
        const snapshot = context.readSnapshot()!;
        await context.replaceAccountSettings({ ...snapshot, settingsVersion: 8,
          settings: AccountSettingsSchema.parse({ ...raw, preferredLanguage: 'de' }), rawSettings: { ...raw, preferredLanguage: 'de' } });
        return { status: 200, data: { status: 'present', revision: 7, content: currentContent } };
      }
      if (path === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources: [] } };
      throw new Error(`Unexpected fixture read ${path}`);
    });
    let observed: ReturnType<typeof SharedSavedSecretPromoteInputV1Schema.parse> | undefined;
    vi.mocked(axios.post).mockImplementation(async (url, body, options) => {
      if (String(url) === `https://batch-home.example${PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH}` && ownerRecipient) {
        expect(options?.headers).toMatchObject({ Authorization: `Bearer ${token}` });
        return ownerRecipient.census(body);
      }
      expect(String(url)).toBe('https://batch-home.example/v1/account/saved-secrets/resources/promote');
      expect(options?.headers).toMatchObject({ 'X-Captured-Action': 'approved-batch' });
      expect(options?.headers).not.toHaveProperty('Authorization');
      observed = SharedSavedSecretPromoteInputV1Schema.parse(body);
      return { status: 200, data: { resourceId: observed.resourceId, settingsVersion: 9 } };
    });
    const result = await savedSecretOperations.promoteSavedSecretsWithConnectedAccountCatalog({ credentials, operationContext: context,
      preparedSavedSecrets, connectedAccountCatalog: { expectedRevision: 7, record },
      authorizeRequest: request => {
        if (request.method !== 'GET') {
          expect(request.path).toBe('/v1/account/saved-secrets/resources/promote');
          expect(SharedSavedSecretPromoteInputV1Schema.safeParse(request.body).success).toBe(true);
        }
        return { 'X-Captured-Action': 'approved-batch' };
      } });
    expect(result).toMatchObject({ status: 'applied', settingsVersion: 9 });
    expect(await savedSecretOperations.promoteSavedSecretsWithConnectedAccountCatalog({ credentials, operationContext: context,
      preparedSavedSecrets, connectedAccountCatalog: { expectedRevision: 7, record }, authorizeRequest: () => null }))
      .toEqual({ status: 'unavailable' });
    const dispatchedPromotions = vi.mocked(axios.post).mock.calls.filter(([url]) => String(url).endsWith('/v1/account/saved-secrets/resources/promote'));
    expect(dispatchedPromotions).toHaveLength(1);
    if (!observed) throw new Error('fixture_missing_atomic_request');
    const ids = preparedSavedSecrets.map(secret => deriveSavedSecretImportResourceIdV1({ accountId: 'batch-account',
      source: { kind: 'personal-saved-secret', secretId: secret.id } }));
    expect(observed.resourceId).toBe(ids[0]);
    expect(observed.additionalSavedSecretResources?.map(resource => resource.resourceId)).toEqual([ids[1]]);
    // Privately prepared credentials are not persisted personal source identities.
    expect(observed.personalSecretPromotions).toBeUndefined();
    const values = await Promise.all([observed, ...(observed.additionalSavedSecretResources ?? [])].map(async created => {
      expect(created.encryptionMode).toBe(mode);
      if (created.encryptionMode === 'plain') return openSavedSecretResourceStoredContentV1({ resourceId: created.resourceId,
        mode: 'plain', storedContent: created.storedContent });
      if (material?.type !== 'legacy') throw new Error('fixture_missing_account_key');
      const envelope = created.keyEnvelopes?.find(candidate => candidate.recipientAccountId === 'batch-account');
      if (!envelope) throw new Error('fixture_missing_owner_envelope');
      {
        expect(readEncryptedDataKeyEnvelopeV1Base64Tag(envelope.encryptedDataKey)).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
      }
      const resourceDataKey = await openResourceDataKeyEnvelope({ credentials, dataEncryptionKey: envelope.encryptedDataKey, purpose: 'saved-secret' });
      if (!resourceDataKey) throw new Error('fixture_unreadable_owner_envelope');
      return openSavedSecretResourceStoredContentV1({ resourceId: created.resourceId, mode: 'e2ee',
        storedContent: created.storedContent, resourceDataKey });
    }));
    expect(values).toMatchObject([{ v: 1, value: 'first-private' }, { v: 1, value: 'second-private' }]);
    expect(observed.nextSettings).toBeNull();
    expect(observed).not.toHaveProperty('expectedSettingsVersion');
    expect(observed.referenceCensus).toEqual({ scope: 'catalogs', accountMode: mode, catalogs: { connectedConfigurations: 7 } });
    const mutation = observed.catalogMutations?.connectedConfigurations;
    expect(mutation).toMatchObject({ expectedRevision: 7, referencedSavedSecretIds: ids.map(id => `happier:shared-secret:v1:${id}`),
      savedSecretRevisions: ids.map(resourceId => ({ resourceId, expectedRevision: 1 })) });
    if (!mutation?.content) throw new Error('fixture_missing_atomic_catalog');
    expect(openConnectedAccountCatalogContentV1({ key: 'configurations', mode, material, content: mutation.content })).toEqual({ status: 'opened',
      record: { ...record, value: { ...record.value, entries: [{ ...record.value.entries[0], secretRefs: {
        first: `happier:shared-secret:v1:${ids[0]}`, second: `happier:shared-secret:v1:${ids[1]}`,
      } }] } } });
    expect(context.readSnapshot()).toMatchObject({ rawSettings: { ...raw, preferredLanguage: 'de' }, settingsVersion: 8 });
  });

  it('retains available resource material without discarding an uncharacterized legacy source', async () => {
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'import-account' })).toString('base64url')}.signature`;
    const scopeKey = resolveAccountSettingsScopeKeyForToken(token);
    const credentials: StoredCredentials = { token, encryption: null };
    const raw = { secrets: [{ id: 'future-material', name: 'Future', kind: 'token', createdAt: 1, updatedAt: 1,
      encryptedValue: { _isSecretValue: true, encryptedValue: { t: 'future-secret-envelope', c: 'opaque' } } }] };
    persistenceBoundary.readStoredCredentials.mockResolvedValue(credentials);
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(FeaturesResponseSchema.parse({
      features: { teams: { enabled: true } }, capabilities: {} }))));
    vi.mocked(axios.get).mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
        settingsVersion: 4, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 4, content: { t: 'plain', v: raw } } };
      if (path === PROFILE_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: [], nextCursor: null,
        complete: true, diagnostics: [], referenceGuardRevision: 3, transferControl: { status: 'absent' } } };
      if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return { status: 200, data: { status: 'ready', revision: 3 } };
      if (path === PROFILE_TRANSFER_ROUTE_V1) return { status: 200, data: { status: 'absent' } };
      if (path === '/v1/artifacts') return { status: 200, data: [] };
      if (path === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources: [{
        resourceId: 'already-ready', encryptionMode: 'plain', recipientEnvelope: null,
        storedContent: { t: 'plain', v: { v: 1, name: 'Current', kind: 'token', value: 'current-private' } },
        entry: { ref: 'happier:shared-secret:v1:already-ready', source: 'shared_resource', relationship: 'owner',
          ownerAccountId: 'import-account', name: 'Current', kind: 'token', revision: 1, materialStatus: 'ready',
          capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
      }] } };
      return { status: 404, data: { error: 'not_found' } };
    });
    setActiveAccountSettingsSnapshot({ source: 'network', settings: AccountSettingsSchema.parse(raw), rawSettings: raw,
      settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey });
    const snapshot = await runWithServerHttpBaseUrl('https://import-home.example', () => refreshSavedSecretCatalogForOperation({
      expectedScopeKey: scopeKey, references: [{ ref: 'happier:shared-secret:v1:already-ready', revision: 1 }] }));
    expect(createSavedSecretMaterializerFromSnapshotV1(snapshot).resolve('happier:shared-secret:v1:already-ready'))
      .toMatchObject({ status: 'ready', value: 'current-private' });
    expect(snapshot.rawSettings).toBe(raw);
    expect(axios.post).not.toHaveBeenCalled();
  });

});
