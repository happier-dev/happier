import 'fake-indexeddb/auto';
import * as React from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { buildAutomationPluginEventOccurrenceEvidenceV1, deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { GITHUB_EVENT_SETUP_ACTIONS_V1, GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1 } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { FOLDER_FILE_ARRIVED_EVENT_REF_V1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';
import { AutomationDefinitionListRequestSchema, AutomationDefinitionListResponseSchema, AutomationRunCauseSchema, AutomationV3RunDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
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
import { createAutomationRunFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { t } from '@/text';
import { createSourceProducedMcpEventFixture } from './workflowMcpEvent.composed.testSupport';
import { readOfflineTriggerEventName } from '../triggers/readOfflineTriggerEventName';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
const routerPush = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: routerPush } }).module);

await initializeRealAppRuntimeForTests();
const { WorkflowEventDetailPage } = await import('./WorkflowEventDetail');
const { WorkflowLiveEventsPane } = await import('./WorkflowLiveEventsPane');
const { WorkflowEventsRows, useWorkflowEventsFeed } = await import('./WorkflowEventsList');
const { CollectionNavigationRow } = await import('@/components/ui/lists/collection/CollectionList');
const { PageHeader } = await import('@/components/ui/layout/PageHeader');
const { Item } = await import('@/components/ui/lists/Item');
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let disposeExecutor: (() => void) | undefined;
let workflowResponse: (actionId: string) => Promise<unknown>;
let sessionRequest: (url: RequestInfo | URL, init?: RequestInit) => Promise<Response | undefined>;
const pluginFact = { automationId: 'repository-workflow', runId: 'repository-run' };
const machineId = 'event-machine';

beforeAll(async () => { disposeExecutor = await installRealActionExecutorModuleLoader(); });
afterAll(() => disposeExecutor?.());
beforeEach(async () => {
  sessionRequest = async () => undefined;
  workflowResponse = async actionId => { throw new Error(`Unexpected Workflow HTTP request: ${actionId}`); };
  // Only external Home HTTP and Machine socket transport are fixtures; the complete UI read path stays real.
  const relay = await createExternalActionAccountHttpBoundary({ serverUrl: 'http://event-native-run.test',
    serverIdentityId: 'srv_event_native_run', accountId: 'event-account', machineId,
    actionId: 'execution.run.get', tokenEpoch: 0, execute: async () => { throw new Error('No execution demand'); } });
  const http = createWorkflowActionHttpTransport({ accountId: () => 'event-account', machineRows: () => [relay.machine],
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
        expect(payload.method).toBe(`${machineId}:${RPC_METHODS.CAPABILITIES_DESCRIBE}`);
        return { ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' },
          EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE, request.callId) };
      });
    },
    request: async (url, init) => await sessionRequest(url, init) ?? await relay.handle(new URL(String(url)), init)
      ?? await http.fetch(url, init),
  });
  const { sync } = await import('@/sync/sync');
  await sync.refreshMachines();
  await sync.resumeSync('server-reachable');
  const { apiSocket } = await import('@/sync/api/session/apiSocket');
  await new Promise<void>(resolve => {
    const stop = apiSocket.onStatusChange(status => { if (status === 'connected') { queueMicrotask(() => stop()); resolve(); } });
  });
});
afterEach(async () => { await standardCleanup(); await connection?.dispose(); connection = undefined; vi.restoreAllMocks(); });

