import 'fake-indexeddb/auto';
import * as React from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { ExecutionRunGetResponseSchema, ExecutionRunPublicStateSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { SESSION_CONSUMPTION_REPLACE_EVENT, SessionConsumptionReplaceV1Schema } from '@happier-dev/protocol/sessions';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { act, createDeferred, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createWorkflowActionHttpTransport } from '@/dev/testkit/fixtures/workflowActionHttpTransport';
import { EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE } from '@/dev/testkit/fixtures/executionRunCapabilitiesDescribe';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import type { WorkflowActivityFact } from '@/sync/domains/workflows/workflowActivityTypes';
import { createMachineExecutionRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { notifyExecutionRunActivity } from '@/sync/runtime/executionRuns/executionRunActivityBus';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { t } from '@/text';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { getStorage } from '@/sync/domains/state/storageStore';
import { buildSessionListRenderableFromSession, type SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';

import { useWorkflowEventPresentation } from './useWorkflowEventPresentation';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
const routerPush = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: routerPush } }).module);

await initializeRealAppRuntimeForTests();

let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let disposeExecutor: (() => void) | undefined;
let reads: unknown[] = [];
let workflowResponse: (actionId: string) => Promise<unknown>;
let sessionRequest: (url: RequestInfo | URL, init?: RequestInit) => Promise<Response | undefined>;
let run = executionRun('Review the deployment changes');
const source = { kind: 'execution_run', machineId: 'event-machine', runId: 'native-event-run' } as const;
const fact = {
  key: 'retained-native-cause', kind: 'run', runId: source.runId, event: 'terminal', sourceRevision: 7,
  occurredAt: 200, coverage: 'retained_cause',
  evidence: { v: 1, kind: 'runLifecycle', source, condition: 'terminal', sourceRevision: 7, occurredAt: 200 },
} as const satisfies WorkflowActivityFact;

function executionRun(title: string) {
  return ExecutionRunPublicStateSchema.parse({ runId: 'native-event-run', callId: 'call', sidechainId: 'sidechain',
    intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, display: { title },
    permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    status: 'succeeded', startedAtMs: 100, finishedAtMs: 200 });
}

beforeAll(async () => { disposeExecutor = await installRealActionExecutorModuleLoader(); });
afterAll(() => disposeExecutor?.());
beforeEach(async () => {
  reads = [];
  sessionRequest = async () => undefined;
  workflowResponse = async actionId => { throw new Error(`Unexpected Workflow HTTP request: ${actionId}`); };
  run = executionRun('Review the deployment changes');
  // Only Home HTTP and the Machine Socket SDK are fixtures; lifetime, Action admission and header reads stay real.
  const relay = await createExternalActionAccountHttpBoundary({ serverUrl: 'http://event-native-run.test',
    serverIdentityId: 'srv_event_native_run', accountId: 'event-account', machineId: source.machineId,
    actionId: 'execution.run.get', tokenEpoch: 0, execute: async () => { throw new Error('Detached header reads use Machine RPC'); } });
  const http = createWorkflowActionHttpTransport({ accountId: () => 'event-account',
    machineRows: () => [relay.machine],
    fixtureResponse: actionId => workflowResponse(actionId) });
  connection = await restoreServerAccountForTest({ serverUrl: 'http://event-native-run.test',
    serverIdentityId: 'srv_event_native_run', accountId: 'event-account',
    credentials: { token: createAccountTokenForTests('event-account', { currentAccount: true }) },
    configureSocket: socket => {
      configureConnectedServerSocketBoundary(socket);
      socket.emitWithAck = vi.fn(async (event: string, payload: unknown) => {
        if (event === SESSION_CONSUMPTION_REPLACE_EVENT) return { ok: true, ...SessionConsumptionReplaceV1Schema.parse(payload) };
        expect(event).toBe(SOCKET_RPC_EVENTS.CALL);
        if (!payload || typeof payload !== 'object' || !('method' in payload) || typeof payload.method !== 'string'
          || !('params' in payload)) throw new Error('Expected Machine RPC wire request');
        const request = await socketRpcCodec.decodeRequestParams({ mode: 'plain' }, payload.params, payload.method);
        if (payload.method === `${source.machineId}:${RPC_METHODS.CAPABILITIES_DESCRIBE}`) return {
          ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' }, EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE, request.callId),
        };
        expect(payload.method).toBe(`${source.machineId}:${SESSION_RPC_METHODS.EXECUTION_RUN_GET}`);
        reads.push(request.params);
        return { ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' },
          ExecutionRunGetResponseSchema.parse({ run }), request.callId) };
      });
    },
    request: async (url, init) => await sessionRequest(url, init) ?? await relay.handle(new URL(String(url)), init) ?? await http.fetch(url, init),
  });
  const { sync } = await import('@/sync/sync');
  await sync.refreshMachines();
  // Every Socket connection catches up the demanded Run addresses (the bus's reconnect notification, added in
  // dc391aa89de and kept by fce3380f761's retained-socket verify). Settle the connect before a row demands a
  // header, so a test counts the reads its own demand makes, not the catch-up of a connection still opening.
  await sync.resumeSync('server-reachable');
  const { apiSocket } = await import('@/sync/api/session/apiSocket');
  await new Promise<void>(resolve => {
    const stop = apiSocket.onStatusChange(status => { if (status === 'connected') { queueMicrotask(() => stop()); resolve(); } });
  });
});
afterEach(async () => { await standardCleanup(); await connection?.dispose(); connection = undefined; });

