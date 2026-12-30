import { describe, expect, it, vi } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import type { ConnectedAccountBindingEvent } from '@happier-dev/plugin-sdk/connected-accounts';
import type { PluginWebSocketConnection } from '@happier-dev/plugin-sdk/http';
import { CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1, ConversationProviderConnectionReconciliationSnapshotV1Schema,
  ConversationProviderObservationIngestInputV1Schema, ConversationTransportFactReportInputV1Schema } from '@happier-dev/channels-protocol/v1';
import { createSlackSocketSupervisor } from './slackSocketSupervisor.js';
import { SLACK_SOCKET_BACKGROUND_SERVICE_ID, SLACK_SOCKET_WORKER_ATTEMPT_ACTION_ID } from './slackPluginConstants.js';

const credentialRef = { service: { pluginId: 'happier.channel.slack', localId: 'slack-bot' }, accountId: 'slack:T1:U1' };
const snapshot = ConversationProviderConnectionReconciliationSnapshotV1Schema.parse({ v: 1, connectionId: 'connection-1',
  providerConnectionKey: 'slack:team:T1:app:A1', providerConfigVersion: 1,
  providerConfig: { teamId: 'T1', appId: 'A1', botUserId: 'U1', botId: 'B1', label: 'Happier' }, credentialRef,
  authorityEpoch: 7, enabled: true, deletionState: 'none', requiresFullSharedMessageContent: false });

const secondConnection = ConversationProviderConnectionReconciliationSnapshotV1Schema.parse({
  ...snapshot, connectionId: 'connection-2', providerConnectionKey: 'slack:team:T2:app:A2',
  providerConfig: { teamId: 'T2', appId: 'A2', botUserId: 'U2', botId: 'B2', label: 'Second workspace' },
  credentialRef: { ...credentialRef, accountId: 'slack:T2:U2' },
});

