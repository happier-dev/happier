import { createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import type { PluginCollectionInvalidation } from '@happier-dev/plugin-sdk/collections';
import { PluginError } from '@happier-dev/plugin-sdk';
import { describe, expect, it, vi } from 'vitest';

import {
  CHANNEL_DELIVERIES_COLLECTION,
  CHANNEL_DELIVERIES_INDEX_ID,
  CHANNEL_STATE_COLLECTION,
  CHANNEL_STATE_INDEX_ID,
  CHANNEL_STATE_RECORD_KIND,
} from './collections.js';
import { CONNECTIONS_RESOURCE_RUNTIME } from './connectionsResource.js';
import { withConversationConnectionPayload } from './accountLocalBindingPolicy.js';
import { resourceText } from './testkit/resourceContract.js';
import { PLUGIN_MANIFEST } from './manifest.js';
import { compilePluginJsonSchema, isValidPluginJsonSchemaValue } from '@happier-dev/plugin-sdk/manifest';
import { parseConnection } from './ui/conversationRows.js';
import {
  createConversationOutwardDeliveryCollectionStore,
  type ConversationOutwardDeliveryObligation,
} from './outwardDelivery.js';
import {
  createCurrentConversationConnectionFixture,
  type ConversationConnectionFixtureAuthority,
} from './testkit/currentConnectionFixture.js';

import { assertChannelsTestCollectionQueryLimit } from './testkit/collectionQueryBound.js';
class MemoryAccountCollection {
  readonly observers = new Set<Readonly<{
    query: { index?: string; prefix?: readonly unknown[] };
    notify: (notice: PluginCollectionInvalidation) => void;
  }>>();
  private changeCursor = 0;
  readonly rows = new Map<string, Readonly<{
    rowId: string;
    revision: number;
    value: Record<string, unknown>;
  }>>();

  async get(rowId: string) {
    return this.rows.get(rowId) ?? null;
  }

  async put(value: Record<string, unknown>, input: Readonly<{
    expectedRevision: number | 'absent';
  }>) {
    const rowId = value.id;
    if (typeof rowId !== 'string') throw new Error('row id is required');
    const current = this.rows.get(rowId);
    if ((input.expectedRevision === 'absent' && current !== undefined)
      || (typeof input.expectedRevision === 'number'
        && (current === undefined || current.revision !== input.expectedRevision))) {
      throw new Error('conflict');
    }
    const row = { rowId, revision: (current?.revision ?? 0) + 1, value };
    this.rows.set(rowId, row);
    this.publish({ kind: 'changed', changeCursor: ++this.changeCursor, rowIds: [rowId] }, [current, row]);
    return row;
  }

  deleteConnection(rowId: string) {
    const row = this.rows.get(rowId);
    this.rows.delete(rowId);
    this.publish({ kind: 'changed', changeCursor: ++this.changeCursor, rowIds: [rowId] }, [row]);
  }

  invalidate(kind: 'changed' | 'reset') {
    for (const observer of this.observers) observer.notify({ kind, changeCursor: ++this.changeCursor });
  }

  private publish(notice: PluginCollectionInvalidation, rows: ReadonlyArray<
    Readonly<{ value: Record<string, unknown> }> | undefined
  >) {
    for (const observer of this.observers) {
      const { index, prefix } = observer.query;
      if (index === CHANNEL_STATE_INDEX_ID.byKind
        && !rows.some(candidate => candidate?.value['record-kind'] === prefix?.[0])) continue;
      if (index === CHANNEL_DELIVERIES_INDEX_ID.byConnectionAttention
        && !rows.some(candidate => candidate !== undefined
          && candidate.value['connection-id'] === prefix?.[0]
          && candidate.value.attention === prefix?.[1])) continue;
      observer.notify(notice);
    }
  }

  watch(query: { index?: string; prefix?: readonly unknown[] }, notify: (notice: PluginCollectionInvalidation) => void) {
    const observer = { query, notify };
    this.observers.add(observer);
    return { dispose: () => { this.observers.delete(observer); } };
  }

  async query(request: Readonly<{
    index: string;
    prefix?: readonly unknown[];
    prefixes?: readonly (readonly unknown[])[];
    cursor?: string;
    limit?: number;
  }>) {
    assertChannelsTestCollectionQueryLimit(request.limit);
    const prefix = request.prefix ?? [];
    const matching = [...this.rows.values()]
      .filter((row) => {
        if (request.index === 'by-kind') return row.value['record-kind'] === prefix[0];
        if (request.index === 'by-owner-attention') return row.value['connection-id'] === prefix[0];
        if (request.index === CHANNEL_DELIVERIES_INDEX_ID.byConnectionAttention) {
          return (request.prefixes ?? [prefix]).some(selected => row.value['connection-id'] === selected[0]
            && row.value.attention === selected[1]);
        }
        if (request.index === CHANNEL_STATE_INDEX_ID.byConnectionBindingV2) {
          return (request.prefixes ?? [prefix]).some(selected => row.value['connection-id'] === selected[0]
            && (row.value['binding-id'] ?? null) === selected[1]
            && row.value['record-kind'] === selected[2]
            && (selected.length < 4 || row.value.attention === selected[3]));
        }
        return true;
      })
      .sort((left, right) => left.rowId.localeCompare(right.rowId));
    const start = request.cursor === undefined
      ? 0
      : matching.findIndex((row) => row.rowId === request.cursor) + 1;
    const limit = request.limit ?? matching.length;
    const rows = matching.slice(Math.max(0, start), Math.max(0, start) + limit);
    const next = matching[Math.max(0, start) + limit];
    return {
      rows,
      ...(next === undefined ? {} : { nextCursor: rows.at(-1)?.rowId }),
      changeCursor: 1,
    };
  }
}

function outwardDeliveryObligation(controlId: string): ConversationOutwardDeliveryObligation {
  return {
    connectionId: 'connection-1',
    routeAuthority: { connectionAuthorityEpoch: 1 },
    source: { kind: 'controlResponse', controlId, controlKind: 'refusal' },
    endpoint: { kind: 'direct', audience: 'direct', id: 'chat-1' },
    content: { text: 'A delivery result needs attention.' },
    deliveryKey: `delivery:${controlId}`,

    linkPreviewPolicy: 'suppress',
  };
}

function ingressConflictCensus(): Record<string, unknown> {
  return {
    id: 'ingress-census-conflict',
    'record-kind': CHANNEL_STATE_RECORD_KIND.ingressCensus,
    v: 1,
    'connection-id': 'connection-1',
    attention: true,
    'created-at': 100,
    'updated-at': 101,
    payload: {
      conflict: { kind: 'occurrenceEvidenceMismatch' },
      normalizedIngress: { privateBody: 'must-not-project' },
    },
  };
}

async function connectionProjectionFixture() {
  const state = new MemoryAccountCollection();
  const deliveries = new MemoryAccountCollection();
  const connection = createCurrentConversationConnectionFixture({ connectionId: 'connection-1', authority: {
    providerPluginId: 'example.channel.provider', providerContributionSelection: { contributionId: 'test-provider' },
    providerSetupInput: {}, credentialRef: null,
    transportOrigin: { serverIdentityId: 'srv_test', machineId: 'machine-1' },
    providerConnectionKey: 'connection-1', providerConfig: {}, routingIdentityKey: 'a'.repeat(43),
    integrationPrincipal: { id: 'principal-1' }, authorityEpoch: 1,
  } });
  await state.put(connection, { expectedRevision: 'absent' });
  const options = createTestResourceInvocationContext({
    signal: new AbortController().signal, context: { kind: 'global' },
    // Both in-memory Collections represent the persistent-storage boundary.
    accountStorage: { collection: (definition: { id: string }) => definition.id === CHANNEL_STATE_COLLECTION.id
      ? state : deliveries } as unknown as PluginAccountStorageScope,
  });
  const producer = await CONNECTIONS_RESOURCE_RUNTIME.createProducer?.(options);
  if (producer === undefined) throw new Error('Expected the admitted connections Resource producer.');
  return { state, deliveries, connection, options, producer };
}

describe('Channels connections Resource invalidation', () => {
  it('updates and deletes exact connection rows while unknown IDs and reset rediscover connections', async () => {
    const { state, deliveries, connection, options, producer } = await connectionProjectionFixture();
    const peer = createCurrentConversationConnectionFixture({
      connectionId: 'connection-2', authority: { ...connection.payload, providerConnectionKey: 'connection-2' },
    });
    await state.put(peer, { expectedRevision: 'absent' });
    const observation = await producer.observe(() => undefined, options);
    const query = vi.spyOn(state, 'query');
    const read = async () => JSON.parse(resourceText(await producer.read(options))).connections;
    const expectExactRead = () => {
      expect(query).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        index: CHANNEL_STATE_INDEX_ID.byConnectionBindingV2,
        prefix: ['connection-1', null, CHANNEL_STATE_RECORD_KIND.connection],
      }), expect.any(Object));
    };
    try {
      expect(await read()).toHaveLength(2);
      query.mockClear();
      const moved = withConversationConnectionPayload({
        row: { rowId: connection.id, revision: 1, value: connection },
        payload: { ...connection.payload, transportOrigin: { ...connection.payload.transportOrigin, machineId: 'machine-2' } },
      });
      await state.put(moved, { expectedRevision: 1 });
      expect(await read()).toMatchObject([
        { connectionId: 'connection-1', selectedMachineId: 'machine-2' },
        { connectionId: 'connection-2', selectedMachineId: 'machine-1' },
      ]);
      expectExactRead();

      query.mockClear();
      state.deleteConnection(connection.id);
      expect(await read()).toMatchObject([{ connectionId: 'connection-2' }]);
      expectExactRead();
      expect([...deliveries.observers].map(observer => observer.query.prefix)).toEqual([['connection-2', true]]);

      for (const kind of ['changed', 'reset'] as const) {
        const row = (await state.get(peer.id))!;
        const updated = withConversationConnectionPayload({
          row: { ...row, value: peer },
          payload: { ...peer.payload, transportOrigin: { ...peer.payload.transportOrigin, machineId: kind } },
        });
        await state.put(updated, { expectedRevision: row.revision });
        state.invalidate(kind);
        query.mockClear();
        expect(await read()).toMatchObject([{ connectionId: 'connection-2', selectedMachineId: kind }]);
        expect(query).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          index: CHANNEL_STATE_INDEX_ID.byKind, prefix: [CHANNEL_STATE_RECORD_KIND.connection],
        }), expect.any(Object));
      }
    } finally {
      await observation.dispose();
      await producer.dispose();
    }
  });

  it('observes delivery attention when observation starts during an earlier read', async () => {
    const { state, deliveries, options, producer } = await connectionProjectionFixture();
    let markAttentionQueryStarted!: () => void;
    const attentionQueryStarted = new Promise<void>(resolve => { markAttentionQueryStarted = resolve; });
    let releaseAttentionQuery!: () => void;
    const attentionQueryReleased = new Promise<void>(resolve => { releaseAttentionQuery = resolve; });
    const query = deliveries.query.bind(deliveries);
    const deliveryQuery = vi.spyOn(deliveries, 'query').mockImplementationOnce(async request => {
      const result = await query(request);
      markAttentionQueryStarted();
      await attentionQueryReleased;
      return result;
    });
    const invalidate = vi.fn();
    let observation: Awaited<ReturnType<typeof producer.observe>> | undefined;
    const baseline = producer.read(options);
    try {
      await attentionQueryStarted;
      observation = await producer.observe(invalidate, options);
      releaseAttentionQuery();
      await baseline;
      expect(deliveries.observers.size).toBe(1);
      deliveryQuery.mockClear();
      const store = createConversationOutwardDeliveryCollectionStore({
        stateCollection: state as never, deliveriesCollection: deliveries as never,
        signal: options.signal, now: () => 100,
      });
      const created = await store.ensure(outwardDeliveryObligation('changed-after-overlapping-read'));
      if (created.kind !== 'created') throw new Error('Expected canonical delivery admission.');
      expect(invalidate).not.toHaveBeenCalled();
      await store.compareAndSwap({ custodyId: created.record.custodyId, expectedRevision: created.record.revision,
        custody: { state: 'outcomeUnknown', attemptCount: 1, providerMessageIds: [] } });
      expect(invalidate).toHaveBeenCalledTimes(1);
      const snapshot = JSON.parse(resourceText(await producer.read(options)));
      expect(snapshot.connections[0].attention.outwardDelivery.outcomeUnknown).toBe(true);
      expect(deliveryQuery).toHaveBeenCalledTimes(1);
      expect(deliveryQuery.mock.calls[0]?.[0].prefixes).toEqual([['connection-1', true]]);
    } finally {
      releaseAttentionQuery();
      await baseline;
      await observation?.dispose();
      await producer.dispose();
    }
    expect(deliveries.observers.size).toBe(0);
  });

  it('refreshes readiness and poll attention without a configuration revision change', async () => {
    const { state, deliveries, connection, options, producer } = await connectionProjectionFixture();
    const observation = await producer.observe(() => undefined, options);
    try {
      await producer.read(options);
      const deliveryQuery = vi.spyOn(deliveries, 'query');
      const blocked = withConversationConnectionPayload({
        row: { rowId: connection.id, revision: 1, value: connection },
        payload: { ...connection.payload,
          providerReadiness: { code: 'providerPermissionMissing' },
          pollFailure: { phase: 'blocked', attemptCount: 1, retryNotBeforeMs: null,
            evidence: { kind: 'provider', reason: 'network' } },
        },
      });
      expect(blocked.payload.configurationRevision).toBe(connection.payload.configurationRevision);
      await state.put(blocked, { expectedRevision: 1 });
      const blockedSnapshot = JSON.parse(resourceText(await producer.read(options)));
      expect(blockedSnapshot.connections[0].attention).toMatchObject({
        providerReadiness: { code: 'providerPermissionMissing' },
        pollFailure: { phase: 'blocked' },
      });
      expect(blockedSnapshot.connections[0].recommendedRecovery.reason).toBe('providerPermissionMissing');
      const recovered = withConversationConnectionPayload({
        row: { rowId: connection.id, revision: 2, value: blocked },
        payload: { ...blocked.payload, providerReadiness: null, pollFailure: null },
      });
      await state.put(recovered, { expectedRevision: 2 });
      const recoveredSnapshot = JSON.parse(resourceText(await producer.read(options)));
      expect(recoveredSnapshot.connections[0].attention).toMatchObject({ providerReadiness: null, pollFailure: null });
      expect(recoveredSnapshot.connections[0].recommendedRecovery).toBeNull();
      expect(deliveryQuery).not.toHaveBeenCalled();
    } finally {
      await observation.dispose();
      await producer.dispose();
    }
  });

  it('refreshes delivery attention after an unobserved interval', async () => {
    const { state, deliveries, options, producer } = await connectionProjectionFixture();
    const observation = await producer.observe(() => undefined, options);
    let resumed: Awaited<ReturnType<typeof producer.observe>> | undefined;
    try {
      await producer.read(options);
      await observation.dispose();
      expect(deliveries.observers.size).toBe(0);
      const store = createConversationOutwardDeliveryCollectionStore({
        stateCollection: state as never, deliveriesCollection: deliveries as never,
        signal: options.signal, now: () => 100,
      });
      const created = await store.ensure(outwardDeliveryObligation('changed-while-unobserved'));
      if (created.kind !== 'created') throw new Error('Expected canonical delivery admission.');
      await store.compareAndSwap({ custodyId: created.record.custodyId, expectedRevision: created.record.revision,
        custody: { state: 'outcomeUnknown', attemptCount: 1, providerMessageIds: [] } });
      resumed = await producer.observe(() => undefined, options);
      const snapshot = JSON.parse(resourceText(await producer.read(options)));
      expect(snapshot.connections[0].attention.outwardDelivery.outcomeUnknown).toBe(true);
      expect(snapshot.connections[0].recommendedRecovery.reason).toBe('deliveryAttention');
    } finally {
      await resumed?.dispose();
      await producer.dispose();
    }
    expect(state.observers.size).toBe(0);
    expect(deliveries.observers.size).toBe(0);
  });

  it('reads attention in one set query and recomputes only connections with changed attention', async () => {
    const state = new MemoryAccountCollection();
    const deliveries = new MemoryAccountCollection();
    for (const connectionId of ['connection-1', 'connection-2', 'connection-3']) {
      await state.put(createCurrentConversationConnectionFixture({ connectionId, authority: {
        providerPluginId: 'example.channel.provider', providerContributionSelection: { contributionId: 'test-provider' },
        providerSetupInput: {}, credentialRef: null,
        transportOrigin: { serverIdentityId: 'srv_test', machineId: 'machine-1' },
        providerConnectionKey: connectionId, providerConfig: {}, routingIdentityKey: 'a'.repeat(43),
        integrationPrincipal: { id: 'principal-1' }, authorityEpoch: 1,
      } }), { expectedRevision: 'absent' });
    }
    const options = createTestResourceInvocationContext({
      signal: new AbortController().signal, context: { kind: 'global' },
      accountStorage: { collection: (definition: { id: string }) => definition.id === CHANNEL_STATE_COLLECTION.id
        ? state : deliveries } as unknown as PluginAccountStorageScope,
    });
    const producer = await CONNECTIONS_RESOURCE_RUNTIME.createProducer?.(options) ?? {
      ...CONNECTIONS_RESOURCE_RUNTIME, dispose() {},
    };
    const invalidate = vi.fn();
    const observation = await producer.observe(invalidate, options);
    const query = vi.spyOn(deliveries, 'query');
    const stateQuery = vi.spyOn(state, 'query');
    await producer.read(options);
    expect(query).toHaveBeenCalledTimes(1);
    query.mockClear();
    stateQuery.mockClear();
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never, deliveriesCollection: deliveries as never,
      signal: options.signal, now: () => 100,
    });
    const created = await store.ensure(outwardDeliveryObligation('healthy'));
    if (created.kind !== 'created') throw new Error('Expected canonical delivery admission.');
    expect(invalidate).toHaveBeenCalledTimes(0);
    expect(query).toHaveBeenCalledTimes(0);
    await store.compareAndSwap({ custodyId: created.record.custodyId, expectedRevision: created.record.revision,
      custody: { state: 'outcomeUnknown', attemptCount: 1, providerMessageIds: [] } });
    expect(invalidate).toHaveBeenCalledTimes(1);
    const snapshot = JSON.parse(resourceText(await producer.read(options)));
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]?.[0].prefixes).toEqual([['connection-1', true]]);
    expect(snapshot.connections.map((row: { attention: { outwardDelivery: { outcomeUnknown: boolean } } }) =>
      row.attention.outwardDelivery.outcomeUnknown)).toEqual([true, false, false]);
    expect(stateQuery).toHaveBeenCalledTimes(0);
    const current = await deliveries.get(created.record.custodyId);
    if (current === null) throw new Error('Expected retained custody.');
    await store.compareAndSwap({ custodyId: created.record.custodyId, expectedRevision: current.revision,
      custody: { state: 'delivered', attemptCount: 1, providerMessageIds: ['accepted'] } });
    expect(invalidate).toHaveBeenCalledTimes(2);
    const settled = JSON.parse(resourceText(await producer.read(options)));
    expect(query).toHaveBeenCalledTimes(2);
    expect(settled.connections.map((row: { attention: { outwardDelivery: { outcomeUnknown: boolean } } }) =>
      row.attention.outwardDelivery.outcomeUnknown)).toEqual([false, false, false]);
    expect(settled.connections[0].recommendedRecovery).toBeNull();
    await observation.dispose();
    await producer.dispose();
    expect(deliveries.observers.size).toBe(0);
  });

  it.each([
    { collectionId: 'channel-state', code: 'collection_update_required', recovery: { recovery: 'updateHappierOnThisMachine' } },
    { collectionId: 'channel-deliveries', code: 'collection_update_required', recovery: { recovery: 'updateHappierOnThisMachine' } },
    // Updating this machine isn't known to repair a same-version conflict, so the status names no recovery.
    { collectionId: 'channel-state', code: 'plugin_collection_contract_conflict', recovery: {} },
  ] as const)(
    'projects the typed $collectionId $code refusal instead of an empty connections list', async ({ collectionId, code, recovery }) => {
      const state = new MemoryAccountCollection();
      const deliveries = new MemoryAccountCollection();
      await state.put(createCurrentConversationConnectionFixture({ connectionId: 'connection-1', authority: {
        providerPluginId: 'example.channel.provider', providerContributionSelection: { contributionId: 'test-provider' },
        providerSetupInput: {}, credentialRef: null,
        transportOrigin: { serverIdentityId: 'srv_test', machineId: 'machine-1' },
        providerConnectionKey: 'provider-connection-1', providerConfig: {}, routingIdentityKey: 'a'.repeat(43),
        integrationPrincipal: { id: 'principal-1' }, authorityEpoch: 1,
      } }), { expectedRevision: 'absent' });
      const refused = collectionId === 'channel-state' ? state : deliveries;
      vi.spyOn(refused, 'query').mockRejectedValue(new PluginError({
        code, retryable: false, message: 'private transport detail',
      }));
      const unavailableHost = () => { throw new Error('This Resource reads Account storage only.'); };
      const content = await CONNECTIONS_RESOURCE_RUNTIME.read(createTestResourceInvocationContext({
        context: { kind: 'global' }, signal: new AbortController().signal,
        resources: {
          describe: unavailableHost, read: unavailableHost, watch: unavailableHost,
          invokeDemand: unavailableHost, notifyDemands: unavailableHost,
        },
        readAction: unavailableHost, observeAction: unavailableHost,
        // The in-memory Collection is the persistent-storage boundary.
        accountStorage: { collection: (definition: { id: string }) => definition.id === 'channel-state' ? state : deliveries } as unknown as PluginAccountStorageScope,
      }));
      expect(JSON.parse(resourceText(content))).toEqual({ status: {
        kind: 'updateRequired', code, collectionId, retryable: false, ...recovery,
      } });
    },
  );

  it('uses the shared Resource storage guard with the connections error identity', async () => {
    await expect(CONNECTIONS_RESOURCE_RUNTIME.read(createTestResourceInvocationContext({
      accountStorage: undefined,
      signal: new AbortController().signal,
    }))).rejects.toMatchObject({
      code: 'channels_connections_resource_account_storage_unavailable',
      message: 'The Channels connections Resource requires admitted Account storage.',
    });
  });

  it('projects retained delivery retry, partial, and unknown custody from the canonical rows without persisting connection health', async () => {
    const state = new MemoryAccountCollection();
    const deliveries = new MemoryAccountCollection();
    const connectionAuthority = {
      providerPluginId: 'example.channel.provider',
      providerContributionSelection: {
        contributionId: 'connections-resource-provider',
      },
      providerSetupInput: { source: 'connections-resource' },
      credentialRef: null,
      transportOrigin: {
        serverIdentityId: 'srv_connections_resource',
        materializationRef: {
          pluginId: 'example.channel.provider',
          machineId: 'machine-1',
          materializationId: 'materialization-1',
        },
      },
      providerConnectionKey: 'provider-connection-1',
      providerConfig: { account: 'account-1' },
      routingIdentityKey: 'a'.repeat(43),
      integrationPrincipal: { id: 'provider-principal-1' },
      authorityEpoch: 7,
    } as const satisfies ConversationConnectionFixtureAuthority;
    const connection = createCurrentConversationConnectionFixture({
      connectionId: 'connection-1',
      authority: connectionAuthority,
      transport: { kind: 'checkpointedPull' },
      replayContinuity: 'checkpointed',
      overlapSafety: 'safe',
      pollFailure: {
        phase: 'blocked',
        attemptCount: 2,
        retryNotBeforeMs: null,
        evidence: { kind: 'provider', reason: 'credentialInvalid', diagnostic: 'private provider detail' },
      },
    });
    await state.put(connection, { expectedRevision: 'absent' });
    await state.put(ingressConflictCensus(), { expectedRevision: 'absent' });
    const signal = new AbortController().signal;
    const store = createConversationOutwardDeliveryCollectionStore({
      stateCollection: state as never,
      deliveriesCollection: deliveries as never,
      signal,
      now: () => 100,
    });
    const retry = await store.ensure(outwardDeliveryObligation('retry'));
    const partial = await store.ensure(outwardDeliveryObligation('partial'));
    const unknown = await store.ensure(outwardDeliveryObligation('unknown'));
    if (retry.kind !== 'created' || partial.kind !== 'created' || unknown.kind !== 'created') {
      throw new Error('Expected the canonical custody rows to be created.');
    }
    await store.compareAndSwap({
      custodyId: retry.record.custodyId,
      expectedRevision: retry.record.revision,
      custody: {
        state: 'retryDue',
        attemptCount: 1,
        providerMessageIds: [],
        retryNotBefore: 200,
      },
    });
    await store.compareAndSwap({
      custodyId: partial.record.custodyId,
      expectedRevision: partial.record.revision,
      custody: {
        state: 'partial',
        attemptCount: 1,
        providerMessageIds: ['message-1'],
        failedChunk: 1,
      },
    });
    await store.compareAndSwap({
      custodyId: unknown.record.custodyId,
      expectedRevision: unknown.record.revision,
      custody: {
        state: 'outcomeUnknown',
        attemptCount: 1,
        providerMessageIds: [],
      },
    });

    const accountStorage = {
      collection(definition: Readonly<{ id: string }>) {
        return definition.id === CHANNEL_STATE_COLLECTION.id ? state : deliveries;
      },
    } as unknown as PluginAccountStorageScope;
    const serialized = await CONNECTIONS_RESOURCE_RUNTIME.read(createTestResourceInvocationContext({
      signal,
      context: { kind: 'global' },
      accountStorage,
    }));

    expect(JSON.parse(resourceText(serialized))).toEqual({
      connections: [expect.objectContaining({
        connectionId: 'connection-1',
        authorityEpoch: 7,
        attention: expect.objectContaining({
          pollFailure: {
            phase: 'blocked',
            attemptCount: 2,
            retryNotBeforeMs: null,
            evidence: { kind: 'provider', reason: 'credentialInvalid' },
          },
          ingressConflict: null,
          outwardDelivery: {
            retryDue: false,
            notDelivered: false,
            partial: true,
            outcomeUnknown: true,
            archiveRecovery: false,
          },
        }),
      })],
    });
    expect(serialized).not.toContain('must-not-project');

    // Real retained rows -> paged reader -> Resource -> UI reader, above the
    // former aggregate budget and thirty-day freshness ceiling.
    const validates = compilePluginJsonSchema(CHANNEL_STATE_COLLECTION.schema);
    for (let index = 0; index < 512; index += 1) {
      const connectionId = `long-lived-connection-${index}`;
      const value = { ...connection, id: connectionId, 'connection-id': connectionId,
        payload: { ...connection.payload,
          } };
      expect(isValidPluginJsonSchemaValue(validates, value)).toBe(true);
      await state.put(value, { expectedRevision: 'absent' });
    }
    const largeProjection = resourceText(await CONNECTIONS_RESOURCE_RUNTIME.read(createTestResourceInvocationContext({
      signal, context: { kind: 'global' }, accountStorage,
    })));
    expect(new TextEncoder().encode(largeProjection).byteLength).toBeGreaterThan(196_608);
    const parsed: unknown = JSON.parse(largeProjection);
    if (parsed === null || typeof parsed !== 'object' || !('connections' in parsed) || !Array.isArray(parsed.connections)) {
      throw new Error('Expected a connection Resource projection.');
    }
    expect(parsed.connections).toHaveLength(513);
    expect(parsed.connections.map(parseConnection).every(value => value !== undefined)).toBe(true);
    for (const id of ['connections-v1', 'pairing-v1']) {
      const declared = PLUGIN_MANIFEST.contributes?.resources?.find(resource => resource.id === id);
      expect(declared).toBeDefined();
      expect(declared?.maxBytes).toBeUndefined();
    }
  });

});
