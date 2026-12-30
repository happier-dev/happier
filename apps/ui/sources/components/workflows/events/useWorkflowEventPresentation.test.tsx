import 'fake-indexeddb/auto';
import * as React from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { ExecutionRunGetResponseSchema, ExecutionRunPublicStateSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { SESSION_CONSUMPTION_REPLACE_EVENT, SessionConsumptionReplaceV1Schema } from '@happier-dev/protocol/sessions';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { AutomationDefinitionDetailSchema, AutomationRunCauseSchema, AutomationV3RunDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationOccurrenceKeyV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { act, createDeferred, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createWorkflowActionHttpTransport } from '@/dev/testkit/fixtures/workflowActionHttpTransport';
import { EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE } from '@/dev/testkit/fixtures/executionRunCapabilitiesDescribe';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import type { WorkflowActivityFact, WorkflowActivityLiveFact } from '@/sync/domains/workflows/workflowActivityTypes';
import { createMachineExecutionRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { notifyExecutionRunActivity } from '@/sync/runtime/executionRuns/executionRunActivityBus';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { t } from '@/text';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createAutomationRunFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createWorkflowActivityProjection } from '@/sync/engine/workflows/workflowActivityProjection';
import { createSocketApplyFrameScheduler } from '@/sync/engine/sessions/socketApplyFrame';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { getStorage } from '@/sync/domains/state/storageStore';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { buildSessionListRenderableFromSession, type SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';

import { useWorkflowEventFact, useWorkflowEventPresentation } from './useWorkflowEventPresentation';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
const routerPush = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: routerPush } }).module);

await initializeRealAppRuntimeForTests();
const { WorkflowOccurrenceRunDetails } = await import('../run/WorkflowOccurrenceRunContent');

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
  await connectEventAccount();
});

async function connectEventAccount() {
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
}
afterEach(async () => { await standardCleanup(); await connection?.dispose(); connection = undefined; vi.restoreAllMocks(); });

it('provides a way back from a cold phone Event without destination history', async () => {
  workflowResponse = async actionId => actionId === 'workflow.trigger.list'
    ? { ok: true, result: { sets: [] } }
    : { ok: true, result: { runs: [], metadataByRunId: {}, projection: 'activity' } };
  const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
  const { WorkflowsEventDetail } = await import('./WorkflowsEventsDestination');
  const replace = vi.fn();
  const screen = await renderScreen(<DestinationInstanceHost tabId="cold-event"
    ref={{ kind: 'workflows', params: { eventKey: 'cold-event', workspacePathname: '/workflows/events/cold-event' } }}
    pathname="/workflows/events/cold-event" focused visible phone
    navigation={{ push: routerPush, replace, back: vi.fn(), canGoBack: () => false }}>
    <WorkflowsEventDetail />
  </DestinationInstanceHost>);
  await screen.pressByTestIdAsync('workflow-event-back');
  expect(replace).toHaveBeenCalledWith('/workflows/events');
  await screen.unmount();
});

const parsedPluginCause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'pluginEvent',
  triggerId: 'repository-event', triggerRevision: 1, occurrenceKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', occurredAt: 200,
  evidence: { eventRef: { pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1, localId: 'mcp/customer-portal/build-ready' },
    sourceSelectorId: '11111111-1111-4111-8111-111111111111' } });
if (parsedPluginCause.kind !== 'trigger' || parsedPluginCause.triggerKind !== 'pluginEvent') throw new Error('Expected plugin cause');
const pluginCause = parsedPluginCause;
const pluginFact = { key: 'repository-event', kind: 'pluginEvent', automationId: 'repository-workflow', runId: 'repository-run',
  sourceRevision: 1, occurredAt: 200, coverage: 'retained', cause: pluginCause } as const satisfies WorkflowActivityFact;