it('names a retained native cause through the exact Run header and preserves its frozen evidence and route', async () => {
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  // Control: prove this actual Account/Machine read is admitted before attributing the presentation RED.
  expect(await callWorkflowAction({ actionId: 'execution.run.get', input: { runId: source.runId, sessionId: null,
    includeStructured: false, includeLatestToolResult: false }, context: { executionRunTargetMachineId: source.machineId },
    accountLifetime: lifetime, parseResult: value => ExecutionRunGetResponseSchema.parse(value) })).toEqual({ run });
  reads.length = 0;
  const hook = await renderHook(() => useWorkflowEventPresentation(fact, lifetime.scope, undefined, true));
  await expect.poll(() => hook.getCurrent()?.lines[0]?.value).toBe(run.display!.title);
  // The row says where the retained cause ran, never a mechanism word.
  const machine = await renderHook(() => useServerScopedMachineLabel(lifetime.scope.serverId, source.machineId));
  await expect.poll(() => machine.getCurrent()).toEqual(expect.any(String));
  // The row is named by its Run (lab events-A); the line beneath says how it ended and where it ran (F3).
  expect(hook.getCurrent()?.subtitle).toBe(`${t('workflows.events.finishedLine')} ·\u00A0${machine.getCurrent()}`);
  expect(hook.getCurrent()).toMatchObject({ fact,
    title: run.display!.title,
    open: { href: createMachineExecutionRunRoute(lifetime.scope.serverId, source.machineId, source.runId) } });
  expect(reads).toEqual([{ runId: source.runId, includeStructured: false, includeLatestToolResult: false }]);
  run = executionRun('Review the renamed deployment');
  await act(async () => { notifyExecutionRunActivity({ serverId: lifetime.scope.serverId, machineId: source.machineId }, { runId: source.runId }); });
  await expect.poll(() => hook.getCurrent()?.lines[0]?.value).toBe(run.display!.title);
  expect(hook.getCurrent()?.fact).toBe(fact);
});

it('acquires native names only while the retained row is presented', async () => {
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  const hook = await renderHook((active: boolean) => useWorkflowEventPresentation(fact, lifetime.scope, undefined, active),
    { initialProps: false });
  expect(reads).toEqual([]);
  await hook.rerender(true);
  await expect.poll(() => hook.getCurrent()?.lines[0]?.value).toBe(run.display!.title);
  await hook.rerender(false);
  const previousReads = reads.length;
  run = executionRun('Review changes received while hidden');
  await act(async () => { notifyExecutionRunActivity({ serverId: lifetime.scope.serverId, machineId: source.machineId }, { runId: source.runId }); });
  expect(reads.length).toBe(previousReads);
  await hook.rerender(true);
  await expect.poll(() => hook.getCurrent()?.lines[0]?.value).toBe(run.display!.title);
});

it('names the Machine from its owner in the event title', async () => {
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  const online = { key: 'machine-online', kind: 'machine', machineId: source.machineId, event: 'online',
    sourceRevision: 1, occurredAt: 300, coverage: 'live' } as const satisfies WorkflowActivityFact;
  const machine = await renderHook(() => useServerScopedMachineLabel(lifetime.scope.serverId, source.machineId));
  await expect.poll(() => machine.getCurrent()).toEqual(expect.any(String));
  const hook = await renderHook(() => useWorkflowEventPresentation(online, lifetime.scope));
  expect(hook.getCurrent()).toMatchObject({
    title: t('workflows.events.machineOnline', { machine: machine.getCurrent()! }),
    // A narrow row shortens the Machine's name before its verb.
    rowTitle: { subject: machine.getCurrent()!, verb: t('workflows.events.cameOnline') },
  });
  // Online and offline do not share one glyph.
  const offline = await renderHook(() => useWorkflowEventPresentation({ ...online, key: 'machine-offline', event: 'offline' },
    lifetime.scope));
  expect(offline.getCurrent()?.rowTitle?.verb).toBe(t('workflows.events.wentOffline'));
  expect(offline.getCurrent()?.glyph).not.toBe(hook.getCurrent()?.glyph);
});

