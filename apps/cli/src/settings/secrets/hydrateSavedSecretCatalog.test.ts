import { isRecord } from '@/plugins/runtime/lifecycle/utils';
import axios from 'axios';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1, deriveSavedSecretOwnerKeyV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import tweetnacl from 'tweetnacl';
import { makeOwnedSavedSecretIdV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { AccountSettingsSchema, AIBackendProfileSchema, ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES, encryptSecretStringV1, FeaturesResponseSchema, formatSavedSecretCatalogReferenceV1, sealEncryptedDataKeyEnvelopeV1, sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol';
import { applyAccountSettingsSavedSecretMutation } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1, computeBrokerEntryDigestV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getActiveAccountSettingsSnapshot,
  resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot,
  subscribeActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createSavedSecretMaterializerFromSnapshotV1 } from './savedSecretCatalog';
import { createInvocationSavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { hydrateSavedSecretCatalog, readSavedSecretMaterializerForOperation } from "@/settings/secrets/savedSecretCatalogRead";
import { refreshSavedSecretCatalogForOperation, refreshSavedSecretCatalogAdmissionForOperation } from "./hydrateSavedSecretCatalog";
import * as savedSecretOperationOwner from './hydrateSavedSecretCatalog';
import { SharedSavedSecretPromoteInputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { emptyMcpServerCatalogV1 } from '@happier-dev/protocol/mcp/servers/serverCatalogV1';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, ProviderConnectionsCatalogV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { sameProviderConnectionsCatalogAuthority } from '@/providers/lifecycle/currentAccountSettingsSnapshot';
import { resolveLaunchProfileSavedSecretEnvironment } from '@/daemon/agentRuntime/resolveForegroundProfileSavedSecretEnvironment';
import { createAccountPluginSecretCustodyRouter } from '@/plugins/runtime/context/accountPluginSecretCustody';

vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: Object.assign(actual.default.create(), { get: vi.fn(), post: vi.fn() }) };
});

const persistenceMocks = vi.hoisted(() => ({
  readStoredCredentials: vi.fn(),
}));
vi.mock('@/persistence', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials: persistenceMocks.readStoredCredentials,
}));

function plainSavedSecretMaterialFixture() {
  const resourceId = 'resource-broker-custody';
  const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
  const name = 'Hosted deploy key';
  const ownerAccountId = 'owner-account';
  const value = 'fixture-inline-key';
  const capabilities = { use: true, rename: true, rotate: true, manageAccess: true, delete: true };
  const entry = {
    v: 1 as const,
    homeId: 'fixture-home',
    brokerId: 'fixture-broker',
    accountId: ownerAccountId,
    entryId: '6a258628-a381-4d55-ab11-c52aa74c2177',
    entryVersion: 1,
    ref: { savedSecret: resourceId, revision: 1 },
    authenticationModeId: BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1,
    destination: null,
    settings: {},
    ownerSigningPublicKey: 'fixture-key',
    sealedSecretDigest: Buffer.alloc(32, 3).toString('base64url'),
  };
  const inline = sealSavedSecretResourceStoredContentV1({
    resourceId, mode: 'plain', content: { v: 1, name, kind: 'token', value },
  });
  const broker = sealSavedSecretResourceStoredContentV1({
    resourceId, mode: 'plain', content: { v: 4, name, kind: 'token', brokerEntry: {
      signedEntry: { entry, signature: 'fixture-signature' },
      entryDigest: computeBrokerEntryDigestV1(entry),
    } },
  });
  const common = { resourceId, encryptionMode: 'plain' as const };
  const catalogEntry = { ownerAccountId, kind: 'token' as const, revision: 1,
    materialStatus: 'ready' as const, relationship: 'owner' as const, capabilities };
  const materialRow = (storedContent: typeof inline) => ({
    ...common, recipientEnvelope: null, entry: { ...catalogEntry, ref, name, source: 'shared_resource' as const },
    storedContent,
  });
  const snapshotRow = (storedContent: typeof inline) => ({ ...common, ...catalogEntry, displayName: name, storedContent });
  return { ref, inline, broker, value, materialRow, snapshotRow };
}