it('hides the phone action bar when the expanded event is filtered out', async () => {
  workflowResponse = async actionId => actionId === 'workflow.trigger.list'
    ? { ok: true, result: { sets: [] } }
    : { ok: true, result: { runs: [], projection: 'activity', metadataByRunId: {} } };
  const events = await renderHook(() => useWorkflowEventsFeed(true));
  const projection = events.getCurrent().feed.projection;
  const event = { key: 'machine-came-online', kind: 'machine', machineId, event: 'online',
    sourceRevision: 1, occurredAt: Date.now(), coverage: 'live' } as const;
  await act(async () => { projection.apply([event]); });
  const screen = await renderScreen(<WorkflowLiveEventsPane active presentation="sheet" testID="phone-events"
    onClose={null} onAddTrigger={async () => undefined} hasTriggerRow={null} />);
  try {
    const rows = () => screen.findAllByType(CollectionNavigationRow);
    await expect.poll(() => rows().length).toBe(1);
    await screen.pressByTestIdAsync(rows()[0]!.props.testID);
    expect(screen.findByTestId('phone-events:add')).toBeTruthy();
    await screen.pressByTestIdAsync('phone-events:filter:session');
    expect(rows()).toHaveLength(0);
    expect(screen.findByTestId('phone-events:add')).toBeNull();
    expect(screen.findByTestId('phone-events:bar')).toBeNull();
    await screen.pressByTestIdAsync('phone-events:filter:all');
    expect(screen.findByTestId('phone-events:add')).toBeTruthy();
  } finally { await screen.unmount(); await events.unmount(); }
});

it('names retained History rows and the selected event from the same Workflow labels as Runs', async () => {
  const workflows = [
    { id: 'memory-upkeep', name: 'Memory upkeep' },
    { id: 'deploy-notes', name: 'Deploy notes' },
  ];
  const runs = workflows.map(({ id }, index) => createWorkflowRunSummaryFixture({
    id: `${id}-run`,
    origin: { kind: 'automation', automationId: id },
    state: 'failed',
    finishedAt: `2026-09-08T10:0${index + 1}:00.000Z`,
  }));
  const definitions = AutomationDefinitionListResponseSchema.parse({
    automations: workflows.map(workflow => ({ ...workflow, description: null, enabled: true,
      targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null,
      createdAt: 1, updatedAt: 1, assignments: [], triggers: [],
    })), nextCursor: null,
  });
  const labelReads: string[][] = [];
  sessionRequest = async (url, init) => {
    if (new URL(String(url)).pathname !== '/v3/automations/query') return undefined;
    const query = AutomationDefinitionListRequestSchema.safeParse(JSON.parse(String(init?.body)));
    if (!query.success || !query.data.automationIds) return undefined;
    const ids = query.data.automationIds;
    labelReads.push([...ids].sort());
    return Response.json({ ...definitions, automations: definitions.automations.filter(row => ids.includes(row.id)) });
  };
  workflowResponse = async actionId => actionId === 'workflow.trigger.list'
    ? { ok: true, result: { sets: [] } }
    : { ok: true, result: { runs, projection: 'activity', metadataByRunId: Object.fromEntries(runs.map(run => [
      run.id, { kind: 'unavailable', reason: 'content_unavailable' },
    ])) } };

  function History() {
    const { feed, scope } = useWorkflowEventsFeed(true);
    const [selectedKey, select] = React.useState<string | null>(null);
    return <>
      <WorkflowEventsRows feed={feed} scope={scope} filter="all" selectedKey={selectedKey} onSelect={select}
        surface="plane" active testID="history" />
      {selectedKey !== null && <WorkflowEventDetailPage eventKey={selectedKey} />}
    </>;
  }

  const screen = await renderScreen(<History />);
  try {
    const rows = () => screen.findAllByType(CollectionNavigationRow);
    await expect.poll(() => rows().map(row => row.props.title).sort()).toEqual(['Deploy notes', 'Memory upkeep']);
    const memory = rows().find(row => row.props.title === 'Memory upkeep');
    await screen.pressByTestIdAsync(memory!.props.testID);
    await expect.poll(() => screen.findAllByType(Item).find(row =>
      row.props.testID === 'workflow-events:detail:carries:workflow')?.props.detail).toBe('Memory upkeep');
    expect(labelReads).toEqual([['deploy-notes', 'memory-upkeep']]);
  } finally {
    await screen.unmount();
  }
});