it('waits for the Machine display to settle before publishing an event title', async () => {
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  const machine = createMachineFixture({ id: 'awaiting-event-name' });
  const event = { key: 'pending-machine-online', kind: 'machine', machineId: machine.id, event: 'online',
    sourceRevision: 1, occurredAt: 300, coverage: 'retained' } as const satisfies WorkflowActivityFact;
  await publishMachineInventoryForTest(lifetime.scope, [{ ...machine, metadata: null, availability: undefined }]);
  const hook = await renderHook(() => useWorkflowEventPresentation(event, lifetime.scope));
  expect(hook.getCurrent()).toBeNull();
  await act(async () => { await publishMachineInventoryForTest(lifetime.scope, [machine]); });
  const name = await renderHook(() => useServerScopedMachineLabel(lifetime.scope.serverId, machine.id));
  expect(hook.getCurrent()?.title).toBe(t('workflows.events.machineOnline', { machine: name.getCurrent()! }));
});

it("names a Session's turn by its Agent and carries the Agent's mark (lab events:A)", async () => {
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  const serverId = lifetime.scope.serverId;
  const row = createSessionFixture({ id: 'turn-session', metadata: { ...createSessionFixture().metadata!, flavor: 'claude' } });
  getStorage().setState((state) => ({ sessionListRowsByServerId: { ...state.sessionListRowsByServerId,
    [serverId]: { ...state.sessionListRowsByServerId[serverId], [row.id]: row as unknown as SessionListRenderableSession } } }));
  const turn = { key: 'turn', kind: 'session', sessionId: row.id, event: 'parentTurnStarted', turnId: 'turn-1',
    sourceRevision: 1, occurredAt: 400, coverage: 'live' } as const satisfies WorkflowActivityFact;
  const hook = await renderHook(() => useWorkflowEventPresentation(turn, lifetime.scope));
  expect(hook.getCurrent()).toMatchObject({ agentId: 'claude',
    title: t('workflows.events.agentTurnStarted', { agent: resolveAgentCatalogTitle('claude') }) });
});

it('settles the first Events history failure and recovers to an empty feed on Retry', async () => {
  const { WorkflowEventsListening, WorkflowEventsRows, useWorkflowEventsFeed } = await import('./WorkflowEventsList');
  const { CollectionSkeletonRows } = await import('@/components/ui/lists/collection/CollectionList');
  const { SurfaceFreshnessLine } = await import('@/components/ui/surfaces/SurfaceFreshnessLine');
  const history = createDeferred<void>();
  let failing = true;
  workflowResponse = async actionId => {
    expect(actionId).toBe('workflow.run.list');
    await history.promise;
    if (failing) throw new Error('Events history request unavailable');
    return { ok: true, result: { runs: [], metadataByRunId: {}, projection: 'activity' } };
  };
  function Events() {
    const { feed, scope } = useWorkflowEventsFeed(true);
    return <>
      <WorkflowEventsListening status={feed.status} listeningSince={feed.listeningSince} historyError={feed.historyError}
        onRetry={feed.retry} testID="test-events-listening" />
      <WorkflowEventsRows feed={feed} scope={scope} filter="all" selectedKey={null} onSelect={() => {}}
        surface="plane" active testID="test-events" />
    </>;
  }
  const screen = await renderScreen(<Events />);
  try {
    expect(screen.findAllByType(CollectionSkeletonRows)).toHaveLength(1);
    await act(async () => history.resolve());
    const warning = () => screen.findAllByType(SurfaceFreshnessLine)
      .find(line => line.props.testID === 'test-events-listening:history-failed');
    await vi.waitFor(() => expect(warning()).toBeDefined());
    expect(screen.findAllByType(CollectionSkeletonRows)).toHaveLength(0);
    expect(screen.findByTestId('test-events:empty')).toBeNull();
    failing = false;
    await act(async () => { await warning()!.props.action.onPress(); });
    await vi.waitFor(() => expect(screen.findByTestId('test-events:empty')).not.toBeNull());
    expect(warning()).toBeUndefined();
  } finally { history.resolve(); await screen.unmount(); }
});

