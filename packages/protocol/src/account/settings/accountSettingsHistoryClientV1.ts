import { AccountSettingsV2HistoryDetailResponseSchema, AccountSettingsV2HistoryListResponseSchema,
  AccountSettingsV2HistoryMutationRequestSchema, AccountSettingsV2HistoryMutationResponseSchema,
  AccountSettingsHistoryLegacyRoleArtifactTransferV1Schema, AccountSettingsV2HistoryMutationBatchResponseSchema,
  ACCOUNT_SETTINGS_HISTORY_MAX_SNAPSHOTS, ACCOUNT_SETTINGS_V2_HISTORY_MUTATE_BATCH_PATH, ACCOUNT_SETTINGS_V2_HISTORY_MUTATION_MAX_UTF8_BYTES,
  type AccountSettingsV2HistoryMutationEntry, type AccountSettingsV2HistoryMutationResponse } from './accountSettingsApiV2.js';
import { LEGACY_ROLE_GUIDANCE_HISTORY_ROOTS_V1, normalizeTransferredAccountSettingsHistoryV1, readAccountSettingsHistorySavedSecretIdV1, type AccountSettingsHistoryDestinationAuthorityV1 } from './accountSettingsHistoryRestoreV1.js';
import { deriveSavedSecretImportResourceIdV1, readSavedSecretTransferSourceV1, type SavedSecretImportSourceV1 } from './savedSecretMutationOwner.js';
import type { SavedSecretCatalogResourceV1 } from './savedSecretCatalogV1.js';
import type { AccountSettingsStoredContentEnvelope } from './accountSettingsStoredContentEnvelope.js';
import type { AccountSettingsPersistedObject } from './accountSettings.js';
import type { AccountEncryptionCurrentnessResponse } from '../encryptionMode.js';
import type { RecoverySelectedResealHistory } from '../../auth/recoveryHistoryV1.js';
import { createAccountScopedStoredContentHistoryReader, openAccountScopedStoredContentWithHistory, type AccountScopedBlobKind, type AccountScopedContentCryptoMaterial,
  type AccountScopedPredecessorHistorySource } from '../../crypto/accountScopedCipher.js';
import { PROFILE_TRANSFER_ACCOUNT_SCOPED_BLOB_KIND_V1 } from '../../profiles/profileTransferSchemaV1.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { PROFILE_TRANSFER_ROUTE_V1, ProfileTransferRowReadResponseV1Schema, openProfileTransferContentV1 } from '../../profiles/profileTransferV1.js';
import { PROFILE_TRANSFERRED_SOURCE_ROOTS_V1, listTransferredProfileIdsV1 } from '../../profiles/read.js';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryRowsListResponseV1Schema,
  type PromptLibraryCatalogKeyV1 } from '../../prompts/library/promptLibraryRowsV1.js';
import { loadPromptLibraryCatalogV1, PROMPT_LIBRARY_RETAINED_ROOTS_V1 } from '../../prompts/library/promptLibraryCatalogV1.js';
import { PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, ProviderConnectionsRowReadResponseV1Schema,
  openProviderConnectionsContentV1, PROVIDER_CONNECTIONS_ACCOUNT_CIPHER_KIND_V1 } from '../../providers/connections/connectionRowsV1.js';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRowReadResponseV1Schema,
  openAcpCatalogContentV1, ACP_CATALOG_ACCOUNT_CIPHER_KIND_V1 } from '../../acp/catalog/catalogRowsV1.js';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, McpServerCatalogRowReadResponseV1Schema,
  openMcpServerCatalogContentV1, MCP_SERVER_CATALOG_ACCOUNT_CIPHER_KIND_V1 } from '../../mcp/servers/serverRowsV1.js';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1, CONNECTED_ACCOUNT_CATALOG_RETAINED_ROOTS_V1,
  CONNECTED_ACCOUNT_CATALOG_TRANSFERRED_ROOTS_V1, ConnectedAccountCatalogRowReadResponseV1Schema,
  openConnectedAccountCatalogContentV1, CONNECTED_CONFIGURATION_ACCOUNT_CIPHER_KIND_V1, CONNECTED_PURPOSE_ACCOUNT_CIPHER_KIND_V1 } from '../../connect/connectedAccountConfigurationRowsV1.js';
import type { AccountSettingsHistoryPrivateCatalogRevisionsV1 } from './accountSettingsApiV2.js';
import { REMOTE_HOST_ROWS_ROUTE_V1, RemoteHostCatalogRowReadResponseV1Schema,
  REMOTE_HOST_ACCOUNT_CIPHER_KIND_V1, openRemoteHostCatalogContentV1, isCompleteRetainedRemoteHostCatalogV1, readRetainedRemoteHostCatalogV1 } from '../../remoteHosts/remoteHostRecordV1.js';
import { NOTIFICATION_CHANNELS_ROUTE_V1, NotificationChannelCatalogReadResponseV1Schema,
  NOTIFICATION_CHANNELS_CIPHER_KIND_V1, openNotificationChannelCatalogContentV1, isCompleteLegacyNotificationChannelSourceV1,
  readLegacyNotificationChannelInventoryV1 } from './notificationChannelRecordV1.js';
