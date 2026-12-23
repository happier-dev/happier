import { resolveCliAccountScopedPredecessorMaterial } from '@/auth/accountScopedCryptoMaterial';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountSettingsSchema, FeaturesResponseSchema, type AccountSettingsStoredContentEnvelope } from '@happier-dev/protocol';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, deriveAccountMachineKeyFromRecoverySecret, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { enrollAccountFromRecoverySecretV1, type AccountPqEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import {
  ManagedMachinePresetContentV1Schema,
  openManagedMachinePresetRecipientProjectionWithDataKeyV1,
  projectManagedMachinePresetForRecipientV1,
  sealManagedMachinePresetContentV1,
} from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { ManagedMachinePresetV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { ManagedOpaquePresetReadV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { SavedSecretResourceEnvelopeCensusRecipientV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { openSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { SharedSavedSecretPromoteInputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { deriveSavedSecretImportResourceIdV1, readSavedSecretTransferSourceV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { AccountSettingsPersistedObjectSchema } from '@happier-dev/protocol/account/settings/accountSettingsPersistedObject';
import { AccountSettingsV2HistoryMutationRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { deriveSettingsSecretsKeySetV1, encryptSecretStringV1 } from '@happier-dev/protocol/crypto/settingsSecretStringsV1';
import { PROFILE_ROWS_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { ProfileRecordV1Schema, sealProfileRecordContentV1, type ProfileRowV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1, CONNECTED_ACCOUNT_CATALOG_TRANSFERRED_ROOTS_V1,
  sealConnectedAccountCatalogContentV1, openConnectedAccountCatalogContentV1,
  type ConnectedAccountCatalogRecordV1, type ConnectedAccountCatalogRowReadResponseV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, sealPromptLibraryContentV1, openPromptLibraryContentV1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { RegistrySourcesRecordV1Schema } from '@happier-dev/protocol/registries';
import { CONNECTED_PRESENTATION_ROWS_ROUTE_V1, CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { REMOTE_HOST_ROWS_ROUTE_V1, REMOTE_HOST_ACCOUNT_CIPHER_KIND_V1, RemoteHostCatalogRecordV1Schema,
  sealRemoteHostCatalogContentV1, openRemoteHostCatalogContentV1 } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';
import { NOTIFICATION_CHANNELS_ROUTE_V1, NOTIFICATION_CHANNELS_CIPHER_KIND_V1, NotificationChannelCatalogRecordV1Schema,
  sealNotificationChannelCatalogContentV1, openNotificationChannelCatalogContentV1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { machinePresetActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import tweetnacl from 'tweetnacl';
import type { StoredCredentials } from '@/persistence';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { openResourceDataKeyEnvelope, readOwnAccountXWingPublicKey } from '@/api/encryption/resourceDataKey';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { deriveSettingsSecretsReadKeysForCredentials } from './settingsSecretsKey';
import { createSavedSecretMaterializerFromSnapshotV1 } from './savedSecretCatalog';
import { createInvocationSavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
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

function publishUnrelatedAfterCatalogAdmission(when: (
  input: Parameters<typeof savedSecretCatalogAdmissions.readSavedSecretCatalogAdmissionForOperation>[0],
  result: Awaited<ReturnType<typeof savedSecretCatalogAdmissions.readSavedSecretCatalogAdmissionForOperation>>,
) => boolean) {
  const readAdmission = savedSecretCatalogAdmissions.readSavedSecretCatalogAdmissionForOperation;
  let published = false;
  // Only schedule publication between the real producer and its consumer;
  // catalog hydration and every admission decision remain real.
  vi.spyOn(savedSecretCatalogAdmissions, 'readSavedSecretCatalogAdmissionForOperation').mockImplementation(async input => {
    const result = await readAdmission(input);
    if (!published && when(input, result)) {
      if (!input.operationContext) throw new Error('Expected captured import Account custody');
      published = await input.operationContext.commitConnectedAccountCatalog({ key: 'configurations',
        catalog: { status: 'ready', revision: 17, record: { key: 'configurations', value: { v: 1, entries: [] } } } });
    }
    return result;
  });
  return () => published;
}

// HTTP and credential persistence are process-external boundaries; all import decisions remain real.
vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: Object.assign(actual.default.create(), { get: vi.fn(), post: vi.fn() }) };
});
const persistenceBoundary = vi.hoisted(() => ({ readStoredCredentials: vi.fn() }));
vi.mock('@/persistence', async importOriginal => ({ ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials: persistenceBoundary.readStoredCredentials }));

describe('SavedSecret material-demand legacy import', () => {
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

  it.each([['plain', 'chat'], ['e2ee', 'chat'], ['plain', 'nonchat'], ['e2ee', 'nonchat'],
    ['plain', 'bound-personal'], ['e2ee', 'bound-personal'], ['e2ee', 'opaque-e2ee'], ['e2ee', 'opaque-unavailable'], ['plain', 'mixed'], ['e2ee', 'mixed'],
    ['plain', 'mixed-source-drift'], ['e2ee', 'mixed-source-drift'], ['plain', 'unrelated-bound-personal'],
    ['plain', 'after-receipt-catalog']] as const)(
    'promotes original inline Voice in one full source transaction: %s %s', async (mode, origin) => {
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'inline-account' })).toString('base64url')}.signature`;
    const credentials: StoredCredentials = { token, encryption: mode === 'plain' ? null : { type: 'legacy', secret: new Uint8Array(32).fill(4) } };
    const material = resolveCliAccountScopedPredecessorMaterial(credentials);
    const ownerRecipient = material?.type === 'legacy' ? await createOwnerRecipientFixture('srv_inline_home', 'inline-account', material.secret) : null;
    const scopeKey = resolveAccountSettingsScopeKeyForToken(token);
    const encryptedValue = material ? { _isSecretValue: true as const,
      encryptedValue: encryptSecretStringV1('inline-private', deriveSettingsSecretsKeySetV1(material).writeKey,
        length => new Uint8Array(length).fill(12)) } : { _isSecretValue: true as const, value: 'inline-private' };
    const mixed = origin === 'mixed' || origin === 'mixed-source-drift';
    const opaquePreset = origin === 'opaque-e2ee' || origin === 'opaque-unavailable';
    const boundPersonal = origin === 'bound-personal' || origin === 'unrelated-bound-personal' || origin === 'after-receipt-catalog' || opaquePreset;
    const originalSecret = { id: 'custom-eleven-credential', name: 'Personal Eleven credential', kind: 'apiKey' as const,
      createdAt: 7, updatedAt: 9, encryptedValue };
    const neighborRef = 'happier:shared-secret:v1:neighbor-chat';
    const neighborValue = material ? { _isSecretValue: true as const,
      encryptedValue: encryptSecretStringV1('neighbor-private', deriveSettingsSecretsKeySetV1(material).writeKey,
        length => new Uint8Array(length).fill(13)) } : { _isSecretValue: true as const, value: 'neighbor-private' };
    const originalRaw = { preferredLanguage: 'fr', harmlessSibling: { preserved: true },
      ...(boundPersonal ? { secrets: [originalSecret] } : {}), voice: origin === 'chat'
      ? { adapters: { local_conversation: { agent: { openaiCompat: { chatApiKey: encryptedValue } } } } }
      : { providerId: 'realtime_elevenlabs',
        ...(mixed ? { credentialBindings: [{ providerId: 'openai_compat', credentialBindings: { account: { chat_api_key: neighborRef } } }] } : {}),
        ...(boundPersonal ? { credentialBindings: [{ providerId: 'realtime_elevenlabs',
          credentialBindings: { account: { api_key: originalSecret.id } } }] } : {}),
        adapters: { realtime_elevenlabs: { billingMode: 'byo', byo: { apiKey: encryptedValue, agentId: 'kept-agent' } },
          ...(mixed ? { local_conversation: { agent: { openaiCompat: { chatApiKey: neighborValue } } } } : {}) } } };
    const originalSource = readSavedSecretTransferSourceV1(originalRaw);
    const receipt = origin === 'chat' ? originalSource.legacyChatCredential : originalSource.legacyVoiceCredentials?.[0];
    if (receipt?.source.kind !== 'personal-saved-secret') throw new Error('fixture_missing_original_inline_receipt');
    expect(originalSource.secrets).toEqual(boundPersonal ? [originalSecret] : []);
    if (boundPersonal) expect(receipt.source.secretId).toBe(originalSecret.id);
    expect(receipt.encryptedValue).toBe(encryptedValue);
    const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: 'inline-account', source: receipt.source });
    const resourceRef = `happier:shared-secret:v1:${resourceId}`;
    const opaqueFixture = opaquePreset && ownerRecipient ? await (async () => {
      const { recipient } = ownerRecipient;
      const sealPreset = (seed: number) => sealManagedMachinePresetContentV1({ presetId: 'opaque-preset', mode: 'e2ee',
        homeId: 'srv_inline_home', actor: { accountId: 'inline-account', readXWingPublicKey: () => readOwnAccountXWingPublicKey(credentials) },
        content: ManagedMachinePresetContentV1Schema.parse({ v: 1, name: 'Opaque source preset',
          setup: { secretRefs: { v: 1, bindings: { TOKEN: { ref: originalSecret.id } } } } }),
        recipientCensus: [recipient], randomBytes: length => new Uint8Array(length).fill(seed) });
      const source = await sealPreset(61);
      const preset = ManagedMachinePresetV1Schema.parse({ id: 'opaque-preset', homeId: 'srv_inline_home', revision: 2,
        owner: { kind: 'account', accountId: 'inline-account' }, contentEncryptionMode: 'e2ee', content: source.content,
        recipients: origin === 'opaque-unavailable' ? [] : source.recipients });
      // A retained Machine snapshot has its own key, independent of the live preset.
      const retained = await sealPreset(62);
      const projection = projectManagedMachinePresetForRecipientV1({ content: retained.content, recipients: retained.recipients,
        recipientAccountId: 'inline-account' });
      if (projection === null) throw new Error('fixture_missing_opaque_projection');
      const snapshot = ManagedOpaquePresetReadV1Schema.parse({
        machine: { id: 'managed-opaque', homeId: 'srv_inline_home', custodianAccountId: 'inline-account',
          preset: { id: preset.id, revision: preset.revision, contentEncryptionMode: 'e2ee' }, allocation: 'unsubmitted',
          creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 0,
          retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false },
        presetContent: projection,
      });
      return { recipient, source, preset, snapshot };
    })() : null;
    if (opaquePreset && !opaqueFixture) throw new Error('fixture_requires_e2ee_legacy_material');
    const publishedAfterCatalog = origin === 'after-receipt-catalog'
      ? publishUnrelatedAfterCatalogAdmission(input => input.references?.some(reference => reference.ref === resourceRef && reference.revision === 1) === true)
      : undefined;
    let raw: Readonly<Record<string, unknown>> = originalRaw;
    let version = 4;
    const content = (): AccountSettingsStoredContentEnvelope => material ? { t: 'encrypted',
      c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings', material, payload: raw,
        randomBytes: length => new Uint8Array(length).fill(11) }) } : { t: 'plain', v: raw };
    let preparedMaterialAuthorityChecks = 0;
    let unrelatedCatalogPublished = false;
    const context = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://inline-home.example',
      snapshot: { source: 'network', settings: AccountSettingsSchema.parse(raw), rawSettings: raw, settingsVersion: 4,
        loadedAtMs: 1, scopeKey, settingsSecretsReadKeys: deriveSettingsSecretsReadKeysForCredentials(credentials) },
      isCurrent: async (): Promise<boolean> => {
        if (preparedMaterialAuthorityChecks > 0 && --preparedMaterialAuthorityChecks === 0) {
          unrelatedCatalogPublished = true;
          await context.commitConnectedAccountCatalog({ key: 'configurations', catalog: { status: 'ready', revision: 7,
            record: { key: 'configurations', value: { v: 1, entries: [] } } } });
        }
        return true;
      } });
    const resources: unknown[] = [];
    if (mixed) resources.push({ resourceId: 'neighbor-chat', encryptionMode: 'plain', recipientEnvelope: null,
      storedContent: { t: 'plain', v: { v: 1, name: 'Neighbor Chat', kind: 'apiKey', value: 'neighbor-private' } },
      entry: { ref: neighborRef, source: 'shared_resource', relationship: 'owner', ownerAccountId: 'inline-account',
        name: 'Neighbor Chat', kind: 'apiKey', revision: 7, materialStatus: 'ready',
        capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } });
    const applied: ReturnType<typeof SharedSavedSecretPromoteInputV1Schema.parse>[] = [];
    const historyObservedPromotions: number[] = [];
    const unexpectedReads: string[] = [];
    let historySourceChurn = false;
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(FeaturesResponseSchema.parse({
      features: { teams: { enabled: true } }, capabilities: { serverIdentity: { serverIdentityId: 'srv_inline_home' } } }))));
    vi.mocked(axios.get).mockImplementation(async url => {
      expect(new URL(String(url)).origin).toBe('https://inline-home.example');
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode, version: 1, settingsVersion: version,
        signingKeyFingerprint: null, contentKeyFingerprint: material ? convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
          createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }).contentPublicKeyFingerprint) : null,
        updatedAt: 1, recipientEnvelopeReadiness: mode === 'plain' ? { status: 'unavailable', reason: 'plain_account' } : { status: 'available' } } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
      if (path === '/v2/account/settings') return { status: 200, data: { version, content: content() } };
      if (path === '/v2/account/settings/history') {
        historyObservedPromotions.push(applied.length);
        if (origin === 'mixed-source-drift' && !historySourceChurn) {
          raw = { ...raw, preferredLanguage: 'de' }; version++; historySourceChurn = true;
        }
        return { status: 200, data: { snapshots: [] } };
      }
      if (path === PROFILE_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: [], nextCursor: null,
        complete: true, diagnostics: [], referenceGuardRevision: 3, transferControl: { status: 'absent' } } };
      if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return { status: 200, data: { status: 'ready', revision: 3 } };
      if (path === PROFILE_TRANSFER_ROUTE_V1 || path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1 || path === ACP_CATALOG_ROWS_ROUTE_V1
        || path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 || path === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/configurations`
        || path === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes` || path === REMOTE_HOST_ROWS_ROUTE_V1
        || path === NOTIFICATION_CHANNELS_ROUTE_V1 || path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1
        || path === CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1) return { status: 200, data: { status: 'absent' } };
      if (path === `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/registry-sources`) return { status: 200, data: { status: 'absent' } };
      if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: [] } };
      if (path === '/v1/artifacts') return { status: 200, data: [] };
      if (path === '/v1/account/saved-secrets/resources/materials') {
        if (origin === 'unrelated-bound-personal' && !unrelatedCatalogPublished && context.readSnapshot()?.profileCatalog) {
          // Commit admission is the first authority check; preparation then
          // observes Account authority after capturing this resource snapshot.
          preparedMaterialAuthorityChecks = 2;
        }
        return { status: 200, data: { resources } };
      }
      unexpectedReads.push(path); throw new Error(`Unexpected inline fixture read ${path}`);
    });
    let opaqueRecipientCensusRequests = 0;
    let promoteRequests = 0;
    vi.mocked(axios.post).mockImplementation(async (url, body) => {
      const path = new URL(String(url)).pathname;
      if (path === PRIVATE_LABEL_RECIPIENT_CENSUS_PATH && ownerRecipient) return ownerRecipient.census(body);
      if (path === machinePresetActionEndpointPathV1('machines.presets.list')) {
        expect(body).toEqual({ homeId: 'srv_inline_home', includeArchived: true });
        return { status: 200, data: { kind: 'listed', presets: opaqueFixture ? [opaqueFixture.preset] : [] } };
      }
      if (path === '/v1/machines/presets/recipient-census') {
        opaqueRecipientCensusRequests++;
        expect(opaqueFixture).not.toBeNull();
        expect(body).toEqual({ homeId: 'srv_inline_home', presetId: 'opaque-preset',
          owner: { kind: 'account', accountId: 'inline-account' } });
        return { status: 200, data: { kind: 'ready', contentEncryptionMode: 'e2ee', recipients: [opaqueFixture!.recipient] } };
      }
      if (path === managedMachineActionEndpointPathV1('machines.managed.list')) {
        expect(body).toEqual({ homeId: 'srv_inline_home', archived: expect.any(Boolean) });
        return { status: 200, data: { machines: body.archived || !opaqueFixture || origin === 'opaque-unavailable'
          ? [] : [opaqueFixture.snapshot] } };
      }
      expect(String(url)).toBe('https://inline-home.example/v1/account/saved-secrets/resources/promote');
      promoteRequests++;
      if (opaqueFixture) expect(raw.secrets).toEqual([originalSecret]);
      const mutation = SharedSavedSecretPromoteInputV1Schema.parse(body);
      expect(mutation.resourceId).toBe(resourceId);
      if (boundPersonal) expect(mutation.personalSecretPromotions).toEqual([{ personalSecretId: originalSecret.id, resourceId }]);
      else expect(mutation.personalSecretPromotions).toBeUndefined();
      if (opaqueFixture) {
        expect(mutation.referenceCensus).toMatchObject({ opaquePresetReferences: {
          presets: [{ presetId: opaqueFixture.preset.id }],
          snapshots: origin === 'opaque-e2ee' ? [{ managedId: opaqueFixture.snapshot.machine.id, presetId: opaqueFixture.preset.id }] : [],
        } });
        expect(mutation.opaquePresetRewrites?.presets).toHaveLength(1);
        expect(mutation.opaquePresetRewrites?.snapshots).toHaveLength(origin === 'opaque-e2ee' ? 1 : 0);
        const sourceRewrite = mutation.opaquePresetRewrites?.presets[0];
        if (!sourceRewrite) throw new Error('fixture_missing_source_preset_rewrite');
        const openDataKey = (dataEncryptionKey: string) => openResourceDataKeyEnvelope({ credentials, dataEncryptionKey, purpose: 'machine-preset' });
        const projection = projectManagedMachinePresetForRecipientV1({ content: sourceRewrite.replacement.content,
          recipients: sourceRewrite.replacement.recipients, recipientAccountId: 'inline-account' });
        const openedSource = await openManagedMachinePresetRecipientProjectionWithDataKeyV1({
          presetId: opaqueFixture.preset.id, projection, openDataKey });
        expect(openedSource?.setup?.secretRefs?.bindings.TOKEN).toEqual({ ref: resourceRef, revision: 1 });
        const [oldDataKey, freshDataKey] = await Promise.all([
          openDataKey(opaqueFixture.source.recipients[0]!.envelope.encryptedDataKey),
          openDataKey(sourceRewrite.replacement.recipients[0]!.envelope.encryptedDataKey),
        ]);
        if (!oldDataKey || !freshDataKey) throw new Error('fixture_unreadable_preset_envelope');
        expect(freshDataKey).not.toEqual(oldDataKey);
        if (origin === 'opaque-e2ee') {
          const snapshotRewrite = mutation.opaquePresetRewrites?.snapshots[0];
          if (!snapshotRewrite) throw new Error('fixture_missing_snapshot_preset_rewrite');
          expect(snapshotRewrite.expectedContent).toEqual(opaqueFixture.snapshot.presetContent.content);
          expect(snapshotRewrite.expectedRecipientEnvelope).toEqual(opaqueFixture.snapshot.presetContent.recipientEnvelope);
          const openedSnapshot = await openManagedMachinePresetRecipientProjectionWithDataKeyV1({ presetId: opaqueFixture.preset.id,
            projection: { content: snapshotRewrite.replacementContent, recipientEnvelope: snapshotRewrite.expectedRecipientEnvelope },
            openDataKey });
          expect(openedSnapshot?.setup?.secretRefs?.bindings.TOKEN).toEqual({ ref: resourceRef, revision: 1 });
        }
        expect(JSON.stringify(mutation)).not.toContain('inline-private');
      } else if (boundPersonal) {
        expect(mutation.opaquePresetRewrites).toEqual({ presets: [], snapshots: [] });
        expect(mutation.referenceCensus).toMatchObject({ opaquePresetReferences: { presets: [], snapshots: [] } });
      } else expect(mutation.opaquePresetRewrites).toBeUndefined();
      expect(mutation.displayName).toBe(boundPersonal ? originalSecret.name : receipt.displayName);
      expect(mutation.kind).toBe(boundPersonal ? originalSecret.kind : receipt.kind);
      expect(mutation.expectedSettingsVersion).toBe(4);
      expect(mutation.referenceCensus).toMatchObject({ accountMode: mode, profileTransferRevision: 'absent',
        profiles: { referenceGuardRevision: 3, rows: [] }, catalogs: { mcp: 'absent', acp: 'absent', providerConnections: 'absent',
          connectedConfigurations: 'absent', connectedPurposes: 'absent' },
        remoteHosts: { revision: 'absent', resourceRefs: [] }, notificationChannels: { revision: 'absent', resourceRefs: [] } });
      expect(mutation.profileMutations).toEqual([]);
      if (mutation.nextSettings?.t === 'plain') raw = mutation.nextSettings.v;
      else if (mutation.nextSettings?.t === 'encrypted' && material) raw = AccountSettingsPersistedObjectSchema.parse(
        openAccountScopedBlobCiphertext({ kind: 'account_settings', material, ciphertext: mutation.nextSettings.c })?.value);
      else throw new Error('fixture_missing_atomic_settings');
      if (boundPersonal) expect(raw.secrets).toEqual([]);
      else expect(raw).not.toHaveProperty('secrets');
      if (origin === 'chat') expect(raw).toEqual(originalRaw);
      else {
        expect(raw).not.toHaveProperty('voice.adapters.realtime_elevenlabs.byo.apiKey');
        expect(raw).toHaveProperty('voice.adapters.realtime_elevenlabs.byo.agentId', 'kept-agent');
        if (mixed) expect(raw).toHaveProperty('voice.adapters.local_conversation.agent.openaiCompat.chatApiKey', neighborValue);
        expect(raw).toMatchObject({ voiceSettingsV1: { credentialBindings: [{
          contribution: { pluginId: 'happier.voice.elevenlabs', localId: 'realtime-elevenlabs' }, credentialSlotId: 'api_key',
          credentialSource: { kind: 'savedSecret' }, credentialBindings: { account: { api_key: resourceRef } },
        }] } });
        version = 5;
      }
      applied.push(mutation);
      const envelope = mutation.keyEnvelopes?.[0];
      if (mode === 'e2ee') {
        expect(envelope && readEncryptedDataKeyEnvelopeV1Base64Tag(envelope.encryptedDataKey)).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
      }
      resources.push({ resourceId, encryptionMode: mutation.encryptionMode, storedContent: mutation.storedContent,
        recipientEnvelope: envelope ? { encryptedDataKey: envelope.encryptedDataKey,
          recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint } : null,
        entry: { ref: resourceRef, source: 'shared_resource', relationship: 'owner', ownerAccountId: 'inline-account',
          name: mutation.displayName, kind: mutation.kind, revision: 1, materialStatus: 'ready',
          capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } });
      return { status: 200, data: { resourceId, settingsVersion: version } };
    });
    const refresh = () => runWithServerHttpBaseUrl('https://unrelated-home.example', () => refreshSavedSecretCatalogForOperation({
      expectedScopeKey: scopeKey, operationContext: context, refreshCatalog: true }));
    const snapshot = await refresh();
    if (origin === 'opaque-unavailable') {
      expect(opaqueRecipientCensusRequests).toBe(0);
      expect(promoteRequests).toBe(0);
      expect(applied).toHaveLength(0);
      expect(raw).toEqual(originalRaw);
      expect(snapshot.savedSecretLegacyImport).toEqual({ status: 'pending', reason: 'source-unavailable' });
      return;
    }
    if (publishedAfterCatalog) expect(publishedAfterCatalog()).toBe(true);
    expect(unexpectedReads).toEqual([]);
    expect(applied).toHaveLength(1);
    if (origin === 'opaque-e2ee') {
      expect(opaqueRecipientCensusRequests).toBe(1);
      expect(promoteRequests).toBe(1);
    }
    if (origin === 'unrelated-bound-personal') expect(unrelatedCatalogPublished).toBe(true);
    expect(historyObservedPromotions).not.toHaveLength(0);
    expect(historyObservedPromotions.every(count => count === 1)).toBe(true);
    expect(snapshot.savedSecretLegacyImport).toMatchObject({ status: origin === 'mixed-source-drift' ? 'pending' : 'complete' });
    if (origin === 'mixed-source-drift') expect(historySourceChurn).toBe(true);
    expect(snapshot.rawSettings).toMatchObject({ preferredLanguage: 'fr', harmlessSibling: { preserved: true } });
    expect(createSavedSecretMaterializerFromSnapshotV1(snapshot, { isCurrent: () => context.readSnapshot() === snapshot }).resolve(resourceRef))
      .toMatchObject({ status: 'ready', source: 'shared_resource', value: 'inline-private' });
    const repeated = await refresh();
    expect(applied).toHaveLength(1);
    expect(repeated.savedSecretLegacyImport).toMatchObject({ status: origin === 'mixed-source-drift' ? 'pending' : 'complete' });
    if (origin !== 'mixed-source-drift') expect(repeated.rawSettings).toEqual(raw);
  });

  /** An Account whose secrets are still where 0.2 kept them; the first was sealed by a key the Account no longer has. */
  async function olderSecretsHome(mode: 'plain' | 'e2ee', options: Readonly<{ refusing?: boolean }> = {}) {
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
    let raw: Readonly<Record<string, unknown>> = { secrets: [lost, older('second', 'Second key', 'made-up-second'), older('third', 'Third key', 'made-up-third')] };
    let version = 4;
    const resources: Record<string, unknown>[] = [];
    const promoted: string[] = [];
    const absent = { status: 200, data: { status: 'absent' } };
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
      return path.startsWith('/v1/account/') ? absent : { status: 404, data: { error: 'not_found' } };
    });
    vi.mocked(axios.post).mockImplementation(async (url, body) => {
      const path = new URL(String(url)).pathname;
      if (path === PRIVATE_LABEL_RECIPIENT_CENSUS_PATH && recipient) return recipient.census(body);
      if (path === machinePresetActionEndpointPathV1('machines.presets.list')) return { status: 200, data: { kind: 'listed', presets: [] } };
      if (path === managedMachineActionEndpointPathV1('machines.managed.list')) return { status: 200, data: { machines: [] } };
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
      isCurrent: async () => true, snapshot: { source: 'network', settings: AccountSettingsSchema.parse(raw), rawSettings: raw, settingsVersion: version,
        loadedAtMs: 1, scopeKey: resolveAccountSettingsScopeKeyForToken(token), settingsSecretsReadKeys: deriveSettingsSecretsReadKeysForCredentials(credentials) } });
    const execute = createCliPersonalSavedSecretActionExecute({ credentials, operationContext,
      home: async () => { throw new Error('A list changes nothing itself'); } });
    return { lost, promoted, readRaw: () => raw,
      list: (context: ActionExecutorContext = { surface: 'cli', authority: 'present_user' }) => execute({ actionId: 'secrets.list', input: {}, context }) };
  }

  it.each(['plain', 'e2ee'] as const)('lists the secrets an earlier version saved, and names the one it cannot open (%s)', async mode => {
    const home = await olderSecretsHome(mode);
    const listed = await home.list();
    expect(listed).toMatchObject({ secrets: [{ name: 'Second key' }, { name: 'Third key' }],
      older: [{ secretId: 'lost', name: 'Key from a lost device', status: 'unreadable' }] });
    expect(JSON.stringify(listed)).not.toContain('made-up');
    expect(home.readRaw().secrets).toEqual([home.lost]);
    await home.list();
    expect(home.promoted).toEqual(['Second key', 'Third key']);
  });

  it.each([
    { refusing: true, context: { surface: 'cli', authority: 'present_user' } },
    { refusing: false, context: { surface: 'agent', authority: 'account_automation' } },
    { refusing: false, context: { surface: 'mcp' } },
  ] as const)('names the older secrets it leaves in place ($context.surface, refusing: $refusing)', async ({ refusing, context }) => {
    const home = await olderSecretsHome('plain', { refusing });
    await expect(home.list(context)).resolves.toMatchObject({ secrets: [], older: [{ secretId: 'lost', status: 'pending' },
      { secretId: 'second', status: 'pending' }, { secretId: 'third', status: 'pending' }] });
    expect(home.promoted).toEqual([]);
    expect(home.readRaw().secrets).toHaveLength(3);
  });

  it('keeps the old copy and sends nothing when this Machine cannot open the copy it just sealed', async () => {
    const home = await olderSecretsHome('e2ee');
    // No real key state seals for an Account and then fails to open for it, so the failure is placed at that one step.
    vi.spyOn(resourceDataKeys, 'openResourceDataKeyEnvelope').mockResolvedValue(null);
    await expect(home.list()).resolves.toMatchObject({ secrets: [], older: [{}, {}, {}] });
    expect(home.promoted).toEqual([]);
    expect(home.readRaw().secrets).toHaveLength(3);
  });

  it.each([['plain', 'matching', 'chat'], ['e2ee', 'matching', 'chat'], ['plain', 'different-material', 'chat'], ['e2ee', 'different-material', 'chat'],
    ['plain', 'changed-source', 'chat'], ['e2ee', 'changed-source', 'chat'], ['plain', 'use-disabled', 'chat'],
    ['plain', 'source-changed-during-admission', 'chat'], ['e2ee', 'source-changed-during-admission', 'chat'],
    ['plain', 'resource-withdrawn-during-admission', 'chat'], ['e2ee', 'resource-withdrawn-during-admission', 'chat'],
    ['plain', 'matching', 'nonchat'], ['e2ee', 'matching', 'nonchat'],
    ['plain', 'different-material', 'nonchat'], ['e2ee', 'different-material', 'nonchat'],
    ['plain', 'resource-withdrawn-during-admission', 'nonchat'], ['e2ee', 'resource-withdrawn-during-admission', 'nonchat']] as const)(
    'admits original inline Voice with no raw secrets only against matching owned material and source: %s %s %s', async (mode, variant, origin) => {
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'chat-account' })).toString('base64url')}.signature`;
    const credentials: StoredCredentials = { token, encryption: mode === 'plain' ? null : { type: 'legacy', secret: new Uint8Array(32).fill(4) } };
    const material = resolveCliAccountScopedPredecessorMaterial(credentials);
    const scopeKey = resolveAccountSettingsScopeKeyForToken(token);
    const resourceRef = 'happier:shared-secret:v1:existing-chat';
    const secretString = (value: string) => material ? { _isSecretValue: true as const,
      encryptedValue: encryptSecretStringV1(value, deriveSettingsSecretsKeySetV1(material).writeKey,
        length => new Uint8Array(length).fill(12)) } : { _isSecretValue: true as const, value };
    const source = (value: string) => ({ preferredLanguage: 'fr', voice: origin === 'chat' ? {
      credentialBindings: [{ providerId: 'openai_compat', credentialBindings: { account: { chat_api_key: resourceRef } } }],
      adapters: { local_conversation: { agent: { openaiCompat: { chatApiKey: secretString(value) } } } },
    } : {
      credentialBindings: [{ providerId: 'realtime_elevenlabs', credentialBindings: { account: { api_key: resourceRef } } }],
      adapters: { realtime_elevenlabs: { byo: { apiKey: secretString(value), agentId: 'kept-agent' } } },
    } });
    const originalRaw = source('original-chat-private');
    let currentRaw = variant === 'changed-source' ? source('newer-chat-private') : originalRaw;
    let currentVersion = variant === 'changed-source' ? 5 : 4;
    const content = (): AccountSettingsStoredContentEnvelope => material ? { t: 'encrypted',
      c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings', material, payload: currentRaw,
        randomBytes: length => new Uint8Array(length).fill(11) }) } : { t: 'plain', v: currentRaw };
    // This receipt describes the original carrier, not a synthetic personal SavedSecret record.
    const transferSource = readSavedSecretTransferSourceV1(originalRaw);
    expect(transferSource).toMatchObject({ secrets: [], complete: true });
    const receipt = origin === 'chat' ? transferSource.legacyChatCredential : transferSource.legacyVoiceCredentials?.[0];
    expect(receipt).toMatchObject({ source: { kind: 'existing-resource-reference', resourceRef } });
    const context = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://chat-home.example',
      snapshot: { source: 'network', settings: AccountSettingsSchema.parse(originalRaw), rawSettings: originalRaw,
        settingsVersion: 4, loadedAtMs: 1, scopeKey, settingsSecretsReadKeys: deriveSettingsSecretsReadKeysForCredentials(credentials) },
      isCurrent: async () => true });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(FeaturesResponseSchema.parse({
      features: { teams: { enabled: true } }, capabilities: {} }))));
    const unexpectedReads: string[] = [];
    let sourceDriftObserved = false;
    // A ready row with use:false is a defensive inconsistent-metadata input,
    // not the actual Home owned-Resource absence response used below.
    let resourceUse = variant !== 'use-disabled';
    let useWithdrawalObserved = false;
    let materialReads = 0;
    vi.mocked(axios.get).mockImplementation(async url => {
      expect(new URL(String(url)).origin).toBe('https://chat-home.example');
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode, version: 1,
        settingsVersion: currentVersion, signingKeyFingerprint: null, contentKeyFingerprint: material
          ? convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
            createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }).contentPublicKeyFingerprint) : null,
        updatedAt: 1, recipientEnvelopeReadiness: mode === 'plain' ? { status: 'unavailable', reason: 'plain_account' } : { status: 'available' } } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: currentVersion, content: content() } };
      if (path === PROFILE_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: [], nextCursor: null,
        complete: true, diagnostics: [], referenceGuardRevision: 3, transferControl: { status: 'absent' } } };
      if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return { status: 200, data: { status: 'ready', revision: 3 } };
      if (path === PROFILE_TRANSFER_ROUTE_V1 || path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1 || path === ACP_CATALOG_ROWS_ROUTE_V1
        || path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 || path === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/configurations`
        || path === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes` || path === REMOTE_HOST_ROWS_ROUTE_V1
        || path === NOTIFICATION_CHANNELS_ROUTE_V1 || path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1
        || path === CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1) return { status: 200, data: { status: 'absent' } };
      if (path === `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/registry-sources`) return { status: 200, data: { status: 'absent' } };
      if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: [] } };
      if (path === '/v1/artifacts') return { status: 200, data: [] };
      if (path === '/v1/account/saved-secrets/resources/materials') {
        materialReads += 1;
        if (materialReads === 2 && variant === 'source-changed-during-admission') {
          currentRaw = source('newer-chat-private');
          currentVersion = 5;
          sourceDriftObserved = true;
        }
        if (materialReads === 2 && variant === 'resource-withdrawn-during-admission') {
          resourceUse = false;
          useWithdrawalObserved = true;
        }
        return { status: 200, data: { resources: useWithdrawalObserved ? [] : [{
          resourceId: 'existing-chat', encryptionMode: 'plain', recipientEnvelope: null,
          storedContent: { t: 'plain', v: { v: 1, name: 'Voice: openai_compat', kind: 'apiKey',
            value: variant === 'different-material' ? 'different-resource-private' : 'original-chat-private' } },
          entry: { ref: resourceRef, source: 'shared_resource', relationship: 'owner', ownerAccountId: 'chat-account',
            name: 'Voice: openai_compat', kind: 'apiKey', revision: 7, materialStatus: 'ready',
            capabilities: { use: resourceUse, rename: true, rotate: true, manageAccess: true, delete: true } },
        }] } };
      }
      unexpectedReads.push(path);
      throw new Error(`Unexpected Chat fixture read ${path}`);
    });
    vi.mocked(axios.post).mockImplementation(async url => { throw new Error(`Unexpected Chat fixture write ${new URL(String(url)).pathname}`); });
    const admission = runWithServerHttpBaseUrl('https://unrelated-home.example', () => refreshSavedSecretCatalogForOperation({
      expectedScopeKey: scopeKey, operationContext: context, refreshCatalog: true,
      ...(variant === 'resource-withdrawn-during-admission' ? {} : { references: [{ ref: resourceRef, revision: 7 }] }) }));
    if (variant === 'use-disabled') {
      await expect(admission).rejects.toMatchObject({ reason: 'reference_forbidden', reference: resourceRef });
      expect(context.readSnapshot()?.savedSecretLegacyImport).toMatchObject({ status: 'pending' });
      expect(context.readSnapshot()?.rawSettings).toEqual(originalRaw);
      expect(unexpectedReads).toEqual([]);
      expect(axios.post).not.toHaveBeenCalled();
      return;
    }
    const snapshot = await admission;
    expect(unexpectedReads).toEqual([]);
    if (variant === 'source-changed-during-admission') expect(sourceDriftObserved).toBe(true);
    if (variant === 'resource-withdrawn-during-admission') expect(useWithdrawalObserved).toBe(true);
    if (variant === 'matching') expect(snapshot.savedSecretLegacyImport).toEqual({ status: 'complete' });
    else expect(snapshot.savedSecretLegacyImport).toMatchObject({ status: 'pending' });
    if (variant !== 'changed-source' && variant !== 'source-changed-during-admission') {
      expect(snapshot.rawSettings).toEqual(originalRaw);
      expect(snapshot.settingsVersion).toBe(4);
    }
    expect(snapshot.rawSettings).not.toHaveProperty('secrets');
    const resolved = createSavedSecretMaterializerFromSnapshotV1(snapshot, { isCurrent: () => context.readSnapshot() === snapshot }).resolve(resourceRef);
    expect(resolved).toMatchObject(useWithdrawalObserved ? { status: 'forbidden' }
      : { status: 'ready', source: 'shared_resource', value: variant === 'different-material'
        ? 'different-resource-private' : 'original-chat-private' });
    if (useWithdrawalObserved) {
      await expect(savedSecretOperations.readSavedSecretCatalogForOperation({ expectedScopeKey: scopeKey,
        operationContext: context, references: [{ ref: resourceRef, revision: 7 }], refreshCatalog: true }))
        .rejects.toMatchObject({ reason: 'reference_forbidden', reference: resourceRef });
    }
    expect(axios.post).not.toHaveBeenCalled();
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
    expect(Reflect.get(snapshot, 'savedSecretLegacyImport')).toMatchObject({ status: 'pending', reason: 'source-uncharacterized' });
    expect(axios.post).not.toHaveBeenCalled();
  });

  it.each([['plain', false, 'ambient'], ['e2ee', false, 'ambient'], ['plain', true, 'ambient'], ['e2ee', true, 'ambient'],
    ['plain', false, 'invocation'], ['e2ee', false, 'invocation'], ['plain', false, 'invocation-native-artifact'],
    ['plain', false, 'invocation-native-artifact-projection'],
    ['plain', false, 'invocation-missing-native-artifact'],
    ['plain', false, 'invocation-colliding-personal-id'], ['e2ee', false, 'invocation-colliding-personal-id'],
    ['plain', false, 'invocation-pinned-source'], ['plain', false, 'invocation-pinned-resource-withdrawal'],
    ['plain', false, 'invocation-after-history-catalog'], ['plain', false, 'invocation-after-final-catalog'],
    ['plain', false, 'invocation-history-retry'], ['e2ee', false, 'invocation-history-retry'],
    ['plain', false, 'invocation-active-connected'], ['e2ee', false, 'invocation-active-connected'],
    ['plain', false, 'invocation-invalid-active-connected'],
    ['plain', false, 'invocation-active-reference-catalogs'], ['e2ee', false, 'invocation-active-reference-catalogs'],
    ['plain', false, 'invocation-active-registry'], ['e2ee', false, 'invocation-active-registry'],
    ['plain', false, 'invocation-deleted-reference-catalogs'], ['e2ee', false, 'invocation-deleted-reference-catalogs'],
    ['plain', false, 'invocation-partial-notification'], ['e2ee', false, 'invocation-partial-notification'],
    ['plain', false, 'invocation-partial-remote-host'], ['e2ee', false, 'invocation-partial-remote-host'],
    ['plain', false, 'invocation-inference-history-retry'], ['e2ee', false, 'invocation-inference-history-retry']] as const)(
    'imports at the public refresh boundary using genuine %s content with retained future source %s in %s custody and never replays committed material', async (mode, retainFuture, custody) => {
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'import-account' })).toString('base64url')}.signature`;
    const secret = new Uint8Array(32).fill(4);
    const credentials: StoredCredentials = mode === 'e2ee'
      ? { token, encryption: { type: 'legacy', secret } } : { token, encryption: null };
    const material = resolveCliAccountScopedPredecessorMaterial(credentials);
    const ownerRecipient = material?.type === 'legacy' ? await createOwnerRecipientFixture('srv_import_home', 'import-account', material.secret) : null;
    const scopeKey = resolveAccountSettingsScopeKeyForToken(token);
    const invocation = custody !== 'ambient';
    const inheritedArtifactBindings = custody === 'invocation-native-artifact';
    const collidingPersonalId = custody === 'invocation-colliding-personal-id';
    const pinnedImport = custody === 'invocation-pinned-source' || custody === 'invocation-pinned-resource-withdrawal'
      || custody === 'invocation-after-final-catalog';
    const publishedAfterCatalog = custody === 'invocation-after-history-catalog' || custody === 'invocation-after-final-catalog'
      ? publishUnrelatedAfterCatalogAdmission((input, result) =>
        (result.snapshot.savedSecretResources?.length ?? 0) > 0 && (custody === 'invocation-after-history-catalog'
          ? historyAttempts > 0 && input.refreshCatalog === true && input.references === undefined
          : input.references?.some(reference => reference.revision === 1) === true))
      : undefined;
    const withdrawPinnedResource = custody === 'invocation-pinned-resource-withdrawal';
    const missingNativeArtifact = custody === 'invocation-missing-native-artifact';
    const nativeArtifact = inheritedArtifactBindings || custody === 'invocation-native-artifact-projection' || missingNativeArtifact;
    const inference = custody === 'invocation-inference-history-retry';
    const historyRetry = custody === 'invocation-history-retry' || inference || custody === 'invocation-after-history-catalog';
    const invalidActiveConnected = custody === 'invocation-invalid-active-connected';
    const activeConnected = custody === 'invocation-active-connected' || invalidActiveConnected;
    const partialNotification = custody === 'invocation-partial-notification';
    const partialRemoteHost = custody === 'invocation-partial-remote-host';
    const activeReferenceCatalogs = custody === 'invocation-active-reference-catalogs' || partialNotification || partialRemoteHost;
    const deletedReferenceCatalogs = custody === 'invocation-deleted-reference-catalogs';
    const activeRegistry = custody === 'invocation-active-registry';
    const inheritedRef = 'happier:shared-secret:v1:inherited';
    const maskedRef = 'happier:shared-secret:v1:masked';
    const remoteHostRecord = RemoteHostCatalogRecordV1Schema.parse({ v: 1, hosts: [{ id: 'host', name: 'Private host',
      createdAt: 1, updatedAt: 1, lastUsedAt: null, ssh: { target: 'user@host.example', authMode: 'password', passwordSecretRef: inheritedRef } }] });
    const notificationRecord = NotificationChannelCatalogRecordV1Schema.parse({ v: 1, channels: [{ v: 1, id: 'webhook',
      kind: 'webhook', url: 'https://notification.example/hook', signingSecretRef: inheritedRef, topics: {} }] });
    // Future retained entries are genuine stored HTTP inputs, not outputs of the strict current writer.
    const unknownRemoteHostRecord = { ...remoteHostRecord, hosts: [...remoteHostRecord.hosts,
      { id: 'future-host', ssh: { passwordSecretRef: inheritedRef } }] };
    const unknownNotificationRecord = { ...notificationRecord, channels: [...notificationRecord.channels,
      { id: 'future-channel', kind: 'future-channel', signingSecretRef: inheritedRef }] };
    const retainedContent = (kind: typeof REMOTE_HOST_ACCOUNT_CIPHER_KIND_V1 | typeof NOTIFICATION_CHANNELS_CIPHER_KIND_V1,
      payload: unknown) => material ? { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind, material, payload,
        randomBytes: length => new Uint8Array(length).fill(11) }) }
      : { t: 'plain' as const, v: payload };
    const writePolicy = admitAccountWritePolicy({ mode, accountScopedWriteV2At: null });
    const remoteHostContent = partialRemoteHost ? retainedContent(REMOTE_HOST_ACCOUNT_CIPHER_KIND_V1, unknownRemoteHostRecord)
      : sealRemoteHostCatalogContentV1({ writePolicy, mode, material, record: remoteHostRecord });
    const notificationContent = partialNotification ? retainedContent(NOTIFICATION_CHANNELS_CIPHER_KIND_V1, unknownNotificationRecord)
      : sealNotificationChannelCatalogContentV1({ writePolicy, mode, material, record: notificationRecord });
    if (partialRemoteHost) expect(openRemoteHostCatalogContentV1({ mode, material, content: remoteHostContent }).status).toBe('partial');
    if (partialNotification) expect(openNotificationChannelCatalogContentV1({ mode, material, content: notificationContent }).status).toBe('partial');
    const legacy = { id: collidingPersonalId ? inheritedRef : 'old-token', name: 'Legacy token', kind: 'token' as const,
      encryptedValue: material ? { _isSecretValue: true as const,
        encryptedValue: encryptSecretStringV1('fixture-private', deriveSettingsSecretsKeySetV1(material).writeKey,
          length => new Uint8Array(length).fill(12)) }
        : { _isSecretValue: true as const, value: 'fixture-private' }, createdAt: 1, updatedAt: 2 };
    let registrySources = RegistrySourcesRecordV1Schema.parse({ v: 2, disabledSourceIds: [], sources: [{
      id: 'registry:private', title: 'Private', format: 'git', kinds: ['skill'], url: 'https://github.com/acme/private',
      enabled: false, addedAt: 1, token: { secretRef: legacy.id, header: { name: 'Authorization', scheme: 'Bearer' } } }] });
    let registryRevision = 7;
    const registryContent = () => sealPromptLibraryContentV1({ writePolicy, mode, material,
      record: { key: 'registry-sources', value: registrySources } });
    const future = { id: 'future-material', name: 'Future', kind: 'token', createdAt: 1, updatedAt: 1,
      encryptedValue: { _isSecretValue: true, encryptedValue: { t: 'future-secret-envelope', c: 'opaque' } } };
    let raw: Readonly<Record<string, unknown>> = inference ? { inferenceOpenAIKey: 'fixture-private',
      preferredLanguage: 'fr', futureSibling: { preserve: true } } : { secrets: [legacy, ...(retainFuture ? [future] : [])],
      ...(nativeArtifact ? {} : { secretBindingsByProfileId: { 'builtin-default': { TOKEN: legacy.id } } }), futureSibling: { preserve: true } };
    const connectedRecord: ConnectedAccountCatalogRecordV1 = { key: 'configurations', value: { v: 1,
      entries: [{ service: { pluginId: 'fixture.service', localId: 'api' }, modeId: 'api_key', revision: 'r1',
        values: {}, secretRefs: { token: invalidActiveConnected ? legacy.id : inheritedRef } }] } };
    const connectedConfigurationRow: ConnectedAccountCatalogRowReadResponseV1 = activeConnected
      ? { status: 'present', revision: 5, content: invalidActiveConnected
        // Retained invalid HTTP bytes cannot be produced by the current strict writer.
        ? { t: 'plain', v: connectedRecord }
        : sealConnectedAccountCatalogContentV1({ writePolicy, mode, material, record: connectedRecord }) }
      : { status: 'absent' };
    let referenceGuardRevision = 3;
    const profileRows: ProfileRowV1[] = nativeArtifact ? [{ id: 'p', revision: 2,
      content: sealProfileRecordContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), mode: 'plain', material: null, record: ProfileRecordV1Schema.parse({
        v: 1, id: 'p', definition: { kind: 'artifact', artifactId: 'selected' }, enabled: true, promptStack: [],
        secretBindings: inheritedArtifactBindings ? { MASKED: null } : {},
      }) }) }] : [];
    const artifactBody = JSON.stringify({ kind: 'launch-profile.v1', profile: { id: 'p', name: 'Selected',
      environmentVariables: [], envVarRequirements: [{ name: 'TOKEN', kind: 'secret' }], createdAt: 1, updatedAt: 1 },
      secretBindings: { TOKEN: legacy.id, ...(inheritedArtifactBindings ? { SECOND: inheritedRef, MASKED: maskedRef } : {}) } });
    let version = 4;
    const resources: unknown[] = inheritedArtifactBindings || activeConnected || activeReferenceCatalogs || collidingPersonalId ? [{ resourceId: 'inherited', encryptionMode: 'plain', recipientEnvelope: null,
      storedContent: { t: 'plain', v: { v: 1, name: 'Inherited', kind: 'token', value: 'inherited-private' } },
      entry: { ref: inheritedRef, source: 'shared_resource', relationship: activeConnected ? 'recipient' : 'owner',
        ownerAccountId: activeConnected ? 'shared-source' : 'import-account',
        name: 'Inherited', kind: 'token', revision: 7, materialStatus: 'ready',
        capabilities: { use: true, rename: !activeConnected, rotate: !activeConnected, manageAccess: !activeConnected, delete: !activeConnected } } }] : [];
    const applied: ReturnType<typeof SharedSavedSecretPromoteInputV1Schema.parse>[] = [];
    const randomBytes = (length: number) => new Uint8Array(length).fill(11);
    const storedSettings = (): AccountSettingsStoredContentEnvelope => {
      if (mode === 'plain') return { t: 'plain', v: raw };
      if (!material) throw new Error('missing_fixture_account_encryption_material');
      return { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings', material, payload: raw, randomBytes }) };
    };
    let retained: AccountSettingsStoredContentEnvelope | null = storedSettings();
    const historyMutations: ReturnType<typeof AccountSettingsV2HistoryMutationRequestSchema.parse>[] = [];
    let historyAttempts = 0;
    const currentness = { mode, version: 1, settingsVersion: version, signingKeyFingerprint: null,
      contentKeyFingerprint: material ? convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
        createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }).contentPublicKeyFingerprint) : null,
      updatedAt: 1, recipientEnvelopeReadiness: mode === 'plain'
        ? { status: 'unavailable', reason: 'plain_account' } : { status: 'available' } };
    const features = FeaturesResponseSchema.parse({ features: { teams: { enabled: true } },
      capabilities: { serverIdentity: { serverIdentityId: 'srv_import_home' } } });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(features)));
    const ambientCredentials: StoredCredentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'ambient-account' })).toString('base64url')}.signature`, encryption: null };
    persistenceBoundary.readStoredCredentials.mockResolvedValue(invocation ? ambientCredentials : credentials);
    vi.mocked(axios.get).mockImplementation(async url => {
      expect(new URL(String(url)).origin).toBe('https://import-home.example');
      const path = new URL(String(url)).pathname;
      if (path === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/configurations`) return { status: 200, data: connectedConfigurationRow };
      if (path === `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/registry-sources`) return { status: 200, data: activeRegistry
        ? { status: 'present', revision: registryRevision, content: registryContent() } : { status: 'absent' } };
      if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: activeRegistry
        ? [{ key: 'registry-sources', revision: registryRevision, content: registryContent() }] : [] } };
      if (path === REMOTE_HOST_ROWS_ROUTE_V1) return { status: 200, data: deletedReferenceCatalogs ? { status: 'deleted', revision: 8 } : activeReferenceCatalogs
        ? { status: 'present', revision: 8, content: remoteHostContent } : { status: 'absent' } };
      if (path === NOTIFICATION_CHANNELS_ROUTE_V1) return { status: 200, data: deletedReferenceCatalogs ? { status: 'deleted', revision: 9 } : activeReferenceCatalogs
        ? { status: 'present', revision: 9, content: notificationContent } : { status: 'absent' } };
      if (path === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`) return { status: 200, data: activeConnected ? { status: 'deleted', revision: 6 } : { status: 'absent' } };
      if (path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1 || path === ACP_CATALOG_ROWS_ROUTE_V1 || path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) {
        return { status: 200, data: { status: 'absent' } };
      }
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { ...currentness, settingsVersion: version } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
      if (path === '/v2/account/settings') return { status: 200, data: { version, content: storedSettings() } };
      if (path === '/v2/account/settings/history') {
        if (withdrawPinnedResource) resources.splice(0);
        return { status: 200, data: { snapshots: [{ version: 4,
        createdAt: '2026-01-01T00:00:00.000Z', contentKind: mode === 'plain' ? 'plain' : 'encrypted',
        byteLength: JSON.stringify(retained).length }] } };
      }
      if (path === '/v2/account/settings/history/4') return { status: 200, data: { version: 4,
        createdAt: '2026-01-01T00:00:00.000Z', content: retained } };
      if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return { status: 200, data: { status: 'ready', revision: referenceGuardRevision } };
      if (path === PROFILE_TRANSFER_ROUTE_V1) return { status: 200, data: { status: 'absent' } };
      if (path === PROFILE_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: profileRows, nextCursor: null,
        complete: true, diagnostics: [], referenceGuardRevision, transferControl: { status: 'absent' } } };
      if (path === '/v1/artifacts/selected' && missingNativeArtifact) return { status: 404, data: { error: 'not_found' } };
      if (path === '/v1/artifacts/selected') return { status: 200, data: { id: 'selected', ownerAccountId: 'foreign-account',
        access: 'view', encryptionMode: 'plain', headerVersion: 2, bodyVersion: 4,
        header: encodePlainArtifactStoredContent({ kind: 'launch-profile.v1', profileId: 'p', name: 'Selected' }),
        body: encodePlainArtifactStoredContent({ body: artifactBody }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        seq: 1, createdAt: 1, updatedAt: 1 } };
      if (path === '/v1/artifacts') return { status: 200, data: [] };
      if (path === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources } };
      return { status: 404, data: { error: 'not_found' } };
    });
    let opaqueCaptureRequests = 0;
    vi.mocked(axios.post).mockImplementation(async (url, body) => {
      expect(new URL(String(url)).origin).toBe('https://import-home.example');
      const path = new URL(String(url)).pathname;
      if (path === PRIVATE_LABEL_RECIPIENT_CENSUS_PATH && ownerRecipient) return ownerRecipient.census(body);
      if (path === machinePresetActionEndpointPathV1('machines.presets.list')) {
        opaqueCaptureRequests++;
        expect(body).toEqual({ homeId: 'srv_import_home', includeArchived: true });
        return { status: 200, data: { kind: 'listed', presets: [] } };
      }
      if (path === managedMachineActionEndpointPathV1('machines.managed.list')) {
        opaqueCaptureRequests++;
        expect(body).toEqual({ homeId: 'srv_import_home', archived: expect.any(Boolean) });
        return { status: 200, data: { machines: [] } };
      }
      if (path === '/v1/machines/presets/recipient-census') {
        opaqueCaptureRequests++;
        throw new Error('inference promotion must not census opaque Presets');
      }
      if (path === '/v2/account/settings/history/4/mutate') {
        historyAttempts++;
        if (historyRetry && historyAttempts === 1) return { status: 503, data: { error: 'history_unavailable' } };
        const mutation = AccountSettingsV2HistoryMutationRequestSchema.parse(body);
        expect(mutation.expectedSettingsVersion).toBe(version);
        expect(mutation.expectedContent).toEqual(retained);
        if (mutation.operation.kind !== 'normalize') throw new Error('fixture_requires_normalization');
        retained = mutation.operation.content;
        historyMutations.push(mutation);
        return { status: 200, data: { status: 'applied' } };
      }
      expect(path).toBe('/v1/account/saved-secrets/resources/promote');
      const mutation = SharedSavedSecretPromoteInputV1Schema.parse(body);
      expect(mutation.expectedSettingsVersion).toBe(version);
      expect(mutation.referenceCensus).toMatchObject({ accountMode: mode, profileTransferRevision: 'absent',
        profiles: { referenceGuardRevision: 3, rows: nativeArtifact ? [{ id: 'p', revision: 2 }] : [] } });
      if (inference) expect(mutation.opaquePresetRewrites).toBeUndefined();
      else {
        expect(mutation.opaquePresetRewrites).toEqual({ presets: [], snapshots: [] });
        expect(mutation.referenceCensus).toMatchObject({ opaquePresetReferences: { presets: [], snapshots: [] } });
      }
      if (activeConnected) {
        expect(mutation.catalogMutations?.connectedConfigurations).toBeUndefined();
      }
      if (activeRegistry) {
        expect(mutation.referenceCensus).toMatchObject({ catalogs: { registrySources: registryRevision } });
        const registry = mutation.catalogMutations?.registrySources;
        expect(registry).toMatchObject({ expectedRevision: registryRevision,
          referencedSavedSecretIds: [`happier:shared-secret:v1:${mutation.resourceId}`],
          savedSecretRevisions: [{ resourceId: mutation.resourceId, expectedRevision: 1 }] });
        const opened = openPromptLibraryContentV1({ mode, material, key: 'registry-sources', content: registry?.content });
        if (opened.status !== 'opened' || opened.record.key !== 'registry-sources') throw new Error('fixture_missing_registry_rewrite');
        registrySources = opened.record.value;
        registryRevision++;
      }
      if (nativeArtifact) {
        expect('artifacts' in mutation.referenceCensus ? mutation.referenceCensus.artifacts : undefined)
          .toEqual([{ artifactId: 'selected', headerVersion: 2, bodyVersion: 4 }]);
        expect(mutation.profileMutations).toMatchObject([{ id: 'p', operation: 'update', expectedRevision: 2 }]);
      const rowMutation = mutation.profileMutations[0]!;
        profileRows[0] = { id: rowMutation.id, revision: 3, content: rowMutation.content };
        referenceGuardRevision = 4;
      } else expect(mutation.profileMutations).toEqual([]);
      if (mutation.nextSettings?.t === 'plain') raw = mutation.nextSettings.v;
      else if (mutation.nextSettings?.t === 'encrypted') {
        if (!material) throw new Error('missing_fixture_account_encryption_material');
        const opened = openAccountScopedBlobCiphertext({ kind: 'account_settings', material, ciphertext: mutation.nextSettings.c });
        raw = AccountSettingsPersistedObjectSchema.parse(opened?.value);
      } else throw new Error('missing_fixture_settings');
      applied.push(mutation);
      const envelope = mutation.keyEnvelopes?.[0];
      if (mode === 'e2ee') {
        expect(envelope && readEncryptedDataKeyEnvelopeV1Base64Tag(envelope.encryptedDataKey)).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
      }
      resources.push({ resourceId: mutation.resourceId, encryptionMode: mode, storedContent: mutation.storedContent,
        recipientEnvelope: envelope ? { encryptedDataKey: envelope.encryptedDataKey,
          recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint } : null,
        entry: { ref: `happier:shared-secret:v1:${mutation.resourceId}`, source: 'shared_resource', relationship: 'owner',
          ownerAccountId: 'import-account', name: mutation.displayName, kind: mutation.kind, revision: 1, materialStatus: 'ready',
          capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } });
      return { status: 200, data: { resourceId: mutation.resourceId, settingsVersion: ++version } };
    });
    const sourceSnapshot = { source: 'network' as const, settings: AccountSettingsSchema.parse(raw), rawSettings: raw,
      settingsVersion: version, loadedAtMs: 1, settingsSecretsReadKeys: deriveSettingsSecretsReadKeysForCredentials(credentials), scopeKey };
    let operationContext = invocation ? createInvocationSavedSecretOperationContextV1({
      credentials, snapshot: sourceSnapshot, serverHttpBaseUrl: 'https://import-home.example', isCurrent: async () => true,
    }) : undefined;
    setActiveAccountSettingsSnapshot(invocation
      ? { source: 'network', settings: AccountSettingsSchema.parse({}), rawSettings: { ambientOnly: true }, settingsVersion: 1,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKeyForToken(ambientCredentials.token) }
      : sourceSnapshot);
    const ambientBefore = getActiveAccountSettingsSnapshot();
    if (missingNativeArtifact) {
      await expect(savedSecretOperations.captureSavedSecretSourcePreparationForOperation({
        credentials, expectedScopeKey: scopeKey, operationContext,
      })).rejects.toThrow();
      expect(axios.post).not.toHaveBeenCalled();
      expect(raw).toBe(sourceSnapshot.rawSettings);
      expect(getActiveAccountSettingsSnapshot()).toBe(ambientBefore);
    }
    if (operationContext && (activeReferenceCatalogs || deletedReferenceCatalogs)) {
      const originalRaw = raw;
      const capture = () => savedSecretOperations.captureSavedSecretSourcePreparationForOperation({
        credentials, expectedScopeKey: scopeKey, operationContext,
      });
      if (partialNotification || partialRemoteHost) {
        await expect(capture()).rejects.toThrow();
      } else {
        const preparation = await capture();
        expect(preparation.rawSettings).toEqual(originalRaw);
        expect(preparation.source).toMatchObject({ raw: originalRaw, version: 4, mode });
        expect(preparation.referenceCensus).toMatchObject({ accountMode: mode,
          remoteHosts: { revision: 8, resourceRefs: activeReferenceCatalogs ? [inheritedRef] : [] },
          notificationChannels: { revision: 9, resourceRefs: activeReferenceCatalogs ? [inheritedRef] : [] },
        });
        expect(preparation.referenceCatalogs.remoteHostRecords).toEqual(deletedReferenceCatalogs ? null : remoteHostRecord.hosts);
        expect(preparation.referenceCatalogs.notificationChannels).toEqual(deletedReferenceCatalogs ? null : notificationRecord);
        expect(preparation.savedSecretRevisions).toEqual(activeReferenceCatalogs
          ? [{ resourceId: 'inherited', expectedRevision: 7 }] : []);
      }
      expect(raw).toBe(originalRaw);
      expect(version).toBe(4);
      expect(axios.post).not.toHaveBeenCalled();
      expect(getActiveAccountSettingsSnapshot()).toBe(ambientBefore);
    }
    const refresh = () => runWithServerHttpBaseUrl(invocation ? 'https://unrelated-home.example' : 'https://import-home.example', () =>
      refreshSavedSecretCatalogForOperation({ expectedScopeKey: scopeKey, refreshCatalog: true, operationContext }));
    const firstSnapshot = pinnedImport
      ? await savedSecretOperations.refreshSavedSecretCatalogForOperation({ expectedScopeKey: scopeKey, refreshCatalog: true, operationContext,
          sourceExpectation: { mode, raw: sourceSnapshot.rawSettings, version: sourceSnapshot.settingsVersion } })
      : await refresh();
    if (publishedAfterCatalog) expect(publishedAfterCatalog()).toBe(custody !== 'invocation-after-history-catalog');
    if (pinnedImport) {
      expect(applied).toHaveLength(1);
      if (withdrawPinnedResource) expect(firstSnapshot.savedSecretLegacyImport).toMatchObject({ status: 'pending' });
      else expect(firstSnapshot.savedSecretLegacyImport).toEqual({ status: 'complete', sourceSettingsVersion: 5,
        verifiedReferences: [{ source: { kind: 'personal-saved-secret', secretId: legacy.id },
          resourceRef: `happier:shared-secret:v1:${applied[0]!.resourceId}`, revision: 1 }] });
      expect(getActiveAccountSettingsSnapshot()).toBe(ambientBefore);
      return;
    }
    if (invalidActiveConnected || partialNotification || partialRemoteHost || missingNativeArtifact) {
      expect(applied).toHaveLength(0);
      expect(axios.post).not.toHaveBeenCalled();
      expect(operationContext?.readSnapshot()?.rawSettings).toEqual(raw);
      expect(operationContext?.readSnapshot()?.savedSecretLegacyImport).toMatchObject({ status: 'pending' });
      return;
    }
    expect(applied).toHaveLength(1);
    expect(applied[0]!.referenceCensus).toMatchObject({ catalogs: {
      mcp: 'absent', acp: 'absent', providerConnections: 'absent',
      connectedConfigurations: activeConnected ? 5 : 'absent', connectedPurposes: activeConnected ? 6 : 'absent',
    } });
    expect(applied[0]!.referenceCensus).toMatchObject({
      remoteHosts: { revision: activeReferenceCatalogs || deletedReferenceCatalogs ? 8 : 'absent', resourceRefs: activeReferenceCatalogs ? [inheritedRef] : [] },
      notificationChannels: { revision: activeReferenceCatalogs || deletedReferenceCatalogs ? 9 : 'absent', resourceRefs: activeReferenceCatalogs ? [inheritedRef] : [] },
    });
    if (deletedReferenceCatalogs) {
      const currentnessReads = () => vi.mocked(axios.get).mock.calls
        .filter(([url]) => new URL(String(url)).pathname === '/v1/account/encryption/currentness').length;
      const before = currentnessReads();
      const captured = await savedSecretOperations.captureSavedSecretReferenceCatalogsForOperation({ credentials, operationContext });
      expect(captured.catalogs.remoteHostRecords).toBeNull();
      expect(captured.catalogs.notificationChannels).toBeNull();
      // One identity read in the absence of a connection and one fresh admission before mutation.
      expect(currentnessReads() - before).toBe(2);
    }
    const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: 'import-account',
      source: inference ? { kind: 'legacy-inference-openai-key' } : { kind: 'personal-saved-secret', secretId: legacy.id } });
    const ref = `happier:shared-secret:v1:${resourceId}`;
    if (activeRegistry) {
      expect(registrySources.sources[0].token).toEqual({ secretRef: ref, header: { name: 'Authorization', scheme: 'Bearer' } });
      expect(firstSnapshot.promptLibraryCatalog).toMatchObject({ rows: [{ revision: 8,
        record: { key: 'registry-sources', value: registrySources } }] });
    }
    if (nativeArtifact) expect(applied[0]!.profileMutations[0]!.artifactRevision).toEqual({ artifactId: 'selected', headerVersion: 2, bodyVersion: 4 });
    if (inheritedArtifactBindings) {
      const rowMutation = applied[0]!.profileMutations[0]!;
      expect(rowMutation.referencedSavedSecretIds).toEqual(expect.arrayContaining([inheritedRef, ref]));
      expect(rowMutation.referencedSavedSecretIds).toHaveLength(2);
      expect(rowMutation.referencedSavedSecretIds).not.toContain(maskedRef);
      expect(rowMutation.savedSecretRevisions).toEqual(expect.arrayContaining([
        { resourceId, expectedRevision: 1 }, { resourceId: 'inherited', expectedRevision: 7 },
      ]));
    }
    if (inference) {
      expect(opaqueCaptureRequests).toBe(0);
      expect(raw).toEqual({ preferredLanguage: 'fr', futureSibling: { preserve: true } });
      expect(applied[0]!.profileMutations).toEqual([]);
    } else expect(raw).toMatchObject({ secrets: retainFuture ? [future] : [],
      ...(nativeArtifact ? {} : { secretBindingsByProfileId: { 'builtin-default': { TOKEN: ref } } }),
      futureSibling: { preserve: true } });
    const snapshot = operationContext ? operationContext.readSnapshot() : getActiveAccountSettingsSnapshot();
    if (!snapshot) throw new Error('missing_import_snapshot');
    expect(snapshot.settingsVersion).toBe(5);
    const capturedOperationContext = operationContext;
    expect(createSavedSecretMaterializerFromSnapshotV1(snapshot, capturedOperationContext
      ? { isCurrent: () => capturedOperationContext.readSnapshot() === snapshot } : undefined).resolve(ref))
      .toMatchObject({ status: 'ready', value: 'fixture-private' });
    if (operationContext) {
      expect(getActiveAccountSettingsSnapshot()).toBe(ambientBefore);
      expect(snapshot.profileCatalog).toMatchObject(nativeArtifact ? { status: 'ready', source: 'destination', referenceGuardRevision: 4,
        records: [{ revision: 3, record: { secretBindings: { TOKEN: ref } } }] }
        : { status: 'ready', source: inference ? 'destination' : 'legacy', referenceGuardRevision: 3 });
      if (nativeArtifact) expect(artifactBody).toContain(legacy.id);
    }
    expect(historyMutations).toHaveLength(historyRetry ? 0 : 1);
    if (historyRetry) {
      expect(snapshot.savedSecretLegacyImport).toEqual({ status: 'pending', reason: 'history-pending' });
      operationContext?.withdrawCatalog();
      // A new controller invocation has only the current durable source and
      // resource rows; no call-local transfer proof survives this restart.
      operationContext = createInvocationSavedSecretOperationContextV1({ credentials,
        snapshot: { ...sourceSnapshot, settings: AccountSettingsSchema.parse(raw), rawSettings: raw, settingsVersion: version },
        serverHttpBaseUrl: 'https://import-home.example', isCurrent: async () => true });
    }
    if (operationContext) expect(getActiveAccountSettingsSnapshot()).toBe(ambientBefore);
    await refresh();
    if (publishedAfterCatalog) expect(publishedAfterCatalog()).toBe(true);
    expect(applied).toHaveLength(1);
    expect(historyMutations).toHaveLength(historyRetry ? 0 : 1);
    if (historyRetry) {
      expect(historyAttempts).toBe(1);
      return;
    }
    expect(historyMutations[0]?.operation).toMatchObject({ kind: 'normalize', removedRoots: activeConnected
      ? [...CONNECTED_ACCOUNT_CATALOG_TRANSFERRED_ROOTS_V1.configurations, ...CONNECTED_ACCOUNT_CATALOG_TRANSFERRED_ROOTS_V1.purposes]
      : activeReferenceCatalogs || deletedReferenceCatalogs ? ['notificationChannelsV1', 'remoteHostsV1']
      : activeRegistry ? ['promptRegistrySourcesV1'] : [],
      savedSecretTransfers: [{ ...(inference ? { source: { kind: 'legacy-inference-openai-key' } } : { savedSecretId: legacy.id }), resourceId, expectedRevision: 1 }] });
    if (inference) {
      const historical = retained?.t === 'plain' ? retained.v : retained?.t === 'encrypted' && material
        ? openAccountScopedBlobCiphertext({ kind: 'account_settings', material, ciphertext: retained.c })?.value : null;
      expect(historical).toEqual({ preferredLanguage: 'fr', futureSibling: { preserve: true } });
    }
    expect(operationContext?.readSnapshot()?.savedSecretLegacyImport ?? getActiveAccountSettingsSnapshot()?.savedSecretLegacyImport)
      .toEqual(retainFuture ? { status: 'pending', reason: 'source-uncharacterized' } : { status: 'complete' });
  });
});
