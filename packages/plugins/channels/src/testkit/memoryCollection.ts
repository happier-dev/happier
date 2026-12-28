import { CHANNEL_STATE_COLLECTION, CHANNEL_DELIVERIES_COLLECTION, CHANNEL_STATE_INDEX_ID, CHANNEL_DELIVERIES_INDEX_ID, CHANNEL_STATE_RECORD_KIND } from '../collections.js';
import { assertChannelsTestCollectionQueryLimit } from './collectionQueryBound.js';
import { CHANNELS_PLUGIN_ID } from '@happier-dev/channels-protocol/v1';
import { derivePluginCollectionIdentityTagV1, type AccountScopedContentCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { PluginCollectionInvalidation, PluginCollectionQuery } from '@happier-dev/plugin-sdk/collections';
import { matchesTestCollectionNumericRange, parseTestCollectionQueryLimit } from '@happier-dev/plugin-sdk/testing';

export type StoredRow<TValue extends Record<string, unknown> = Record<string, unknown>> = Readonly<{
  rowId: string;
  revision: number;
  value: TValue;
  deleted?: boolean;
}>;
type WatchQuery = Readonly<{ kind: 'collection' }> | Readonly<{ kind: 'row'; rowId: string }>
  | Readonly<{ index?: string; prefix?: readonly unknown[]; prefixes?: readonly (readonly unknown[])[] }>;

function compareCanonicalText(left: string, right: string): number {
  return left === right ? 0 : left < right ? -1 : 1;
}

/**
 * The exact `by-connection-binding-v2` sort key: `binding-id` with its stable
 * null sentinel first, then `record-kind`, then `attention`, then the row-ID
 * tiebreaker Data appends to every stored index key.
 */
function compareConnectionBindingRows(left: StoredRow, right: StoredRow): number {
  const leftBindingId = typeof left.value['binding-id'] === 'string'
    ? left.value['binding-id']
    : null;
  const rightBindingId = typeof right.value['binding-id'] === 'string'
    ? right.value['binding-id']
    : null;
  if (leftBindingId === null && rightBindingId !== null) return -1;
  if (leftBindingId !== null && rightBindingId === null) return 1;
  return (leftBindingId === null || rightBindingId === null
    ? 0
    : compareCanonicalText(leftBindingId, rightBindingId))
    || compareCanonicalText(String(left.value['record-kind']), String(right.value['record-kind']))
    || (Number(left.value.attention === true) - Number(right.value.attention === true))
    || compareCanonicalText(left.rowId, right.rowId);
}

/**
 * The loaded Account-storage adapter refuses a query naming an index the bound
 * contract does not declare. Mirroring that here is what makes a reader still
 * pointed at a retired index fail instead of quietly reading a fake's rows.
 */
function assertDeclaredCollectionIndex(input: Partial<PluginCollectionQuery>): void {
  const index = input.index;
  if (index === undefined) {
    if ('index' in input || input.prefix !== undefined || input.prefixes !== undefined || input.range !== undefined) {
      throw Object.assign(new Error('Collection query requires a declared index name.'), {
        code: 'plugin_collection_invalid_value',
      });
    }
    return;
  }
  const declared = [
    ...CHANNEL_STATE_COLLECTION.indexes,
    ...CHANNEL_DELIVERIES_COLLECTION.indexes,
  ].some((candidate) => candidate.id === index);
  if (!declared) {
    throw Object.assign(new Error(`Collection query names an undeclared index '${index}'.`), {
      code: 'plugin_collection_invalid_value',
    });
  }
}

export class MemoryCollection<TValue extends Record<string, unknown> = Record<string, unknown>> {
  readonly rows = new Map<string, StoredRow<TValue>>();
  private readonly siblingCollections = new Map<string, Pick<MemoryCollection, 'rows'>>();
  private conflictNextDelete: boolean;

  bindSiblingCollection(id: string, collection: Pick<MemoryCollection, 'rows'>) {
    this.siblingCollections.set(id, collection);
  }
  private conflictNextBatch: boolean;
  private forgetCount = 0;
  private changeCursor = 0;
  private readonly listeners = new Set<Readonly<{ query: WatchQuery; next: (event: PluginCollectionInvalidation) => void }>>();

  watch(query: WatchQuery, next: (event: PluginCollectionInvalidation) => void) {
    const listener = { query, next };
    this.listeners.add(listener);
    return { dispose: () => { this.listeners.delete(listener); } };
  }

  resetObservation(changeCursor = this.changeCursor + 1) {
    this.changeCursor = changeCursor;
    for (const listener of [...this.listeners]) listener.next({ kind: 'reset', changeCursor });
  }

  private changed(previous: readonly StoredRow[], current: readonly StoredRow[]) {
    this.changeCursor += 1;
    for (const { query, next } of [...this.listeners]) {
      if (('kind' in query ? query.kind === 'collection'
        || [...previous, ...current].some(row => row.rowId === query.rowId) : [...previous, ...current].some(row => {
        if (row.deleted) return false;
        const index = [...CHANNEL_STATE_COLLECTION.indexes, ...CHANNEL_DELIVERIES_COLLECTION.indexes]
          .find(index => index.id === query.index);
        if (index === undefined) throw new Error(`Undeclared watched index '${query.index}'`);
        return (query.prefixes ?? [query.prefix ?? []]).some(prefix =>
          prefix.every((value, position) => (row.value[index.fields[position]!.field] ?? null) === value));
      }))) next({ kind: 'changed', changeCursor: this.changeCursor });
    }
  }

  constructor(private readonly options: Readonly<{
    /** Mirrors the host Collection request invariant for this boundary test. */
    enforceUniqueBatchRows?: boolean;
    conflictNextDelete?: boolean;
    conflictNextBatch?: boolean;
    failForgetAt?: number;
    accountIdentityMaterial?: AccountScopedContentCryptoMaterial;
    maxBatchRows?: number;
  }> = {}) {
    this.conflictNextDelete = options.conflictNextDelete === true;
    this.conflictNextBatch = options.conflictNextBatch === true;
  }

  async identityTag(request: Readonly<{ field: string; components: readonly string[] }>): Promise<string> {
    const material = this.options.accountIdentityMaterial ?? null;
    return derivePluginCollectionIdentityTagV1({
      pluginId: CHANNELS_PLUGIN_ID, collectionId: CHANNEL_STATE_COLLECTION.id,
      accountEncryptionMode: material === null ? 'plain' : 'e2ee', material, ...request,
    });
  }

  async get(rowId: string): Promise<StoredRow<TValue> | null> {
    const row = this.rows.get(rowId);
    return row?.deleted === true ? null : row ?? null;
  }

  async put(value: TValue, input: Readonly<{
    expectedRevision: number | 'absent';
  }>): Promise<StoredRow<TValue>> {
    const rowId = value.id;
    if (typeof rowId !== 'string') throw new Error('row id is required');
    const current = this.rows.get(rowId);
    if ((input.expectedRevision === 'absent' && current !== undefined)
      || (typeof input.expectedRevision === 'number'
        && current?.revision !== input.expectedRevision)) {
      throw Object.assign(new Error('compare-and-swap conflict'), {
        code: 'plugin_collection_conflict',
      });
    }
    const row = { rowId, revision: (current?.revision ?? 0) + 1, value, deleted: false };
    this.rows.set(rowId, row);
    this.changed(current === undefined ? [] : [current], [row]);
    return row;
  }

  async delete(rowId: string, input: Readonly<{ expectedRevision: number }>) {
    const current = this.rows.get(rowId);
    if (this.conflictNextDelete) {
      this.conflictNextDelete = false;
      throw Object.assign(new Error('compare-and-swap conflict'), {
        code: 'plugin_collection_conflict',
      });
    }
    if (current === undefined
      || current.deleted === true
      || current.revision !== input.expectedRevision) {
      throw Object.assign(new Error('compare-and-swap conflict'), {
        code: 'plugin_collection_conflict',
      });
    }
    const row = { ...current, revision: current.revision + 1, deleted: true as const };
    this.rows.set(rowId, row);
    this.changed([current], []);
    return { rowId, revision: row.revision, deleted: true as const };
  }

  async forget(rowId: string, input: Readonly<{ expectedRevision: number }>) {
    this.forgetCount += 1;
    if (this.options.failForgetAt === this.forgetCount) {
      throw new Error('simulated process loss during direct retention forget');
    }
    const current = this.rows.get(rowId);
    if (current === undefined) return { rowId, forgotten: true as const };
    if (current.revision !== input.expectedRevision) {
      throw Object.assign(new Error('compare-and-swap conflict'), {
        code: 'plugin_collection_conflict',
      });
    }
    this.rows.delete(rowId);
    return { rowId, forgotten: true as const };
  }

  async limits() {
    return {
      maxRowEncodedBytes: 1_000_000,
      maxBatchBytes: 1_000_000,
      maxBatchRows: this.options.maxBatchRows ?? 100,
      maxAccountRows: 10_000,
      maxAccountBytes: 10_000_000,
      basis: 'deployment' as const,
    };
  }

  async measureBatch(operations: readonly Readonly<Record<string, unknown>>[]) {
    return { overheadEncodedBytes: Buffer.byteLength(JSON.stringify({ operations: [] })),
      operationEncodedBytes: operations.map(operation => 1 + Buffer.byteLength(JSON.stringify(operation))) };
  }

  async batch(operations: readonly Readonly<Record<string, unknown>>[]) {
    if (this.conflictNextBatch) {
      this.conflictNextBatch = false;
      const first = operations[0];
      return {
        status: 'conflict' as const,
        conflicts: [{
          rowId: typeof first?.rowId === 'string' ? first.rowId : 'invalid-row',
          revision: null,
          deleted: false,
        }],
      };
    }
    if (this.options.enforceUniqueBatchRows === true) {
      const rowIds = operations.map((operation) => (
        operation.kind === 'put' && operation.value !== null && typeof operation.value === 'object'
          ? (operation.value as Record<string, unknown>).id
          : operation.rowId
      ));
      if (new Set(rowIds).size !== rowIds.length) {
        throw new Error('A collection mutation batch may contain each row at most once.');
      }
    }
    const next = new Map(this.rows);
    const results: Array<Readonly<{ rowId: string; revision: number; deleted: boolean }>> = [];
    for (const operation of operations) {
      const rowId = operation.kind === 'put' && operation.value !== null && typeof operation.value === 'object'
        ? (operation.value as Record<string, unknown>).id
        : operation.rowId;
      const expectedRevision = operation.expectedRevision;
      const siblingId = operation.kind === 'assert' && typeof operation.collectionId === 'string'
        ? operation.collectionId
        : undefined;
      const current = typeof rowId === 'string' ? next.get(rowId) : undefined;
      const asserted = siblingId === undefined || typeof rowId !== 'string'
        ? current
        : this.siblingCollections.get(siblingId)?.rows.get(rowId);
      const matches = typeof rowId === 'string'
        && (expectedRevision === 'absent'
          ? asserted === undefined
          : asserted !== undefined
            && asserted.revision === expectedRevision
            && (operation.kind === 'put' || asserted.deleted !== true));
      if (!matches) {
        return {
          status: 'conflict' as const,
          conflicts: [{
            ...(siblingId === undefined ? {} : { collectionId: siblingId }),
            rowId: typeof rowId === 'string' ? rowId : 'invalid-row',
            revision: asserted?.revision ?? null,
            deleted: asserted?.deleted === true,
          }],
        };
      }
      if (operation.kind === 'assert') continue;
      if (operation.kind === 'put') {
        const value = operation.value as TValue;
        const row = { rowId, revision: (current?.revision ?? 0) + 1, value, deleted: false };
        next.set(rowId, row);
        results.push({ rowId, revision: row.revision, deleted: false });
        continue;
      }
      if (current === undefined) throw new Error('delete requires a current row');
      const row = { ...current, revision: current.revision + 1, deleted: true };
      next.set(rowId, row);
      results.push({ rowId, revision: row.revision, deleted: true });
    }
    const previous = results.flatMap(result => {
      const row = this.rows.get(result.rowId);
      return row === undefined ? [] : [row];
    });
    this.rows.clear();
    for (const [rowId, row] of next) this.rows.set(rowId, row);
    if (results.length > 0) this.changed(previous, results.map(result => next.get(result.rowId)!));
    return { status: 'updated' as const, results, changeCursor: this.changeCursor };
  }

  async query(input: Partial<PluginCollectionQuery>) {
    assertChannelsTestCollectionQueryLimit(input.limit);
    const limit = parseTestCollectionQueryLimit(input.limit);
    assertDeclaredCollectionIndex(input);
    const prefix = input.prefix?.[0];
    const bindingPrefix = input.prefix?.[1];
    const relationPrefixes = input.prefixes ?? [input.prefix ?? []];
    const compareRows = (left: StoredRow, right: StoredRow): number => {
      const comparison = input.index === CHANNEL_STATE_INDEX_ID.byConnectionBindingV2
        ? compareConnectionBindingRows(left, right)
        : input.index === CHANNEL_DELIVERIES_INDEX_ID.byOwnerUpdatedAt
          ? compareCanonicalText(String(left.value['connection-id'] ?? ''), String(right.value['connection-id'] ?? ''))
            || compareCanonicalText(String(left.value['binding-id'] ?? ''), String(right.value['binding-id'] ?? ''))
            || Number(left.value['updated-at']) - Number(right.value['updated-at'])
            || compareCanonicalText(left.rowId, right.rowId)
        : input.index === CHANNEL_DELIVERIES_INDEX_ID.byTerminalUpdatedAt
          ? Number(left.value.terminal) - Number(right.value.terminal)
            || Number(left.value['updated-at']) - Number(right.value['updated-at'])
            || compareCanonicalText(left.rowId, right.rowId)
        : input.index === CHANNEL_STATE_INDEX_ID.byConnectionKindV1
          ? compareCanonicalText(String(left.value['connection-id'] ?? ''), String(right.value['connection-id'] ?? ''))
            || compareCanonicalText(String(left.value['record-kind']), String(right.value['record-kind']))
            || compareCanonicalText(left.rowId, right.rowId)
        : input.index === CHANNEL_STATE_INDEX_ID.byIngressDue
          ? compareCanonicalText(String(left.value['record-kind']), String(right.value['record-kind']))
            || Number(left.value['due-at'] ?? -1) - Number(right.value['due-at'] ?? -1)
            || compareCanonicalText(left.rowId, right.rowId)
        : input.index === CHANNEL_STATE_INDEX_ID.byHeldBot
          ? compareCanonicalText(String(left.value['held-bot-id'] ?? ''), String(right.value['held-bot-id'] ?? ''))
            || Number(left.value['created-at']) - Number(right.value['created-at'])
            || compareCanonicalText(left.rowId, right.rowId)
        : input.index === CHANNEL_STATE_INDEX_ID.byPullRequestSessionBindingV1
          ? compareCanonicalText(String(left.value['session-id'] ?? ''), String(right.value['session-id'] ?? ''))
            || compareCanonicalText(String(left.value['binding-id'] ?? ''), String(right.value['binding-id'] ?? ''))
            || compareCanonicalText(left.rowId, right.rowId)
        : input.index === CHANNEL_STATE_INDEX_ID.bySessionKindBindingUpdateV1
          ? compareCanonicalText(String(left.value['session-id'] ?? ''), String(right.value['session-id'] ?? ''))
            || compareCanonicalText(String(left.value['record-kind']), String(right.value['record-kind']))
            || compareCanonicalText(String(left.value['binding-id'] ?? ''), String(right.value['binding-id'] ?? ''))
            || Number(right.value['pr-update-at'] ?? -1) - Number(left.value['pr-update-at'] ?? -1)
            || compareCanonicalText(left.rowId, right.rowId)
        : left.rowId.localeCompare(right.rowId);
      return input.order === 'desc' ? -comparison : comparison;
    };
    const all = [...this.rows.values()]
      .filter((row) => {
        if (row.deleted === true) return false;
        if (input.index === CHANNEL_STATE_INDEX_ID.byKind) {
          return relationPrefixes.some(([kind, id]) => row.value['record-kind'] === kind
            && (id === undefined || row.rowId === id));
        }
        if (input.index === CHANNEL_STATE_INDEX_ID.byIngressDue) {
          const dueAt = row.value['due-at'];
          return row.value['record-kind'] === prefix
            && matchesTestCollectionNumericRange(dueAt, input.range);
        }
        if (input.index === CHANNEL_STATE_INDEX_ID.byHeldBot) {
          const botId = row.value['held-bot-id'];
          return typeof botId === 'string' && relationPrefixes.some(([id]) => id === undefined || id === botId);
        }
        if (input.index === CHANNEL_STATE_INDEX_ID.byConnectionKindV1) {
          return relationPrefixes.some(([connectionId, kind]) => row.value['connection-id'] === connectionId
            && row.value['record-kind'] === kind);
        }
        if (input.index === CHANNEL_STATE_INDEX_ID.byPullRequestSessionBindingV1) {
          return relationPrefixes.some(([kind, prBinding, sessionId]) => row.value['record-kind'] === kind
            && row.value['pr-binding'] === prBinding && (sessionId === undefined || row.value['session-id'] === sessionId));
        }
        if (input.index === CHANNEL_STATE_INDEX_ID.bySessionKindBindingUpdateV1) {
          return (row.value['session-id'] ?? null) === prefix
            && (input.prefix?.[1] === undefined || row.value['record-kind'] === input.prefix[1])
            && (input.prefix?.[2] === undefined || (row.value['binding-id'] ?? null) === input.prefix[2]);
        }
        if (input.index === CHANNEL_STATE_INDEX_ID.byConnectionBindingV2
          || input.index === CHANNEL_DELIVERIES_INDEX_ID.byOwnerAttention
          || input.index === CHANNEL_DELIVERIES_INDEX_ID.byOwnerUpdatedAt) {
          return relationPrefixes.some(([connPrefix, bPrefix, third, fourth]) => {
            const matchesOwner = (connPrefix === undefined || (row.value['connection-id'] ?? null) === connPrefix)
              && (bPrefix === undefined || (row.value['binding-id'] ?? null) === bPrefix);
            if (!matchesOwner) return false;
            if (input.index === CHANNEL_DELIVERIES_INDEX_ID.byOwnerUpdatedAt) return true;
            if (input.index === CHANNEL_DELIVERIES_INDEX_ID.byOwnerAttention) {
              return third === undefined || row.value.attention === third;
            }
            return (third === undefined || row.value['record-kind'] === third)
              && (fourth === undefined || row.value.attention === fourth);
          });
        }
        if (input.index === CHANNEL_DELIVERIES_INDEX_ID.byRetryDue) {
          return row.value.terminal === prefix;
        }
        if (input.index === CHANNEL_DELIVERIES_INDEX_ID.byTerminalUpdatedAt) {
          const updatedAt = row.value['updated-at'];
          return row.value.terminal === prefix
            && matchesTestCollectionNumericRange(updatedAt, input.range);
        }
        if (prefix === CHANNEL_STATE_RECORD_KIND.binding) {
          return row.value['record-kind'] === CHANNEL_STATE_RECORD_KIND.binding;
        }
        return true;
      })
      .sort(compareRows);
    // A retained keyset anchor can have been deleted by the preceding page.
    // Its stored index key still defines the continuation, just as the real
    // Collection cursor does; absence from the live result is not page one.
    const cursorRow = input.cursor === undefined ? undefined : this.rows.get(input.cursor);
    const afterCursor = cursorRow === undefined ? undefined : all.findIndex(row => compareRows(row, cursorRow) > 0);
    const cursorIndex = afterCursor === undefined
      ? input.cursor === undefined ? 0 : Math.max(0, all.findIndex(row => row.rowId === input.cursor) + 1)
      : afterCursor < 0 ? all.length : afterCursor;
    const rows = all.slice(cursorIndex, cursorIndex + limit);
    const final = rows.at(-1);
    return {
      rows,
      changeCursor: 1,
      ...(final !== undefined && cursorIndex + rows.length < all.length ? { nextCursor: final.rowId } : {}),
    };
  }
}