function harness(input: Readonly<{
  empty?: boolean; unreadable?: boolean; disconnect?: 'refresh_requested' | 'unexpected'; failFacts?: boolean;
  retryAfterSeconds?: number; secondRetryAfterSeconds?: number; beforeRead?: (connectionId: string) => Promise<void>;
}> = {}) {
  const supervisor = createSlackSocketSupervisor();
  const controller = new AbortController();
  const frames: unknown[] = [{ type: 'hello', connection_info: { app_id: 'A1' } }, {
    type: 'events_api', envelope_id: 'envelope-1', payload: { type: 'event_callback', team_id: 'T1', api_app_id: 'A1', event_id: 'Ev1',
      event: { type: 'message', channel: 'C1', user: 'U2', text: 'hello', ts: '1700000000.000001' } },
  }, ...(input.disconnect ? [{ type: 'disconnect', reason: input.disconnect }] : [])];
  const openSocket = (initialFrames: readonly unknown[]): PluginWebSocketConnection => {
    const queue = [...initialFrames];
    let close!: () => void;
    let closedOnce = false;
    const closed = new Promise<Readonly<{ kind: 'local'; wasClean: true }>>(resolve => { close = () => {
      if (closedOnce) return;
      closedOnce = true;
      socketsClosed += 1;
      resolve({ kind: 'local', wasClean: true });
    }; });
    return { url: 'wss://wss-primary.slack.com/link', protocol: '', closed,
      async send() {},
      async receive(options) {
        options?.signal?.throwIfAborted();
        const frame = queue.shift();
        if (frame) return { kind: 'text', text: JSON.stringify(frame) };
        const value = await closed;
        return { kind: 'closed', close: value };
      },
      close,
      dispose() { close(); },
    };
  };
  const admissions: unknown[] = [];
  const facts: ReturnType<typeof ConversationTransportFactReportInputV1Schema.parse>[] = [];
  const sourceStatuses: unknown[] = [];
  let reads = 0;
  let lists = 0;
  let sourceLists = 0;
  let socketsOpened = 0;
  let socketsClosed = 0;
  const connections = new Map(input.empty ? [] : [[snapshot.connectionId, snapshot]]);
  const unavailable = { list: false, read: input.unreadable ?? false, account: false };
  const retryAfter = new Map<string, number>();
  if (input.retryAfterSeconds !== undefined) retryAfter.set('1', input.retryAfterSeconds);
  if (input.secondRetryAfterSeconds !== undefined) {
    connections.set(secondConnection.connectionId, secondConnection);
    retryAfter.set('2', input.secondRetryAfterSeconds);
  }
  const accountListeners = new Set<(event: ConnectedAccountBindingEvent) => void>();
  let background!: BackgroundServiceContext;
  const execute = vi.fn(async (action: string | Readonly<{ pluginId: string; localId: string }>, value: unknown, options?: Readonly<{ signal?: AbortSignal }>) => {
    if (action === 'automation.event.sources.list') { sourceLists += 1; return { kind: 'page', revision: '1', nextCursor: null, definitions: [{
      automationId: '11111111-1111-4111-8111-111111111111', triggerId: 'slack-trigger', triggerRevision: 1,
      sourceSelectorId: '3f5b6d0e-1c4a-4d2b-9f77-2a0c4e6b8d91',
      eventRef: { pluginId: 'happier.channel.slack', localId: 'automation/channel-message-observed-v1' },
      sourceInstanceId: 'slack:team:T1:app:A1:channel:C1', sourceContractVersion: 1,
      sourceConfig: { v: 1, teamId: 'T1', appId: 'A1', channelId: 'C1' },
      observationTransport: { kind: 'socket', watcherMaterializationRef: { pluginId: 'happier.channel.slack', machineId: 'machine-1', materializationId: 'materialization-1' } },
      filter: null, maximumObservationAgeMs: null,
    }] }; }
    if (action === 'automation.event.source.status.report') { sourceStatuses.push(value); return {}; }
    if (typeof action === 'string') throw new Error('Unexpected host Action.');
    if (action.pluginId === 'happier.channel.slack' && action.localId === SLACK_SOCKET_WORKER_ATTEMPT_ACTION_ID) {
      // The host refuses the attempt before it runs while the connection's saved account is gone.
      if (unavailable.account) throw new PluginError({ code: 'plugin_action_form_connected_account_options_unavailable', message: 'gone' });
      await supervisor.runWorkerAttempt(ConversationProviderConnectionReconciliationSnapshotV1Schema.parse(value), {
        ...background, surface: 'plugin', signal: options?.signal ?? controller.signal,
        contribution: { id: SLACK_SOCKET_WORKER_ATTEMPT_ACTION_ID, qualifiedId: `happier.channel.slack/actions/${SLACK_SOCKET_WORKER_ATTEMPT_ACTION_ID}` },
        caller: { kind: 'plugin', pluginId: 'happier.channel.slack', occurrenceId: 'slack-generation-1',
          sourceCustody: { kind: 'managed', immutableGenerationId: 'slack-generation-1', installSource: 'npm' },
          contribution: background.contribution, originSurface: 'background',
          materialization: { machineId: 'machine-1', materializationId: 'materialization-1', pluginId: 'happier.channel.slack' } },
      });
      return;
    }
    if (action.pluginId !== 'happier.channels') throw new Error('Unexpected plugin Action.');
    if (action.localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionsList) {
      lists += 1;
      if (unavailable.list) throw new Error('Account is unavailable');
      return Object.fromEntries(connections);
    }
    if (action.localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead) {
      reads += 1;
      const { connectionId } = value as { connectionId: string };
      await input.beforeRead?.(connectionId);
      const current = connections.get(connectionId);
      return unavailable.read || !current ? {} : { [connectionId]: current };
    }
    if (action.localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.observationIngest) { admissions.push(ConversationProviderObservationIngestInputV1Schema.parse(value)); return; }
    if (action.localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.transportFactReport) {
      const report = ConversationTransportFactReportInputV1Schema.parse(value);
      if (input.failFacts && report.fact.kind === 'historyGap') throw new Error('Account is unavailable');
      facts.push(report);
      return { kind: 'recorded' };
    }
    throw new Error(`Unexpected Action ${action.localId}`);
  });
  // Host transport, credential materialization and logging are genuine external
  // boundaries. The worker, provider API, classifier and protocol stay real.
  const services = {
    actions: { execute },
    connectedAccounts: { async materialize(_purpose: string, _request: unknown, options: { expectedAccount: { accountId: string } }) {
      const workspace = options.expectedAccount.accountId === secondConnection.credentialRef?.accountId ? '2' : '1';
      return { kind: 'environment', env: { SLACK_BOT_TOKEN: `xoxb-fixture-${workspace}`, SLACK_APP_TOKEN: `xapp-fixture-${workspace}` } };
    },
      watch(_purpose: string, listener: (event: ConnectedAccountBindingEvent) => void) { accountListeners.add(listener); return { dispose() { accountListeners.delete(listener); } }; } },
    http: { async openWebSocket({ url }: { url: string }) {
      socketsOpened += 1;
      const workspace = new URL(url).searchParams.get('ticket');
      return openSocket(workspace === '1' && socketsOpened === 1 ? frames : [{ type: 'hello', connection_info: { app_id: `A${workspace}` } }]);
    }, async request({ url, headers, body: requestBody }: Readonly<{ url: string; headers: Record<string, string>; body?: Uint8Array }>) {
      const token = requestBody ? new URLSearchParams(new TextDecoder().decode(requestBody)).get('token') : headers.Authorization;
      const workspace = token?.endsWith('-2') ? '2' : '1';
      const delay = retryAfter.get(workspace);
      if (delay !== undefined && url.includes('auth.test')) {
        retryAfter.delete(workspace);
        return { status: 429, finalUrl: url, headers: { 'retry-after': String(delay) },
          body: new TextEncoder().encode(JSON.stringify({ ok: false, error: 'ratelimited' })) };
      }
      const body = url.includes('auth.test') ? { ok: true, team_id: `T${workspace}`, user_id: `U${workspace}`, bot_id: `B${workspace}` }
        : url.includes('bots.info') ? { ok: true, bot: { id: `B${workspace}`, user_id: `U${workspace}`, app_id: `A${workspace}`, name: 'Happier' } }
          : url.includes('conversations.info') ? { ok: true, channel: { id: 'C1', is_im: false, is_mpim: false, is_private: false, is_archived: false } }
            : { ok: true, url: `wss://wss-primary.slack.com/link?ticket=${headers.Authorization?.endsWith('-2') ? '2' : '1'}` };
      return { status: 200, finalUrl: url, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)) };
    } },
    logger: { debug() {}, info() {}, warn() {}, error() {}, diagnostic() {} },
  } as unknown as PluginInvocationContext['services'];
  background = { plugin: { id: 'happier.channel.slack', version: '0.0.0' }, contribution: { id: SLACK_SOCKET_BACKGROUND_SERVICE_ID,
    qualifiedId: `happier.channel.slack/backgroundServices/${SLACK_SOCKET_BACKGROUND_SERVICE_ID}` },
    surface: 'background', invokedAtMs: 1700000000000, signal: controller.signal, services };
  return { supervisor, background, admissions, facts, sourceStatuses, controller, unavailable,
    setSnapshot(value: typeof snapshot) { connections.set(value.connectionId, value); },
    resyncCredentials(authorityChanged = true) { for (const listener of [...accountListeners]) listener({ kind: 'resync', authorityChanged }); },
    get lists() { return lists; }, get reads() { return reads; }, get socketsOpened() { return socketsOpened; },
    get sourceLists() { return sourceLists; },
    get socketsClosed() { return socketsClosed; } };
}

