import type {
  PileApplyResultV1,
  PileSummaryV1,
  StorageItemRefV1,
  StorageItemV1,
  StorageReasonV1,
  TrashEmptyResultV1,
} from '@happier-dev/protocol/storage/storageV1';
import { toStorageItemRef } from '@/sync/domains/machines/storage/pileRef';
import { storageVerdictStartsTicked } from '@/sync/domains/machines/storage/storageVerdictSelection';
import { resolveHappierListMultiSelectionRange } from '@happier-dev/plugin-ui/presentation';
import { storageTrashReceiptBytes, type StorageTrashReceipt } from '@/sync/domains/machines/storage/trashReceipt';
import { formatMachineBytes } from '@/components/machines/vitals/machineVitalsPresentation';
import { t } from '@/text';

import { storageReasonLabel } from './storageReasonPresentation';

/**
 * Collecting (plan 40 STO-11, ruling 4, lab `rs` PM): ticking a row is putting it in the machine's one
 * pile. The pile on the machine is the only authority; a row's tick is only how the pile reads for that
 * row, and every tick is one `machines.storage.pile.set` delta. Nothing here stores a selection.
 */

/**
 * How a row's box reads: in the pile; covered because a folder holding it is in the pile; free to tick;
 * or no box at all (Forbidden, or not collectable by the owner's verdict).
 */
export type StorageCollectState =
  | 'collected'
  | 'inside'
  | 'available'
  | 'none';
export type StorageCollectable = Pick<
  StorageItemV1,
  'itemId' | 'path' | 'verdict' | 'collectable'
>;
/** One `pile.set` delta (its arrays are the Action input's): served references in, item ids out. */
export type StoragePileDelta = Readonly<{ add?: StorageItemRefV1[]; remove?: string[] }>;
/**
 * The pile's membership as a row reads it: the machine's own refs plus any delta still on its way,
 * which carry only the served reference until the machine answers.
 */
export type StoragePileMembership = readonly Readonly<StorageItemRefV1>[];

/** What the pile bar says after the review sheet acted, held for the machine until dismissed. */
export type StoragePileReceipt =
  | Readonly<{
      kind: 'applied';
      result: PileApplyResultV1;
      emptiesAt: number | null;
      trash?: StorageTrashReceipt;
    }>
  | Readonly<{ kind: 'emptied'; count: number; freedBytes: number; restoredCount?: number }>;

export type StoragePileBar =
  | Readonly<{ kind: 'hidden' }>
  | Readonly<{ kind: 'applying'; mode: PileApplyResultV1['mode'] }>
  | Readonly<{
      kind: 'ready';
      count: number;
      /** A pending estimate is null. A pile without a byte estimate omits it. */
      freesBytes?: number | null;
      /** What the last review did not remove and the pile still holds, each with the machine's typed reason. */
      stayed?: PileApplyResultV1['outcomes'];
    }>
  | Readonly<{ kind: 'checking'; count: number; freesBytes: number }>
  /** Moved to Happier's Trash: the space is not back yet (R25). */
  | Readonly<{
      kind: 'held';
      batchId: string;
      count: number;
      /** Null when the remaining entries do not prove a physical allocation union. */
      inTrashBytes: number | null;
      notActed: number;
      emptiesAt: number | null;
      /** Remaining entry identities, typed reasons, and actual settled counts/bytes from the receipt owner. */
      trash?: StorageTrashReceipt;
    }>
  /** True at once: deleted now, or the Trash was emptied. */
  | Readonly<{ kind: 'freed'; count: number; freedBytes: number; restoredCount?: number }>
  /** A newer scan took the pile's last items away: the bar stays to say so until Done (STO-11). */
  | Readonly<{ kind: 'dropped'; count: number }>;

function trimEnd(path: string): string {
  return path.length > 1 ? path.replace(/[\\/]+$/u, '') : path;
}

/** `child` sits inside `parent` (either separator; a sibling sharing a prefix is not inside). */
export function storagePathContains(parent: string, child: string): boolean {
  const a = trimEnd(parent);
  const b = trimEnd(child);
  if (b.length <= a.length || !b.startsWith(a)) return false;
  const next = b.charAt(a.length);
  return next === '/' || next === '\\' || a.endsWith('/') || a.endsWith('\\');
}