it('opens the existing Folder Watch setup from the empty Events feed', async () => {
  const { WorkflowsColumnEventsRows } = await import('./WorkflowsColumnEvents');
  const { useWorkflowEventsFeed } = await import('./WorkflowEventsList');
  const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
  const { getWorkflowStarterExamplesV1 } = await import('@happier-dev/protocol/workflows/builtins/examples');
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  routerPush.mockClear();
  workflowResponse = async actionId => {
    expect(actionId).toBe('workflow.run.list');
    return { ok: true, result: { runs: [], metadataByRunId: {}, projection: 'activity' } };
  };
  function Events() {
    const { feed, scope } = useWorkflowEventsFeed(true);
    return <WorkflowsColumnEventsRows feed={feed} scope={scope} filter="all" surface="plane" active />;
  }
  const screen = await renderScreen(<Events />);
  await vi.waitFor(() => expect(screen.findByTestId('workflows-column:events:empty')).not.toBeNull());
  expect(screen.findByTestId('workflows-column:events:watch-folder')).not.toBeNull();
  await screen.pressByTestIdAsync('workflows-column:events:watch-folder');
  expect(routerPush).toHaveBeenCalledOnce();
  const route = routerPush.mock.calls[0]?.[0];
  expect(route).toMatchObject({ pathname: '/workflows/[id]', params: { id: 'new', serverId: lifetime.scope.serverId } });
  const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'summarize-arrived-file');
  if (!starter?.eventSeed) throw new Error('Expected the contributed Folder Event starter');
  expect(readWorkflowDefinitionDraftSeed(route.params.definitionDraftSeedId, lifetime.scope)).toMatchObject({ eventSeed: starter.eventSeed });
  await screen.unmount();
});

