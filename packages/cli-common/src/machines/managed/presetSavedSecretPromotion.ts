import {
  SavedSecretOpaquePresetReferencesV1Schema,
  SavedSecretOpaquePresetRewritesV1Schema,
  type SavedSecretOpaquePresetReferencesV1,
  type SavedSecretOpaquePresetRewritesV1,
} from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import {
  isManagedOpaquePresetReadV1,
  type ManagedMachineReadV1,
} from '@happier-dev/protocol/machines/managed/actionsV1';
import {
  createManagedMachinePresetSavedSecretSourceReferenceRewriteV1,
  createManagedMachinePresetSavedSecretReferenceRewriteV1,
  projectManagedMachinePresetForRecipientV1,
  readManagedMachinePresetSavedSecretUseV1,
  rewriteManagedMachinePresetSavedSecretReferencesV1,
  withManagedMachinePresetRecipientDataKeyV1,
  type ManagedMachinePresetContentV1,
  type ManagedMachinePresetRecipientProjectionV1,
  type ManagedMachinePresetSavedSecretReferenceRewriteV1,
  type ManagedMachinePresetSavedSecretUseV1,
} from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import {
  type ManagedMachinePresetRecipientCensusInputV1,
  type ManagedMachinePresetRecipientCensusResultV1,
  type ManagedMachinePresetV1,
} from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

/** Home transport and captured Account custody stay with the concrete UI/CLI host. */
export type ManagedMachinePresetSavedSecretReferenceReaderV1 = Readonly<{
  listPresets(cursor?: string): Promise<Readonly<{
    presets: readonly ManagedMachinePresetV1[];
    cursor?: string;
  }> | null>;
  /** The capture contract is exactly one active and one archived Home list. */
  listManaged(archived: boolean): Promise<readonly ManagedMachineReadV1[] | null>;
}>;

export type ManagedMachinePresetSavedSecretPromotionReaderV1 = ManagedMachinePresetSavedSecretReferenceReaderV1 & Readonly<{
  accountId: string;
  readRecipientCensus(input: ManagedMachinePresetRecipientCensusInputV1): Promise<ManagedMachinePresetRecipientCensusResultV1 | null>;
  /** Opens only one exact caller-relative projection at the already-captured key boundary. */
  open(input: Readonly<{
    presetId: string;
    mode: 'plain' | 'e2ee';
    projection: ManagedMachinePresetRecipientProjectionV1;
  }>): ManagedMachinePresetContentV1 | null | Promise<ManagedMachinePresetContentV1 | null>;
  openE2eeDataKey?: (encryptedDataKey: string) => Promise<Uint8Array | null>;
  readXWingPublicKey?: () => Promise<Uint8Array | null | undefined>;
  /** The helper never retains a key; the caller owns copied-key disposal/currentness. */
  withE2eeAccountKey<TResult>(operation: (key: Readonly<{
    accountId: string;
    accountKey: Uint8Array;
  }>) => TResult): TResult | null | Promise<TResult | null>;
}>;

export type ManagedMachinePresetSavedSecretPromotionCaptureV1 =
  | Readonly<{
      kind: 'ready';
      opaquePresetReferences: SavedSecretOpaquePresetReferencesV1;
      rewrites: SavedSecretOpaquePresetRewritesV1;
    }>
  | Readonly<{ kind: 'unavailable' }>;

export type SavedSecretUnreadableReferencesWarningV1 = Readonly<{
  code: 'unreadable_references';
  count: number;
  consequence: 'secret_unavailable';
}>;

export type ManagedMachinePresetSavedSecretReferenceCaptureV1 =
  | Readonly<{ kind: 'ready'; opaquePresetReferences: SavedSecretOpaquePresetReferencesV1;
      /** Every saved Preset that uses it, also one only its cloud runs do: deleting stays allowed for that one. */
      presetUses: readonly ManagedMachinePresetSavedSecretUseV1[];
      warning?: SavedSecretUnreadableReferencesWarningV1 }>
  | Readonly<{ kind: 'unavailable' }>;

