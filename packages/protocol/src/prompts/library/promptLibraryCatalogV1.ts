import { z } from '../../zodRuntimePolicy.js';
import { AccountScopedContentRootRequiredError, createAccountScopedStoredContentHistoryReader, type AccountScopedContentCryptoMaterial, type AccountScopedPredecessorHistorySource } from '../../crypto/accountScopedCipher.js';
import type { AccountSettingsHistoryLegacyRoleArtifactTransferV1 } from '../../account/settings/accountSettingsApiV2.js';
import { LEGACY_ROLE_GUIDANCE_SETTINGS_ROOTS_V1 } from '../../account/settings/rolesV1Migration.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { PromptStackEntryV1StoredSchema, PromptLibraryStackUpdateInputV1Schema, PromptLibraryStackUpdateResultV1Schema, applyPromptStackIntentV1, readLibraryItemOwnMarkV1, type PromptStackEntryV1 } from './promptStacksV1.js';
import type { ArtifactFolderActionPortV1 } from './promptFolderActionsV1.js';
import { isRegistrySourceAtV1 } from '../../registries/registrySourcesV1.js';
import type { RegistrySourcesMutationV1, RegistrySourcesMutationResultV1 } from '../../registries/registrySourcesMutationV1.js';
import { readStackSkillIdsV1, convertStackSkillEntriesV1, migrateStackSkillRulesV1, unconsumedStackSkillEntriesV1 } from './skills/convertStackSkillEntriesV1.js';
import { isPromptStackSystemAppendPlacementV1 } from './promptPlacementV1.js';
import { PromptLibraryCatalogKeyV1Schema, PromptLibraryRecordV1Schema, StoredPromptLibraryRecordV1Schema, openPromptLibraryContentV1, PROMPT_LIBRARY_ACCOUNT_CIPHER_KIND_V1,
  type PromptLibraryCatalogKeyV1, type PromptLibraryRecordV1, type PromptLibraryRowsListResponseV1Schema,
  type PromptLibraryRowMutationResponseV1Schema, type PromptLibraryRowsInitializationResponseV1 } from './promptLibraryRowsV1.js';

import type { PromptLibraryCatalogUnavailableReasonV1 } from './promptLibraryCatalogUnavailableReasonV1.js';
export type { PromptLibraryCatalogUnavailableReasonV1 } from './promptLibraryCatalogUnavailableReasonV1.js';
export type PromptLibraryCatalogRowV1 = Readonly<{ record: PromptLibraryRecordV1; revision: number }>;
export type PromptLibraryCatalogDiagnosticV1 = Readonly<{ key: PromptLibraryCatalogKeyV1; revision: number | 'absent';
  reason: PromptLibraryCatalogUnavailableReasonV1 }>;
export type PromptLibrarySourceCleanupV1 = Readonly<{ status: 'complete' }> | Readonly<{
  status: 'cleanup-pending'; reason: 'source-unavailable' | 'source-conflict' | 'history-incomplete' | 'artifacts-unavailable' | 'cancelled';
}>;
export type PromptLibraryCatalogSnapshotV1 =
  | Readonly<{ status: 'loading' }>
  | Readonly<{ status: 'unavailable'; reason: PromptLibraryCatalogUnavailableReasonV1 }>
  | Readonly<{ status: 'ready' | 'partial'; rows: readonly PromptLibraryCatalogRowV1[];
      tombstones: readonly Readonly<{ key: PromptLibraryCatalogKeyV1; revision: number }>[];
      diagnostics: readonly PromptLibraryCatalogDiagnosticV1[]; cleanup?: PromptLibrarySourceCleanupV1 }>;

export type PromptLibrarySourceTransferV1 = Readonly<{
  readSourceSnapshot(): Promise<Readonly<{ raw: Readonly<Record<string, unknown>>; version: number }>>;
  /** Every absent row's first authority in one Account write (one fence, one source-version check). */
  initializeRecords(input: Readonly<{ records: readonly PromptLibraryRecordV1[]; sourceSettingsVersion: number }>):
    Promise<PromptLibraryRowsInitializationResponseV1>;
  replaceSource?(input: Readonly<{ raw: Readonly<Record<string, unknown>>; expectedVersion: number }>): Promise<
    Readonly<{ status: 'applied'; settingsVersion: number }> | Readonly<{ status: 'conflict'; currentSettingsVersion: number }>
    | Readonly<{ status: 'outcomeUnknown'; lastKnownSettingsVersion: number }> | Readonly<{ status: 'rejected' }>
    | Readonly<{ status: 'invalid'; reason: 'invalidPreparedMutation' }>>;
  /** The existing Role owner retains documents; this catalog never translates guidance. */
  retainLegacyRoleArtifacts?(raw: Readonly<Record<string, unknown>>): Promise<readonly AccountSettingsHistoryLegacyRoleArtifactTransferV1[]>;
  normalizeHistory?(input: Readonly<{ activeTransferredRoots: readonly string[];
    legacyRoleArtifactTransfers?: readonly AccountSettingsHistoryLegacyRoleArtifactTransferV1[] }>): Promise<
    Readonly<{ status: 'complete' }> | Readonly<{ status: 'cleanup-pending'; versions: readonly number[] }>>;
}>;