import { prepareLegacyNotificationChannelCatalogV1 } from './notificationChannelCatalogV1.js';
import { hasConfiguredSecretStringValue } from './notificationChannels.js';
import { deriveSettingsSecretsKeySetV1, decryptSecretValueWithKeysV1 } from '../../crypto/settingsSecretStringsV1.js';
import { CONNECTED_PRESENTATION_ROWS_ROUTE_V1, CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1,
  ConnectedPresentationRowReadResponseV1Schema, ConnectedAcknowledgementsRowReadResponseV1Schema,
  openConnectedPresentationContentV1, openConnectedAcknowledgementsContentV1,
  CONNECTED_PRESENTATION_ACCOUNT_CIPHER_KIND_V1, CONNECTED_ACKNOWLEDGEMENTS_ACCOUNT_CIPHER_KIND_V1,
  CONNECTED_PRESENTATION_SOURCE_ROOTS_V1, CONNECTED_ACKNOWLEDGEMENTS_SOURCE_ROOTS_V1,
} from '../../connect/connectedAccountPresentationRowsV1.js';

async function capturePrivateCatalogAuthority(ports: CapturePorts, currentness: AccountEncryptionCurrentnessResponse,
  storage: TransferStorage, roots: Set<string>): Promise<AccountSettingsHistoryPrivateCatalogRevisionsV1> {
  const revisions: AccountSettingsHistoryPrivateCatalogRevisionsV1 = {};
  const { mode } = currentness;
  const { material } = storage;
  const history = createAccountScopedStoredContentHistoryReader(storage.readPredecessorHistory);
  type PrivateRow = Readonly<{ status: string; revision?: number; content?: unknown }>;
  const capture = async (path: string, field: keyof AccountSettingsHistoryPrivateCatalogRevisionsV1, sourceRoots: readonly string[],
    parse: (data: unknown) => PrivateRow, kind: AccountScopedBlobKind,
    open: (input: Readonly<{ mode: 'plain' | 'e2ee'; material: AccountScopedContentCryptoMaterial | null; content: unknown;
      predecessorHistory?: RecoverySelectedResealHistory }>) => Readonly<{ status: string }>,
    successStatus = 'opened') => {
    const response = await ports.request(path, { method: 'GET' });
    await assertCurrent(ports);
    if (response.status === 404) return;
    if (response.status < 200 || response.status >= 300) return ports.unavailable(response.status, 'Private catalog authority unavailable');
    let row: PrivateRow;
    try { row = parse(response.data); }
    catch { return ports.unavailable(0, 'Private catalog authority invalid'); }
    if (row.status === 'absent') return;
    if ((row.status !== 'present' && row.status !== 'deleted') || row.revision === undefined) {
      return ports.unavailable(0, 'Private catalog authority unavailable');
    }
    if (row.status === 'present') {
      const { content } = row;
      const opened = await history.open({ kind, mode, content },
        predecessorHistory => open({ mode, material, content, predecessorHistory }));
      if (opened.status !== successStatus) return ports.unavailable(0, 'Private catalog authority cannot be opened');
    }
    await assertCurrent(ports);
    return { field, revision: row.revision, sourceRoots };
  };
  try {
    const observed = await Promise.all([
      capture(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, 'providerConnections', ['providerSettingsV1'],
        data => ProviderConnectionsRowReadResponseV1Schema.parse(data), PROVIDER_CONNECTIONS_ACCOUNT_CIPHER_KIND_V1, openProviderConnectionsContentV1),
      capture(ACP_CATALOG_ROWS_ROUTE_V1, 'acp', ['acpCatalogSettingsV1'], data => AcpCatalogRowReadResponseV1Schema.parse(data),
        ACP_CATALOG_ACCOUNT_CIPHER_KIND_V1, openAcpCatalogContentV1),
      capture(MCP_SERVER_CATALOG_ROWS_ROUTE_V1, 'mcp', ['mcpServersSettingsV1'], data => McpServerCatalogRowReadResponseV1Schema.parse(data),
        MCP_SERVER_CATALOG_ACCOUNT_CIPHER_KIND_V1, openMcpServerCatalogContentV1),
      ...(['configurations', 'purposes'] as const).map(key => capture(`${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/${key}`,
        key === 'configurations' ? 'connectedConfigurations' : 'connectedPurposes',
        [CONNECTED_ACCOUNT_CATALOG_RETAINED_ROOTS_V1[key], ...CONNECTED_ACCOUNT_CATALOG_TRANSFERRED_ROOTS_V1[key]],
        data => ConnectedAccountCatalogRowReadResponseV1Schema.parse(data),
        key === 'configurations' ? CONNECTED_CONFIGURATION_ACCOUNT_CIPHER_KIND_V1 : CONNECTED_PURPOSE_ACCOUNT_CIPHER_KIND_V1,
        input => openConnectedAccountCatalogContentV1({ ...input, key }))),
      capture(CONNECTED_PRESENTATION_ROWS_ROUTE_V1, 'connectedPresentation', CONNECTED_PRESENTATION_SOURCE_ROOTS_V1,
        data => ConnectedPresentationRowReadResponseV1Schema.parse(data), CONNECTED_PRESENTATION_ACCOUNT_CIPHER_KIND_V1, openConnectedPresentationContentV1),
      capture(CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1, 'connectedAcknowledgements', CONNECTED_ACKNOWLEDGEMENTS_SOURCE_ROOTS_V1,
        data => ConnectedAcknowledgementsRowReadResponseV1Schema.parse(data), CONNECTED_ACKNOWLEDGEMENTS_ACCOUNT_CIPHER_KIND_V1, openConnectedAcknowledgementsContentV1),
      capture(NOTIFICATION_CHANNELS_ROUTE_V1, 'notificationChannels', ['notificationChannelsV1'],
        data => NotificationChannelCatalogReadResponseV1Schema.parse(data), NOTIFICATION_CHANNELS_CIPHER_KIND_V1, openNotificationChannelCatalogContentV1),
      capture(REMOTE_HOST_ROWS_ROUTE_V1, 'remoteHosts', ['remoteHostsV1'],
        data => RemoteHostCatalogRowReadResponseV1Schema.parse(data), REMOTE_HOST_ACCOUNT_CIPHER_KIND_V1, openRemoteHostCatalogContentV1, 'ready'),
    ]);
    await assertCurrent(ports);
    // Keep the authority and checkpoint order stable regardless of network completion order.
    for (const row of observed) {
      if (!row) continue;
      revisions[row.field] = row.revision;
      for (const root of row.sourceRoots) roots.add(root);
    }
    return revisions;
  } finally {
    history.dispose();
  }
}