describe('Slack socket supervisor through real target worker Action', () => {
  it('projects ready and a lost Socket Mode history into the existing Workflow source status owner', async () => {
    vi.useFakeTimers();
    const h = harness({ disconnect: 'unexpected' });
    const running = h.supervisor.run(h.background);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(h.sourceStatuses).toContainEqual(expect.objectContaining({ kind: 'source', triggerId: 'slack-trigger', state: 'observing', code: 'none' }));
      expect(h.sourceStatuses).toContainEqual(expect.objectContaining({ kind: 'source', triggerId: 'slack-trigger', state: 'attention', code: 'historyGap' }));
    } finally { h.controller.abort(); await h.supervisor.dispose(); await running; vi.useRealTimers(); }
  });
  it('keeps the socket for generation-only changes and replaces it for a credential change', async () => {
    vi.useFakeTimers();
    const h = harness();
    const running = h.supervisor.run(h.background);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(h.socketsOpened).toBe(1);
      h.setSnapshot({ ...snapshot, authorityEpoch: 8, requiresFullSharedMessageContent: true,
        providerConfig: { teamId: 'T1', appId: 'A1', botUserId: 'U1', botId: 'B1', label: 'Updated display label' } });
      h.supervisor.invalidateConnections();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.socketsOpened).toBe(1);
      h.setSnapshot({ ...snapshot, authorityEpoch: 9, credentialRef: { ...credentialRef, accountId: 'replacement' } });
      h.supervisor.invalidateConnections();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.socketsOpened).toBe(2);
    } finally { h.controller.abort(); await h.supervisor.dispose(); await running; vi.useRealTimers(); }
  });

  it('keeps an active socket across a transient list failure and recovery', async () => {
    vi.useFakeTimers();
    const h = harness();
    const running = h.supervisor.run(h.background);
    try {
      await vi.waitFor(() => expect(h.admissions).toHaveLength(1));
      h.unavailable.list = true;
      h.supervisor.invalidateConnections();
      await vi.advanceTimersByTimeAsync(0);
      h.unavailable.list = false;
      h.supervisor.invalidateConnections();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.socketsOpened).toBe(1);
      expect(h.facts.filter(report => report.fact.kind === 'historyGap')).toEqual([]);
    } finally { h.controller.abort(); await h.supervisor.dispose(); await running; vi.useRealTimers(); }
  });
  it.each([
    { code: 'collection_update_required', logged: { recovery: 'updateHappierOnThisMachine' } },
    { code: 'plugin_collection_contract_conflict', logged: {} },
  ] as const)('settles a $code Collection refusal from the authoritative census for this generation', async ({ code, logged }) => {
    vi.useFakeTimers();
    const h = harness();
    const execute = vi.fn(async (action: Readonly<{ localId: string }>) => {
      if (action.localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionsList) {
        throw new PluginError({ code, retryable: false });
      }
      return { 'connection-1': snapshot };
    });
    const warn = vi.fn();
    const context = { ...h.background, services: { ...h.background.services,
      actions: { ...h.background.services.actions, execute }, logger: { ...h.background.services.logger, warn },
    } } as BackgroundServiceContext;
    const running = h.supervisor.run(context);
    try {
      await vi.advanceTimersByTimeAsync(0);
      const initialReads = execute.mock.calls.length;
      for (let pass = 0; pass < 100; pass += 1) {
        h.supervisor.invalidateConnections(); h.resyncCredentials();
        await vi.advanceTimersByTimeAsync(30_000);
      }
      expect(execute).toHaveBeenCalledTimes(initialReads);
      expect(warn).toHaveBeenCalledExactlyOnceWith('[Channels] Account Collection requires an update',
        { code, retryable: false, ...logged });
    } finally { h.controller.abort(); await running; await h.supervisor.dispose(); vi.useRealTimers(); }
  });

  it.each([true, false])('does no reconciliation reads or timer work in a settled minute (empty: %s)', async empty => {
    vi.useFakeTimers();
    const h = harness({ empty });
    const running = h.supervisor.run(h.background);
    try {
      if (empty) await vi.waitFor(() => expect(h.lists).toBe(1));
      else await vi.waitFor(() => expect(h.facts).toContainEqual({ connectionId: 'connection-1', authorityEpoch: 7,
        fact: { kind: 'providerReadiness', status: 'ready' } }));
      await vi.advanceTimersByTimeAsync(0);
      const before = { lists: h.lists, reads: h.reads, sourceLists: h.sourceLists, sourceStatuses: h.sourceStatuses.length };
      await vi.advanceTimersByTimeAsync(60_000);
      expect({ lists: h.lists - before.lists, reads: h.reads - before.reads }).toEqual({ lists: 0, reads: 0 });
      expect(h.sourceLists - before.sourceLists).toBe(0);
      expect(h.sourceStatuses.length - before.sourceStatuses).toBe(0);
      expect(vi.getTimerCount()).toBe(0);

      h.supervisor.invalidateConnections();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.lists).toBe(before.lists + 1);
      expect(h.reads).toBe(0);
      expect(h.socketsOpened).toBe(empty ? 0 : 1);
      for (let arrival = 0; arrival < 100; arrival += 1) h.resyncCredentials(false);
      await vi.advanceTimersByTimeAsync(0);
      expect(h.lists).toBe(before.lists + 1);
      expect(h.reads).toBe(0);
      h.resyncCredentials();
      await vi.advanceTimersByTimeAsync(0);
      // The changed account opens its socket anew; its close and its readiness each take one census.
      expect(h.lists).toBe(before.lists + (empty ? 2 : 4));
      expect(h.reads).toBe(0);
      expect(h.socketsOpened - h.socketsClosed).toBe(empty ? 0 : 1);
      expect(h.socketsOpened).toBe(empty ? 0 : 2);
    } finally { h.controller.abort(); await h.supervisor.dispose(); await running; vi.useRealTimers(); }
  });

  it('retains a repair deadline after an unavailable list, then parks after recovery', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.unavailable.list = true;
    const running = h.supervisor.run(h.background);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(h.lists).toBe(1);
      expect(h.socketsOpened).toBe(0);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(h.lists).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(h.lists).toBe(2);
      h.unavailable.list = false;
      await vi.advanceTimersByTimeAsync(30_000);
      expect(h.facts).toContainEqual({ connectionId: 'connection-1', authorityEpoch: 7,
        fact: { kind: 'providerReadiness', status: 'ready' } });
      const before = h.lists;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(h.lists).toBe(before);
      expect(vi.getTimerCount()).toBe(0);
    } finally { h.controller.abort(); await h.supervisor.dispose(); await running; vi.useRealTimers(); }
  });

  it('waits for the provider retry deadline without periodic reads and parks once the worker recovers', async () => {
    vi.useFakeTimers();
    const h = harness({ retryAfterSeconds: 45 });
    const running = h.supervisor.run(h.background);
    try {
      await vi.advanceTimersByTimeAsync(0);
      const before = h.lists;
      expect(h.socketsOpened).toBe(0);
      h.resyncCredentials(false);
      await vi.advanceTimersByTimeAsync(0);
      expect(h.lists).toBe(before);
      expect(h.socketsOpened).toBe(0);
      await vi.advanceTimersByTimeAsync(44_999);
      expect(h.lists).toBe(before);
      expect(h.socketsOpened).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(h.admissions).toHaveLength(1);
      expect(h.socketsOpened).toBe(1);
      const recovered = h.lists;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(h.lists).toBe(recovered);
      expect(vi.getTimerCount()).toBe(0);
    } finally { h.controller.abort(); await h.supervisor.dispose(); await running; vi.useRealTimers(); }
  });

  it.each([true, false])('reconciles an elapsed retry after refreshing another connection (enabled: %s)', async (enabled) => {
    vi.useFakeTimers();
    let markReadStarted!: () => void;
    const secondReadStarted = new Promise<void>(resolve => { markReadStarted = resolve; });
    let releaseSecondRead!: () => void;
    const secondReadReleased = new Promise<void>(resolve => { releaseSecondRead = resolve; });
    const h = harness({ retryAfterSeconds: 45, secondRetryAfterSeconds: 90, async beforeRead(connectionId) {
      if (connectionId !== secondConnection.connectionId) return;
      markReadStarted();
      await secondReadReleased;
    } });
    const ready = (connectionId: string) => h.facts.some(report =>
      report.connectionId === connectionId && report.fact.kind === 'providerReadiness' && report.fact.status === 'ready');
    const running = h.supervisor.run(h.background);
    try {
      await vi.advanceTimersByTimeAsync(44_999);
      expect(h.socketsOpened).toBe(0);
      h.supervisor.invalidateConnections(secondConnection.connectionId);
      await secondReadStarted;
      if (!enabled) h.setSnapshot({ ...snapshot, enabled: false, authorityEpoch: 8 });
      await vi.advanceTimersByTimeAsync(1);
      expect(h.socketsOpened).toBe(0);

      releaseSecondRead();
      await vi.advanceTimersByTimeAsync(0);
      expect(ready(snapshot.connectionId)).toBe(enabled);
      expect(h.socketsOpened).toBe(enabled ? 1 : 0);
      expect(h.admissions).toHaveLength(enabled ? 1 : 0);
      expect(ready(secondConnection.connectionId)).toBe(false);
      if (enabled) expect(h.sourceStatuses.at(-1)).toMatchObject({ kind: 'source', triggerId: 'slack-trigger', state: 'observing', code: 'none' });

      await vi.advanceTimersByTimeAsync(44_999);
      expect(h.socketsOpened).toBe(enabled ? 1 : 0);
      await vi.advanceTimersByTimeAsync(1);
      expect(ready(secondConnection.connectionId)).toBe(true);
      expect(h.socketsOpened).toBe(enabled ? 2 : 1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      releaseSecondRead();
      h.controller.abort();
      await h.supervisor.dispose();
      await running;
      vi.useRealTimers();
    }
  });

  it('asks for the account again when it was removed, and is ready once it is back', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.unavailable.account = true;
    const running = h.supervisor.run(h.background);
    try {
      await vi.advanceTimersByTimeAsync(30_000);
      expect(h.facts.at(-1)?.fact).toMatchObject({ kind: 'providerReadiness', status: 'attention', code: 'providerCredentialInvalid' });
      h.unavailable.account = false;
      h.resyncCredentials();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.facts.at(-1)?.fact).toEqual({ kind: 'providerReadiness', status: 'ready' });
    } finally { h.controller.abort(); await h.supervisor.dispose(); await running; vi.useRealTimers(); }
  });

  it('closes the socket when the connection’s account is removed, and asks for it again', async () => {
    vi.useFakeTimers();
    const h = harness();
    const running = h.supervisor.run(h.background);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(h.socketsOpened - h.socketsClosed).toBe(1);
      h.unavailable.account = true;
      h.resyncCredentials();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.socketsOpened - h.socketsClosed).toBe(0);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(h.facts.at(-1)?.fact).toMatchObject({ kind: 'providerReadiness', status: 'attention', code: 'providerCredentialInvalid' });
      expect(h.facts.some(report => report.fact.kind === 'historyGap')).toBe(false);
    } finally { h.controller.abort(); await h.supervisor.dispose(); await running; vi.useRealTimers(); }
  });

  it('uses one census at boot and one exact read for a connection invalidation', async () => {
    vi.useFakeTimers();
    const h = harness();
    const five = Object.fromEntries(Array.from({ length: 5 }, (_, index) => {
      const id = `connection-${index + 1}`;
      return [id, { ...snapshot, connectionId: id }];
    }));
    const baseExecute = h.background.services.actions.execute;
    let listCalls = 0;
    const readCalls: unknown[] = [];
    const execute = vi.fn(async (action: string | Readonly<{ pluginId: string; localId: string }>, value: unknown, options?: Readonly<{ signal?: AbortSignal }>) => {
      if (typeof action !== 'string' && action.pluginId === 'happier.channels') {
        if (action.localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionsList) {
          listCalls += 1;
          return five;
        }
        if (action.localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead) {
          readCalls.push(value);
          const { connectionId } = value as { connectionId: string };
          return { [connectionId]: five[connectionId] };
        }
      }
      return await baseExecute(action as never, value as never, options as never);
    });
    const context = { ...h.background, services: { ...h.background.services, actions: { execute } } } as unknown as BackgroundServiceContext;
    const running = h.supervisor.run(context);
    try {
      await vi.waitFor(() => expect(h.socketsOpened).toBe(5));
      expect(readCalls).toEqual([]);
      const beforeInvalidate = listCalls;
      h.supervisor.invalidateConnections('connection-2');
      await vi.advanceTimersByTimeAsync(0);
      expect(listCalls - beforeInvalidate).toBe(0);
      expect(readCalls).toEqual([{ connectionId: 'connection-2' }]);
      expect(h.socketsClosed).toBe(0);
    } finally { h.controller.abort(); await h.supervisor.dispose(); await running; vi.useRealTimers(); }
  });

  it('uses authoritative census, ingests and stops naturally when the connection is disabled', async () => {
    const h = harness();
    const running = h.supervisor.run(h.background);
    try {
      await vi.waitFor(() => expect(h.admissions).toHaveLength(1));
      expect(h.lists).toBeGreaterThan(0);
      expect(h.reads).toBe(0);
      await vi.waitFor(() => expect(h.facts).toContainEqual({ connectionId: 'connection-1', authorityEpoch: 7, fact: { kind: 'providerReadiness', status: 'ready' } }));
      h.setSnapshot({ ...snapshot, authorityEpoch: 8, enabled: false });
      h.supervisor.invalidateConnections();
      await vi.waitFor(() => expect(h.socketsClosed).toBe(1));
      expect(h.socketsOpened).toBe(1);
      expect(h.facts.some(report => report.fact.kind === 'stopConfirmed')).toBe(false);
    } finally { h.controller.abort(); await h.supervisor.dispose(); await running; }
  });

  it('reconnects a routine refresh without publishing history loss', async () => {
    vi.useFakeTimers();
    const h = harness({ disconnect: 'refresh_requested' });
    const running = h.supervisor.run(h.background);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(h.socketsOpened).toBe(2);
      expect(h.facts.some(report => report.fact.kind === 'historyGap')).toBe(false);
      expect(h.admissions).toHaveLength(1);
      const before = h.lists;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(h.lists).toBe(before);
      expect(vi.getTimerCount()).toBe(0);
    } finally { h.controller.abort(); await h.supervisor.dispose(); await running; vi.useRealTimers(); }
  });

  it('retains a failed history-gap report and does not reconnect around unavailable core custody', async () => {
    vi.useFakeTimers();
    const h = harness({ disconnect: 'unexpected', failFacts: true });
    const running = h.supervisor.run(h.background);
    try {
      await vi.waitFor(() => expect(h.admissions).toHaveLength(1));
      await vi.waitFor(() => expect(h.lists).toBeGreaterThan(1));
      const lists = h.lists;
      // Cross the existing 30-second repair deadline: an initial worker retry
      // delay alone must not masquerade as retained gap-custody protection.
      await vi.advanceTimersByTimeAsync(30_000);
      expect(h.lists).toBeGreaterThan(lists);
      const retriedLists = h.lists;
      await vi.advanceTimersByTimeAsync(30_000);
      expect(h.lists).toBeGreaterThan(retriedLists);
      expect(h.socketsOpened).toBe(1);
      expect(h.facts.some(report => report.fact.kind === 'historyGap')).toBe(false);
    } finally { h.controller.abort(); await h.supervisor.dispose(); await running; vi.useRealTimers(); }
  });

  it('reports actual transport loss and reconnects while the notice remains recorded', async () => {
    vi.useFakeTimers();
    const h = harness({ disconnect: 'unexpected' });
    const running = h.supervisor.run(h.background);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(h.facts).toContainEqual({ connectionId: 'connection-1', authorityEpoch: 7,
        fact: { kind: 'historyGap', reason: 'providerHistoryUnavailable' } });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(h.socketsOpened).toBe(2);
      expect(h.admissions).toHaveLength(1);
    } finally { h.controller.abort(); await h.supervisor.dispose(); await running; vi.useRealTimers(); }
  });
});