type PromptLibraryLoadInputV1 = Readonly<{
  mode: 'plain' | 'e2ee'; material: AccountScopedContentCryptoMaterial | null; readPredecessorHistory?: AccountScopedPredecessorHistorySource; signal?: AbortSignal;
  readRows(): Promise<ReturnType<typeof PromptLibraryRowsListResponseV1Schema.parse>>;
  transfer?: PromptLibrarySourceTransferV1;
  nowMs?: () => number;
  skillMigration?: Readonly<{
    readArtifactHeaders: Parameters<typeof readStackSkillIdsV1>[1]['readArtifactHeaders'];
    writeRecord(input: Readonly<{ record: PromptLibraryRecordV1; expectedRevision: number }>):
      Promise<ReturnType<typeof PromptLibraryRowMutationResponseV1Schema.parse>>;
  }>;
  /** Readable destination authority precedes optional source/history maintenance. */
  onReadyBeforeCleanup?: (catalog: Extract<PromptLibraryCatalogSnapshotV1, { rows: unknown }>) => Promise<void>;
  /** An incumbent captured-lifetime cleanup may already own this maintenance. */
  hasPendingCleanup?: () => boolean;
  deferEmptyInitialization?: true;
  /** Finite reads still activate/migrate destinations, but leave retained-source cleanup to hydration. */
  maintainSource?: false;
  /** A finite reader activates only the rows its transport enumerates. */
  transferKeys?: readonly PromptLibraryCatalogKeyV1[];
}>;

async function readCatalog(input: PromptLibraryLoadInputV1): Promise<PromptLibraryCatalogSnapshotV1> {
  if (input.mode === 'e2ee' && !input.material) return { status: 'unavailable', reason: 'encryption-material-unavailable' };
  if (input.mode === 'plain' && input.material !== null) return { status: 'unavailable', reason: 'account-mode-mismatch' };
  if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
  const response = await input.readRows();
  if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
  if (response.status !== 'listed') return { status: 'unavailable', reason: response.status };
  const history = createAccountScopedStoredContentHistoryReader(input.readPredecessorHistory);
  try {
    const rows: PromptLibraryCatalogRowV1[] = [];
    const tombstones: Array<{ key: PromptLibraryCatalogKeyV1; revision: number }> = [];
    const diagnostics: PromptLibraryCatalogDiagnosticV1[] = [];
    const seen = new Set<PromptLibraryCatalogKeyV1>();
    for (const row of response.rows) {
      if (seen.has(row.key)) return { status: 'unavailable', reason: 'invalid-stored-content' };
      seen.add(row.key);
      if (row.content === null) { tombstones.push({ key: row.key, revision: row.revision }); continue; }
      const opened = await history.open({ ...input, kind: PROMPT_LIBRARY_ACCOUNT_CIPHER_KIND_V1, content: row.content },
        predecessorHistory => openPromptLibraryContentV1({ ...input, key: row.key, content: row.content, predecessorHistory }));
      if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
      if (opened.status === 'opened') rows.push({ record: opened.record, revision: row.revision });
      else if (opened.reason === 'invalid-stored-content') diagnostics.push({ key: row.key, revision: row.revision, reason: opened.reason });
      else return opened;
    }
    return { status: diagnostics.length ? 'partial' : 'ready', rows, tombstones, diagnostics };
  } catch (error) {
    if (!(error instanceof AccountScopedContentRootRequiredError)) throw error;
    return { status: 'unavailable', reason: input.signal?.aborted ? 'cancelled' : 'encryption-material-unavailable' };
  } finally {
    history.dispose();
  }
}

