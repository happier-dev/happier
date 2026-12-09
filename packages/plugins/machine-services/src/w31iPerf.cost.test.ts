import { describe, expect, it, vi } from 'vitest';
import { createPluginHttpFixture, createPluginTestkit, type PluginTestServicesFixture } from '@happier-dev/plugin-sdk/testing';
import type { HealthCheckSourceConfigV1, JsonValue } from '@happier-dev/plugin-sdk';
import type { AccountKvEntry, AccountKvService } from '@happier-dev/plugin-sdk/storage';
import { MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1, BackupOutcomeEventV1ProtocolSchema, machineOutcomeSummaryAddress } from '@happier-dev/plugin-sdk/events';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import type { BackgroundServiceContext, PluginCheckpointedEventSourceDefinitionV1 } from '@happier-dev/plugin-sdk/background-services';
import { createHealthCheckSourceAdapter, HEALTH_CHECK_FAILED_EVENT, HEALTH_CHECK_RECOVERED_EVENT } from './healthObserver.js';
import { healthResultCheckpointKey } from './healthResultProjection.js';
import { createSavedHealthTransitionReader } from './healthSavedTransitions.js';
import { createMachineOutcomeEventSourceAdapter } from './machineOutcomeEvents.js';
import { createRetainedFactEventSource } from './retainedFactSource.js';
import { plugin } from './manifest.js';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function countArrayElementReads<T>(items: T[], onRead: () => void): T[] {
  return new Proxy(items, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) onRead();
      return Reflect.get(target, prop, receiver);
    },
  });
}