it('names MCP rows by their kind and the Workflow they started, without private reads', async () => {
  const fixtures = await Promise.all(['incident', 'deployment', 'support'].map(serverId =>
    createSourceProducedMcpEventFixture({ serverId, serverTitle: `${serverId} desk` })));
  const summaries = fixtures.map((fixture, index) => {
    expect(readOfflineTriggerEventName(fixture.eventRef)).toBeNull();
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'pluginEvent', triggerRevision: 1, triggerId: fixture.triggerId,
      occurredAt: fixture.observed.occurredAt, occurrenceKey: fixture.occurrenceKey,
      evidence: { eventRef: fixture.eventRef, sourceSelectorId: fixture.sourceSelectorId } });
    return createWorkflowRunSummaryFixture({ id: `mcp-run-${index}`, state: 'succeeded',
      origin: { kind: 'automation', automationId: pluginFact.automationId, cause } });
  });
  const githubTriggerId = AutomationTriggerIdSchema.parse('github-push');
  const github = buildAutomationPluginEventOccurrenceEvidenceV1({
    eventRef: { pluginId: GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId, localId: GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1 },
    sourceSelectorId: '11111111-1111-4111-8111-111111111111', occurredAt: 1_000, occurrenceId: 'github-push-1',
    payload: { ref: 'refs/heads/main' },
  });
  const githubCause = AutomationRunCauseSchema.parse({
    kind: 'trigger', triggerKind: 'pluginEvent', triggerRevision: 1, triggerId: githubTriggerId,
    occurredAt: github.occurredAt, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: githubTriggerId, evidence: github }),
    evidence: { eventRef: github.eventRef, sourceSelectorId: github.sourceSelectorId },
  });
  const githubRun = createWorkflowRunSummaryFixture({ id: 'github-run', state: 'succeeded',
    origin: { kind: 'automation', automationId: pluginFact.automationId, cause: githubCause } });
  workflowResponse = async actionId => actionId === 'workflow.trigger.list'
    ? { ok: true, result: { sets: [] } }
    : { ok: true, result: { runs: [...summaries, githubRun], metadataByRunId: {}, projection: 'activity' } };
  const definitions = AutomationDefinitionListResponseSchema.parse({ automations: [{ id: pluginFact.automationId, name: 'Incident intake',
    description: null, enabled: true, targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null,
    createdAt: 1, updatedAt: 1, assignments: [], triggers: [] }], nextCursor: null });
  sessionRequest = async url => new URL(String(url)).pathname === '/v3/automations/query' ? Response.json(definitions) : undefined;
  const { sync } = await import('@/sync/sync');
  const sourceReads = vi.spyOn(sync, 'getAutomationPluginEventEditSeeds');
  function Events() {
    const { feed, scope } = useWorkflowEventsFeed(true);
    return <WorkflowEventsRows feed={feed} scope={scope} filter="all" selectedKey={null} onSelect={() => {}}
      surface="plane" active testID="source-produced-events" />;
  }
  const screen = await renderScreen(<Events />);
  const rows = () => screen.findAllByType(CollectionNavigationRow);
  await expect.poll(() => rows().filter(row => row.props.title === t('workflows.events.mcpEvent')).map(row => row.props.subtitle))
    .toEqual(['Incident intake', 'Incident intake', 'Incident intake']);
  const githubRow = rows().find(row => row.props.title !== t('workflows.events.mcpEvent'));
  expect(githubRow?.props.subtitle).toContain('GitHub');
  expect(githubRow?.props.subtitle).toContain('Incident intake');
  for (const fixture of fixtures) expect(screen.getTextContent()).not.toContain(fixture.eventRef.localId);
  expect(sourceReads).not.toHaveBeenCalled();
  await screen.unmount();
});