function installPluginSource(displayLabel: string | null) {
  const definition = AutomationDefinitionDetailSchema.parse({ id: pluginFact.automationId, name: 'Repository review', description: null,
    enabled: true, targetType: 'existingSession', existingSessionId: 'review-session', templateVersion: 1,
    templateCiphertext: '{}', lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [],
    triggers: [{ id: pluginCause.triggerId, revision: 1, enabled: true, createdAt: 1, updatedAt: 1,
      kind: 'pluginEvent', eventRef: pluginCause.evidence.eventRef, sourceSelectorId: pluginCause.evidence.sourceSelectorId,
      sourceContractVersion: 1, sourceStatus: null, sourceCatalogStatus: null,
      observation: { kind: 'checkpointedPull', watcher: { machineId: source.machineId, machineInstallationId: 'event-installation',
        pluginId: pluginCause.evidence.eventRef.pluginId, materializationId: 'repository-watcher' } },
      triggerDefinitionEnvelope: displayLabel === null ? '{}' : JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, automationId: pluginFact.automationId, triggerId: pluginCause.triggerId, triggerRevision: 1,
          triggerKind: 'pluginEvent', eventRef: pluginCause.evidence.eventRef, sourceSelectorId: pluginCause.evidence.sourceSelectorId },
        definition: { v: 1, sourceInstanceId: 'repository:42', sourceConfig: {}, displayLabel,
          filter: null, maximumObservationAgeMs: null } })) }],
  });
  const sourceReads: string[] = [];
  sessionRequest = async url => {
    const path = new URL(String(url)).pathname;
    if (path === `/v3/automations/${pluginFact.automationId}`) { sourceReads.push(path); return Response.json(definition); }
    if (path === '/v1/account/encryption/currentness') sourceReads.push(path);
    return undefined;
  };
  return sourceReads;
}

it('names each saved folder before opening settings, including after reopening the workflow', async () => {
  const { WorkflowTriggerSection } = await import('../triggers/WorkflowTriggerSection');
  const { FOLDER_FILE_ARRIVED_EVENT_REF_V1: eventRef } = await import('@happier-dev/protocol/plugins/events/machineServiceObservationV1');
  const { WorkflowTriggerSetV1Schema } = await import('@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1');
  const { AutomationTriggerIdSchema } = await import('@happier-dev/protocol/automations/automationTriggerIdentity');
  const { AutomationSourceSelectorIdV1Schema } = await import('@happier-dev/protocol/automations/automationEventDeclarationV1');
  const automationId = 'folder-automation';
  const labels = ['Incoming invoices', 'Signed agreements'];
  const triggers = labels.map((displayLabel, index) => {
    const triggerId = AutomationTriggerIdSchema.parse(`folder-${index}`);
    const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(`00000000-0000-4000-8000-00000000000${index + 1}`);
    return {
      id: triggerId, revision: 1, enabled: true, createdAt: 1, updatedAt: 1, kind: 'pluginEvent' as const,
      eventRef, sourceSelectorId, sourceContractVersion: 1, sourceStatus: null, sourceCatalogStatus: null,
      observation: { kind: 'checkpointedPull', watcher: { machineId: source.machineId, machineInstallationId: 'event-installation',
        pluginId: eventRef.pluginId, materializationId: 'folder-watcher' } },
      triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, automationId, triggerId, triggerRevision: 1, triggerKind: 'pluginEvent', eventRef, sourceSelectorId },
        definition: { v: 1, sourceInstanceId: triggerId, sourceConfig: { directoryPath: `/files/${displayLabel}` },
          displayLabel, filter: null, maximumObservationAgeMs: null } })),
    };
  });
  const definition = AutomationDefinitionDetailSchema.parse({ id: automationId, name: 'Folder watchers', description: null,
    enabled: true, targetType: 'existingSession', existingSessionId: 'review-session', templateVersion: 1,
    templateCiphertext: '{}', lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [], triggers });
  sessionRequest = async url => new URL(String(url)).pathname === `/v3/automations/${automationId}`
    ? Response.json(definition) : undefined;
  const set = WorkflowTriggerSetV1Schema.parse({ automationId, revision: 1, enabled: true, health: 'available',
    target: { kind: 'workflow', ref: '00000000-0000-4000-8000-000000000003' }, triggers });
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  for (const presentation of ['sentence', undefined] as const) {
    const screen = await renderScreen(<WorkflowTriggerSection testIDPrefix="saved-folders" set={set} presentation={presentation}
      draft={{ adds: [], updates: {}, removes: [] }} onChangeDraft={vi.fn()} status="ready" onRetry={vi.fn()}
      accountLifetime={lifetime} whereTarget={null} whereSummary={null} inputs={[]} />);
    try {
      await vi.waitFor(() => {
        for (const label of labels) expect(screen.getTextContent()).toContain(label);
      });
    } finally { await screen.unmount(); }
  }
});

