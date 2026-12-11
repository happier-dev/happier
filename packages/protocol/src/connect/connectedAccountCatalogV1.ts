import { openAccountScopedStoredContentWithHistory, type AccountScopedContentCryptoMaterial, type ReadAccountScopedPredecessorHistory } from '../crypto/accountScopedCipher.js';
import type { AgentConnectedAccountPurposeMigrationDescriptor } from '../account/settings/connectedServicesSettings.js';
import { resolveCatalogRowInitializationV1 } from '../account/settings/catalogRowInitialization.js';
import { transferredAccountSettingsSourceNeedsCleanupV1 } from '../account/settings/accountSettingsLegacyCleanup.js';
import type { ConnectedAccountCatalogUnavailableReasonV1 } from './connectedAccountCatalogSchemasV1.js';
export { ConnectedAccountCatalogUnavailableReasonV1Schema, type ConnectedAccountCatalogUnavailableReasonV1 } from './connectedAccountCatalogSchemasV1.js';
import {
  openConnectedAccountCatalogContentV1, connectedAccountCatalogCipherKindV1, CONNECTED_ACCOUNT_CATALOG_RETAINED_ROOTS_V1,
  CONNECTED_ACCOUNT_CATALOG_TRANSFERRED_ROOTS_V1,
  emptyConnectedAccountCatalogRecordV1, readRetainedConnectedAccountCatalogRecordV1,
  type ConnectedAccountCatalogKeyV1, type ConnectedAccountCatalogRecordV1,
  type ConnectedAccountCatalogDiagnosticV1,
  type ConnectedAccountCatalogRowReadResponseV1, type ConnectedAccountCatalogRowMutationResponseV1,
} from './connectedAccountConfigurationRowsV1.js';

export { CONNECTED_ACCOUNT_CATALOG_RETAINED_ROOTS_V1, emptyConnectedAccountCatalogRecordV1,
  readRetainedConnectedAccountCatalogRecordV1 } from './connectedAccountConfigurationRowsV1.js';
export type ConnectedAccountCatalogSourceCleanupV1 = Readonly<{ status: 'complete' }> | Readonly<{
  status: 'cleanup-pending'; reason: 'source-unavailable' | 'source-conflict' | 'history-incomplete' | 'cancelled';
}>;
export type ConnectedAccountCatalogSnapshotV1 = Readonly<{ status: 'loading' }>
  | Readonly<{ status: 'unavailable'; reason: ConnectedAccountCatalogUnavailableReasonV1 }>
  | Readonly<{ status: 'partial'; authority: 'active' | 'inactive'; revision: number | 'absent';
    record: ConnectedAccountCatalogRecordV1; diagnostics: readonly ConnectedAccountCatalogDiagnosticV1[] }>
  | Readonly<{ status: 'ready'; record: ConnectedAccountCatalogRecordV1; revision: number; cleanup?: ConnectedAccountCatalogSourceCleanupV1 }>;
type ConnectedAccountCatalogSourceSnapshotV1 = Readonly<{ raw: Readonly<Record<string, unknown>>; version: number;
  purposeDefaultAgents?: readonly AgentConnectedAccountPurposeMigrationDescriptor[] | null }>;
export type ConnectedAccountCatalogSourceCutoverV1 = Readonly<{
  cleanup?: 'after-initialization';
  /** A previous pass may have removed the live roots while history cleanup remained pending. */
  sourceCleanupPending?: boolean;
  /** A current source owner can prove cleanup unnecessary; absent rows still initialize. */
  needsSourceCleanup?(): boolean;
  readSourceSnapshot(input: Readonly<{ purpose: 'initialization' | 'cleanup' }>):
    Promise<ConnectedAccountCatalogSourceSnapshotV1>;
  prepareActivationSource?(source: ConnectedAccountCatalogSourceSnapshotV1): Promise<ConnectedAccountCatalogSourceSnapshotV1>;
  initializeRecord(input: Readonly<{ record: ConnectedAccountCatalogRecordV1; expectedRevision: 'absent'; sourceSettingsVersion: number }>):
    Promise<ConnectedAccountCatalogRowMutationResponseV1>;
  replaceSource?(input: Readonly<{ raw: Readonly<Record<string, unknown>>; expectedVersion: number }>): Promise<
    Readonly<{ status: 'applied'; settingsVersion: number }> | Readonly<{ status: 'conflict'; currentSettingsVersion: number }>
    | Readonly<{ status: 'outcomeUnknown'; lastKnownSettingsVersion: number }> | Readonly<{ status: 'rejected' }>>;
  normalizeHistory?(input: Readonly<{ activeTransferredRoots: readonly string[] }>): Promise<
    Readonly<{ status: 'complete' }> | Readonly<{ status: 'cleanup-pending'; versions: readonly number[] }>>;
}>;
type LoadInput = Readonly<{
  key: ConnectedAccountCatalogKeyV1; mode: 'plain' | 'e2ee'; material: AccountScopedContentCryptoMaterial | null; readPredecessorHistory?: ReadAccountScopedPredecessorHistory; signal?: AbortSignal;
  readRow(): Promise<ConnectedAccountCatalogRowReadResponseV1>;
  maintainSource?: false;
  transfer?: ConnectedAccountCatalogSourceCutoverV1;
  onReadyBeforeCleanup?: (catalog: Extract<ConnectedAccountCatalogSnapshotV1, { status: 'ready' }>) => Promise<void>;
  beforeActivation?: (catalog: Extract<ConnectedAccountCatalogSnapshotV1, { status: 'partial' }>) => Promise<boolean>;
  beforeCleanup?: () => Promise<void>;
  hasPendingCleanup?: () => boolean;
}>;