it('batches cold Events Session display demand for the viewport and pinned row only', async () => {
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  const { PluginUiScrollActivityProvider } = await import('@happier-dev/plugin-ui/advanced');
  const { HAPPIER_COLLECTION_LIST_METRICS } = await import('@happier-dev/plugin-ui/presentation');
  const { getVisibleSessionListSurfaces, subscribeSessionSurfaceVisibility } = await import('@/sync/domains/session/sessionSurfaceVisibility');
  const { createPlainSessionWithDisplayRecordFixture } = await import('@/dev/testkit/fixtures/sessionDisplayFixtures');
  const { createCompactSessionListFetchBoundary } = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
  const { createWorkflowActivityProjection } = await import('@/sync/engine/workflows/workflowActivityProjection');
  const { WorkflowEventsRows } = await import('./WorkflowEventsList');
  const { SessionReadBatchRequestV1Schema } = await import('@happier-dev/protocol/sessions/read/sessionReadBatchV1');
  const sessionIds = Array.from({ length: 240 }, (_, index) => `cold-event-session-${String(index).padStart(3, '0')}`);
  const sessions = sessionIds.map((id, index) => createPlainSessionWithDisplayRecordFixture({ id, metadata: {
    path: '/repo', host: 'fixture', flavor: 'claude', summary: { text: `Inspected worktree ${index}`, updatedAt: 1 },
  } }));
  const batches: string[][] = [];
  const exactReads: string[] = [];
  const batchBoundary = createCompactSessionListFetchBoundary(async (url) => {
    const row = sessions.find(session => new URL(String(url)).pathname === `/v2/sessions/${session.id}`);
    return row ? Response.json({ session: row }) : undefined;
  });
  sessionRequest = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v2/sessions/read-batch') batches.push([...SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body))).sessionIds]);
    if (sessionIds.some(id => path === `/v2/sessions/${id}`)) exactReads.push(path);
    return path === '/v2/sessions/read-batch' || exactReads.includes(path) ? batchBoundary(url, init) : undefined;
  };
  const projection = createWorkflowActivityProjection();
  const now = Date.now();
  const keys = Array.from({ length: 240 }, (_, index) => `event-${index}`);
  for (let start = 0; start < keys.length; start += 60) {
    projection.apply(keys.slice(start, start + 60).map((key, offset): WorkflowActivityFact => {
      const index = start + offset;
      return { key, kind: 'session', sessionId: sessionIds[index === 2 ? 0 : index]!,
        event: 'parentTurnCompleted', turnId: `turn-${index}`, coverage: 'live', occurredAt: now - index, sourceRevision: index + 1 };
    }));
    await vi.waitFor(() => expect(projection.getKeys()).toHaveLength(start + 60));
  }
  const height = HAPPIER_COLLECTION_LIST_METRICS.rowMinHeight;
  let top = 0;
  const listeners = new Set<() => void>();
  const tracker = {
    onScroll() {}, onLayout() {}, onContentSizeChange() {}, invalidateLayout() {}, getLayoutRevision: () => 0,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getWindow: () => ({ top, bottom: top + 2.5 * height }),
    measureSpan: async (node: unknown) => typeof node === 'number' ? { top: node * height, height } : null,
  };
  const render = (filter: 'all' | 'machine' = 'all', scope = lifetime.scope) => <PluginUiScrollActivityProvider tracker={tracker}><WorkflowEventsRows
    feed={{ projection, keys, getKeys: projection.getKeys, getRow: projection.getRow, subscribeRow: projection.subscribeRow,
      error: null, hasMore: false, loadingMore: false, loadMoreError: null, async loadMore() {}, async readPage() { return null; }, async retry() {},
      status: 'live', listeningSince: now, retained: null, historyError: null }}
    scope={scope} filter={filter} selectedKey={keys.at(-1)!} onSelect={() => {}} surface="plane" active testID="test-events" />
  </PluginUiScrollActivityProvider>;
  const screen = await renderScreen(render(), { createNodeMock: ({ props }) => {
    const id = props.testID;
    return typeof id === 'string' && id.startsWith('test-events:window:event-') ? Number(id.split('-').at(-1)) : null;
  } });
  const demanded = () => getVisibleSessionListSurfaces().map(address => address.sessionId).filter(id => sessionIds.includes(id)).sort();
  const firstDemand = [sessionIds[0]!, sessionIds[1]!, sessionIds.at(-1)!];
  await vi.waitFor(() => {
    expect(screen.getTextContent()).toContain('Inspected worktree 0');
    expect(screen.getTextContent()).toContain('Inspected worktree 1');
    expect(screen.getTextContent()).toContain(resolveAgentCatalogTitle('claude'));
  });
  expect({ demanded: demanded().length, hydrated: batches.flat().length }).toEqual({ demanded: 3, hydrated: 3 });
  expect(demanded()).toEqual(firstDemand);
  expect(batches).toEqual([firstDemand]);
  expect(exactReads).toEqual([]);

  const title = 'Named after the first turn';
  sessions[0] = createPlainSessionWithDisplayRecordFixture({
    id: sessionIds[0], metadataVersion: sessions[0]!.metadataVersion + 1,
    metadata: { path: '/repo', host: 'fixture', flavor: 'claude', name: title },
  });
  const { sync } = await import('@/sync/sync');
  await act(async () => {
    await sync.consumeSessionRealtimeUpdateForHome({
      serverId: lifetime.scope.serverId, credentials: connection!.credentials,
      encryption: null, isCurrent: () => lifetime.isCurrent(),
      update: { id: 'title-push', seq: 42, createdAt: now + 1,
        body: { t: 'update-session', id: sessions[0]!.id, metadataDocument: 'omitted',
          metadataVersion: sessions[0]!.metadataVersion, metadataLayoutVersion: sessions[0]!.metadataLayoutVersion } },
    });
  });
  await vi.waitFor(() => expect(screen.getTextContent().split(title)).toHaveLength(3));
  expect(screen.getTextContent()).not.toContain('Inspected worktree 0');
  expect(screen.getTextContent()).toContain('Inspected worktree 1');
  expect(batches).toEqual([firstDemand, [sessionIds[0]]]);
  expect(exactReads).toEqual([]);

  await act(async () => {
    top = 30.5 * height;
    for (const listener of [...listeners]) listener();
  });
  const scrolled = sessionIds.slice(30, 34);
  await vi.waitFor(() => expect(batches.at(-1)).toEqual(scrolled));
  expect(demanded()).toEqual([...scrolled, sessionIds.at(-1)]);
  await act(async () => { screen.update(render('machine')); });
  expect(demanded()).toEqual([]);
  top = 0;
  await act(async () => { screen.update(render()); });
  expect(demanded()).toEqual(firstDemand);
  expect(batches).toEqual([firstDemand, [sessionIds[0]], scrolled]);

  // A cold row from the previous Account must never enter the next Account's display batch.
  await act(async () => { screen.update(render('machine', { ...lifetime.scope, accountId: 'previous-account' })); });
  top = 60.5 * height;
  await act(async () => { screen.update(render('all', { ...lifetime.scope, accountId: 'previous-account' })); });
  expect(demanded()).toEqual([]);
  const publishedDemand: string[] = [];
  const unsubscribe = subscribeSessionSurfaceVisibility(() => { publishedDemand.push(...demanded()); });
  try {
    await act(async () => { screen.update(render('machine')); });
  } finally {
    unsubscribe();
  }
  expect(publishedDemand).toEqual([]);
  expect(batches).toEqual([firstDemand, [sessionIds[0]], scrolled]);
  await screen.unmount();
  expect(demanded()).toEqual([]);
});