export type AccountSettingsHistoryCleanupResultV1 = Readonly<{ status: 'complete' }>
  | Readonly<{ status: 'cleanup-pending'; versions: readonly number[] }>;

function historyCurrentnessInputs(currentness: AccountEncryptionCurrentnessResponse) {
  return { settingsVersion: currentness.settingsVersion, mode: currentness.mode,
    signingKeyFingerprint: currentness.signingKeyFingerprint, contentKeyFingerprint: currentness.contentKeyFingerprint,
    accountScopedWriteV2At: currentness.accountScopedWriteV2At ?? null,
    rotatedContentKeyFingerprint: currentness.rotatedContentKeyFingerprint ?? null };
}

type AccountSettingsHistoryNormalizationInputsV1 = Readonly<{
  currentness: ReturnType<typeof historyCurrentnessInputs>;
  destination: Awaited<ReturnType<typeof captureAccountSettingsHistoryDestinationAuthorityV1>>;
  savedSecretRecovery?: AccountSettingsHistorySavedSecretRecoveryV1;
}>;

/** Process-local evidence. Fresh head, transfer and destination reads invalidate it; the Account's
 * unrelated event cursor is not a history input. `completed` is never advanced by an incomplete pass.
 * `settledPending` proves nothing was cleaned: it records a pass that read every row, wrote nothing
 * and hit no transport failure, so the same inputs and inventory would report the same versions.
 * It carries no snapshot content or secret, and the versions stay reported pending. */
export type AccountSettingsHistoryNormalizationCheckpointV1 = {
  completed?: AccountSettingsHistoryNormalizationInputsV1;
  /**
   * Rows whose recorded bytes this process read and found already normalized, per verdict inputs
   * (destination authority, mode and key fingerprints; not the head version). A retained row's bytes
   * change only through a normalize/purge mutation, so a head move re-reads only rows not yet verified
   * instead of the whole inventory. Rows with Saved Secret recovery depend on the head and never enter it.
   */
  verifiedUnchanged?: Map<string, Set<number>>;
  settledPending?: AccountSettingsHistoryNormalizationInputsV1 & Readonly<{
    inventory: readonly number[];
    versions: readonly number[];
  }>;
};

/** Fresh opened source and admitted current resources, not a persisted import ledger. */
export type AccountSettingsHistorySavedSecretRecoveryV1 = Readonly<{
  accountId: string;
  source: Readonly<{ raw: AccountSettingsPersistedObject; version: number }>;
  resources: readonly Pick<SavedSecretCatalogResourceV1, 'resourceId' | 'ownerAccountId' | 'revision' | 'materialStatus'>[];
  /** Existing captured SavedSecret materialization owner; no credential enters the wire proof. */
  resolveResourceValue?(resourceId: string): string | null | Promise<string | null>;
}>;

/** Recovery is fresh captured source/resources, not the identity of a catalog load's closure.
 * Resource revisions bind material; presence of a material resolver is a separate capability. */
export function areAccountSettingsHistoryRecoveryInputsEqualV1(
  a: AccountSettingsHistorySavedSecretRecoveryV1 | undefined,
  b: AccountSettingsHistorySavedSecretRecoveryV1 | undefined,
): boolean {
  if (!a || !b) return a === b;
  return a.accountId === b.accountId && sameStrictJsonValue(a.source, b.source)
    && sameStrictJsonValue(a.resources, b.resources)
    && Boolean(a.resolveResourceValue) === Boolean(b.resolveResourceValue);
}

type TransferStorage = Readonly<{
  material: AccountScopedContentCryptoMaterial | null;
  readPredecessorHistory?: AccountScopedPredecessorHistorySource;
}>;

