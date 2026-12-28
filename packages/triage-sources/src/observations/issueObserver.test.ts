import { describe, expect, it, vi } from 'vitest';
import { runCheckpointedPluginEventObserverV1, type BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import { AutomationEventAdmitInputV1Schema } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import type { PluginCollectionMutation, PluginCollectionQuery } from '@happier-dev/plugin-sdk/collections';
import { PLUGIN_COLLECTION_DEFAULT_DEPLOYMENT_LIMITS_V1 } from '@happier-dev/protocol/plugins/data/collectionLimitsV1';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1, type TriageScanInputV1 } from '@happier-dev/triage-protocol/v1';

import { createTriageIssueEventSourceAdapterV1 } from './issueObserver.js';
import { TRIAGE_ISSUE_EVENT_LOCAL_ID_V1 } from './issueSource.js';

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

describe('createTriageIssueEventSourceAdapterV1 configured-source admission', () => {
  it('checks sources/read-configured-v1 once per admitted observe->save cycle and reports confirmed retirement and withholds it for incomplete or missing reads', async () => {
    const fixture = createTriageSourceV1Fixture();
    const instance = fixture.configuredInstance;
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

    let configuredLifecycle: 'active' | 'retired' | 'unreadable' | 'missing' = 'active';
    let configured = instance;
    let configuredReads = 0;
    const notificationsSent = vi.fn(async () => ({ deliveries: [], replayed: false, notice: { artifactId: 'n-1', changed: true, opened: true } }));
    const { collection, rows } = createMemoryCheckpointCollection();
    const controller = new AbortController();
    const context = {
      surface: 'background',
      signal: controller.signal,
      services: {
        storage: { account: { collection: () => collection } },
        notifications: { send: notificationsSent },
        actions: {
          execute: vi.fn(async (action: unknown) => {
            if (action && typeof action === 'object' && 'pluginId' in action && 'localId' in action
              && action.pluginId === TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1.pluginId
              && action.localId === TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1.localId) {
              configuredReads += 1;
              return {
                kind: 'read',
                status: configuredLifecycle === 'unreadable' ? 'truncated' : 'complete',
                instances: configuredLifecycle === 'missing' || configuredLifecycle === 'unreadable'
                  ? [] : [{ v: 1, lifecycle: configuredLifecycle, configured }],
              };
            }
            throw new Error(`Unexpected action ${String(action)}`);
          }),
        },
      },
    } as unknown as BackgroundServiceContext;

    const scan = vi.fn(async () => fixture.scanResult);

    const adapter = createTriageIssueEventSourceAdapterV1({
      pluginId: instance.instance.source.pluginId,
      sourceLocalId: instance.instance.source.localId,
      displayName: 'Example Issues',
      scanLimit: 50,
      scan,
    });

    const attempt = { context, definition, definitions: [definition], source, isCurrent: async () => true };
    const observed = await adapter.observe(attempt);
    expect(observed.complete).toBe(true);
    expect(observed.observations).toHaveLength(1);
    expect(observed.checkpoint).toBeDefined();
    expect(configuredReads).toBe(1);

    await adapter.save({ ...attempt, checkpoint: observed.checkpoint! });
    expect(notificationsSent).toHaveBeenCalledTimes(1);
    expect(rows.size).toBe(1);
    // Admitted cycle checks configured-source currentness once at observe(), not a second time in save().
    expect(configuredReads).toBe(1);

    // If the configured source is retired before the next cycle, observe() fails closed without scanning.
    configuredLifecycle = 'retired';
    const retired = await adapter.observe(attempt);
    expect(retired).toEqual({
      observations: [], complete: false, nextEligibleAt: null,
      status: { state: 'attention', code: 'triage_issue_source_removed' },
    });
    for (const lifecycle of ['unreadable', 'missing'] as const) {
      configuredLifecycle = lifecycle;
      await expect(adapter.observe(attempt)).resolves.toEqual({
        observations: [], complete: false, nextEligibleAt: null,
      });
    }
    configuredLifecycle = 'active';
    configured = { ...instance, configuration: { ...instance.configuration, token: 'updated-scope' } };
    await expect(adapter.observe(attempt)).resolves.toEqual({
      observations: [], complete: false, nextEligibleAt: null,
      status: { state: 'attention', code: 'definitionStale' },
    });
    expect(scan).toHaveBeenCalledTimes(1);
    expect(configuredReads).toBe(5);
  });

  it('admits both periods on one issue checkpoint and scans at the shortest period', async () => {
    const fixture = createTriageSourceV1Fixture();
    const instance = fixture.configuredInstance;
    const pluginId = instance.instance.source.pluginId;
    const materialization = { pluginId, machineId: 'machine-1', materializationId: 'mat-1' };
    const sourceConfig = { v: 1 as const, instance, checkPeriodMs: 300_000, investigation: { mode: 'inbox' as const } };
    const slow = {
      automationId: 'automation-1', triggerId: 'slow', triggerRevision: 1,
      sourceSelectorId: '00000000-0000-4000-8000-000000000001',
      eventRef: { pluginId, localId: TRIAGE_ISSUE_EVENT_LOCAL_ID_V1 },
      sourceInstanceId: instance.instance.sourceInstanceId, sourceContractVersion: 1,
      observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: materialization },
      filter: null, maximumObservationAgeMs: null, sourceConfig,
    };
    const fast = { ...slow, automationId: 'automation-2', triggerId: 'fast',
      sourceSelectorId: '00000000-0000-4000-8000-000000000002',
      sourceConfig: { ...sourceConfig, checkPeriodMs: 60_000 },
    };
    const otherInstance = { ...instance, localInstanceKey: 'other-scope',
      instance: { ...instance.instance, sourceInstanceId: '2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e06' },
    };
    const other = { ...slow, automationId: 'automation-3', triggerId: 'other',
      sourceSelectorId: '00000000-0000-4000-8000-000000000003',
      sourceInstanceId: otherInstance.instance.sourceInstanceId,
      sourceConfig: { ...sourceConfig, instance: otherInstance },
    };
    let definitions = [slow, fast, other];
    const admitted: string[] = [];
    const { collection, rows } = createMemoryCheckpointCollection();
    const send = vi.fn(async () => ({ deliveries: [], replayed: false, notice: { artifactId: 'notice-1', changed: true, opened: true } }));
    const context = {
      surface: 'background', signal: new AbortController().signal, materialization,
      plugin: { id: pluginId, version: '1.0.0' },
      services: {
        events: { host: { subscribe: () => ({ dispose() {} }) } },
        storage: { account: { collection: () => collection } }, notifications: { send },
        actions: { execute: async (action: unknown, raw: unknown) => {
          if (action === 'automation.event.sources.list') return { kind: 'page', revision: '1', definitions, nextCursor: null };
          if (action === 'automation.event.source.status.report') return {};
          if (action === 'automation.event.admit') return {
            results: AutomationEventAdmitInputV1Schema.parse(raw).definitions.map(member => {
              admitted.push(member.triggerId);
              return { kind: 'admitted', checkpointSafe: true, runId: member.triggerId };
            }),
          };
          if (action === TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1) {
            const { exact } = raw as { exact: typeof instance };
            const configured = [instance, otherInstance].find(row => row.instance.sourceInstanceId === exact.instance.sourceInstanceId);
            return { kind: 'read', status: 'complete', instances: configured ? [{ v: 1, lifecycle: 'active', configured }] : [] };
          }
          throw new Error('Unexpected action');
        } },
      },
    } as unknown as BackgroundServiceContext;
    const scan = vi.fn(async (input: TriageScanInputV1) => {
      const result = fixture.scanResult;
      if (result.kind !== 'complete' || input.instance.localInstanceKey !== otherInstance.localInstanceKey) return result;
      return { ...result, observations: result.observations.map(observation => ({
        ...observation, localRef: { ...observation.localRef, collisionScope: 'other-scope' },
      })) };
    });
    const source = createTriageIssueEventSourceAdapterV1({
      pluginId, sourceLocalId: instance.instance.source.localId, displayName: 'Example Issues', scanLimit: 50, scan,
    });
    const cycle = () => runCheckpointedPluginEventObserverV1({ context, source, mode: 'once' });
    await cycle();

    expect(admitted.sort()).toEqual(['fast', 'other', 'slow']);
    expect(scan).toHaveBeenCalledTimes(2);
    expect(rows.size).toBe(2);
    expect(send).toHaveBeenCalledTimes(2);
    await cycle();
    const edited = { ...fast, triggerRevision: 2, sourceConfig: { ...fast.sourceConfig, checkPeriodMs: 120_000 } };
    definitions = [slow, edited, other];
    await cycle();
    expect(admitted).toHaveLength(3);
    expect(send).toHaveBeenCalledTimes(2);

    const start = Date.now();
    const decoded = source.decode(slow);
    if (!decoded) throw new Error('Expected to decode the watch');
    const next = await source.observe({ context, definition: slow, definitions: [slow, edited], source: decoded, isCurrent: async () => true });
    expect(next.nextEligibleAt).toBeGreaterThanOrEqual(start + 120_000);
    expect(next.nextEligibleAt).toBeLessThanOrEqual(Date.now() + 120_000);
  });

  it('skips save side effects when the cycle is no longer current', async () => {
    const fixture = createTriageSourceV1Fixture();
    const instance = fixture.configuredInstance;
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
    const notificationsSent = vi.fn(async () => ({ deliveries: [], replayed: false }));
    const { collection, rows } = createMemoryCheckpointCollection();
    const context = {
      surface: 'background',
      signal: new AbortController().signal,
      services: {
        storage: { account: { collection: () => collection } },
        notifications: { send: notificationsSent },
        actions: {
          execute: vi.fn(async () => ({
            kind: 'read',
            status: 'complete',
            instances: [{ v: 1, lifecycle: 'active', configured: instance }],
          })),
        },
      },
    } as unknown as BackgroundServiceContext;

    const adapter = createTriageIssueEventSourceAdapterV1({
      pluginId: instance.instance.source.pluginId,
      sourceLocalId: instance.instance.source.localId,
      displayName: 'Example Issues',
      scanLimit: 50,
      scan: async () => fixture.scanResult,
    });

    const observed = await adapter.observe({ context, definition, definitions: [definition], source, isCurrent: async () => true });
    expect(observed.checkpoint).toBeDefined();
    rows.clear();

    await adapter.save({ context, definition, definitions: [definition], source, isCurrent: async () => false, checkpoint: observed.checkpoint! });
    expect(notificationsSent).not.toHaveBeenCalled();
    expect(rows.size).toBe(0);
  });
});
