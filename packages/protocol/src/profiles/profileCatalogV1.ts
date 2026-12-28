import { createAccountScopedStoredContentHistoryReader, type AccountScopedContentCryptoMaterial, type ReadAccountScopedPredecessorHistory } from '../crypto/accountScopedCipher.js';
import type { ProfileRecordV1, ProfileRowsListResponseV1, ProfileRowReadWithTransferV1 } from './profileRecordV1.js';
import { ProfileReferenceGuardReadResponseV1Schema, openProfileRecordContentV1, PROFILE_RECORD_ACCOUNT_SCOPED_BLOB_KIND_V1 } from './profileRecordV1.js';
import { openProfileTransferContentV1, type ProfileTransferControlV1, type ProfileTransferRowReadResponseV1 } from './profileTransferV1.js';
import { PROFILE_TRANSFER_ACCOUNT_SCOPED_BLOB_KIND_V1 } from './profileTransferSchemaV1.js';
import { resolveProfileCatalogAuthorityV1 } from './read.js';
import { prepareRetainedProfileAttachmentsV1, hasRetainedProfileAttachmentsV1, type RetainedProfileAttachmentConversionV1 } from './convertRetainedProfileAttachmentsV1.js';
import { retainAccountRoleArtifactV1 } from '../prompts/roles/accountRoleActions.js';

type ProfileAttachmentMigrationV1 = RetainedProfileAttachmentConversionV1 & Readonly<{
  beforeWrite?(catalog: Extract<ProfileCatalogSnapshotV1, { status: 'partial' }>): Promise<boolean>;
  writeRecord(record: ProfileRecordV1, expectedRevision: number): Promise<
    Readonly<{ status: 'updated'; revision: number }> | Readonly<{ status: 'unavailable' | 'conflict' }>>;
}>;

export type ProfileCatalogRecordV1 = Readonly<{ record: ProfileRecordV1; revision: number }>;
export type ProfileCatalogTombstoneV1 = Readonly<{ id: string; revision: number }>;
export type ProfileCatalogDiagnosticV1 = Readonly<{
  id: string;
  revision: number;
  reason: 'invalid-stored-content' | 'identity-mismatch' | 'unreadable-content';
}>;
export type ProfileCatalogUnavailableReasonV1 =
  | 'account-not-found' | 'account-inconsistent' | 'account-mode-mismatch'
  | 'encryption-material-unavailable' | 'invalid-stored-content' | 'invalid-reference'
  | 'reference-conflict' | 'incomplete-pages' | 'unauthorized' | 'forbidden'
  | 'unsupported' | 'unreachable' | 'failed' | 'scope-retired' | 'cancelled';

type ProfileCatalogInventoryV1 = Readonly<{
      records: readonly ProfileCatalogRecordV1[];
      tombstones?: readonly ProfileCatalogTombstoneV1[];
      diagnostics: readonly ProfileCatalogDiagnosticV1[];
      referenceGuardRevision: number | 'absent';
      authority: 'inactive' | 'active';
      /** Captured read selection; absent on a pure row/reference census, never a persisted phase. */
      source?: 'destination' | 'legacy';
      legacyProfiles?: unknown;
      control: Readonly<{ record: ProfileTransferControlV1; revision: number }> | null;
      controlRevision: number | 'absent';
}>;

/** An incomplete inventory is display/repair data, never runtime or mutation authority. */
export type ProfileCatalogSnapshotV1 =
  | Readonly<{ status: 'loading' }>
  | Readonly<{ status: 'unavailable'; reason: ProfileCatalogUnavailableReasonV1 }>
  | (ProfileCatalogInventoryV1 & Readonly<{ status: 'ready' }>)
  | (ProfileCatalogInventoryV1 & Readonly<{ status: 'partial' }>);

/** Open only an addressed destination record. Missing membership or retained
 * source authority still goes through the incumbent shared/builtin catalog. */
export async function openActiveProfileCatalogRecordV1(input: Readonly<{
    id: string;
    mode: 'plain' | 'e2ee';
    material: AccountScopedContentCryptoMaterial | null;
    readPredecessorHistory?: ReadAccountScopedPredecessorHistory;
    capture: ProfileRowReadWithTransferV1;
}>): Promise<Readonly<{ status: 'opened'; row: ProfileCatalogRecordV1 }>
    | Readonly<{ status: 'catalog-required' }>
    | Readonly<{ status: 'unavailable'; reason: ProfileCatalogUnavailableReasonV1 }>> {
  const { row, transferControl } = input.capture;
  if (row.status !== 'present' && row.status !== 'absent' && row.status !== 'deleted') {
    return { status: 'unavailable', reason: row.status };
  }
  if (transferControl.status !== 'present') {
    if (transferControl.status === 'deleted') return { status: 'catalog-required' };
    if (transferControl.status !== 'absent') return { status: 'unavailable', reason: transferControl.status };
  }
  const history = createAccountScopedStoredContentHistoryReader(input.readPredecessorHistory);
  try {
    if (transferControl.status === 'present') {
      const control = await history.open({ ...input, kind: PROFILE_TRANSFER_ACCOUNT_SCOPED_BLOB_KIND_V1, content: transferControl.content },
        predecessorHistory => openProfileTransferContentV1({ ...input, content: transferControl.content, predecessorHistory }));
      if (control.status !== 'opened') return control;
      if (control.record.phase !== 'active') return { status: 'catalog-required' };
    }
    if (row.status !== 'present') return { status: 'catalog-required' };
    const opened = await history.open({ ...input, kind: PROFILE_RECORD_ACCOUNT_SCOPED_BLOB_KIND_V1, content: row.content },
      predecessorHistory => openProfileRecordContentV1({ ...input, expectedId: input.id, content: row.content, predecessorHistory }));
    if (opened.status !== 'opened') return opened;
    if (hasRetainedProfileAttachmentsV1(opened.record)) return { status: 'catalog-required' };
    return { status: 'opened', row: { revision: row.revision, record: opened.record } };
  } finally {
    history.dispose();
  }
}

