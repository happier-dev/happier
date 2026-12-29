import { resolveSessionWorkStatePrimaryItemId } from './sessionWorkStatePrimary.js';
import {
  SessionWorkStateV1Schema,
  type SessionWorkStateV1,
  type SessionWorkStateWriteItemV1,
  type SessionWorkStateWriteSnapshotV1,
} from './sessionWorkStateV1.js';

type ExistingSessionWorkStateSnapshot = Record<string, unknown> &
  Omit<SessionWorkStateV1, 'items'> &
  Readonly<{ items: readonly unknown[] }>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function readItemId(item: unknown): string | null {
  const record = asRecord(item);
  const id = record && typeof record.id === 'string' ? record.id.trim() : '';
  return id || null;
}

function isOwnedItemId(id: string, ownedIds: ReadonlySet<string>, ownedPrefixes: readonly string[]): boolean {
  return ownedIds.has(id) || ownedPrefixes.some((prefix) => id.startsWith(prefix));
}

function normalizeOwnedSourceFamilies(sourceFamilies: readonly string[] | undefined): readonly string[] {
  return (sourceFamilies ?? []).flatMap((sourceFamily) => {
    const normalized = sourceFamily.trim();
    return normalized ? [`${normalized}:`] : [];
  });
}

function readExistingSnapshot(value: unknown): ExistingSessionWorkStateSnapshot | null {
  const record = asRecord(value);
  if (!record) return null;
  if (record.v !== 1 || typeof record.backendId !== 'string' || typeof record.updatedAt !== 'number') return null;
  return {
    ...record,
    v: 1,
    backendId: record.backendId,
    updatedAt: record.updatedAt,
    items: Array.isArray(record.items) ? record.items : [],
  } as ExistingSessionWorkStateSnapshot;
}

function readPrimaryItemId(value: unknown): string | null {
  const id = typeof value === 'string' ? value.trim() : '';
  return id.length > 0 ? id : null;
}

export function mergeSessionWorkStateV1(params: Readonly<{
  existing: unknown;
  nextOwned: SessionWorkStateV1;
  ownedItemIds?: readonly string[];
  ownedItemIdPrefixes?: readonly string[];
  ownedSourceFamilies?: readonly string[];
}>): SessionWorkStateWriteSnapshotV1 {
  const nextOwned = SessionWorkStateV1Schema.parse(params.nextOwned);
  const existing = readExistingSnapshot(params.existing);
  const nextItems = nextOwned.items.map(item => {
    if (item.kind !== 'goal') return item;
    const previous = asRecord(existing?.items.find(candidate => {
      const record = asRecord(candidate);
      return record?.id === item.id && record.kind === 'goal';
    }));
    const { revision: _incoming, ...fields } = item;
    const revision = previous?.title === item.title ? previous.revision : globalThis.crypto.randomUUID();
    return typeof revision === 'string' ? { ...fields, revision } : fields;
  });
  const preferItemIds = nextOwned.primaryItemId
    ? [nextOwned.primaryItemId]
    : nextOwned.items.map((item) => item.id);
  if (!existing) {
    // Even the first publish must not force a source-local primary; resolve it
    // canonically so a goal-only vs task-only snapshot agree with the merged rule.
    return {
      ...nextOwned,
      items: nextItems,
      primaryItemId: resolveSessionWorkStatePrimaryItemId(
        nextItems,
        readPrimaryItemId(nextOwned.primaryItemId),
        { preferItemIds },
      ),
    };
  }

  const nextOwnedIds = new Set(nextOwned.items.map((item) => item.id));
  const ownedIds = new Set([...(params.ownedItemIds ?? []), ...nextOwnedIds]);
  const ownedPrefixes = [
    ...(params.ownedItemIdPrefixes ?? []),
    ...normalizeOwnedSourceFamilies(params.ownedSourceFamilies),
  ];

  const preservedItems: SessionWorkStateWriteItemV1[] = existing.items
    .filter((item) => {
      const id = readItemId(item);
      return !id || !isOwnedItemId(id, ownedIds, ownedPrefixes);
    })
    .flatMap((item): SessionWorkStateWriteItemV1[] => isRecord(item) ? [item] : []);

  const mergedItems = [...preservedItems, ...nextItems];

  // MED-2: resolve the primary ONCE over the MERGED item set using ONE canonical
  // rule, instead of letting whichever source published last (`nextOwned`) force
  // its own `primaryItemId`. The previous snapshot's primary is passed for
  // stability (keep an active task/todo primary across updates), and the items the
  // current publish wrote are passed as a recency tie-break (the goal you just set
  // beats a stale goal of the same status) — without ever overriding priority.
  // A publication that carries the per-source totals also decides the combined one, even by omitting it.
  const { truncated: previousTruncation, ...keptExisting } = existing;
  return {
    ...keptExisting,
    ...(previousTruncation && !nextOwned.sourceTruncations ? { truncated: previousTruncation } : {}),
    ...nextOwned,
    items: mergedItems,
    primaryItemId: resolveSessionWorkStatePrimaryItemId(
      mergedItems,
      readPrimaryItemId(existing.primaryItemId),
      { preferItemIds },
    ),
  };
}

export function mergeSessionWorkStateMetadataV1(params: Readonly<{
  metadata: unknown;
  nextOwned: SessionWorkStateV1;
  ownedItemIds?: readonly string[];
  ownedItemIdPrefixes?: readonly string[];
  ownedSourceFamilies?: readonly string[];
}>): Record<string, unknown> & Readonly<{ sessionWorkStateV1: SessionWorkStateWriteSnapshotV1 }> {
  const metadata = asRecord(params.metadata) ?? {};
  const nextWorkState = mergeSessionWorkStateV1({
    existing: metadata.sessionWorkStateV1,
    nextOwned: params.nextOwned,
    ...(params.ownedItemIds ? { ownedItemIds: params.ownedItemIds } : {}),
    ...(params.ownedItemIdPrefixes ? { ownedItemIdPrefixes: params.ownedItemIdPrefixes } : {}),
    ...(params.ownedSourceFamilies ? { ownedSourceFamilies: params.ownedSourceFamilies } : {}),
  });

  return {
    ...metadata,
    sessionWorkStateV1: nextWorkState,
  };
}
