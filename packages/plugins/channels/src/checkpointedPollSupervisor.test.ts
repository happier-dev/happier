import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import { PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1, type PluginCollectionInvalidation } from '@happier-dev/plugin-sdk/collections';
import type { HostEventEnvelope } from '@happier-dev/plugin-sdk/events';
import { PluginError, type PluginServices } from '@happier-dev/plugin-sdk';
import {
  MAX_CONVERSATION_RECEIVE_WAIT_MS,
  ConversationPollResultV1Schema,
} from '@happier-dev/channels-protocol/v1';
import { describe, expect, it, vi } from 'vitest';

import { createIngressSupervisor, type IngressSupervisorOptions } from './checkpointedPollSupervisor.js';
import { createConversationPairingManager } from './pairing.js';
import { CHANNEL_STATE_INDEX_ID } from './collections.js';

import { assertChannelsTestCollectionQueryLimit } from './testkit/collectionQueryBound.js';
import { createCurrentConversationConnectionFixture } from './testkit/currentConnectionFixture.js';
import { pollGithubIssueCommentsForChannels } from '../../scm-github/src/observations/githubIssueCommentPollRuntime.js';
type CollectionListener = (notice: PluginCollectionInvalidation) => void;

type PollTestSelection = Readonly<{
  prefix?: readonly unknown[];
  prefixes?: readonly (readonly unknown[])[];
}>;

function matchesCollectionKey(selection: PollTestSelection, key: readonly string[]): boolean {
  return (selection.prefixes ?? [selection.prefix ?? []]).some(prefix =>
    prefix.every((value, index) => value === key[index]));
}

function connectionRows(count: number): readonly Readonly<{
  rowId: string;
  revision: number;
  value: Readonly<Record<string, string>>;
}>[] {
  return Array.from({ length: count }, (_unused, index) => {
    const connectionId = `connection-${index + 1}`;
    return {
      rowId: connectionId,
      revision: 1,
      value: {
        id: connectionId,
        'record-kind': 'connection',
        'connection-id': connectionId,
      },
    };
  });
}

function backgroundContext(
  signal: AbortSignal,
  query?: () => Promise<Readonly<{
    rows: readonly Readonly<{ rowId: string; revision: number; value: Readonly<Record<string, string>> }>[];
    changeCursor: number;
  }>>,
  logger?: Pick<PluginServices['logger'], 'warn'>,
): BackgroundServiceContext {
  const collection = {
    watch: () => ({ dispose() {} }),
    async query(request: Readonly<{ limit?: number }>) {
      assertChannelsTestCollectionQueryLimit(request.limit);
      if (query !== undefined) return await query();
      return {
        rows: [{
          rowId: 'connection-1',
          revision: 1,
          value: {
            id: 'connection-1',
            'record-kind': 'connection',
            'connection-id': 'connection-1',
          },
        }],
        changeCursor: 1,
      };
    },
  };
  return {
    plugin: { id: 'happier.channels', version: '0.0.0' },
    contribution: {
      id: 'ingress-supervisor',
      qualifiedId: 'happier.channels/backgroundServices/ingress-supervisor',
    },
    signal,
    services: {
      storage: { account: { collection: () => collection } },
      sessions: { watch: () => ({ dispose() {} }) },
      logger: { info: vi.fn(), ...(logger ?? { warn: vi.fn() }) },
      events: { host: { subscribe: () => ({ dispose() {} }) },
        plugin: { emit: async () => ({ status: 'admitted', sequence: 1, subscriberCount: 0 }) } },
    } as unknown as PluginServices,
  } as BackgroundServiceContext;
}