it('names the selected Event from its authorized MCP source while list rows do no private reads', async () => {
  const sourceReads = installPluginSource('Acme · Customer portal');
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  const { sync } = await import('@/sync/sync');
  const seeds = await sync.getAutomationPluginEventEditSeeds([{ automationId: pluginFact.automationId,
    triggerId: pluginCause.triggerId }], undefined, { accountLifetime: lifetime });
  expect(seeds?.[0]?.source.displayLabel).toBe('Acme · Customer portal');
  sourceReads.length = 0;
  // Observe real private openings: pushed Account currentness can satisfy them without another HTTP read.
  const sourceOpenings = vi.spyOn(sync, 'getAutomationPluginEventEditSeeds');
  // Frame delivery is the OS boundary; projection and scheduling/retention stay real.
  const scheduler = createSocketApplyFrameScheduler({ requestFrame: () => () => {}, isPainting: () => true });
  const projection = createWorkflowActivityProjection(scheduler);
  const summary = createWorkflowRunSummaryFixture({ id: pluginFact.runId, state: 'running',
    origin: { kind: 'automation', automationId: pluginFact.automationId, cause: pluginCause } });
  projection.applyRetained([summary]);
  scheduler.flushNow();
  const eventKey = projection.getKeys()[0]!;
  const hook = await renderHook(({ details, key }: { details: boolean; key: string }) => {
    const observed = useWorkflowEventFact(projection, key);
    return useWorkflowEventPresentation(observed, lifetime.scope, undefined, true, details);
  }, { initialProps: { details: false, key: eventKey } });
  expect(sourceReads).toEqual([]);
  expect(sourceOpenings).not.toHaveBeenCalled();
  await hook.rerender({ details: true, key: eventKey });
  await expect.poll(() => hook.getCurrent()?.subtitle).toBe('Acme · Customer portal');
  expect(hook.getCurrent()?.lines).toContainEqual(expect.objectContaining({ key: 'source', value: 'Acme · Customer portal' }));
  expect(hook.getCurrent()).toMatchObject({ technicalLines: [expect.objectContaining({ value: pluginCause.evidence.sourceSelectorId })] });
  expect(sourceOpenings).toHaveBeenCalledTimes(1);
  const selected = projection.getRow(eventKey);
  await act(async () => {
    // The real summary decoder reconstructs cause; projection retention keeps this Event's identity.
    projection.applyRetained([createWorkflowRunSummaryFixture({ ...summary, revision: 2 })]);
    projection.apply([{ key: 'another-machine-event', kind: 'machine', machineId: 'another-machine',
      event: 'online', sourceRevision: 1, occurredAt: 400, coverage: 'live' }]);
    scheduler.flushNow();
  });
  expect(projection.getRow(eventKey)).toBe(selected);
  await hook.rerender({ details: true, key: eventKey });
  expect(sourceOpenings).toHaveBeenCalledTimes(1);
  const nextCause = { ...pluginCause, occurrenceKey: AutomationOccurrenceKeyV1Schema.parse('BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA') };
  await act(async () => {
    projection.applyRetained([createWorkflowRunSummaryFixture({ ...summary, id: 'next-repository-run',
      origin: { kind: 'automation', automationId: pluginFact.automationId, cause: nextCause } })]);
    scheduler.flushNow();
  });
  await hook.rerender({ details: true, key: `pluginEvent:${nextCause.occurrenceKey}` });
  await expect.poll(() => sourceOpenings.mock.calls.length).toBe(2);
  await act(async () => {
    await connection?.dispose();
    connection = undefined;
    await connectEventAccount();
  });
  expect(captureActiveServerAccountScopeLifetime()).not.toBe(lifetime);
  await expect.poll(() => hook.getCurrent()?.subtitle).toBe('Acme · Customer portal');
  // The retired binding's answer is not reused by the new Account lifetime.
  expect(sourceOpenings).toHaveBeenCalledTimes(3);
  await hook.unmount();
  projection.dispose();
});