/** Platform adapters supply captured transport, lifetime and existing crypto owners only. */
export type AccountSettingsHistoryClientPortsV1 = Readonly<{
  request(path: string, input: Readonly<{ method: 'GET' | 'POST'; body?: unknown }>): Promise<Readonly<{ status: number; data: unknown }>>;
  readCurrentness(): Promise<AccountEncryptionCurrentnessResponse>;
  /** Optional live encryption witness paired with an independently observed Settings head. */
  readObservedCurrentness?(): Promise<AccountEncryptionCurrentnessResponse | null>;
  isCurrent(): boolean | Promise<boolean>;
  resolveTransferStorage(currentness: AccountEncryptionCurrentnessResponse): TransferStorage | Promise<TransferStorage>;
  openSnapshot(content: AccountSettingsStoredContentEnvelope, currentness: AccountEncryptionCurrentnessResponse): AccountSettingsPersistedObject | Promise<AccountSettingsPersistedObject>;
  resealSnapshot(
    raw: AccountSettingsPersistedObject,
    recorded: AccountSettingsStoredContentEnvelope,
    currentness: AccountEncryptionCurrentnessResponse,
  ): AccountSettingsStoredContentEnvelope | Promise<AccountSettingsStoredContentEnvelope>;
  unavailable(status: number, message: string): never;
}>;

type CapturePorts = Pick<AccountSettingsHistoryClientPortsV1, 'request' | 'readCurrentness' | 'isCurrent' | 'resolveTransferStorage' | 'unavailable'>;

async function assertCurrent(ports: CapturePorts): Promise<void> {
  if (!await ports.isCurrent()) ports.unavailable(0, 'Captured Account Settings scope retired');
}

/** Dispatch independently guarded rewrites in bounded requests. A missing batch endpoint keeps the point-write path. */
export async function mutateAccountSettingsHistoryVersionsV1(
  ports: Pick<CapturePorts, 'request' | 'isCurrent'>,
  entries: readonly AccountSettingsV2HistoryMutationEntry[],
): Promise<ReadonlyMap<number, AccountSettingsV2HistoryMutationResponse['status']>> {
  const results = new Map<number, AccountSettingsV2HistoryMutationResponse['status']>();
  let batchAvailable = true;
  const encoder = new TextEncoder();
  const framingBytes = encoder.encode(JSON.stringify({ mutations: [] })).byteLength;
  let page: AccountSettingsV2HistoryMutationEntry[] = [];
  let pageBytes = framingBytes;

  const writePage = async (mutations: readonly AccountSettingsV2HistoryMutationEntry[]) => {
    if (!await ports.isCurrent()) return;
    if (mutations.length > 1 && batchAvailable) {
      try {
        const response = await ports.request(ACCOUNT_SETTINGS_V2_HISTORY_MUTATE_BATCH_PATH, { method: 'POST', body: { mutations } });
        if (!await ports.isCurrent()) return;
        if (response.status !== 404 && response.status !== 405) {
          const parsed = AccountSettingsV2HistoryMutationBatchResponseSchema.safeParse(response.data);
          if (response.status >= 200 && response.status < 300 && parsed.success) {
            const requested = new Set(mutations.map(mutation => mutation.version));
            for (const result of parsed.data.results) {
              if (requested.has(result.version)) results.set(result.version, result.status);
            }
          }
          return;
        }
        batchAvailable = false;
      } catch {
        return;
      }
    }
    for (const { version, mutation } of mutations) {
      if (!await ports.isCurrent()) return;
      try {
        const response = await ports.request(`/v2/account/settings/history/${version}/mutate`, { method: 'POST', body: mutation });
        if (!await ports.isCurrent()) return;
        const parsed = AccountSettingsV2HistoryMutationResponseSchema.safeParse(response.data);
        if (response.status >= 200 && response.status < 300 && parsed.success) results.set(version, parsed.data.status);
      } catch {
        // Missing outcomes remain pending. A writer may have committed before the transport failed.
      }
    }
  };

  for (const entry of entries) {
    const bytes = encoder.encode(JSON.stringify(entry)).byteLength;
    if (page.length && (page.length === ACCOUNT_SETTINGS_HISTORY_MAX_SNAPSHOTS
      || pageBytes + bytes + 1 > ACCOUNT_SETTINGS_V2_HISTORY_MUTATION_MAX_UTF8_BYTES)) {
      await writePage(page);
      page = [];
      pageBytes = framingBytes;
    }
    pageBytes += bytes + (page.length ? 1 : 0);
    page.push(entry);
  }
  if (page.length) await writePage(page);
  return results;
}

/**
 * Whether a historical row holds content `recoverSavedSecretHistoryAuthority` can turn into a
 * transfer: personal saved secrets, the legacy inference key, notification channels or remote
 * hosts. Only such a row's verdict depends on the recovery source and resources (current Settings
 * can later stop holding the secret); any other row normalizes the same with or without recovery.
 */
function readsSavedSecretRecovery(raw: AccountSettingsPersistedObject): boolean {
  return (Array.isArray(raw.secrets) && raw.secrets.length > 0)
    || readSavedSecretTransferSourceV1({ inferenceOpenAIKey: raw.inferenceOpenAIKey }).inferenceCredential !== undefined
    || Object.hasOwn(raw, 'notificationChannelsV1') || Object.hasOwn(raw, 'remoteHostsV1');
}

