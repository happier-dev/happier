import { describe, expect, it, vi } from 'vitest';
import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import type { PluginCollectionMutation, PluginCollectionQuery } from '@happier-dev/plugin-sdk/collections';
import { PLUGIN_COLLECTION_DEFAULT_DEPLOYMENT_LIMITS_V1 } from '@happier-dev/protocol/plugins/data/collectionLimitsV1';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1 } from '@happier-dev/triage-protocol/v1';

import { createTriageIssueEventSourceAdapterV1 } from './issueObserver.js';
import { writeIssueCheckpoints } from './issueCheckpoint.js';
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

function createMemoryCheckpointCollection() {
  const rows = new Map<string, { revision: number; value: { id: string; sourceInstanceId: string; checkpoint: Record<string, unknown> } }>();
  return {
    rows,
    collection: {
      query: async (query: PluginCollectionQuery) => {
        const prefixes = query.prefixes ?? [query.prefix ?? []];
        return {
          rows: [...rows]
            .filter(([rowId, row]) => prefixes.some(prefix =>
              (prefix[0] === undefined || prefix[0] === row.value.sourceInstanceId)
              && (prefix[1] === undefined || prefix[1] === rowId)))
            .map(([rowId, row]) => ({ rowId, ...row })),
          changeCursor: 0,
        };
      },
      batch: async (operations: readonly PluginCollectionMutation<{ id: string; sourceInstanceId: string; checkpoint: Record<string, unknown> }>[]) => {
        const results = operations.map(operation => {
          if (operation.kind !== 'put') throw new Error('Expected put');
          const current = rows.get(operation.value.id);
          return { rowId: operation.value.id, revision: (current?.revision ?? 0) + 1, deleted: false };
        });
        operations.forEach((operation, index) => {
          if (operation.kind === 'put') rows.set(operation.value.id, { revision: results[index]!.revision, value: operation.value });
        });
        return { status: 'updated' as const, results, changeCursor: 0 };
      },
      limits: async () => ({
        ...PLUGIN_COLLECTION_DEFAULT_DEPLOYMENT_LIMITS_V1,
        maxRows: PLUGIN_COLLECTION_DEFAULT_DEPLOYMENT_LIMITS_V1.maxAccountRows,
        maxCollectionEncodedBytes: PLUGIN_COLLECTION_DEFAULT_DEPLOYMENT_LIMITS_V1.maxAccountBytes,
        basis: 'deployment' as const,
      }),
      measureBatch: async (operations: readonly PluginCollectionMutation<{ id: string; sourceInstanceId: string; checkpoint: Record<string, unknown> }>[]) => ({
        overheadEncodedBytes: 0,
        operationEncodedBytes: operations.map(operation => new TextEncoder().encode(JSON.stringify(operation)).byteLength),
      }),
    },
  };
}

describe('Flow #17A createTriageIssueEventSourceAdapterV1 save() concurrent transition fan-out', () => {
  it('publishes all issue transitions concurrently in save() instead of awaiting serially', async () => {
    const fixture = createTriageSourceV1Fixture();
    const instance = fixture.configuredInstance;
    const baseItem = fixture.scanResult.observations[0]!;
    if (baseItem.kind !== 'present') throw new Error('Expected present fixture observation');
    const batchCount = 8;
    const multiObservations = Array.from({ length: batchCount }, (_, idx) => ({
      ...baseItem,
      localRef: { ...baseItem.localRef, entryId: `issue-${idx + 1}` },
      locator: { ...baseItem.locator, displayPath: `example/repository #${idx + 1}` },
      snapshot: { ...baseItem.snapshot, title: `Issue ${idx + 1}` },
    }));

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

    const gates: Array<ReturnType<typeof createDeferred<unknown>>> = [];
    let activeInFlight = 0;
    let peakInFlight = 0;
    const notificationsSend = vi.fn(async () => {
      activeInFlight += 1;
      peakInFlight = Math.max(peakInFlight, activeInFlight);
      const gate = createDeferred<unknown>();
      gates.push(gate);
      try {
        return await gate.promise;
      } finally {
        activeInFlight -= 1;
      }
    });

    const { collection, rows } = createMemoryCheckpointCollection();
    const controller = new AbortController();
    const context = {
      surface: 'background',
      signal: controller.signal,
      services: {
        storage: { account: { collection: () => collection } },
        notifications: { send: notificationsSend },
        actions: {
          execute: vi.fn(async (action: unknown) => {
            if (action && typeof action === 'object' && 'pluginId' in action && 'localId' in action
              && action.pluginId === TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1.pluginId
              && action.localId === TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1.localId) {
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
      scanLimit: 50,
      scan: vi.fn(async () => ({ ...fixture.scanResult, observations: multiObservations })),
    });

    const attempt = { context, definition, definitions: [definition], source, isCurrent: async () => true };
    const observed = await adapter.observe(attempt);
    expect(observed.observations).toHaveLength(batchCount);
    expect(observed.checkpoint).toBeDefined();

    const savePromise = adapter.save({ ...attempt, checkpoint: observed.checkpoint! });
    // Yield microtasks so all concurrent notification calls launch before any gate settles.
    for (let i = 0; i < 6; i += 1) await Promise.resolve();

    // BEFORE: serial await launches only 1 notification before blocking -> peakInFlight === 1.
    // AFTER: Promise.all launches all 8 transitions concurrently -> peakInFlight === 8.
    expect(gates.length).toBe(batchCount);
    expect(peakInFlight).toBe(batchCount);

    for (const [idx, gate] of gates.entries()) {
      gate.resolve({ deliveries: [], replayed: false, notice: { artifactId: `n-${idx}`, changed: true, opened: true } });
    }
    await savePromise;
    expect(rows.size).toBe(batchCount);
  });

  it('overlaps collection.limits and collection.measureBatch concurrently in writeIssueCheckpoints', async () => {
    const { collection } = createMemoryCheckpointCollection();
    const limitsGate = createDeferred<Awaited<ReturnType<typeof collection.limits>>>();
    const measureGate = createDeferred<Awaited<ReturnType<typeof collection.measureBatch>>>();
    let inFlight = 0;
    let peakInFlight = 0;
    const origLimits = collection.limits;
    const origMeasure = collection.measureBatch;
    collection.limits = async () => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      const res = await limitsGate.promise;
      inFlight -= 1;
      return res;
    };
    collection.measureBatch = async (ops) => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      const res = await measureGate.promise;
      inFlight -= 1;
      return res;
    };

    const controller = new AbortController();
    const op = {
      kind: 'put' as const,
      expectedRevision: 0,
      value: { id: 'cp-1', sourceInstanceId: 'inst-1', checkpoint: { v: 1 } },
    };
    const writePromise = writeIssueCheckpoints(collection as never, [op as never], controller.signal);
    for (let i = 0; i < 4; i += 1) await Promise.resolve();

    const bothStarted = peakInFlight === 2;
    limitsGate.resolve(await origLimits());
    measureGate.resolve(await origMeasure([op]));
    await writePromise;

    expect(bothStarted).toBe(true);
  });
});