it('shows the same authorized source on the linked Run and keeps its id in technical details', async () => {
  installPluginSource('Acme · Customer portal');
  const sourceRequest = sessionRequest;
  let row = createAutomationRunFixture({ id: pluginFact.runId, automationId: pluginFact.automationId,
    cause: pluginCause, triggerId: pluginCause.triggerId, state: 'succeeded' });
  const detail = AutomationV3RunDetailSchema.parse({ ...row, triggerEvidenceEnvelope: null,
    executionInputEnvelope: null, resultEnvelope: null, errorDetailEnvelope: null,
    legacySummaryCiphertext: null, executionNativeRunId: null, executionNativeCallId: null,
    executionNativeSidechainId: null, events: [] });
  sessionRequest = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === `/v3/automations/${pluginFact.automationId}/runs/${pluginFact.runId}`) return Response.json(detail);
    if (path === `/v3/automations/${pluginFact.automationId}/runs`) return Response.json({ runs: [row], nextCursor: null });
    return sourceRequest(url, init);
  };
  const { sync } = await import('@/sync/sync');
  await sync.fetchAutomationRuns(pluginFact.automationId);
  const sourceOpenings = vi.spyOn(sync, 'getAutomationPluginEventEditSeeds');
  const screen = await renderScreen(<WorkflowOccurrenceRunDetails target={{ kind: 'occurrence', automationId: pluginFact.automationId, runId: pluginFact.runId }}
    serverId={null} active />);
  await expect.poll(() => screen.getTextContent()).toContain('Acme · Customer portal');
  expect(sourceOpenings).toHaveBeenCalledTimes(1);
  const runKey = workflowRunStoreKey(row.id, captureActiveServerAccountScopeLifetime()!.scope);
  const previousCause = getStorage().getState().workflowRunsById[runKey]?.automation?.cause;
  expect(previousCause).toEqual(pluginCause);
  await act(async () => {
    row = createAutomationRunFixture({ ...row, revision: row.revision + 1, updatedAt: row.updatedAt + 1 });
    await sync.fetchAutomationRuns(pluginFact.automationId);
  });
  const nextCause = getStorage().getState().workflowRunsById[runKey]?.automation?.cause;
  expect(nextCause).toEqual(previousCause);
  expect(nextCause).not.toBe(previousCause);
  expect(sourceOpenings).toHaveBeenCalledTimes(1);
  expect(screen.getTextContent()).not.toContain(pluginCause.evidence.sourceSelectorId);
  await screen.pressByTestIdAsync('automation-run-cause-technical.header');
  expect(screen.getTextContent()).toContain(pluginCause.evidence.sourceSelectorId);
  await screen.unmount();
});

it('shows the authorized source on the retained MCP Event detail page and preserves its occurrence Run link', async () => {
  installPluginSource('Customer portal MCP');
  const sourceRequest = sessionRequest;
  const row = createAutomationRunFixture({ id: pluginFact.runId, automationId: pluginFact.automationId,
    cause: pluginCause, triggerId: pluginCause.triggerId, state: 'succeeded' });
  const detail = AutomationV3RunDetailSchema.parse({ ...row, triggerEvidenceEnvelope: null,
    executionInputEnvelope: null, resultEnvelope: null, errorDetailEnvelope: null,
    legacySummaryCiphertext: null, executionNativeRunId: null, executionNativeCallId: null,
    executionNativeSidechainId: null, events: [] });
  sessionRequest = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === `/v3/automations/${pluginFact.automationId}/runs/${pluginFact.runId}`) return Response.json(detail);
    return sourceRequest(url, init);
  };
  const summary = createWorkflowRunSummaryFixture({ id: pluginFact.runId, state: 'running',
    origin: { kind: 'automation', automationId: pluginFact.automationId, cause: pluginCause } });
  workflowResponse = async actionId => {
    if (actionId === 'workflow.trigger.list') return { ok: true, result: { sets: [] } };
    expect(actionId).toBe('workflow.run.list');
    return { ok: true, result: { runs: [summary], metadataByRunId: {}, projection: 'activity' } };
  };
  const { WorkflowEventDetailPage } = await import('./WorkflowEventDetail');
  const screen = await renderScreen(<WorkflowEventDetailPage eventKey={`pluginEvent:${pluginCause.occurrenceKey}`} />);
  await expect.poll(() => screen.getTextContent()).toContain('Customer portal MCP');
  expect(screen.getTextContent()).not.toContain(pluginCause.evidence.sourceSelectorId);
  await screen.pressByTestIdAsync('workflow-events:detail:open');
  const route = new URL(routerPush.mock.lastCall?.[0], 'http://event-native-run.test');
  expect(route.pathname).toBe(`/workflows/runs/${pluginFact.runId}`);
  expect(route.searchParams.get('target')).toBe('occurrence');
  expect(route.searchParams.get('automationId')).toBe(pluginFact.automationId);
  expect(route.searchParams.get('serverId')).toBe(captureActiveServerAccountScopeLifetime()!.scope.serverId);
  await screen.pressByTestIdAsync('workflow-events:detail:technical.header');
  expect(screen.getTextContent()).toContain(pluginCause.evidence.sourceSelectorId);
  await screen.unmount();
});