async function recoverSavedSecretHistoryAuthority(raw: AccountSettingsPersistedObject,
  authority: AccountSettingsHistoryDestinationAuthorityV1, settingsVersion: number,
  recovery: AccountSettingsHistorySavedSecretRecoveryV1 | undefined,
  settingsSecretsReadKeys: readonly Uint8Array[],
): Promise<AccountSettingsHistoryDestinationAuthorityV1> {
  // Current-source receipts cannot prove rotated material in a historical snapshot.
  const transfers = (authority.savedSecretTransfers ?? []).filter(transfer => !('source' in transfer
    && (transfer.source.kind === 'remote-host-ssh-credential' || transfer.source.kind === 'notification-channel-signing-secret')));
  const historicalAuthority = { ...authority, savedSecretTransfers: transfers };
  if (!recovery || recovery.source.version !== settingsVersion) return historicalAuthority;
  const currentSecrets = recovery.source.raw.secrets;
  let personalSourceComplete = currentSecrets === undefined || Array.isArray(currentSecrets);
  const currentIds = new Set<string>();
  for (const secret of Array.isArray(currentSecrets) ? currentSecrets : []) {
    const id = readAccountSettingsHistorySavedSecretIdV1(secret);
    // Uncharacterized current material cannot prove that a source is absent.
    if (id === null) personalSourceComplete = false;
    else currentIds.add(id);
  }
  const transferredIds = new Set(transfers.flatMap(transfer => 'savedSecretId' in transfer ? [transfer.savedSecretId] : []));
  const importedResource = (source: SavedSecretImportSourceV1) => {
    const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: recovery.accountId, source });
    return recovery.resources.find(candidate => candidate.resourceId === resourceId
      && candidate.ownerAccountId === recovery.accountId && candidate.materialStatus === 'ready');
  };
  for (const secret of personalSourceComplete && Array.isArray(raw.secrets) ? raw.secrets : []) {
    const id = readAccountSettingsHistorySavedSecretIdV1(secret);
    if (id === null || currentIds.has(id) || transferredIds.has(id)) continue;
    const resource = importedResource({ kind: 'personal-saved-secret', secretId: id });
    if (resource) {
      transfers.push({ savedSecretId: id, resourceId: resource.resourceId, expectedRevision: resource.revision });
      transferredIds.add(id);
    }
  }
  const inference = readSavedSecretTransferSourceV1({ inferenceOpenAIKey: raw.inferenceOpenAIKey }).inferenceCredential;
  const currentInference = readSavedSecretTransferSourceV1({ inferenceOpenAIKey: recovery.source.raw.inferenceOpenAIKey });
  if (inference && currentInference.complete && !currentInference.inferenceCredential
    && !transfers.some(transfer => 'source' in transfer && transfer.source.kind === inference.source.kind)) {
    const resource = importedResource(inference.source);
    if (resource) transfers.push({ source: inference.source, resourceId: resource.resourceId, expectedRevision: resource.revision });
  }
  const currentChannels = Object.hasOwn(recovery.source.raw, 'notificationChannelsV1')
    ? readLegacyNotificationChannelInventoryV1(recovery.source.raw) : null;
  const notificationSourceCleaned = isCompleteLegacyNotificationChannelSourceV1(recovery.source.raw)
    && (currentChannels === null || currentChannels.status === 'ready' && currentChannels.channels.every(channel =>
      channel.kind !== 'webhook' || !hasConfiguredSecretStringValue(channel.signingSecret)));
  if (recovery.resolveResourceValue && authority.activePrivateCatalogRevisions?.notificationChannels !== undefined
    && notificationSourceCleaned && isCompleteLegacyNotificationChannelSourceV1(raw)) {
    const prepared = prepareLegacyNotificationChannelCatalogV1({ accountId: recovery.accountId, raw, settingsSecretsReadKeys });
    if (prepared.status === 'ready') for (const channel of prepared.record.channels) {
      if (channel.kind !== 'webhook' || channel.signingSecretRef === null) continue;
      const source = { kind: 'notification-channel-signing-secret' as const, channelId: channel.id };
      const resource = importedResource(source);
      if (!resource) continue;
      const secret = prepared.signingSecrets.find(candidate => candidate.resourceId === resource.resourceId);
      if (!secret || await recovery.resolveResourceValue(resource.resourceId) !== secret.value) continue;
      if (!transfers.some(transfer => 'source' in transfer && transfer.source.kind === source.kind
        && transfer.source.channelId === source.channelId)) {
        transfers.push({ source, resourceId: resource.resourceId, expectedRevision: resource.revision });
      }
    }
  }
  const currentHosts = Object.hasOwn(recovery.source.raw, 'remoteHostsV1')
    ? readRetainedRemoteHostCatalogV1(recovery.source.raw.remoteHostsV1) : null;
  const hostSourceCleaned = currentHosts === null || currentHosts.status === 'ready'
    && isCompleteRetainedRemoteHostCatalogV1(recovery.source.raw.remoteHostsV1)
    && currentHosts.hosts.every(host => host.ssh.passwordEnc == null && host.ssh.identityPrivateKeyEnc == null);
  if (recovery.resolveResourceValue && authority.activePrivateCatalogRevisions?.remoteHosts !== undefined
    && hostSourceCleaned && isCompleteRetainedRemoteHostCatalogV1(raw.remoteHostsV1)) {
    const historicalHosts = readRetainedRemoteHostCatalogV1(raw.remoteHostsV1);
    if (historicalHosts.status === 'ready') for (const host of historicalHosts.hosts) {
      for (const slot of ['password', 'identityPrivateKey'] as const) {
        const secret = host.ssh[slot === 'password' ? 'passwordEnc' : 'identityPrivateKeyEnc'];
        if (secret == null) continue;
        const source = { kind: 'remote-host-ssh-credential' as const, hostId: host.id, slot };
        const resource = importedResource(source);
        const value = decryptSecretValueWithKeysV1(secret, settingsSecretsReadKeys);
        if (!resource || value === null || await recovery.resolveResourceValue(resource.resourceId) !== value) continue;
        transfers.push({ source, resourceId: resource.resourceId, expectedRevision: resource.revision });
      }
    }
  }
  return { ...authority, savedSecretTransfers: transfers };
}