describe('Saved Secret catalog hydration', () => {
  it('captures reference revisions from metadata without acquiring Secret material', async () => {
    const token = 'reference-only-token';
    const scopeKey = resolveAccountSettingsScopeKey({ token: token });
    const snapshot = { source: 'network' as const, settings: AccountSettingsSchema.parse({}), rawSettings: {},
      settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey };
    const context = createInvocationSavedSecretOperationContextV1({ credentials: { token, encryption: null }, snapshot,
      serverHttpBaseUrl: 'https://reference-home.example', isCurrent: async () => true });
    const ref = 'happier:shared-secret:v1:reference-key';
    const entry = { ref, source: 'shared_resource', relationship: 'owner', name: 'Reference key', kind: 'token',
      revision: 7, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } };
    let resources: unknown[] = [entry];
    vi.mocked(axios.get).mockImplementation(async url => {
      expect(url).toBe('https://reference-home.example/v1/account/saved-secrets/resources');
      return { status: 200, data: { resources } };
    });
    expect(await savedSecretOperationOwner.captureSavedSecretReferencesForOperation({ expectedScopeKey: scopeKey,
      references: [ref], operationContext: context })).toEqual({ referencedSavedSecretIds: [ref],
        savedSecretRevisions: [{ resourceId: 'reference-key', expectedRevision: 7 }] });
    expect(context.readSnapshot()?.savedSecretResources).toBeUndefined();
    expect(await savedSecretOperationOwner.captureSavedSecretReferencesForOperation({ expectedScopeKey: scopeKey,
      references: [ref], selectedSecrets: [{ ref, resourceRevision: 6 }], operationContext: context })).toMatchObject({
      savedSecretRevisions: [{ resourceId: 'reference-key', expectedRevision: 6 }],
    });
    for (const unavailable of [[], [{ ...entry, capabilities: { ...entry.capabilities, use: false } }],
      [{ ...entry, materialStatus: 'temporarily_unavailable' }]]) {
      resources = unavailable;
      await expect(savedSecretOperationOwner.captureSavedSecretReferencesForOperation({ expectedScopeKey: scopeKey,
        references: [ref], operationContext: context })).rejects.toMatchObject({ reason: 'reference_unavailable', reference: ref });
    }
  });

  it('retains one captured holder across source observations and in-flight catalog commits', async () => {
    const token = 'captured-source-token';
    const initial = { source: 'network' as const, settings: AccountSettingsSchema.parse({ preferredLanguage: 'en' }), rawSettings: { preferredLanguage: 'en' },
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey({ token: token }),
      promptLibraryCatalog: { status: 'loading' as const } };
    let source: import('@/settings/accountSettings/activeAccountSettingsSnapshot').ActiveAccountSettingsSnapshot | null = initial;
    const context = createInvocationSavedSecretOperationContextV1({ credentials: { token, encryption: null }, snapshot: initial,
      serverHttpBaseUrl: 'https://captured-source.example', isCurrent: async () => true, readSourceSnapshot: () => source });
    expect(await context.commitMcpCatalog({ status: 'ready', authority: 'inactive', revision: 'absent',
      catalog: emptyMcpServerCatalogV1(), diagnostics: [] })).toBe(false);
    expect(context.readSnapshot()?.mcpServerCatalog).toBeUndefined();
    const privateCatalog = { status: 'ready' as const, rows: [], tombstones: [], diagnostics: [] };
    source = { ...initial, loadedAtMs: 2 };
    expect(context.readSnapshot()?.loadedAtMs).toBe(2);
    expect(await context.commitPromptLibraryCatalog({ expectedSettingsVersion: 1, catalog: privateCatalog })).toBe(true);
    source = { ...source, loadedAtMs: 3 };
    expect(context.readSnapshot()?.promptLibraryCatalog).toBe(privateCatalog);
    const refreshed = { ...initial, promptLibraryCatalog: privateCatalog, settingsVersion: 2, loadedAtMs: 4,
      rawSettings: { preferredLanguage: 'fr' }, settings: AccountSettingsSchema.parse({ preferredLanguage: 'fr' }) };
    expect(await context.replaceAccountSettings(refreshed)).toBe(true);
    const profiles = { status: 'ready' as const, authority: 'active' as const, source: 'destination' as const,
      records: [], diagnostics: [], referenceGuardRevision: 1, control: null, controlRevision: 'absent' as const };
    source = { ...source, loadedAtMs: 5, profileCatalog: profiles };
    expect(context.readSnapshot()).toMatchObject({ settingsVersion: 2, rawSettings: refreshed.rawSettings,
      settings: { preferredLanguage: 'fr' }, profileCatalog: profiles, promptLibraryCatalog: privateCatalog });
    // FIN F2: an older same-scope observation is ignored, not a refusal.
    const retained = context.readSnapshot();
    expect(await context.replaceAccountSettings(initial)).toBe(true);
    expect(context.readSnapshot()).toBe(retained);
    const unavailable = { status: 'unavailable' as const, reason: 'forbidden' as const };
    source = { ...source, promptLibraryCatalog: unavailable };
    expect(context.readSnapshot()?.promptLibraryCatalog).toBe(unavailable);
    source = { ...source, settingsVersion: 3, rawSettings: { preferredLanguage: 'de' },
      settings: AccountSettingsSchema.parse({ preferredLanguage: 'de' }) };
    expect(context.readSnapshot()).toMatchObject({ settingsVersion: 3, rawSettings: source.rawSettings,
      settings: { preferredLanguage: 'de' }, promptLibraryCatalog: unavailable });
    const mcpCatalog = { status: 'ready' as const, authority: 'active' as const, revision: 8,
      catalog: emptyMcpServerCatalogV1(), diagnostics: [] };
    const acpCatalog = { status: 'ready' as const, revision: 8, record: { v: 1 as const, definitions: [] } };
    const mcpObservations: unknown[] = [];
    const unsubscribe = context.subscribeAccountSettings(() => mcpObservations.push(context.readSnapshot()?.mcpServerCatalog),
      { facets: ['mcpServerCatalog'] });
    source = { ...source, mcpServerCatalog: mcpCatalog, acpCatalog };
    expect(context.readSnapshot()?.mcpServerCatalog).toBe(mcpCatalog);
    expect(mcpObservations).toEqual([mcpCatalog]);
    expect(await context.commitMcpCatalog({ ...mcpCatalog, revision: 7 })).toBe(false);
    expect(await context.commitAcpCatalog({ catalog: { ...acpCatalog, revision: 7 } })).toBeNull();
    unsubscribe();
    source = { ...source, scopeKey: 'foreign-account' };
    expect(context.readSnapshot()).toBeNull();
    source = initial;
    expect(await context.commitPromptLibraryCatalog({ expectedSettingsVersion: 1, catalog: privateCatalog })).toBe(false);
    expect(context.readSnapshot()).toBeNull();
  });
  const serverFeatures = (teamsEnabled: boolean, credentialResourcesEnabled = false) => FeaturesResponseSchema.parse({
    features: {
      teams: {
        enabled: teamsEnabled,
        credentialResources: { enabled: credentialResourcesEnabled },
      },
    },
    capabilities: {},
  });

  beforeEach(() => {
    resetServerFeaturesClientForTests();
    // Only the network is replaced; feature decoding, admission and cache lifecycle stay real.
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(JSON.stringify(serverFeatures(true)), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    })));
    resetActiveAccountSettingsSnapshotForTests();
    vi.mocked(axios.get).mockReset();
    vi.mocked(axios.post).mockReset();
    persistenceMocks.readStoredCredentials.mockReset();
    persistenceMocks.readStoredCredentials.mockResolvedValue(null);
  });

  afterEach(() => {
    resetActiveAccountSettingsSnapshotForTests();
    resetServerFeaturesClientForTests();
    vi.unstubAllGlobals();
  });

  it('retains exact invocation catalog cleanup across preference and data reobservation and retires late writes', async () => {
    const token = 'connected-invocation-token';
    const scopeKey = resolveAccountSettingsScopeKey({ token: token });
    const snapshot = { source: 'network' as const, settings: AccountSettingsSchema.parse({}), rawSettings: {},
      settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey };
    let current = true;
    const context = createInvocationSavedSecretOperationContextV1({ credentials: { token, encryption: null }, snapshot,
      serverHttpBaseUrl: 'https://connected-home.example', isCurrent: async () => current });
    const catalog = { status: 'ready' as const, revision: 7,
      record: { key: 'configurations' as const, value: { v: 1 as const, entries: [] } },
      cleanup: { status: 'complete' as const } };
    expect(await context.commitConnectedAccountCatalog({ key: 'configurations', catalog })).toBe(true);
    expect(context.readSnapshot()).toMatchObject({ settingsVersion: 4, connectedConfigurationCatalog: catalog });
    expect(await context.replaceAccountSettings({ ...snapshot, settingsVersion: 5 })).toBe(true);
    expect(context.readSnapshot()).toMatchObject({ settingsVersion: 5, connectedConfigurationCatalog: catalog });
    const beforeReobservation = context.readSnapshot();
    const reobserved = { status: 'ready' as const, revision: catalog.revision, record: catalog.record };
    expect(await context.commitConnectedAccountCatalog({ key: 'configurations', catalog: reobserved })).toBe(true);
    expect(context.readSnapshot()).toBe(beforeReobservation);
    const cleanupPending = { status: 'cleanup-pending' as const, reason: 'source-unavailable' as const };
    expect(await context.commitConnectedAccountCatalog({ key: 'configurations', catalog: { ...catalog, cleanup: cleanupPending } })).toBe(true);
    expect(context.readSnapshot()?.connectedConfigurationCatalog).toMatchObject({ cleanup: cleanupPending });
    expect(await context.commitConnectedAccountCatalog({ key: 'configurations', catalog: { ...reobserved, revision: 8 } })).toBe(true);
    expect(context.readSnapshot()?.connectedConfigurationCatalog).not.toHaveProperty('cleanup');
    current = false;
    // A finite catalog read may publish its admitted result. A fresh authority
    // acquisition retires this context before subsequent work can use it.
    expect(await context.commitConnectedAccountCatalog({ key: 'configurations', catalog: { ...catalog, revision: 8 } })).toBe(true);
    expect(await context.isCurrent()).toBe(false);
    expect(await context.commitConnectedAccountCatalog({ key: 'configurations', catalog: { ...catalog, revision: 8 } })).toBe(false);
    expect(context.readSnapshot()).toBeNull();
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('preserves private Provider row authority across cleanup but refuses changed data and retired writes', async () => {
    const token = 'provider-invocation-cleanup-token';
    const admitted = { status: 'ready' as const, revision: 7, catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 };
    const snapshot = { source: 'network' as const, settings: AccountSettingsSchema.parse({}), rawSettings: {},
      settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey({ token: token }),
      providerConnectionsCatalog: admitted };
    let current = true;
    const context = createInvocationSavedSecretOperationContextV1({ credentials: { token, encryption: null }, snapshot,
      serverHttpBaseUrl: 'https://provider-home.example', isCurrent: async () => current });
    const reobserved = { ...admitted, catalog: structuredClone(admitted.catalog) };
    expect(await context.commitProviderConnectionsCatalog({ expectedSettingsVersion: 4, catalog: reobserved })).toBe(true);
    expect(context.readSnapshot()?.providerConnectionsCatalog).toBe(admitted);
    expect(await context.commitProviderConnectionsCatalog({ expectedSettingsVersion: 4,
      catalog: { ...reobserved, cleanup: { status: 'complete' } } })).toBe(true);
    const completed = context.readSnapshot()!;
    expect(completed.providerConnectionsCatalog).toMatchObject({ cleanup: { status: 'complete' } });
    expect(sameProviderConnectionsCatalogAuthority(admitted, completed.providerConnectionsCatalog)).toBe(true);
    expect(completed.settings).toBe(snapshot.settings);
    expect(completed.settingsVersion).toBe(snapshot.settingsVersion);
    expect(getActiveAccountSettingsSnapshot()).toBeNull();

    const changedCatalog = ProviderConnectionsCatalogV1Schema.parse({ ...admitted.catalog,
      connectionTombstones: [{ v: 1, id: 'pc_retired', contributionKey: null, lastDisplayName: 'Removed', deletedAt: 1 }] });
    expect(await context.commitProviderConnectionsCatalog({ expectedSettingsVersion: 4,
      catalog: { ...reobserved, catalog: changedCatalog } })).toBe(true);
    expect(sameProviderConnectionsCatalogAuthority(admitted, context.readSnapshot()?.providerConnectionsCatalog)).toBe(false);
    expect(await context.commitProviderConnectionsCatalog({ expectedSettingsVersion: 4,
      catalog: { ...reobserved, revision: admitted.revision + 1 } })).toBe(true);
    expect(sameProviderConnectionsCatalogAuthority(admitted, context.readSnapshot()?.providerConnectionsCatalog)).toBe(false);
    current = false;
    expect(await context.commitProviderConnectionsCatalog({ expectedSettingsVersion: 4, catalog: reobserved })).toBe(false);
    expect(context.readSnapshot()).toBeNull();
  });

  it.each([
    { mode: 'plain' as const, hasKey: false },
    { mode: 'e2ee' as const, hasKey: true },
    { mode: 'e2ee' as const, hasKey: false },
  ])('refreshes requester $mode material with hasKey=$hasKey without custodian credentials', async ({ mode, hasKey }) => {
    const aliceToken = 'alice-token';
    const bobToken = 'bob-token';
    const alice = { source: 'network' as const, settings: AccountSettingsSchema.parse({}), settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey({ token: aliceToken }) };
    setActiveAccountSettingsSnapshot(alice);
    const activeAlice = getActiveAccountSettingsSnapshot();
    persistenceMocks.readStoredCredentials.mockResolvedValue({ token: aliceToken, encryption: null });
    const machineKey = new Uint8Array(32).fill(7);
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    const resourceDataKey = new Uint8Array(32).fill(11);
    const resourceId = 'requester-resource';
    const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
    const scopeKey = resolveAccountSettingsScopeKey({ token: bobToken });
    const context = createInvocationSavedSecretOperationContextV1({
      credentials: { token: bobToken, encryption: hasKey ? { type: 'dataKey', machineKey, publicKey } : null },
      snapshot: { ...alice, settings: AccountSettingsSchema.parse({}), scopeKey }, serverHttpBaseUrl: 'https://bob-home.example', isCurrent: async () => true,
    });
    const material = {
      resourceId, encryptionMode: mode,
      entry: { ref, source: 'shared_resource', relationship: 'recipient', name: 'Bob token', kind: 'token',
        ownerAccountId: 'bob', revision: 3, materialStatus: 'ready',
        capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
      storedContent: mode === 'plain'
        ? sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
          content: { v: 1, name: 'Bob token', kind: 'token', value: 'bob-private-material' } })
        : sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee', resourceDataKey,
          randomBytes: (length) => new Uint8Array(length).fill(12),
          content: { v: 1, name: 'Bob token', kind: 'token', value: 'bob-private-material' } }),
      recipientEnvelope: mode === 'plain' ? null : {
        encryptedDataKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'saved-secret', suite: 'legacy', dataKey: resourceDataKey, recipientPublicKey: publicKey,
          randomBytes: (length) => new Uint8Array(length).fill(13) })).toString('base64'),
        recipientContentPublicKeyFingerprint: 'bob-content-fingerprint',
      },
    };
    vi.mocked(axios.get).mockImplementation(async url => ({ status: 200, data: {
      resources: String(url).endsWith('/resources') ? [material.entry] : [material],
    } }));
    const refresh = refreshSavedSecretCatalogForOperation({ expectedScopeKey: scopeKey,
      references: [{ ref, revision: 3 }], operationContext: context });
    if (mode === 'e2ee' && !hasKey) {
      await expect(refresh).rejects.toMatchObject({ reason: 'reference_unavailable', reference: ref });
    } else {
      const refreshed = await refresh;
      expect(createSavedSecretMaterializerFromSnapshotV1(refreshed).resolve(ref)).toMatchObject({ status: 'ready', value: 'bob-private-material' });
      expect(context.readSnapshot()).toBe(refreshed);
      expect(await savedSecretOperationOwner.captureSavedSecretReferencesForOperation({ expectedScopeKey: scopeKey,
        references: [ref, ref], operationContext: context })).toEqual({
        referencedSavedSecretIds: [ref], savedSecretRevisions: [{ resourceId, expectedRevision: 3 }],
      });
    }
    expect(getActiveAccountSettingsSnapshot()).toBe(activeAlice);
    expect(persistenceMocks.readStoredCredentials).not.toHaveBeenCalled();
    expect(vi.mocked(axios.get).mock.calls[0]?.[0]).toBe('https://bob-home.example/v1/account/saved-secrets/resources/materials');
    expect(vi.mocked(axios.get).mock.calls[0]?.[1]?.headers).toMatchObject({ Authorization: `Bearer ${bobToken}` });

    if (mode === 'e2ee' && hasKey) {
      const readOperation = () => readSavedSecretMaterializerForOperation({ expectedScopeKey: scopeKey,
        references: [{ ref, revision: 3 }], operationContext: context });
      const open = vi.spyOn(tweetnacl.secretbox, 'open');
      try {
        const { materializer } = await readOperation();
        expect(materializer.resolve(ref)).toMatchObject({ status: 'ready', value: 'bob-private-material' });
        const contentOpens = open.mock.calls.filter(([, , key]) => Buffer.from(key).equals(resourceDataKey)).length;

        vi.mocked(axios.get).mockResolvedValueOnce({ status: 200, data: { resources: [] } });
        await expect(readOperation()).rejects.toMatchObject({ reference: ref, reason: 'reference_forbidden' });
        expect(contentOpens).toBe(1);
      } finally {
        open.mockRestore();
      }
    }
  });

  it('leaves retained requester material unopened and withdraws captured readers after Settings replacement or retirement', async () => {
    const token = 'bob-token';
    const scopeKey = resolveAccountSettingsScopeKey({ token: token });
    let current = true;
    const snapshot = { source: 'network' as const, settings: AccountSettingsSchema.parse({ secrets: [{
      id: 'bob-secret', name: 'Bob', kind: 'token', createdAt: 1, updatedAt: 1,
      encryptedValue: { _isSecretValue: true, value: 'bob-personal' },
    }] }), settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey };
    const context = createInvocationSavedSecretOperationContextV1({ credentials: { token, encryption: null }, snapshot,
      serverHttpBaseUrl: 'https://bob-home.example', isCurrent: async () => current });
    const admitted = await refreshSavedSecretCatalogForOperation({ expectedScopeKey: scopeKey,
      references: [{ ref: 'bob-secret' }], operationContext: context });
    const materializer = createSavedSecretMaterializerFromSnapshotV1(admitted, { isCurrent: () => context.readSnapshot() === admitted });
    expect(materializer.resolve('bob-secret')).toEqual({ status: 'missing' });
    expect(axios.get).not.toHaveBeenCalled();
    expect(persistenceMocks.readStoredCredentials).not.toHaveBeenCalled();
    expect(await context.replaceAccountSettings({ ...snapshot, scopeKey: 'another-account', settingsVersion: 2 })).toBe(false);
    expect(await context.replaceAccountSettings({ ...snapshot, settingsVersion: 2 })).toBe(true);
    expect(materializer.resolve('bob-secret')).toEqual({ status: 'temporarily_unavailable' });
    current = false;
    expect(await context.isCurrent()).toBe(false);
    expect(context.readSnapshot()).toBeNull();
    current = true;
    expect(await context.replaceAccountSettings({ ...snapshot, settingsVersion: 3 })).toBe(false);
  });

  it('retires requester material when admission changes during a catalog response', async () => {
    const token = 'bob-token';
    const scopeKey = resolveAccountSettingsScopeKey({ token: token });
    let current = true;
    const context = createInvocationSavedSecretOperationContextV1({ credentials: { token, encryption: null },
      snapshot: { source: 'network', settings: AccountSettingsSchema.parse({}), settingsVersion: 1,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey },
      serverHttpBaseUrl: 'https://bob-home.example', isCurrent: async () => current });
    vi.mocked(axios.get).mockImplementation(async () => { current = false; return { status: 200, data: { resources: [] } }; });
    await expect(refreshSavedSecretCatalogForOperation({ expectedScopeKey: scopeKey, refreshCatalog: true,
      operationContext: context })).rejects.toThrow('saved_secret_account_lifetime_changed');
    expect(context.readSnapshot()).toBeNull();
    expect(persistenceMocks.readStoredCredentials).not.toHaveBeenCalled();
  });

  it('reports the ended lifetime when saved-secret catalog admission follows retirement of lazy settings', async () => {
    const token = 'bob-token';
    const expectedScopeKey = resolveAccountSettingsScopeKey({ token: token });
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials: { token, encryption: null },
      snapshot: null, serverHttpBaseUrl: 'https://bob-home.example', isCurrent: async () => false,
      loadSettingsSnapshot: async () => ({ source: 'network', settings: AccountSettingsSchema.parse({}), settingsVersion: 1,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: expectedScopeKey }) });
    await operationContext.prepareSettings!();
    expect(await operationContext.isCurrent()).toBe(false);

    await expect(refreshSavedSecretCatalogForOperation({ expectedScopeKey, refreshCatalog: true, operationContext }))
      .rejects.toThrow('saved_secret_account_lifetime_changed');
    expect(persistenceMocks.readStoredCredentials).not.toHaveBeenCalled();
    expect(axios.get).not.toHaveBeenCalled();
  });

  it('uses lazy settings that finish loading while catalog admission awaits currentness', async () => {
    const token = 'bob-token';
    const expectedScopeKey = resolveAccountSettingsScopeKey({ token: token });
    const snapshot = { source: 'network' as const, settings: AccountSettingsSchema.parse({}), settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: expectedScopeKey };
    let settingsPrepared: Promise<void>;
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials: { token, encryption: null },
      snapshot: null, serverHttpBaseUrl: 'https://bob-home.example', loadSettingsSnapshot: async () => snapshot,
      isCurrent: async () => { await settingsPrepared; return true; } });
    settingsPrepared = operationContext.prepareSettings!();

    await expect(refreshSavedSecretCatalogForOperation({ expectedScopeKey, operationContext })).resolves.toMatchObject({
      scopeKey: expectedScopeKey, settingsVersion: 1,
    });
    expect(persistenceMocks.readStoredCredentials).not.toHaveBeenCalled();
    expect(axios.get).not.toHaveBeenCalled();
  });

  it('commits one fully prepared source CAS and row census, preserving outcome uncertainty without replay', async () => {
    const promote = 'promoteSavedSecretResourceForOperation' in savedSecretOperationOwner
      ? savedSecretOperationOwner.promoteSavedSecretResourceForOperation : undefined;
    expect(typeof promote).toBe('function');
    if (typeof promote !== 'function') throw new Error('missing_saved_secret_composite_transport');
    const token = 'account-token';
    const scopeKey = resolveAccountSettingsScopeKey({ token: token });
    setActiveAccountSettingsSnapshot({ source: 'network', settings: AccountSettingsSchema.parse({}), settingsVersion: 4,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey });
    persistenceMocks.readStoredCredentials.mockResolvedValue({ token, encryption: null });
    vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { resources: [] } });
    const input = SharedSavedSecretPromoteInputV1Schema.parse({ resourceId: 'imported', displayName: 'Imported', kind: 'token',
      encryptionMode: 'plain', storedContent: { t: 'plain', v: { v: 1, name: 'Imported', kind: 'token', value: 'private-fixture' } },
      expectedSettingsVersion: 4, nextSettings: { t: 'plain', v: { opaque: { kept: true } } },
      referenceCensus: { accountMode: 'plain', profiles: { referenceGuardRevision: 3, rows: [{ id: 'p', revision: 2 }] } },
      accountGrants: [], teamGrants: [], groupGrants: [], profileMutations: [] });
    vi.mocked(axios.post).mockResolvedValueOnce({ status: 200, data: { resourceId: 'imported', settingsVersion: 5 } });
    await expect(promote({ expectedScopeKey: scopeKey, input })).resolves.toEqual({ status: 'applied', resourceId: 'imported', settingsVersion: 5 });
    expect(vi.mocked(axios.post).mock.calls[0]?.[1]).toEqual(input);
    vi.mocked(axios.post).mockRejectedValueOnce(new Error('response-lost'));
    await expect(promote({ expectedScopeKey: scopeKey, input })).resolves.toMatchObject({ status: 'outcome_unknown' });
    expect(axios.post).toHaveBeenCalledTimes(2);
    vi.mocked(axios.post).mockResolvedValueOnce({ status: 404, data: { error: 'not_found' } });
    await expect(promote({ expectedScopeKey: scopeKey, input })).resolves.toEqual({ status: 'unavailable' });
    expect(axios.post).toHaveBeenCalledTimes(3);
    vi.mocked(axios.post).mockResolvedValueOnce({ status: 403, data: { error: 'forbidden' } });
    await expect(promote({ expectedScopeKey: scopeKey, input })).resolves.toMatchObject({
      status: 'invalid', authorizationFailure: { errorCode: 'forbidden', httpStatus: 403 },
    });
    expect(axios.post).toHaveBeenCalledTimes(4);
    resetActiveAccountSettingsSnapshotForTests();
    await expect(promote({ expectedScopeKey: scopeKey, input })).resolves.toEqual({ status: 'unavailable' });
    expect(axios.post).toHaveBeenCalledTimes(4);
  });

  it('dispatches the composite through its admitted invocation Home without reading or replacing the ambient Account', async () => {
    const token = 'invocation-token';
    const home = { serverId: 'invocation-home', serverApiUrl: 'https://invocation-home.example' };
    setActiveAccountSettingsSnapshot({ source: 'network', settings: AccountSettingsSchema.parse({}), settingsVersion: 8,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey({ token: 'ambient-token' }) });
    const ambient = getActiveAccountSettingsSnapshot();
    let current = true;
    const context = runWithServerHttpBaseUrl(home, () => createInvocationSavedSecretOperationContextV1({
      credentials: { token, encryption: null }, serverHttpBaseUrl: home.serverApiUrl,
      snapshot: { source: 'network', settings: AccountSettingsSchema.parse({}), settingsVersion: 4,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey({ token: token }) },
      isCurrent: async () => current,
    }));
    const scopeKey = context.readSnapshot()!.scopeKey!;
    const input = SharedSavedSecretPromoteInputV1Schema.parse({ resourceId: 'isolated-import', displayName: 'Imported', kind: 'token',
      encryptionMode: 'plain', storedContent: { t: 'plain', v: { v: 1, name: 'Imported', kind: 'token', value: 'private-fixture' } },
      expectedSettingsVersion: 4, nextSettings: { t: 'plain', v: {} },
      referenceCensus: { accountMode: 'plain', profileTransferRevision: 'absent',
        profiles: { referenceGuardRevision: 3, rows: [] } }, profileMutations: [] });
    vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { resources: [] } });
    vi.mocked(axios.post).mockResolvedValue({ status: 200, data: { resourceId: input.resourceId, settingsVersion: 5 } });
    const operation = { expectedScopeKey: scopeKey, input, operationContext: context };
    await expect(savedSecretOperationOwner.promoteSavedSecretResourceForOperation(operation))
      .resolves.toEqual({ status: 'applied', resourceId: input.resourceId, settingsVersion: 5 });
    expect(vi.mocked(axios.post).mock.calls[0]?.[0]).toBe('https://invocation-home.example/v1/account/saved-secrets/resources/promote');
    expect(vi.mocked(axios.post).mock.calls[0]?.[2]?.headers).toMatchObject({ Authorization: `Bearer ${token}` });
    expect(persistenceMocks.readStoredCredentials).not.toHaveBeenCalled();
    expect(getActiveAccountSettingsSnapshot()).toBe(ambient);
    current = false;
    await expect(savedSecretOperationOwner.promoteSavedSecretResourceForOperation(operation)).resolves.toEqual({ status: 'unavailable' });
    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(getActiveAccountSettingsSnapshot()).toBe(ambient);
  });

  it('refuses another Home scope before reading or writing saved secrets', async () => {
    const token = 'invocation-token';
    const expectedScopeKey = resolveAccountSettingsScopeKey({ token: token });
    const home = { serverId: 'invocation-home', serverApiUrl: 'https://invocation-home.example' };
    const isCurrent = vi.fn(async () => true);
    const operationContext = runWithServerHttpBaseUrl(home, () => createInvocationSavedSecretOperationContextV1({
      credentials: { token, encryption: null }, serverHttpBaseUrl: home.serverApiUrl, isCurrent,
      snapshot: { source: 'network', settings: AccountSettingsSchema.parse({}), settingsVersion: 4,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey({ token: token }) },
    }));
    expect(operationContext.readSnapshot()?.scopeKey).not.toBe(expectedScopeKey);
    const input = SharedSavedSecretPromoteInputV1Schema.parse({ resourceId: 'isolated-import', displayName: 'Imported', kind: 'token',
      encryptionMode: 'plain', storedContent: { t: 'plain', v: { v: 1, name: 'Imported', kind: 'token', value: 'private-fixture' } },
      expectedSettingsVersion: 4, nextSettings: { t: 'plain', v: {} },
      referenceCensus: { accountMode: 'plain', profileTransferRevision: 'absent',
        profiles: { referenceGuardRevision: 3, rows: [] } }, profileMutations: [] });
    const scoped = { expectedScopeKey, operationContext };

    await expect(savedSecretOperationOwner.promoteSavedSecretResourceForOperation({ ...scoped, input }))
      .resolves.toEqual({ status: 'unavailable' });
    await expect(refreshSavedSecretCatalogForOperation({ ...scoped, refreshCatalog: true }))
      .rejects.toThrow('saved_secret_account_snapshot_unavailable');
    expect(isCurrent).not.toHaveBeenCalled();
    expect(persistenceMocks.readStoredCredentials).not.toHaveBeenCalled();
    expect(axios.get).not.toHaveBeenCalled();
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('refuses a value-free Broker Saved Secret in the CLI snapshot', () => {
    const { ref, inline, broker, value, snapshotRow } = plainSavedSecretMaterialFixture();
    const snapshot = { source: 'network' as const, settings: AccountSettingsSchema.parse({}), settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], savedSecretCatalogState: 'ready' as const };
    const withInline = createSavedSecretMaterializerFromSnapshotV1({ ...snapshot, savedSecretResources: [snapshotRow(inline)] });
    expect(withInline.resolve(ref)).toMatchObject({ status: 'ready', value });
    const withBroker = createSavedSecretMaterializerFromSnapshotV1({ ...snapshot, savedSecretResources: [snapshotRow(broker)] });
    expect(withBroker.resolve(ref)).toEqual({ status: 'mode_incompatible' });
    expect(withBroker.inspect(ref)).toEqual({ status: 'mode_incompatible' });
  });

  it('refuses a value-free Broker Saved Secret at fresh hydration admission', async () => {
    const { ref, inline, broker, value, materialRow } = plainSavedSecretMaterialFixture();
    const token = 'fixture-account-token';
    const scopeKey = resolveAccountSettingsScopeKey({ token: token });
    setActiveAccountSettingsSnapshot({ source: 'network', settings: AccountSettingsSchema.parse({}), settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey });
    persistenceMocks.readStoredCredentials.mockResolvedValue({ token, encryption: null });
    vi.mocked(axios.get).mockResolvedValueOnce({ status: 200, data: { resources: [materialRow(inline)] } })
      .mockResolvedValueOnce({ status: 200, data: { resources: [materialRow(broker)] } });
    const input = { expectedScopeKey: scopeKey, references: [{ ref, revision: 1 }] };
    const admitted = await refreshSavedSecretCatalogForOperation(input);
    expect(createSavedSecretMaterializerFromSnapshotV1(admitted).resolve(ref)).toMatchObject({ status: 'ready', value });
    await expect(refreshSavedSecretCatalogForOperation(input)).rejects.toMatchObject({
      name: 'SavedSecretOperationAdmissionError', reason: 'reference_mode_incompatible', reference: ref,
    });
  });

  it('carries the value-free Broker Saved Secret refusal through plugin custody', async () => {
    const { ref, inline, broker, value, materialRow } = plainSavedSecretMaterialFixture();
    const token = 'fixture-plugin-account-token';
    const target = { pluginId: 'acme.example', localId: 'token' };
    const { settings } = applyAccountSettingsSavedSecretMutation(AccountSettingsSchema.parse({}), {
      kind: 'bindPluginSecret', target, expectedSecretId: null, expectedSecretUpdatedAt: null, secretId: ref,
    });
    setActiveAccountSettingsSnapshot({ source: 'network', settings: AccountSettingsSchema.parse(settings), settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey({ token: token }) });
    persistenceMocks.readStoredCredentials.mockResolvedValue({ token, encryption: null });
    const custody = createAccountPluginSecretCustodyRouter().resolve({
      pluginId: target.pluginId, declaration: { id: target.localId, custody: 'account' },
    });
    if (!custody?.readSavedSecret) throw new Error('Expected Account Saved Secret custody');
    vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { resources: [materialRow(inline)] } });
    await expect(custody.get(target.localId)).resolves.toMatchObject({ value });
    const signal = new AbortController().signal;
    await expect(custody.readSavedSecret({ ref, resourceRevision: 1, signal })).resolves.toBe(value);
    vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { resources: [materialRow(broker)] } });
    await expect(custody.get(target.localId)).rejects.toMatchObject({
      code: 'plugin_secret_custody_unavailable', details: { materialStatus: 'mode_incompatible' }, retryable: false,
    });
    await expect(custody.readSavedSecret({ ref, resourceRevision: 1, signal })).rejects.toMatchObject({
      code: 'secret_missing', details: { materialStatus: 'mode_incompatible' }, retryable: false,
    });
  });

  it('hydrates material authorized by the Home resource owner', async () => {
    const token = 'account-token';
    const resourceId = 'resource-1';
    const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
    const storedContent = sealSavedSecretResourceStoredContentV1({
      resourceId,
      mode: 'plain',
      content: {
        v: 1,
        name: 'Shared API key',
        kind: 'apiKey',
        value: 'provider-secret',
      },
    });
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: AccountSettingsSchema.parse({}),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey({ token: token }),
    });
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: {
        resources: [{
          resourceId,
          encryptionMode: 'plain',
          entry: {
            ref,
            source: 'shared_resource',
            relationship: 'recipient',
            name: 'Shared API key',
            kind: 'apiKey',
            ownerAccountId: 'owner-account',
            revision: 4,
            materialStatus: 'ready',
            capabilities: {
              use: true,
              rename: false,
              rotate: false,
              manageAccess: false,
              delete: false,
            },
          },
          storedContent,
          recipientEnvelope: null,
        }],
      },
    });

    await hydrateSavedSecretCatalog({ token });

    const snapshot = getActiveAccountSettingsSnapshot();
    if (!snapshot) throw new Error('expected active Account snapshot');
    expect(createSavedSecretMaterializerFromSnapshotV1(snapshot).resolve(ref)).toEqual({
      status: 'ready',
      value: 'provider-secret',
      fingerprint: expect.stringMatching(/^saved-secret-record:v1:/u),
      source: 'shared_resource',
    });
  });

  it.each(['plain', 'e2ee'] as const)('rejects unsigned %s material for an owned ID', async (mode) => {
    const token = 'account-token';
    const secret = new Uint8Array(32).fill(37);
    const credentials = { token, encryption: { type: 'legacy' as const, secret } };
    const ownerKeys = [deriveSavedSecretOwnerKeyV1(deriveAccountContentRootV2(secret))];
    const resourceId = makeOwnedSavedSecretIdV1(ownerKeys[0]!, tweetnacl.randomBytes);
    const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
    const name = 'Owner key';
    const key = new Uint8Array(32).fill(8);
    const content = { v: 1 as const, name, kind: 'token' as const, value: 'fixture' };
    const scopeKey = resolveAccountSettingsScopeKey({ token: token });
    const snapshot = { source: 'network' as const, settings: AccountSettingsSchema.parse({}), settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey };
    const context = createInvocationSavedSecretOperationContextV1({ credentials, snapshot,
      serverHttpBaseUrl: 'https://owner-proof.example', isCurrent: async () => true });
    const entry = { ref, name, kind: 'token', relationship: 'owner', source: 'shared_resource', ownerAccountId: 'owner-account',
      revision: 1, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } };
    const recipientEnvelope = mode === 'plain' ? null : {
      encryptedDataKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'saved-secret', suite: 'legacy', dataKey: key,
        recipientPublicKey: tweetnacl.box.keyPair.fromSecretKey(resolveAccountContentSecretKey(credentials.encryption)).publicKey,
        randomBytes: tweetnacl.randomBytes })).toString('base64'),
      recipientContentPublicKeyFingerprint: 'owner-fingerprint',
    };
    let signed = false;
    let modeUnavailable = false;
    let modeReads = 0;
    vi.mocked(axios.get).mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) {
        modeReads++;
        if (modeUnavailable) throw new Error('mode offline');
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee' }) };
      }
      const common = { resourceId, content, ownerKeys: signed ? ownerKeys : undefined };
      const storedContent = mode === 'plain' ? sealSavedSecretResourceStoredContentV1({ ...common, mode })
        : sealSavedSecretResourceStoredContentV1({ ...common, mode, resourceDataKey: key, randomBytes: tweetnacl.randomBytes });
      return { status: 200, data: { resources: [{ resourceId, entry, encryptionMode: mode, recipientEnvelope, storedContent }] } };
    });
    const read = async () => {
      await hydrateSavedSecretCatalog({ token, operationContext: context, resourceIds: [resourceId] });
      return createSavedSecretMaterializerFromSnapshotV1(context.readSnapshot()!, { operationContext: context }).resolve(ref);
    };
    expect(await read()).toEqual({ status: 'temporarily_unavailable' });
    modeUnavailable = true;
    expect(await read()).toEqual({ status: 'temporarily_unavailable' });
    signed = true;
    expect(await read()).toMatchObject({ status: 'ready', value: 'fixture' });
    expect(modeReads).toBe(mode === 'plain' ? 2 : 0);
  });

  it('preserves an authorized repair status when the server intentionally withholds material', async () => {
    const token = 'account-token';
    const resourceId = 'resource-needs-repair';
    const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: AccountSettingsSchema.parse({}),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey({ token: token }),
    });
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: {
        resources: [{
          resourceId,
          encryptionMode: 'e2ee',
          entry: {
            ref,
            source: 'shared_resource',
            relationship: 'recipient',
            name: 'Shared token',
            kind: 'token',
            ownerAccountId: 'owner-account',
            revision: 7,
            materialStatus: 'update_required',
            capabilities: {
              use: true,
              rename: false,
              rotate: false,
              manageAccess: false,
              delete: false,
            },
          },
          storedContent: null,
          recipientEnvelope: null,
        }],
      },
    });

    await hydrateSavedSecretCatalog({ token });

    const snapshot = getActiveAccountSettingsSnapshot();
    if (!snapshot) throw new Error('expected active Account snapshot');
    expect(createSavedSecretMaterializerFromSnapshotV1(snapshot).resolve(ref)).toEqual({
      status: 'repair_required',
    });
  });

  it('keeps owner and recipient corrupt catalog entries out of material inputs', async () => {
    const token = 'account-token';
    const resourceId = 'resource-healthy';
    const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
    const storedContent = sealSavedSecretResourceStoredContentV1({
      resourceId,
      mode: 'plain',
      content: {
        v: 1,
        name: 'Healthy API key',
        kind: 'apiKey',
        value: 'provider-secret',
      },
    });
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: AccountSettingsSchema.parse({}),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey({ token: token }),
    });
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: {
        resources: [{
          entry: {
            materialStatus: 'resource_corrupt',
            relationship: 'owner',
            repair: {
              kind: 'delete_resource',
              resourceId: 'malformed retained resource id',
              expectedRevision: 9,
            },
          },
        }, {
          entry: {
            materialStatus: 'resource_corrupt',
            relationship: 'recipient',
            repair: null,
          },
        }, {
          resourceId,
          encryptionMode: 'plain',
          entry: {
            ref,
            source: 'shared_resource',
            relationship: 'recipient',
            name: 'Healthy API key',
            kind: 'apiKey',
            ownerAccountId: 'owner-account',
            revision: 4,
            materialStatus: 'ready',
            capabilities: {
              use: true,
              rename: false,
              rotate: false,
              manageAccess: false,
              delete: false,
            },
          },
          storedContent,
          recipientEnvelope: null,
        }],
      },
    });

    const hydrated = await hydrateSavedSecretCatalog({ token });

    expect(hydrated.resources.map((resource) => resource.resourceId)).toEqual([resourceId]);
    const snapshot = getActiveAccountSettingsSnapshot();
    if (!snapshot) throw new Error('expected active Account snapshot');
    expect(createSavedSecretMaterializerFromSnapshotV1(snapshot).resolve(ref)).toMatchObject({
      status: 'ready',
      value: 'provider-secret',
    });
  });

  it.each(['re_link_required', 'resource_encryption_material_unavailable'] as const)('preserves %s for the selected recipient row', async (errorCode) => {
    const token = 'account-token';
    const encryptedResourceId = 'resource-invalid-envelope';
    const plainResourceId = 'resource-healthy';
    const encryptedRef = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: encryptedResourceId });
    const plainRef = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: plainResourceId });
    const accountMachineKey = new Uint8Array(32).fill(7);
    const resourceDataKey = new Uint8Array(32).fill(11);
    // The current Home seals a recipient row to the Account's X-Wing key, from a
    // content root this Machine's retained data-key credential does not hold.
    const kem = await loadXWingDraft11();
    const accountRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(new Uint8Array(32).fill(13)));
    persistenceMocks.readStoredCredentials.mockResolvedValue({
      token,
      encryption: {
        type: 'dataKey',
        machineKey: accountMachineKey,
        publicKey: new Uint8Array(32).fill(8),
      },
    });
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: AccountSettingsSchema.parse({}),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey({ token: token }),
    });
    // The operation read checks the Account's encryption currentness before the materials row.
    const materials = {
      status: 200,
      data: {
        resources: [{
          resourceId: encryptedResourceId,
          encryptionMode: 'e2ee',
          entry: {
            ref: encryptedRef,
            source: 'shared_resource',
            relationship: 'recipient',
            name: 'Unavailable token',
            kind: 'token',
            ownerAccountId: 'owner-account',
            revision: 2,
            materialStatus: 'ready',
            capabilities: {
              use: true,
              rename: false,
              rotate: false,
              manageAccess: false,
              delete: false,
            },
          },
          storedContent: sealSavedSecretResourceStoredContentV1({
            resourceId: encryptedResourceId,
            mode: 'e2ee',
            resourceDataKey,
            randomBytes: (length) => new Uint8Array(length).fill(12),
            content: { v: 1, name: 'Unavailable token', kind: 'token', value: 'must-not-open' },
          }),
          recipientEnvelope: {
            encryptedDataKey: errorCode === 're_link_required'
              ? Buffer.from(sealEncryptedDataKeyEnvelopeV1({
                purpose: 'saved-secret',
                suite: 'other',
                dataKey: resourceDataKey,
                recipientPublicKey: accountRecipient.publicKey,
                kem,
                randomBytes: (length) => new Uint8Array(length).fill(14),
              })).toString('base64')
              : Buffer.alloc(ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES).toString('base64'),
            recipientContentPublicKeyFingerprint: 'content-fingerprint',
          },
        }, {
          resourceId: plainResourceId,
          encryptionMode: 'plain',
          entry: {
            ref: plainRef,
            source: 'shared_resource',
            relationship: 'recipient',
            name: 'Healthy API key',
            kind: 'apiKey',
            ownerAccountId: 'owner-account',
            revision: 3,
            materialStatus: 'ready',
            capabilities: {
              use: true,
              rename: false,
              rotate: false,
              manageAccess: false,
              delete: false,
            },
          },
          storedContent: sealSavedSecretResourceStoredContentV1({
            resourceId: plainResourceId,
            mode: 'plain',
            content: { v: 1, name: 'Healthy API key', kind: 'apiKey', value: 'healthy-value' },
          }),
          recipientEnvelope: null,
        }],
      },
    };
    vi.mocked(axios.get).mockImplementation(async url => String(url).endsWith('/v1/account/encryption/currentness')
      ? { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee' }) }
      : materials);

    await hydrateSavedSecretCatalog({ token });

    const snapshot = getActiveAccountSettingsSnapshot();
    if (!snapshot) throw new Error('expected active Account snapshot');
    const materializer = createSavedSecretMaterializerFromSnapshotV1(snapshot);
    expect(materializer.resolve(plainRef)).toMatchObject({
      status: 'ready',
      value: 'healthy-value',
      source: 'shared_resource',
    });
    await expect(readSavedSecretMaterializerForOperation({
      expectedScopeKey: resolveAccountSettingsScopeKey({ token: token }),
      references: [{ ref: encryptedRef, revision: 2 }],
    })).rejects.toMatchObject({
      reason: 'reference_unavailable',
      failureCause: { phase: 'saved_secret.resource_key_open', errorCode, httpStatus: null },
    });
  });

  it.each([401, 403])('withdraws shared material when the Home refuses the read (%s), keeping its row for a retry', async status => {
    const token = 'account-token';
    const resourceId = 'resource-revoked-during-refresh';
    const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
    const storedContent = sealSavedSecretResourceStoredContentV1({
      resourceId,
      mode: 'plain',
      content: {
        v: 1,
        name: 'Shared API key',
        kind: 'apiKey',
        value: 'stale-provider-secret',
      },
    });
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: AccountSettingsSchema.parse({}),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey({ token: token }),
      savedSecretCatalogState: 'ready',
      savedSecretResources: [{
        resourceId,
        ownerAccountId: 'owner-account',
        displayName: 'Shared API key',
        kind: 'apiKey',
        encryptionMode: 'plain',
        revision: 4,
        storedContent,
        materialStatus: 'ready',
      }],
    });
    vi.mocked(axios.get).mockResolvedValue({ status, data: { error: 'forbidden' } });

    await expect(hydrateSavedSecretCatalog({ token }))
      .rejects.toMatchObject({ response: { status } });

    const snapshot = getActiveAccountSettingsSnapshot();
    if (!snapshot) throw new Error('expected active Account snapshot');
    expect(snapshot.savedSecretCatalogState).toBe('temporarily_unavailable');
    expect(snapshot.savedSecretResources).toHaveLength(1);
    expect(snapshot.savedSecretResources?.[0]?.storedContent).toBeNull();
    expect(createSavedSecretMaterializerFromSnapshotV1(snapshot).resolve(ref)).toEqual({
      status: 'temporarily_unavailable',
    });
  });

  it.each([
    ['the daemon', 'network'], ['the daemon', 'timeout'], ['the daemon', 'restarting Home'],
    ['one person\'s Run', 'network'], ['one person\'s Run', 'restarting Home'],
    // A proxy answers with its own page while the Home behind it restarts.
    ['the daemon', 'proxy page 404'], ['one person\'s Run', 'proxy page 404'], ['the daemon', 'proxy page 403'],
  ] as const)('keeps the key of %s through one failed read between two starts: %s', async (holder, failure) => {
    const token = 'account-token';
    const resourceId = 'resource-home-away';
    const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
    const scopeKey = resolveAccountSettingsScopeKey({ token: token });
    const credentials = { token, encryption: null };
    persistenceMocks.readStoredCredentials.mockResolvedValue(credentials);
    const initial = { source: 'network' as const, settings: AccountSettingsSchema.parse({}), settingsVersion: 1, loadedAtMs: 1,
      settingsSecretsReadKeys: [], scopeKey };
    setActiveAccountSettingsSnapshot(initial);
    const operationContext = holder === 'the daemon' ? undefined : createInvocationSavedSecretOperationContextV1({ credentials,
      snapshot: null, loadSettingsSnapshot: async () => initial, serverHttpBaseUrl: 'https://home.example', isCurrent: async () => true });
    await operationContext?.prepareSettings?.();
    const materials = { status: 200, data: { resources: [{ resourceId, encryptionMode: 'plain', recipientEnvelope: null,
      entry: { ref, source: 'shared_resource', relationship: 'recipient', name: 'Team key', kind: 'apiKey',
        ownerAccountId: 'owner-account', revision: 1, materialStatus: 'ready',
        capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
      storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
        content: { v: 1, name: 'Team key', kind: 'apiKey', value: 'team-value' } }) }] } };
    const start = async () => {
      const snapshot = await refreshSavedSecretCatalogForOperation({ expectedScopeKey: scopeKey, references: [{ ref }],
        ...(operationContext ? { operationContext } : {}) });
      return { snapshot, key: createSavedSecretMaterializerFromSnapshotV1(snapshot, { operationContext }) };
    };
    vi.mocked(axios.get).mockResolvedValue(materials);
    const running = await start();

    if (failure === 'restarting Home') vi.mocked(axios.get).mockResolvedValueOnce({ status: 503, data: 'Service Unavailable' });
    else if (failure === 'proxy page 404' || failure === 'proxy page 403') vi.mocked(axios.get).mockResolvedValueOnce({
      status: failure === 'proxy page 404' ? 404 : 403, data: '<html><body>Not here</body></html>' });
    else vi.mocked(axios.get).mockRejectedValueOnce(Object.assign(new Error(failure), { code: failure === 'timeout' ? 'ECONNABORTED' : 'ECONNREFUSED' }));
    // The start that asked is not admitted on an unanswered question.
    await expect(start()).rejects.not.toMatchObject({ reason: 'reference_forbidden' });
    // What was admitted before keeps its key, and the next start works.
    expect(running.key.resolve(ref)).toMatchObject({ status: 'ready', value: 'team-value' });
    expect((await start()).key.resolve(ref)).toMatchObject({ status: 'ready', value: 'team-value' });
  });

  it.each(['daemon', 'one person\'s operation'] as const)('keeps an admitted encrypted key through overlapping reads of the same Account: %s', async holder => {
    const token = 'account-token';
    const resourceId = 'resource-overlapping';
    const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
    const machineKey = new Uint8Array(32).fill(11);
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    const credentials = { token, encryption: { type: 'dataKey' as const, machineKey, publicKey } };
    persistenceMocks.readStoredCredentials.mockResolvedValue(credentials);
    const rowWithValue = (value: string, revision: number, keySeed: number) => {
      const resourceDataKey = new Uint8Array(32).fill(keySeed);
      return { resourceId, encryptionMode: 'e2ee' as const,
        entry: { ref, source: 'shared_resource' as const, relationship: 'owner' as const, name: 'Team key', kind: 'apiKey' as const,
          ownerAccountId: 'owner-account', revision, materialStatus: 'ready' as const,
          capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
        storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee', resourceDataKey,
          content: { v: 1, name: 'Team key', kind: 'apiKey', value }, randomBytes: length => new Uint8Array(length).fill(3) }),
        recipientEnvelope: { recipientContentPublicKeyFingerprint: 'owner-content-key',
          encryptedDataKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'saved-secret', suite: 'legacy', dataKey: resourceDataKey,
            recipientPublicKey: publicKey, randomBytes: length => new Uint8Array(length).fill(13) })).toString('base64') } };
    };
    const scopeKey = resolveAccountSettingsScopeKey({ token: token });
    const initial = { source: 'network' as const, settings: AccountSettingsSchema.parse({}), settingsVersion: 1, loadedAtMs: 1,
      settingsSecretsReadKeys: [], scopeKey };
    setActiveAccountSettingsSnapshot(initial);
    const operationContext = holder === 'daemon' ? undefined : createInvocationSavedSecretOperationContextV1({ credentials,
      snapshot: initial, serverHttpBaseUrl: 'https://home.example', isCurrent: async () => true });
    const read = (signal?: AbortSignal) => refreshSavedSecretCatalogForOperation({ expectedScopeKey: scopeKey, references: [{ ref }],
      ...(operationContext ? { operationContext } : {}), ...(signal ? { signal } : {}) });
    const value = (snapshot: NonNullable<ReturnType<typeof getActiveAccountSettingsSnapshot>>) =>
      createSavedSecretMaterializerFromSnapshotV1(snapshot, { operationContext }).resolve(ref);
    vi.mocked(axios.get).mockImplementation(async () => ({ status: 200, data: { resources: [rowWithValue('team-value', 1, 7)] } }));
    const admitted = await read();
    expect(value(admitted)).toMatchObject({ status: 'ready', value: 'team-value' });

    // A sibling read of the same key is on its way to the Home, then answers with the same key.
    let answer = (): void => undefined;
    vi.mocked(axios.get).mockImplementation(async () => {
      await new Promise<void>(resolve => { answer = resolve; });
      return { status: 200, data: { resources: [rowWithValue('team-value', 1, 7)] } };
    });
    const siblings = Promise.all([read()]);
    await vi.waitFor(() => expect(axios.get).toHaveBeenCalledTimes(2));
    expect(value(admitted)).toMatchObject({ status: 'ready', value: 'team-value' });
    answer();
    await siblings;
    expect(value(admitted)).toMatchObject({ status: 'ready', value: 'team-value' });

    // A read that also asks who uses the key says more about the row, not another key. The key stays open;
    // a materializer that compares whole rows still asks its operation to read again.
    vi.mocked(axios.get).mockImplementation(async () => {
      const row = rowWithValue('team-value', 1, 7);
      return { status: 200, data: { resources: [{ ...row, entry: { ...row.entry, deploymentReferenceState: 'referenced' } }] } };
    });
    await hydrateSavedSecretCatalog({ token, credentials, includeReferenceCensus: true, ...(operationContext ? { operationContext } : {}) });
    expect(admitted.savedSecretResources?.[0]?.resourceDataKey).toEqual(new Uint8Array(32).fill(7));

    // A sibling that is cancelled observed nothing about the key.
    const cancelled = new AbortController();
    vi.mocked(axios.get).mockImplementation(async () => { cancelled.abort(); throw new DOMException('cancelled', 'AbortError'); });
    await expect(read(cancelled.signal)).rejects.toThrow();
    expect(admitted.savedSecretResources?.[0]?.resourceDataKey).toEqual(new Uint8Array(32).fill(7));

    // Rotation and withdrawal still end what was admitted before.
    vi.mocked(axios.get).mockImplementation(async () => ({ status: 200, data: { resources: [rowWithValue('rotated-value', 2, 8)] } }));
    expect(value(await read())).toMatchObject({ status: 'ready', value: 'rotated-value' });
    expect(value(admitted).status).not.toBe('ready');
    vi.mocked(axios.get).mockImplementation(async () => ({ status: 200, data: { resources: [] } }));
    await expect(read()).rejects.toMatchObject({ reason: 'reference_forbidden' });
  });

  it('withdraws and zeroes an opened resource DEK when the Home refuses the read', async () => {
    const token = 'account-token';
    const resourceDataKey = new Uint8Array(32).fill(19);
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: AccountSettingsSchema.parse({}),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey({ token: token }),
      savedSecretCatalogState: 'ready',
      savedSecretResources: [{
        resourceId: 'resource-e2ee',
        ownerAccountId: 'owner-account',
        displayName: 'Shared API key',
        kind: 'apiKey',
        encryptionMode: 'e2ee',
        revision: 4,
        storedContent: { t: 'encrypted', c: 'AA==' },
        materialStatus: 'ready',
        resourceDataKey,
      }],
    });
    vi.mocked(axios.get).mockResolvedValue({ status: 403, data: { error: 'credential_scope_denied' } });

    await expect(hydrateSavedSecretCatalog({ token }))
      .rejects.toMatchObject({ code: 'credential_scope_denied' });

    const snapshot = getActiveAccountSettingsSnapshot();
    if (!snapshot) throw new Error('expected active Account snapshot');
    expect(snapshot.savedSecretResources?.[0]?.resourceDataKey).toBeUndefined();
    expect([...resourceDataKey]).toEqual(new Array(32).fill(0));
  });

  it('withdraws revoked material at Home refresh and leaves retained Settings untouched when Teams is disabled', async () => {
    const token = 'account-token';
    const settingsKey = new Uint8Array(32).fill(17);
    const resourceDataKey = new Uint8Array(32).fill(23);
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: AccountSettingsSchema.parse({
        secrets: [{
          id: 'personal-secret',
          name: 'Personal token',
          kind: 'token',
          encryptedValue: {
            _isSecretValue: true,
            encryptedValue: encryptSecretStringV1(
              'personal-value',
              settingsKey,
              (length) => new Uint8Array(length).fill(18),
            ),
          },
          createdAt: 1,
          updatedAt: 1,
        }],
      }),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [settingsKey],
      scopeKey: resolveAccountSettingsScopeKey({ token: token }),
      savedSecretCatalogState: 'ready',
      savedSecretResources: [{
        resourceId: 'resource-e2ee',
        ownerAccountId: 'owner-account',
        displayName: 'Shared token',
        kind: 'token',
        encryptionMode: 'e2ee',
        revision: 4,
        storedContent: { t: 'encrypted', c: 'AA==' },
        materialStatus: 'ready',
        resourceDataKey,
      }],
    });

    vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { resources: [] } });
    const hydrated = await hydrateSavedSecretCatalog({
      token,
    });

    expect(hydrated).toEqual({ resources: [], state: 'ready' });
    const snapshot = getActiveAccountSettingsSnapshot();
    if (!snapshot) throw new Error('expected active Account snapshot');
    expect(snapshot.savedSecretCatalogState).toBe('ready');
    expect(snapshot.savedSecretResources).toEqual([]);
    expect([...resourceDataKey]).toEqual(new Array(32).fill(0));
    expect(snapshot.settings.secrets.map(secret => secret.id)).toEqual(['personal-secret']);
    expect(createSavedSecretMaterializerFromSnapshotV1(snapshot).resolve('personal-secret')).toEqual({ status: 'missing' });
  });

  it.each([
    ['revoked', false], ['granted', false], ['rotated', false], ['optional', false],
    ['revoked', true], ['rotated', true],
  ] as const)(
    'admits a persisted Profile through the real current catalog: %s (requester=%s)', async (state, requester) => {
      const token = 'profile-admission-test-token';
      const resourceId = 'profile-admission-resource';
      const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
      const profile = { ...AIBackendProfileSchema.parse({ id: 'profile-admission', name: 'Profile admission',
        envVarRequirements: [{ name: 'PROFILE_SECRET', kind: 'secret', required: state !== 'optional' }] }),
        profileRecordRevision: 1, secretBindings: { PROFILE_SECRET: ref } };
      const resource = (revision: number) => ({ resourceId, ownerAccountId: 'owner-account',
        displayName: 'Admission fixture', kind: 'token' as const, encryptionMode: 'plain' as const,
        revision, materialStatus: 'ready' as const, storedContent: sealSavedSecretResourceStoredContentV1({
          resourceId, mode: 'plain', content: { v: 1, name: 'Admission fixture', kind: 'token', value: `fixture-revision-${revision}` },
        }) });
      setActiveAccountSettingsSnapshot({ source: 'network', settings: AccountSettingsSchema.parse({
        profiles: [profile], secretBindingsByProfileId: { [profile.id]: { PROFILE_SECRET: ref } },
      }), settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
        scopeKey: resolveAccountSettingsScopeKey({ token: token }), savedSecretCatalogState: 'ready', savedSecretResources: [resource(1)] });
      persistenceMocks.readStoredCredentials.mockResolvedValue({ token, encryption: null });
      const current = state === 'revoked' || state === 'optional' ? [] : [resource(state === 'rotated' ? 2 : 1)];
      vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { resources: current.map(row => ({
        resourceId: row.resourceId,
        entry: { ref, source: 'shared_resource', ownerAccountId: row.ownerAccountId, name: row.displayName,
          kind: row.kind, revision: row.revision, materialStatus: row.materialStatus,
          relationship: 'recipient', capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
        encryptionMode: row.encryptionMode, storedContent: row.storedContent, recipientEnvelope: null,
      })) } });
      const snapshot = getActiveAccountSettingsSnapshot()!;
      const operationContext = requester ? createInvocationSavedSecretOperationContextV1({
        credentials: { token, encryption: null }, snapshot,
        serverHttpBaseUrl: 'https://requester-profile.example', isCurrent: async () => true,
      }) : undefined;
      if (requester) {
        setActiveAccountSettingsSnapshot({ ...snapshot, settings: AccountSettingsSchema.parse({}),
          scopeKey: 'unrelated-custodian', savedSecretResources: [] });
      }
      const ambient = getActiveAccountSettingsSnapshot();
      const input = { profile, accountSettings: snapshot.settings, settingsSecretsReadKeys: snapshot.settingsSecretsReadKeys,
        savedSecretResources: snapshot.savedSecretResources, foregroundSatisfiedSecretRequirementNames: [],
        expectedScopeKey: resolveAccountSettingsScopeKey({ token: token }), operationContext, secretSources: undefined };
      const launch = Promise.resolve().then(() => resolveLaunchProfileSavedSecretEnvironment(input));
      if (state === 'revoked') {
        await expect(launch).rejects.toMatchObject({ reason: 'reference_forbidden', requirementName: 'PROFILE_SECRET' });
      } else {
        await expect(launch).resolves.toEqual(state === 'optional' ? {} : { PROFILE_SECRET: `fixture-revision-${state === 'rotated' ? 2 : 1}` });
      }
      // One current authorization read per launch; refusal never creates a Session or retries.
      expect(axios.get).toHaveBeenCalledTimes(1);
      // Material authorization comes from that response, without an unrelated feature request.
      expect(fetch).not.toHaveBeenCalled();
      expect(axios.post).not.toHaveBeenCalled();
      if (requester) {
        expect(vi.mocked(axios.get).mock.calls[0]?.[0]).toBe('https://requester-profile.example/v1/account/saved-secrets/resources/materials');
        expect(persistenceMocks.readStoredCredentials).not.toHaveBeenCalled();
        expect(getActiveAccountSettingsSnapshot()).toBe(ambient);
      }
    },
  );

  it('refreshes shared references at operation admission so a missed invalidation cannot use revoked material', async () => {
    const token = 'account-token';
    const resourceId = 'resource-revoked-without-change-hint';
    const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: AccountSettingsSchema.parse({}),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey({ token: token }),
      savedSecretCatalogState: 'ready',
      savedSecretResources: [{
        resourceId,
        ownerAccountId: 'owner-account',
        displayName: 'Revoked shared key',
        kind: 'apiKey',
        encryptionMode: 'plain',
        revision: 4,
        storedContent: sealSavedSecretResourceStoredContentV1({
          resourceId,
          mode: 'plain',
          content: { v: 1, name: 'Revoked shared key', kind: 'apiKey', value: 'stale-value' },
        }),
        materialStatus: 'ready',
      }],
    });
    persistenceMocks.readStoredCredentials.mockResolvedValue({ token, encryption: null });
    vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { resources: [] } });
    const overlay = {
      v: 1 as const,
      bindings: { API_KEY: { ref, revision: 4 } },
    };

    await expect(refreshSavedSecretCatalogForOperation({
      expectedScopeKey: resolveAccountSettingsScopeKey({ token: token }),
      secretReferenceOverlay: overlay,
    })).rejects.toMatchObject({
      reason: 'reference_forbidden',
      reference: ref,
    });

    expect(axios.get).toHaveBeenCalledTimes(1);
  });

  it('acquires only the selected reference batch at operation admission and keeps unselected material', async () => {
    const token = 'account-token';
    const scopeKey = resolveAccountSettingsScopeKey({ token: token });
    const plainRow = (resourceId: string, revision: number, value: string) => ({
      resourceId, ownerAccountId: 'owner-account', displayName: resourceId, kind: 'apiKey' as const,
      encryptionMode: 'plain' as const, revision, materialStatus: 'ready' as const,
      storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
        content: { v: 1, name: resourceId, kind: 'apiKey', value } }),
    });
    const homeRow = (resourceId: string, revision: number, value: string) => {
      const row = plainRow(resourceId, revision, value);
      return { resourceId, encryptionMode: 'plain', storedContent: row.storedContent, recipientEnvelope: null,
        entry: { ref: formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId }),
          source: 'shared_resource', relationship: 'recipient', name: resourceId, kind: 'apiKey',
          ownerAccountId: 'owner-account', revision, materialStatus: 'ready',
          capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } } };
    };
    setActiveAccountSettingsSnapshot({ source: 'network', settings: AccountSettingsSchema.parse({}), settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey, savedSecretCatalogState: 'ready',
      savedSecretResources: [plainRow('selected-a', 4, 'stale-a'), plainRow('unselected-c', 1, 'kept-c')] });
    persistenceMocks.readStoredCredentials.mockResolvedValue({ token, encryption: null });
    const homeRows = [homeRow('selected-a', 5, 'fresh-a'), homeRow('selected-b', 2, 'fresh-b'), homeRow('unselected-c', 1, 'kept-c'),
      ...Array.from({ length: 5 }, (_, index) => homeRow(`unrelated-${index}`, 1, `unrelated-${index}`))];
    const requested: unknown[] = [];
    vi.mocked(axios.get).mockImplementation(async (_url, config) => {
      const selected = (config?.params as { resourceIds?: readonly string[] } | undefined)?.resourceIds;
      requested.push(selected ?? 'all');
      return { status: 200, data: { resources: selected ? homeRows.filter(row => selected.includes(row.resourceId)) : homeRows } };
    });
    const refA = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: 'selected-a' });
    const refB = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: 'selected-b' });
    const refC = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: 'unselected-c' });

    const snapshot = await refreshSavedSecretCatalogForOperation({ expectedScopeKey: scopeKey,
      secretReferenceOverlay: { v: 1, bindings: { A: { ref: refA, revision: 5 }, B: { ref: refB, revision: 2 } } } });

    expect(requested).toEqual([['selected-a', 'selected-b']]);
    expect(snapshot.savedSecretResources?.map(resource => resource.resourceId).sort())
      .toEqual(['selected-a', 'selected-b', 'unselected-c']);
    const materializer = createSavedSecretMaterializerFromSnapshotV1(snapshot);
    expect(materializer.resolve(refA)).toMatchObject({ status: 'ready', value: 'fresh-a' });
    expect(materializer.resolve(refB)).toMatchObject({ status: 'ready', value: 'fresh-b' });
    expect(materializer.resolve(refC)).toMatchObject({ status: 'ready', value: 'kept-c' });

    // A grant withdrawn since the last read is refused at the next acquisition of that reference.
    homeRows.splice(homeRows.findIndex(row => row.resourceId === 'selected-b'), 1);
    await expect(refreshSavedSecretCatalogForOperation({ expectedScopeKey: scopeKey,
      secretReferenceOverlay: { v: 1, bindings: { B: { ref: refB, revision: 2 } } } })).rejects.toMatchObject({ reference: refB });
    expect(requested.at(-1)).toEqual(['selected-b']);
    const after = getActiveAccountSettingsSnapshot();
    if (!after) throw new Error('expected active Account snapshot');
    expect(createSavedSecretMaterializerFromSnapshotV1(after).resolve(refC)).toMatchObject({ status: 'ready', value: 'kept-c' });
  });

  it('does not contact the shared catalog for a personal-only operation overlay', async () => {
    const token = 'account-token';
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: AccountSettingsSchema.parse({}),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey({ token: token }),
    });
    persistenceMocks.readStoredCredentials.mockResolvedValue({ token, encryption: null });

    await expect(refreshSavedSecretCatalogForOperation({
      expectedScopeKey: resolveAccountSettingsScopeKey({ token: token }),
      secretReferenceOverlay: {
        v: 1,
        bindings: { API_KEY: { ref: 'personal-secret' } },
      },
    })).resolves.toMatchObject({ settingsVersion: 1 });

    expect(axios.get).not.toHaveBeenCalled();
  });

  it('refuses to open a colliding Profile reference before the App retires its Settings source', async () => {
    const token = 'account-token';
    const ref = 'happier:shared-secret:v1:legacy-personal';
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: AccountSettingsSchema.parse({
        secrets: [{
          id: ref, name: 'Legacy personal', kind: 'token', updatedAt: 7,
          createdAt: 1,
          encryptedValue: { _isSecretValue: true, value: 'exact-personal-value' },
        }],
      }),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey({ token: token }),
    });

    const admission = await refreshSavedSecretCatalogAdmissionForOperation({
      expectedScopeKey: resolveAccountSettingsScopeKey({ token: token }),
      references: [{ ref }],
    });
    expect(admission.catalogRead).toBe(false);
    const refreshed = admission.snapshot;
    expect(createSavedSecretMaterializerFromSnapshotV1(refreshed).resolve(ref)).toEqual({ status: 'corrupt' });
    expect(axios.get).not.toHaveBeenCalled();
  });

  it('refuses a shared operation that collides with an extant personal record until rekey', async () => {
    const token = 'account-token';
    const ref = 'happier:shared-secret:v1:legacy-personal';
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: AccountSettingsSchema.parse({
        secrets: [{
          id: ref, name: 'Legacy personal', kind: 'token', updatedAt: 7,
          createdAt: 1,
          encryptedValue: { _isSecretValue: true, value: 'exact-personal-value' },
        }],
      }),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey({ token: token }),
    });

    await expect(refreshSavedSecretCatalogForOperation({
      expectedScopeKey: resolveAccountSettingsScopeKey({ token: token }),
      references: [{ ref, revision: 1 }],
    })).rejects.toMatchObject({
      reason: 'reference_collision_migration_required',
      reference: ref,
    });
    expect(axios.get).not.toHaveBeenCalled();
  });

  it('rejects freshly hydrated shared material whose authenticated content cannot be opened', async () => {
    const token = 'account-token';
    const resourceId = 'resource-corrupt-content';
    const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
    const accountMachineKey = new Uint8Array(32).fill(7);
    const accountPublicKey = tweetnacl.box.keyPair.fromSecretKey(accountMachineKey).publicKey;
    const resourceDataKey = new Uint8Array(32).fill(11);
    const storedContent = sealSavedSecretResourceStoredContentV1({
      resourceId,
      mode: 'e2ee',
      resourceDataKey,
      randomBytes: (length) => new Uint8Array(length).fill(12),
      content: { v: 1, name: 'Corrupt token', kind: 'token', value: 'must-not-open' },
    });
    if (storedContent.t !== 'encrypted') throw new Error('expected encrypted Saved Secret fixture');
    const corruptedBytes = Buffer.from(storedContent.c, 'base64');
    corruptedBytes[corruptedBytes.length - 1] ^= 1;
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: AccountSettingsSchema.parse({}),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey({ token: token }),
    });
    persistenceMocks.readStoredCredentials.mockResolvedValue({
      token,
      encryption: {
        type: 'dataKey',
        machineKey: accountMachineKey,
        publicKey: accountPublicKey,
      },
    });
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: {
        resources: [{
          resourceId,
          encryptionMode: 'e2ee',
          entry: {
            ref,
            source: 'shared_resource',
            relationship: 'recipient',
            name: 'Corrupt token',
            kind: 'token',
            ownerAccountId: 'owner-account',
            revision: 3,
            materialStatus: 'ready',
            capabilities: {
              use: true,
              rename: false,
              rotate: false,
              manageAccess: false,
              delete: false,
            },
          },
          storedContent: { t: 'encrypted', c: corruptedBytes.toString('base64') },
          recipientEnvelope: {
            encryptedDataKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({
              purpose: 'saved-secret',
              suite: 'legacy',
              dataKey: resourceDataKey,
              recipientPublicKey: accountPublicKey,
              randomBytes: (length) => new Uint8Array(length).fill(13),
            })).toString('base64'),
            recipientContentPublicKeyFingerprint: 'content-fingerprint',
          },
        }],
      },
    });

    await expect(refreshSavedSecretCatalogForOperation({
      expectedScopeKey: resolveAccountSettingsScopeKey({ token: token }),
      references: [{ ref, revision: 3 }],
    })).rejects.toMatchObject({
      reason: 'reference_corrupt',
      reference: ref,
    });
  });

  it('rejects freshly hydrated shared material whose authenticated metadata disagrees with its catalog row', async () => {
    const token = 'account-token';
    const resourceId = 'resource-mismatched-content';
    const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: AccountSettingsSchema.parse({}),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey({ token: token }),
    });
    persistenceMocks.readStoredCredentials.mockResolvedValue({ token, encryption: null });
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: {
        resources: [{
          resourceId,
          encryptionMode: 'plain',
          entry: {
            ref,
            source: 'shared_resource',
            relationship: 'recipient',
            name: 'Catalog API key',
            kind: 'apiKey',
            ownerAccountId: 'owner-account',
            revision: 5,
            materialStatus: 'ready',
            capabilities: {
              use: true,
              rename: false,
              rotate: false,
              manageAccess: false,
              delete: false,
            },
          },
          storedContent: sealSavedSecretResourceStoredContentV1({
            resourceId,
            mode: 'plain',
            content: { v: 1, name: 'Different token', kind: 'token', value: 'must-not-open' },
          }),
          recipientEnvelope: null,
        }],
      },
    });

    await expect(refreshSavedSecretCatalogForOperation({
      expectedScopeKey: resolveAccountSettingsScopeKey({ token: token }),
      references: [{ ref, revision: 5 }],
    })).rejects.toMatchObject({
      reason: 'reference_corrupt',
      reference: ref,
    });
  });

  it('admits freshly hydrated shared material whose value is whitespace', async () => {
    const token = 'account-token';
    const resourceId = 'resource-whitespace-value';
    const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: AccountSettingsSchema.parse({}),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey({ token: token }),
    });
    persistenceMocks.readStoredCredentials.mockResolvedValue({ token, encryption: null });
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: {
        resources: [{
          resourceId,
          encryptionMode: 'plain',
          entry: {
            ref,
            source: 'shared_resource',
            relationship: 'recipient',
            name: 'Whitespace token',
            kind: 'token',
            ownerAccountId: 'owner-account',
            revision: 8,
            materialStatus: 'ready',
            capabilities: {
              use: true,
              rename: false,
              rotate: false,
              manageAccess: false,
              delete: false,
            },
          },
          storedContent: sealSavedSecretResourceStoredContentV1({
            resourceId,
            mode: 'plain',
            content: { v: 1, name: 'Whitespace token', kind: 'token', value: ' \t\n ' },
          }),
          recipientEnvelope: null,
        }],
      },
    });

    const refreshed = await refreshSavedSecretCatalogForOperation({
      expectedScopeKey: resolveAccountSettingsScopeKey({ token: token }),
      references: [{ ref, revision: 8 }],
    });

    expect(createSavedSecretMaterializerFromSnapshotV1(refreshed).resolve(ref)).toMatchObject({
      status: 'ready',
      value: ' \t\n ',
    });
  });

  it('admits a current persisted Profile shared reference across unrelated Settings publication without requiring an overlay revision', async () => {
    const token = 'account-token';
    const resourceId = 'resource-profile-current';
    const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
    const storedContent = sealSavedSecretResourceStoredContentV1({
      resourceId,
      mode: 'plain',
      content: {
        v: 1,
        name: 'Current Profile key',
        kind: 'apiKey',
        value: 'current-value',
      },
    });
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: AccountSettingsSchema.parse({}),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey({ token: token }),
    });
    persistenceMocks.readStoredCredentials.mockResolvedValue({ token, encryption: null });
    vi.mocked(axios.get).mockImplementation(async () => {
      const snapshot = getActiveAccountSettingsSnapshot()!;
      setActiveAccountSettingsSnapshot({ ...snapshot, settingsVersion: snapshot.settingsVersion + 1,
        settings: AccountSettingsSchema.parse({ preferredLanguage: 'fr' }), rawSettings: { preferredLanguage: 'fr' } });
      return {
      status: 200,
      data: {
        resources: [{
          resourceId,
          encryptionMode: 'plain',
          entry: {
            ref,
            source: 'shared_resource',
            relationship: 'recipient',
            name: 'Current Profile key',
            kind: 'apiKey',
            ownerAccountId: 'owner-account',
            revision: 9,
            materialStatus: 'ready',
            capabilities: {
              use: true,
              rename: false,
              rotate: false,
              manageAccess: false,
              delete: false,
            },
          },
          storedContent,
          recipientEnvelope: null,
        }],
      },
      };
    });

    const refreshed = await refreshSavedSecretCatalogForOperation({
      expectedScopeKey: resolveAccountSettingsScopeKey({ token: token }),
      references: [{ ref }],
    });

    expect(createSavedSecretMaterializerFromSnapshotV1(refreshed).resolve(ref))
      .toMatchObject({ status: 'ready', value: 'current-value' });
    await expect(resolveLaunchProfileSavedSecretEnvironment({
      profile: { ...AIBackendProfileSchema.parse({ id: 'current-profile', name: 'Current',
        envVarRequirements: [{ name: 'API_KEY', kind: 'secret', required: true }] }), secretBindings: { API_KEY: ref } },
      accountSettings: refreshed.settings, settingsSecretsReadKeys: [], foregroundSatisfiedSecretRequirementNames: [],
      expectedScopeKey: resolveAccountSettingsScopeKey({ token: token }),
      secretSources: undefined,
    })).resolves.toEqual({ API_KEY: 'current-value' });
    expect(axios.get).toHaveBeenCalledTimes(2);
  });

  it('publishes one Account Settings snapshot per refresh, and only when the authorized catalog changed', async () => {
    const token = 'account-token';
    const resourceId = 'resource-published-on-change';
    const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
    const row = {
      resourceId,
      encryptionMode: 'plain' as const,
      entry: {
        ref,
        source: 'shared_resource' as const,
        relationship: 'recipient' as const,
        name: 'Shared API key',
        kind: 'apiKey' as const,
        ownerAccountId: 'owner-account',
        revision: 4,
        materialStatus: 'ready' as const,
        capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false },
      },
      storedContent: sealSavedSecretResourceStoredContentV1({
        resourceId,
        mode: 'plain',
        content: { v: 1, name: 'Shared API key', kind: 'apiKey', value: 'shared-value' },
      }),
      recipientEnvelope: null,
    };
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: AccountSettingsSchema.parse({}),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey({ token: token }),
    });
    persistenceMocks.readStoredCredentials.mockResolvedValue({ token, encryption: null });
    const publications = vi.fn();
    const unsubscribe = subscribeActiveAccountSettingsSnapshot(publications);
    const resolveActive = () => {
      const snapshot = getActiveAccountSettingsSnapshot();
      if (!snapshot) throw new Error('expected active Account snapshot');
      return createSavedSecretMaterializerFromSnapshotV1(snapshot).resolve(ref);
    };
    const unrelatedId = 'unrelated-credential';
    const unrelatedRef = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: unrelatedId });
    const unrelatedRow = {
      ...row, resourceId: unrelatedId, entry: { ...row.entry, ref: unrelatedRef, name: 'Unrelated API key' },
      storedContent: sealSavedSecretResourceStoredContentV1({
        resourceId: unrelatedId, mode: 'plain',
        content: { v: 1, name: 'Unrelated API key', kind: 'apiKey', value: 'unrelated-value' },
      }),
    };
    try {
      vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { resources: [row, unrelatedRow] } });
      await hydrateSavedSecretCatalog({ token });
      expect(publications).toHaveBeenCalledTimes(1);
      expect(resolveActive()).toMatchObject({ status: 'ready', value: 'shared-value' });

      // An AccountChange wake or an operation admission that observes the same
      // authorized catalog must not wake any consumer, nor withdraw the material
      // another operation was admitted with while the Home is being observed.
      vi.mocked(axios.get).mockImplementation(async (_url, config) => {
        expect(resolveActive()).toMatchObject({ status: 'ready', value: 'shared-value' });
        return { status: 200, data: { resources: isRecord(config?.params) && config.params.resourceIds ? [row] : [row, unrelatedRow] } };
      });
      await hydrateSavedSecretCatalog({ token });
      await refreshSavedSecretCatalogForOperation({
        expectedScopeKey: resolveAccountSettingsScopeKey({ token: token }),
        references: [{ ref }],
      });
      expect(axios.get).toHaveBeenCalledTimes(3);
      expect(publications).toHaveBeenCalledTimes(1);
      expect(resolveActive()).toMatchObject({ status: 'ready', value: 'shared-value' });

      // A real revocation is published once.
      vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { resources: [] } });
      await hydrateSavedSecretCatalog({ token, resourceIds: [resourceId] });
      expect(publications).toHaveBeenCalledTimes(2);
      expect(resolveActive().status).not.toBe('ready');
      expect(createSavedSecretMaterializerFromSnapshotV1(getActiveAccountSettingsSnapshot()!).resolve(unrelatedRef))
        .toMatchObject({ status: 'ready', value: 'unrelated-value' });

      // A read the Home did not answer, or answered with something unreadable, says nothing about the key.
      vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { resources: [row] } });
      await hydrateSavedSecretCatalog({ token });
      expect(publications).toHaveBeenCalledTimes(3);
      for (const answer of [{ status: 503, data: {} }, { status: 200, data: { resources: 'malformed' } }]) {
        vi.mocked(axios.get).mockResolvedValue(answer);
        await expect(hydrateSavedSecretCatalog({ token })).rejects.toThrow();
        expect(publications).toHaveBeenCalledTimes(3);
        expect(resolveActive()).toMatchObject({ status: 'ready', value: 'shared-value' });
      }

      // The Home's refusal withdraws and publishes once; repeating it changes nothing.
      vi.mocked(axios.get).mockResolvedValue({ status: 401, data: { error: 'Invalid authentication token' } });
      for (let refusal = 0; refusal < 2; refusal++) {
        await expect(hydrateSavedSecretCatalog({ token })).rejects.toThrow('saved_secret_catalog_http_401');
        expect(publications).toHaveBeenCalledTimes(4);
        expect(resolveActive()).toEqual({ status: 'temporarily_unavailable' });
      }
    } finally {
      unsubscribe();
    }
  });
});