type PileIndex = Readonly<{
  /** The first entry (in pile order) for an item id, and for a trimmed path. */
  byId: ReadonlyMap<string, number>;
  byPath: ReadonlyMap<string, number>;
  /** Every entry's trimmed path, for "a folder holding it is in the pile". */
  paths: ReadonlySet<string>;
}>;

/**
 * What a row asks of the pile (its entry, or whether a folder holding it is in) is answered from one index of the
 * pile's membership, built once per pile and shared by every row that reads it. A page of thousands of rows asks
 * this for each, so scanning the pile per row would cost rows × pile on every change of the pile.
 */
const pileIndexes = new WeakMap<StoragePileMembership, PileIndex>();

function indexOfPile(pile: StoragePileMembership): PileIndex {
  const known = pileIndexes.get(pile);
  if (known) return known;
  const byId = new Map<string, number>();
  const byPath = new Map<string, number>();
  const paths = new Set<string>();
  pile.forEach((entry, position) => {
    const path = trimEnd(entry.path);
    if (!byId.has(entry.itemId)) byId.set(entry.itemId, position);
    if (!byPath.has(path)) byPath.set(path, position);
    paths.add(path);
  });
  const index = { byId, byPath, paths };
  pileIndexes.set(pile, index);
  return index;
}

function pileEntryFor(
  item: StorageCollectable,
  pile: StoragePileMembership,
): Readonly<StorageItemRefV1> | null {
  const index = indexOfPile(pile);
  const byId = index.byId.get(item.itemId);
  const byPath = index.byPath.get(trimEnd(item.path));
  const position = byId === undefined ? byPath : byPath === undefined ? byId : Math.min(byId, byPath);
  return position === undefined ? null : pile[position]!;
}

/** A folder holding `path` (either separator) is in the pile; the walk is the path's depth, not the pile's size. */
function pileHoldsFolderOf(path: string, pile: StoragePileMembership): boolean {
  const { paths } = indexOfPile(pile);
  if (paths.size === 0) return false;
  const trimmed = trimEnd(path);
  for (let at = 0; at < trimmed.length; at += 1) {
    const code = trimmed.charCodeAt(at);
    if (code !== 47 && code !== 92) continue;
    if (at === 0 ? paths.has('') || paths.has(trimmed.charAt(0)) : paths.has(trimmed.slice(0, at))) return true;
  }
  return false;
}

export function describeStorageCollect(
  item: StorageCollectable,
  pile: StoragePileMembership,
): StorageCollectState {
  if (item.verdict === 'forbidden') return 'none';
  if (pileEntryFor(item, pile)) return 'collected';
  if (pileHoldsFolderOf(item.path, pile)) return 'inside';
  // The owner decides once whether a row can be collected; the box never re-decides it from the verdict.
  if (!item.collectable) return 'none';
  return 'available';
}


export function resolveStorageCollectToggle(
  item: StorageCollectable,
  pile: StoragePileMembership,
): StoragePileDelta | null {
  const state = describeStorageCollect(item, pile);
  if (state === 'collected') return { remove: [pileEntryFor(item, pile)!.itemId] };
  return state === 'available'
    ? { add: [toStorageItemRef(item)] }
    : null;
}

/**
 * What one press over many rows takes. A sweep takes the verdict default; Caution and Keep require an explicit row
 * choice. The box in a table's head is that choice for every row the table shows.
 */
export type StorageGroupReach = 'sweep' | 'everyRow';

function describeStorageSweepItem(
  item: StorageCollectable,
  pile: StoragePileMembership,
  reach: StorageGroupReach = 'sweep',
): 'available' | 'collected' | null {
  if (reach === 'sweep' && !storageVerdictStartsTicked(item.verdict)) return null;
  const state = describeStorageCollect(item, pile);
  return state === 'available' || state === 'collected' ? state : null;
}