/** Only an actually opened active control grants Profile history authority. */
export async function captureAccountSettingsHistoryDestinationAuthorityV1(input: Readonly<{
  ports: CapturePorts; currentness?: AccountEncryptionCurrentnessResponse;
  destinationAuthority?: AccountSettingsHistoryDestinationAuthorityV1;
}>): Promise<Readonly<{
  currentness: AccountEncryptionCurrentnessResponse;
  expectedProfileTransferRevision: number | 'absent'; authority: AccountSettingsHistoryDestinationAuthorityV1;
}>> {
  const { ports } = input;
  await assertCurrent(ports);
  const response = await ports.request(PROFILE_TRANSFER_ROUTE_V1, { method: 'GET' });
  await assertCurrent(ports);
  if (response.status < 200 || response.status >= 300) ports.unavailable(response.status, 'Profile transfer authority unavailable');
  const control = ProfileTransferRowReadResponseV1Schema.parse(response.data);
  if (control.status !== 'absent' && control.status !== 'deleted' && control.status !== 'present') {
    return ports.unavailable(0, 'Profile transfer authority unavailable');
  }
  const roots = new Set<string>();
  const legacyRoleArtifactTransfers = input.destinationAuthority?.legacyRoleArtifactTransfers?.map(receipt =>
    AccountSettingsHistoryLegacyRoleArtifactTransferV1Schema.parse(receipt));
  if (legacyRoleArtifactTransfers !== undefined) LEGACY_ROLE_GUIDANCE_HISTORY_ROOTS_V1.forEach(root => roots.add(root));
  const currentness = input.currentness ?? await ports.readCurrentness();
  const { mode } = currentness;
  const storage = await ports.resolveTransferStorage(currentness);
  const { material, readPredecessorHistory } = storage;
  let activeTransferredProfileIds: readonly string[] | undefined;
  if (control.status === 'present') {
    const opened = await openAccountScopedStoredContentWithHistory({ kind: PROFILE_TRANSFER_ACCOUNT_SCOPED_BLOB_KIND_V1,
      mode, content: control.content, readPredecessorHistory },
    predecessorHistory => openProfileTransferContentV1({ mode, material, content: control.content, predecessorHistory }));
    await assertCurrent(ports);
    if (opened.status !== 'opened') return ports.unavailable(0, 'Profile transfer authority cannot be opened');
    if (opened.record.phase === 'active') {
      PROFILE_TRANSFERRED_SOURCE_ROOTS_V1.forEach(root => roots.add(root));
      activeTransferredProfileIds = listTransferredProfileIdsV1(opened.record);
    }
  }
  const promptResponse = await ports.request(PROMPT_LIBRARY_ROWS_ROUTE_V1, { method: 'GET' });
  await assertCurrent(ports);
  let activePromptLibraryKeys: readonly PromptLibraryCatalogKeyV1[] | undefined;
  // A supported older Home without this domain cannot have activated its rows.
  if (promptResponse.status !== 404) {
    if (promptResponse.status < 200 || promptResponse.status >= 300) ports.unavailable(promptResponse.status, 'Prompt catalog authority unavailable');
    const catalog = await loadPromptLibraryCatalogV1({ mode, material, readPredecessorHistory,
      readRows: async () => PromptLibraryRowsListResponseV1Schema.parse(promptResponse.data) });
    await assertCurrent(ports);
    if (catalog.status !== 'ready' && catalog.status !== 'partial') return ports.unavailable(0, 'Prompt catalog authority cannot be opened');
    activePromptLibraryKeys = [...catalog.rows.map(row => row.record.key), ...catalog.tombstones.map(row => row.key)];
    for (const key of activePromptLibraryKeys) {
      const root = PROMPT_LIBRARY_RETAINED_ROOTS_V1[key];
      if (key !== 'coding' && key !== 'voice' && root !== null) roots.add(root);
    }
  }
  const activePrivateCatalogRevisions = await capturePrivateCatalogAuthority(ports, currentness, { material, readPredecessorHistory }, roots);
  return { currentness, expectedProfileTransferRevision: control.status === 'absent' ? 'absent' as const : control.revision,
    authority: { activeTransferredRoots: [...roots], ...(activeTransferredProfileIds === undefined ? {} : { activeTransferredProfileIds }),
      ...(activePromptLibraryKeys === undefined ? {} : { activePromptLibraryKeys }),
      ...(legacyRoleArtifactTransfers === undefined ? {} : { legacyRoleArtifactTransfers }),
      ...(Object.keys(activePrivateCatalogRevisions).length ? { activePrivateCatalogRevisions } : {}),
      ...(input.destinationAuthority?.savedSecretTransfers ? { savedSecretTransfers: input.destinationAuthority.savedSecretTransfers } : {}) } };
}

