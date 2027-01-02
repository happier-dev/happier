// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { WORKFLOW_RUN_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WorkflowRunGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { InternalTaskListOutputSchema, InternalTaskPlanCreateAppliedSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { savedWorkTaskIdV1, savedWorkWorkflowPartNameV1 } from '@happier-dev/protocol/todos/todoPlanSaveV1';
import { WorkflowInvocationDetailV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/public-types';
import { PluginUiReadSessionResultV1Schema } from '@happier-dev/protocol/plugins/ui';
import { createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1, TriageGetResultV1Schema, TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1, TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1 } from '@happier-dev/triage-protocol/v1';

import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { createDeferred } from '@/dev/testkit';
import { createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { sessionWorkflowRunListFilterId, workflowRunListWindowStoreKey, workflowRunRowFromSummary } from '@/sync/store/domains/workflowRuns';
import { readTriageActionsForSurface } from '../../../../../../packages/plugins/triage/src/actions/actionsCatalog';
import { TriageReadActionsInputV1Schema } from '../../../../../../packages/plugins/triage/src/actions/actionsCatalogProtocol';
import { TriageReadEntryDetailInputV1Schema } from '../../../../../../packages/plugins/triage/src/actions/entryDetailProtocol';
import { listTriageEntries, type TriageAdmittedSourceV1 } from '../../../../../../packages/plugins/triage/src/actions/listEntries';
import { TriageListEntriesInputV1Schema } from '../../../../../../packages/plugins/triage/src/actions/listEntriesProtocol';
import { readTriageEntryDetail } from '../../../../../../packages/plugins/triage/src/actions/readEntryDetail';
import { reobserveTriageEntry } from '../../../../../../packages/plugins/triage/src/actions/reobserveEntry';
import { TriageReobserveEntryInputV1Schema } from '../../../../../../packages/plugins/triage/src/actions/reobserveEntryProtocol';
import { readTriageSavedViewsForSurface } from '../../../../../../packages/plugins/triage/src/actions/savedViews';
import { TriageReadSavedViewsInputV1Schema } from '../../../../../../packages/plugins/triage/src/actions/savedViewsProtocol';
import { listTriagePinnedEntries } from '../../../../../../packages/plugins/triage/src/actions/userMarks';
import { TriageListPinnedEntriesInputV1Schema } from '../../../../../../packages/plugins/triage/src/actions/userMarksProtocol';
import { createTestkitCorpusCollections } from '../../../../../../packages/plugins/triage/src/corpus/testkit/corpusCollections.test-support';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from '../../../../../../packages/plugins/triage/src/internalTasks/configuration';
import { INTERNAL_TASK_DESCRIPTOR_V1 } from '../../../../../../packages/plugins/triage/src/internalTasks/contribution';
import { graphFixture } from '../../../../../../packages/plugins/triage/src/internalTasks/taskGraph.test-support';
import { readPassInternalTaskList } from '../../../../../../packages/plugins/triage/src/internalTasks/source';
import { toTriageWireObservation } from '../../../../../../packages/plugins/triage/src/projection/listWindowWire';
import { createTestkitSourceSessionRelations, readTestkitSourceSessionLinks } from '../../../../../../packages/plugins/triage/src/sessions/testkit/entrySessionTestkit.test-support';
import { TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1 } from '../../../../../../packages/plugins/triage/src/settings/actions';
import { TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1 } from '../../../../../../packages/plugins/triage/src/settings/savedViews';
import { createTestkitAccountKv } from '../../../../../../packages/plugins/triage/src/settings/testkit/accountKv.test-support';
import { createTaskActionControlTestkit } from '../../../../../../packages/plugins/triage/src/ui/detail/taskActionControl.test-support';
import { buildTriageRouteSubPathV1 } from '../../../../../../packages/plugins/triage/src/ui/navigation/location';
import { TRIAGE_MY_TASKS_ROUTE_LENS_V1 } from '../../../../../../packages/plugins/triage/src/ui/navigation/openLinkedEntry';
import { TriageListShell } from '../../../../../../packages/plugins/triage/src/ui/shell/root';
import { refreshTriageListWindow } from '../../../../../../packages/plugins/triage/src/ui/window/mountedWindow';
import { createTriageEphemeralSharedScopeFixture } from '../../../../../../packages/plugins/triage/src/ui/window/ephemeralSharedScope.test-support';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native', () => vi.importActual<typeof import('react-native-web')>('react-native-web'));

const { historyRead, runRead } = vi.hoisted(() => ({ historyRead: vi.fn(), runRead: vi.fn() }));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    return {
        ...original,
        createFrontDoorActionExecute: (executor, options) => original.createFrontDoorActionExecute(executor ?? {
            execute: (id, input, context) => {
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return runRead(input);
                if (id !== 'workflow.run.invocations.list') throw new Error(`Unexpected Action: ${id}`);
                return historyRead(input, context?.runtimeAccountId);
            },
        }, options),
    } satisfies typeof original;
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storageStore');
const { createPluginSurfaceSessionHandlers } = await import('./pluginSurfaceSessionState');

it.each([
    { viewer: 'owner', page: 'Task page', selected: 'verify', mode: 'ordinary', active: true },
    { viewer: 'owner', page: 'Task page', selected: 'verify', mode: 'ordinary' },
    { viewer: 'owner', page: 'Task page', selected: 'send', mode: 'ordinary' },
    { viewer: 'editor', page: 'Task list', selected: 'send', mode: 'ordinary' },
    { viewer: 'owner', page: 'Task page', selected: 'verify', mode: 'copy' },
    { viewer: 'owner', page: 'Task page', selected: 'verify', mode: 'joins' },
    { viewer: 'owner', page: 'Task page', selected: 'send', mode: 'ordinary', pending: 'cancelled' },
    { viewer: 'owner', page: 'Task page', selected: 'send', mode: 'ordinary', pending: 'failed' },
    { viewer: 'owner', page: 'Task page', selected: 'send', mode: 'ordinary', retry: true },
] as const)('uses the opened Workflow history on the $page for $viewer ($selected, $mode, pending $pending, retry $retry)', async scenario => {
    const { viewer, page, selected, mode } = scenario;
    const pending = 'pending' in scenario ? scenario.pending : undefined;
    const retry = 'retry' in scenario;
    const active = 'active' in scenario;
    await homes.reset();
    historyRead.mockReset();
    runRead.mockReset();
    const scenarioId = `${viewer}-${selected}-${mode}-${pending ?? (retry ? 'retry' : active ? 'active' : 'opened')}`;
    const sessionId = `shop-${scenarioId}`;
    const liveRun = createWorkflowRunSummaryFixture({ id: `workflow-run-${scenarioId}`, startedBy: 'agent', ownerAccountId: 'account',
        origin: { kind: 'direct', originSessionId: sessionId } });
    const endedRun = createWorkflowRunSummaryFixture({ ...liveRun,
        state: pending ?? (mode === 'ordinary' ? 'cancelled' : 'succeeded'),
        workflowCustodyState: 'settled',
        revision: pending ? 3 : 2, finishedAt: liveRun.updatedAt });
    const beforeCustody = { ...endedRun, workflowCustodyState: 'pending' as const, revision: liveRun.revision };
    const unrelated = createWorkflowRunSummaryFixture({ ...endedRun, id: `${liveRun.id}-unrelated` });
    const additionalPieces = active ? ['pack', 'label', 'stock', 'price', 'display'] : [];
    const blocks = ['brief', 'draft', 'verify', 'send', 'close', ...additionalPieces];
    const definition = createWorkflowDefinitionFixture({ blocks: blocks.map(id => ({
        kind: 'step', id, name: id, document: { text: id, references: [], attachments: [] },
        input: [], result: { kind: 'text' },
    })) });
    const openRun = (run: typeof liveRun) => ({ ok: true, result: WorkflowRunGetResultV1Schema.parse({
        run, definition, authoredDefinition: definition, callerAccess: { canEdit: true }, checkpoint: null,
        acceptedContext: {
            startedBy: 'agent', source: { kind: 'inline' }, inputs: {},
            machineId: 'machine-1', executionTarget: { kind: 'session' }, materializedLeaves: [], frozenChildren: {},
            workspaceTarget: { project: { machineId: 'machine-1', directory: '/shop', checkoutRootPath: '/shop' } },
            origin: endedRun.origin,
        },
    }) });
    runRead.mockImplementation(() => openRun(endedRun));
    const names = new Map(blocks.map(blockId => [blockId, savedWorkWorkflowPartNameV1(liveRun.id, { blockId, scope: [] })]));
    const titles: Record<string, string> = { brief: 'Read brief', draft: 'Write draft', verify: 'Verify draft', send: 'Send draft', close: 'Close job' };
    const rows = new Map<string, { value: unknown; version: number }>();
    const saver = await graphFixture({ rows });
    const joins = mode === 'joins' ? InternalTaskPlanCreateAppliedSchema.parse(await saver.execute('tasks.internal.create', {
        plan: { sessionId, source: { kind: 'session_work', id: 'existing-offer' }, copy: true,
            tasks: [{ id: 'existing', title: 'Existing task' }] },
    })).tasks[0]!.taskId : undefined;
    const saved = InternalTaskPlanCreateAppliedSchema.parse(await saver.execute('tasks.internal.create', {
        plan: { sessionId, source: { kind: 'session_work', id: 'save' },
            ...(mode === 'copy' ? { copy: true } : joins ? { joins } : {}),
            tasks: blocks.map(block => ({ id: names.get(block)!, title: titles[block] ?? block,
                work: { state: 'working', attempt: { sessionId, runId: liveRun.id } } })) },
    }));
    await saver.kit.dispose();
    const graph = await graphFixture({ rows, childOnly: viewer === 'editor', sharedTaskIds: saved.tasks.map(task => task.taskId) });
    const accountId = graph.viewer.accountId;
    const serverId = await homes.addHome({ name: 'Shop', serverUrl: 'https://workflow-task-release.test', accountId, currentAccount: true });
    const scope = { serverId, accountId };
    const task = { id: saved.tasks.find(task => task.planTaskId === names.get(selected))!.taskId, title: titles[selected]! };
    if (mode !== 'ordinary') expect(task.id).not.toBe(savedWorkTaskIdV1(sessionId, names.get(selected)!));
    storage.getState().applySessions([createSessionFixture({
        id: sessionId, serverId, active: true, activeAt: Date.now(),
        metadata: { path: '/shop', host: 'shop', name: 'Workflow work' },
        access: createSessionAccessFixture(viewer === 'owner' ? 'owner' : 'edit'),
    })]);
    if (active) {
        runRead.mockImplementation(() => openRun(liveRun));
        const activeDetails = ['$root', 'brief'].map((blockId, order) => {
            const index = createWorkflowInvocationIndexFixture({ id: `active-${order}`, runId: liveRun.id,
                sequence: String(order), parentRecordId: order === 0 ? null : 'active-0', lifecycle: 'running' });
            return WorkflowInvocationDetailV1Schema.parse({ index, parentRevision: liveRun.revision,
                progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId, scope: [] },
                    blockKind: order === 0 ? 'root' : 'step', logicalInvocationRecordId: index.id, attempt: index.attempt },
            });
        });
        historyRead.mockResolvedValue({ ok: true, result: { invocationDetails: activeDetails,
            invocations: activeDetails.map(({ index }) => index), parentRevision: liveRun.revision } });
    }
    const windowId = workflowRunListWindowStoreKey(sessionWorkflowRunListFilterId(sessionId, 'work'), scope);
    storage.getState().applyWorkflowRunListPage({ scope, windowId, runs: page === 'Task list' ? [beforeCustody, unrelated] : [active ? liveRun : beforeCustody], nextCursor: null, mode: 'replace' });

    const { collections } = createTestkitCorpusCollections();
    const accountKv = createTestkitAccountKv();
    const instance = INTERNAL_TASK_SOURCE_RECORD_V1.value.configured;
    const target = { pluginId: 'happier.triage', occurrenceId: 'workflow-task-target',
        sourceCustody: { kind: 'development', registeredRootId: 'triage-root' } } as const;
    const contributor = { ...target, contributionId: instance.instance.source.localId };
    const protocol = { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 };
    const point = { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol } as const;
    const handle = <Role extends string>(role: Role) => ({ typeProjection: undefined, identity: { role, point, contributor, target } });
    const descriptor = INTERNAL_TASK_DESCRIPTOR_V1;
    const detailSurface = { point, contributor, role: TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1, presentation: 'content' } as const;
    const uiOperations = ['get', 'scan', 'edit', 'transition'].map(role => ({
        point, contributor, role, action: { pluginId: contributor.pluginId, localId: `internal/tasks/${role}-v1` },
    }));
    const contributions = [{ contributor, protocol, descriptor, surfaces: { detail: { ...detailSurface, presentation: 'fill' } },
        operations: { listInstances: handle('listInstances'), scan: handle('scan'), get: handle('get'), readSessionLinks: handle('readSessionLinks') },
    }] satisfies TriageAdmittedSourceV1[];
    const sourceRelations = createTestkitSourceSessionRelations({ collections, contributions, executeAction: graph.invoke });
    const ephemeralSharedScope = createTriageEphemeralSharedScopeFixture();
    const subPath = buildTriageRouteSubPathV1({
        ...TRIAGE_MY_TASKS_ROUTE_LENS_V1,
        filters: { ...TRIAGE_MY_TASKS_ROUTE_LENS_V1.filters, tasks: 'everyone', ready: true },
        query: '',
        selection: page === 'Task page' ? graph.ref(task.id) : null,
    });
    const surface = defineUiSurface(() => <TriageListShell tasksPage subPath={subPath} />);
    let fixture: PluginUiTestkit | undefined;
    let subscription = 0;
    let reopenWorkflowWatch: (() => Promise<void>) | undefined;
    let lastProjected: ReturnType<typeof PluginUiReadSessionResultV1Schema.parse> | undefined;
    const host = createPluginSurfaceSessionHandlers({
        accountScope: scope,
        accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
        isCurrent: () => true,
        deliver: event => { if (event.kind === 'invalidated') fixture?.invalidateSession(sessionId, event.digest); },
    });
    try {
        await act(async () => { fixture = await createTaskActionControlTestkit({
            identity: { instanceId: 'workflow-task', mountNonce: 'workflow-task-release' },
            authorPlugin: { id: 'happier.triage', version: '0.0.0' },
            surface: context => surface({ ...context, activity: { active: true } }),
            surfaceContext: createSurfaceContextFixture({
                accountScope: scope, target: { kind: 'app' },
                mount: { kind: 'destination', destination: { pluginId: 'happier.triage', localId: 'tasks' }, container: 'appPage' },
                targetedContributions: { target, points: [{ pointId: point.pointId, protocols: [{
                    protocol, contributions: [{ contributor, protocol, descriptor: PluginJsonValueV2Schema.parse(descriptor), operations: uiOperations, surfaces: [detailSurface] }],
                }] }] },
            }),
            adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({
                ephemeralSharedScope, sessions: true, overlays: true, actionBindings: { commit: controls.commit },
            }),
            handlers: {
                openNewSession: async () => {},
                async readSession({ sessionId, ...options }) {
                    const projected = PluginUiReadSessionResultV1Schema.parse(await host.readSession(sessionId, options));
                    lastProjected = projected;
                    return projected;
                },
                async watchSession({ signal, ...payload }) {
                    const id = `workflow-task-watch-${++subscription}`;
                    const request = {
                        version: 1, method: 'watchSession', requestId: id,
                        surface: { pluginId: 'happier.triage', contributionId: 'tasks', surfaceId: 'workflow-task',
                            placement: 'appSurface', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [] },
                        payload: { ...payload, subscriptionId: id },
                    } satisfies Parameters<typeof host.handlers.watchSession>[0];
                    const open = async () => { expect(await host.handlers.watchSession(request, { signal })).toBeNull(); };
                    await open();
                    if (retry && payload.taskClaimRunIds?.includes(liveRun.id)) {
                        reopenWorkflowWatch = async () => {
                            host.handlers.disposeHostResource({ ...request, method: 'disposeHostResource', payload: { subscriptionId: id } });
                            await open();
                        };
                    }
                },
                async executeAction({ action, input, signal }) {
                    const id = typeof action === 'string' ? action : action.localId;
                    switch (id) {
                        case 'actions/read-v1':
                            return readTriageActionsForSurface(TriageReadActionsInputV1Schema.parse(input), {
                                catalog: accountKv.catalog(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1), signal,
                            });
                        case 'views/read-v1':
                            return readTriageSavedViewsForSurface(TriageReadSavedViewsInputV1Schema.parse(input), {
                                catalog: accountKv.catalog(TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1), mintViewId: () => 'unused', signal,
                            });
                        case 'marks/list-pinned-v1':
                            return listTriagePinnedEntries(TriageListPinnedEntriesInputV1Schema.parse(input), { collections, nowMs: Date.now });
                        case 'sessions/read-source-links-v1':
                            return readTestkitSourceSessionLinks(input, { collections, contributions, executeAction: graph.invoke });
                        case 'entries/read-detail-v1':
                            return readTriageEntryDetail(TriageReadEntryDetailInputV1Schema.parse(input), { sourceRelations });
                        case 'entries/reobserve-v1': {
                            const result = await reobserveTriageEntry(TriageReobserveEntryInputV1Schema.parse(input), {
                                readConfiguredInstance: async () => instance,
                                readSourceSnapshot: async () => ({ contributions }),
                                executeGet: async (_operation, request) => TriageGetResultV1Schema.parse(
                                    await graph.kit.invokeAction('internal/tasks/get-v1', request),
                                ),
                                nowMs: Date.now,
                            });
                            if (result.kind !== 'observed') return result;
                            const { entryRef, ...observation } = result.observation;
                            return { ...result, entryRef, observation: toTriageWireObservation(observation) };
                        }
                        case 'tasks/list-v1':
                        case 'entries/list-v1':
                            return listTriageEntries(TriageListEntriesInputV1Schema.parse(input), {
                                requestId: 'workflow-task-list', taskOnly: id === 'tasks/list-v1', sourceInstances: collections.sourceInstances,
                                readSourceSnapshot: async () => ({ contributions }),
                                executeScan: async () => { throw new Error('Unexpected external source scan'); },
                                readInternalTasks: () => readPassInternalTaskList({
                                    signal: signal ?? new AbortController().signal,
                                    services: { actions: { execute: async (action, request) =>
                                        InternalTaskListOutputSchema.parse(await graph.invoke(action, request)) } },
                                }),
                                nowMs: Date.now,
                            });
                        case 'internal/tasks/get-v1':
                            return graph.kit.invokeAction(id, projectNativeJsonValueForTransport(input));
                        default:
                            return graph.host.executeAction(id, input);
                    }
                },
            },
        }); });
        const ui = fixture!;
        if (page === 'Task list') {
            await act(async () => { await refreshTriageListWindow('view', ui.context.hostApi, ephemeralSharedScope); });
        }
        await vi.waitFor(() => expect(subscription, document.body.textContent ?? '').toBeGreaterThan(0), { timeout: 5000 });
        if (page === 'Task page') {
            await vi.waitFor(() => expect(document.body.textContent).toContain(task.title), { timeout: 5000 });
            expect(document.body.textContent).not.toContain('Released');
        } else {
            // The held Task is outside the Ready view.
            expect(document.body.textContent).not.toContain(task.title);
        }

        if (active) {
            const readClaimFacts = async () => PluginUiReadSessionResultV1Schema.parse(
                await host.readSession(sessionId, { taskClaimRunIds: [liveRun.id] }),
            )?.taskClaimFacts;
            await vi.waitFor(async () => expect((await readClaimFacts())?.workflowPieces).toEqual(expect.arrayContaining([
                { taskId: saved.tasks.find(savedTask => savedTask.planTaskId === names.get('brief'))!.taskId, runId: liveRun.id, state: 'working' },
                { taskId: task.id, runId: liveRun.id, state: 'waiting' },
            ])), { timeout: 5000 });
            expect((await ui.queryAllByRole('button')).some(({ name }) => /^Start(?: with .+)?$/.test(name ?? ''))).toBe(false);
            expect(historyRead).toHaveBeenCalledWith(expect.objectContaining({ runId: liveRun.id, includeContent: true }), accountId);
            expect((await readClaimFacts())?.workflowPieces).toHaveLength(10);
            const stateOf = async () => (await readClaimFacts())?.workflowPieces?.find(piece => piece.taskId === task.id)?.state;
            const wake = async () => act(async () => { publishHomeAccountChange(serverId, [`workflow-run:${liveRun.id}`]); });
            const dispatched = ['$root', 'brief', 'verify'].map((blockId, order) => {
                const index = createWorkflowInvocationIndexFixture({ id: `active-${order}`, runId: liveRun.id,
                    sequence: String(order), parentRecordId: order === 0 ? null : 'active-0', lifecycle: 'running' });
                return WorkflowInvocationDetailV1Schema.parse({ index, parentRevision: liveRun.revision,
                    progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId, scope: [] },
                        blockKind: order === 0 ? 'root' : 'step', logicalInvocationRecordId: index.id, attempt: index.attempt },
                });
            });
            const opened = { ok: true, result: { invocationDetails: dispatched,
                invocations: dispatched.map(({ index }) => index), parentRevision: liveRun.revision } };
            const overtaken = createDeferred<typeof opened>();
            const beforeWake = historyRead.mock.calls.length;
            historyRead.mockReturnValueOnce(overtaken.promise);
            await wake();
            await vi.waitFor(() => expect(historyRead).toHaveBeenCalledTimes(beforeWake + 1));
            expect(await stateOf()).toBe('waiting');
            historyRead.mockResolvedValue(opened);
            await wake();
            await vi.waitFor(async () => expect(await stateOf()).toBe('working'));
            await act(async () => overtaken.resolve(opened));
            expect(await stateOf()).toBe('working');
            expect(historyRead).toHaveBeenCalledTimes(beforeWake + 2);
            await act(async () => { await ui.dispose(); });
            fixture = undefined;
            host.dispose();
            await wake();
            expect(historyRead).toHaveBeenCalledTimes(beforeWake + 2);
            return;
        }
        await act(async () => { storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(endedRun, null)], { ...scope, accountId: 'other' }); });
        expect.soft(historyRead).not.toHaveBeenCalled();
        expect(document.body.textContent).not.toContain('Released');
        if (page === 'Task list') expect(document.body.textContent).not.toContain(task.title);
        const openedBlocks = mode === 'ordinary' ? ['$root', ...blocks.slice(0, -1)] : ['$root', ...blocks];
        const invocationDetails = openedBlocks.map((blockId, position) => {
            const index = createWorkflowInvocationIndexFixture({ id: `row-${position}`, runId: liveRun.id,
                sequence: String(position), parentRecordId: position === 0 ? null : 'row-0',
                lifecycle: mode === 'ordinary' && (position === 0 || blockId === 'send') ? 'cancelled' : 'completed' });
            return WorkflowInvocationDetailV1Schema.parse({ index, parentRevision: endedRun.revision,
                progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId, scope: [] },
                    blockKind: position === 0 ? 'root' : 'step', logicalInvocationRecordId: index.id, attempt: index.attempt,
                    ...(index.lifecycle === 'completed' ? { result: 'Finished' } : {}) },
            });
        });
        const history = createDeferred<{ ok: true; result: { invocations: typeof invocationDetails[number]['index'][];
            invocationDetails: typeof invocationDetails; parentRevision: number } }>();
        if (pending) {
            const pendingRun = { ...endedRun, workflowCustodyState: 'pending' as const, revision: endedRun.revision - 1 };
            historyRead.mockResolvedValue({ ok: true, result: { invocationDetails,
                invocations: invocationDetails.map(({ index }) => index), parentRevision: pendingRun.revision } });
            await act(async () => { storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(pendingRun, null)], scope); });
            const facts = PluginUiReadSessionResultV1Schema.parse(await host.readSession(sessionId, { taskClaimRunIds: [liveRun.id] }));
            expect.soft(facts?.taskClaimFacts?.terminalWorkflowRuns).toEqual([{ runId: liveRun.id }]);
            expect.soft(document.body.textContent).not.toContain('Released');
            expect(historyRead).not.toHaveBeenCalled();
        }
        historyRead.mockReturnValue(history.promise);
        if (retry) historyRead.mockRejectedValueOnce(new Error('Workflow history unavailable'));
        await act(async () => { storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(endedRun, null)], scope); });
        if (retry) {
            expect(historyRead).toHaveBeenCalledOnce();
            expect(document.body.textContent).not.toContain('Released');
            expect(reopenWorkflowWatch).toBeDefined();
            await act(async () => { await reopenWorkflowWatch!(); });
            await vi.waitFor(() => expect(historyRead).toHaveBeenCalledTimes(2));
        }
        await vi.waitFor(() => expect(historyRead).toHaveBeenCalledWith(expect.objectContaining({ runId: liveRun.id }), accountId));
        expect(historyRead).toHaveBeenCalledWith(expect.objectContaining({ runId: liveRun.id, includeContent: true }), accountId);
        expect(document.body.textContent).not.toContain('Released');
        if (page === 'Task list') expect(document.body.textContent).not.toContain(task.title);
        await act(async () => history.resolve({ ok: true, result: { invocationDetails,
            invocations: invocationDetails.map(({ index }) => index), parentRevision: endedRun.revision } }));
        expect.soft(historyRead).toHaveBeenCalledTimes(retry ? 2 : 1);
        await vi.waitFor(() => expect(lastProjected?.taskClaimFacts?.terminalWorkflowRuns?.find(run => run.runId === liveRun.id))
            .toHaveProperty('undoneTaskIds'));
        if (page === 'Task page') {
            if (selected === 'verify') {
                expect(document.body.textContent).not.toContain('Released');
                expect((await ui.queryAllByRole('button')).some(({ name }) => /^Start(?: with .+)?$/.test(name ?? ''))).toBe(false);
            } else {
                await vi.waitFor(() => expect(document.body.textContent).toContain('Released'), { timeout: 5000 });
                await vi.waitFor(() => expect(document.body.textContent).toMatch(/\bStart\b/), { timeout: 5000 });
                expect((await ui.queryAllByRole('button')).some(({ name }) => /^Start(?: with .+)?$/.test(name ?? ''))).toBe(true);
            }
        } else {
            await vi.waitFor(() => expect(document.body.textContent).toContain(task.title), { timeout: 5000 });
            await ui.findByRole('button', { name: `Take ${task.title}` });
            await ui.findByRole('button', { name: 'Take Close job' });
            expect(document.body.textContent).not.toContain('Verify draft');
        }
    } finally {
        await act(async () => { await fixture?.dispose(); });
        host.dispose();
        await graph.kit.dispose();
    }
});