describe('Checkpointed poll supervisor', () => {
  it('updates and deletes exact connection rows while unknown IDs and reset rediscover connections', async () => {
    const controller = new AbortController();
    const emit = vi.fn(async () => ({ status: 'admitted' as const, sequence: 1, subscriberCount: 2 }));
    let notifyConnections: CollectionListener | undefined;
    const rows = connectionRows(20).map(({ rowId, revision }, index) => ({
      rowId, revision,
      value: createCurrentConversationConnectionFixture({ connectionId: rowId, authority: {
        providerPluginId: index === 0 ? 'happier.channel.slack' : 'happier.channel.discord',
        providerContributionSelection: { contributionId: 'test-provider' },
        providerSetupInput: {}, credentialRef: null,
        transportOrigin: { serverIdentityId: 'srv_test', machineId: 'original' },
        providerConnectionKey: rowId, providerConfig: {}, routingIdentityKey: 'a'.repeat(43),
        integrationPrincipal: { id: 'principal-1' }, authorityEpoch: 1,
      } }),
    }));
    const get = vi.fn(async (id: string) => rows.find(row => row.rowId === id) ?? null);
    const discovery = vi.fn(() => [...rows]);
    const getCurrentExecutionRouting = vi.fn(async () => null);
    const settle = () => new Promise<void>(resolve => setImmediate(resolve));
    const base = backgroundContext(controller.signal);
    const context = { ...base, services: { ...base.services, storage: { account: { collection: () => ({
      get,
      query: async (request: PollTestSelection) => ({
        rows: request.prefix?.[0] === 'connection' ? discovery() : [], changeCursor: 1,
      }),
      watch: (selection: PollTestSelection, notify: CollectionListener) => {
        if (selection.prefix?.[0] === 'connection') notifyConnections = notify;
        return { dispose() {} };
      },
    }) } }, actions: { getCurrentExecutionRouting },
    events: { ...base.services.events, plugin: { emit } } } } as unknown as BackgroundServiceContext;
    const supervisor = createIngressSupervisor();
    const running = supervisor.run(context);
    try {
      await settle();
      expect(discovery).toHaveBeenCalledTimes(1);
      expect(emit).not.toHaveBeenCalled();
      get.mockClear();
      getCurrentExecutionRouting.mockClear();
      const current = rows[0]!;
      rows[0] = { ...current, revision: 2, value: { ...current.value, payload: {
        ...current.value.payload, transportOrigin: { ...current.value.payload.transportOrigin, machineId: 'moved' },
      } } };
      notifyConnections?.({ kind: 'changed', changeCursor: 2, rowIds: ['connection-1'] });
      await settle();
      expect(emit).toHaveBeenCalledExactlyOnceWith('connections-invalidated-v1', {
        connection: { connectionId: 'connection-1', providerPluginId: 'happier.channel.slack' },
      }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
      expect(discovery).toHaveBeenCalledTimes(1);
      // One projection lookup and one fresh admission lookup for the moved connection.
      expect(get.mock.calls.map(([id]) => id)).toEqual(['connection-1', 'connection-1']);
      expect(getCurrentExecutionRouting).toHaveBeenCalledTimes(1);

      rows.shift();
      get.mockClear();
      getCurrentExecutionRouting.mockClear();
      emit.mockClear();
      notifyConnections?.({ kind: 'changed', changeCursor: 3, rowIds: ['connection-1'] });
      await settle();
      expect(emit).toHaveBeenCalledExactlyOnceWith('connections-invalidated-v1', {
        connection: { connectionId: 'connection-1', providerPluginId: 'happier.channel.slack' },
      }, expect.any(Object));
      expect(getCurrentExecutionRouting).not.toHaveBeenCalled();
      expect(discovery).toHaveBeenCalledTimes(1);
      expect(get).toHaveBeenCalledExactlyOnceWith('connection-1', expect.any(Object));

      for (const [notice, id] of [
        [{ kind: 'changed', changeCursor: 4 }, 'connection-2'],
        [{ kind: 'reset', changeCursor: 5 }, 'connection-3'],
      ] as const) {
        const index = rows.findIndex(row => row.rowId === id);
        const row = rows[index]!;
        rows[index] = { ...row, revision: row.revision + 1 };
        emit.mockClear();
        get.mockClear();
        getCurrentExecutionRouting.mockClear();
        notifyConnections?.(notice);
        await settle();
        expect(discovery).toHaveBeenCalledTimes(notice.changeCursor - 2);
        expect(get).toHaveBeenCalledExactlyOnceWith(id, expect.any(Object));
        expect(getCurrentExecutionRouting).toHaveBeenCalledTimes(1);
        expect(emit).toHaveBeenCalledExactlyOnceWith('connections-invalidated-v1', {}, expect.any(Object));
      }
    } finally {
      controller.abort();
      await running;
      await supervisor.dispose();
    }
  });

  it('skips Collection reads on Machine-only notices and wakes provider reconciliation on Event source changes', async () => {
    const controller = new AbortController();
    type SourceInvalidation = Pick<HostEventEnvelope<'@happier/automation/event-sources-invalidated'>, 'payload'>;
    let notify: ((event: SourceInvalidation) => void) | undefined;
    const disposed = vi.fn();
    const emit = vi.fn(async () => ({ status: 'admitted' as const, sequence: 1, subscriberCount: 1 }));
    const query = vi.fn(async () => ({ rows: [], changeCursor: 1 }));
    const base = backgroundContext(controller.signal, query);
    const context = { ...base, services: { ...base.services,
      events: { host: { subscribe(target: { eventId: string }, listener: (event: SourceInvalidation) => void) {
        if (target.eventId === '@happier/automation/event-sources-invalidated') notify = listener;
        return { dispose: disposed };
      } }, plugin: { emit } },
    } } as unknown as BackgroundServiceContext;
    const supervisor = createIngressSupervisor();
    const run = supervisor.run(context);
    try {
      // Drain startup before counting subsequent wakes.
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(notify).toBeTypeOf('function');
      expect(query).toHaveBeenCalledTimes(1);
      query.mockClear();
      expect(emit).not.toHaveBeenCalled();
      for (const revision of [1, 2, 3]) {
        notify?.({ payload: { definitionsChanged: false, machinePresenceOccurrences: [{
          v: 1, serverId: 'home-1', machineId: 'machine-1', transition: 'online',
          revision, occurredAt: revision, definitions: [],
        }] } });
      }
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(query).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
      notify?.({ payload: {} });
      notify?.({ payload: { definitionsChanged: true } });
      await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(2));
      expect(emit).toHaveBeenCalledWith('connections-invalidated-v1', {}, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    } finally {
      controller.abort();
      await run;
      await supervisor.dispose();
    }
    expect(disposed).toHaveBeenCalledOnce();
  });

  it.each([
    { kind: 'connection', reset: false }, { kind: 'binding', reset: false }, { kind: 'checkpoint', reset: false },
    { kind: 'binding', reset: true }, { kind: 'checkpoint', reset: true },
  ] as const)('preserves unrelated schedules, backoff and permanent parking on a $kind edit (reset first: $reset)', async ({ kind, reset }) => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const generation = new AbortController();
    const watchers: Array<PollTestSelection & { index: string; notify: CollectionListener }> = [];
    const waitingConnection = createCurrentConversationConnectionFixture({ connectionId: 'connection-2', authority: {
      providerPluginId: 'example.channel.provider', providerContributionSelection: { contributionId: 'test-provider' },
      providerSetupInput: {}, credentialRef: null,
      transportOrigin: { serverIdentityId: 'srv_account_one', materializationRef: {
        pluginId: 'example.channel.provider', machineId: 'machine-1', materializationId: 'provider-2',
      } }, providerConnectionKey: 'provider-2', providerConfig: {}, routingIdentityKey: 'a'.repeat(43),
      integrationPrincipal: { id: 'principal-2' }, authorityEpoch: 1,
    } });
    let rows = connectionRows(4);
    let repaired = false;
    let inputRevision = 1;
    const logger = { warn: vi.fn() };
    let checkpointRead!: () => void;
    const checkpointReady = new Promise<void>(resolve => { checkpointRead = resolve; });
    const reads = new Map<string, number[]>();
    const get = async (rowId: string) => {
      if (rowId.startsWith('connection-')) {
        const times = reads.get(rowId) ?? [];
        times.push(Date.now()); reads.set(rowId, times);
      }
      if (rowId === 'connection-3' || rowId === 'connection-4') throw new PluginError({
        code: 'collection_transport_unavailable', message: 'Account boundary unavailable', retryable: rowId === 'connection-3',
      });
      if (rowId === 'connection-1' && kind === 'checkpoint' && !repaired) throw new PluginError({
        code: 'plugin_collection_invalid_value', message: 'Checkpoint requires repair', retryable: false,
      });
      if (rowId === 'connection-2') return Date.now() < 60_000 ? { rowId, revision: 1, value: waitingConnection } : null;
      if (!rowId.startsWith('connection-')) {
        checkpointRead();
        return { rowId, revision: 1, value: {
        id: rowId, 'record-kind': 'checkpoint', 'connection-id': 'connection-2', 'created-at': 0, 'updated-at': 0,
        payload: { authorityEpoch: 1, opaqueToken: null, nextPollNotBeforeMs: 60_000 },
      } };
      }
      return null;
    };
    const context = backgroundContext(generation.signal, undefined, logger);
    const supervisor = createIngressSupervisor();
    const running = supervisor.run({ ...context, services: { ...context.services,
      storage: { account: { collection: () => ({ get,
        query: async (request: PollTestSelection & Readonly<{ index?: string }>) => ({
          rows: request.prefix?.[0] === 'connection' ? rows
            : request.index === CHANNEL_STATE_INDEX_ID.byConnectionKindV1
              ? ['binding', 'checkpoint'].filter(kind => matchesCollectionKey(request, ['connection-1', kind]))
                .map(kind => ({ rowId: `${kind}-1`, revision: inputRevision, value: {
                  id: `${kind}-1`, 'record-kind': kind, 'connection-id': 'connection-1',
                } })) : [], changeCursor: 1,
        }),
        watch: (request: PollTestSelection & Readonly<{ index: string }>, notify: CollectionListener) => {
          const watch = { ...request, notify }; watchers.push(watch);
          return { dispose() { const index = watchers.indexOf(watch); if (index >= 0) watchers.splice(index, 1); } };
        },
      }) } },
      actions: { getCurrentExecutionRouting: async () => ({ serverIdentityId: 'srv_account_one', machineId: 'machine-1', pluginId: 'happier.channels' }) },
      events: { ...context.services.events, plugin: { emit: async () => ({ status: 'admitted', sequence: 1, subscriberCount: 0 }) } },
    } as unknown as PluginServices });
    const publish = (connectionId: string, recordKind: string) => {
      for (const watch of [...watchers]) {
        const key = watch.index === CHANNEL_STATE_INDEX_ID.byConnectionKindV1 ? [connectionId, recordKind] : [recordKind];
        if (matchesCollectionKey(watch, key)) watch.notify({ kind: 'changed', changeCursor: 2 });
      }
    };
    try {
      await vi.advanceTimersByTimeAsync(0);
      await checkpointReady;
      await vi.advanceTimersByTimeAsync(0);
      for (const id of ['connection-1', 'connection-2', 'connection-3', 'connection-4']) expect(reads.get(id)).toEqual([0]);
      expect(logger.warn.mock.calls.filter(([, details]) => details?.connectionId === 'connection-2')).toEqual([]);
      await vi.advanceTimersByTimeAsync(100);
      if (reset) {
        for (const watch of watchers) watch.notify({ kind: 'reset', changeCursor: 2 });
        await vi.advanceTimersByTimeAsync(0);
        for (const id of ['connection-1', 'connection-2', 'connection-3', 'connection-4']) expect(reads.get(id)).toEqual([0]);
      }
      repaired = true;
      inputRevision += 1;
      if (kind === 'connection') rows = rows.map(row => row.rowId === 'connection-1' ? { ...row, revision: row.revision + 1 } : row);
      publish('connection-1', kind);
      await vi.advanceTimersByTimeAsync(0);
      expect(reads.get('connection-1')).toEqual([0, 100]);
      for (const id of ['connection-2', 'connection-3', 'connection-4']) expect(reads.get(id)).toEqual([0]);
      await vi.advanceTimersByTimeAsync(2_900);
      expect(reads.get('connection-3')).toEqual([0, 1_000, 3_000]);
      expect(reads.get('connection-2')).toEqual([0]);
      expect(reads.get('connection-4')).toEqual([0]);
      await vi.advanceTimersByTimeAsync(57_000);
      expect(reads.get('connection-2')).toEqual([0, 60_000]);
      expect(reads.get('connection-4')).toEqual([0]);
    } finally {
      generation.abort(); await running; await supervisor.dispose(); vi.useRealTimers();
    }
    expect(watchers).toEqual([]);
  });

  it.each([1, 2])('reads %i poll-input pages after a fleet reset and releases only the changed schedule', async pageCount => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const generation = new AbortController();
    const connections = connectionRows(20);
    const changedId = connections.at(-1)!.rowId;
    const listeners: CollectionListener[] = [];
    let revision = 1;
    const bindingsPerConnection = pageCount === 1 ? 1 : Math.floor(PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 / connections.length) + 1;
    const query = vi.fn(async (request: PollTestSelection & Readonly<{ index: string; cursor?: string; limit: number }>) => {
      if (request.prefix?.[0] === 'connection') return { rows: connections, changeCursor: revision };
      if (request.index !== CHANNEL_STATE_INDEX_ID.byConnectionKindV1) return { rows: [], changeCursor: revision };
      const bindings = connections.filter(row => matchesCollectionKey(request, [row.rowId, 'binding']))
        .flatMap(({ rowId }) => Array.from({ length: bindingsPerConnection }, (_, index) => ({
          rowId: `binding-${rowId}-${index}`, revision: rowId === changedId ? revision : 1,
          value: { 'record-kind': 'binding', 'connection-id': rowId },
        })));
      const start = request.cursor === undefined ? 0 : Number(request.cursor);
      const end = start + request.limit;
      return {
        rows: bindings.slice(start, end),
        changeCursor: revision,
        ...(end < bindings.length ? { nextCursor: String(end) } : {}),
      };
    });
    const runPoll = vi.fn<NonNullable<IngressSupervisorOptions['runPoll']>>()
      .mockResolvedValue({ kind: 'ineligible' });
    const context = backgroundContext(generation.signal);
    const supervisor = createIngressSupervisor({ runPoll, runDueWork: async () => 0 });
    const running = supervisor.run({ ...context, services: { ...context.services,
      storage: { account: { collection: () => ({
        query,
        watch: (_request: unknown, notify: CollectionListener) => {
          listeners.push(notify);
          return { dispose() {} };
        },
      }) } },
    } as unknown as PluginServices });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(runPoll).toHaveBeenCalledTimes(connections.length);
      runPoll.mockClear();
      query.mockClear();

      revision += 1;
      for (const notify of listeners) notify({ kind: 'reset', changeCursor: revision });
      await vi.advanceTimersByTimeAsync(0);

      expect(runPoll.mock.calls.map(([input]) => input.connectionId)).toEqual([changedId]);
      expect(query.mock.calls.filter(([request]) => request.index === CHANNEL_STATE_INDEX_ID.byConnectionKindV1)).toHaveLength(pageCount);
    } finally {
      generation.abort();
      await running;
      await supervisor.dispose();
      vi.useRealTimers();
    }
  });

  it.each([false, true])('uses the GitHub fallback cadence without provider hints and delivers a new comment at the next poll (all headers missing: %s)', async allHeadersMissing => {
    vi.useFakeTimers();
    const startedAt = Date.parse('2026-08-10T12:00:00Z');
    vi.setSystemTime(startedAt);
    const generation = new AbortController();
    const pollTimes: number[] = [];
    const delivered: string[] = [];
    let budgetReads = 0;
    let checkpoint: unknown = null;
    let changed = false;
    const supervisor = createIngressSupervisor({
      runDueWork: async () => 0,
      runPoll: async () => {
        pollTimes.push(Date.now() - startedAt);
        const result = ConversationPollResultV1Schema.parse(await pollGithubIssueCommentsForChannels({
          client: {
            requestWithoutFollowingRedirects: async () => { throw new Error('No manual redirects'); },
            request: async ({ url }) => {
              if (new URL(url).pathname === '/rate_limit') budgetReads += 1;
              const headers: Readonly<Record<string, string>> = allHeadersMissing ? {}
                : { 'x-ratelimit-remaining': '10', 'x-ratelimit-reset': String(startedAt / 1_000 + 600) };
              return {
                status: 200, headers,
                body: new TextEncoder().encode(JSON.stringify(new URL(url).pathname.endsWith('/issues/1')
                  ? { id: 5, number: 1 }
                  : changed ? [{ id: 2, body: 'Fresh comment', created_at: '2026-08-10T12:00:30Z', updated_at: '2026-08-10T12:00:30Z',
                    issue_url: 'https://api.github.com/repos/acme/widgets/issues/1', user: { id: 3, login: 'actor', type: 'User' } }] : [])),
              };
            },
          },
          config: { v: 1, repository: { v: 1, repositoryId: '77', owner: 'acme', name: 'widgets', nameWithOwner: 'acme/widgets' },
            integrationPrincipal: { id: '99', label: 'happier-bot' } },
          connectionId: 'connection-1', providerConnectionKey: 'github:repository:77', checkpoint, limit: 100, nowMs: Date.now(),
        }));
        if (result.kind !== 'batch' && result.kind !== 'checkpointOnly') throw new Error('Expected a successful GitHub poll');
        checkpoint = result.checkpointAfterBatch;
        if (result.kind === 'batch') for (const row of result.observations) {
          if (row.observation.kind === 'fullText') delivered.push(row.observation.observation.message.text ?? '');
        }
        return { kind: 'committed', connectionId: 'connection-1', revision: 1, authorityEpoch: 1,
          ...(result.retryHint === undefined ? {} : { retryAfterMs: result.retryHint.retryAfterMs }) };
      },
    });
    const running = supervisor.run(backgroundContext(generation.signal));
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(pollTimes).toEqual([0]);
      await vi.advanceTimersByTimeAsync(59_999);
      expect(pollTimes).toEqual([0]);
      changed = true;
      await vi.advanceTimersByTimeAsync(1);
      expect(pollTimes).toEqual([0, 60_000]);
      expect(delivered).toEqual(['Fresh comment']);
      // Ordinary rate-limit headers do not set a polling interval.
      await vi.advanceTimersByTimeAsync(59_999);
      expect(pollTimes).toEqual([0, 60_000]);
      await vi.advanceTimersByTimeAsync(1);
      expect(pollTimes).toEqual([0, 60_000, 120_000]);
      expect(delivered).toEqual(['Fresh comment']);
      expect(budgetReads).toBe(0);
    } finally {
      generation.abort(); await running; await supervisor.dispose(); vi.useRealTimers();
    }
  });

  it('does not rediscover connections for unrelated writes or ingress maintenance, and discovers a changed connection', async () => {
    vi.useFakeTimers();
    const generation = new AbortController();
    const watchers: Array<PollTestSelection & { index: string; notify: CollectionListener }> = [];
    const rowFor = (index: number) => {
      const connectionId = `connection-${index}`;
      const value = createCurrentConversationConnectionFixture({ connectionId,
        transport: { kind: 'socket' }, replayContinuity: 'sessionBound', authority: {
          providerPluginId: 'example.channel.provider', providerContributionSelection: { contributionId: 'test-provider' },
          providerSetupInput: {}, credentialRef: null,
          transportOrigin: { serverIdentityId: 'srv_account_one', materializationRef: {
            pluginId: 'example.channel.provider', machineId: 'machine-1', materializationId: `provider-${index}`,
          } }, providerConnectionKey: `provider-${index}`, providerConfig: {}, routingIdentityKey: String(index).repeat(43),
          integrationPrincipal: { id: `principal-${index}` }, authorityEpoch: 1,
        } });
      return { rowId: connectionId, revision: 1, value };
    };
    let rows = [rowFor(1)];
    const get = vi.fn(async (rowId: string) => rows.find(row => row.rowId === rowId) ?? null);
    const query = vi.fn(async (request: PollTestSelection & Readonly<{ index: string }>) => ({
      rows: request.prefix?.[0] === 'connection' ? rows : [], changeCursor: 1,
    }));
    const context = backgroundContext(generation.signal);
    const supervisor = createIngressSupervisor();
    const running = supervisor.run({ ...context, services: { ...context.services,
      storage: { account: { collection: () => ({ query, get,
        watch: (request: PollTestSelection & Readonly<{ index: string }>, notify: CollectionListener) => {
          watchers.push({ ...request, notify }); return { dispose() {} };
        },
      }) } }, events: { ...context.services.events, plugin: { emit: async () => ({ subscriberCount: 0 }) } },
    } as unknown as PluginServices });
    let changeCursor = 1;
    const publish = (kind: string, connectionId: string) => {
      changeCursor += 1;
      for (const watch of watchers) {
        const key = watch.index === CHANNEL_STATE_INDEX_ID.byConnectionKindV1 ? [connectionId, kind] : [kind];
        if (matchesCollectionKey(watch, key)) watch.notify({ kind: 'changed', changeCursor });
      }
    };
    const connectionReads = () => query.mock.calls.filter(([request]) => request.prefix?.[0] === 'connection').length;
    const pollInputReads = () => query.mock.calls.filter(([request]) => request.index === CHANNEL_STATE_INDEX_ID.byConnectionKindV1).length;
    try {
      await vi.advanceTimersByTimeAsync(0);
      const initial = connectionReads();
      const initialPollInputs = pollInputReads();
      const idleQueries = query.mock.calls.length;
      const idleGets = get.mock.calls.length;
      await vi.advanceTimersByTimeAsync(600_000);
      expect(query.mock.calls.length - idleQueries).toBe(0);
      expect(get.mock.calls.length - idleGets).toBe(0);

      for (let index = 0; index < 10; index += 1) {
        publish('pairing-request', 'connection-1');
        publish('ingress-obligation', 'connection-1');
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(connectionReads()).toBe(initial);
      expect(pollInputReads()).toBe(initialPollInputs);

      // Catch-up can deliver a new cursor without changing this connection's
      // checkpoint. Confirm it once without reopening the ingress due queue.
      const beforeCheckpoint = query.mock.calls.length;
      const beforeCheckpointGets = get.mock.calls.length;
      publish('checkpoint', 'connection-1');
      await vi.advanceTimersByTimeAsync(0);
      expect(pollInputReads()).toBe(initialPollInputs + 1);
      expect(query.mock.calls.length - beforeCheckpoint).toBe(1);
      expect(get.mock.calls.length - beforeCheckpointGets).toBe(0);

      rows = [...rows, rowFor(2)];
      publish('connection', 'connection-2');
      await vi.advanceTimersByTimeAsync(0);
      expect(connectionReads()).toBe(initial + 1);
      expect(get).toHaveBeenCalledWith('connection-2', { signal: expect.any(AbortSignal) });
    } finally {
      generation.abort(); await running; await supervisor.dispose(); vi.useRealTimers();
    }
  });

  it('pushes shared pairing creation and expiry to provider reconciliation and stays idle between them', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const generation = new AbortController();
    const pairing = createConversationPairingManager({ generationId: 'pairing-wake', now: () => Date.now(),
      randomBytes: () => Uint8Array.from([0, 0, 0, 0, 1]), createId: kind => `${kind}-wake` });
    const emit = vi.fn(async () => ({ status: 'admitted', sequence: 1, subscriberCount: 0 }));
    const context = backgroundContext(generation.signal, async () => ({ rows: [], changeCursor: 1 }));
    const supervisor = createIngressSupervisor({ pairing });
    const running = supervisor.run({ ...context, services: { ...context.services,
      events: { ...context.services.events, plugin: { emit } },
    } as unknown as PluginServices });
    try {
      await vi.advanceTimersByTimeAsync(0);
      const endpoint = { kind: 'shared', audience: 'shared', id: 'proof-channel' } as const;
      const challenge = pairing.createChallenge({ connectionId: 'connection-1',
        expectedConnectionAuthorityEpoch: 1, pairingRequestId: 'shared-wake', executionOrigin: { serverIdentityId: 'server-1', machineId: 'machine-1', pluginId: 'provider.test' },
        destinationLabel: 'Proof', endpoint, proofEndpoint: endpoint,
        target: { kind: 'session', sessionId: 'session-1', policy: { deliveryMode: 'repliesOnly', permissionCeiling: 'read-only',
          approvals: { kind: 'off' }, newSession: { kind: 'off' } } } });
      await vi.advanceTimersByTimeAsync(0);
      expect(emit).toHaveBeenCalledExactlyOnceWith('connections-invalidated-v1', {}, { signal: expect.any(AbortSignal) });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(emit).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(challenge.expiresAt - Date.now());
      expect(pairing.requiresFullSharedMessageContent('connection-1')).toBe(false);
      expect(emit).toHaveBeenCalledTimes(2);
    } finally {
      generation.abort();
      await running;
      await supervisor.dispose();
      pairing.dispose();
      vi.useRealTimers();
    }
  });

  it.each(['due-work', 'connection-discovery', 'poll'] as const)(
    'settles collection_update_required from %s without reads or writes on later wakes', async boundary => {
      vi.useFakeTimers();
      const generation = new AbortController();
      const listeners: CollectionListener[] = [];
      const logger = { warn: vi.fn() };
      let outdated = true;
      const refusal = new PluginError({ code: 'collection_update_required', retryable: false,
        message: 'private transport detail must not be exposed' });
      const get = vi.fn(async () => { if (outdated && boundary === 'poll') throw refusal; return null; });
      const query = vi.fn(async (request: Readonly<{ prefix?: readonly unknown[] }>) => {
        const kind = request.prefix?.[0];
        if (outdated && ((boundary === 'due-work' && kind === 'ingress-obligation')
          || (boundary === 'connection-discovery' && kind === 'connection'))) throw refusal;
        return { rows: kind === 'connection' ? connectionRows(1) : [], changeCursor: 1 };
      });
      const write = vi.fn();
      const context = backgroundContext(generation.signal, undefined, logger);
      const services = { ...context.services, storage: { account: { collection: () => ({
        get, query, put: write, delete: write, batch: write, forget: write,
        watch: (_request: unknown, notify: CollectionListener) => { listeners.push(notify); return { dispose() {} }; },
      }) } }, events: { ...context.services.events, plugin: { emit: async () => ({ status: 'admitted', sequence: 1, subscriberCount: 0 }) } } } as unknown as PluginServices;
      const supervisor = createIngressSupervisor();
      const running = supervisor.run({ ...context, services });
      try {
        await vi.advanceTimersByTimeAsync(0);
        const reads = get.mock.calls.length + query.mock.calls.length;
        // Neither ordinary row hints nor elapsed retry deadlines make this
        // generation's compiled Collection contract current.
        outdated = false;
        for (let pass = 0; pass < 100; pass += 1) {
          for (const notify of listeners) notify({ kind: 'changed', changeCursor: 2 });
          await vi.advanceTimersByTimeAsync(1_000);
        }
        expect(get.mock.calls.length + query.mock.calls.length).toBe(reads);
        expect(write).not.toHaveBeenCalled();
        expect(logger.warn.mock.calls).toEqual([['[Channels] Account Collection requires an update', {
          kind: 'updateRequired', code: 'collection_update_required', collectionId: 'channel-state',
          retryable: false, recovery: 'updateHappierOnThisMachine',
        }]]);
        await running;
        await supervisor.run({ ...context, services });
        expect(get.mock.calls.length + query.mock.calls.length).toBe(reads);
        // An updated activation owns fresh Collection admission.
        const replacement = createIngressSupervisor();
        const replacementRun = replacement.run({ ...context, services });
        await vi.advanceTimersByTimeAsync(0);
        expect(get.mock.calls.length + query.mock.calls.length).toBeGreaterThan(reads);
        generation.abort();
        await replacementRun;
        await replacement.dispose();
      } finally {
        generation.abort(); await running; await supervisor.dispose(); vi.useRealTimers();
      }
    },
  );

  it.each([false, true])('backs off thrown poll failures and recovers without periodic reads (typed retryable: %s)', async typed => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const generation = new AbortController();
    let invalidateBinding: (() => void) | undefined;
    const pollTimes: number[] = [];
    let failing = true;
    let bindingRevision = 1;
    // Fault the Account transport, keeping the real poll eligibility, due-work,
    // retention, classification and supervisor scheduling owners in the path.
    const get = async () => {
      pollTimes.push(Date.now());
      if (failing) throw typed
        ? new PluginError({ code: 'collection_transport_unavailable', message: 'private boundary detail', retryable: true })
        : new Error('private boundary detail');
      return null;
    };
    const context = backgroundContext(generation.signal);
    const supervisor = createIngressSupervisor();
    const running = supervisor.run({ ...context, services: { ...context.services,
      storage: { account: { collection: () => ({ get,
        query: async (request: PollTestSelection) => ({
          rows: request.prefix?.[0] === 'connection' ? connectionRows(1)
            : matchesCollectionKey(request, ['connection-1', 'binding']) ? [{ rowId: 'binding-1', revision: bindingRevision,
              value: { id: 'binding-1', 'record-kind': 'binding', 'connection-id': 'connection-1' } }] : [], changeCursor: bindingRevision,
        }),
        watch: (request: PollTestSelection, notify: CollectionListener) => {
          if (matchesCollectionKey(request, ['connection-1', 'binding'])) invalidateBinding = () => notify({ kind: 'changed', changeCursor: bindingRevision });
          return { dispose() {} };
        },
      }) } },
      events: { ...context.services.events, plugin: { emit: async () => ({ status: 'admitted', sequence: 1, subscriberCount: 0 }) } },
    } as unknown as PluginServices });
    try {
      await vi.advanceTimersByTimeAsync(7_000);
      expect(pollTimes).toEqual([0, 1_000, 3_000, 7_000]);
      failing = false;
      await vi.advanceTimersByTimeAsync(8_000);
      expect(pollTimes).toEqual([0, 1_000, 3_000, 7_000, 15_000]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(pollTimes).toHaveLength(5);
      // Changed binding input starts a fresh admission/recovery sequence.
      failing = true;
      bindingRevision += 1;
      invalidateBinding?.();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(pollTimes.slice(5)).toEqual([75_000, 76_000, 78_000]);
    } finally {
      generation.abort(); await running; await supervisor.dispose(); vi.useRealTimers();
    }
  });

  it.each([
    { kind: 'binding', parked: true },
    { kind: 'checkpoint', parked: true },
    { kind: 'checkpoint', parked: false },
  ] as const)('skips covered $kind hints and consumes a newer full hint immediately (parked: $parked)', async ({ kind, parked }) => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const generation = new AbortController();
    let notify: CollectionListener | undefined;
    let revision = 1;
    let changeCursor = 10;
    const query = vi.fn(async (request: PollTestSelection) => ({
      rows: request.prefix?.[0] === 'connection' ? connectionRows(1)
        : matchesCollectionKey(request, ['connection-1', kind]) ? [{ rowId: `${kind}-1`, revision,
          value: { id: `${kind}-1`, 'record-kind': kind, 'connection-id': 'connection-1' } }] : [],
      changeCursor,
    }));
    const inputReads = () => query.mock.calls.filter(([request]) => request.prefix?.[0] === 'connection-1'
      || request.prefixes?.some(prefix => prefix[0] === 'connection-1')).length;
    const selections: PollTestSelection[] = [];
    const runPoll = vi.fn<NonNullable<IngressSupervisorOptions['runPoll']>>()
      .mockResolvedValue({ kind: 'ineligible' });
    if (parked) runPoll.mockRejectedValueOnce(new PluginError({ code: 'plugin_collection_invalid_value',
      message: 'Poll input requires repair', retryable: false }));
    else runPoll.mockResolvedValueOnce({ kind: 'retry', retryAfterMs: 60_000 });
    const context = backgroundContext(generation.signal);
    const supervisor = createIngressSupervisor({ runPoll, runDueWork: async () => 0 });
    const running = supervisor.run({ ...context, services: { ...context.services,
      storage: { account: { collection: () => ({
        query,
        watch: (request: PollTestSelection, listener: NonNullable<typeof notify>) => {
          if (matchesCollectionKey(request, ['connection-1', kind])) notify = listener;
          if (matchesCollectionKey(request, ['connection-1', 'binding'])
            || matchesCollectionKey(request, ['connection-1', 'checkpoint'])) selections.push(request);
          return { dispose() {} };
        },
      }) } },
    } as unknown as PluginServices });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(runPoll).toHaveBeenCalledTimes(1);
      expect(notify).toBeDefined();
      const startupReads = inputReads();
      expect.soft(selections).toHaveLength(1);
      expect.soft(selections.some(selection => matchesCollectionKey(selection, ['connection-1', 'ingress-obligation']))).toBe(false);
      expect.soft(startupReads).toBe(1);
      for (const coveredCursor of [8, 9, 10]) {
        notify?.({ kind: 'changed', changeCursor: coveredCursor });
        await vi.advanceTimersByTimeAsync(1_000);
      }

      expect.soft(inputReads()).toBe(startupReads);
      expect(runPoll).toHaveBeenCalledTimes(1);
      const beforeRepair = inputReads();
      revision += 1;
      changeCursor += 1;
      // The Collection SDK exposes a full invalidation as a content-free changed notice.
      notify?.({ kind: 'changed', changeCursor });
      await vi.advanceTimersByTimeAsync(0);
      expect(inputReads()).toBe(beforeRepair + 1);
      expect(runPoll).toHaveBeenCalledTimes(parked ? 2 : 1);

      changeCursor = 2;
      revision += 1;
      notify?.({ kind: 'reset', changeCursor });
      await vi.advanceTimersByTimeAsync(0);
      expect(inputReads()).toBe(beforeRepair + 2);
    } finally {
      generation.abort();
      await running;
      await supervisor.dispose();
      vi.useRealTimers();
    }
  });

  it('parks a permanent poll failure for a settled minute and recovers on a Collection change with attributable logs', async () => {
    vi.useFakeTimers();
    const generation = new AbortController();
    let invalidateCheckpoint: (() => void) | undefined;
    let failing = true;
    let checkpointRevision = 1;
    const get = vi.fn(async () => {
      if (failing) throw new PluginError({ code: 'plugin_collection_invalid_value',
        message: 'private payload must never be logged', retryable: false });
      return null;
    });
    const logger = { warn: vi.fn() };
    const context = backgroundContext(generation.signal, undefined, logger);
    const collection = {
      get,
      query: async (request: PollTestSelection) => ({
        rows: request.prefix?.[0] === 'connection' ? connectionRows(1)
          : matchesCollectionKey(request, ['connection-1', 'checkpoint']) ? [{ rowId: 'checkpoint-1', revision: checkpointRevision,
            value: { id: 'checkpoint-1', 'record-kind': 'checkpoint', 'connection-id': 'connection-1' } }] : [], changeCursor: checkpointRevision,
      }),
      watch: (request: PollTestSelection, notify: CollectionListener) => {
        if (matchesCollectionKey(request, ['connection-1', 'checkpoint'])) invalidateCheckpoint = () => notify({ kind: 'changed', changeCursor: checkpointRevision });
        return { dispose() {} };
      },
    };
    const supervisor = createIngressSupervisor();
    const run = supervisor.run({ ...context, services: { ...context.services,
      storage: { account: { collection: () => collection } },
      events: { ...context.services.events, plugin: { emit: async () => ({ status: 'admitted', sequence: 1, subscriberCount: 0 }) } },
    } as unknown as PluginServices });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(get).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(get).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledExactlyOnceWith('[Channels] ingress supervisor work failed', {
        boundary: 'poll', code: 'plugin_collection_invalid_value', retryable: false,
        connectionId: 'connection-1', collectionId: 'channel-state',
      });
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('private payload');
      // A typed checkpoint repair releases the parked poll without rediscovering connections.
      failing = false;
      checkpointRevision += 1;
      invalidateCheckpoint?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(get.mock.calls.length).toBeGreaterThan(1);
    } finally {
      generation.abort(); await run; await supervisor.dispose(); vi.useRealTimers();
    }
  });

  it.each([0, 1])('performs no idle periodic reads with %i enabled socket connections and wakes on collection invalidation', async (count) => {
    vi.useFakeTimers();
    const generation = new AbortController();
    const listeners: CollectionListener[] = [];
    const value = createCurrentConversationConnectionFixture({
      connectionId: 'connection-1',
      transport: { kind: 'socket' },
      replayContinuity: 'sessionBound',
      authority: {
        providerPluginId: 'example.channel.provider',
        providerContributionSelection: { contributionId: 'test-provider' },
        providerSetupInput: {},
        credentialRef: null,
        transportOrigin: {
          serverIdentityId: 'srv_account_one',
          materializationRef: {
            pluginId: 'example.channel.provider', machineId: 'machine-1', materializationId: 'provider-1',
          },
        },
        providerConnectionKey: 'provider-connection-1',
        providerConfig: {},
        routingIdentityKey: 'a'.repeat(43),
        integrationPrincipal: { id: 'principal-1' },
        authorityEpoch: 1,
      },
    });
    const row = { rowId: value.id, revision: 1, value };
    const query = vi.fn(async (request: Readonly<{ prefix?: readonly unknown[] }>) => ({
      rows: request.prefix?.[0] === 'connection' && count === 1 ? [row] : [], changeCursor: 1,
    }));
    const dispose = vi.fn();
    const emit = vi.fn(async () => ({ status: 'admitted', sequence: 1, subscriberCount: 0 }));
    const context = backgroundContext(generation.signal);
    const collection = {
      query,
      get: vi.fn(async (id: string) => count === 1 && id === row.rowId ? row : null),
      watch: (_request: unknown, listener: CollectionListener) => {
        listeners.push(listener);
        return { dispose };
      },
    };
    const supervisor = createIngressSupervisor();
    const run = supervisor.run({
      ...context,
      services: {
        ...context.services,
        storage: { account: { collection: () => collection } },
        events: { ...context.services.events, plugin: { emit } },
      } as unknown as PluginServices,
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      const initialReads = query.mock.calls.length;
      const initialGets = collection.get.mock.calls.length;
      expect(initialReads).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(60_000);
      console.info('FIX-WAKE ingress measurement', {
        enabledSocketConnections: count,
        startupQueries: initialReads,
        startupGets: initialGets,
        queriesPerMinute: query.mock.calls.length - initialReads,
        getsPerMinute: collection.get.mock.calls.length - initialGets,
      });
      expect(query).toHaveBeenCalledTimes(initialReads);
      expect(collection.get).toHaveBeenCalledTimes(initialGets);
      expect(listeners.length).toBeGreaterThan(0);
      for (const notify of listeners) notify({ kind: 'changed', changeCursor: 2 });
      await vi.advanceTimersByTimeAsync(0);
      expect(query.mock.calls.length).toBeGreaterThan(initialReads);
      expect(emit).toHaveBeenCalledWith('connections-invalidated-v1', {}, { signal: expect.any(AbortSignal) });
    } finally {
      generation.abort();
      await run;
      await supervisor.dispose();
      vi.useRealTimers();
    }
    expect(dispose).toHaveBeenCalled();
  });

  it('preserves connection invalidation while an ineligible poll read is still outstanding', async () => {
    vi.useFakeTimers();
    const generation = new AbortController();
    const listeners: CollectionListener[] = [];
    const value = createCurrentConversationConnectionFixture({
      connectionId: 'connection-1', transport: { kind: 'socket' }, replayContinuity: 'sessionBound',
      authority: {
        providerPluginId: 'example.channel.provider',
        providerContributionSelection: { contributionId: 'test-provider' },
        providerSetupInput: {}, credentialRef: null,
        transportOrigin: { serverIdentityId: 'srv_account_one', materializationRef: {
          pluginId: 'example.channel.provider', machineId: 'machine-1', materializationId: 'provider-1',
        } },
        providerConnectionKey: 'provider-connection-1', providerConfig: {},
        routingIdentityKey: 'a'.repeat(43), integrationPrincipal: { id: 'principal-1' }, authorityEpoch: 1,
      },
    });
    let row = { rowId: value.id, revision: 1, value };
    let release: (() => void) | undefined;
    const heldRead = new Promise<void>(resolve => { release = resolve; });
    let readReleased = false;
    let releaseDeadlineQuery: (() => void) | undefined;
    const heldDeadlineQuery = new Promise<void>(resolve => { releaseDeadlineQuery = resolve; });
    let deadlineQueries = 0;
    const get = vi.fn(async () => {
      if (get.mock.calls.length === 1) await heldRead;
      return row;
    });
    const collection = {
      get,
      async query(request: Readonly<{ index?: string; prefix?: readonly unknown[]; range?: Readonly<{ upper?: unknown }> }>) {
        if (request.index === 'by-ingress-due' && request.range?.upper === undefined) {
          deadlineQueries += 1;
          if (deadlineQueries === 2) await heldDeadlineQuery;
          if (deadlineQueries > 2 && !readReleased) {
            // End the incorrect busy loop only after observing its forbidden
            // work, so the cost assertion below can deliver a finite RED.
            generation.abort(new Error('Deadline work repeated while the predecessor poll was still held.'));
          }
        }
        return { rows: request.prefix?.[0] === 'connection' ? [row] : [], changeCursor: 1 };
      },
      watch: (_request: unknown, notify: CollectionListener) => { listeners.push(notify); return { dispose() {} }; },
    };
    const context = backgroundContext(generation.signal);
    const supervisor = createIngressSupervisor();
    const running = supervisor.run({ ...context, services: {
      ...context.services, storage: { account: { collection: () => collection } },
      events: { ...context.services.events, plugin: { emit: async () => ({ status: 'admitted', sequence: 1, subscriberCount: 0 }) } },
    } as unknown as PluginServices });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(get).toHaveBeenCalledTimes(1);
      row = { ...row, revision: row.revision + 1 };
      for (const notify of listeners) notify({ kind: 'changed', changeCursor: 2 });
      await vi.advanceTimersByTimeAsync(0);
      expect(get).toHaveBeenCalledTimes(1);
      releaseDeadlineQuery?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(deadlineQueries).toBe(2);
      expect(get).toHaveBeenCalledTimes(1);
      readReleased = true;
      release?.();
      await vi.advanceTimersByTimeAsync(0);
      // The invalidation must be consumed after the older in-flight read has
      // settled, not overwritten by that read's ineligible outcome.
      expect(get).toHaveBeenCalledTimes(2);
    } finally {
      readReleased = true;
      releaseDeadlineQuery?.(); release?.(); generation.abort(); await running; await supervisor.dispose(); vi.useRealTimers();
    }
  });

  it('recovers an unavailable earliest-due query at the existing recovery deadline', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const generation = new AbortController();
    const deadlineReads: number[] = [];
    const collection = {
      watch: () => ({ dispose() {} }),
      async query(request: Readonly<{ index: string; prefix?: readonly unknown[]; range?: Readonly<{ upper?: number }> }>) {
        if (request.index === 'by-ingress-due' && request.range?.upper === undefined) {
          deadlineReads.push(Date.now());
          if (deadlineReads.length === 1) throw new Error('Unavailable storage boundary.');
        }
        return { rows: request.prefix?.[0] === 'connection' ? connectionRows(1) : [], changeCursor: 1 };
      },
    };
    const supervisor = createIngressSupervisor({ runPoll: async () => ({ kind: 'ineligible' }) });
    const context = backgroundContext(generation.signal);
    const running = supervisor.run({
      ...context,
      services: { ...context.services, storage: { account: { collection: () => collection } } } as unknown as PluginServices,
    });
    const outcome = running.then(() => undefined, error => error);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(deadlineReads).toEqual([0]);
      await vi.advanceTimersByTimeAsync(999);
      expect(deadlineReads).toEqual([0]);
      await vi.advanceTimersByTimeAsync(1);
      expect(deadlineReads).toEqual([0, 1_000]);
      generation.abort();
      expect(await outcome).toBeUndefined();
    } finally {
      generation.abort(); await outcome; await supervisor.dispose(); vi.useRealTimers();
    }
  });

  it('fires the poll retry at its deadline without an intervening periodic tick', async () => {
    let now = 1_000_000;
    const generation = new AbortController();
    const callTimes: number[] = [];
    const calls: string[] = [];
    const runDueWork = vi.fn(async (input: Readonly<{ now: number; limit: number }>) => {
      calls.push('due');
      expect(input).toMatchObject({ now, limit: PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 });
      return 0;
    });
    const runPoll = vi.fn(async (input: Readonly<{ connectionId: string; waitMs: number }>) => {
      calls.push('poll');
      callTimes.push(now);
      expect(input).toEqual({ connectionId: 'connection-1', waitMs: MAX_CONVERSATION_RECEIVE_WAIT_MS });
      if (callTimes.length === 1) return { kind: 'retry' as const, retryAfterMs: 2_000 };
      generation.abort(new Error('test complete'));
      return { kind: 'ineligible' as const };
    });
    const supervisor = createIngressSupervisor({
      runDueWork,
      reconciliationIntervalMs: 1_000,
      runPoll,
      clock: {
        now: () => now,
        async sleep(delayMs) { now += delayMs; },
      },
    });

    await supervisor.run(backgroundContext(generation.signal));

    expect(callTimes).toEqual([1_000_000, 1_002_000]);
    expect(calls.filter(call => call === 'poll')).toEqual(['poll', 'poll']);
    await supervisor.dispose();
  });

  it('retires one generation before admitting a replacement and refuses duplicate or disposed runs', async () => {
    const first = new AbortController();
    const replacement = new AbortController();
    let calls = 0;
    const runPoll = vi.fn(async (_input: unknown, context: BackgroundServiceContext) => {
      calls += 1;
      if (calls === 1) {
        await new Promise<void>((_resolve, reject) => {
          const abort = () => reject(context.signal.reason);
          context.signal.addEventListener('abort', abort, { once: true });
        });
      }
      replacement.abort(new Error('replacement complete'));
      return { kind: 'ineligible' as const };
    });
    const supervisor = createIngressSupervisor({
      runPoll,
      runDueWork: async () => 0,
    });
    const firstContext = backgroundContext(first.signal);
    const firstRun = supervisor.run(firstContext);
    await vi.waitFor(() => expect(runPoll).toHaveBeenCalledTimes(1));

    await expect(supervisor.run(firstContext)).rejects.toThrow('already running');
    first.abort(new Error('first generation retired'));
    await firstRun;
    await supervisor.run(backgroundContext(replacement.signal));
    expect(runPoll).toHaveBeenCalledTimes(2);

    await supervisor.dispose();
    await expect(supervisor.run(backgroundContext(new AbortController().signal)))
      .rejects.toThrow('disposed');
  });

  it('redrives a transient Account discovery failure on the next bounded wake', async () => {
    let now = 2_000_000;
    let queryCalls = 0;
    const generation = new AbortController();
    const context = backgroundContext(generation.signal, async () => {
      queryCalls += 1;
      if (queryCalls === 1) throw new Error('temporary Account storage failure');
      return {
        rows: [{
          rowId: 'connection-1',
          revision: 1,
          value: {
            id: 'connection-1',
            'record-kind': 'connection',
            'connection-id': 'connection-1',
          },
        }],
        changeCursor: 1,
      };
    });
    const runPoll = vi.fn(async () => {
      generation.abort(new Error('test complete'));
      return { kind: 'ineligible' as const };
    });
    const supervisor = createIngressSupervisor({
      runDueWork: async () => 0,
      reconciliationIntervalMs: 1_000,
      runPoll,
      clock: {
        now: () => now,
        async sleep(delayMs) { now += delayMs; },
      },
    });

    await expect(supervisor.run(context)).resolves.toBeUndefined();

    expect(queryCalls).toBe(3); // Two discovery attempts, then one poll-input snapshot.
    expect(runPoll).toHaveBeenCalledTimes(1);
    expect(now).toBe(2_001_000);
    await supervisor.dispose();
  });

  it('logs redacted non-abort worker failures and keeps abort silent', async () => {
    let now = 3_000_000;
    let queryCalls = 0;
    let dueWorkCalls = 0;
    let pollCalls = 0;
    const generation = new AbortController();
    const logger = { warn: vi.fn() };
    const context = backgroundContext(generation.signal, async () => {
      queryCalls += 1;
      if (queryCalls === 1) throw new Error('secret Account discovery detail');
      return {
        rows: [{
          rowId: 'connection-1',
          revision: 1,
          value: {
            id: 'connection-1',
            'record-kind': 'connection',
            'connection-id': 'connection-1',
          },
        }],
        changeCursor: 1,
      };
    }, logger);
    const supervisor = createIngressSupervisor({
      runDueWork: async () => {
        dueWorkCalls += 1;
        if (dueWorkCalls === 1) throw new Error('secret due-work detail');
        return 0;
      },
      reconciliationIntervalMs: 1_000,
      runPoll: async () => {
        pollCalls += 1;
        if (pollCalls === 1) throw new Error('secret provider poll detail');
        generation.abort(new Error('test complete'));
        throw new Error('secret abort detail');
      },
      clock: {
        now: () => now,
        async sleep(delayMs) { now += delayMs; },
      },
    });

    await supervisor.run(context);

    expect(now).toBe(3_002_000);
    expect(logger.warn).toHaveBeenCalledTimes(3);
    expect(logger.warn.mock.calls).toEqual(expect.arrayContaining([
      ['[Channels] ingress supervisor work failed', { boundary: 'connection-discovery' }],
      ['[Channels] ingress supervisor work failed', { boundary: 'due-work' }],
      ['[Channels] ingress supervisor work failed', {
        boundary: 'poll', connectionId: 'connection-1', collectionId: 'channel-state',
      }],
    ]));
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret');
    await supervisor.dispose();
  });

  it('treats an Account that has not released the Channels collection as inactive without warning', async () => {
    let now = 4_000_000;
    let queryCalls = 0;
    let dueWorkCalls = 0;
    const generation = new AbortController();
    const logger = { warn: vi.fn() };
    const refusal = (): PluginError => new PluginError({
      code: 'collection_unavailable',
      message: 'secret Account Collection rejection detail',
      retryable: false,
    });
    const context = backgroundContext(generation.signal, async () => {
      queryCalls += 1;
      if (queryCalls === 1) throw refusal();
      return {
        rows: [{
          rowId: 'connection-1',
          revision: 1,
          value: {
            id: 'connection-1',
            'record-kind': 'connection',
            'connection-id': 'connection-1',
          },
        }],
        changeCursor: 1,
      };
    }, logger);
    const supervisor = createIngressSupervisor({
      runDueWork: async () => {
        dueWorkCalls += 1;
        if (dueWorkCalls === 1) throw refusal();
        return 0;
      },
      reconciliationIntervalMs: 1_000,
      runPoll: async () => {
        if (dueWorkCalls === 1) return { kind: 'retry' as const, retryAfterMs: 1_000 };
        generation.abort(new Error('test complete'));
        return { kind: 'ineligible' as const };
      },
      clock: {
        now: () => now,
        async sleep(delayMs) { now += delayMs; },
      },
    });

    await supervisor.run(context);

    expect(logger.warn).not.toHaveBeenCalled();
    expect(dueWorkCalls).toBe(2);
    expect(queryCalls).toBe(4); // Refusal, successful census, poll inputs, and next-due selection.
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret');
    await supervisor.dispose();
  });

  it('starts every current connection poll on the same wake instead of serializing behind a slow provider', async () => {
    const generation = new AbortController();
    const started: string[] = [];
    let releaseSlowPoll: (() => void) | undefined;
    const slowPoll = new Promise<void>((resolve) => { releaseSlowPoll = resolve; });
    const runPoll = vi.fn(async (input: Readonly<{ connectionId: string; waitMs: number }>) => {
      started.push(input.connectionId);
      if (input.connectionId === 'connection-1') await slowPoll;
      return { kind: 'ineligible' as const };
    });
    const supervisor = createIngressSupervisor({
      runDueWork: async () => 0,
      runPoll,
      reconciliationIntervalMs: 1_000,
    });

    const run = supervisor.run(backgroundContext(
      generation.signal,
      async () => ({ rows: connectionRows(3), changeCursor: 1 }),
    ));
    // One long-polling provider must not hold other connections behind it.
    await vi.waitFor(() => expect(started).toEqual([
      'connection-1',
      'connection-2',
      'connection-3',
    ]));

    releaseSlowPoll?.();
    generation.abort(new Error('test complete'));
    await run;
    await supervisor.dispose();
  });

  it('keeps one in-flight poll per connection while due work keeps progressing', async () => {
    const generation = new AbortController();
    const polls: string[] = [];
    let dueWorkCalls = 0;
    let releaseSlowPoll: (() => void) | undefined;
    const slowPoll = new Promise<void>((resolve) => { releaseSlowPoll = resolve; });
    const supervisor = createIngressSupervisor({
      runDueWork: async () => { dueWorkCalls += 1; return 0; },
      runPoll: async (input) => {
        polls.push(input.connectionId);
        if (input.connectionId === 'connection-1') await slowPoll;
        return { kind: 'retry' as const, retryAfterMs: 20 };
      },
      reconciliationIntervalMs: 20,
    });

    const run = supervisor.run(backgroundContext(
      generation.signal,
      async () => ({ rows: connectionRows(2), changeCursor: 1 }),
    ));
    await vi.waitFor(() => {
      expect(polls.filter((id) => id === 'connection-2').length).toBeGreaterThanOrEqual(3);
      expect(dueWorkCalls).toBeGreaterThanOrEqual(3);
    });
    // Per-connection order is preserved by admitting at most one outstanding
    // poll for each connection key, not by serializing the whole sweep.
    expect(polls.filter((id) => id === 'connection-1')).toEqual(['connection-1']);

    releaseSlowPoll?.();
    generation.abort(new Error('test complete'));
    await run;
    await supervisor.dispose();
  });

  it('decouples the provider long-poll wait from the one-second reconciliation cadence', async () => {
    const generation = new AbortController();
    let observedWaitMs: number | undefined;
    const supervisor = createIngressSupervisor({
      runDueWork: async () => 0,
      runPoll: async (input, context) => {
        observedWaitMs = input.waitMs;
        generation.abort(new Error('wait observed'));
        expect(context.signal.aborted).toBe(true);
        return { kind: 'ineligible' as const };
      },
      reconciliationIntervalMs: 1_000,
    });

    await supervisor.run(backgroundContext(generation.signal));

    expect(observedWaitMs).toBe(MAX_CONVERSATION_RECEIVE_WAIT_MS);
    await supervisor.dispose();
  });

  it('keeps polling a connection whose poll fails before its first suspension point', async () => {
    let now = 5_000_000;
    const generation = new AbortController();
    let pollCalls = 0;
    let wakes = 0;
    const supervisor = createIngressSupervisor({
      runDueWork: async () => {
        wakes += 1;
        if (wakes > 5) generation.abort(new Error('test complete'));
        return 0;
      },
      // A provider adapter that throws before returning its promise settles
      // the poll inside the same synchronous turn that started it.
      runPoll: (() => {
        pollCalls += 1;
        if (pollCalls === 1) throw new Error('synchronous provider failure');
        generation.abort(new Error('test complete'));
        return Promise.resolve({ kind: 'ineligible' as const });
      }) as IngressSupervisorOptions['runPoll'],
      reconciliationIntervalMs: 1_000,
      clock: {
        now: () => now,
        async sleep(delayMs) { now += delayMs; },
      },
    });

    await supervisor.run(backgroundContext(generation.signal));

    expect(pollCalls).toBeGreaterThanOrEqual(2);
    await supervisor.dispose();
  });

  it('retires a generation only after the polls it started have settled', async () => {
    const generation = new AbortController();
    let settled = false;
    let releaseSlowPoll: (() => void) | undefined;
    const slowPoll = new Promise<void>((resolve) => { releaseSlowPoll = resolve; });
    let pollStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => { pollStarted = resolve; });
    const supervisor = createIngressSupervisor({
      runDueWork: async () => 0,
      runPoll: async () => {
        pollStarted?.();
        await slowPoll;
        settled = true;
        return { kind: 'ineligible' as const };
      },
      reconciliationIntervalMs: 1_000,
    });

    const run = supervisor.run(backgroundContext(generation.signal));
    await started;
    generation.abort(new Error('test complete'));
    let resolvedEarly = false;
    void run.then(() => { resolvedEarly = !settled; });
    await new Promise<void>((resolve) => { globalThis.setTimeout(resolve, 20); });
    // Provider I/O this generation started is still its own: retiring while a
    // poll is outstanding would let a replacement generation poll the same
    // connection concurrently.
    expect(resolvedEarly).toBe(false);

    releaseSlowPoll?.();
    await run;
    expect(settled).toBe(true);
    await supervisor.dispose();
  });

  it.each([
    { notice: 'exact row', changed: false },
    { notice: 'reset', changed: false },
    { notice: 'exact row', changed: true },
  ] as const)('schedules the next empty poll after $notice rediscovery (connection changed: $changed)', async ({ notice, changed }) => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const generation = new AbortController();
    const [initial] = connectionRows(1);
    if (initial === undefined) throw new Error('Expected the connection row.');
    let row = initial;
    let notify: CollectionListener | undefined;
    const get = vi.fn(async () => row);
    const discover = vi.fn(() => [row]);
    const base = backgroundContext(generation.signal);
    const context = { ...base, services: { ...base.services,
      storage: { account: { collection: () => ({
        get,
        query: async (request: PollTestSelection) => ({
          rows: request.prefix?.[0] === 'connection' ? discover() : [], changeCursor: row.revision,
        }),
        watch: (selection: PollTestSelection, listener: CollectionListener) => {
          if (selection.prefix?.[0] === 'connection') notify = listener;
          return { dispose() {} };
        },
      }) } },
    } as unknown as PluginServices };
    let releasePoll = () => {};
    const held = new Promise<void>(resolve => { releasePoll = resolve; });
    const runPoll = vi.fn<NonNullable<IngressSupervisorOptions['runPoll']>>()
      .mockImplementationOnce(async ({ connectionId }) => {
        await held;
        return { kind: 'committed', connectionId, revision: initial.revision, authorityEpoch: 1, emptyPoll: true };
      })
      .mockResolvedValue({ kind: 'ineligible' });
    const pollIntervalMs = 1_000;
    const supervisor = createIngressSupervisor({ runPoll, runDueWork: async () => 0, reconciliationIntervalMs: pollIntervalMs });
    const running = supervisor.run(context);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(runPoll).toHaveBeenCalledOnce();
      if (notify === undefined) throw new Error('Expected a connection watch.');
      if (changed) row = { ...initial, revision: initial.revision + 1 };
      notify(notice === 'reset'
        ? { kind: 'reset', changeCursor: 2 }
        : { kind: 'changed', changeCursor: 2, rowIds: [initial.rowId] });
      await vi.advanceTimersByTimeAsync(0);
      if (notice === 'reset') expect(discover).toHaveBeenCalledTimes(2);
      else expect(get).toHaveBeenCalledExactlyOnceWith(initial.rowId, expect.any(Object));
      expect(runPoll).toHaveBeenCalledOnce();

      releasePoll();
      await vi.advanceTimersByTimeAsync(0);
      expect(runPoll).toHaveBeenCalledTimes(changed ? 2 : 1);
      if (!changed) {
        await vi.advanceTimersByTimeAsync(pollIntervalMs - 1);
        expect(runPoll).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(1);
        expect(runPoll).toHaveBeenCalledTimes(2);
      }
    } finally {
      releasePoll();
      generation.abort();
      await running;
      await supervisor.dispose();
      vi.useRealTimers();
    }
  });

  it('does not wake due-work after empty long-poll timeouts', async () => {
    let now = 5_000_000;
    const generation = new AbortController();
    let dueWorkCalls = 0;
    let pollCalls = 0;
    const supervisor = createIngressSupervisor({
      runDueWork: async () => {
        dueWorkCalls += 1;
        return 0;
      },
      runPoll: async () => {
        pollCalls += 1;
        if (pollCalls >= 3) generation.abort(new Error('test complete'));
        return {
          kind: 'committed' as const,
          connectionId: 'connection-1',
          revision: 1,
          authorityEpoch: 1,
          emptyPoll: true as const,
        };
      },
      reconciliationIntervalMs: 1_000,
      clock: {
        now: () => now,
        async sleep(delayMs) { now += delayMs; },
      },
    });

    await supervisor.run(backgroundContext(generation.signal));

    // Only the initial startup due-work pass runs; 3 empty long-poll timeouts trigger 0 extra due-work passes.
    expect(pollCalls).toBe(3);
    expect(dueWorkCalls).toBe(1);
    await supervisor.dispose();
  });
});