function unavailable(): Readonly<{ kind: 'unavailable' }> {
  return { kind: 'unavailable' };
}

function throwIfAborted(signal?: AbortSignal): void {
  signal?.throwIfAborted();
}

type SavedSecretPromotionInventoryV1 = Readonly<{
  presets: readonly ManagedMachinePresetV1[];
  activeRows: readonly ManagedMachineReadV1[];
  archivedRows: readonly ManagedMachineReadV1[];
  opaquePresetReferences: SavedSecretOpaquePresetReferencesV1;
}>;

/**
 * One current-Home raw inventory proves the opaque records covered by source
 * deletion. It deliberately never opens private content or requests key data.
 */
async function captureSavedSecretPromotionInventoryV1(params: Readonly<{
  homeId: string;
  reader: ManagedMachinePresetSavedSecretReferenceReaderV1;
  signal?: AbortSignal;
}>): Promise<SavedSecretPromotionInventoryV1 | null> {
  throwIfAborted(params.signal);
  const readAllPresets = async (): Promise<ManagedMachinePresetV1[] | null> => {
    const collected: ManagedMachinePresetV1[] = [];
    const presetIds = new Set<string>();
    let cursor: string | undefined;
    do {
      throwIfAborted(params.signal);
      const page = await params.reader.listPresets(cursor);
      throwIfAborted(params.signal);
      if (page === null) return null;
      for (const preset of page.presets) {
        if (preset.homeId !== params.homeId || presetIds.has(preset.id)) return null;
        presetIds.add(preset.id);
        collected.push(preset);
      }
      cursor = page.cursor;
    } while (cursor !== undefined);
    return collected;
  };
  const [presets, activeRows, archivedRows] = await Promise.all([
    readAllPresets(),
    params.reader.listManaged(false),
    params.reader.listManaged(true),
  ]);
  throwIfAborted(params.signal);
  if (presets === null || activeRows === null || archivedRows === null) return null;

  const snapshots: SavedSecretOpaquePresetReferencesV1['snapshots'] = [];
  const managedIds = new Set<string>();
  for (const read of [...activeRows, ...archivedRows]) {
    if (!isManagedOpaquePresetReadV1(read)) continue;
    const { machine } = read;
    if (machine.homeId !== params.homeId || managedIds.has(machine.id)) return null;
    managedIds.add(machine.id);
    snapshots.push({ managedId: machine.id, presetId: machine.preset.id });
  }
  const references = SavedSecretOpaquePresetReferencesV1Schema.safeParse({
    presets: presets.map(preset => ({ presetId: preset.id })),
    snapshots,
  });
  return references.success ? { presets, activeRows, archivedRows, opaquePresetReferences: references.data } : null;
}

const SAVED_SECRET_PROMOTION_CONCURRENCY = 8;

async function mapWithBoundedConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
  shouldStop?: () => boolean,
): Promise<Array<R | undefined>> {
  if (items.length === 0) return [];
  const results = new Array<R | undefined>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (!shouldStop?.()) {
      const index = nextIndex++;
      if (index >= items.length) return;
      results[index] = await worker(items[index]!, index);
    }
  }));
  return results;
}

