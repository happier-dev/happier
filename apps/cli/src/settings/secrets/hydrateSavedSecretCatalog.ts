import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { sealSavedSecretResourceRecipientEnvelopesV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { requestCliPrivateLabelRecipientCensus } from '@/api/privateLabels';
import { openResourceDataKeyEnvelope, readOwnAccountXWingPublicKey } from '@/api/encryption/resourceDataKey';
import { readAuthenticatedHomeServerIdentityId } from '@/features/authenticatedHomeServerIdentity';
import { captureInvocationSecretMaterial, type SavedSecretOperationContextV1 } from './savedSecretOperationContext';
import { readSavedSecretCatalogForOperation, readSavedSecretCatalogAdmissionForOperation, captureSavedSecretReferencesForOperation, type SavedSecretCatalogRefreshInputV1, type SavedSecretCatalogOperationAdmissionV1 } from './savedSecretCatalogRead';
import axios from '@/api/client/credentialAxios';
import { createAuthenticationHttpStatusError, isAuthenticationStatus, readAuthenticationStatus } from '@/api/client/httpStatusError';
import { projectActionFailureCauseV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { withSavedSecretOwnerKeys } from '@/api/encryption/resourceDataKey';

import { makeOwnedSavedSecretIdV1, openSavedSecretResourceStoredContentV1, sealSavedSecretResourceStoredContentV1, SavedSecretResourceContentV1Schema, type SavedSecretResourceSourceV1, type SavedSecretResourceContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { deriveSavedSecretImportResourceIdV1, listSavedSecretReferenceCatalogRefsV1, rewriteSavedSecretReferenceCatalogsV1, type SavedSecretReferenceCatalogsV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { MCP_SERVER_CATALOG_ACCOUNT_CIPHER_KIND_V1, openMcpServerCatalogContentV1, sealMcpServerCatalogContentV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { ACP_CATALOG_ACCOUNT_CIPHER_KIND_V1, openAcpCatalogContentV1, sealAcpCatalogContentV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { openProviderConnectionsContentV1, PROVIDER_CONNECTIONS_ACCOUNT_CIPHER_KIND_V1, sealProviderConnectionsContentV1, type ProviderConnectionsCatalogV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { connectedAccountCatalogCipherKindV1, openConnectedAccountCatalogContentV1, sealConnectedAccountCatalogContentV1, type ConnectedAccountCatalogRecordV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { openRemoteHostCatalogContentV1, REMOTE_HOST_ACCOUNT_CIPHER_KIND_V1 } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';
import { NOTIFICATION_CHANNELS_CIPHER_KIND_V1, openNotificationChannelCatalogContentV1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import type { ProfileCatalogRecordV1, ProfileCatalogSnapshotV1 } from '@happier-dev/protocol/profiles/profileCatalogV1';


import { loadAiLaunchProfileArtifacts, resolveProfileCatalogAuthorityV1, removeTransferredProfileSourcesV1, listTransferredProfileIdsV1,
  readEffectiveProfileSecretBindingsV1 } from '@happier-dev/protocol/profiles/read';
import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { SavedSecretSchema } from '@happier-dev/protocol/profiles/backendProfileSchema';
import type { SavedSecret } from '@happier-dev/protocol';
import { sealProfileRecordContentV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import type { ArtifactSharingResourceV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { createAccountScopedStoredContentHistoryReader, type AdmittedAccountWritePolicy, type AccountScopedContentCryptoMaterial, type AccountScopedPredecessorHistorySource } from '@happier-dev/protocol/crypto/accountScopedCipher';
import tweetnacl from 'tweetnacl';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';

import { SharedSavedSecretPromoteInputV1Schema, SharedSavedSecretPromoteOutputV1AnswerSchema,
  SharedSavedSecretCreateInputV1Schema, type SharedSavedSecretCreateInputV1,
  type SavedSecretReferenceCensusV1, type SavedSecretCatalogMutationsV1,
  type SavedSecretOpaquePresetReferencesV1, type SavedSecretOpaquePresetRewritesV1,
} from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';

import { getRandomBytes } from "@/api/encryption";
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { prepareAccountSettingsV2Content } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { hasUsableAccountSettingsEncryptionMaterial } from '@/settings/accountSettings/accountSettingsEncryptionMaterial';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createCliProfileStore, createCliProfileStoreForOperation } from '@/settings/profiles/profileStore';
import { createCliProviderConnectionsStore, createCliProviderConnectionsStoreForOperation } from '@/providers/settings/catalogStore';
import { createCliConnectedAccountCatalogStore } from '@/settings/connectedAccounts/connectedAccountCatalogStore';
import { createCliPromptLibraryStore } from '@/settings/prompts/promptLibraryStore';
import { PROMPT_LIBRARY_ACCOUNT_CIPHER_KIND_V1 } from '@happier-dev/protocol/prompts/library/promptLibrarySchemasV1';
import { openPromptLibraryContentV1, sealPromptLibraryContentV1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { readAccountSettingsSecretReadCustody, readAccountSettingsSecretValue } from './settingsSecretsKey';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';

import { readStoredCredentials, type StoredCredentials } from '@/persistence';

import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken, type ActiveAccountSettingsSnapshot } from "@/settings/accountSettings/activeAccountSettingsSnapshot";
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';

export { savedSecretOperationAdmissionStatus } from './savedSecretCatalog';
export type { SavedSecretOperationAdmissionFailureReason } from './savedSecretCatalog';
type SharedSavedSecretPromoteInputV1 = ReturnType<typeof SharedSavedSecretPromoteInputV1Schema.parse>;

export async function refreshSavedSecretCatalogAdmissionForOperation(input: SavedSecretCatalogRefreshInputV1): Promise<SavedSecretCatalogOperationAdmissionV1 & Readonly<{
  /** This operation's own rows. The live snapshot's keys are retired when a later read finds them changed or gone. */
  material: Pick<ActiveAccountSettingsSnapshot, 'savedSecretResources' | 'savedSecretCatalogState'>;
}>> {
  const admission = await readSavedSecretCatalogAdmissionForOperation(input);
  // Capture before the next await: another read can find the key changed and retire it.
  const material = captureInvocationSecretMaterial(admission.snapshot);
  return { ...admission, material: {
    savedSecretResources: material.savedSecretResources, savedSecretCatalogState: material.savedSecretCatalogState } };
}

export async function refreshSavedSecretCatalogForOperation(input: SavedSecretCatalogRefreshInputV1): Promise<ActiveAccountSettingsSnapshot> {
  return (await readSavedSecretCatalogAdmissionForOperation(input)).snapshot;
}

type SavedSecretDomainReferenceCatalogsV1 = Pick<SavedSecretReferenceCatalogsV1,
  'mcp' | 'acp' | 'providerConnections' | 'connectedConfigurations' | 'connectedPurposes' | 'registrySources'>;
type SavedSecretDomainReferenceCensusV1 = Record<keyof SavedSecretDomainReferenceCatalogsV1, number | 'absent'>;
type SavedSecretSourceReferenceCatalogsV1 = SavedSecretDomainReferenceCatalogsV1 & Pick<SavedSecretReferenceCatalogsV1,
  'remoteHostRecords' | 'notificationChannels'>;

/** Capture raw rows only: absence retains the source adapter; deletion suppresses it. */
export async function captureSavedSecretReferenceCatalogsForOperation(input: Readonly<{
  credentials: StoredCredentials;
  operationContext?: SavedSecretOperationContextV1;
  signal?: AbortSignal;
}>): Promise<Readonly<{ catalogs: SavedSecretSourceReferenceCatalogsV1; census: SavedSecretDomainReferenceCensusV1;
  remoteHosts: NonNullable<SavedSecretReferenceCensusV1['remoteHosts']>;
  notificationChannels: NonNullable<SavedSecretReferenceCensusV1['notificationChannels']> }>> {
  const context = input.operationContext;
  if (context && (context.credentials.token !== input.credentials.token || !await context.isCurrent(input.signal))) {
    throw new Error('saved_secret_account_lifetime_changed');
  }
  if (context && !isDeepStrictEqual(context.credentials.encryption, input.credentials.encryption)) {
    throw new Error('saved_secret_account_mode_or_identity_changed');
  }
  input.signal?.throwIfAborted();
  // Catalog readers consume secret admission; load their transports only for
  // this cross-catalog capture, after the Account operation has been admitted.
  const [{ createCliMcpServerStore, createCliMcpServerStoreForOperation },
    { createCliAcpCatalogStore }, { createCliRemoteHostStore, createCliRemoteHostStoreForOperation },
    { createCliNotificationChannelStore }] = await Promise.all([
    import('@/settings/mcp/mcpServerStore'), import('@/agent/acp/catalog/acpCatalogStore'),
    import('@/settings/remoteHosts/remoteHostStore'), import('@/settings/notifications/notificationChannelStore'),
  ]);
  input.signal?.throwIfAborted();
  const mcp = context ? createCliMcpServerStoreForOperation({ operationContext: context, signal: input.signal }) : createCliMcpServerStore(input);
  const acp = createCliAcpCatalogStore(input);
  const providers = context ? createCliProviderConnectionsStoreForOperation({ operationContext: context, signal: input.signal }) : createCliProviderConnectionsStore(input);
  const connected = createCliConnectedAccountCatalogStore(input);
  const remoteHosts = context ? createCliRemoteHostStoreForOperation({ operationContext: context, signal: input.signal }) : createCliRemoteHostStore(input);
  const notifications = createCliNotificationChannelStore(input);
  const prompts = createCliPromptLibraryStore(input);
  // Every row belongs to this captured Account and Home. Capture one opening
  // identity for the batch. The live admission below still protects mutation.
  const storage = await mcp.readStorageContext('identity');
  const [mcpRow, acpRow, providerRow, configurationRow, purposeRow, remoteHostRow, notificationRow, registryRow] = await Promise.all([
    mcp.readRow(), acp.readRow(), providers.readRow(), connected.readRow('configurations'), connected.readRow('purposes'),
    remoteHosts.readRow(), notifications.readRow(), prompts.readRow('registry-sources'),
  ]);
  // A row stays sealed to an earlier key until its own next write; one authenticated history lease opens them all.
  const history = createAccountScopedStoredContentHistoryReader(storage.readPredecessorHistory);
  try {
    const catalogs: { -readonly [Key in keyof SavedSecretSourceReferenceCatalogsV1]: SavedSecretSourceReferenceCatalogsV1[Key] } = {};
    const census: SavedSecretDomainReferenceCensusV1 = { mcp: 'absent', acp: 'absent', providerConnections: 'absent',
      connectedConfigurations: 'absent', connectedPurposes: 'absent', registrySources: 'absent' };
    if (mcpRow.status === 'deleted') { census.mcp = mcpRow.revision; catalogs.mcp = null; }
    else if (mcpRow.status === 'present') {
      const opened = await history.open({ kind: MCP_SERVER_CATALOG_ACCOUNT_CIPHER_KIND_V1, mode: storage.mode, content: mcpRow.content },
        predecessorHistory => openMcpServerCatalogContentV1({ ...storage, content: mcpRow.content, predecessorHistory }));
      if (opened.status !== 'opened') throw new Error('saved_secret_reference_catalog_unavailable');
      census.mcp = mcpRow.revision; catalogs.mcp = opened.catalog;
    } else if (mcpRow.status !== 'absent') throw new Error('saved_secret_reference_catalog_unavailable');
    if (acpRow.status === 'deleted') { census.acp = acpRow.revision; catalogs.acp = null; }
    else if (acpRow.status === 'present') {
      const opened = await history.open({ kind: ACP_CATALOG_ACCOUNT_CIPHER_KIND_V1, mode: storage.mode, content: acpRow.content },
        predecessorHistory => openAcpCatalogContentV1({ ...storage, content: acpRow.content, predecessorHistory }));
      if (opened.status !== 'opened') throw new Error('saved_secret_reference_catalog_unavailable');
      census.acp = acpRow.revision; catalogs.acp = opened.record;
    } else if (acpRow.status !== 'absent') throw new Error('saved_secret_reference_catalog_unavailable');
    if (providerRow.status === 'deleted') { census.providerConnections = providerRow.revision; catalogs.providerConnections = null; }
    else if (providerRow.status === 'present') {
      const opened = await openProviderConnectionsWithHistory(storage, history, providerRow.content);
      if (opened.status !== 'opened') throw new Error('saved_secret_reference_catalog_unavailable');
      census.providerConnections = providerRow.revision; catalogs.providerConnections = opened.catalog;
    } else if (providerRow.status !== 'absent') throw new Error('saved_secret_reference_catalog_unavailable');
    for (const [key, row] of [['configurations', configurationRow], ['purposes', purposeRow]] as const) {
      const domain = key === 'configurations' ? 'connectedConfigurations' : 'connectedPurposes';
      if (row.status === 'deleted') {
        census[domain] = row.revision;
        if (key === 'configurations') catalogs.connectedConfigurations = null; else catalogs.connectedPurposes = null;
      } else if (row.status === 'present') {
        const opened = await openConnectedAccountCatalogWithHistory(storage, history, key, row.content);
        if (opened.status !== 'opened') throw new Error('saved_secret_reference_catalog_unavailable');
        census[domain] = row.revision;
        if (opened.record.key === 'configurations') catalogs.connectedConfigurations = opened.record.value;
        else catalogs.connectedPurposes = opened.record.value;
      } else if (row.status !== 'absent') throw new Error('saved_secret_reference_catalog_unavailable');
    }
    let remoteHostRevision: NonNullable<SavedSecretReferenceCensusV1['remoteHosts']>['revision'] = 'absent';
    if (remoteHostRow.status === 'deleted') { remoteHostRevision = remoteHostRow.revision; catalogs.remoteHostRecords = null; }
    else if (remoteHostRow.status === 'present') {
      const opened = await history.open({ kind: REMOTE_HOST_ACCOUNT_CIPHER_KIND_V1, mode: storage.mode, content: remoteHostRow.content },
        predecessorHistory => openRemoteHostCatalogContentV1({ ...storage, content: remoteHostRow.content, predecessorHistory }));
      if (opened.status !== 'ready') throw new Error('saved_secret_reference_catalog_unavailable');
      remoteHostRevision = remoteHostRow.revision; catalogs.remoteHostRecords = opened.hosts;
    } else if (remoteHostRow.status !== 'absent') throw new Error('saved_secret_reference_catalog_unavailable');
    let notificationRevision: NonNullable<SavedSecretReferenceCensusV1['notificationChannels']>['revision'] = 'absent';
    if (notificationRow.status === 'deleted') { notificationRevision = notificationRow.revision; catalogs.notificationChannels = null; }
    else if (notificationRow.status === 'present') {
      const opened = await history.open({ kind: NOTIFICATION_CHANNELS_CIPHER_KIND_V1, mode: storage.mode, content: notificationRow.content },
        predecessorHistory => openNotificationChannelCatalogContentV1({ ...storage, content: notificationRow.content, predecessorHistory }));
      if (opened.status !== 'opened') throw new Error('saved_secret_reference_catalog_unavailable');
      notificationRevision = notificationRow.revision; catalogs.notificationChannels = opened.record;
    } else if (notificationRow.status !== 'absent') throw new Error('saved_secret_reference_catalog_unavailable');
    if (registryRow.status === 'deleted') { census.registrySources = registryRow.revision; catalogs.registrySources = null; }
    else if (registryRow.status === 'present') {
      const opened = await history.open({ kind: PROMPT_LIBRARY_ACCOUNT_CIPHER_KIND_V1, mode: storage.mode, content: registryRow.content },
        predecessorHistory => openPromptLibraryContentV1({ ...storage, key: 'registry-sources', content: registryRow.content, predecessorHistory }));
      if (opened.status !== 'opened' || opened.record.key !== 'registry-sources') throw new Error('saved_secret_reference_catalog_unavailable');
      census.registrySources = registryRow.revision; catalogs.registrySources = opened.record.value;
    } else if (registryRow.status !== 'absent') throw new Error('saved_secret_reference_catalog_unavailable');
    const references = listSavedSecretReferenceCatalogRefsV1({ ...catalogs, profileRecords: [] });
    // A moved MCP server keeps its personal reference until that secret is imported, so it can't stop the import.
    if (references.some(reference => reference.owner !== 'registrySource' && reference.owner !== 'mcp'
      && parseSavedSecretRefV1(reference.secretId).kind !== 'shared_resource')) {
      throw new Error('saved_secret_reference_catalog_unavailable');
    }
    const admitted = await mcp.readStorageContext();
    mcp.assertCurrent(); acp.assertCurrent(); providers.assertCurrent(); connected.assertCurrent(); remoteHosts.assertCurrent();
    await notifications.assertCurrent();
    prompts.assertCurrent();
    if (admitted.mode !== storage.mode || !isDeepStrictEqual(admitted.material, storage.material)
      || context && !await context.isCurrent(input.signal)) throw new Error('saved_secret_account_mode_or_identity_changed');
    return { catalogs, census,
      remoteHosts: { revision: remoteHostRevision, resourceRefs: [...new Set(references.filter(reference => reference.owner === 'remoteHost').map(reference => reference.secretId))] },
      notificationChannels: { revision: notificationRevision, resourceRefs: [...new Set(references.filter(reference => reference.owner === 'notificationChannel').map(reference => reference.secretId))] } };
  } finally { history.dispose(); }
}

export type SavedSecretPromotionOperationResultV1 =
  | Readonly<{ status: 'applied' } & ReturnType<typeof SharedSavedSecretPromoteOutputV1AnswerSchema.parse>>
  | Readonly<{ status: 'conflict' | 'unavailable' }>
  | Readonly<{ status: 'invalid'; authorizationFailure?: ActionFailureCauseV1 }>
  | Readonly<{ status: 'outcome_unknown'; resourceObserved?: true }>;

type SavedSecretCatalogPromotionResultV1 =
  | Exclude<SavedSecretPromotionOperationResultV1, { status: 'applied' }>
  | (Extract<SavedSecretPromotionOperationResultV1, { status: 'applied' }> & Readonly<{
    catalogs: SavedSecretReferenceCatalogsV1;
  }>);

type ConnectedAccountCatalogPromotionResultV1 =
  | Exclude<SavedSecretPromotionOperationResultV1, { status: 'applied' }>
  | (Extract<SavedSecretPromotionOperationResultV1, { status: 'applied' }> & Readonly<{
    record: ConnectedAccountCatalogRecordV1;
    revision?: number;
  }>);

type PreparedSavedSecretV1 = Readonly<{ id: string; record: SavedSecret }>;
type CatalogStorageCaptureV1 = Readonly<{
  mode: 'plain' | 'e2ee';
  material: AccountScopedContentCryptoMaterial | null;
  admittedWritePolicy: AdmittedAccountWritePolicy;
  readPredecessorHistory?: AccountScopedPredecessorHistorySource;
}>;
type CatalogHistory = ReturnType<typeof createAccountScopedStoredContentHistoryReader>;

function openProviderConnectionsWithHistory(
  storage: CatalogStorageCaptureV1, history: CatalogHistory, content: Parameters<typeof openProviderConnectionsContentV1>[0]['content'],
) {
  return history.open({ kind: PROVIDER_CONNECTIONS_ACCOUNT_CIPHER_KIND_V1, mode: storage.mode, content },
    predecessorHistory => openProviderConnectionsContentV1({ ...storage, content, predecessorHistory }));
}

function openConnectedAccountCatalogWithHistory(
  storage: CatalogStorageCaptureV1, history: CatalogHistory, key: ConnectedAccountCatalogRecordV1['key'],
  content: Parameters<typeof openConnectedAccountCatalogContentV1>[0]['content'],
) {
  return history.open({ kind: connectedAccountCatalogCipherKindV1(key), mode: storage.mode, content },
    predecessorHistory => openConnectedAccountCatalogContentV1({ ...storage, key, content, predecessorHistory }));
}

type SavedSecretReferenceProofCaptureV1 = Awaited<ReturnType<typeof captureSavedSecretReferencesForOperation>>;

/** Select new material in an existing Provider authority in the same transaction. */
export async function promoteSavedSecretWithProviderConnectionsCatalog(input: Readonly<{
  credentials: StoredCredentials;
  preparedSavedSecret: PreparedSavedSecretV1;
  providerConnections: Readonly<{ expectedRevision: number | 'absent'; catalog: ProviderConnectionsCatalogV1; sourceSettingsVersion?: number }>;
  operationContext?: SavedSecretOperationContextV1;
  signal?: AbortSignal;
}>): Promise<SavedSecretPromotionOperationResultV1> {
  if (input.providerConnections.sourceSettingsVersion !== undefined) return { status: 'invalid' };
  if (input.operationContext && !input.operationContext.readSnapshot()) return { status: 'unavailable' };
  const store = input.operationContext ? createCliProviderConnectionsStoreForOperation({ operationContext: input.operationContext, signal: input.signal })
    : createCliProviderConnectionsStore(input);
  const result = await promotePreparedSavedSecretsWithCatalog({ ...input, preparedSavedSecrets: [input.preparedSavedSecret],
    expectedRevision: input.providerConnections.expectedRevision,
    catalogs: { profileRecords: [], providerConnections: input.providerConnections.catalog },
    readStorageContext: store.readStorageContext, assertCurrent: store.assertCurrent,
    readRevision: async (storage, history) => {
      const row = await store.readRow();
      if (row.status === 'absent') return 'absent';
      if (row.status === 'deleted') return row.revision;
      if (row.status !== 'present') throw new Error('saved_secret_reference_catalog_unavailable');
      const opened = await openProviderConnectionsWithHistory(storage, history, row.content);
      if (opened.status !== 'opened') throw new Error('saved_secret_reference_catalog_unavailable');
      assertSharedSavedSecretCatalogReferences({ profileRecords: [], providerConnections: opened.catalog });
      return row.revision;
    },
    sealCatalog: (catalogs, storage, capture, expectedRevision) => {
      if (!catalogs.providerConnections) throw new Error('saved_secret_reference_catalog_unavailable');
      return { providerConnections: { expectedRevision, ...capture,
        content: sealProviderConnectionsContentV1({ ...storage, writePolicy: storage.admittedWritePolicy, catalog: catalogs.providerConnections }) } };
    },
    census: expectedRevision => ({ providerConnections: expectedRevision }),
  });
  if (result.status !== 'applied') return result;
  const { catalogs: _catalogs, ...receipt } = result;
  return receipt;
}

/** Connected-account selection is one resource batch plus one typed row CAS. */
export async function promoteSavedSecretsWithConnectedAccountCatalog(input: Readonly<{
  credentials: StoredCredentials;
  preparedSavedSecrets: readonly PreparedSavedSecretV1[];
  connectedAccountCatalog: Readonly<{ expectedRevision: number | 'absent'; record: ConnectedAccountCatalogRecordV1; sourceSettingsVersion?: number }>;
  selectedSecrets?: Parameters<typeof captureSavedSecretReferencesForOperation>[0]['selectedSecrets'];
  operationContext?: SavedSecretOperationContextV1;
  signal?: AbortSignal;
  authorizeRequest?: (request: Readonly<{ method: string; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null;
}>): Promise<ConnectedAccountCatalogPromotionResultV1> {
  if (input.connectedAccountCatalog.sourceSettingsVersion !== undefined) return { status: 'invalid' };
  if (input.operationContext && !input.operationContext.readSnapshot()) return { status: 'unavailable' };
  const store = createCliConnectedAccountCatalogStore(input);
  const { record } = input.connectedAccountCatalog;
  const catalogs: SavedSecretReferenceCatalogsV1 = record.key === 'configurations'
    ? { profileRecords: [], connectedConfigurations: record.value } : { profileRecords: [], connectedPurposes: record.value };
  const result = await promotePreparedSavedSecretsWithCatalog({ ...input, catalogs,
    expectedRevision: input.connectedAccountCatalog.expectedRevision,
    readStorageContext: store.readStorageContext, assertCurrent: store.assertCurrent,
    readRevision: async (storage, history) => {
      const row = await store.readRow(record.key);
      if (row.status === 'absent') return 'absent';
      if (row.status === 'deleted') return row.revision;
      if (row.status !== 'present') throw new Error('saved_secret_reference_catalog_unavailable');
      const opened = await openConnectedAccountCatalogWithHistory(storage, history, record.key, row.content);
      if (opened.status !== 'opened') throw new Error('saved_secret_reference_catalog_unavailable');
      assertSharedSavedSecretCatalogReferences(opened.record.key === 'configurations'
        ? { profileRecords: [], connectedConfigurations: opened.record.value } : { profileRecords: [], connectedPurposes: opened.record.value });
      return row.revision;
    },
    sealCatalog: (catalogs, storage, capture, expectedRevision) => {
      if (record.key === 'configurations') {
        if (!catalogs.connectedConfigurations) throw new Error('saved_secret_reference_catalog_unavailable');
        return { connectedConfigurations: { expectedRevision, ...capture, content: sealConnectedAccountCatalogContentV1({ ...storage, writePolicy: storage.admittedWritePolicy,
          record: { key: record.key, value: catalogs.connectedConfigurations } }) } };
      }
      if (!catalogs.connectedPurposes) throw new Error('saved_secret_reference_catalog_unavailable');
      return { connectedPurposes: { expectedRevision, ...capture, content: sealConnectedAccountCatalogContentV1({ ...storage, writePolicy: storage.admittedWritePolicy,
        record: { key: record.key, value: catalogs.connectedPurposes } }) } };
    },
    census: expectedRevision => record.key === 'configurations'
      ? { connectedConfigurations: expectedRevision } : { connectedPurposes: expectedRevision },
  });
  if (result.status !== 'applied') return result;
  // These are the exact references sealed into the acknowledged transaction.
  const committedRecord: ConnectedAccountCatalogRecordV1 = record.key === 'configurations'
    ? { key: record.key, value: result.catalogs.connectedConfigurations! }
    : { key: record.key, value: result.catalogs.connectedPurposes! };
  const revision = result.catalogRevisions?.[record.key === 'configurations' ? 'connectedConfigurations' : 'connectedPurposes'];
  const { catalogs: _catalogs, ...receipt } = result;
  return { ...receipt, record: committedRecord, ...(typeof revision === 'number' ? { revision } : {}) };
}

function assertSharedSavedSecretCatalogReferences(catalogs: SavedSecretReferenceCatalogsV1): void {
  if (listSavedSecretReferenceCatalogRefsV1(catalogs).some(reference => parseSavedSecretRefV1(reference.secretId).kind !== 'shared_resource')) {
    throw new Error('saved_secret_reference_catalog_unavailable');
  }
}

async function promotePreparedSavedSecretsWithCatalog(input: Readonly<{
  credentials: StoredCredentials; preparedSavedSecrets: readonly PreparedSavedSecretV1[];
  expectedRevision: number | 'absent'; catalogs: SavedSecretReferenceCatalogsV1;
  selectedSecrets?: Parameters<typeof captureSavedSecretReferencesForOperation>[0]['selectedSecrets'];
  operationContext?: SavedSecretOperationContextV1; signal?: AbortSignal;
  authorizeRequest?: (request: Readonly<{ method: string; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null;
  assertCurrent(): void;
  readStorageContext(): Promise<CatalogStorageCaptureV1>;
  readRevision(storage: CatalogStorageCaptureV1, history: CatalogHistory): Promise<number | 'absent'>;
  sealCatalog(catalogs: SavedSecretReferenceCatalogsV1, storage: CatalogStorageCaptureV1,
    capture: SavedSecretReferenceProofCaptureV1, expectedRevision: number): SavedSecretCatalogMutationsV1;
  census(expectedRevision: number): Partial<SavedSecretDomainReferenceCensusV1>;
}>): Promise<SavedSecretCatalogPromotionResultV1> {
  if (input.expectedRevision === 'absent' || input.preparedSavedSecrets.length === 0) return { status: 'invalid' };
  const context = input.operationContext;
  const scopeKey = resolveAccountSettingsScopeKey(input.credentials);
  const accountId = readAccountIdFromToken(input.credentials.token);
  try {
    if (!accountId || context && (context.credentials.token !== input.credentials.token || !await context.isCurrent())) return { status: 'unavailable' };
    const storage = await input.readStorageContext();
    const history = createAccountScopedStoredContentHistoryReader(storage.readPredecessorHistory);
    try {
      if (await input.readRevision(storage, history) !== input.expectedRevision) return { status: 'conflict' };
    } finally {
      history.dispose();
    }
    const snapshot = context ? context.readSnapshot() : getActiveAccountSettingsSnapshot();
    if (!snapshot || snapshot.scopeKey !== scopeKey) return { status: 'unavailable' };
    const records = input.preparedSavedSecrets.map(secret => {
      const record = SavedSecretSchema.parse(secret.record);
      if (record.id !== secret.id) throw new Error('saved_secret_prepared_identity_changed');
      return record;
    });
    if (new Set(records.map(record => record.id)).size !== records.length) return { status: 'invalid' };
    const custody = readAccountSettingsSecretReadCustody(input.credentials);
    let catalogs = input.catalogs;
    const resources = [];
    for (const record of records) {
      const value = readAccountSettingsSecretValue(record.encryptedValue, custody);
      if (value === null) throw new Error('saved_secret_prepared_material_unavailable');
      const resourceId = deriveSavedSecretImportResourceIdV1({ accountId, source: { kind: 'personal-saved-secret', secretId: record.id } });
      catalogs = rewriteSavedSecretReferenceCatalogsV1(catalogs, record.id, formatSharedSavedSecretRefV1(resourceId));
      resources.push(await prepareSavedSecretResourceCreateForOperation({ credentials: input.credentials, accountId, accountMode: storage.mode,
        serverHttpBaseUrl: input.operationContext?.serverHttpBaseUrl, signal: input.signal,
        resourceId, displayName: record.name, kind: record.kind, value }));
    }
    const references = [...new Set(listSavedSecretReferenceCatalogRefsV1(catalogs).map(reference => reference.secretId))];
    assertSharedSavedSecretCatalogReferences(catalogs);
    if (resources.some(resource => !references.includes(formatSharedSavedSecretRefV1(resource.resourceId)))) return { status: 'invalid' };
    const newResourceIds = new Set(resources.map(resource => resource.resourceId));
    const baseUrl = context?.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
    const existing = await runWithServerHttpBaseUrl(baseUrl, () => captureSavedSecretReferencesForOperation({ expectedScopeKey: scopeKey,
      selectedSecrets: input.selectedSecrets,
      references: references.filter(ref => { const parsed = parseSavedSecretRefV1(ref); return parsed.kind === 'shared_resource' && !newResourceIds.has(parsed.resourceId); }),
      operationContext: context, signal: input.signal }));
    const capture: SavedSecretReferenceProofCaptureV1 = { referencedSavedSecretIds: references,
      savedSecretRevisions: references.map(ref => {
        const parsed = parseSavedSecretRefV1(ref);
        if (parsed.kind !== 'shared_resource') throw new Error('saved_secret_reference_revision_unavailable');
        if (newResourceIds.has(parsed.resourceId)) return { resourceId: parsed.resourceId, expectedRevision: 1 };
        const proof = existing.savedSecretRevisions.find(candidate => candidate.resourceId === parsed.resourceId);
        if (!proof) throw new Error('saved_secret_reference_revision_unavailable');
        return proof;
      }) };
    const admitted = await input.readStorageContext();
    input.assertCurrent();
    if (admitted.mode !== storage.mode || !isDeepStrictEqual(admitted.material, storage.material)) return { status: 'unavailable' };
    const mutation = SharedSavedSecretPromoteInputV1Schema.parse({ ...resources[0], additionalSavedSecretResources: resources.slice(1),
      nextSettings: null, profileMutations: [], referenceCensus: { scope: 'catalogs', accountMode: admitted.mode, catalogs: input.census(input.expectedRevision) },
      catalogMutations: input.sealCatalog(catalogs, admitted, capture, input.expectedRevision) });
    const result = await runWithServerHttpBaseUrl(baseUrl, () => promoteSavedSecretResourceForOperation({ expectedScopeKey: scopeKey,
      input: mutation, operationContext: context, signal: input.signal, authorizeRequest: input.authorizeRequest }));
    return result.status === 'applied' ? { ...result, catalogs } : result;
  } catch {
    return { status: 'unavailable' };
  }
}

/** Prepare privately; the incumbent composite transport owns currentness and the only dispatch. */
type SavedSecretPromotionPreparationV1 = Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl?: string;
  signal?: AbortSignal;
  accountId: string;
  accountMode: 'plain' | 'e2ee';
  writePolicy: AdmittedAccountWritePolicy;
  material: AccountScopedContentCryptoMaterial | null;
  rawSettings: Readonly<Record<string, unknown>>;
  expectedSettingsVersion: number;
  referenceCensus: SavedSecretReferenceCensusV1;
  referenceCatalogs?: SavedSecretSourceReferenceCatalogsV1;
  profileCatalog: Extract<ProfileCatalogSnapshotV1, { status: 'ready' }>;
  artifactsById?: ReadonlyMap<string, ArtifactSharingResourceV1>;
  savedSecretRevisions?: SharedSavedSecretPromoteInputV1['profileMutations'][number]['savedSecretRevisions'];
  displayName: string;
  kind: SharedSavedSecretPromoteInputV1['kind'];
  randomBytes?: (length: number) => Uint8Array;
  personalSecretId?: string;
  opaquePresetRewrites?: SavedSecretOpaquePresetRewritesV1;
  opaquePresetReferences?: SavedSecretOpaquePresetReferencesV1;
}>;

type SavedSecretSourcePreparationV1 = Pick<SavedSecretPromotionPreparationV1, 'rawSettings' | 'expectedSettingsVersion' | 'referenceCensus'> & Readonly<{
  source: Awaited<ReturnType<ReturnType<typeof createCliProfileStore>['readSourceSnapshot']>>;
  referenceCatalogs: SavedSecretReferenceCatalogsV1;
}>;
export async function captureSavedSecretSourcePreparationForOperation(input: Readonly<{
  credentials: StoredCredentials;
  expectedScopeKey: string;
  operationContext?: SavedSecretOperationContextV1;
  signal?: AbortSignal;
}>): Promise<SavedSecretSourcePreparationV1> {
  const context = input.operationContext;
  const credentials = context?.credentials ?? input.credentials;
  const baseUrl = context?.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
  const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
  const readSnapshot = () => context ? context.readSnapshot() : getActiveAccountSettingsSnapshot();
  const isCurrent = async () => !input.signal?.aborted && (context
    ? await context.isCurrent(input.signal) && context.readSnapshot()?.scopeKey === input.expectedScopeKey
    : getActiveAccountSettingsSnapshot()?.scopeKey === input.expectedScopeKey
      && getActiveAccountSettingsSnapshotLifetimeToken() === lifetimeToken);
  return runWithServerHttpBaseUrl(baseUrl, async () => {
    if (credentials.token !== input.credentials.token
      || resolveAccountSettingsScopeKey(credentials) !== input.expectedScopeKey || !await isCurrent()) {
      throw new Error('saved_secret_account_lifetime_changed');
    }
    const accountId = readAccountIdFromToken(credentials.token);
    if (!accountId) throw new Error('saved_secret_account_snapshot_unavailable');
    const store = context ? createCliProfileStoreForOperation({ operationContext: context, signal: input.signal })
      : createCliProfileStore({ credentials, signal: input.signal });
    const source = await store.readSourceSnapshot();
    if (context) {
      const ownerSnapshot = context.readSnapshot();
      if (!ownerSnapshot) throw new Error('saved_secret_account_lifetime_changed');
      // Reconcile the invocation with the Home revision this census already read.
      if (source.version > ownerSnapshot.settingsVersion && !await context.replaceAccountSettings({
        ...ownerSnapshot, source: 'network', settings: AccountSettingsSchema.parse(source.raw),
        rawSettings: source.raw, settingsVersion: source.version, loadedAtMs: Date.now(),
        ...readAccountSettingsSecretReadCustody(credentials),
      }, input.signal)) throw new Error('saved_secret_account_lifetime_changed');
    }
    let profileCatalog = await store.readProfileCatalog();
    if (profileCatalog.status !== 'ready' || profileCatalog.source === undefined) {
      throw new Error('saved_secret_profile_catalog_unavailable');
    }
    if (context) {
      if (!await context.commitProfileCatalog({ expectedSettingsVersion: source.version, catalog: profileCatalog })) {
        throw new Error('saved_secret_profile_catalog_unavailable');
      }
      const publishedCatalog = context.readSnapshot()?.profileCatalog;
      if (publishedCatalog?.status !== 'ready' || publishedCatalog.source === undefined) {
        throw new Error('saved_secret_profile_catalog_unavailable');
      }
      profileCatalog = publishedCatalog;
    }
    const domains = await captureSavedSecretReferenceCatalogsForOperation({ credentials, operationContext: context, signal: input.signal });
    const control = profileCatalog.control?.record ?? null;
    const effectiveSource = control && resolveProfileCatalogAuthorityV1({ rawSettings: source.raw, control }) === 'destination'
      ? removeTransferredProfileSourcesV1(source.raw, listTransferredProfileIdsV1(control)) : source.raw;
    const { createCredentialedAccountArtifactStore } = await import('@/api/artifacts/accountArtifactStore');
    const artifactStore = createCredentialedAccountArtifactStore(credentials);
    const artifactsById = await loadAiLaunchProfileArtifacts([
      ...profileCatalog.records.map(row => row.record), ...(Array.isArray(effectiveSource.profiles) ? effectiveSource.profiles : []),
    ], { read: (id, options) => artifactStore.read(id, options) }, input.signal);
    store.assertCurrent();
    if (!await isCurrent() || !readSnapshot()) throw new Error('saved_secret_account_lifetime_changed');
    const artifacts = [...artifactsById.values()].map(artifact => {
      if (!artifact.revision || !artifact.access) throw new Error('saved_secret_artifact_census_unavailable');
      return { artifactId: artifact.artifactId, ...artifact.revision };
    });
    const referenceCatalogs = { ...domains.catalogs, profileRecords: profileCatalog.records.map(row => row.record), artifactsById, profileControl: control };
    listSavedSecretReferenceCatalogRefsV1(referenceCatalogs);
    return {
      rawSettings: source.raw, expectedSettingsVersion: source.version, source, referenceCatalogs,
      referenceCensus: { accountMode: source.mode, profileTransferRevision: profileCatalog.controlRevision,
        catalogs: domains.census, remoteHosts: domains.remoteHosts, notificationChannels: domains.notificationChannels,
        profiles: { referenceGuardRevision: profileCatalog.referenceGuardRevision,
          rows: [...profileCatalog.records.map(row => ({ id: row.record.id, revision: row.revision })), ...(profileCatalog.tombstones ?? [])] },
        ...(artifacts.length ? { artifacts } : {}) },
    };
  });
}

function newSavedSecretResourceId(ownerKey?: Uint8Array, randomBytes: (length: number) => Uint8Array = getRandomBytes): string {
  return ownerKey ? makeOwnedSavedSecretIdV1(ownerKey, randomBytes) : randomUUID();
}

export async function allocateSavedSecretResourceIdForOperation(
  credentials: StoredCredentials, accountMode: 'plain' | 'e2ee',
): Promise<string> {
  if (accountMode === 'plain') return newSavedSecretResourceId();
  return withSavedSecretOwnerKeys(credentials, async ownerKeys => newSavedSecretResourceId(ownerKeys[0]));
}

/** Resource preparation is shared by composite Settings and Remote host transactions. */
export async function prepareSavedSecretResourceCreateForOperation(input: Readonly<{
  credentials: StoredCredentials; accountId: string; accountMode: 'plain' | 'e2ee';
  resourceId?: string; displayName: string; kind: SharedSavedSecretCreateInputV1['kind']; value?: string;
  source?: SavedSecretResourceSourceV1;
  content?: SavedSecretResourceContentV1;
  createdByPlugin?: Readonly<{ pluginId: string; secretId: string }>;
  randomBytes?: (length: number) => Uint8Array;
  serverHttpBaseUrl?: string;
  signal?: AbortSignal;
}>): Promise<SharedSavedSecretCreateInputV1> {
  if (readAccountIdFromToken(input.credentials.token) !== input.accountId) throw new Error('saved_secret_account_mode_or_identity_changed');
  const content = input.content ?? SavedSecretResourceContentV1Schema.parse(input.source
    ? { v: 2 as const, name: input.displayName, kind: input.kind, source: input.source,
        ...(input.createdByPlugin ? { createdByPlugin: input.createdByPlugin } : {}) }
    : { v: 1 as const, name: input.displayName, kind: input.kind, value: input.value!,
        ...(input.createdByPlugin ? { createdByPlugin: input.createdByPlugin } : {}) });
  if (input.accountMode === 'plain') {
    const resourceId = input.resourceId ?? newSavedSecretResourceId();
    return SharedSavedSecretCreateInputV1Schema.parse({
      resourceId, displayName: input.displayName, kind: input.kind, encryptionMode: 'plain',
      storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content }),
      keyEnvelopes: [], accountGrants: [], teamGrants: [], groupGrants: [],
    });
  }
  if (!hasUsableAccountSettingsEncryptionMaterial(input.credentials)) throw new Error('saved_secret_encryption_unavailable');
  const randomBytes = input.randomBytes ?? getRandomBytes;
  const resourceDataKey = randomBytes(32);
  try {
    const { resourceId, storedContent } = await withSavedSecretOwnerKeys(input.credentials, async ownerKeys => {
      const resourceId = input.resourceId ?? newSavedSecretResourceId(ownerKeys[0], randomBytes);
      return { resourceId, storedContent: sealSavedSecretResourceStoredContentV1({
        resourceId, mode: 'e2ee', content, resourceDataKey, randomBytes, ownerKeys,
      }) };
    });
    let keyEnvelopes;
    {
      const endpoint = input.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
      const [census, homeId] = await Promise.all([
        requestCliPrivateLabelRecipientCensus({
          endpoint, token: input.credentials.token, owner: { kind: 'account', accountId: input.accountId },
          recipientCensusPath: PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH, signal: input.signal,
        }),
        readAuthenticatedHomeServerIdentityId({ serverUrl: endpoint, token: input.credentials.token, signal: input.signal }),
      ]);
      if (census.contentEncryptionMode !== 'e2ee' || census.recipients.length !== 1
        || census.recipients[0]?.account.accountId !== input.accountId) {
        throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
      }
      keyEnvelopes = await sealSavedSecretResourceRecipientEnvelopesV1({
        recipients: census.recipients, resourceDataKey, purpose: 'saved-secret', randomBytes,
        homeId, freshKey: true,
        actor: { accountId: input.accountId, readXWingPublicKey: () => readOwnAccountXWingPublicKey(input.credentials) },
        admits: () => false,
      });
    }
    input.signal?.throwIfAborted();
    return SharedSavedSecretCreateInputV1Schema.parse({
      resourceId, kind: input.kind, encryptionMode: 'e2ee',
      storedContent, keyEnvelopes, accountGrants: [], teamGrants: [], groupGrants: [],
    });
  } finally { resourceDataKey.fill(0); }
}

/**
 * The Home removes the old copy in the same request, so nothing is sent before this Account has opened its own new copy
 * and found the original value in it.
 */
async function assertPromotedSecretReopens(input: Pick<SavedSecretPromotionPreparationV1, 'accountId' | 'credentials'>,
  prepared: SharedSavedSecretCreateInputV1, value: string): Promise<void> {
  const { resourceId, storedContent } = prepared;
  const envelope = prepared.keyEnvelopes?.find(candidate => candidate.recipientAccountId === input.accountId);
  const resourceDataKey = prepared.encryptionMode === 'e2ee' && envelope ? await openResourceDataKeyEnvelope({
    credentials: input.credentials, dataEncryptionKey: envelope.encryptedDataKey, purpose: 'saved-secret' }) : null;
  try {
    const reopened = prepared.encryptionMode === 'plain'
      ? openSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', storedContent })
      : resourceDataKey ? openSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee', storedContent, resourceDataKey }) : null;
    if (reopened?.v !== 1 || reopened.value !== value) throw new Error('saved_secret_reopen_mismatch');
  } finally { resourceDataKey?.fill(0); }
}

async function prepareSavedSecretPromotion(input: SavedSecretPromotionPreparationV1, resourceId: string, promoted: Readonly<{
  settings: Readonly<Record<string, unknown>>;
  value: string;
  profileRows?: readonly ProfileCatalogRecordV1[];
}> & SavedSecretSourceReferenceCatalogsV1): Promise<SharedSavedSecretPromoteInputV1> {
  if (readAccountIdFromToken(input.credentials.token) !== input.accountId
    || input.referenceCensus.accountMode !== input.accountMode) {
    throw new Error('saved_secret_account_mode_or_identity_changed');
  }
  if (input.personalSecretId && (!input.opaquePresetRewrites || !input.opaquePresetReferences)) {
    throw new Error('saved_secret_opaque_preset_capture_unavailable');
  }
  const catalog = input.profileCatalog;
  const censusRows = [...catalog.records.map(row => ({ id: row.record.id, revision: row.revision })), ...(catalog.tombstones ?? [])];
  if (catalog.source === undefined || catalog.diagnostics.length > 0
    || catalog.referenceGuardRevision !== input.referenceCensus.profiles.referenceGuardRevision
    || catalog.controlRevision !== (input.referenceCensus.profileTransferRevision ?? 'absent')
    || !isDeepStrictEqual([...censusRows].sort((a, b) => a.id.localeCompare(b.id)),
      [...input.referenceCensus.profiles.rows].sort((a, b) => a.id.localeCompare(b.id)))) {
    throw new Error('saved_secret_profile_census_changed');
  }
  const randomBytes = input.randomBytes ?? getRandomBytes;
  const nextSettings = prepareAccountSettingsV2Content({ credentials: input.credentials,
    raw: promoted.settings, stored: input.rawSettings, envelopeKind: input.accountMode === 'plain' ? 'plain' : 'encrypted', randomBytes,
    writePolicy: input.writePolicy });
  const storage = { mode: input.accountMode, material: input.material, writePolicy: input.writePolicy, randomBytes };
  const preparedResource = await prepareSavedSecretResourceCreateForOperation({
    serverHttpBaseUrl: input.serverHttpBaseUrl, signal: input.signal,
    credentials: input.credentials, accountId: input.accountId, accountMode: input.accountMode,
    displayName: input.displayName, kind: input.kind, randomBytes,
    resourceId, value: promoted.value,
  });
  await assertPromotedSecretReopens(input, preparedResource, promoted.value);
  const artifactsById = input.artifactsById ?? new Map();
  const profileMutations = (promoted.profileRows ?? []).flatMap((row, index) => {
      if (row.record === catalog.records[index]?.record) return [];
      const bindings = readEffectiveProfileSecretBindingsV1(row.record, { artifactsById });
      if (bindings === null) throw new Error('saved_secret_profile_artifact_unavailable');
      const references = [...new Set(Object.values(bindings))];
      const artifact = row.record.definition.kind === 'artifact' ? artifactsById.get(row.record.definition.artifactId) : null;
      if (row.record.definition.kind === 'artifact' && !artifact?.revision) throw new Error('saved_secret_profile_artifact_revision_unavailable');
      const artifactRevision = artifact?.revision ? { artifactId: artifact.artifactId, ...artifact.revision } : null;
      const savedSecretRevisions = references.flatMap(ref => {
        const parsed = parseSavedSecretRefV1(ref);
        if (parsed.kind !== 'shared_resource') return [];
        if (parsed.resourceId === resourceId) return [{ resourceId, expectedRevision: 1 }];
        const proofs = input.savedSecretRevisions?.filter(proof => proof.resourceId === parsed.resourceId) ?? [];
        if (proofs.length !== 1) throw new Error('saved_secret_reference_revision_unavailable');
        return [proofs[0]!];
      });
      return [{ id: row.record.id, operation: catalog.source === 'legacy' && catalog.control?.record.phase !== 'active'
        ? 'import' as const : 'update' as const, expectedRevision: row.revision,
        content: sealProfileRecordContentV1({ ...storage, record: row.record }),
        referencedSavedSecretIds: references, savedSecretRevisions, artifactRevision }];
    });
  const catalogMutations: SavedSecretCatalogMutationsV1 = {};
  const capture = (key: keyof SavedSecretDomainReferenceCatalogsV1) => {
    const expectedRevision = input.referenceCensus.catalogs?.[key];
    if (typeof expectedRevision !== 'number' || input.referenceCatalogs?.[key] === undefined) {
      throw new Error('saved_secret_reference_catalog_census_changed');
    }
    const references = [...new Set(listSavedSecretReferenceCatalogRefsV1({ profileRecords: [], [key]: promoted[key] })
      .map(reference => reference.secretId))];
    const savedSecretRevisions = references.flatMap(ref => {
      const parsed = parseSavedSecretRefV1(ref);
      // A moved MCP server keeps naming a secret that isn't imported; it has no revision to prove.
      if (parsed.kind === 'personal' && key === 'mcp') return [];
      if (parsed.kind !== 'shared_resource') throw new Error('saved_secret_reference_revision_unavailable');
      if (parsed.resourceId === resourceId) return [{ resourceId, expectedRevision: 1 }];
      const proofs = input.savedSecretRevisions?.filter(proof => proof.resourceId === parsed.resourceId) ?? [];
      if (proofs.length !== 1) throw new Error('saved_secret_reference_revision_unavailable');
      return [proofs[0]!];
    });
    return { expectedRevision, referencedSavedSecretIds: references, savedSecretRevisions };
  };
  const changed = (key: keyof SavedSecretDomainReferenceCatalogsV1) => !isDeepStrictEqual(input.referenceCatalogs?.[key], promoted[key]);
  if (promoted.mcp && changed('mcp')) catalogMutations.mcp = { ...capture('mcp'), content: sealMcpServerCatalogContentV1({ ...storage, catalog: promoted.mcp }) };
  if (promoted.acp && changed('acp')) catalogMutations.acp = { ...capture('acp'), content: sealAcpCatalogContentV1({ ...storage, record: promoted.acp }) };
  if (promoted.providerConnections && changed('providerConnections')) catalogMutations.providerConnections = { ...capture('providerConnections'),
    content: sealProviderConnectionsContentV1({ ...storage, catalog: promoted.providerConnections }) };
  if (promoted.connectedConfigurations && changed('connectedConfigurations')) catalogMutations.connectedConfigurations = { ...capture('connectedConfigurations'),
    content: sealConnectedAccountCatalogContentV1({ ...storage, record: { key: 'configurations', value: promoted.connectedConfigurations } }) };
  if (promoted.connectedPurposes && changed('connectedPurposes')) catalogMutations.connectedPurposes = { ...capture('connectedPurposes'),
    content: sealConnectedAccountCatalogContentV1({ ...storage, record: { key: 'purposes', value: promoted.connectedPurposes } }) };
  if (promoted.registrySources && changed('registrySources')) catalogMutations.registrySources = { ...capture('registrySources'),
    content: sealPromptLibraryContentV1({ ...storage, record: { key: 'registry-sources', value: promoted.registrySources } }) };
  const referenceCensus = input.personalSecretId
    ? { ...input.referenceCensus, opaquePresetReferences: input.opaquePresetReferences! }
    : input.referenceCensus;
  return SharedSavedSecretPromoteInputV1Schema.parse({ ...preparedResource,
      expectedSettingsVersion: input.expectedSettingsVersion, nextSettings, referenceCensus, profileMutations,
      ...(input.personalSecretId ? { personalSecretPromotions: [{ personalSecretId: input.personalSecretId, resourceId }],
        opaquePresetRewrites: input.opaquePresetRewrites! } : {}),
      ...(Object.keys(catalogMutations).length ? { catalogMutations } : {}) });
}

/** One atomic import dispatch; the source owner prepares its exact Settings and Profile CAS. */
export async function promoteSavedSecretResourceForOperation(input: Readonly<{
  expectedScopeKey: string;
  input: SharedSavedSecretPromoteInputV1;
  signal?: AbortSignal;
  operationContext?: SavedSecretOperationContextV1;
  authorizeRequest?: (request: Readonly<{ method: string; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null;
}>): Promise<SavedSecretPromotionOperationResultV1> {
  const parsed = SharedSavedSecretPromoteInputV1Schema.safeParse(input.input);
  if (!parsed.success) return { status: 'invalid' };
  const mutation = parsed.data;
  const newResources = [mutation, ...(mutation.additionalSavedSecretResources ?? [])];
  const newResourceIds = new Set(newResources.map(resource => resource.resourceId));
  const context = input.operationContext;
  const captured = context ? context.readSnapshot() : getActiveAccountSettingsSnapshot();
  const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
  const baseUrl = context?.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
  const isCurrent = async () => !input.signal?.aborted && (context ? await context.isCurrent(input.signal)
    && context.readSnapshot()?.scopeKey === input.expectedScopeKey
    : getActiveAccountSettingsSnapshot()?.scopeKey === input.expectedScopeKey
      && getActiveAccountSettingsSnapshotLifetimeToken() === lifetimeToken);
  if (!captured || captured.scopeKey !== input.expectedScopeKey || input.signal?.aborted) return { status: 'unavailable' };
  let token: string;
  try {
    const refreshed = await readSavedSecretCatalogForOperation({
      expectedScopeKey: input.expectedScopeKey, refreshCatalog: true, signal: input.signal,
      operationContext: context,
      references: [...mutation.profileMutations, ...Object.values(mutation.catalogMutations ?? {})].flatMap(row => (row.savedSecretRevisions ?? [])
        .filter(resource => !newResourceIds.has(resource.resourceId))
        .map(resource => ({ ref: formatSharedSavedSecretRefV1(resource.resourceId), revision: resource.expectedRevision }))),
    });
    if (!await isCurrent()) return { status: 'unavailable' };
    // A linked, tombstoned or divergent existing identity is never overwritten.
    if (refreshed.savedSecretResources?.some(resource => newResourceIds.has(resource.resourceId))) return { status: 'conflict' };
    const credentials = context?.credentials ?? await readStoredCredentials();
    const credentialScopeKey = context ? context.readSnapshot()?.scopeKey
      : credentials && resolveAccountSettingsScopeKey(credentials);
    if (!credentials || credentialScopeKey !== input.expectedScopeKey || !await isCurrent()) {
      return { status: 'unavailable' };
    }
    token = credentials.token;
  } catch {
    return { status: 'unavailable' };
  }
  try {
    input.signal?.throwIfAborted();
    if (!await isCurrent()) return { status: 'unavailable' };
    const request = bindHomeDomainActionHttpRequestV1('secrets.shared.promote', mutation);
    const authorization = input.authorizeRequest ? input.authorizeRequest(request) : { Authorization: `Bearer ${token}` };
    if (!authorization) return { status: 'unavailable' };
    const response = await axios.post(`${baseUrl}${request.path}`, request.body, {
      headers: { ...authorization, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() },
      signal: input.signal, validateStatus: () => true,
    });
    if (isAuthenticationStatus(response.status)) {
      const refusal = createAuthenticationHttpStatusError(response.status, 'Saved Secret promotion authorization refused', response.data);
      return { status: 'invalid', authorizationFailure: projectActionFailureCauseV1(refusal, undefined, { allowUnknownErrorCode: true }) };
    }
    if (response.status === 409) return { status: 'conflict' };
    if (response.status === 404) return { status: 'unavailable' };
    if (response.status >= 200 && response.status < 300) {
      const result = SharedSavedSecretPromoteOutputV1AnswerSchema.safeParse(response.data);
      if (result.success && result.data.resourceId === mutation.resourceId) return { status: 'applied', ...result.data };
    } else if (response.status >= 400 && response.status < 500) return { status: 'invalid' };
  } catch (error) {
    if (readAuthenticationStatus(error) !== null) {
      return { status: 'invalid', authorizationFailure: projectActionFailureCauseV1(error) };
    }
    // Once issued, a missing response is not permission to replay the source mutation.
  }
  try {
    if (!await isCurrent()) return { status: 'outcome_unknown' };
    const observed = await readSavedSecretCatalogForOperation({ expectedScopeKey: input.expectedScopeKey, refreshCatalog: true,
      operationContext: context, signal: input.signal });
    if (newResources.every(created => {
      const resource = observed.savedSecretResources?.find(candidate => candidate.resourceId === created.resourceId);
      return resource?.materialStatus === 'ready' && resource.encryptionMode === created.encryptionMode
        && isDeepStrictEqual(resource.storedContent, created.storedContent);
    })) {
      return { status: 'outcome_unknown', resourceObserved: true };
    }
  } catch {
    // Preserve uncertainty while the caller retains its source proof and draft.
  }
  return { status: 'outcome_unknown' };
}

export type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
export { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
export type { HydratedSavedSecretCatalog } from '@/settings/secrets/savedSecretCatalogRead';
export type { SavedSecretOperationReferenceV1 } from '@/settings/secrets/savedSecretCatalogRead';
export { SavedSecretOperationAdmissionError } from '@/settings/secrets/savedSecretCatalogRead';
export { hydrateSavedSecretCatalog } from '@/settings/secrets/savedSecretCatalogRead';
export { readSavedSecretCatalogForOperation } from '@/settings/secrets/savedSecretCatalogRead';
export { captureSavedSecretReferencesForOperation } from '@/settings/secrets/savedSecretCatalogRead';