/** One post-cleanup pass, including the previous document retained by source CAS. */
export async function normalizeAccountSettingsHistoryClientV1(input: Readonly<{
  ports: AccountSettingsHistoryClientPortsV1; destinationAuthority: AccountSettingsHistoryDestinationAuthorityV1;
  /** Original source-cleanup proof; never substitute a newly captured control. */
  expectedProfileTransferRevision?: number | 'absent';
  savedSecretRecovery?: AccountSettingsHistorySavedSecretRecoveryV1;
  checkpoint?: AccountSettingsHistoryNormalizationCheckpointV1;
}>): Promise<AccountSettingsHistoryCleanupResultV1> {
  const { ports } = input;
  const pending = new Set<number>();
  await assertCurrent(ports);
  const observed = input.expectedProfileTransferRevision === undefined ? await ports.readObservedCurrentness?.() : null;
  const currentness = observed ?? await ports.readCurrentness();
  const settingsVersion = currentness.settingsVersion;
  // A read-only scan can use the live observation. A rewrite still establishes
  // its own exact authority before sealing and sends the existing CAS proof.
  let writeAuthority: Promise<boolean> | undefined;
  const admitRewrite = () => writeAuthority ??= observed
    ? ports.readCurrentness().then(exact => sameStrictJsonValue(historyCurrentnessInputs(exact), historyCurrentnessInputs(currentness)))
    : Promise.resolve(true);
  if (settingsVersion === undefined) return ports.unavailable(0, 'Settings currentness unavailable');
  const readList = async () => {
    const response = await ports.request('/v2/account/settings/history', { method: 'GET' });
    await assertCurrent(ports);
    if (response.status < 200 || response.status >= 300) ports.unavailable(response.status, 'History inventory unavailable');
    return AccountSettingsV2HistoryListResponseSchema.parse(response.data).snapshots;
  };
  const inventory = await readList();
  // No historical content consumes destination authority when inventory is
  // empty; explicit source transfer witnesses still follow the full path below.
  if (inventory.length === 0 && input.expectedProfileTransferRevision === undefined) {
    if (input.checkpoint) input.checkpoint.completed = undefined;
    return { status: 'complete' };
  }
  const destination = await captureAccountSettingsHistoryDestinationAuthorityV1({ ...input, currentness });
  const inputs = { currentness: historyCurrentnessInputs(currentness), destination };
  const sameInputs = (evidence: AccountSettingsHistoryNormalizationInputsV1 | undefined) => evidence !== undefined
    && (input.expectedProfileTransferRevision === undefined
      || input.expectedProfileTransferRevision === destination.expectedProfileTransferRevision)
    && areAccountSettingsHistoryRecoveryInputsEqualV1(evidence.savedSecretRecovery, input.savedSecretRecovery)
    && sameStrictJsonValue(evidence.currentness, inputs.currentness)
    && sameStrictJsonValue(evidence.destination, inputs.destination);
  if (sameInputs(input.checkpoint?.completed)) {
    await assertCurrent(ports);
    return { status: 'complete' };
  }
  const settledPending = input.checkpoint?.settledPending;
  const inventoryVersions = inventory.map(snapshot => snapshot.version);
  if (settledPending && sameInputs(settledPending) && sameStrictJsonValue(settledPending.inventory, inventoryVersions)) {
    await assertCurrent(ports);
    return { status: 'cleanup-pending', versions: settledPending.versions };
  }
  if (input.checkpoint) { input.checkpoint.completed = undefined; input.checkpoint.settledPending = undefined; }
  if (input.expectedProfileTransferRevision !== undefined
    && input.expectedProfileTransferRevision !== destination.expectedProfileTransferRevision) {
    return { status: 'cleanup-pending', versions: inventory.map(snapshot => snapshot.version).sort((a, b) => a - b) };
  }
  // Only a pass decided by its captured inputs and recorded bytes may be repeated by reference.
  let settled = true;
  // Only what `normalizeTransferredAccountSettingsHistoryV1` reads decides a row's verdict.
  // Catalog and transfer revisions are CAS evidence for a mutation, not verdict inputs, so a
  // destination edit on another device must not discard every row already verified clean.
  const { activePrivateCatalogRevisions: _revisions, legacyRoleArtifactTransfers, ...verdictAuthority } = destination.authority;
  // Saved-secret recovery can only add transfers for rows that hold such content, so a recovery
  // pass keeps only rows without it, under its own key: a row verified without recovery may still
  // hold a secret that a recovery pass must re-check.
  const verdictKey = input.checkpoint ? JSON.stringify({
    mode: inputs.currentness.mode, signingKeyFingerprint: inputs.currentness.signingKeyFingerprint,
    contentKeyFingerprint: inputs.currentness.contentKeyFingerprint,
    authority: { ...verdictAuthority, legacyRoleArtifactTransfers: legacyRoleArtifactTransfers !== undefined },
    ...(input.savedSecretRecovery === undefined ? {} : { savedSecretRecovery: true }) }) : null;
  let verified: Set<number> | null = null;
  if (verdictKey !== null) {
    const verdicts = input.checkpoint!.verifiedUnchanged ??= new Map();
    verified = verdicts.get(verdictKey) ?? new Set();
    verdicts.set(verdictKey, verified);
  }
  const mutations: AccountSettingsV2HistoryMutationEntry[] = [];
  for (const snapshot of inventory) {
    if (verified?.has(snapshot.version)) continue;
    let decidedByRecordedBytes = false;
    try {
      await assertCurrent(ports);
      const detailResponse = await ports.request(`/v2/account/settings/history/${snapshot.version}`, { method: 'GET' });
      await assertCurrent(ports);
      if (detailResponse.status < 200 || detailResponse.status >= 300) ports.unavailable(detailResponse.status, 'History snapshot unavailable');
      const detail = AccountSettingsV2HistoryDetailResponseSchema.parse(detailResponse.data);
      if (detail.content === null) { verified?.add(snapshot.version); continue; }
      decidedByRecordedBytes = true;
      const raw = await ports.openSnapshot(detail.content, currentness);
      decidedByRecordedBytes = false;
      const material = input.savedSecretRecovery?.resolveResourceValue && (Object.hasOwn(raw, 'notificationChannelsV1') || Object.hasOwn(raw, 'remoteHostsV1'))
        ? (await ports.resolveTransferStorage(currentness)).material : null;
      const authority = await recoverSavedSecretHistoryAuthority(raw, destination.authority,
        settingsVersion, input.savedSecretRecovery, material && material.type !== 'contentRoot' ? deriveSettingsSecretsKeySetV1(material).readKeys : []);
      const application = normalizeTransferredAccountSettingsHistoryV1(raw, authority);
      if (application.status === 'invalid') { pending.add(snapshot.version); continue; }
      if (application.cleanupPending) pending.add(snapshot.version);
      if (application.status === 'unchanged') {
        if (!application.cleanupPending && !(input.savedSecretRecovery && readsSavedSecretRecovery(raw))) verified?.add(snapshot.version);
        continue;
      }
      settled = false;
      if (!await admitRewrite()) { pending.add(snapshot.version); continue; }
      const content = await ports.resealSnapshot(application.raw, detail.content, currentness);
      const mutation = AccountSettingsV2HistoryMutationRequestSchema.parse({
        expectedSettingsVersion: currentness.settingsVersion,
        expectedProfileTransferRevision: destination.expectedProfileTransferRevision,
        expectedEncryptionCurrentness: { mode: currentness.mode, signingKeyFingerprint: currentness.signingKeyFingerprint,
          contentKeyFingerprint: currentness.contentKeyFingerprint }, expectedContent: detail.content,
        operation: { kind: 'normalize', removedRoots: authority.activeTransferredRoots, content,
          ...(authority.activeTransferredProfileIds === undefined ? {} : { transferredProfileIds: authority.activeTransferredProfileIds }),
          ...(authority.activePromptLibraryKeys === undefined ? {} : { transferredPromptLibraryKeys: authority.activePromptLibraryKeys }),
          ...(authority.savedSecretTransfers ? { savedSecretTransfers: authority.savedSecretTransfers } : {}),
          ...(authority.legacyRoleArtifactTransfers === undefined ? {} : {
            legacyRoleArtifactTransfers: authority.legacyRoleArtifactTransfers }),
          ...(authority.activePrivateCatalogRevisions === undefined ? {} : {
            transferredPrivateCatalogRevisions: authority.activePrivateCatalogRevisions }) },
      });
      mutations.push({ version: snapshot.version, mutation });
    } catch {
      await assertCurrent(ports);
      if (!decidedByRecordedBytes) settled = false;
      pending.add(snapshot.version);
    }
  }
  const results = await mutateAccountSettingsHistoryVersionsV1(ports, mutations);
  await assertCurrent(ports);
  for (const { version } of mutations) {
    const status = results.get(version);
    if (status !== 'applied' && status !== 'unchanged') pending.add(version);
  }
  // One admitted capture: every mutation above carried it as CAS, so a moved head,
  // key or transfer refused its write. A Settings write during the scan can only
  // add a retained row, which this final inventory reports; a later transfer runs
  // its own normalization. Inputs moved at the next run's capture miss the checkpoint.
  const latest = await readList();
  // Retention and exact-version purge can remove a row after the initial list.
  // Only a fresh inventory proves it gone; a still-listed 404 remains unresolved.
  const retained = new Set(latest.map(snapshot => snapshot.version));
  for (const version of pending) if (!retained.has(version)) pending.delete(version);
  // Versions are never reused, so evidence for a row retention dropped can never be consulted again.
  for (const [key, rows] of input.checkpoint?.verifiedUnchanged ?? []) {
    for (const version of rows) if (!retained.has(version)) rows.delete(version);
    if (rows.size === 0 && key !== verdictKey) input.checkpoint!.verifiedUnchanged!.delete(key);
  }
  const known = new Set(inventory.map(snapshot => snapshot.version));
  latest.forEach(snapshot => { if (!known.has(snapshot.version)) pending.add(snapshot.version); });
  if (pending.size === 0 && input.checkpoint) input.checkpoint.completed = { ...inputs, savedSecretRecovery: input.savedSecretRecovery };
  const versions = [...pending].sort((a, b) => a - b);
  if (versions.length > 0 && settled && input.checkpoint && sameStrictJsonValue(latest.map(snapshot => snapshot.version), inventoryVersions)) {
    input.checkpoint.settledPending = { ...inputs, savedSecretRecovery: input.savedSecretRecovery, inventory: inventoryVersions, versions };
  }
  return versions.length ? { status: 'cleanup-pending', versions } : { status: 'complete' };
}
