import type { ConversationResolvedEndpointV1 } from '@happier-dev/channels-protocol/v1';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { MAX_PLUGIN_TRANSCRIPT_ACTIVITIES_PER_RESOURCE_V1 } from '@happier-dev/plugin-sdk/resources';
import { describe, expect, it } from 'vitest';

import {
  CHANNEL_DELIVERIES_FIELD,
  CHANNEL_DELIVERIES_INDEX_ID,
  CHANNEL_DELIVERIES_RECORD_KIND,
} from './collections.js';
import { readConversationOutwardDeliveryTranscriptActivities } from './outwardDelivery.js';
import { assertChannelsTestCollectionQueryLimit } from './testkit/collectionQueryBound.js';

type StoredRow = Readonly<{
  rowId: string;
  revision: number;
  value: Record<string, JsonValue>;
}>;

type QueryRequest = Readonly<{
  index?: string;
  prefix?: readonly (string | number | boolean | null)[];
  prefixes?: readonly (readonly (string | number | boolean | null)[])[];
  order?: 'asc' | 'desc';
  cursor?: string;
  limit?: number;
}>;

const endpoint: ConversationResolvedEndpointV1 = {
  kind: 'direct',
  audience: 'direct',
  id: 'chat-1',
};

function compareCodeUnits(left: string, right: string): number {
  return left === right ? 0 : left < right ? -1 : 1;
}

function makeCustodyId(seed: number): string {
  const bytes = Buffer.alloc(32, 0);
  bytes.writeUInt32BE(seed, 0);
  bytes.writeUInt32BE(0xa7095001, 28);
  return bytes.toString('base64url');
}

function makeDeliveryRow(input: Readonly<{
  custodyId: string;
  connectionId: string;
  bindingId: string;
  state: 'ready' | 'retryDue' | 'partial' | 'outcomeUnknown' | 'notDelivered' | 'delivered';
  terminal?: boolean;
  attention?: boolean;
  controlId?: string;
}>): StoredRow {
  const isTerminal = input.terminal ?? (
    input.state !== 'ready' && input.state !== 'retryDue'
  );
  const needsAttention = input.attention ?? (
    input.state === 'partial' || input.state === 'outcomeUnknown' || input.state === 'notDelivered'
  );
  return {
    rowId: input.custodyId,
    revision: 1,
    value: {
      [CHANNEL_DELIVERIES_FIELD.id]: input.custodyId,
      [CHANNEL_DELIVERIES_FIELD.recordKind]: CHANNEL_DELIVERIES_RECORD_KIND.outwardDelivery,
      [CHANNEL_DELIVERIES_FIELD.version]: 1,
      [CHANNEL_DELIVERIES_FIELD.connectionId]: input.connectionId,
      [CHANNEL_DELIVERIES_FIELD.bindingId]: input.bindingId,
      [CHANNEL_DELIVERIES_FIELD.terminal]: isTerminal,
      [CHANNEL_DELIVERIES_FIELD.attention]: needsAttention,
      ...(input.state === 'retryDue' ? { [CHANNEL_DELIVERIES_FIELD.retryNotBefore]: 200 } : {}),
      [CHANNEL_DELIVERIES_FIELD.createdAt]: 100,
      [CHANNEL_DELIVERIES_FIELD.updatedAt]: 100,
      payload: {
        source: {
          kind: 'controlResponse',
          controlId: input.controlId ?? `ctrl-${input.bindingId}`,
          controlKind: 'recovery',
        },
        routeAuthority: {
          connectionAuthorityEpoch: 4,
          bindingRevision: 1,
          bindingAuthorityEpoch: 7,
        },
        endpoint,
        content: input.state === 'delivered' ? null : { text: `body-${input.bindingId}` },
        deliveryKey: `key-${input.custodyId}`,
        replyContext: null,
        mentionPolicy: 'none',
        linkPreviewPolicy: 'suppress',
        state: input.state,
        attemptCount: input.state === 'ready' ? 0 : 1,
        attemptId: null,
        startedAt: null,
        providerMessageIds: [],
        failedChunk: input.state === 'partial' ? 1 : null,
        archiveRecovery: null,
      },
    },
  };
}