type ProfileCatalogLoadInputV1 = Readonly<{
  mode: 'plain' | 'e2ee';
  material: AccountScopedContentCryptoMaterial | null;
  readPredecessorHistory?: ReadAccountScopedPredecessorHistory;
  readPage(cursor?: string): Promise<ProfileRowsListResponseV1>;
  readReferenceGuard(): Promise<ReturnType<typeof ProfileReferenceGuardReadResponseV1Schema.parse>>;
  readTransfer(): Promise<ProfileTransferRowReadResponseV1>;
  /** Genuine captured predecessor baseline; omitted for pure conversion/reference censuses. */
  readSource?: () => Promise<unknown>;
  rowsAuthoritative?: true;
  /** Runtime projections opt in; reference/transfer censuses remain read-only. */
  attachmentMigration?: ProfileAttachmentMigrationV1;
  signal?: AbortSignal;
}>;

export async function loadProfileCatalogV1(input: ProfileCatalogLoadInputV1): Promise<ProfileCatalogSnapshotV1> {
  const history = createAccountScopedStoredContentHistoryReader(input.readPredecessorHistory);
  try {
    return await readProfileCatalogV1(input, history);
  } finally {
    history.dispose();
  }
}

async function readProfileCatalogV1(input: ProfileCatalogLoadInputV1,
  history: ReturnType<typeof createAccountScopedStoredContentHistoryReader>): Promise<ProfileCatalogSnapshotV1> {
  if (input.mode === 'e2ee' && input.material === null) {
    return { status: 'unavailable', reason: 'encryption-material-unavailable' };
  }
  if (input.mode === 'plain' && input.material !== null) {
    return { status: 'unavailable', reason: 'account-mode-mismatch' };
  }
  const records: ProfileCatalogRecordV1[] = [];
  const tombstones: ProfileCatalogTombstoneV1[] = [];
  const diagnostics: ProfileCatalogDiagnosticV1[] = [];
  const ids = new Set<string>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  let referenceGuardRevision: number | 'absent' | undefined;
  let complete = true;
  let transfer: ProfileTransferRowReadResponseV1 | undefined;
  do {
    if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
    const page = await input.readPage(cursor);
    if (page.status !== 'listed') return { status: 'unavailable', reason: page.status };
    if (!transfer) transfer = page.transferControl;
    else if (JSON.stringify(transfer) !== JSON.stringify(page.transferControl)) return { status: 'unavailable', reason: 'reference-conflict' };
    complete &&= page.complete;
    referenceGuardRevision ??= page.referenceGuardRevision;
    if (referenceGuardRevision !== page.referenceGuardRevision) {
      return { status: 'unavailable', reason: 'reference-conflict' };
    }
    diagnostics.push(...page.diagnostics);
    for (const row of page.rows) {
      if (ids.has(row.id)) {
        diagnostics.push({ id: row.id, revision: row.revision, reason: 'identity-mismatch' });
        continue;
      }
      ids.add(row.id);
      if (row.content === null) {
        tombstones.push({ id: row.id, revision: row.revision });
        continue;
      }
      const opened = await history.open({ ...input, kind: PROFILE_RECORD_ACCOUNT_SCOPED_BLOB_KIND_V1, content: row.content },
        predecessorHistory => openProfileRecordContentV1({ ...input, expectedId: row.id, content: row.content, predecessorHistory }));
      if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
      if (opened.status === 'unavailable') {
        if (opened.reason !== 'invalid-stored-content') return opened;
        diagnostics.push({ id: row.id, revision: row.revision, reason: opened.reason });
      } else {
        records.push({ record: opened.record, revision: row.revision });
      }
    }
    if (page.nextCursor === null) {
      break;
    }
    if (cursors.has(page.nextCursor)) {
      return { status: 'unavailable', reason: 'incomplete-pages' };
    }
    cursors.add(page.nextCursor);
    cursor = page.nextCursor;
  } while (true);
  // The census pages carry the guard revision and transfer control from their own read
  // snapshot. Fence that cut once: now, or after the legacy source read when one follows.
  if (!transfer || referenceGuardRevision === undefined) return { status: 'unavailable', reason: 'incomplete-pages' };
  let guard: Readonly<{ status: 'ready'; revision: number | 'absent' }> = { status: 'ready', revision: referenceGuardRevision };
  let currentTransfer: ProfileTransferRowReadResponseV1 = transfer;
  const transferContent = transfer.status === 'present' ? transfer.content : null;
  const pageControl = transferContent
    ? await history.open({ ...input, kind: PROFILE_TRANSFER_ACCOUNT_SCOPED_BLOB_KIND_V1, content: transferContent },
      predecessorHistory => openProfileTransferContentV1({ ...input, content: transferContent, predecessorHistory })) : null;
  if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
  const pageControlActive = pageControl?.status === 'opened' && pageControl.record.phase === 'active';
  // The active single page is the whole destination read snapshot. Across pages,
  // keep checking that no other Account writer overtook the enumeration.
  if (pageControlActive ? cursor !== undefined : !input.readSource) {
    const [read, checkedTransfer] = await Promise.all([input.readReferenceGuard(), input.readTransfer()]);
    if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
    if (read.status !== 'ready') return { status: 'unavailable', reason: read.status };
    if (read.revision !== referenceGuardRevision) {
      return { status: 'unavailable', reason: 'reference-conflict' };
    }
    guard = read;
    currentTransfer = checkedTransfer;
    if (JSON.stringify(currentTransfer) !== JSON.stringify(transfer)) return { status: 'unavailable', reason: 'reference-conflict' };
  }
  let control: ProfileCatalogInventoryV1['control'] = null;
  let controlRevision: number | 'absent' = 'absent';
  if (currentTransfer.status === 'present') {
    if (!pageControl) return { status: 'unavailable', reason: 'reference-conflict' };
    if (pageControl.status !== 'opened') return pageControl;
    control = { record: pageControl.record, revision: currentTransfer.revision };
    controlRevision = currentTransfer.revision;
  } else if (currentTransfer.status === 'deleted') {
    controlRevision = currentTransfer.revision;
  } else if (currentTransfer.status !== 'absent') {
    return { status: 'unavailable', reason: currentTransfer.status };
  }
  let source: ProfileCatalogInventoryV1['source'];
  let legacyProfiles: unknown;
  if (input.rowsAuthoritative) {
    source = 'destination';
  } else if (control?.record.phase === 'active') {
    source = resolveProfileCatalogAuthorityV1({ rawSettings: undefined, control: control.record });
  } else if (input.readSource) {
    const rawSettings = await input.readSource();
    if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
    // Activation/source cleanup can overtake the baseline read. Never label an
    // earlier empty census native using a later already-cleaned source.
    const [afterGuard, afterTransfer] = await Promise.all([input.readReferenceGuard(), input.readTransfer()]);
    if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
    if (afterGuard.status !== 'ready') return { status: 'unavailable', reason: afterGuard.status };
    if (afterGuard.revision !== guard.revision || JSON.stringify(afterTransfer) !== JSON.stringify(currentTransfer)) {
      return { status: 'unavailable', reason: 'reference-conflict' };
    }
    source = resolveProfileCatalogAuthorityV1({ rawSettings, control: control?.record ?? null });
    if (source === 'legacy' && rawSettings && typeof rawSettings === 'object' && 'profiles' in rawSettings) {
      legacyProfiles = rawSettings.profiles;
    }
  }
  const inventory = { records, tombstones, diagnostics, referenceGuardRevision: guard.revision,
    authority: control?.record.phase === 'active' ? 'active' as const : 'inactive' as const, control, controlRevision,
    ...(source ? { source } : {}), ...(legacyProfiles !== undefined ? { legacyProfiles } : {}) };
  if (complete && diagnostics.length === 0 && input.attachmentMigration
    && (source === 'destination' || control?.record.phase === 'active')) {
    const migration = input.attachmentMigration;
    const pending = records.filter(({ record }) => hasRetainedProfileAttachmentsV1(record));
    if (pending.length && migration.beforeWrite) {
      const projection = { ...inventory, status: 'partial' as const };
      if (!await migration.beforeWrite(projection)) return projection;
    }
    const conversions = [];
    for (const row of pending) {
      if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
      const converted = await prepareRetainedProfileAttachmentsV1(row.record, migration);
      if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
      if (!converted) return { status: 'unavailable', reason: 'invalid-stored-content' };
      conversions.push({ ...converted, revision: row.revision });
    }
    for (const conversion of conversions) {
      if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
      if (conversion.roleArtifact) {
        await retainAccountRoleArtifactV1({ ...migration, ...conversion.roleArtifact, signal: input.signal ?? migration.signal });
        if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
      }
      const written = await migration.writeRecord(conversion.record, conversion.revision);
      if (written.status !== 'updated') return { status: 'unavailable', reason: written.status === 'conflict' ? 'reference-conflict' : 'unreachable' };
    }
    // Updates advance the reference guard. Admit a fresh full census.
    if (pending.length) return readProfileCatalogV1(input, history);
  }
  return { ...inventory, status: complete && diagnostics.length === 0 ? 'ready' : 'partial' };
}