export function describeStorageGroupCollect(
  items: readonly StorageCollectable[],
  pile: StoragePileMembership,
  reach?: StorageGroupReach,
): Readonly<{ state: 'checked' | 'mixed' | 'unchecked'; availableCount: number }> | null {
  let availableCount = 0;
  let collectedCount = 0;
  for (const item of items) {
    const state = describeStorageSweepItem(item, pile, reach);
    if (state === 'available') availableCount += 1;
    if (state === 'collected') collectedCount += 1;
  }
  if (availableCount === 0 && collectedCount === 0) return null;
  const state = collectedCount === 0 ? 'unchecked' : availableCount === 0 ? 'checked' : 'mixed';
  return { state, availableCount };
}

/** "Collect all" adds eligible items; when they are all in the pile, the group checkbox removes them. */
export function resolveStorageCollectAll(
  items: readonly StorageCollectable[],
  pile: StoragePileMembership,
  reach?: StorageGroupReach,
): StoragePileDelta | null {
  const add: StorageItemRefV1[] = [];
  const remove: string[] = [];
  for (const item of items) {
    const state = describeStorageSweepItem(item, pile, reach);
    if (state === 'available') add.push(toStorageItemRef(item));
    if (state === 'collected') remove.push(pileEntryFor(item, pile)!.itemId);
  }
  if (add.length > 0) return { add };
  return remove.length > 0 ? { remove } : null;
}

function isRemoved(outcome: PileApplyResultV1['outcomes'][number]): boolean {
  return outcome.status === 'moved' || outcome.status === 'deleted';
}

export function describeStoragePileBar(
  input: Readonly<{
    pile: PileSummaryV1 | null;
    /** The pile's entries: a refused removal is told only while its item is still among them. */
    items?: StoragePileMembership;
    receipt: StoragePileReceipt | null;
    applying?: PileApplyResultV1['mode'] | null;
    checking: Readonly<{ count: number; freesBytes: number }> | null;
    /** A collect or put-back is still on its way: the count is optimistic, the bytes are not yet the daemon's. */
    measuring?: boolean;
    estimateChecked?: boolean;
  }>,
): StoragePileBar {
  if (input.applying) return { kind: 'applying', mode: input.applying };
  if (input.checking) return { kind: 'checking', ...input.checking };
  const { pile, receipt } = input;
  if (pile && pile.count > 0) {
    // The daemon's pre-review summary uses zero when it has no reclaimable-byte estimate.
    const freesBytes = input.measuring ? null : pile.freesBytes || (input.estimateChecked ? 0 : undefined);
    const held = input.items ? indexOfPile(input.items).byId : null;
    const stayed = held && receipt?.kind === 'applied'
      ? receipt.result.outcomes.filter((outcome) => !isRemoved(outcome) && held.has(outcome.itemId))
      : [];
    return { kind: 'ready', count: pile.count, freesBytes, ...(stayed.length > 0 ? { stayed } : {}) };
  }
  if (receipt?.kind === 'emptied')
    return {
      kind: 'freed',
      count: receipt.count,
      freedBytes: receipt.freedBytes,
      ...(receipt.restoredCount ? { restoredCount: receipt.restoredCount } : {}),
    };
  const acted = receipt?.kind === 'applied' ? receipt.result.outcomes.filter(isRemoved).length : 0;
  // A review that removed nothing freed nothing and put nothing in the Trash.
  if (receipt?.kind === 'applied' && acted > 0) {
    const { result } = receipt;
    if (result.mode === 'delete')
      return { kind: 'freed', count: acted, freedBytes: result.freedBytes };
    return {
      kind: 'held',
      batchId: result.batchId,
      count: receipt.trash ? receipt.trash.remaining.length + receipt.trash.unknownCount : acted,
      inTrashBytes: receipt.trash ? storageTrashReceiptBytes(result, receipt.trash) : result.inTrashBytes,
      notActed: result.outcomes.length - acted,
      emptiesAt: receipt.emptiesAt,
      ...(receipt.trash ? { trash: receipt.trash } : {}),
    };
  }
  const dropped = pile?.droppedSinceLastView.length ?? 0;
  return dropped > 0 ? { kind: 'dropped', count: dropped } : { kind: 'hidden' };
}

/**
 * What the pile's own line says about the last action. A holding pile names what a review could not remove and why.
 * What a held pile says once an Empty settled only part of it (lab `rs` RD: partial results are said plainly):
 * how many stayed in the Trash and the machine's typed reason, then what did go. `null` while no Empty
 * outcome concerns the entries still held, so the caller's own note stands.
 */