class CanonicalDeliveriesTestCollection {
  readonly rows = new Map<string, StoredRow>();
  readonly byOwnerAttentionCalls: QueryRequest[] = [];
  readonly byRetryDueCalls: QueryRequest[] = [];
  pageSize: number | undefined;
  onQuery?: (request: QueryRequest, options?: Readonly<{ signal?: AbortSignal }>) => void | Promise<void>;

  constructor(options?: Readonly<{ pageSize?: number }>) {
    this.pageSize = options?.pageSize;
  }

  add(row: StoredRow): void {
    this.rows.set(row.rowId, row);
  }

  async query(request: QueryRequest, options?: Readonly<{ signal?: AbortSignal }>) {
    assertChannelsTestCollectionQueryLimit(request.limit);
    if (request.prefixes !== undefined && request.prefixes.length > 1_000) {
      throw new Error(`Exceeded Account Collection max prefixes limit (1000): got ${request.prefixes.length}`);
    }
    if (request.index === CHANNEL_DELIVERIES_INDEX_ID.byOwnerAttention) {
      this.byOwnerAttentionCalls.push(request);
    } else if (request.index === CHANNEL_DELIVERIES_INDEX_ID.byRetryDue) {
      this.byRetryDueCalls.push(request);
    }
    if (this.onQuery !== undefined) {
      await this.onQuery(request, options);
    }
    options?.signal?.throwIfAborted();

    const prefixes = request.prefixes ?? (request.prefix !== undefined ? [request.prefix] : [[]]);
    const matching = [...this.rows.values()]
      .filter((row) => {
        if (request.index === CHANNEL_DELIVERIES_INDEX_ID.byRetryDue) {
          return prefixes.some((prefix) => prefix[0] === undefined || row.value.terminal === prefix[0]);
        }
        if (request.index === CHANNEL_DELIVERIES_INDEX_ID.byOwnerAttention) {
          return prefixes.some((prefix) => (
            row.value[CHANNEL_DELIVERIES_FIELD.connectionId] === prefix[0]
            && (prefix[1] === undefined || (row.value[CHANNEL_DELIVERIES_FIELD.bindingId] ?? null) === prefix[1])
            && (prefix[2] === undefined || row.value[CHANNEL_DELIVERIES_FIELD.attention] === prefix[2])
          ));
        }
        return false;
      })
      .sort((left, right) => {
        if (request.index === CHANNEL_DELIVERIES_INDEX_ID.byOwnerAttention) {
          const cmp = compareCodeUnits(
            String(left.value[CHANNEL_DELIVERIES_FIELD.connectionId] ?? ''),
            String(right.value[CHANNEL_DELIVERIES_FIELD.connectionId] ?? ''),
          )
            || compareCodeUnits(
              String(left.value[CHANNEL_DELIVERIES_FIELD.bindingId] ?? ''),
              String(right.value[CHANNEL_DELIVERIES_FIELD.bindingId] ?? ''),
            )
            || (Number(left.value[CHANNEL_DELIVERIES_FIELD.attention] === true)
              - Number(right.value[CHANNEL_DELIVERIES_FIELD.attention] === true))
            || compareCodeUnits(left.rowId, right.rowId);
          return request.order === 'desc' ? -cmp : cmp;
        }
        const cmp = compareCodeUnits(left.rowId, right.rowId);
        return request.order === 'desc' ? -cmp : cmp;
      });

    const start = request.cursor === undefined
      ? 0
      : matching.findIndex((row) => row.rowId === request.cursor) + 1;
    const effectiveLimit = this.pageSize !== undefined
      ? Math.min(this.pageSize, request.limit ?? this.pageSize)
      : (request.limit ?? matching.length);
    const sliceStart = Math.max(start, 0);
    const rows = matching.slice(sliceStart, sliceStart + effectiveLimit);
    const hasMore = sliceStart + rows.length < matching.length;
    return {
      rows,
      changeCursor: 1,
      ...(hasMore && rows.length > 0 ? { nextCursor: rows.at(-1)!.rowId } : {}),
    };
  }
}

