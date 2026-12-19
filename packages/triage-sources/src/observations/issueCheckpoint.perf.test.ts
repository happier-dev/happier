import { describe, expect, it, vi } from 'vitest';
import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import {
  PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
  type PluginCollectionMutation,
  type PluginCollectionQuery,
} from '@happier-dev/plugin-sdk/collections';
import { PLUGIN_COLLECTION_DEFAULT_DEPLOYMENT_LIMITS_V1 } from '@happier-dev/protocol/plugins/data/collectionLimitsV1';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1 } from '@happier-dev/triage-protocol/v1';

const { issueCheckpointRowIdSpy } = vi.hoisted(() => ({
  issueCheckpointRowIdSpy: vi.fn(),
}));

vi.mock('./issueCheckpoint.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./issueCheckpoint.js')>();
  return {
    ...actual,
    issueCheckpointRowId: (...args: Parameters<typeof actual.issueCheckpointRowId>) => {
      issueCheckpointRowIdSpy(...args);
      return actual.issueCheckpointRowId(...args);
    },
  };
});

import { readIssueCheckpoints } from './issueCheckpoint.js';
import { createTriageIssueEventSourceAdapterV1 } from './issueObserver.js';
import { TRIAGE_ISSUE_EVENT_LOCAL_ID_V1 } from './issueSource.js';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createWaveBarrier() {
  let activeInFlight = 0;
  let peakInFlight = 0;
  let waveCount = 0;
  let waveSizes: number[] = [];
  let currentWave: Array<ReturnType<typeof createDeferred<void>>> = [];
  let flushScheduled = false;

  const reset = () => {
    activeInFlight = 0;
    peakInFlight = 0;
    waveCount = 0;
    waveSizes = [];
    currentWave = [];
    flushScheduled = false;
  };

  const enter = async () => {
    if (!flushScheduled) {
      waveCount += 1;
      flushScheduled = true;
      setTimeout(() => {
        flushScheduled = false;
        const batch = currentWave;
        currentWave = [];
        waveSizes.push(batch.length);
        for (const gate of batch) gate.resolve();
      }, 0);
    }
    activeInFlight += 1;
    peakInFlight = Math.max(peakInFlight, activeInFlight);
    const gate = createDeferred<void>();
    currentWave.push(gate);
    try {
      await gate.promise;
    } finally {
      activeInFlight -= 1;
    }
  };

  return {
    enter,
    reset,
    metrics: () => ({ waveCount, peakInFlight, waveSizes: [...waveSizes] }),
  };
}

type StoredCheckpointRow = {
  revision: number;
  value: { id: string; sourceInstanceId: string; checkpoint: Record<string, unknown> };
};