it('uses an honest unavailable source when its private definition cannot be opened', async () => {
  installPluginSource(null);
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  const hook = await renderHook(() => useWorkflowEventPresentation(pluginFact, lifetime.scope, undefined, true, true));
  await expect.poll(() => hook.getCurrent()?.lines.find(line => line.key === 'source')?.value)
    .toBe(t('automations.form.trigger.sourceUnavailable'));
});

it('never opens a retained source for a different Account', async () => {
  const sourceReads = installPluginSource('Private connection');
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  const { sync } = await import('@/sync/sync');
  const sourceOpenings = vi.spyOn(sync, 'getAutomationPluginEventEditSeeds');
  const hook = await renderHook(() => useWorkflowEventPresentation(pluginFact,
    { ...lifetime.scope, accountId: 'another-account' }, undefined, true, true));
  await flushHookEffects();
  expect(sourceOpenings).not.toHaveBeenCalled();
  expect(hook.getCurrent()?.lines.find(line => line.key === 'source')?.value)
    .toBe(t('automations.form.trigger.sourceUnavailable'));
  expect(hook.getCurrent()?.subtitle).toBeNull();
  expect(sourceReads).toEqual([]);
});

it('does not name a retained Event when its trigger revision no longer matches', async () => {
  installPluginSource('New connection');
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  const retained = { ...pluginFact, cause: { ...pluginCause, triggerRevision: 0 } };
  const hook = await renderHook(() => useWorkflowEventPresentation(retained, lifetime.scope, undefined, true, true));
  await expect.poll(() => hook.getCurrent()?.lines.find(line => line.key === 'source')?.value)
    .toBe(t('automations.form.trigger.sourceUnavailable'));
  expect(hook.getCurrent()?.subtitle).not.toBe('New connection');
});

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

it('opens one event-seeded authoring entry from the mounted Event detail', async () => {
  workflowResponse = async actionId => actionId === 'workflow.trigger.list'
    ? { ok: true, result: { sets: [] } }
    : { ok: true, result: { runs: [], metadataByRunId: {}, projection: 'activity' } };
  const { WorkflowEventDetailPage } = await import('./WorkflowEventDetail');
  const { useWorkflowEventsFeed } = await import('./WorkflowEventsList');
  const { WorkflowSentenceBuilder } = await import('../sentence/WorkflowSentenceBuilder');
  const events = await renderHook(() => useWorkflowEventsFeed(true));
  const projection = events.getCurrent().feed.projection;
  const event = { key: 'automate-machine-online', kind: 'machine', machineId: source.machineId, event: 'online',
    sourceRevision: 1, occurredAt: Date.now(), coverage: 'live' } as const satisfies WorkflowActivityFact;
  projection.apply([event]);
  await vi.waitFor(() => expect(projection.getRow(event.key)).toEqual(event));
  const detail = await renderScreen(<WorkflowEventDetailPage eventKey={event.key} />);

  await vi.waitFor(() => expect(detail.findByTestId('workflow-events:detail:automate')).not.toBeNull());
  expect(detail.findByTestId('workflow-events:detail:make')).toBeNull();
  expect(detail.getTextContent()).toContain(t('workflows.events.automate'));
  await detail.pressByTestIdAsync('workflow-events:detail:automate');
  const [builder] = detail.findAllByType(WorkflowSentenceBuilder);
  expect(builder?.props.intent.nativeEvent).toMatchObject({ machineId: source.machineId });
  await detail.unmount();
  await events.unmount();
});