describe('readConversationOutwardDeliveryTranscriptActivities byOwnerAttention batching (W95A-7)', () => {
  it('reduces byOwnerAttention queries from 25 to 1 (-96%) for K=25 targets while preserving canonical order', async () => {
    const deliveries = new CanonicalDeliveriesTestCollection();
    const bindingTargets = Array.from({ length: 25 }, (_, i) => ({
      connectionId: i % 2 === 0 ? 'connection-b' : 'connection-A',
      bindingId: `binding-${String(24 - i).padStart(2, '0')}`,
    }));

    const activeRow = makeDeliveryRow({
      custodyId: makeCustodyId(1),
      connectionId: 'connection-b',
      bindingId: 'binding-20',
      state: 'ready',
    });
    const attentionA = makeDeliveryRow({
      custodyId: makeCustodyId(2),
      connectionId: 'connection-A',
      bindingId: 'binding-03',
      state: 'partial',
    });
    const attentionB = makeDeliveryRow({
      custodyId: makeCustodyId(3),
      connectionId: 'connection-A',
      bindingId: 'binding-17',
      state: 'outcomeUnknown',
    });
    const attentionC = makeDeliveryRow({
      custodyId: makeCustodyId(4),
      connectionId: 'connection-b',
      bindingId: 'binding-02',
      state: 'notDelivered',
    });
    const unrelatedRow = makeDeliveryRow({
      custodyId: makeCustodyId(5),
      connectionId: 'connection-other',
      bindingId: 'binding-other',
      state: 'outcomeUnknown',
    });
    const deliveredRow = makeDeliveryRow({
      custodyId: makeCustodyId(6),
      connectionId: 'connection-A',
      bindingId: 'binding-03',
      state: 'delivered',
    });

    deliveries.add(activeRow);
    deliveries.add(attentionC);
    deliveries.add(attentionB);
    deliveries.add(attentionA);
    deliveries.add(unrelatedRow);
    deliveries.add(deliveredRow);

    const snapshot = await readConversationOutwardDeliveryTranscriptActivities({
      deliveriesCollection: deliveries as never,
      signal: new AbortController().signal,
      bindingTargets,
    });

    expect(deliveries.byRetryDueCalls).toHaveLength(1);
    expect(deliveries.byOwnerAttentionCalls).toHaveLength(1);
    expect(deliveries.byOwnerAttentionCalls[0]?.prefixes).toHaveLength(25);
    expect(deliveries.byOwnerAttentionCalls[0]?.prefix).toBeUndefined();

    // Verify canonical code-unit sort order of prefixes (`connection-A` precedes `connection-b`).
    const sortedExpectedPrefixes = [...bindingTargets]
      .sort((l, r) => compareCodeUnits(l.connectionId, r.connectionId) || compareCodeUnits(l.bindingId, r.bindingId))
      .map((t) => [t.connectionId, t.bindingId, true]);
    expect(deliveries.byOwnerAttentionCalls[0]?.prefixes).toEqual(sortedExpectedPrefixes);

    expect(snapshot.kind).toBe('ready');
    if (snapshot.kind !== 'ready') throw new Error('expected ready');
    expect(snapshot.activities.map((a) => ({ phase: a.phase, status: a.status }))).toEqual([
      { phase: 'running', status: 'Waiting to deliver' },
      { phase: 'failed', status: 'Delivery was only partly sent' },
      { phase: 'failed', status: 'Delivery outcome is unknown' },
      { phase: 'failed', status: 'Delivery was not sent' },
    ]);
  });

  it('chunks K=1,005 targets into 2 byOwnerAttention batches (1,000 + 5) and handles multi-page nextCursor pagination', async () => {
    const bindingTargets = Array.from({ length: 1_005 }, (_, i) => ({
      connectionId: 'connection-1',
      bindingId: `binding-${String(i).padStart(4, '0')}`,
    }));

    // Part A: empty attention set -> exact 2 chunk calls (1000 + 5).
    const emptyDeliveries = new CanonicalDeliveriesTestCollection();
    const emptyResult = await readConversationOutwardDeliveryTranscriptActivities({
      deliveriesCollection: emptyDeliveries as never,
      signal: new AbortController().signal,
      bindingTargets,
    });
    expect(emptyResult).toEqual({ kind: 'ready', activities: [] });
    expect(emptyDeliveries.byOwnerAttentionCalls).toHaveLength(2);
    expect(emptyDeliveries.byOwnerAttentionCalls[0]?.prefixes).toHaveLength(1_000);
    expect(emptyDeliveries.byOwnerAttentionCalls[1]?.prefixes).toHaveLength(5);

    // Part B: paginated rows across both chunks (pageSize = 2 -> chunk 1 uses 2 pages via nextCursor, chunk 2 uses 1 page).
    const pagedDeliveries = new CanonicalDeliveriesTestCollection({ pageSize: 2 });
    const rowChunk1A = makeDeliveryRow({ custodyId: makeCustodyId(10), connectionId: 'connection-1', bindingId: 'binding-0000', state: 'partial' });
    const rowChunk1B = makeDeliveryRow({ custodyId: makeCustodyId(11), connectionId: 'connection-1', bindingId: 'binding-0500', state: 'outcomeUnknown' });
    const rowChunk1C = makeDeliveryRow({ custodyId: makeCustodyId(12), connectionId: 'connection-1', bindingId: 'binding-0999', state: 'notDelivered' });
    const rowChunk2A = makeDeliveryRow({ custodyId: makeCustodyId(13), connectionId: 'connection-1', bindingId: 'binding-1000', state: 'partial' });
    const rowChunk2B = makeDeliveryRow({ custodyId: makeCustodyId(14), connectionId: 'connection-1', bindingId: 'binding-1004', state: 'outcomeUnknown' });
    for (const row of [rowChunk2B, rowChunk1C, rowChunk2A, rowChunk1B, rowChunk1A]) {
      pagedDeliveries.add(row);
    }

    const pagedResult = await readConversationOutwardDeliveryTranscriptActivities({
      deliveriesCollection: pagedDeliveries as never,
      signal: new AbortController().signal,
      bindingTargets,
    });
    expect(pagedResult.kind).toBe('ready');
    if (pagedResult.kind !== 'ready') throw new Error('expected ready');
    expect(pagedResult.activities).toHaveLength(5);
    expect(pagedResult.activities.map((a) => a.status)).toEqual([
      'Delivery was only partly sent',
      'Delivery outcome is unknown',
      'Delivery was not sent',
      'Delivery was only partly sent',
      'Delivery outcome is unknown',
    ]);
    // Chunk 1: 2 pages (rows 0000+0500, then row 0999 with cursor); Chunk 2: 1 page (rows 1000+1004).
    expect(pagedDeliveries.byOwnerAttentionCalls).toHaveLength(3);
    expect(pagedDeliveries.byOwnerAttentionCalls[0]?.cursor).toBeUndefined();
    expect(pagedDeliveries.byOwnerAttentionCalls[1]?.cursor).toBe(rowChunk1B.rowId);
    expect(pagedDeliveries.byOwnerAttentionCalls[2]?.cursor).toBeUndefined();
  });

  it('stops early at MAX_PLUGIN_TRANSCRIPT_ACTIVITIES_PER_RESOURCE_V1 without fetching extra pages or chunks', async () => {
    const bindingTargets = Array.from({ length: 1_005 }, (_, i) => ({
      connectionId: 'connection-1',
      bindingId: `binding-${String(i).padStart(4, '0')}`,
    }));
    const deliveries = new CanonicalDeliveriesTestCollection({
      pageSize: MAX_PLUGIN_TRANSCRIPT_ACTIVITIES_PER_RESOURCE_V1,
    });
    for (let i = 0; i < MAX_PLUGIN_TRANSCRIPT_ACTIVITIES_PER_RESOURCE_V1 + 5; i += 1) {
      deliveries.add(makeDeliveryRow({
        custodyId: makeCustodyId(100 + i),
        connectionId: 'connection-1',
        bindingId: `binding-${String(i).padStart(4, '0')}`,
        state: 'partial',
      }));
    }
    // Also add one row in chunk 2 that should never be reached.
    deliveries.add(makeDeliveryRow({
      custodyId: makeCustodyId(999),
      connectionId: 'connection-1',
      bindingId: 'binding-1002',
      state: 'outcomeUnknown',
    }));

    const snapshot = await readConversationOutwardDeliveryTranscriptActivities({
      deliveriesCollection: deliveries as never,
      signal: new AbortController().signal,
      bindingTargets,
    });

    expect(snapshot.kind).toBe('ready');
    if (snapshot.kind !== 'ready') throw new Error('expected ready');
    expect(snapshot.activities).toHaveLength(MAX_PLUGIN_TRANSCRIPT_ACTIVITIES_PER_RESOURCE_V1);
    expect(deliveries.byOwnerAttentionCalls).toHaveLength(1);
  });

  it('dedupes rows seen in both byRetryDue and byOwnerAttention via seenRowIds', async () => {
    const deliveries = new CanonicalDeliveriesTestCollection();
    // Legacy retained retryDue row carrying both terminal=false and attention=true.
    deliveries.add(makeDeliveryRow({
      custodyId: makeCustodyId(200),
      connectionId: 'connection-1',
      bindingId: 'binding-1',
      state: 'retryDue',
      terminal: false,
      attention: true,
    }));
    deliveries.add(makeDeliveryRow({
      custodyId: makeCustodyId(201),
      connectionId: 'connection-1',
      bindingId: 'binding-2',
      state: 'outcomeUnknown',
    }));

    const snapshot = await readConversationOutwardDeliveryTranscriptActivities({
      deliveriesCollection: deliveries as never,
      signal: new AbortController().signal,
      bindingTargets: [
        { connectionId: 'connection-1', bindingId: 'binding-1' },
        { connectionId: 'connection-1', bindingId: 'binding-2' },
      ],
    });

    expect(snapshot.kind).toBe('ready');
    if (snapshot.kind !== 'ready') throw new Error('expected ready');
    expect(snapshot.activities.map((a) => a.status)).toEqual([
      'Delivery will retry',
      'Delivery outcome is unknown',
    ]);
    expect(deliveries.byOwnerAttentionCalls).toHaveLength(1);
  });

  it('projects unreadable rows for corrupt payload, missing owner fields, and mismatched prefix rows under byOwnerAttention', async () => {
    const readableRow = makeDeliveryRow({
      custodyId: makeCustodyId(300),
      connectionId: 'connection-1',
      bindingId: 'binding-1',
      state: 'partial',
    });
    const corruptPayloadRow: StoredRow = {
      rowId: makeCustodyId(301),
      revision: 1,
      value: {
        id: makeCustodyId(301),
        'connection-id': 'connection-1',
        'binding-id': 'binding-1',
        attention: true,
        custody: { state: 'not-a-custody-state' },
      },
    };
    const missingOwnerFieldsRow: StoredRow = {
      rowId: makeCustodyId(302),
      revision: 1,
      value: {
        id: makeCustodyId(302),
        attention: true,
      },
    };
    const mismatchedOwnerRow = makeDeliveryRow({
      custodyId: makeCustodyId(303),
      connectionId: 'connection-999',
      bindingId: 'binding-999',
      state: 'outcomeUnknown',
    });

    const snapshot = await readConversationOutwardDeliveryTranscriptActivities({
      deliveriesCollection: {
        async query(request: QueryRequest) {
          assertChannelsTestCollectionQueryLimit(request.limit);
          if (request.index === CHANNEL_DELIVERIES_INDEX_ID.byRetryDue) {
            return { rows: [], changeCursor: 1 };
          }
          // Simulate storage returning all four rows under the batched byOwnerAttention query.
          return {
            rows: [readableRow, corruptPayloadRow, missingOwnerFieldsRow, mismatchedOwnerRow],
            changeCursor: 1,
          };
        },
      } as never,
      signal: new AbortController().signal,
      bindingTargets: [
        { connectionId: 'connection-1', bindingId: 'binding-1' },
        { connectionId: 'connection-1', bindingId: 'binding-2' },
      ],
    });

    expect(snapshot.kind).toBe('ready');
    if (snapshot.kind !== 'ready') throw new Error('expected ready');
    expect(snapshot.activities.map((a) => ({ phase: a.phase, status: a.status, dismissible: a.dismissible }))).toEqual([
      { phase: 'failed', status: 'Delivery was only partly sent', dismissible: true },
      { phase: 'failed', status: 'Delivery details could not be read', dismissible: true },
      { phase: 'failed', status: 'Delivery details could not be read', dismissible: true },
      { phase: 'failed', status: 'Delivery details could not be read', dismissible: true },
    ]);
  });

  it('rejects invalid bindingTargets and duplicate derived localActivityIds with invalidRow', async () => {
    const deliveries = new CanonicalDeliveriesTestCollection();
    const invalidTarget = await readConversationOutwardDeliveryTranscriptActivities({
      deliveriesCollection: deliveries as never,
      signal: new AbortController().signal,
      bindingTargets: [{ connectionId: '', bindingId: 'binding-1' }],
    });
    expect(invalidTarget).toEqual({ kind: 'invalid', reason: 'invalidRow' });
    expect(deliveries.byRetryDueCalls).toHaveLength(0);
    expect(deliveries.byOwnerAttentionCalls).toHaveLength(0);

    // Two distinct 43-char base64url rowIds whose trailing 2 unused bits differ
    // decode to the identical 32-byte digest -> identical localActivityId.
    const dupRowA: StoredRow = {
      rowId: `${'A'.repeat(42)}A`,
      revision: 1,
      value: { id: `${'A'.repeat(42)}A`, 'connection-id': 'connection-1', 'binding-id': 'binding-1', attention: true },
    };
    const dupRowB: StoredRow = {
      rowId: `${'A'.repeat(42)}B`,
      revision: 1,
      value: { id: `${'A'.repeat(42)}B`, 'connection-id': 'connection-1', 'binding-id': 'binding-1', attention: true },
    };
    deliveries.add(dupRowA);
    deliveries.add(dupRowB);

    const dupResult = await readConversationOutwardDeliveryTranscriptActivities({
      deliveriesCollection: deliveries as never,
      signal: new AbortController().signal,
      bindingTargets: [{ connectionId: 'connection-1', bindingId: 'binding-1' }],
    });
    expect(dupResult).toEqual({ kind: 'invalid', reason: 'invalidRow' });
  });

  it('preserves abort cancellation and storageUnavailable error semantics across batched queries', async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    const deliveries = new CanonicalDeliveriesTestCollection();
    const cancelledBefore = await readConversationOutwardDeliveryTranscriptActivities({
      deliveriesCollection: deliveries as never,
      signal: preAborted.signal,
      bindingTargets: [{ connectionId: 'connection-1', bindingId: 'binding-1' }],
    });
    expect(cancelledBefore).toEqual({ kind: 'unavailable', reason: 'cancelled' });
    expect(deliveries.byRetryDueCalls).toHaveLength(0);
    expect(deliveries.byOwnerAttentionCalls).toHaveLength(0);

    // Abort mid-flight when byOwnerAttention throws.
    const midAbort = new AbortController();
    const abortingDeliveries = new CanonicalDeliveriesTestCollection();
    abortingDeliveries.onQuery = (request) => {
      if (request.index === CHANNEL_DELIVERIES_INDEX_ID.byOwnerAttention) {
        midAbort.abort();
        throw new Error('aborted');
      }
    };
    const cancelledMid = await readConversationOutwardDeliveryTranscriptActivities({
      deliveriesCollection: abortingDeliveries as never,
      signal: midAbort.signal,
      bindingTargets: [{ connectionId: 'connection-1', bindingId: 'binding-1' }],
    });
    expect(cancelledMid).toEqual({ kind: 'unavailable', reason: 'cancelled' });

    // Non-abort storage error on byOwnerAttention.
    const failingDeliveries = new CanonicalDeliveriesTestCollection();
    failingDeliveries.onQuery = (request) => {
      if (request.index === CHANNEL_DELIVERIES_INDEX_ID.byOwnerAttention) {
        throw new Error('storage down');
      }
    };
    const storageFailed = await readConversationOutwardDeliveryTranscriptActivities({
      deliveriesCollection: failingDeliveries as never,
      signal: new AbortController().signal,
      bindingTargets: [{ connectionId: 'connection-1', bindingId: 'binding-1' }],
    });
    expect(storageFailed).toEqual({ kind: 'unavailable', reason: 'storageUnavailable' });
  });
});