/** Every host decides a published row's remaining source pass from its admitted raw Settings document. */
export function connectedAccountCatalogSourceNeedsCleanupV1(input: Readonly<{
  key: ConnectedAccountCatalogKeyV1;
  rawSettings: Readonly<Record<string, unknown>> | null | undefined;
  cleanupPending: boolean;
}>): boolean {
  return transferredAccountSettingsSourceNeedsCleanupV1({
    rawSettings: input.rawSettings,
    cleanupPending: input.cleanupPending,
    sourceRoots: CONNECTED_ACCOUNT_CATALOG_TRANSFERRED_ROOTS_V1[input.key],
  });
}

export function removeTransferredConnectedAccountCatalogSourcesV1(raw: Readonly<Record<string, unknown>>,
  activeKeys: readonly ConnectedAccountCatalogKeyV1[]): Record<string, unknown> {
  const next = { ...raw };
  for (const key of activeKeys) {
    for (const root of CONNECTED_ACCOUNT_CATALOG_TRANSFERRED_ROOTS_V1[key]) delete next[root];
  }
  return next;
}
async function readDestination(input: LoadInput): Promise<Exclude<ConnectedAccountCatalogSnapshotV1, { status: 'loading' }> | Readonly<{ status: 'absent' }>> {
  if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
  const row = await input.readRow();
  if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
  if (row.status === 'absent') return row;
  if (row.status === 'deleted') return { status: 'ready', record: emptyConnectedAccountCatalogRecordV1(input.key), revision: row.revision };
  if (row.status !== 'present') return { status: 'unavailable', reason: row.status };
  const opened = await openAccountScopedStoredContentWithHistory({ ...input, kind: connectedAccountCatalogCipherKindV1(input.key), content: row.content },
    predecessorHistory => openConnectedAccountCatalogContentV1({ ...input, content: row.content, predecessorHistory }));
  if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
  return opened.status === 'opened' ? { status: 'ready', record: opened.record, revision: row.revision }
    : opened.status === 'partial' ? { ...opened, authority: 'active', revision: row.revision } : opened;
}
async function cleanupSource(input: LoadInput,
  source: Awaited<ReturnType<ConnectedAccountCatalogSourceCutoverV1['readSourceSnapshot']>>): Promise<ConnectedAccountCatalogSourceCleanupV1> {
  const transfer = input.transfer!;
  if (!transfer.replaceSource) return { status: 'cleanup-pending', reason: 'source-unavailable' };
  if (input.signal?.aborted) return { status: 'cleanup-pending', reason: 'cancelled' };
  const root = CONNECTED_ACCOUNT_CATALOG_RETAINED_ROOTS_V1[input.key];
  const transferredRoots = CONNECTED_ACCOUNT_CATALOG_TRANSFERRED_ROOTS_V1[input.key];
  if (Object.hasOwn(source.raw, root) && readRetainedConnectedAccountCatalogRecordV1(source.raw, input.key).status !== 'ready') {
    return { status: 'cleanup-pending', reason: 'source-unavailable' };
  }
  const hasTransferredRoots = transferredRoots.some(root => Object.hasOwn(source.raw, root));
  if (hasTransferredRoots) {
    try {
      const result = await transfer.replaceSource({ raw: removeTransferredConnectedAccountCatalogSourcesV1(source.raw, [input.key]), expectedVersion: source.version });
      if (result.status !== 'applied') return { status: 'cleanup-pending', reason: result.status === 'conflict' ? 'source-conflict' : 'source-unavailable' };
    } catch { return { status: 'cleanup-pending', reason: input.signal?.aborted ? 'cancelled' : 'source-unavailable' }; }
  }
  if (input.signal?.aborted) return { status: 'cleanup-pending', reason: 'cancelled' };
  if (!transferredAccountSettingsSourceNeedsCleanupV1({
    rawSettings: source.raw, sourceRoots: transferredRoots, cleanupPending: transfer.sourceCleanupPending === true,
  })) return { status: 'complete' };
  if (!transfer.normalizeHistory) return { status: 'cleanup-pending', reason: 'history-incomplete' };
  try {
    return (await transfer.normalizeHistory({ activeTransferredRoots: transferredRoots })).status === 'complete'
      ? { status: 'complete' } : { status: 'cleanup-pending', reason: 'history-incomplete' };
  } catch { return { status: 'cleanup-pending', reason: 'history-incomplete' }; }
}
/** The sole-row CAS establishes irreversible authority; malformed or absent proof cannot produce an empty success. */
export async function loadConnectedAccountCatalogV1(input: LoadInput): Promise<ConnectedAccountCatalogSnapshotV1> {
  if (input.mode === 'plain' && input.material !== null) return { status: 'unavailable', reason: 'account-mode-mismatch' };
  if (input.mode === 'e2ee' && !input.material) return { status: 'unavailable', reason: 'encryption-material-unavailable' };
  let destination = await readDestination(input);
  if (destination.status === 'unavailable' || destination.status === 'partial') return destination;
  if (!input.transfer) return destination.status === 'absent' ? { status: 'unavailable', reason: 'authority-not-confirmed' } : destination;
  if (destination.status === 'ready') {
    if (input.transfer.cleanup === 'after-initialization') return destination;
    await input.onReadyBeforeCleanup?.(destination);
    if (input.maintainSource === false || input.hasPendingCleanup?.() || input.transfer.needsSourceCleanup?.() === false) return destination;
  }
  let source: Awaited<ReturnType<ConnectedAccountCatalogSourceCutoverV1['readSourceSnapshot']>>;
  try {
    if (destination.status === 'ready') await input.beforeCleanup?.();
    source = await input.transfer.readSourceSnapshot({ purpose: destination.status === 'absent' ? 'initialization' : 'cleanup' });
  }
  catch { return destination.status === 'ready' ? { ...destination, cleanup: { status: 'cleanup-pending', reason: 'source-unavailable' } }
    : { status: 'unavailable', reason: input.signal?.aborted ? 'cancelled' : 'unreachable' }; }
  if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
  if (destination.status === 'absent') {
    let sourceRecord = readRetainedConnectedAccountCatalogRecordV1(source.raw, input.key);
    if (sourceRecord.status !== 'ready') return sourceRecord.status === 'partial'
      ? { ...sourceRecord, authority: 'inactive', revision: 'absent' } : sourceRecord;
    if (input.beforeActivation && CONNECTED_ACCOUNT_CATALOG_TRANSFERRED_ROOTS_V1[input.key].some(root => Object.hasOwn(source.raw, root))) {
      const projection = { status: 'partial' as const, authority: 'inactive' as const, revision: 'absent' as const,
        record: sourceRecord.record, diagnostics: [] };
      if (!await input.beforeActivation(projection)) return projection;
    }
    if (input.transfer.prepareActivationSource) {
      try {
        const prepared = await input.transfer.prepareActivationSource(source);
        if (prepared.raw !== source.raw) {
          sourceRecord = readRetainedConnectedAccountCatalogRecordV1(prepared.raw, input.key);
          if (sourceRecord.status !== 'ready') return sourceRecord.status === 'partial'
            ? { ...sourceRecord, authority: 'inactive', revision: 'absent' } : sourceRecord;
        }
        source = prepared;
      } catch { return { status: 'unavailable', reason: input.signal?.aborted ? 'cancelled' : 'unreachable' }; }
    }
    let record = sourceRecord.record;
    if (record.key === 'purposes') {
      const { migrateLegacyAgentConnectedAccountPurposeDefaultsForActivation } =
        await import('../account/settings/connectedServicesSettings.js');
      const migrated = migrateLegacyAgentConnectedAccountPurposeDefaultsForActivation({
        settings: {
          connectedServicesDefaultAuthByAgentIdV1: source.raw.connectedServicesDefaultAuthByAgentIdV1,
          connectedServicesAdditionalDefaultAuthByAgentIdV1: source.raw.connectedServicesAdditionalDefaultAuthByAgentIdV1,
        },
        purposeBindings: record.value,
        agents: source.purposeDefaultAgents ?? null,
      });
      if (migrated.status !== 'ready') return migrated;
      record = { key: 'purposes', value: migrated.purposeBindings };
    }
    if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
    const initialized = await resolveCatalogRowInitializationV1({
      initialize: () => input.transfer!.initializeRecord({ record, expectedRevision: 'absent', sourceSettingsVersion: source.version }),
      onUpdated: revision => ({ status: 'ready' as const, record, revision }),
      reread: () => readDestination(input),
      isAborted: () => Boolean(input.signal?.aborted),
      onAborted: () => ({ status: 'unavailable' as const, reason: 'cancelled' as const }),
    });
    destination = initialized.value;
    const receipt = initialized.receipt;
    if (destination.status === 'unavailable' || destination.status === 'partial') return destination;
    if (destination.status === 'absent') return { status: 'unavailable', reason: receipt?.status === 'settings-conflict'
      ? 'source-version-conflict' : receipt && receipt.status !== 'updated' && receipt.status !== 'conflict' ? receipt.status : 'authority-not-confirmed' };
    await input.onReadyBeforeCleanup?.(destination);
  }
  return input.maintainSource === false ? destination : { ...destination, cleanup: await cleanupSource(input, source) };
}