it('keeps one checked subject when moving between Session, Machine and Project rows', async () => {
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  const { useWorkflowEventMatch } = await import('./WorkflowEventDetail');
  const fact = { key: 'check-subject', kind: 'session', event: 'started', sessionId: 'session-check',
    sourceRevision: 1, occurredAt: 10, coverage: 'live' } as const satisfies WorkflowActivityFact;
  const store = getStorage();
  const session = createSessionFixture({ id: fact.sessionId, serverId: lifetime.scope.serverId, projectKey: 'payments' });
  const row = buildSessionListRenderableFromSession(session, undefined, []);
  if (!row) throw new Error('Expected the scoped Session row');
  store.getState().applyServerScopedSessionListRows(lifetime.scope.serverId, [row], { source: 'rowOnly', mode: 'append' });
  const presentation = { fact, title: 'Session started', subtitle: 'Session name', glyph: 'play', agentId: null,
    rowTitle: null, needsYou: false, open: null, runsStarted: [],
    lines: [{ key: 'session', value: 'Session name', label: 'Session' },
      { key: 'machine', value: 'Machine name', label: 'Machine' }], sessionMachineId: source.machineId } as const;
  const hook = await renderHook(() => useWorkflowEventMatch(presentation, lifetime.scope));
  expect(hook.getCurrent().projectLine).toBeNull();
  await act(async () => {
    store.setState({ profileScope: lifetime.scope });
    store.getState().activateProjectAccountRowsScope(lifetime.scope);
    store.getState().applyProjectAccountRowsForScope(lifetime.scope, {
      scope: lifetime.scope, status: 'ready', coverage: 'complete',
      workspaceRefs: [{ id: 'payments-checkout', machineId: source.machineId, serverId: lifetime.scope.serverId,
        rootPath: '/repo/payments', projectKey: 'payments', label: 'Payments', createdAtMs: 1 }],
      relationships: [], organizations: [], revisionsByPhysicalKey: {},
    });
  });
  expect(hook.getCurrent().projectLine).toBeNull();
  await act(async () => {
    if (!session.metadata) throw new Error('Expected Session metadata');
    const metadata = { ...session.metadata, projectId: 'payments' };
    const attached = buildSessionListRenderableFromSession({ ...session, metadata, metadataVersion: session.metadataVersion + 1 }, undefined, []);
    if (!attached) throw new Error('Expected the attached Session row');
    store.getState().applyServerScopedSessionListRows(lifetime.scope.serverId, [attached], { source: 'rowOnly', mode: 'append' });
  });
  expect(hook.getCurrent().projectLine).toMatchObject({ value: 'Payments' });
  await act(async () => { hook.getCurrent().toggle('session'); });
  expect(hook.getCurrent().match?.subject).toMatchObject({ kind: 'session', sessionId: fact.sessionId });
  await act(async () => { hook.getCurrent().toggle('machine'); });
  expect(hook.getCurrent().match?.subject).toMatchObject({ kind: 'machine', machineId: source.machineId });
  await act(async () => { hook.getCurrent().toggle('project'); });
  expect(hook.getCurrent().match?.subject).toMatchObject({ kind: 'project', projectKey: 'payments' });
  await act(async () => { hook.getCurrent().toggle('project'); });
  expect(hook.getCurrent().match).toBeNull();
});

it('waits for the selected event read despite a connected socket, then distinguishes failure from settled absence', async () => {
  const page = createDeferred<void>();
  let failed = false;
  workflowResponse = async actionId => {
    expect(actionId).toBe('workflow.run.list');
    await page.promise;
    if (failed) throw new Error('fixture activity read unavailable');
    return { ok: true, result: { runs: [], metadataByRunId: {}, projection: 'activity' } };
  };
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  const { storage } = await import('@/sync/domains/state/storageStore');
  await act(async () => { storage.getState().setSocketStatus('connected'); });
  const { useWorkflowActivityFeed } = await import('@/sync/domains/workflows/useWorkflowActivityFeed');
  const feed = await renderHook(() => useWorkflowActivityFeed({ lifetime, active: true }));
  expect(feed.getCurrent()).toMatchObject({ status: 'live', retained: null });
  const { WorkflowEventDetailPage } = await import('./WorkflowEventDetail');
  const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
  const { EmptyState } = await import('@/components/ui/empty/EmptyState');
  const screen = await renderScreen(<WorkflowEventDetailPage eventKey="not-yet-read" />);
  try {
    expect(screen.findAllByType(EmptyState).filter(node => node.props.title === t('workflows.events.gone'))).toHaveLength(0);
    expect(screen.findByType(SurfaceStateCard).props.kind).toBe('loading');
    await act(async () => { page.resolve(); });
    await expect.poll(() => feed.getCurrent().retained).not.toBeNull();
    expect(screen.findByType(EmptyState).props.title).toBe(t('workflows.events.gone'));
    failed = true;
    await act(async () => { await feed.getCurrent().retry().catch(() => {}); });
    await expect.poll(() => feed.getCurrent().historyError).not.toBeNull();
    expect(feed.getCurrent().status).toBe('live');
    expect(screen.findAllByType(EmptyState).filter(node => node.props.title === t('workflows.events.gone'))).toHaveLength(0);
    const state = screen.findByType(SurfaceStateCard);
    expect(state.props.kind).toBe('error');
    failed = false;
    await act(async () => { await state.props.action.onPress(); });
    await expect.poll(() => feed.getCurrent().historyError).toBeNull();
    expect(feed.getCurrent().status).toBe('live');
    expect(screen.findByType(EmptyState).props.title).toBe(t('workflows.events.gone'));
  } finally {
    page.resolve();
  }
});