/** Fixed small domains activate in their sole-row CAS; presence or deletion can never reseed. */
export async function loadPromptLibraryCatalogV1(input: PromptLibraryLoadInputV1): Promise<PromptLibraryCatalogSnapshotV1> {
  let catalog = await readCatalog(input);
  if (catalog.status !== 'ready' && catalog.status !== 'partial') return catalog;
  if (!input.transfer) return migrateStackSkills(input, catalog);
  const transfer = input.transfer;
  const occupied = new Set([...catalog.rows.map(row => row.record.key), ...catalog.tombstones.map(row => row.key),
    ...catalog.diagnostics.map(row => row.key)]);
  const maintainSource = input.maintainSource !== false && input.transferKeys === undefined;
  const missing = (input.transferKeys ?? PromptLibraryCatalogKeyV1Schema.options).filter(key => !occupied.has(key));
  if (missing.length === 0) {
    catalog = await migrateStackSkills(input, catalog);
    if (catalog.status !== 'ready' && catalog.status !== 'partial') return catalog;
    if (!maintainSource) {
      await input.onReadyBeforeCleanup?.(catalog);
      return catalog;
    }
  }
  // Complete destination authority needs no retained source to be readable.
  // Publish it before optional Settings/history maintenance can block a demand.
  const publishedBeforeSource = missing.length === 0 && input.onReadyBeforeCleanup !== undefined;
  if (publishedBeforeSource) {
    await input.onReadyBeforeCleanup!(catalog);
    if (input.hasPendingCleanup?.()) return catalog;
  }
  let source: Awaited<ReturnType<PromptLibrarySourceTransferV1['readSourceSnapshot']>>;
  try { source = await transfer.readSourceSnapshot(); }
  catch {
    return { ...catalog, status: missing.length || catalog.status === 'partial' ? 'partial' : 'ready',
      diagnostics: [...catalog.diagnostics, ...missing.map(key => ({ key, revision: 'absent' as const,
        reason: input.signal?.aborted ? 'cancelled' as const : 'unreachable' as const }))],
      cleanup: { status: 'cleanup-pending', reason: input.signal?.aborted ? 'cancelled' : 'source-unavailable' } };
  }
  if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
  const malformed: PromptLibraryCatalogDiagnosticV1[] = [];
  const attempted: PromptLibraryCatalogKeyV1[] = [];
  const failures = new Map<PromptLibraryCatalogKeyV1, PromptLibraryCatalogDiagnosticV1['reason']>();
  const records: PromptLibraryRecordV1[] = [];
  for (const key of missing) {
    const root = PROMPT_LIBRARY_RETAINED_ROOTS_V1[key];
    if (input.deferEmptyInitialization && (root === null || !Object.hasOwn(source.raw, root))) continue;
    const retained = readRetainedPromptLibraryRecordV1(source.raw, key);
    if (retained.status !== 'ready') { malformed.push({ key, revision: 'absent', reason: retained.reason }); continue; }
    attempted.push(key);
    records.push(retained.record);
  }
  // The stack migration can introduce Account skill rules even though Settings never stored that row.
  if (input.deferEmptyInitialization && input.skillMigration && missing.includes('skill-rules')
    && (catalog.rows.some(row => hasLegacyCodingSkills(row.record)) || records.some(hasLegacyCodingSkills))) {
    attempted.push('skill-rules');
    records.push(emptyPromptLibraryRecordV1('skill-rules'));
  }
  let receipt: PromptLibraryRowsInitializationResponseV1 | null = null;
  if (records.length) {
    try { receipt = await transfer.initializeRecords({ records, sourceSettingsVersion: source.version }); }
    catch { for (const key of attempted) failures.set(key, input.signal?.aborted ? 'cancelled' : 'unreachable'); }
    if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
    if (receipt?.status === 'settings-conflict') for (const key of attempted) failures.set(key, 'source-version-conflict');
  }
  let confirmedWrites: PromptLibraryCatalogRowV1[] | undefined;
  if (receipt?.status === 'updated' && receipt.rows.length === records.length) {
    const revisions = new Map(receipt.rows.map(row => [row.key, row.revision]));
    if (records.every(record => revisions.has(record.key))) {
      // The batch CAS commits these same sealed records and returns their revisions.
      confirmedWrites = records.map(record => ({ record: PromptLibraryRecordV1Schema.parse(record), revision: revisions.get(record.key)! }));
    }
  }
  if (confirmedWrites) {
    catalog = { ...catalog, rows: [...catalog.rows, ...confirmedWrites] };
  } else if (attempted.length) {
    // An uncertain write still needs the actual rows, including concurrent winners.
    catalog = await readCatalog(input);
    if (catalog.status !== 'ready' && catalog.status !== 'partial') return catalog;
    const confirmed = new Set([...catalog.rows.map(row => row.record.key), ...catalog.tombstones.map(row => row.key),
      ...catalog.diagnostics.map(row => row.key)]);
    const unconfirmed = attempted.filter(key => !confirmed.has(key));
    if (unconfirmed.length) catalog = { ...catalog, status: 'partial', diagnostics: [...catalog.diagnostics,
      ...unconfirmed.map(key => ({ key, revision: 'absent' as const,
        reason: failures.get(key) ?? 'authority-not-confirmed' as const }))] };
  }
  if (malformed.length) catalog = { ...catalog, status: 'partial', diagnostics: [...catalog.diagnostics, ...malformed] };
  if (missing.length) catalog = await migrateStackSkills(input, catalog);
  if (catalog.status !== 'ready' && catalog.status !== 'partial') return catalog;
  if (!maintainSource) {
    await input.onReadyBeforeCleanup?.(catalog);
    return catalog;
  }
  if (!transfer.replaceSource) return catalog;
  if (!publishedBeforeSource) await input.onReadyBeforeCleanup?.(catalog);
  if (input.hasPendingCleanup?.()) return catalog;
  return { ...catalog, cleanup: await cleanupSource(input, catalog, source) };
}