it('names a source-produced selected MCP Event from its one private occurrence read after settling', async () => {
  const fixture = await createSourceProducedMcpEventFixture({ serverId: 'incident-server', serverTitle: 'Incident desk' });
  expect(readOfflineTriggerEventName(fixture.eventRef)).toBeNull();
  const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'pluginEvent', triggerRevision: 1, triggerId: fixture.triggerId,
    occurredAt: fixture.observed.occurredAt, occurrenceKey: fixture.occurrenceKey,
    evidence: { eventRef: fixture.eventRef, sourceSelectorId: fixture.sourceSelectorId } });
  const row = createAutomationRunFixture({ id: pluginFact.runId, automationId: pluginFact.automationId,
    cause, triggerId: fixture.triggerId, state: 'succeeded' });
  const detail = AutomationV3RunDetailSchema.parse({ ...row,
    triggerEvidenceEnvelope: JSON.stringify({ t: 'plain', v: fixture.evidence }),
    executionInputEnvelope: null, resultEnvelope: null, errorDetailEnvelope: null,
    legacySummaryCiphertext: null, executionNativeRunId: null, executionNativeCallId: null,
    executionNativeSidechainId: null, events: [] });
  const detailRequested = createDeferred<void>();
  const releaseDetail = createDeferred<void>();
  let occurrenceReads = 0;
  sessionRequest = async url => {
    if (new URL(String(url)).pathname === `/v3/automations/${pluginFact.automationId}/runs/${pluginFact.runId}`) {
      occurrenceReads += 1;
      detailRequested.resolve();
      await releaseDetail.promise;
      return Response.json(detail);
    }
    return undefined;
  };
  const summary = createWorkflowRunSummaryFixture({ id: pluginFact.runId, state: 'running',
    origin: { kind: 'automation', automationId: pluginFact.automationId, cause } });
  workflowResponse = async actionId => actionId === 'workflow.trigger.list'
    ? { ok: true, result: { sets: [] } }
    : { ok: true, result: { runs: [summary], metadataByRunId: {}, projection: 'activity' } };
  const screen = await renderScreen(<WorkflowEventDetailPage eventKey={`pluginEvent:${fixture.occurrenceKey}`} />);
  try {
    await detailRequested.promise;
    const header = () => screen.findAllByType(PageHeader).find(node => node.props.testID === 'workflow-events:detail:header')?.props.title;
    expect(header()).toBe(t('workflows.events.mcpEvent'));
    expect(screen.getTextContent()).not.toContain(fixture.eventRef.localId);
    await act(async () => { releaseDetail.resolve(); });
    await expect.poll(header).toBe('incident.opened');
    expect(occurrenceReads).toBe(1);
    await screen.pressByTestIdAsync('workflow-events:detail:open');
    expect(new URL(routerPush.mock.lastCall?.[0], 'http://event-native-run.test').pathname)
      .toBe(`/workflows/runs/${pluginFact.runId}`);
  } finally {
    releaseDetail.resolve();
    await screen.unmount();
  }
});

function installFolderArrivals(files: readonly Readonly<{ runId: string; relativePath: string; sizeBytes: number; locked?: boolean }>[]) {
  const triggerId = AutomationTriggerIdSchema.parse('watched-folder');
  const arrivals = files.map(({ runId, relativePath, sizeBytes, locked }, index) => {
    const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({ eventRef: FOLDER_FILE_ARRIVED_EVENT_REF_V1,
      sourceSelectorId: '11111111-1111-4111-8111-111111111111', occurredAt: 1_000 + index, occurrenceId: `arrival-${index}`,
      payload: { relativePath, sizeBytes, arrivedAt: 1_000 + index, sourceInstanceId: 'folder-1' } });
    const occurrenceKey = deriveAutomationOccurrenceKeyV1({ triggerId, evidence });
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'pluginEvent', triggerRevision: 1, triggerId,
      occurredAt: evidence.occurredAt, occurrenceKey, evidence: { eventRef: evidence.eventRef, sourceSelectorId: evidence.sourceSelectorId } });
    const row = createAutomationRunFixture({ id: runId, automationId: pluginFact.automationId, cause, triggerId, state: 'succeeded' });
    const detail = AutomationV3RunDetailSchema.parse({ ...row,
      triggerEvidenceEnvelope: JSON.stringify(locked ? { t: 'encrypted', c: 'sealed-elsewhere' } : { t: 'plain', v: evidence }),
      executionInputEnvelope: null, resultEnvelope: null, errorDetailEnvelope: null, legacySummaryCiphertext: null,
      executionNativeRunId: null, executionNativeCallId: null, executionNativeSidechainId: null, events: [] });
    return { runId, detail, eventKey: `pluginEvent:${occurrenceKey}`, summary: createWorkflowRunSummaryFixture({ id: runId, state: 'succeeded',
      origin: { kind: 'automation', automationId: pluginFact.automationId, cause } }) };
  });
  const reads: string[] = [];
  sessionRequest = async url => {
    const arrival = arrivals.find(({ runId }) =>
      new URL(String(url)).pathname === `/v3/automations/${pluginFact.automationId}/runs/${runId}`);
    if (!arrival) return undefined;
    reads.push(arrival.runId);
    return Response.json(arrival.detail);
  };
  workflowResponse = async actionId => actionId === 'workflow.trigger.list'
    ? { ok: true, result: { sets: [] } }
    : { ok: true, result: { runs: arrivals.map(arrival => arrival.summary), metadataByRunId: {}, projection: 'activity' } };
  return { arrivals, reads };
}