/** Discover every use at the keyholding caller and report the setup references that block deletion. */
export async function captureManagedMachinePresetSavedSecretReferencesV1(params: Readonly<{
  homeId: string;
  resourceRef: string;
  reader: Pick<ManagedMachinePresetSavedSecretPromotionReaderV1, 'accountId' | 'listPresets' | 'listManaged' | 'open'>;
  signal?: AbortSignal;
}>): Promise<ManagedMachinePresetSavedSecretReferenceCaptureV1> {
  const inventory = await captureSavedSecretPromotionInventoryV1(params);
  if (!inventory) return unavailable();
  const references: SavedSecretOpaquePresetReferencesV1 = { presets: [], snapshots: [] };
  const presetUses: ManagedMachinePresetSavedSecretUseV1[] = [];
  let unreadableCount = 0;
  const { presets } = inventory;
  const opaqueReads = [...inventory.activeRows, ...inventory.archivedRows].filter(isManagedOpaquePresetReadV1);
  const openTasks: Array<
    | Readonly<{ kind: 'preset'; preset: ManagedMachinePresetV1 }>
    | Readonly<{ kind: 'snapshot'; read: typeof opaqueReads[number] }>
  > = [
    ...presets.map((preset) => ({ kind: 'preset' as const, preset })),
    ...opaqueReads.map((read) => ({ kind: 'snapshot' as const, read })),
  ];
  const openUses = await mapWithBoundedConcurrency(
    openTasks,
    SAVED_SECRET_PROMOTION_CONCURRENCY,
    async (task): Promise<'unreadable' | ManagedMachinePresetSavedSecretUseV1 | null> => {
      throwIfAborted(params.signal);
      if (task.kind === 'preset') {
        const projection = projectSourcePreset(task.preset, params.reader.accountId);
        if (!projection) return 'unreadable';
        const content = await params.reader.open({ presetId: task.preset.id, mode: task.preset.contentEncryptionMode, projection });
        throwIfAborted(params.signal);
        if (!content) return 'unreadable';
        return readManagedMachinePresetSavedSecretUseV1({ ...content, id: task.preset.id, archivedAt: task.preset.archivedAt }, params.resourceRef);
      }
      const content = await params.reader.open({
        presetId: task.read.machine.preset.id,
        mode: task.read.machine.preset.contentEncryptionMode,
        projection: task.read.presetContent,
      });
      throwIfAborted(params.signal);
      if (!content) return 'unreadable';
      return readManagedMachinePresetSavedSecretUseV1({ ...content, id: task.read.machine.preset.id }, params.resourceRef);
    },
    () => Boolean(params.signal?.aborted),
  );
  throwIfAborted(params.signal);
  for (let index = 0; index < presets.length; index++) {
    const use = openUses[index];
    if (use === 'unreadable') unreadableCount++;
    else if (use) {
      presetUses.push(use);
      const preset = presets[index]!;
      const ownedEncryptedPreset = preset.contentEncryptionMode === 'e2ee'
        && preset.owner.kind === 'account' && preset.owner.accountId === params.reader.accountId;
      if (use.setup && !ownedEncryptedPreset) references.presets.push({ presetId: use.presetId });
    }
  }
  const personalPresetIds = new Set(presets.filter(preset => preset.owner.kind === 'account').map(preset => preset.id));
  const snapshotOffset = presets.length;
  for (let index = 0; index < opaqueReads.length; index++) {
    const use = openUses[snapshotOffset + index];
    if (use === 'unreadable') unreadableCount++;
    else if (use?.setup) {
      const { machine } = opaqueReads[index]!;
      const ownedEncryptedSnapshot = machine.preset.contentEncryptionMode === 'e2ee'
        && machine.custodianAccountId === params.reader.accountId && personalPresetIds.has(machine.preset.id);
      if (!ownedEncryptedSnapshot) references.snapshots.push({ managedId: machine.id, presetId: machine.preset.id });
    }
  }
  return { kind: 'ready', opaquePresetReferences: references, presetUses,
    ...(unreadableCount ? { warning: { code: 'unreadable_references' as const, count: unreadableCount,
      consequence: 'secret_unavailable' as const } } : {}) };
}

function recipientCensusInput(preset: ManagedMachinePresetV1): ManagedMachinePresetRecipientCensusInputV1 {
  return {
    homeId: preset.homeId,
    presetId: preset.id,
    owner: preset.owner,
    ...(preset.controller === undefined ? {} : { controller: preset.controller }),
    ...(preset.controllerPoolId === undefined ? {} : { controllerPoolId: preset.controllerPoolId }),
  };
}

