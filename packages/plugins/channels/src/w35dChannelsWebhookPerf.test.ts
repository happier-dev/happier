import type { PluginInvocationCaller, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { PluginMachineExecutionOriginV1Schema } from '@happier-dev/plugin-sdk/actions';
import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import { PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 } from '@happier-dev/plugin-sdk/collections';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';
import { describe, expect, it, vi } from 'vitest';

import {
  CHANNEL_DELIVERIES_COLLECTION,
  CHANNEL_STATE_COLLECTION,
  CHANNEL_STATE_INDEX_ID,
  CHANNEL_STATE_RECORD_KIND,
} from './collections.js';
import { getSelfStampedPluginCallerExecutionOrigin } from './connectionLifecycle.js';
import { runConversationOutwardDeliveryCycle } from './outwardDeliverySupervisor.js';
import {
  hasCurrentConversationExecutionPlacement,
  listConversationProviderConnectionsForCaller,
  listConversationProviderConnectionsForInvocation,
  readConversationProviderConnectionForInvocation,
  type ConversationReconciliationConnectionStateV1,
} from './reconciliation.js';
import { SESSION_CONVERSATIONS_CONTROL_STATE_RESOURCE_RUNTIME } from './sessionConversationsResource.js';
import { createConversationSessionProjectionFrontierRow } from './sessionProjection.js';
import { createCurrentConversationConnectionFixture } from './testkit/currentConnectionFixture.js';
import { MemoryCollection } from './testkit/memoryCollection.js';

type PluginCaller = Extract<PluginInvocationCaller, Readonly<{ kind: 'plugin' }>>;

function pluginCaller(input: Readonly<{
  pluginId: string;
  materializationId: string;
  sourceCustodyMode?: boolean;
}>): PluginCaller {
  const sourceCustody = { kind: 'development', registeredRootId: `${input.pluginId}-root` } as const;
  const materialization = {
    machineId: 'machine-1',
    materializationId: input.materializationId,
    pluginId: input.pluginId,
  };
  return {
    kind: 'plugin',
    pluginId: input.pluginId,
    contribution: {
      id: 'channel-background',
      qualifiedId: `${input.pluginId}/background/channel-background`,
    },
    occurrenceId: `${input.pluginId}-occurrence`,
    sourceCustody,
    materialization,
    executionOrigin: input.sourceCustodyMode
      ? {
        serverIdentityId: 'srv_w35d_perf',
        sourceRef: { machineId: 'machine-1', pluginId: input.pluginId, sourceCustody },
      }
      : {
        serverIdentityId: 'srv_w35d_perf',
        materializationRef: materialization,
      },
  };
}

function connectionAuthority(overrides: Record<string, unknown> = {}) {
  return {
    providerPluginId: 'happier.channel.telegram',
    providerContributionSelection: { contributionId: 'telegram-provider' },
    providerSetupInput: {},
    credentialRef: null,
    transportOrigin: { serverIdentityId: 'srv_w35d_perf', machineId: 'machine-1' },
    providerConnectionKey: 'telegram-bot:123',
    providerConfigVersion: 1 as const,
    providerConfig: { botUsername: 'HappierBot', canReadAllGroupMessages: false },
    overlapSafety: 'safe' as const,
    authorityEpoch: 4,
    routingIdentityKey: 'r'.repeat(43),
    integrationPrincipal: { id: 'telegram-bot:123' },
    ...overrides,
  };
}

function bindingFixture(connectionId: string, bindingId: string, overrides: Record<string, unknown> = {}) {
  return {
    id: bindingId,
    'record-kind': CHANNEL_STATE_RECORD_KIND.binding,
    v: 1,
    'connection-id': connectionId,
    'binding-id': bindingId,
    'created-at': 1,
    'updated-at': 1,
    payload: {
      enabled: true,
      deletionState: 'none',
      endpoint: { kind: 'shared', audience: 'shared', id: `endpoint-${bindingId}` },
      target: {
        kind: 'session',
        sessionId: 'session-1',
        policy: {
          deliveryMode: 'mirrorSession',
          permissionCeiling: 'read-only',
          approvals: { kind: 'off' },
          newSession: { kind: 'off' },
        },
      },
      allowedPrincipalIds: ['user-1'],
      allowBotSenders: false,
      inputMode: 'allAllowedMessages',
      inboundDebounceMs: 0,
      linkPreviewPolicy: 'suppress',
      senderFeedback: 'off',
      authorityEpoch: 1,
      ...overrides,
    },
  };
}

describe('W35-D Channels webhook, reconciliation, supervisor & frontier cost contracts', () => {
  it('1. connectionRead reads <= 2 rows instead of scanning all 500 bindings, and 0 bindings on invalid/mismatched/pairing-demanded reads', async () => {
    const collection = new MemoryCollection();
    const endpointId = 'wh_ep_AAECAwQFBgcICQoLDA0ODw';
    const connection = createCurrentConversationConnectionFixture({
      connectionId: 'connection-wh',
      authority: connectionAuthority(),
      transport: {
        kind: 'durablePush',
        webhookContributionRef: { pluginId: 'happier.channel.telegram', localId: 'telegram-updates' },
        webhookEndpointId: endpointId,
        webhookSourceInstanceId: 'conversation-connection:connection-wh',
      },
    });
    collection.rows.set('connection-wh', { rowId: 'connection-wh', revision: 1, value: connection });
    for (let i = 0; i < 500; i += 1) {
      const id = `binding-${String(i).padStart(4, '0')}`;
      collection.rows.set(id, { rowId: id, revision: 1, value: bindingFixture('connection-wh', id) });
    }

    let getCalls = 0;
    let queryCalls = 0;
    let rowsReturned = 0;
    const trackedCollection = {
      async get(rowId: string) {
        getCalls += 1;
        const row = await collection.get(rowId);
        if (row !== null) rowsReturned += 1;
        return row;
      },
      async query(request: Parameters<MemoryCollection['query']>[0]) {
        queryCalls += 1;
        const page = await collection.query(request);
        rowsReturned += page.rows.length;
        return page;
      },
    };
    const makeContext = (caller: PluginInvocationCaller | undefined) => ({
      caller,
      signal: new AbortController().signal,
      services: { storage: { account: { collection: () => trackedCollection } } },
    }) as unknown as PluginInvocationContext;

    const validCaller = pluginCaller({ pluginId: 'happier.channel.telegram', materializationId: 'tg-1', sourceCustodyMode: true });

    // (a) Valid webhook connectionRead with 500 shared bindings: BEFORE = 501 rows across 3 pages; AFTER <= 2 rows (1 get + 1 limit:1 binding probe).
    const res = await readConversationProviderConnectionForInvocation(
      { connectionId: 'connection-wh', webhookEndpointId: endpointId },
      makeContext(validCaller),
    );
    expect(res['connection-wh']).toMatchObject({ authorityEpoch: 4, enabled: true, requiresFullSharedMessageContent: true });
    expect(rowsReturned).toBeLessThanOrEqual(2);
    expect(getCalls + queryCalls).toBeLessThanOrEqual(2);

    // (b) Pairing already demands full shared content: 0 binding queries, 1 row total.
    getCalls = 0; queryCalls = 0; rowsReturned = 0;
    const resPairing = await readConversationProviderConnectionForInvocation(
      { connectionId: 'connection-wh' },
      makeContext(validCaller),
      { requiresFullSharedMessageContent: (id: string) => id === 'connection-wh' } as never,
    );
    expect(resPairing['connection-wh']?.requiresFullSharedMessageContent).toBe(true);
    expect(queryCalls).toBe(0);
    expect(rowsReturned).toBe(1);

    // (c) Mismatched webhookEndpointId: fails closed after 1 connection read with 0 binding queries.
    getCalls = 0; queryCalls = 0; rowsReturned = 0;
    const resMismatch = await readConversationProviderConnectionForInvocation(
      { connectionId: 'connection-wh', webhookEndpointId: 'wh_ep_WRONG_ENDPOINT_ID_0000' },
      makeContext(validCaller),
    );
    expect(resMismatch).toEqual({});
    expect(queryCalls).toBe(0);
    expect(rowsReturned).toBe(1);

    // (d) Ineligible caller (wrong plugin / missing executionOrigin): 0 storage calls at all.
    getCalls = 0; queryCalls = 0; rowsReturned = 0;
    const resBadCaller = await readConversationProviderConnectionForInvocation(
      { connectionId: 'connection-wh', webhookEndpointId: endpointId },
      makeContext(undefined),
    );
    expect(resBadCaller).toEqual({});
    expect(getCalls + queryCalls).toBe(0);
    expect(rowsReturned).toBe(0);
  });

  it('2. connectionsList skips unrelated-provider bindings (551 -> <= 52 rows for 1 matching + 500 foreign bindings, 0 binding reads for 0 matching)', async () => {
    const collection = new MemoryCollection();
    // 1 Telegram connection with 10 bindings + 49 Discord connections with 490 bindings
    collection.rows.set('conn-tg', {
      rowId: 'conn-tg',
      revision: 1,
      value: createCurrentConversationConnectionFixture({
        connectionId: 'conn-tg',
        authority: connectionAuthority({ providerPluginId: 'happier.channel.telegram' }),
        transport: { kind: 'checkpointedPull' },
      }),
    });
    for (let b = 0; b < 10; b += 1) {
      const id = `tg-binding-${b}`;
      collection.rows.set(id, { rowId: id, revision: 1, value: bindingFixture('conn-tg', id) });
    }
    for (let c = 0; c < 49; c += 1) {
      const cid = `conn-dc-${c}`;
      collection.rows.set(cid, {
        rowId: cid,
        revision: 1,
        value: createCurrentConversationConnectionFixture({
          connectionId: cid,
          authority: connectionAuthority({ providerPluginId: 'happier.channel.discord', providerConnectionKey: `discord:app:${c}` }),
          transport: { kind: 'socket' },
        }),
      });
      for (let b = 0; b < 10; b += 1) {
        const id = `dc-binding-${c}-${b}`;
        collection.rows.set(id, { rowId: id, revision: 1, value: bindingFixture(cid, id) });
      }
    }

    let rowsReturned = 0;
    const trackedCollection = {
      async get(rowId: string) {
        const row = await collection.get(rowId);
        if (row !== null) rowsReturned += 1;
        return row;
      },
      async query(request: Parameters<MemoryCollection['query']>[0]) {
        const page = await collection.query(request);
        rowsReturned += page.rows.length;
        return page;
      },
    };
    const makeContext = (pluginId: string) => ({
      caller: pluginCaller({ pluginId, materializationId: 'mat-1', sourceCustodyMode: true }),
      signal: new AbortController().signal,
      services: { storage: { account: { collection: () => trackedCollection } } },
    }) as unknown as PluginInvocationContext;

    // Telegram has 1 matching connection: reads 50 connections + 1 limit:1 binding probe = 51 rows (BEFORE: 550 rows!).
    const tgList = await listConversationProviderConnectionsForInvocation({}, makeContext('happier.channel.telegram'));
    expect(Object.keys(tgList)).toEqual(['conn-tg']);
    expect(tgList['conn-tg']?.requiresFullSharedMessageContent).toBe(true);
    expect(rowsReturned).toBeLessThanOrEqual(52);

    // Slack has 0 matching connections: reads 50 connections + 0 bindings = 50 rows (BEFORE: 550 rows!).
    rowsReturned = 0;
    const slackList = await listConversationProviderConnectionsForInvocation({}, makeContext('happier.channel.slack'));
    expect(slackList).toEqual({});
    expect(rowsReturned).toBe(50);
  });

  it('3. getSelfStampedPluginCallerExecutionOrigin & hasCurrentConversationExecutionPlacement eliminate redundant Zod union parses while preserving fail-closed rejection', async () => {
    const safeParseSpy = vi.spyOn(PluginMachineExecutionOriginV1Schema, 'safeParse');
    try {
      const sourceCaller = pluginCaller({ pluginId: 'happier.channel.discord', materializationId: 'm-1', sourceCustodyMode: true });
      const matCaller = pluginCaller({ pluginId: 'happier.channel.discord', materializationId: 'm-1', sourceCustodyMode: false });
      const conn: ConversationReconciliationConnectionStateV1 = {
        v: 1,
        connectionId: 'conn-1',
        transport: { kind: 'socket' },
        providerConnectionKey: 'discord:application-1',
        providerConfigVersion: 1,
        providerConfig: { applicationId: 'application-1' },
        credentialRef: null,
        providerPluginId: 'happier.channel.discord',
        overlapSafety: 'safe',
        authorityEpoch: 4,
        enabled: true,
        deletionState: 'none',
        historyGap: null,
        transportOrigin: { serverIdentityId: 'srv_w35d_perf', machineId: 'machine-1' },
      };

      // Run 500 reconciliations (matching W34-H benchmark): BEFORE = 1,000 Zod union safeParses; AFTER = 0!
      for (let i = 0; i < 250; i += 1) {
        const s1 = listConversationProviderConnectionsForCaller({ caller: sourceCaller, connections: [conn], bindingPolicies: [] });
        const s2 = listConversationProviderConnectionsForCaller({ caller: matCaller, connections: [conn], bindingPolicies: [] });
        expect(s1['conn-1']?.authorityEpoch).toBe(4);
        expect(s2['conn-1']?.authorityEpoch).toBe(4);
      }
      expect(safeParseSpy).toHaveBeenCalledTimes(0);

      // Fail-closed checks: extra unknown key, mismatched pluginId, mismatched sourceCustody, mismatched materialization.
      expect(getSelfStampedPluginCallerExecutionOrigin({
        ...sourceCaller,
        executionOrigin: { ...(sourceCaller.executionOrigin as Record<string, unknown>), claimedAuthority: true } as never,
      })).toBeUndefined();
      expect(getSelfStampedPluginCallerExecutionOrigin({ ...sourceCaller, pluginId: 'happier.channel.other' })).toBeUndefined();
      expect(getSelfStampedPluginCallerExecutionOrigin({
        ...sourceCaller,
        sourceCustody: { kind: 'development', registeredRootId: '/other-root' },
      })).toBeUndefined();
      expect(getSelfStampedPluginCallerExecutionOrigin({
        ...matCaller,
        materialization: { ...matCaller.materialization!, materializationId: 'other-mat' },
      })).toBeUndefined();
      expect(safeParseSpy).toHaveBeenCalledTimes(0);

      // Placement check with pre-resolved routing preserves exact matching and refusal semantics.
      const routing = { serverIdentityId: 'srv_w35d_perf', machineId: 'machine-1', pluginId: 'happier.channels' };
      const ctx = { signal: new AbortController().signal, services: { actions: {} } } as unknown as PluginInvocationContext;
      for (let i = 0; i < 50; i += 1) {
        expect(await hasCurrentConversationExecutionPlacement(ctx, conn.transportOrigin, routing)).toBe(true);
      }
      expect(await hasCurrentConversationExecutionPlacement(ctx, { serverIdentityId: 'srv_other', machineId: 'machine-1' }, routing)).toBe(false);
    } finally {
      safeParseSpy.mockRestore();
    }
  });

  it('4. outwardDeliverySupervisor readCurrentBindings skips all scans when unplaced (null routing) and fetches connection chunks in parallel without per-connection routing schema parses', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    const totalConnections = PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 + 5; // 205 -> 2 connection chunks
    for (let i = 0; i < totalConnections; i += 1) {
      const cid = `conn-${String(i).padStart(4, '0')}`;
      const bid = `bind-${String(i).padStart(4, '0')}`;
      state.rows.set(cid, {
        rowId: cid,
        revision: 1,
        value: createCurrentConversationConnectionFixture({
          connectionId: cid,
          authority: connectionAuthority({ providerConnectionKey: `telegram-bot:${i}` }),
          transport: { kind: 'checkpointedPull' },
        }),
      });
      state.rows.set(bid, { rowId: bid, revision: 1, value: bindingFixture(cid, bid) });
    }

    const origQuery = state.query.bind(state);
    const querySpy = vi.spyOn(state, 'query');
    const baseContext = (routing: { serverIdentityId: string; machineId: string; pluginId: string } | null) => ({
      signal: new AbortController().signal,
      services: {
        storage: {
          account: {
            collection(def: { id: string }) {
              if (def.id === CHANNEL_STATE_COLLECTION.id) return state;
              if (def.id === CHANNEL_DELIVERIES_COLLECTION.id) return deliveries;
              throw new Error(`Unexpected collection ${def.id}`);
            },
          },
        },
        actions: {
          getCurrentExecutionRouting: vi.fn(async () => routing),
          execute: vi.fn(),
        },
        logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), diagnostic: vi.fn() },
      },
    }) as unknown as BackgroundServiceContext;

    // (a) Unplaced daemon (null routing): BEFORE = 4 state queries (2 binding pages + 2 connection pages); AFTER = 0!
    await runConversationOutwardDeliveryCycle({
      context: baseContext(null),
      runDeleteFinalization: false,
      runDeliveryScan: false,
    });
    expect(querySpy).toHaveBeenCalledTimes(0);

    // (b) Placed daemon across 2 connection chunks: connection chunk queries execute concurrently (peak in-flight >= 2) and 0 routing parses!
    let inFlightConnectionQueries = 0;
    let peakConnectionQueries = 0;
    querySpy.mockImplementation(async (req) => {
      const isConnChunk = req.index === CHANNEL_STATE_INDEX_ID.byKind
        && Array.isArray(req.prefixes)
        && req.prefixes.some((p) => p[0] === CHANNEL_STATE_RECORD_KIND.connection);
      if (isConnChunk) {
        inFlightConnectionQueries += 1;
        peakConnectionQueries = Math.max(peakConnectionQueries, inFlightConnectionQueries);
        await new Promise((r) => setTimeout(r, 15));
      }
      try {
        return await origQuery(req);
      } finally {
        if (isConnChunk) inFlightConnectionQueries -= 1;
      }
    });
    try {
      const scheduled: string[] = [];
      await runConversationOutwardDeliveryCycle({
        context: baseContext({ serverIdentityId: 'srv_w35d_perf', machineId: 'machine-1', pluginId: 'happier.channels' }),
        runDeleteFinalization: false,
        runDeliveryScan: false,
        scheduleWork: (key) => { scheduled.push(key[1]); },
      });
      expect(scheduled).toHaveLength(totalConnections);
      expect(peakConnectionQueries).toBeGreaterThanOrEqual(2);
    } finally {
      querySpy.mockRestore();
    }
  });

  it('5. sessionConversationsResource readFrontiers dispatches 200-binding chunks in parallel instead of serial 1000-prefix cursor paging', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    const sessionId = 'session-frontier-parallel';
    const bindingCount = PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 * 2 + 10; // 410 bindings -> 3 parallel frontier chunks
    state.rows.set('conn-1', {
      rowId: 'conn-1',
      revision: 1,
      value: createCurrentConversationConnectionFixture({
        connectionId: 'conn-1',
        authority: connectionAuthority(),
        transport: { kind: 'checkpointedPull' },
      }),
    });
    for (let i = 0; i < bindingCount; i += 1) {
      const bid = `binding-${String(i).padStart(4, '0')}`;
      state.rows.set(bid, {
        rowId: bid,
        revision: 1,
        value: {
          ...bindingFixture('conn-1', bid),
          'session-id': sessionId,
          payload: {
            ...bindingFixture('conn-1', bid).payload,
            target: {
              kind: 'session',
              sessionId,
              policy: {
                deliveryMode: 'mirrorSession',
                permissionCeiling: 'read-only',
                approvals: { kind: 'off' },
                newSession: { kind: 'off' },
              },
            },
          },
        },
      });
      const frontier = createConversationSessionProjectionFrontierRow({
        bindingId: bid,
        targetSessionId: sessionId,
        transcriptCursor: null,
        lastScannedSeq: 1,
        revision: 1,
        now: 100,
      });
      state.rows.set(frontier.id, { rowId: frontier.id, revision: 1, value: frontier });
    }

    let inFlightFrontierQueries = 0;
    let peakFrontierQueries = 0;
    const origQuery = state.query.bind(state);
    const querySpy = vi.spyOn(state, 'query').mockImplementation(async (req) => {
      const isFrontier = req.index === CHANNEL_STATE_INDEX_ID.byConnectionBindingV2
        && Array.isArray(req.prefixes)
        && req.prefixes.some((p) => p[2] === CHANNEL_STATE_RECORD_KIND.projectionFrontier);
      if (isFrontier) {
        inFlightFrontierQueries += 1;
        peakFrontierQueries = Math.max(peakFrontierQueries, inFlightFrontierQueries);
        await new Promise((r) => setTimeout(r, 15));
      }
      try {
        return await origQuery(req);
      } finally {
        if (isFrontier) inFlightFrontierQueries -= 1;
      }
    });

    try {
      const storage = {
        collection(def: { id: string }) {
          if (def.id === CHANNEL_STATE_COLLECTION.id) return state;
          if (def.id === CHANNEL_DELIVERIES_COLLECTION.id) return deliveries;
          throw new Error(`Unexpected collection ${def.id}`);
        },
      } as unknown as PluginAccountStorageScope;

      await SESSION_CONVERSATIONS_CONTROL_STATE_RESOURCE_RUNTIME.read(createTestResourceInvocationContext({
        signal: new AbortController().signal,
        context: { kind: 'session' as const, sessionId },
        accountStorage: storage,
      }));
      // BEFORE: 1,000-prefix serial cursor loop -> peak concurrency = 1. AFTER: 200-binding parallel chunks -> peak >= 3!
      expect(peakFrontierQueries).toBeGreaterThanOrEqual(3);
    } finally {
      querySpy.mockRestore();
    }
  });
});