export function describeStoragePileReceiptNote(bar: StoragePileBar): string | null {
  if (bar.kind === 'ready' && bar.stayed) {
    return t('machineStorage.pile.notRemoved', { count: bar.stayed.length, reason: joinStayedReasons(bar.stayed) });
  }
  if (bar.kind !== 'held' || !bar.trash?.emptyOutcomes) return null;
  const { trash } = bar;
  const outcomes = trash.emptyOutcomes!;
  const stayed = trash.remaining.flatMap((entry) => {
    const outcome = outcomes[entry.entryId];
    return outcome && outcome.status !== 'deleted' ? [outcome] : [];
  });
  const emptied = Object.values(outcomes).filter((outcome) => outcome.status === 'deleted').length;
  return describeTrashEmptyOutcomes(stayed, emptied, trash.freedBytesKnown === false ? 0 : trash.freedBytes);
}

export function describeStorageTrashEmptyResult(result: TrashEmptyResultV1): string | null {
  const stayed = result.outcomes.filter(outcome => outcome.status !== 'deleted');
  return describeTrashEmptyOutcomes(stayed, result.outcomes.length - stayed.length, result.freedBytes);
}

/** Each reason once, in one line: the paths a changed folder lists below its reason belong to the result rows. */
function joinStayedReasons(stayed: readonly Readonly<{ reason?: StorageReasonV1 }>[]): string {
  return [...new Set(stayed.map(({ reason }) => storageReasonLabel(reason ?? { code: 'operation_failed' }).split('\n', 1)[0]!))].join(', ');
}

function describeTrashEmptyOutcomes(stayed: readonly TrashEmptyResultV1['outcomes'][number][], emptied: number, freedBytes: number): string | null {
  if (stayed.length === 0) return null;
  const refused = t('machineStorage.pile.emptyRefused', { count: stayed.length, reason: joinStayedReasons(stayed) });
  if (emptied === 0) return refused;
  const went = freedBytes <= 0
    ? t('machineStorage.pile.emptiedOnly', { count: emptied })
    : t('machineStorage.pile.emptiedFreed', { count: emptied, amount: formatMachineBytes(freedBytes, 'storage') });
  return `${refused} ${went}`;
}

/**
 * Shift-collect (lab PM, plan 40 §7(g)): the rows between the last tick and this one, through the
 * Collection's own range resolver, counting only rows selected by the shared Safe default.
 * A collected target takes the range out; otherwise the range goes in. One `pile.set` delta.
 */
export function resolveStorageCollectRange(input: Readonly<{ rows: readonly StorageCollectable[]; pile: StoragePileMembership;
  anchorKey: string | null; targetKey: string }>): StoragePileDelta | null {
  // Only the rows between the two ends are asked: a page can hold many thousands.
  const target = input.rows.findIndex((row) => row.itemId === input.targetKey);
  if (target < 0) return null;
  const anchor = input.anchorKey === null ? -1 : input.rows.findIndex((row) => row.itemId === input.anchorKey);
  const rows = anchor < 0 ? [input.rows[target]!] : input.rows.slice(Math.min(anchor, target), Math.max(anchor, target) + 1);
  const eligible = new Set(rows.filter((row) => describeStorageSweepItem(row, input.pile) !== null).map((row) => row.itemId));
  const keys = new Set(resolveHappierListMultiSelectionRange({ visibleOrderedKeys: rows.map((row) => row.itemId),
    anchorKey: input.anchorKey, targetKey: input.targetKey, eligibleKeys: eligible }));
  if (keys.size === 0) return null;
  const inRange = rows.filter((row) => keys.has(row.itemId));
  const pressed = inRange.find((row) => row.itemId === input.targetKey)!;
  if (pileEntryFor(pressed, input.pile)) {
    return { remove: inRange.map((row) => pileEntryFor(row, input.pile)?.itemId).filter((id): id is string => !!id) };
  }
  const add = inRange.filter((row) => describeStorageCollect(row, input.pile) === 'available').map(toStorageItemRef);
  return add.length ? { add } : null;
}