it('groups filtered retained Events under their local calendar days', async () => {
  const { WorkflowEventsRows } = await import('./WorkflowEventsList');
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const runs = [today, yesterday].map((date, index) => createWorkflowRunSummaryFixture({
    id: `grouped-event-${index}`, state: 'succeeded', createdAt: date.toISOString(), finishedAt: date.toISOString(),
  }));
  const projection = createWorkflowActivityProjection();
  projection.applyRetained(runs);
  await vi.waitFor(() => expect(projection.getKeys()).toHaveLength(2));
  const [todayKey, yesterdayKey] = projection.getKeys();
  function Events() {
    const keys = React.useSyncExternalStore(projection.subscribeKeys, projection.getKeys);
    return <WorkflowEventsRows
      feed={{ projection, keys, getKeys: projection.getKeys, getRow: projection.getRow,
        subscribeRow: projection.subscribeRow, status: 'live', listeningSince: Date.now(), retained: null, error: null,
        historyError: null, hasMore: false, loadingMore: false, loadMoreError: null,
        async loadMore() {}, async readPage() { return null; }, async retry() {} }}
      scope={null} filter="run" selectedKey={null} onSelect={() => {}} surface="plane" active={false} testID="dated-events" />;
  }
  const screen = await renderScreen(<Events />);
  const headings = screen.getTextContent();
  expect(headings).toContain(t('sessionHistory.today'));
  expect(headings).toContain(t('sessionHistory.yesterday'));
  expect(headings.indexOf(t('sessionHistory.today'))).toBeLessThan(headings.indexOf(t('sessionHistory.yesterday')));
  expect(screen.findByTestId(`dated-events:row:${todayKey}`)).not.toBeNull();
  expect(screen.findByTestId(`dated-events:row:${yesterdayKey}`)).not.toBeNull();
  await act(async () => {
    projection.applyRetained([{ ...runs[1]!, finishedAt: new Date(today.getTime() - 60_000).toISOString() }]);
  });
  await vi.waitFor(() => expect(screen.getTextContent()).not.toContain(t('sessionHistory.yesterday')));
  expect(projection.getKeys()).toEqual([todayKey, yesterdayKey]);
  await screen.unmount();
  projection.dispose();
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

it('shows why a Run skipped when live Activity arrives before History', async () => {
  const { useWorkflowActivityFeed } = await import('@/sync/domains/workflows/useWorkflowActivityFeed');
  const { workflowRunRowFromSummary } = await import('@/sync/store/domains/workflowRuns');
  const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
  const { socketApplyFrame } = await import('@/sync/engine/sessions/socketApplyFrame');
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  const historyRequested = createDeferred<void>();
  const releaseHistory = createDeferred<void>();
  const finishedAt = new Date(Date.now() + 1000).toISOString();
  const skipped = createWorkflowRunSummaryFixture({ id: 'events-skipped-before-history', ownerAccountId: 'event-account',
    state: 'skipped', skippedReason: 'unchanged', revision: 2, finishedAt, updatedAt: finishedAt });
  workflowResponse = async actionId => {
    expect(actionId).toBe('workflow.run.list');
    historyRequested.resolve();
    await releaseHistory.promise;
    return { ok: true, result: { runs: [skipped], metadataByRunId: {}, projection: 'activity' } };
  };
  const feed = await renderHook(() => useWorkflowActivityFeed({ lifetime, active: true }));
  try {
    await historyRequested.promise;
    await act(async () => {
      getStorage().getState().upsertWorkflowRuns([workflowRunRowFromSummary(skipped)], lifetime.scope);
      publishHomeAccountChange(lifetime.scope.serverId, [`workflow-run:${skipped.id}`], { workflowRunsMaterialized: true });
      socketApplyFrame.flushNow();
    });
    expect(feed.getCurrent().retained).toBeNull();
    const projection = feed.getCurrent().projection;
    const [key] = projection.getKeys();
    expect(key).toBeDefined();
    const event = await renderHook(() => {
      const fact = useWorkflowEventFact(projection, key!);
      return useWorkflowEventPresentation(fact, lifetime.scope, undefined, true, true);
    });
    expect(event.getCurrent()?.fact).toMatchObject({ runId: skipped.id, coverage: 'live' });
    const liveReason = event.getCurrent()?.subtitle;
    await act(async () => releaseHistory.resolve());
    await expect.poll(() => feed.getCurrent().retained?.runs[0]?.id).toBe(skipped.id);
    await act(async () => socketApplyFrame.flushNow());
    expect(projection.getKeys()).toEqual([key]);
    const reason = t('workflows.triggers.row.skippedUnchanged');
    expect([liveReason, event.getCurrent()?.subtitle]).toEqual([reason, reason]);
    expect(event.getCurrent()?.lines).toContainEqual(expect.objectContaining({ key: 'result', value: reason }));
  } finally {
    releaseHistory.resolve();
  }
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
  function Events({ surface }: Readonly<{ surface: 'plane' | 'page' }>) {
    const { feed, scope } = useWorkflowEventsFeed(true);
    return <WorkflowsColumnEventsRows feed={feed} scope={scope} filter="all" surface={surface} active />;
  }
  // Beside the empty Events page the column leaves the offer to that page.
  const column = await renderScreen(<Events surface="plane" />);
  await vi.waitFor(() => expect(column.findByTestId('workflows-column:events:empty')).not.toBeNull());
  expect(column.findByTestId('workflows-column:events:watch-folder')).toBeNull();
  await column.unmount();
  const screen = await renderScreen(<Events surface="page" />);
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

it.each([{ events: 'none' }, { events: 'some' }] as const)('offers to watch a folder beside the list, and picking only once there is an event: $events', async ({ events }) => {
  const { WorkflowEventDetailPage } = await import('./WorkflowEventDetail');
  const { EmptyState } = await import('@/components/ui/empty/EmptyState');
  routerPush.mockClear();
  const runs = events === 'none' ? [] : [createWorkflowRunSummaryFixture({ id: 'only-run', state: 'failed', finishedAt: '2026-09-08T10:01:00.000Z' })];
  workflowResponse = async actionId => actionId === 'workflow.trigger.list' ? { ok: true, result: { sets: [] } }
    : { ok: true, result: { runs, projection: 'activity',
      metadataByRunId: Object.fromEntries(runs.map(run => [run.id, { kind: 'unavailable', reason: 'content_unavailable' }])) } };
  const { useWorkflowEventsFeed } = await import('./WorkflowEventsList');
  const feed = await renderHook(() => useWorkflowEventsFeed(true));
  const screen = await renderScreen(<WorkflowEventDetailPage eventKey={null} />);
  try {
    await vi.waitFor(() => expect(feed.getCurrent().feed.retained).not.toBeNull());
    const title = () => screen.findByType(EmptyState).props.title;
    if (events === 'some') {
      await vi.waitFor(() => expect(feed.getCurrent().feed.keys).toHaveLength(1));
      expect(title()).toBe(t('workflows.events.pickTitle'));
      expect(screen.findByTestId('workflow-events:watch-folder')).toBeNull();
      return;
    }
    await vi.waitFor(() => expect(title()).toBe(t('workflows.events.empty')));
    await screen.pressByTestIdAsync('workflow-events:watch-folder');
    expect(routerPush).toHaveBeenCalledOnce();
    expect(routerPush.mock.calls[0]?.[0]).toMatchObject({ pathname: '/workflows/[id]', params: { id: 'new' } });
  } finally { await screen.unmount(); }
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
  const day = new Date();
  day.setHours(12, 0, 0, 0);
  const now = day.getTime();
  const keys = Array.from({ length: 240 }, (_, index) => `event-${index}`);
  for (let start = 0; start < keys.length; start += 60) {
    projection.apply(keys.slice(start, start + 60).map((key, offset): WorkflowActivityLiveFact => {
      const index = start + offset;
      return { key, kind: 'session', sessionId: sessionIds[index === 2 ? 0 : index]!,
        event: 'parentTurnCompleted', turnId: `turn-${index}`, coverage: 'live', occurredAt: now - index, sourceRevision: index + 1 };
    }));
    await vi.waitFor(() => expect(projection.getKeys()).toHaveLength(start + 60));
  }
  const { rowMinHeight: height, groupLabelHeight, groupLabelFirstPaddingTop } = HAPPIER_COLLECTION_LIST_METRICS;
  const firstRowTop = groupLabelHeight + groupLabelFirstPaddingTop;
  let top = firstRowTop;
  const listeners = new Set<() => void>();
  const tracker = {
    onScroll() {}, onLayout() {}, onContentSizeChange() {}, invalidateLayout() {}, getLayoutRevision: () => 0,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getWindow: () => ({ top, bottom: top + 2.5 * height }),
    measureSpan: async (node: unknown) => typeof node === 'number' ? { top: firstRowTop + node * height, height } : null,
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
  const updatedSession = createPlainSessionWithDisplayRecordFixture({
    id: sessionIds[0], metadataVersion: sessions[0]!.metadataVersion + 1,
    metadata: { path: '/repo', host: 'fixture', flavor: 'claude', name: title },
  });
  const { metadataLayoutVersion } = updatedSession;
  if (metadataLayoutVersion === undefined) throw new Error('Expected a Session metadata layout version');
  sessions[0] = updatedSession;
  const { sync } = await import('@/sync/sync');
  await act(async () => {
    await sync.consumeSessionRealtimeUpdateForHome({
      serverId: lifetime.scope.serverId, credentials: connection!.credentials,
      encryption: null, isCurrent: () => lifetime.isCurrent(),
      update: { id: 'title-push', seq: 42, createdAt: now + 1,
        body: { t: 'update-session', id: updatedSession.id, metadataDocument: 'omitted',
          metadataVersion: updatedSession.metadataVersion, metadataLayoutVersion } },
    });
  });
  await vi.waitFor(() => expect(screen.getTextContent().split(title)).toHaveLength(3));
  expect(screen.getTextContent()).not.toContain('Inspected worktree 0');
  expect(screen.getTextContent()).toContain('Inspected worktree 1');
  expect(batches).toEqual([firstDemand, [sessionIds[0]]]);
  expect(exactReads).toEqual([]);

  await act(async () => {
    top = firstRowTop + 30.5 * height;
    for (const listener of [...listeners]) listener();
  });
  const scrolled = sessionIds.slice(30, 34);
  await vi.waitFor(() => expect(batches.at(-1)).toEqual(scrolled));
  expect(demanded()).toEqual([...scrolled, sessionIds.at(-1)]);
  await act(async () => { screen.update(render('machine')); });
  expect(demanded()).toEqual([]);
  top = firstRowTop;
  await act(async () => { screen.update(render()); });
  expect(demanded()).toEqual(firstDemand);
  expect(batches).toEqual([firstDemand, [sessionIds[0]], scrolled]);

  // A cold row from the previous Account must never enter the next Account's display batch.
  await act(async () => { screen.update(render('machine', { ...lifetime.scope, accountId: 'previous-account' })); });
  top = firstRowTop + 60.5 * height;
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
  // Keep retry jitter deterministic; this case verifies recovery rather than its randomized delay.
  vi.spyOn(Math, 'random').mockReturnValue(0);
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
    projection.apply(keys.map((key, index): WorkflowActivityLiveFact => ({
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
        const { startOfNextLocalDayMs } = await import('@/sync/domains/session/listing/sessionListDateGroups');
        const clockSpy = vi.spyOn(deadlineMod, 'useSessionListRuntimeDeadlineNowMs');
        try {
          await screen.update(renderRows('sel-event-1'));
          const windowCalls = clockSpy.mock.calls.filter(([deadline]) => deadline !== startOfNextLocalDayMs);
          expect(windowCalls).toHaveLength(2);
        } finally {
          clockSpy.mockRestore();
        }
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