function createWaveTrackedCheckpointCollection(options: Readonly<{
  barrier: ReturnType<typeof createWaveBarrier>;
  onQuery?: (request: PluginCollectionQuery, callOptions?: { signal?: AbortSignal }) => Promise<void> | void;
}>) {
  // Keyed by (sourceInstanceId, rowId) so tests can verify strict prefix isolation.
  const rows = new Map<string, StoredCheckpointRow>();
  const rowKey = (sourceInstanceId: string, rowId: string) => `${sourceInstanceId}\0${rowId}`;

  const query = vi.fn(async (request: PluginCollectionQuery, callOptions?: { signal?: AbortSignal }) => {
    await options.barrier.enter();
    await options.onQuery?.(request, callOptions);
    const prefixes = request.prefixes ?? [request.prefix ?? []];
    const matched: Array<{ rowId: string; revision: number; value: StoredCheckpointRow['value'] }> = [];
    for (const prefix of prefixes) {
      const prefixSource = prefix[0];
      const prefixId = prefix[1];
      if (typeof prefixSource === 'string' && typeof prefixId === 'string') {
        const hit = rows.get(rowKey(prefixSource, prefixId));
        if (hit) matched.push({ rowId: prefixId, revision: hit.revision, value: hit.value });
      } else {
        for (const row of rows.values()) {
          if (
            (prefixSource === undefined || prefixSource === row.value.sourceInstanceId)
            && (prefixId === undefined || prefixId === row.value.id)
          ) {
            matched.push({ rowId: row.value.id, revision: row.revision, value: row.value });
          }
        }
      }
    }
    return { rows: matched, changeCursor: 0 };
  });

  const batch = vi.fn(async (operations: readonly PluginCollectionMutation<StoredCheckpointRow['value']>[]) => {
    for (const operation of operations) {
      if (operation.kind !== 'put') throw new Error('Expected put');
      const current = rows.get(rowKey(operation.value.sourceInstanceId, operation.value.id));
      const expected = operation.expectedRevision;
      if (expected === 'absent' ? current !== undefined : current?.revision !== expected) {
        return { status: 'conflict' as const, changeCursor: 0 };
      }
    }
    const results = operations.map((operation) => {
      if (operation.kind !== 'put') throw new Error('Expected put');
      const key = rowKey(operation.value.sourceInstanceId, operation.value.id);
      const current = rows.get(key);
      const nextRevision = (current?.revision ?? 0) + 1;
      rows.set(key, { revision: nextRevision, value: operation.value });
      return { rowId: operation.value.id, revision: nextRevision, deleted: false };
    });
    return { status: 'updated' as const, results, changeCursor: 0 };
  });

  return {
    rows,
    rowKey,
    query,
    batch,
    collection: {
      query,
      batch,
      limits: async () => ({
        ...PLUGIN_COLLECTION_DEFAULT_DEPLOYMENT_LIMITS_V1,
        maxRows: PLUGIN_COLLECTION_DEFAULT_DEPLOYMENT_LIMITS_V1.maxAccountRows,
        maxCollectionEncodedBytes: PLUGIN_COLLECTION_DEFAULT_DEPLOYMENT_LIMITS_V1.maxAccountBytes,
        basis: 'deployment' as const,
      }),
      measureBatch: async (operations: readonly PluginCollectionMutation<StoredCheckpointRow['value']>[]) => ({
        overheadEncodedBytes: 0,
        operationEncodedBytes: operations.map((operation) => new TextEncoder().encode(JSON.stringify(operation)).byteLength),
      }),
    },
  };
}

function createObserverHarness(params: Readonly<{
  issueCount: number;
  collection: ReturnType<typeof createWaveTrackedCheckpointCollection>['collection'];
  signal: AbortSignal;
}>) {
  const fixture = createTriageSourceV1Fixture();
  const instance = fixture.configuredInstance;
  const baseItem = fixture.scanResult.observations[0]!;
  if (baseItem.kind !== 'present') throw new Error('Expected present fixture observation');

  const initialObservations = Array.from({ length: params.issueCount }, (_, idx) => ({
    ...baseItem,
    localRef: { ...baseItem.localRef, entryId: `issue-${idx + 1}` },
    locator: { ...baseItem.locator, displayPath: `example/repository #${idx + 1}` },
    snapshot: { ...baseItem.snapshot, title: `Issue ${idx + 1}` },
  }));
  let currentObservations = initialObservations;

  const source = {
    v: 1 as const,
    instance,
    checkPeriodMs: 60_000,
    investigation: { mode: 'inbox' as const },
  };
  const definition = {
    automationId: 'automation-1',
    triggerId: 'trigger-1',
    triggerRevision: 1,
    eventRef: { pluginId: instance.instance.source.pluginId, localId: TRIAGE_ISSUE_EVENT_LOCAL_ID_V1 },
    sourceInstanceId: instance.instance.sourceInstanceId,
    sourceSelectorId: '00000000-0000-4000-8000-000000000001',
    sourceContractVersion: 1 as const,
    sourceConfig: source,
    observationTransport: {
      kind: 'checkpointedPull' as const,
      watcherMaterializationRef: { pluginId: instance.instance.source.pluginId, machineId: 'machine-1', materializationId: 'mat-1' },
    },
    filter: null,
    maximumObservationAgeMs: null,
  };

  const notificationsSend = vi.fn(async () => ({
    deliveries: [],
    replayed: false,
    notice: { artifactId: 'n-1', changed: true, opened: true },
  }));
  const context = {
    surface: 'background',
    signal: params.signal,
    services: {
      storage: { account: { collection: () => params.collection } },
      notifications: { send: notificationsSend },
      actions: {
        execute: vi.fn(async (action: unknown) => {
          if (
            action && typeof action === 'object' && 'pluginId' in action && 'localId' in action
            && action.pluginId === TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1.pluginId
            && action.localId === TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1.localId
          ) {
            return {
              kind: 'read',
              status: 'complete',
              instances: [{ v: 1, lifecycle: 'active', configured: instance }],
            };
          }
          throw new Error(`Unexpected action ${String(action)}`);
        }),
      },
    },
  } as unknown as BackgroundServiceContext;

  const adapter = createTriageIssueEventSourceAdapterV1({
    pluginId: instance.instance.source.pluginId,
    sourceLocalId: instance.instance.source.localId,
    displayName: 'Example Issues',
    scanLimit: params.issueCount,
    scan: vi.fn(async () => ({
      ...fixture.scanResult,
      observations: currentObservations,
    })),
  });

  const attempt = { context, definition, definitions: [definition], source, isCurrent: async () => true };
  return {
    adapter,
    attempt,
    instance,
    initialObservations,
    setObservations: (next: typeof initialObservations) => {
      currentObservations = next;
    },
  };
}