function projectSourcePreset(preset: ManagedMachinePresetV1, accountId: string): ManagedMachinePresetRecipientProjectionV1 | null {
  try {
    return projectManagedMachinePresetForRecipientV1({
      content: preset.content,
      recipients: preset.recipients,
      recipientAccountId: accountId,
    });
  } catch {
    return null;
  }
}

function rewriteContent(content: ManagedMachinePresetContentV1,
  rewrites: readonly ManagedMachinePresetSavedSecretReferenceRewriteV1[]): ManagedMachinePresetContentV1 | null {
  try {
    return rewriteManagedMachinePresetSavedSecretReferencesV1({ content, rewrites });
  } catch {
    return null;
  }
}

/**
 * Captures every visible saved-Preset body for one Home before personal Saved
 * Secret promotion. Changed source Presets fresh-seal with a current census;
 * retained snapshots preserve their exact DEK/caller-relative CAS carrier.
 * A missing body makes the entire promotion unavailable, never partial.
 */
export async function prepareManagedMachinePresetSavedSecretPromotionRewritesV1(params: Readonly<{
  homeId: string;
  rewrites: readonly ManagedMachinePresetSavedSecretReferenceRewriteV1[];
  reader: ManagedMachinePresetSavedSecretPromotionReaderV1;
  randomBytes: (length: number) => Uint8Array;
  signal?: AbortSignal;
}>): Promise<ManagedMachinePresetSavedSecretPromotionCaptureV1> {
  const inventory = await captureSavedSecretPromotionInventoryV1(params);
  if (!inventory) return unavailable();
  const { presets, activeRows, archivedRows, opaquePresetReferences } = inventory;

  let sourceUnavailable = false;
  const sourceOutcomes = await mapWithBoundedConcurrency(
    presets,
    SAVED_SECRET_PROMOTION_CONCURRENCY,
    async (preset): Promise<SavedSecretOpaquePresetRewritesV1['presets'][number] | 'unchanged' | 'unavailable'> => {
      const projection = projectSourcePreset(preset, params.reader.accountId);
      if (projection === null) { sourceUnavailable = true; return 'unavailable'; }
      throwIfAborted(params.signal);
      const opened = await params.reader.open({ presetId: preset.id, mode: preset.contentEncryptionMode, projection });
      throwIfAborted(params.signal);
      if (opened === null) { sourceUnavailable = true; return 'unavailable'; }
      const rewritten = rewriteContent(opened, params.rewrites);
      if (rewritten === null) { sourceUnavailable = true; return 'unavailable'; }
      if (sameStrictJsonValue(opened, rewritten)) return 'unchanged';

      const census = await params.reader.readRecipientCensus(recipientCensusInput(preset));
      throwIfAborted(params.signal);
      if (census?.kind !== 'ready' || census.contentEncryptionMode !== preset.contentEncryptionMode) {
        sourceUnavailable = true;
        return 'unavailable';
      }
      const replacement = preset.contentEncryptionMode === 'plain'
        ? await createManagedMachinePresetSavedSecretSourceReferenceRewriteV1({
          presetId: preset.id, mode: 'plain', projection, rewrites: params.rewrites,
        })
        : params.reader.openE2eeDataKey
          ? await createManagedMachinePresetSavedSecretSourceReferenceRewriteV1({
            presetId: preset.id, mode: 'e2ee', projection, rewrites: params.rewrites, accountId: params.reader.accountId,
            openDataKey: params.reader.openE2eeDataKey, readXWingPublicKey: params.reader.readXWingPublicKey,
            homeId: preset.homeId, recipientCensus: census.recipients, randomBytes: params.randomBytes,
          })
          : await params.reader.withE2eeAccountKey(key => createManagedMachinePresetSavedSecretSourceReferenceRewriteV1({
            presetId: preset.id, mode: 'e2ee', projection, rewrites: params.rewrites, ...key,
            homeId: preset.homeId, recipientCensus: census.recipients, randomBytes: params.randomBytes,
          }));
      throwIfAborted(params.signal);
      if (replacement === null) { sourceUnavailable = true; return 'unavailable'; }
      return {
        presetId: preset.id,
        expectedRevision: preset.revision,
        replacement: { content: replacement.content, recipients: [...replacement.recipients] },
      };
    },
    () => sourceUnavailable || Boolean(params.signal?.aborted),
  );
  throwIfAborted(params.signal);
  if (sourceUnavailable) return unavailable();
  const sourceRewrites: SavedSecretOpaquePresetRewritesV1['presets'] = [];
  for (const outcome of sourceOutcomes) {
    if (outcome === undefined || outcome === 'unavailable') return unavailable();
    if (outcome !== 'unchanged') sourceRewrites.push(outcome);
  }

  const opaqueReads = [...activeRows, ...archivedRows].filter(isManagedOpaquePresetReadV1);
  let snapshotUnavailable = false;
  const snapshotOutcomes = await mapWithBoundedConcurrency(
    opaqueReads,
    SAVED_SECRET_PROMOTION_CONCURRENCY,
    async (read): Promise<SavedSecretOpaquePresetRewritesV1['snapshots'][number] | 'unchanged' | 'unavailable'> => {
      const { machine, presetContent } = read;
      const mode = machine.preset.contentEncryptionMode;
      throwIfAborted(params.signal);
      const opened = await params.reader.open({ presetId: machine.preset.id, mode, projection: presetContent });
      throwIfAborted(params.signal);
      if (opened === null) { snapshotUnavailable = true; return 'unavailable'; }
      const rewritten = rewriteContent(opened, params.rewrites);
      if (rewritten === null) { snapshotUnavailable = true; return 'unavailable'; }
      if (sameStrictJsonValue(opened, rewritten)) return 'unchanged';

      const snapshot = { presetId: machine.preset.id, projection: presetContent, rewrites: params.rewrites };
      const replacement = mode === 'plain'
        ? createManagedMachinePresetSavedSecretReferenceRewriteV1({ ...snapshot, mode })
        : params.reader.openE2eeDataKey
          ? await withManagedMachinePresetRecipientDataKeyV1({
            projection: presetContent, openDataKey: params.reader.openE2eeDataKey,
          }, dataKey => createManagedMachinePresetSavedSecretReferenceRewriteV1({
            ...snapshot, mode, dataKey, randomBytes: params.randomBytes,
          }))
          : await params.reader.withE2eeAccountKey(key => createManagedMachinePresetSavedSecretReferenceRewriteV1({
            ...snapshot, mode, ...key, randomBytes: params.randomBytes,
          }));
      throwIfAborted(params.signal);
      if (replacement === null) { snapshotUnavailable = true; return 'unavailable'; }
      return {
        managedId: machine.id,
        presetId: machine.preset.id,
        expectedContentEncryptionMode: mode,
        expectedContent: presetContent.content,
        expectedRecipientEnvelope: presetContent.recipientEnvelope,
        replacementContent: replacement.content,
      };
    },
    () => snapshotUnavailable || Boolean(params.signal?.aborted),
  );
  throwIfAborted(params.signal);
  if (snapshotUnavailable) return unavailable();
  const snapshotRewrites: SavedSecretOpaquePresetRewritesV1['snapshots'] = [];
  for (const outcome of snapshotOutcomes) {
    if (outcome === undefined || outcome === 'unavailable') return unavailable();
    if (outcome !== 'unchanged') snapshotRewrites.push(outcome);
  }

  const rewrites = SavedSecretOpaquePresetRewritesV1Schema.safeParse({
    presets: sourceRewrites,
    snapshots: snapshotRewrites,
  });
  return rewrites.success
    ? { kind: 'ready', opaquePresetReferences, rewrites: rewrites.data }
    : unavailable();
}