it('names each arrived file in its row and opens it once, however often the list renders', async () => {
  const { reads } = installFolderArrivals([
    { runId: 'arrival-a', relativePath: 'march/invoice-0412.pdf', sizeBytes: 2_100_000 },
    { runId: 'arrival-b', relativePath: 'receipt.pdf', sizeBytes: 840 },
    { runId: 'arrival-c', relativePath: 'secret.pdf', sizeBytes: 10, locked: true },
  ]);
  function Events({ render }: { render: number }) {
    const { feed, scope } = useWorkflowEventsFeed(true);
    return <WorkflowEventsRows key={render < 2 ? 'first' : 'reopened'} feed={feed} scope={scope} filter="all" selectedKey={null}
      onSelect={() => {}} surface="plane" active testID="arrivals" />;
  }
  const screen = await renderScreen(<Events render={0} />);
  const titles = () => screen.findAllByType(CollectionNavigationRow).map(row => row.props.title).sort();
  const named = [t('workflows.events.fileArrived', { file: 'invoice-0412.pdf' }), t('workflows.events.fileArrived', { file: 'receipt.pdf' }),
    readOfflineTriggerEventName(FOLDER_FILE_ARRIVED_EVENT_REF_V1)].sort();
  await expect.poll(titles).toEqual(named);
  // The one whose content does not open here says so instead of looking like any other arrival.
  await expect.poll(() => screen.getTextContent()).toContain(t('workflows.events.contentLocked'));
  expect(screen.getTextContent()).not.toContain('secret.pdf');
  expect([...reads].sort()).toEqual(['arrival-a', 'arrival-b', 'arrival-c']);
  await screen.update(<Events render={1} />);
  expect(reads).toHaveLength(3);
  // Mounted again, an opened arrival is named at once from the first read.
  await screen.update(<Events render={2} />);
  await expect.poll(titles).toEqual(named);
  expect(reads.filter(runId => runId !== 'arrival-c')).toHaveLength(2);
  await screen.unmount();
});

it('shows the file, folder and size of a selected arrival, and what is locked when it cannot be opened', async () => {
  const { arrivals } = installFolderArrivals([
    { runId: 'arrival-a', relativePath: 'march/budget\\draft.pdf', sizeBytes: 2_100_000 },
    { runId: 'arrival-c', relativePath: 'secret.pdf', sizeBytes: 10, locked: true },
  ]);
  const screen = await renderScreen(<WorkflowEventDetailPage eventKey={arrivals[0]!.eventKey} />);
  const header = () => screen.findAllByType(PageHeader).find(node => node.props.testID === 'workflow-events:detail:header')?.props.title;
  const carried = (key: string) => screen.findAllByType(Item).find(row => row.props.testID === `workflow-events:detail:carries:${key}`)?.props;
  await expect.poll(header).toBe(t('workflows.events.fileArrived', { file: 'budget\\draft.pdf' }));
  expect(carried('file')?.detail).toBe('march/budget\\draft.pdf');
  expect(carried('source')?.title).toBe(t('workflows.events.folder'));
  expect(carried('size')?.detail).toMatch(/2/);
  await screen.update(<WorkflowEventDetailPage eventKey={arrivals[1]!.eventKey} />);
  await expect.poll(() => carried('file')?.detail).toBe(t('workflows.events.contentLocked'));
  expect(header()).toBe(readOfflineTriggerEventName(FOLDER_FILE_ARRIVED_EVENT_REF_V1));
  expect(carried('size')).toBeUndefined();
  await screen.unmount();
});