function hasLegacyCodingSkills(record: PromptLibraryRecordV1): record is Extract<PromptLibraryRecordV1, { key: 'coding' }> {
  return record.key === 'coding' && record.value.entries.some(entry =>
    entry.ref.kind === 'bundle' && isPromptStackSystemAppendPlacementV1(entry.placement));
}

/** Account adds rules while its kept rows retain entry identities; Voice has no destination. */
async function migrateStackSkills(input: PromptLibraryLoadInputV1,
  initial: Extract<PromptLibraryCatalogSnapshotV1, { rows: unknown }>): Promise<PromptLibraryCatalogSnapshotV1> {
  const migration = input.skillMigration;
  if (!migration) return initial;
  let catalog = initial;
  const source = initial.rows.find(row => row.record.key === 'coding');
  if (source && hasLegacyCodingSkills(source.record)) {
    const destination = readPromptLibraryCatalogRecordV1({ catalog: initial, key: 'skill-rules' });
    const unavailable = (): typeof initial => ({ ...initial, status: 'partial',
      diagnostics: [...initial.diagnostics, { key: 'coding', revision: source.revision,
        reason: input.signal?.aborted ? 'cancelled' : 'unreachable' }] });
    if (destination.status !== 'ready' || destination.record.key !== 'skill-rules' || destination.revision === 'absent') catalog = unavailable();
    else {
      const entries = unconsumedStackSkillEntriesV1(source.record.value.entries, { kind: 'account' }, destination.record.value.consumedLegacyEntryIds);
      const classified = await readStackSkillIdsV1(entries, migration);
      if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
      if (classified.status !== 'ready') catalog = unavailable();
      else {
        const value = migrateStackSkillRulesV1(destination.record.value, entries,
          { kind: 'account' }, { ...classified, nowMs: (input.nowMs ?? Date.now)() });
        if (value !== destination.record.value) {
          try {
            const record = { key: 'skill-rules', value } as const;
            const receipt = await migration.writeRecord({ record, expectedRevision: destination.revision });
            if (receipt.status === 'updated' && input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
            catalog = receipt.status === 'updated'
              ? { ...catalog, rows: catalog.rows.map(row => row.record.key === record.key ? { record, revision: receipt.revision } : row) }
              : unavailable();
          } catch { catalog = unavailable(); }
        }
      }
    }
  }
  return dropVoiceStackSkills(input, catalog);
}

/** D32 has no destination identity: drop voice skills through the existing load/transfer CAS. */
async function dropVoiceStackSkills(input: PromptLibraryLoadInputV1, initial: Extract<PromptLibraryCatalogSnapshotV1, { rows: unknown }>): Promise<PromptLibraryCatalogSnapshotV1> {
  const migration = input.skillMigration;
  if (!migration) return initial;
  const source = initial.rows.find(row => row.record.key === 'voice');
  if (!source || source.record.key !== 'voice') return initial;
  const entries = source.record.value.entries;
  if (!entries.some(entry => entry.ref.kind === 'bundle' && isPromptStackSystemAppendPlacementV1(entry.placement))) return initial;
  const read = await readStackSkillIdsV1(entries, migration);
  if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
  const unavailable = (): PromptLibraryCatalogSnapshotV1 => ({ ...initial, status: 'partial',
    diagnostics: [...initial.diagnostics, { key: 'voice', revision: source.revision,
      reason: input.signal?.aborted ? 'cancelled' : 'unreachable' }] });
  if (read.status !== 'ready') return unavailable();
  const converted = convertStackSkillEntriesV1(entries, { kind: 'voice' }, read);
  if (converted.remainingEntries.length === entries.length) return initial;
  try {
    const record = { key: 'voice', value: { ...source.record.value, entries: converted.remainingEntries } } as const;
    const receipt = await migration.writeRecord({ record, expectedRevision: source.revision });
    if (receipt.status === 'updated' && input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
    return receipt.status === 'updated'
      ? { ...initial, rows: initial.rows.map(row => row.record.key === record.key ? { record, revision: receipt.revision } : row) }
      : initial;
  } catch {
    return unavailable();
  }
}

async function cleanupSource(input: PromptLibraryLoadInputV1, catalog: Extract<PromptLibraryCatalogSnapshotV1, { rows: unknown }>,
  source: Awaited<ReturnType<PromptLibrarySourceTransferV1['readSourceSnapshot']>>): Promise<PromptLibrarySourceCleanupV1> {
  const transfer = input.transfer!;
  const active = new Set([...catalog.rows.map(row => row.record.key), ...catalog.tombstones.map(row => row.key)]);
  const raw = { ...source.raw };
  let pending: PromptLibrarySourceCleanupV1 | null = catalog.diagnostics.some(({ key }) => {
    const root = PROMPT_LIBRARY_RETAINED_ROOTS_V1[key];
    return root !== null && Object.hasOwn(raw, root);
  }) ? { status: 'cleanup-pending', reason: 'source-unavailable' } : null;
  let legacyRoleArtifactTransfers: readonly AccountSettingsHistoryLegacyRoleArtifactTransferV1[] | undefined;
  const retiredRoots: string[] = [];
  for (const key of active) {
    if (key === 'coding' || key === 'voice') continue;
    const root = PROMPT_LIBRARY_RETAINED_ROOTS_V1[key];
    if (root === null) continue;
    if (!Object.hasOwn(raw, root)) { retiredRoots.push(root); continue; }
    if (readRetainedPromptLibraryRecordV1(raw, key).status !== 'ready') {
      pending = { status: 'cleanup-pending', reason: 'source-unavailable' }; continue;
    }
    delete raw[root]; retiredRoots.push(root);
  }
  if (Object.hasOwn(raw, 'promptStacksV1')) {
    const parsed = retainedStacks.safeParse(raw.promptStacksV1);
    if (!parsed.success) pending = { status: 'cleanup-pending', reason: 'source-unavailable' };
    else {
      // Profiles own their private stack transfer. Preserve even an explicit empty Profile source arm.
      const next = removeTransferredPromptLibrarySourcesV1(raw, [...active].filter(key => key === 'coding' || key === 'voice'));
      if (!Object.hasOwn(next, 'promptStacksV1')) { delete raw.promptStacksV1; retiredRoots.push('promptStacksV1'); }
      else raw.promptStacksV1 = next.promptStacksV1;
    }
  } else if (active.has('coding') && active.has('voice')) retiredRoots.push('promptStacksV1');
  const hasLegacyGuidance = LEGACY_ROLE_GUIDANCE_SETTINGS_ROOTS_V1.some(root => Object.hasOwn(raw, root));
  if (hasLegacyGuidance && transfer.retainLegacyRoleArtifacts) {
      try {
        legacyRoleArtifactTransfers = await transfer.retainLegacyRoleArtifacts(source.raw);
        delete raw.executionRunsGuidanceEntries; delete raw.executionRunsGuidanceEnabled;
        retiredRoots.push(...LEGACY_ROLE_GUIDANCE_SETTINGS_ROOTS_V1);
      } catch { pending = { status: 'cleanup-pending', reason: 'artifacts-unavailable' }; }
  } else if (hasLegacyGuidance) {
    pending = { status: 'cleanup-pending', reason: 'artifacts-unavailable' };
  }
  if (input.signal?.aborted) return { status: 'cleanup-pending', reason: 'cancelled' };
  if (JSON.stringify(raw) === JSON.stringify(source.raw)) return pending ?? { status: 'complete' };
  try {
    const response = await transfer.replaceSource!({ raw, expectedVersion: source.version });
    if (response.status !== 'applied') return { status: 'cleanup-pending',
      reason: response.status === 'conflict' ? 'source-conflict' : 'source-unavailable' };
  } catch { return { status: 'cleanup-pending', reason: input.signal?.aborted ? 'cancelled' : 'source-unavailable' }; }
  if (transfer.normalizeHistory) {
    try {
      const history = await transfer.normalizeHistory({ activeTransferredRoots: retiredRoots,
        ...(legacyRoleArtifactTransfers === undefined ? {} : { legacyRoleArtifactTransfers }) });
      if (history.status !== 'complete') return { status: 'cleanup-pending', reason: 'history-incomplete' };
    } catch { return { status: 'cleanup-pending', reason: 'history-incomplete' }; }
  } else if (retiredRoots.length && !pending) pending = { status: 'cleanup-pending', reason: 'history-incomplete' };
  return pending ?? { status: 'complete' };
}

export const PROMPT_LIBRARY_RETAINED_ROOTS_V1 = {
  coding: 'promptStacksV1', voice: 'promptStacksV1', folders: 'promptFoldersV1', invocations: 'promptInvocationsV1',
  'external-links': 'promptExternalLinksV1', 'registry-sources': 'promptRegistrySourcesV1', contexts: 'contextSelectionsV1',
  'role-overrides': 'rolesV1', 'skill-rules': null, 'skill-usage': null,
} as const satisfies Readonly<Record<PromptLibraryCatalogKeyV1, string | null>>;

/** Exact source contraction shared by live cleanup and the canonical history owner. */
export function removeTransferredPromptLibrarySourcesV1(source: Readonly<Record<string, unknown>>,
  activeKeys: readonly PromptLibraryCatalogKeyV1[]): Record<string, unknown> {
  const active = new Set(activeKeys);
  const raw = { ...source };
  for (const key of active) {
    const root = PROMPT_LIBRARY_RETAINED_ROOTS_V1[key];
    if (key !== 'coding' && key !== 'voice' && root !== null) delete raw[root];
  }
  const stack = raw.promptStacksV1;
  if (!stack || typeof stack !== 'object' || Array.isArray(stack) || !('surfaces' in stack)) return raw;
  const originalSurfaces = stack.surfaces;
  if (!originalSurfaces || typeof originalSurfaces !== 'object' || Array.isArray(originalSurfaces)) return raw;
  const surfaces: Record<string, unknown> = { ...originalSurfaces };
  if (active.has('coding')) delete surfaces.coding;
  if (active.has('voice')) delete surfaces.voice;
  if (active.has('coding') && active.has('voice') && !Object.hasOwn(surfaces, 'profilesById')) delete raw.promptStacksV1;
  else raw.promptStacksV1 = { ...stack, surfaces };
  return raw;
}

// This read-only predecessor projection has no collection-wide catch: malformed
// retained entries must keep destination activation incomplete.
const retainedStacks = createStoredReadSchema(z.strictObject({ v: z.literal(1), surfaces: z.strictObject({
  coding: z._default(z.array(PromptStackEntryV1StoredSchema), []), voice: z._default(z.array(PromptStackEntryV1StoredSchema), []),
  profilesById: z._default(z.record(z.string(), z.array(PromptStackEntryV1StoredSchema)), {}),
}) }));

export function emptyPromptLibraryRecordV1(key: PromptLibraryCatalogKeyV1, nowMs = Date.now()): PromptLibraryRecordV1 {
  switch (key) {
    case 'coding': case 'voice': return { key, value: { v: 1, scope: { kind: key }, entries: [] } };
    case 'folders': return { key, value: { v: 1, folders: [] } };
    case 'invocations': return { key, value: { v: 1, entries: [] } };
    case 'external-links': return { key, value: { v: 1, links: [] } };
    case 'registry-sources': return { key, value: { v: 2, sources: [], disabledSourceIds: [] } };
    case 'contexts': return { key, value: { v: 1, selectionsByKey: {} } };
    case 'role-overrides': return { key, value: { v: 1, overrides: {} } };
    case 'skill-usage': return { key, value: { v: 1, lastUsedAt: {} } };
    case 'skill-rules': return { key, value: { v: 1, rules: [] } };
  }
}

export function readRetainedPromptLibraryRecordV1(raw: Readonly<Record<string, unknown>>, key: PromptLibraryCatalogKeyV1):
  Readonly<{ status: 'ready'; record: PromptLibraryRecordV1 }> | Readonly<{ status: 'unavailable'; reason: 'invalid-stored-content' }> {
  const root = PROMPT_LIBRARY_RETAINED_ROOTS_V1[key];
  const source = root === null ? undefined : raw[root];
  if (source === undefined) return { status: 'ready', record: emptyPromptLibraryRecordV1(key) };
  let value: unknown = source;
  if (key === 'coding' || key === 'voice') {
    const stacks = retainedStacks.safeParse(source);
    if (!stacks.success) return { status: 'unavailable', reason: 'invalid-stored-content' };
    value = { v: 1, scope: { kind: key }, entries: stacks.data.surfaces[key] };
  } else if (key === 'role-overrides') {
    if (source === null || typeof source !== 'object' || Array.isArray(source)) return { status: 'unavailable', reason: 'invalid-stored-content' };
    value = { ...source, v: 1 };
  }
  const parsed = StoredPromptLibraryRecordV1Schema.safeParse({ key, value });
  return parsed.success ? { status: 'ready', record: parsed.data } : { status: 'unavailable', reason: 'invalid-stored-content' };
}

export function readRetainedPromptLibraryInventoryV1(raw: Readonly<Record<string, unknown>>) {
  const records: PromptLibraryRecordV1[] = [];
  const diagnostics: Array<{ key: PromptLibraryCatalogKeyV1; reason: 'invalid-stored-content' }> = [];
  for (const key of PromptLibraryCatalogKeyV1Schema.options) {
    const read = readRetainedPromptLibraryRecordV1(raw, key);
    if (read.status === 'ready') records.push(read.record);
    else diagnostics.push({ key, reason: read.reason });
  }
  const stacks = raw.promptStacksV1 === undefined ? null : retainedStacks.safeParse(raw.promptStacksV1);
  const profileStacksById: Readonly<Record<string, readonly PromptStackEntryV1[]>> = stacks?.success ? stacks.data.surfaces.profilesById : {};
  return { status: diagnostics.length ? 'partial' as const : 'ready' as const, records, profileStacksById, diagnostics };
}

/** Presence and versioned deletion are irreversible authority; only absence reads retained source. */
export function readPromptLibraryCatalogRecordV1(input: Readonly<{
  catalog: PromptLibraryCatalogSnapshotV1; key: PromptLibraryCatalogKeyV1; rawSettings?: Readonly<Record<string, unknown>>;
}>): Readonly<{ status: 'ready'; record: PromptLibraryRecordV1; revision: number | 'absent'; authority: 'active' | 'inactive' }>
  | Readonly<{ status: 'unavailable'; reason: PromptLibraryCatalogUnavailableReasonV1 | 'loading' }> {
  const { catalog, key } = input;
  if (catalog.status === 'loading') return { status: 'unavailable', reason: 'loading' };
  if (catalog.status === 'unavailable') return catalog;
  const diagnostic = catalog.diagnostics.find(diagnostic => diagnostic.key === key);
  if (diagnostic) return { status: 'unavailable', reason: diagnostic.reason };
  const row = catalog.rows.find(row => row.record.key === key);
  if (row) return { status: 'ready', ...row, authority: 'active' };
  const deleted = catalog.tombstones.find(row => row.key === key);
  if (deleted) return { status: 'ready', record: key === 'skill-rules'
    ? { key, value: { v: 1, rules: [] } } : emptyPromptLibraryRecordV1(key), revision: deleted.revision, authority: 'active' };
  if (!input.rawSettings) return { status: 'unavailable', reason: 'invalid-stored-content' };
  const retained = readRetainedPromptLibraryRecordV1(input.rawSettings, key);
  return retained.status === 'ready' ? { ...retained, revision: 'absent', authority: 'inactive' } : retained;
}

export type PromptLibraryStackActionPortV1 = Pick<ArtifactFolderActionPortV1,
  'serverId' | 'matchesServerId' | 'assertCurrent' | 'readCatalog' | 'writeRecord' | 'readLibraryItem'>;

/** Registry edits share the incumbent Account catalog and its single-row revision CAS. */
export async function updatePromptLibraryRegistrySourcesV1(port: PromptLibraryStackActionPortV1,
  mutation: RegistrySourcesMutationV1, signal?: AbortSignal): Promise<RegistrySourcesMutationResultV1> {
  signal?.throwIfAborted(); port.assertCurrent();
  const projection = await port.readCatalog(signal, 'registry-sources');
  signal?.throwIfAborted(); port.assertCurrent();
  const read = readPromptLibraryCatalogRecordV1({...projection,key:'registry-sources'});
  if(read.status !== 'ready') return read;
  if(read.record.key !== 'registry-sources') return {status:'unavailable',reason:'invalid-stored-content'};
  if(read.authority === 'inactive' && projection.sourceSettingsVersion === undefined) return {status:'unavailable',reason:'source-currentness-unavailable'};
  const value = { ...read.record.value, sources:[...read.record.value.sources], disabledSourceIds:[...read.record.value.disabledSourceIds] };
  if(mutation.kind === 'create') {
    const {source}=mutation;
    const index=value.sources.findIndex(saved=>saved.id===source.id || isRegistrySourceAtV1(saved,source.url,source.format === 'design-md'));
    if(index<0) value.sources.push(source);
    else {
      // Another device saved this address meanwhile: the asked kinds join it, and an equal one needs no write.
      const saved=value.sources[index]!;
      if(saved.format !== source.format) return {status:'conflict',revision:read.revision === 'absent' ? 0 : read.revision};
      const kinds=[...new Set([...saved.kinds,...source.kinds])];
      if(kinds.length === saved.kinds.length) return {status:'updated',revision:read.revision === 'absent' ? 0 : read.revision};
      value.sources[index]={...saved,kinds};
    }
  } else if(mutation.kind === 'setBuiltInEnabled') {
    value.disabledSourceIds=value.disabledSourceIds.filter(id=>id !== mutation.sourceId);
    if(!mutation.enabled) value.disabledSourceIds.push(mutation.sourceId);
  } else {
    const index=value.sources.findIndex(source=>source.id === mutation.sourceId);
    if(index<0) return {status:'invalid',reason:'not_found'};
    if(mutation.kind === 'delete') value.sources.splice(index,1);
    else if(mutation.kind === 'setToken') {
      const source=value.sources[index]!;
      const {token,npmRegistryProfileId,...rest}=source;
      value.sources[index]={...rest,
        ...((mutation.token === undefined ? token : mutation.token) ? {token:(mutation.token === undefined ? token : mutation.token)!}:{}),
        ...((mutation.npmRegistryProfileId === undefined ? npmRegistryProfileId : mutation.npmRegistryProfileId)
          ? {npmRegistryProfileId:(mutation.npmRegistryProfileId === undefined ? npmRegistryProfileId : mutation.npmRegistryProfileId)!}:{}),
      };
    }
    else value.sources[index]={...value.sources[index]!,...(mutation.title !== undefined ? {title:mutation.title} : {}),...(mutation.enabled !== undefined ? {enabled:mutation.enabled} : {}),
      ...(mutation.addKinds ? {kinds:[...new Set([...value.sources[index]!.kinds,...mutation.addKinds])]} : {})};
  }
  signal?.throwIfAborted(); port.assertCurrent();
  const result=await port.writeRecord({record:{key:'registry-sources',value},expectedRevision:read.revision,
    ...(read.authority==='inactive'?{sourceSettingsVersion:projection.sourceSettingsVersion}:{})},signal);
  return result.status==='updated'||result.status==='conflict' ? result : {status:'unavailable',reason:result.status};
}

/** The existing catalog authority supplies source admission and sole-row CAS, not a new stack store. */
export async function updatePromptLibraryStackV1(port: PromptLibraryStackActionPortV1,
  input: z.infer<typeof PromptLibraryStackUpdateInputV1Schema>, signal?: AbortSignal,
): Promise<z.infer<typeof PromptLibraryStackUpdateResultV1Schema>> {
  const assertCurrent = () => { signal?.throwIfAborted(); port.assertCurrent(); };
  assertCurrent();
  const projection = await port.readCatalog(signal, input.surface);
  assertCurrent();
  const read = readPromptLibraryCatalogRecordV1({ ...projection, key: input.surface });
  if (read.status !== 'ready') return read;
  if (read.record.key !== 'coding' && read.record.key !== 'voice') return { status: 'unavailable', reason: 'invalid-stored-content' };
  if (read.revision !== input.expectedRevision) return { status: 'conflict', revision: read.revision === 'absent' ? -1 : read.revision };
  if (read.authority === 'inactive' && projection.sourceSettingsVersion === undefined) {
    return { status: 'unavailable', reason: 'source-currentness-unavailable' };
  }
  let own: true | undefined;
  if (input.intent.kind === 'attach' && port.readLibraryItem) {
    const ref = input.intent.entry.ref;
    if (!ref.serverId || (port.matchesServerId?.(ref.serverId) ?? ref.serverId === port.serverId)) {
      try {
        own = readLibraryItemOwnMarkV1(await port.readLibraryItem(ref.artifactId, signal));
      } catch (error) {
        const code = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined;
        if (code !== 'artifact_encryption_material_unavailable' && code !== 'content_unavailable'
          && code !== 'artifact_content_unavailable' && code !== 'recipient_key_unavailable') throw error;
      }
      assertCurrent();
    }
  }
  const applied = applyPromptStackIntentV1({ promptStack: read.record.value.entries }, input.intent, own);
  if (!applied.ok) return { status: 'invalid', reason: applied.errorCode };
  assertCurrent();
  const result = await port.writeRecord({ record: { key: input.surface, value: { ...read.record.value, entries: [...applied.row.promptStack] } },
    expectedRevision: read.revision,
    ...(read.authority === 'inactive' ? { sourceSettingsVersion: projection.sourceSettingsVersion } : {}),
  }, signal);
  // An acknowledged write stays true after the original lifetime retires; never rebase or replay it.
  if (result.status === 'updated') return { status: 'updated', revision: result.revision };
  if (result.status === 'conflict') return result;
  return { status: 'unavailable', reason: result.status };
}