it('skips formatSessionPath and session selectors when collapsed and avoids rebuilding unselected NearViewportWindows on selectedKey change', async () => {
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  const serverId = lifetime.scope.serverId;
  const sessionUtilsMod = await import('@/utils/sessions/sessionUtils');
  const formatPathMod = await import('@/utils/sessions/formatPathRelativeToHome');
  const row = createSessionFixture({
    id: 'collapsed-event-session',
    metadata: { ...createSessionFixture().metadata!, path: '/repo/project', homeDir: '/repo', flavor: 'claude' },
  });
  getStorage().setState((state) => ({
    sessionListRowsByServerId: {
      ...state.sessionListRowsByServerId,
      [serverId]: { ...state.sessionListRowsByServerId[serverId], [row.id]: row as unknown as SessionListRenderableSession },
    },
  }));
  const sessionFact = {
    key: 'collapsed-session-fact', kind: 'session', sessionId: row.id, event: 'parentTurnCompleted', turnId: 't-1',
    sourceRevision: 1, occurredAt: 500, coverage: 'live',
  } as const satisfies WorkflowActivityFact;
  const formatSpy = vi.spyOn(formatPathMod, 'formatSessionPath');
  const sessionNameSpy = vi.spyOn(sessionUtilsMod, 'getSessionName');
  try {
    const hook = await renderHook(() => useWorkflowEventPresentation(sessionFact, lifetime.scope, undefined, false, false));
    expect(formatSpy).toHaveBeenCalledTimes(0);
    sessionNameSpy.mockClear();
    formatSpy.mockClear();
    const unrelated = createSessionFixture({ id: 'unrelated-session', createdAt: 2 });
    await act(async () => {
      getStorage().getState().applySessions([unrelated]);
    });
    expect(formatSpy).toHaveBeenCalledTimes(0);
    expect(sessionNameSpy).toHaveBeenCalledTimes(0);
    expect(hook.getCurrent()?.lines.some(line => line.key === 'folder')).toBe(false);
    await hook.unmount();

    // Selecting one row in WorkflowEventsRows does not invalidate unaffected windows/rows.
    const { WorkflowEventsRows } = await import('./WorkflowEventsList');
    const { createWorkflowActivityProjection } = await import('@/sync/engine/workflows/workflowActivityProjection');
    const projection = createWorkflowActivityProjection();
    const keys = Array.from({ length: 6 }, (_, index) => `sel-event-${index}`);
    projection.apply(keys.map((key, index): WorkflowActivityFact => ({
      key, kind: 'session', sessionId: row.id, event: 'parentTurnCompleted', turnId: `turn-${index}`,
      coverage: 'live', occurredAt: 1000 - index, sourceRevision: index + 1,
    })));
    await vi.waitFor(() => expect(projection.getKeys()).toHaveLength(6));
    const feed = {
      projection, keys, getKeys: projection.getKeys, getRow: projection.getRow, subscribeRow: projection.subscribeRow,
      error: null, hasMore: false, loadingMore: false, loadMoreError: null, async loadMore() {}, async readPage() { return null; }, async retry() {},
      status: 'live' as const, listeningSince: 1000, retained: null, historyError: null,
    };
    const presentationSpy = vi.spyOn(await import('./useWorkflowEventPresentation'), 'useWorkflowEventPresentation');
    try {
      const renderRows = (selectedKey: string | null) => (
        <WorkflowEventsRows feed={feed} scope={lifetime.scope} filter="all" selectedKey={selectedKey}
          onSelect={() => {}} surface="plane" active testID="sel-events" />
      );
      const screen = await renderScreen(renderRows('sel-event-0'));
      try {
        // Spy calls during initial mount vs switching selection to sel-event-1:
        const deadlineMod = await import('@/hooks/session/sessionListRuntimeClock');
        const clockSpy = vi.spyOn(deadlineMod, 'useSessionListRuntimeDeadlineNowMs');
        clockSpy.mockClear();
        await screen.update(renderRows('sel-event-1'));
        expect(clockSpy).toHaveBeenCalledTimes(2);
        clockSpy.mockRestore();
      } finally { await screen.unmount(); }
    } finally { presentationSpy.mockRestore(); }
  } finally {
    formatSpy.mockRestore();
    sessionNameSpy.mockRestore();
  }
});