describe('machine-services W31-I performance cost contracts', () => {
  it('healthObserver avoids O(N^2) results.find, O(P*D) definition filters, and O(E*C) webhook check scans', async () => {
    const checkCount = 100;
    const defCount = 30;
    let time = Date.UTC(2026, 10, 28, 10);
    const rows = new Map<string, { version: number; value: unknown }>();
    const kv: AccountKvService = {
      async get<TValue = unknown>(key: string) {
        const row = rows.get(key);
        return row ? { key, version: row.version, value: structuredClone(row.value) as TValue } : null;
      },
      async set(key, value) {
        const nextVersion = (rows.get(key)?.version ?? 0) + 1;
        rows.set(key, { version: nextVersion, value: structuredClone(value) });
        return { version: nextVersion };
      },
      async delete() { return { version: 1, deleted: true as const }; },
      async list() { return { items: [] }; },
      async transaction() { throw new Error('Unexpected'); },
    };

    let checkReadsOnEvent = 0;
    let trackCheckReads = false;
    const rawChecks = Array.from({ length: checkCount }, (_, i) => ({
      checkId: `check-${i}`,
      name: `Check ${i}`,
      kind: { pluginId: 'happier.machine.services', localId: 'gatus' },
      binding: { kind: 'healthCheck' as const },
      periodMs: 30_000,
      consecutiveFailuresBeforeAlerting: 1,
      config: { webhookEndpointId: 'wh-1', endpointGroup: '', endpointName: `m-${i}`, observingSince: 0 },
    }));
    const source = {
      v: 1 as const,
      subject: { kind: 'environment' as const, environmentId: 'env-1' },
      checks: countArrayElementReads(rawChecks, () => { if (trackCheckReads) checkReadsOnEvent += 1; }),
    };

    let defElementReads = 0;
    const rawDefinitions = Array.from({ length: defCount }, (_, i) => ({
      automationId: `auto-${i}`,
      triggerId: `trig-${i}`,
      triggerRevision: 1,
      sourceInstanceId: 'health:env-1',
      sourceSelectorId: `sel-${i}`,
      sourceContractVersion: 1,
      eventRef: { pluginId: 'happier.machine.services', localId: i % 2 === 0 ? HEALTH_CHECK_FAILED_EVENT : HEALTH_CHECK_RECOVERED_EVENT },
      sourceConfig: source,
      observationTransport: { kind: 'checkpointedPull' as const, watcherMaterializationRef: { machineId: 'm1', installationId: 'i1' } },
    }));
    const definitions = countArrayElementReads(rawDefinitions, () => { defElementReads += 1; });

    let resultElementReads = 0;
    const pluginHandlers = new Map<string, (event: any) => Promise<void>>();
    const pluginEvents = {
      subscribe(spec: { localId: string }, handler: (event: any) => Promise<void>) {
        pluginHandlers.set(spec.localId, handler);
        return { dispose() { pluginHandlers.delete(spec.localId); } };
      },
    } as any;

    const context = {
      signal: new AbortController().signal,
      materialization: { machineId: 'm1', installationId: 'i1' },
      plugin: { id: 'happier.machine.services' },
      services: {
        storage: { account: { kv } },
        healthChecks: {
          async read({ checkIds }: { checkIds: string[] }) {
            const items = checkIds.map(checkId => ({
              checkId,
              result: {
                status: 'down' as const,
                observedAt: time,
                evidence: { v: 1 as const, items: [{ source: { kind: 'alert' as const, label: checkId }, author: { kind: 'process' as const }, text: 'down' }] },
              },
            }));
            return countArrayElementReads(items, () => { resultElementReads += 1; });
          },
        },
      },
    } as any;

    const adapter = createHealthCheckSourceAdapter(() => time, undefined, pluginEvents);
    const sub = adapter.subscribeWake!(async () => {});
    try {
      const tick = await adapter.observe({
        context,
        definition: rawDefinitions[0] as any,
        definitions: definitions as any,
        source: source as any,
      });
      expect(tick.observations).toHaveLength(checkCount);
      // Linear map lookup reads each result <= 3 times (~200 reads) instead of O(N^2) results.find (~5,050 reads).
      expect(resultElementReads).toBeLessThanOrEqual(400);
      // Precomputed subscribed event buckets read definitions O(D) (~60 reads) instead of O(P*D) (~3,000 reads).
      expect(defElementReads).toBeLessThanOrEqual(150);

      // Deliver 80 monitor webhook events targeting the last check: O(1) checksById Map lookup => 0 array scans.
      const monitorHandler = pluginHandlers.get('health-gatus-observed')!;
      trackCheckReads = true;
      for (let i = 0; i < 80; i++) {
        await monitorHandler({
          payload: { sourceInstanceId: 'health:env-1', checkId: `check-${checkCount - 1}`, webhookEndpointId: 'wh-1' },
        });
      }
      trackCheckReads = false;
      expect(checkReadsOnEvent).toBe(0);
    } finally {
      sub.dispose();
    }
  });

  it('healthSavedTransitions indexes scoped listeners and wakes matching listeners concurrently', async () => {
    const handlers = new Map<string, (event: any) => Promise<void>>();
    const host = {
      subscribe(spec: { eventId: string }, handler: (event: any) => Promise<void>) {
        handlers.set(spec.eventId, handler);
        return { dispose() { handlers.delete(spec.eventId); } };
      },
    } as any;
    const reader = createSavedHealthTransitionReader(host);
    const listenerCount = 60;
    const nativeIds = Array.from({ length: listenerCount }, (_, i) => `saved-${i}`);
    const makeRow = (nativeId: string) => ({
      basis: 'b1',
      checks: [{ checkId: 'c1', status: 'up', ordinal: 1 }],
      source: { sourceInstanceId: nativeId, subject: { kind: 'environment', environmentId: 'env-1' } },
      transitions: [],
    });
    const kv: AccountKvService = {
      async get() { return null; },
      async set() { return { version: 1 }; },
      async delete() { return { version: 1, deleted: true as const }; },
      async list() {
        return {
          items: nativeIds.map(id => ({ key: healthResultCheckpointKey(id), version: 1, value: makeRow(id) })),
        };
      },
      async transaction() { throw new Error('Unexpected'); },
    };
    const context = {
      signal: new AbortController().signal,
      services: { storage: { account: { kv } } },
    } as any;
    const makeDef = (id: string) => ({
      sourceInstanceId: id,
      sourceContractVersion: 1,
      eventRef: { pluginId: 'happier.machine.services', localId: HEALTH_CHECK_FAILED_EVENT },
    } as any);

    let inFlightWakes = 0;
    let peakConcurrentWakes = 0;
    const woken: string[] = [];
    const sub = reader.subscribeWake(async id => {
      inFlightWakes += 1;
      peakConcurrentWakes = Math.max(peakConcurrentWakes, inFlightWakes);
      await delay(15);
      inFlightWakes -= 1;
      if (id) woken.push(id);
    });
    try {
      for (let i = 0; i < listenerCount; i++) {
        await reader.observe(context, makeDef(`listener-${i}`), {
          v: 1, serverId: 's1', nativeSourceInstanceId: `saved-${i}`, observingSince: 0,
        });
      }
      const onAccount = handlers.get('@happier/account/entities-invalidated')!;
      const invalidated = nativeIds.slice(0, 12).map(id => healthResultCheckpointKey(id));
      await onAccount({
        payload: { dataKvChanges: [{ pluginId: 'happier.machine.services', keys: invalidated }] },
      });
      expect(woken.sort()).toEqual(Array.from({ length: 12 }, (_, i) => `listener-${i}`).sort());
      expect(peakConcurrentWakes).toBeGreaterThanOrEqual(4);
    } finally {
      sub.dispose();
    }
  });

  it('machineOutcomeEvents projects each live event once, wakes concurrently, and processes only changed summary rows on incremental observe', async () => {
    const handlers = new Map<string, (event: any) => Promise<void>>();
    const host = {
      subscribe(spec: { eventId: string }, handler: (event: any) => Promise<void>) {
        handlers.set(spec.eventId, handler);
        return { dispose() { handlers.delete(spec.eventId); } };
      },
    } as any;

    let nowCalls = 0;
    const adapter = createMachineOutcomeEventSourceAdapter(host, () => { nowCalls += 1; return 1_000; });
    const pluginId = 'happier.machine.services';

    // Prepare 60 retained backup outcomes across 60 distinct environments.
    const outcomes = Array.from({ length: 60 }, (_, i) =>
      BackupOutcomeEventV1ProtocolSchema.parse({
        kind: 'backup', serverId: 'home', machineId: 'machine',
        environmentId: `env-${i}`, operationId: `op-${i}`, state: 'failed',
        occurredAt: 100 + i, errorCode: 'backup_failed',
      }),
    );

    const context = {
      signal: new AbortController().signal,
      services: {
        actions: {
          async execute(_id: string, input: { keys?: string[] }) {
            if (input.keys?.length) {
              // Incremental read returns only the 1 changed outcome.
              return {
                status: 'ready',
                outcomes: [{ ...outcomes[0]!, operationId: 'op-0-v2', occurredAt: 500 }],
                unavailableMachineIds: [],
              };
            }
            return { status: 'ready', outcomes, unavailableMachineIds: [] };
          },
        },
      },
    } as unknown as BackgroundServiceContext;

    // Register 10 worktree-created sources + 1 backup-failed source.
    const worktreeDefs: PluginCheckpointedEventSourceDefinitionV1[] = Array.from({ length: 10 }, (_, i) => ({
      automationId: `a-${i}`, triggerId: 't', triggerRevision: 1, sourceSelectorId: `s-${i}`,
      eventRef: { pluginId, localId: 'worktree-created' },
      sourceInstanceId: `wt-${i}`, sourceContractVersion: 1,
      sourceConfig: { v: 1, serverId: 'home', machineId: 'machine' },
      observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: { pluginId, machineId: 'machine', materializationId: 'i' } },
      filter: null, maximumObservationAgeMs: null,
    }));
    const backupDef: PluginCheckpointedEventSourceDefinitionV1 = {
      automationId: 'ab', triggerId: 't', triggerRevision: 1, sourceSelectorId: 'sb',
      eventRef: { pluginId, localId: 'backup-failed' },
      sourceInstanceId: 'backup-all', sourceContractVersion: 1,
      sourceConfig: { v: 1, serverId: 'home' },
      observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: { pluginId, machineId: 'machine', materializationId: 'i' } },
      filter: null, maximumObservationAgeMs: null,
    };

    for (const def of worktreeDefs) {
      await adapter.observe({ context, definition: def, definitions: [...worktreeDefs, backupDef], source: adapter.decode(def)!, isCurrent: async () => true });
    }
    const initialBackup = await adapter.observe({ context, definition: backupDef, definitions: [...worktreeDefs, backupDef], source: adapter.decode(backupDef)!, isCurrent: async () => true });
    expect(initialBackup.observations).toHaveLength(60);
    await adapter.save({ context, definition: backupDef, definitions: [...worktreeDefs, backupDef], source: adapter.decode(backupDef)!, isCurrent: async () => true, checkpoint: initialBackup.checkpoint! });

    let inFlightWakes = 0;
    let peakConcurrentWakes = 0;
    const woken: string[] = [];
    const sub = adapter.subscribeWake!(async id => {
      inFlightWakes += 1;
      peakConcurrentWakes = Math.max(peakConcurrentWakes, inFlightWakes);
      await delay(15);
      inFlightWakes -= 1;
      if (id) woken.push(id);
    });
    try {
      // 1) Live event matching 10 sources: project once (nowCalls === 1, not 11) and wake concurrently.
      nowCalls = 0;
      const onLive = handlers.get(MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1)!;
      await onLive({
        eventId: MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1,
        scope: { kind: 'account' },
        payload: {
          kind: 'worktreeCreated', serverId: 'home', occurredAt: 200,
          creation: {
            workspace: null, project: null, machineId: 'machine', operationId: 'op-wt',
            originRunId: 'run-1', worktreePath: '/wt', outcome: 'created',
          },
        },
      });
      expect(nowCalls).toBe(1);
      expect(woken).toHaveLength(10);
      expect(peakConcurrentWakes).toBeGreaterThanOrEqual(4);

      // 2) Incremental summary invalidation of 1 key: observe processes ONLY the 1 changed outcome (not all 60!).
      const onAccount = handlers.get('@happier/account/entities-invalidated')!;
      await onAccount({
        payload: { accountKvChanges: [{ keys: [machineOutcomeSummaryAddress(outcomes[0]!).key] }] },
      });
      nowCalls = 0;
      const deltaBackup = await adapter.observe({
        context, definition: backupDef, definitions: [...worktreeDefs, backupDef],
        source: adapter.decode(backupDef)!, isCurrent: async () => true,
      });
      expect(deltaBackup.observations).toHaveLength(1);
      expect(deltaBackup.observations[0]!.payload).toMatchObject({ operationId: 'op-0-v2' });
      expect(nowCalls).toBeLessThanOrEqual(2);
    } finally {
      sub.dispose();
    }
  });

  it('http/request resolves Saved Secret headers concurrently while preserving last-header-wins order', async () => {
    let inFlight = 0;
    let peakInFlight = 0;
    const sentHeaders: Record<string, string>[] = [];
    const unused = async (): Promise<never> => { throw new Error('Unexpected'); };
    const services = {
      secrets: {
        get: unused, set: unused, delete: unused, status: unused, saveShared: unused,
        async readSavedSecret(ref: string) {
          inFlight += 1;
          peakInFlight = Math.max(peakInFlight, inFlight);
          await delay(15);
          inFlight -= 1;
          return `secret:${ref}`;
        },
      },
      http: createPluginHttpFixture({
        async request(input) {
          sentHeaders.push({ ...(input.headers ?? {}) });
          return { status: 200, headers: {}, body: new TextEncoder().encode('ok') };
        },
      }),
    } satisfies PluginTestServicesFixture;

    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
    try {
      await kit.invokeAction('http/request', {
        destination: 'https://hooks.example.test/deploy',
        method: 'POST',
        headers: [
          { name: 'X-H1', secret: { ref: 'happier:shared-secret:v1:s1', resourceRevision: 1 } },
          { name: 'X-H2', secret: { ref: 'happier:shared-secret:v1:s2', resourceRevision: 1 } },
          { name: 'X-H3', secret: { ref: 'happier:shared-secret:v1:s3', resourceRevision: 1 } },
          { name: 'X-H4', secret: { ref: 'happier:shared-secret:v1:s4', resourceRevision: 1 } },
          { name: 'X-H5', secret: { ref: 'happier:shared-secret:v1:s5', resourceRevision: 1 } },
          { name: 'X-H1', secret: { ref: 'happier:shared-secret:v1:s6', resourceRevision: 1 } },
        ],
      }, { surface: 'agent', services });
      expect(peakInFlight).toBeGreaterThanOrEqual(4);
      expect(sentHeaders[0]).toEqual({
        'X-H1': 'secret:happier:shared-secret:v1:s6',
        'X-H2': 'secret:happier:shared-secret:v1:s2',
        'X-H3': 'secret:happier:shared-secret:v1:s3',
        'X-H4': 'secret:happier:shared-secret:v1:s4',
        'X-H5': 'secret:happier:shared-secret:v1:s5',
      });
    } finally {
      await kit.dispose();
    }
  });

  it('monitorWebhooks batches multi-check webhook deliveries into 1 KV transaction and emits wakes concurrently', async () => {
    const endpoint = 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA';
    const checkCount = 8;
    const source: HealthCheckSourceConfigV1 = {
      v: 1,
      subject: { kind: 'machineService', machineId: 'machine', serviceId: 'shop' },
      checks: Array.from({ length: checkCount }, (_, i) => ({
        checkId: `shop-${i}`,
        kind: { pluginId: plugin.manifest.id, localId: 'gatus' },
        binding: { kind: 'healthCheck' },
        config: { endpointGroup: '', endpointName: '7', webhookEndpointId: endpoint, observingSince: 100 },
        periodMs: 1000,
        consecutiveFailuresBeforeAlerting: 1,
      })),
    };
    const rows = new Map<string, AccountKvEntry>();
    let transactionCount = 0;
    let inFlightEmits = 0;
    let peakConcurrentEmits = 0;
    const emitted: JsonValue[] = [];
    const kv = {
      async get(key: string) { return rows.get(key) ?? null; },
      async set(key: string, value: JsonValue, options: { expectedVersion: number | 'absent' }) {
        const version = (rows.get(key)?.version ?? 0) + 1;
        expect(rows.get(key)?.version ?? 'absent').toBe(options.expectedVersion);
        rows.set(key, { version, value });
        return { version };
      },
      async transaction<T>(operation: (store: AccountKvService) => Promise<T>) {
        transactionCount += 1;
        return operation(kv as AccountKvService);
      },
    };
    const kit = await createPluginTestkit({
      manifest: plugin.manifest,
      module: plugin,
      services: {
        storage: { account: { kv: kv as AccountKvService } },
        healthChecks: { readSource: async () => source },
        events: {
          plugin: {
            emit: async (_id: string, payload: JsonValue) => {
              inFlightEmits += 1;
              peakConcurrentEmits = Math.max(peakConcurrentEmits, inFlightEmits);
              await delay(15);
              inFlightEmits -= 1;
              emitted.push(payload);
            },
          },
        },
      },
    });
    try {
      const raw = JSON.stringify({ endpointGroup: '', endpointName: '7', status: 'TRIGGERED' });
      const res = await kit.invokeAction('health/gatus/receive', {
        v: 1,
        endpoint: { webhookContribution: { pluginId: plugin.manifest.id, localId: 'health-gatus' }, sourceInstanceId: 'health:shop', webhookEndpointId: endpoint },
        delivery: { deliveryId: 'del-1', attempt: 1, replay: 0, receivedAtMs: 200, providerDeliveryId: 'p-1' },
        request: { contentType: 'application/json', headers: [], rawBodyBytes: Buffer.byteLength(raw), rawBodyBase64: Buffer.from(raw).toString('base64') },
        verified: { verifier: 'capabilityUrl_v1' },
      });
      expect(res).toMatchObject({ disposition: 'accepted' });
      expect(transactionCount).toBe(1);
      expect(emitted).toHaveLength(checkCount);
      expect(peakConcurrentEmits).toBeGreaterThanOrEqual(4);
    } finally {
      await kit.dispose();
    }
  });

  it('retainedFactSource indexes states by entityId and wakes matching sources concurrently', async () => {
    const handlers = new Map<string, (event: any) => Promise<void>>();
    const host = {
      subscribe(spec: { eventId: string }, handler: (event: any) => Promise<void>) {
        handlers.set(spec.eventId, handler);
        return { dispose() { handlers.delete(spec.eventId); } };
      },
    } as any;
    const schema = defineProtocolObject({ id: defineProtocolString({ minLength: 1 }) }, { policy: 'closed' });
    const adapter = createRetainedFactEventSource({
      host,
      eventId: 'test-fact',
      schema,
      entityId: s => s.id,
      async read(_ctx, s) {
        return { occurrenceId: `occ-${s.id}`, occurredAt: 100, payload: { id: s.id } };
      },
      now: () => 200,
    });
    const context = { signal: new AbortController().signal } as BackgroundServiceContext;
    for (let i = 0; i < 60; i++) {
      const def = {
        eventRef: { pluginId: 'p', localId: 'test-fact' },
        sourceInstanceId: `src-${i}`,
        sourceContractVersion: 1,
        sourceConfig: { id: `ent-${i}` },
      } as any;
      const page = await adapter.observe({ context, definition: def, definitions: [def], source: { id: `ent-${i}` }, isCurrent: async () => true });
      await adapter.save({ context, definition: def, definitions: [def], source: { id: `ent-${i}` }, isCurrent: async () => true, checkpoint: page.checkpoint! });
    }
    let inFlightWakes = 0;
    let peakConcurrentWakes = 0;
    const woken: string[] = [];
    const sub = adapter.subscribeWake!(async id => {
      inFlightWakes += 1;
      peakConcurrentWakes = Math.max(peakConcurrentWakes, inFlightWakes);
      await delay(15);
      inFlightWakes -= 1;
      if (id) woken.push(id);
    });
    try {
      const onInvalidated = handlers.get('@happier/account/entities-invalidated')!;
      const targets = Array.from({ length: 8 }, (_, i) => `ent-${i}`);
      await onInvalidated({ payload: { entityIds: targets } });
      expect(woken.sort()).toEqual(Array.from({ length: 8 }, (_, i) => `src-${i}`).sort());
      expect(peakConcurrentWakes).toBeGreaterThanOrEqual(4);
    } finally {
      sub.dispose();
    }
  });
});