describe('readIssueCheckpoints and issueObserver checkpoint read wave contracts', () => {
  it('collapses checkpoint read waves (ceil(N/200) -> 1) and halves issueCheckpointRowId hashes (2*N -> N) on an active multi-chunk source', async () => {
    const issueCount = PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 * 2 + 50; // 450 issues across 3 prefix chunks (200, 200, 50)
    const expectedChunks = Math.ceil(issueCount / PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1);
    const barrier = createWaveBarrier();
    const store = createWaveTrackedCheckpointCollection({ barrier });
    const controller = new AbortController();

    const harness = createObserverHarness({
      issueCount,
      collection: store.collection,
      signal: controller.signal,
    });

    // Cycle 1: establish an active 450-issue checkpointed source.
    const baseline = await harness.adapter.observe(harness.attempt);
    expect(baseline.complete).toBe(true);
    expect(baseline.observations).toHaveLength(issueCount);
    expect(baseline.checkpoint).toBeDefined();
    await harness.adapter.save({ ...harness.attempt, checkpoint: baseline.checkpoint! });
    expect(store.rows.size).toBe(issueCount);

    // Seed distractor rows (foreign sourceInstanceId + unrequested rowId in the same source) to prove exact prefix isolation.
    const firstCommitted = [...store.rows.values()][0]!;
    store.rows.set(store.rowKey('foreign-source-instance', firstCommitted.value.id), {
      revision: 99,
      value: {
        id: firstCommitted.value.id,
        sourceInstanceId: 'foreign-source-instance',
        checkpoint: { v: 1, signature: 'foreign-signature', ordinal: 99, state: 'active' },
      },
    });
    store.rows.set(store.rowKey(harness.instance.instance.sourceInstanceId, 'unrequested-row-id'), {
      revision: 99,
      value: {
        id: 'unrequested-row-id',
        sourceInstanceId: harness.instance.instance.sourceInstanceId,
        checkpoint: { v: 1, signature: 'unrequested-signature', ordinal: 99, state: 'active' },
      },
    });

    // Cycle 2: mutate 3 issues (one in each of the 3 chunks) on the active multi-chunk source.
    const updatedIndices = new Set([0, PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1, issueCount - 1]);
    harness.setObservations(harness.initialObservations.map((item, idx) => (
      updatedIndices.has(idx)
        ? {
            ...item,
            sourceUpdatedAtMs: (item.sourceUpdatedAtMs ?? 0) + 1_000,
            snapshot: { ...item.snapshot, title: `${item.snapshot.title} (updated)` },
          }
        : item
    )));

    barrier.reset();
    store.query.mockClear();
    issueCheckpointRowIdSpy.mockClear();

    const steadyState = await harness.adapter.observe(harness.attempt);
    expect(steadyState.complete).toBe(true);
    expect(steadyState.observations).toHaveLength(3);
    expect(
      steadyState.observations.map((obs) => {
        const payload = obs.payload as { phase: string; evidence: { items: Array<{ text: string }> } };
        return [payload.phase, payload.evidence.items[0]?.text];
      }),
    ).toEqual([
      ['updated', 'Issue 1 (updated)'],
      ['updated', `Issue ${PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 + 1} (updated)`],
      ['updated', `Issue ${issueCount} (updated)`],
    ]);

    // Verify exact prefix chunking contract at the collection owner.
    expect(store.query).toHaveBeenCalledTimes(expectedChunks);
    const requestedChunkSizes: number[] = [];
    const requestedIds = new Set<string>();
    for (const [request] of store.query.mock.calls) {
      expect(request.index).toBe('by-source');
      expect(request.order).toBe('asc');
      expect(request.limit).toBe(PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1);
      const prefixes = request.prefixes ?? [];
      requestedChunkSizes.push(prefixes.length);
      for (const prefix of prefixes) {
        expect(prefix[0]).toBe(harness.instance.instance.sourceInstanceId);
        requestedIds.add(String(prefix[1]));
      }
    }
    expect(requestedChunkSizes).toEqual([PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1, PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1, 50]);
    expect(requestedIds.size).toBe(issueCount);

    // Performance contracts: 3 serial waves -> 1 concurrent wave, and 2*N -> N SHA-256 checkpointRowId hashes.
    expect(barrier.metrics()).toEqual({
      waveCount: 1,
      peakInFlight: expectedChunks,
      waveSizes: [expectedChunks],
    });
    expect(issueCheckpointRowIdSpy).toHaveBeenCalledTimes(issueCount);
  });

  it('preserves exact prefix matching, per-chunk cursor continuation, and deterministic Map key order across concurrent multi-page chunks', async () => {
    const sourceInstanceId = 'source-instance-paged';
    const totalRows = PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 * 2 + 5; // 3 chunks: 200, 200, 5
    const rowIds = Array.from({ length: totalRows }, (_, i) => `paged-${String(i).padStart(4, '0')}`);

    const barrier = createWaveBarrier();
    const seenRequests: Array<{ chunkFirstId: string; cursor: string | undefined; prefixCount: number }> = [];

    const buildRow = (id: string) => ({
      rowId: id,
      revision: 2,
      value: {
        id,
        sourceInstanceId,
        checkpoint: { v: 1 as const, signature: `sig-${id}`, ordinal: 1, state: 'active' as const },
      },
    });

    const query = vi.fn(async (request: PluginCollectionQuery) => {
      await barrier.enter();
      const prefixes = request.prefixes ?? [];
      for (const prefix of prefixes) {
        expect(prefix[0]).toBe(sourceInstanceId);
      }
      const firstId = String(prefixes[0]![1]);
      seenRequests.push({ chunkFirstId: firstId, cursor: request.cursor, prefixCount: prefixes.length });

      // Chunk 0 paginates across 3 pages; Chunk 1 across 2 pages; Chunk 2 finishes immediately in wave 1.
      if (firstId === rowIds[0]) {
        if (request.cursor === undefined) {
          return { rows: prefixes.slice(0, 1).map((p) => buildRow(String(p[1]))), nextCursor: 'c0-p2', changeCursor: 0 };
        }
        if (request.cursor === 'c0-p2') {
          return { rows: prefixes.slice(1, 2).map((p) => buildRow(String(p[1]))), nextCursor: 'c0-p3', changeCursor: 0 };
        }
        return { rows: prefixes.slice(2).map((p) => buildRow(String(p[1]))), changeCursor: 0 };
      }
      if (firstId === rowIds[PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1]) {
        if (request.cursor === undefined) {
          return { rows: prefixes.slice(0, 1).map((p) => buildRow(String(p[1]))), nextCursor: 'c1-p2', changeCursor: 0 };
        }
        return { rows: prefixes.slice(1).map((p) => buildRow(String(p[1]))), changeCursor: 0 };
      }
      return { rows: prefixes.map((p) => buildRow(String(p[1]))), changeCursor: 0 };
    });

    const result = await readIssueCheckpoints(
      { query } as unknown as Parameters<typeof readIssueCheckpoints>[0],
      sourceInstanceId,
      rowIds,
      new AbortController().signal,
    );

    expect(result.size).toBe(totalRows);
    // Deterministic chunk-then-page insertion order even though Chunk 2 settled in Wave 1 before Chunk 0 settled in Wave 3.
    expect([...result.keys()]).toEqual(rowIds);
    expect(result.get(rowIds[0]!)?.value.sourceInstanceId).toBe(sourceInstanceId);
    expect(result.get(rowIds[totalRows - 1]!)?.value.sourceInstanceId).toBe(sourceInstanceId);
    expect(query).toHaveBeenCalledTimes(6);
    expect(seenRequests.filter((req) => req.chunkFirstId === rowIds[0]).map((req) => req.cursor)).toEqual([
      undefined,
      'c0-p2',
      'c0-p3',
    ]);
    expect(seenRequests.filter((req) => req.chunkFirstId === rowIds[PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1]).map((req) => req.cursor)).toEqual([
      undefined,
      'c1-p2',
    ]);
    expect(barrier.metrics()).toEqual({
      waveCount: 3,
      peakInFlight: 3,
      waveSizes: [3, 2, 1],
    });
  });

  it('propagates partial-chunk failure cleanly and recovers with zero poisoned state on retry', async () => {
    const issueCount = PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 * 2 + 50; // 450 issues across 3 chunks
    const barrier = createWaveBarrier();
    let failChunkIndex: number | null = 1;
    let queryIndex = 0;

    const store = createWaveTrackedCheckpointCollection({
      barrier,
      onQuery: () => {
        const current = queryIndex;
        queryIndex += 1;
        if (failChunkIndex !== null && current === failChunkIndex) {
          throw new Error('transient-chunk-1-failure');
        }
      },
    });

    const controller = new AbortController();
    const harness = createObserverHarness({
      issueCount,
      collection: store.collection,
      signal: controller.signal,
    });

    // Attempt 1 (direct readIssueCheckpoints): middle chunk fails, error propagates cleanly.
    const syntheticRowIds = Array.from({ length: issueCount }, (_, i) => `retry-${String(i).padStart(4, '0')}`);
    for (const id of syntheticRowIds) {
      store.rows.set(store.rowKey('retry-source', id), {
        revision: 1,
        value: {
          id,
          sourceInstanceId: 'retry-source',
          checkpoint: { v: 1, signature: `sig-${id}`, ordinal: 0, state: 'active' },
        },
      });
    }
    await expect(
      readIssueCheckpoints(
        store.collection as unknown as Parameters<typeof readIssueCheckpoints>[0],
        'retry-source',
        syntheticRowIds,
        controller.signal,
      ),
    ).rejects.toThrow('transient-chunk-1-failure');

    // Attempt 1 (active issueObserver.observe): middle chunk fails, rejects before any checkpoint write.
    queryIndex = 0;
    store.batch.mockClear();
    await expect(harness.adapter.observe(harness.attempt)).rejects.toThrow('transient-chunk-1-failure');
    expect(store.batch).not.toHaveBeenCalled();

    // Attempt 2 (retry after transient failure clears): succeeds cleanly with zero poisoned state.
    failChunkIndex = null;
    queryIndex = 0;
    barrier.reset();
    const retriedRows = await readIssueCheckpoints(
      store.collection as unknown as Parameters<typeof readIssueCheckpoints>[0],
      'retry-source',
      syntheticRowIds,
      controller.signal,
    );
    expect(retriedRows.size).toBe(issueCount);
    expect([...retriedRows.keys()]).toEqual(syntheticRowIds);
    expect(barrier.metrics()).toEqual({ waveCount: 1, peakInFlight: 3, waveSizes: [3] });

    barrier.reset();
    issueCheckpointRowIdSpy.mockClear();
    const retriedObserve = await harness.adapter.observe(harness.attempt);
    expect(retriedObserve.complete).toBe(true);
    expect(retriedObserve.observations).toHaveLength(issueCount);
    expect(barrier.metrics()).toEqual({ waveCount: 1, peakInFlight: 3, waveSizes: [3] });
    expect(issueCheckpointRowIdSpy).toHaveBeenCalledTimes(issueCount);
  });

  it('enforces pre-flight and mid-flight AbortSignal semantics without issuing post-abort continuation queries and recovers on retry', async () => {
    // 1. Pre-flight abort: zero queries issued.
    const preflightController = new AbortController();
    preflightController.abort(new Error('preflight-cancelled'));
    const preflightQuery = vi.fn(async () => ({ rows: [], changeCursor: 0 }));

    await expect(
      readIssueCheckpoints(
        { query: preflightQuery } as unknown as Parameters<typeof readIssueCheckpoints>[0],
        'source-instance-abort',
        ['row-1', 'row-2'],
        preflightController.signal,
      ),
    ).rejects.toThrow('preflight-cancelled');
    expect(preflightQuery).not.toHaveBeenCalled();

    // 2. Mid-flight abort during paginated multi-chunk read: stops before any continuation page.
    const sourceInstanceId = 'source-instance-midflight';
    const rowIds = Array.from(
      { length: PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 + 10 },
      (_, i) => `abort-${String(i).padStart(4, '0')}`,
    );
    const midflightController = new AbortController();
    const barrier = createWaveBarrier();
    let shouldAbortOnChunk0 = true;

    const query = vi.fn(async (request: PluginCollectionQuery) => {
      await barrier.enter();
      const prefixes = request.prefixes ?? [];
      const isChunk0 = String(prefixes[0]![1]) === rowIds[0];
      if (isChunk0 && request.cursor === undefined && shouldAbortOnChunk0) {
        midflightController.abort(new Error('midflight-cancelled'));
        return {
          rows: prefixes.slice(0, 1).map((prefix) => {
            const rowId = String(prefix[1]);
            return {
              rowId,
              revision: 1,
              value: {
                id: rowId,
                sourceInstanceId,
                checkpoint: { v: 1 as const, signature: `sig-${rowId}`, ordinal: 0, state: 'active' as const },
              },
            };
          }),
          nextCursor: 'chunk-0-page-2',
          changeCursor: 0,
        };
      }
      return {
        rows: prefixes.map((prefix) => {
          const rowId = String(prefix[1]);
          return {
            rowId,
            revision: 1,
            value: {
              id: rowId,
              sourceInstanceId,
              checkpoint: { v: 1 as const, signature: `sig-${rowId}`, ordinal: 0, state: 'active' as const },
            },
          };
        }),
        changeCursor: 0,
      };
    });

    await expect(
      readIssueCheckpoints(
        { query } as unknown as Parameters<typeof readIssueCheckpoints>[0],
        sourceInstanceId,
        rowIds,
        midflightController.signal,
      ),
    ).rejects.toThrow('midflight-cancelled');
    expect(query.mock.calls.some(([req]) => req.cursor !== undefined)).toBe(false);

    // 3. Subsequent invocation with a fresh signal succeeds cleanly.
    shouldAbortOnChunk0 = false;
    query.mockClear();
    barrier.reset();
    const recovered = await readIssueCheckpoints(
      { query } as unknown as Parameters<typeof readIssueCheckpoints>[0],
      sourceInstanceId,
      rowIds,
      new AbortController().signal,
    );
    expect(recovered.size).toBe(rowIds.length);
    expect([...recovered.keys()]).toEqual(rowIds);
  });
});