it('renders Load older events in WorkflowEventsRows, triggers loadMore, reflects loading/error states, and hides when exhausted', async () => {
  const { WorkflowEventsRows } = await import('./WorkflowEventsList');
  const { ToolbarButton } = await import('@/components/ui/buttons/ToolbarButton');
  const { createWorkflowActivityProjection } = await import('@/sync/engine/workflows/workflowActivityProjection');
  const { createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  const projection = createWorkflowActivityProjection();
  const run1 = createWorkflowRunSummaryFixture({ id: 'ui-ev-run-1', state: 'succeeded', createdAt: '2026-11-29T10:02:00.000Z', finishedAt: '2026-11-29T10:02:01.000Z' });
  const run2 = createWorkflowRunSummaryFixture({ id: 'ui-ev-run-2', state: 'failed', createdAt: '2026-11-29T10:01:00.000Z', finishedAt: '2026-11-29T10:01:01.000Z' });
  projection.applyRetained([run1]);
  await act(async () => { (await import('@/sync/engine/sessions/socketApplyFrame')).socketApplyFrame.flushNow(); });

  const loadMore = vi.fn(async () => {});
  const makeFeed = (overrides: Readonly<{ hasMore: boolean; loadingMore: boolean; loadMoreError: unknown; nextCursor?: string }>) => ({
    projection,
    keys: projection.getKeys(),
    getKeys: projection.getKeys,
    getRow: projection.getRow,
    subscribeRow: projection.subscribeRow,
    error: null,
    historyError: null,
    status: 'live' as const,
    listeningSince: 1000,
    retained: {
      runs: overrides.nextCursor ? [run1] : [run1, run2],
      metadataByRunId: {},
      projection: 'membership' as const,
      ...(overrides.nextCursor ? { nextCursor: overrides.nextCursor } : {}),
    },
    hasMore: overrides.hasMore,
    loadingMore: overrides.loadingMore,
    loadMoreError: overrides.loadMoreError,
    loadMore,
    async readPage() { return null; },
    async retry() {},
  });

  const screen = await renderScreen(
    <WorkflowEventsRows
      feed={makeFeed({ hasMore: true, loadingMore: false, loadMoreError: null, nextCursor: 'cursor-1' }) as never}
      scope={lifetime.scope}
      filter="all"
      selectedKey={null}
      onSelect={() => {}}
      surface="plane"
      active
      testID="events-paging"
    />,
  );
  try {
    const findLoadMore = () => screen.findAllByType(ToolbarButton)
      .find(button => button.props.testID === 'events-paging:load-more');
    expect(findLoadMore()).toBeDefined();
    expect(findLoadMore()!.props.busy).toBe(false);
    expect(findLoadMore()!.props.disabled).toBe(false);

    await act(async () => { findLoadMore()!.props.onPress(); });
    expect(loadMore).toHaveBeenCalledTimes(1);

    await screen.update(
      <WorkflowEventsRows
        feed={makeFeed({ hasMore: true, loadingMore: true, loadMoreError: null, nextCursor: 'cursor-1' }) as never}
        scope={lifetime.scope}
        filter="all"
        selectedKey={null}
        onSelect={() => {}}
        surface="plane"
        active
        testID="events-paging"
      />,
    );
    expect(findLoadMore()!.props.busy).toBe(true);
    expect(findLoadMore()!.props.disabled).toBe(true);

    await screen.update(
      <WorkflowEventsRows
        feed={makeFeed({ hasMore: true, loadingMore: false, loadMoreError: new Error('network'), nextCursor: 'cursor-1' }) as never}
        scope={lifetime.scope}
        filter="all"
        selectedKey={null}
        onSelect={() => {}}
        surface="plane"
        active
        testID="events-paging"
      />,
    );
    expect(findLoadMore()!.props.label).toBe(t('workflows.retry'));

    await screen.update(
      <WorkflowEventsRows
        feed={makeFeed({ hasMore: false, loadingMore: false, loadMoreError: null }) as never}
        scope={lifetime.scope}
        filter="all"
        selectedKey={null}
        onSelect={() => {}}
        surface="plane"
        active
        testID="events-paging"
      />,
    );
    expect(findLoadMore()).toBeUndefined();
  } finally {
    await screen.unmount();
  }
});
