import * as React from 'react';
import { WorkflowEventsFilterProvider } from '../events/workflowEventsFilter';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { workflowActionAddressesRepositoryV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1 } from '@happier-dev/protocol/automations/automationApiV3';
import { AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED } from '../../../../../../packages/protocol/src/automations/automationTemplateV02.testFixtures';
import { findAllHostTestInstances, renderScreen } from '@/dev/testkit/render/renderScreen';
import { reportCollectionLayout } from '@/dev/testkit/harness/collectionLayoutHarness';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { storage } from '@/sync/domains/state/storageStore';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot, publishAppliedActiveServerRuntimeAvailability } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { UniversalSearchRuntimeProvider } from '@/components/appShell/search/UniversalSearchRuntimeContext';
import { WorkflowsLibraryHome } from './WorkflowsLibraryHome';
import { WorkflowsDestinationIndex } from './WorkflowsDestinationIndex';
// The authoring pane loads this real graph lazily; charge source collection to
// collection rather than the first pane-identity interaction's test clock.
import '@/components/sessions/panes/SessionInPane';
import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import { WorkspaceProvider } from '@/components/appShell/workspace/WorkspaceProvider';
import type { WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { hrefForDestinationRef, resolveCompactAppDestinations } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { ModalProvider } from '@/modal/ModalProvider';
import { installWorkflowActionHttpBoundary } from '@/dev/testkit/fixtures/workflowActionHttpBoundary';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installShippedNativeFrameScheduler } from '@/dev/testkit/legend/shippedNativeLegendRuntime';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createWorkflowRunRecentSummaryFixture as recent } from '@/dev/testkit/fixtures/workflowRunFixtures';
import type { FetchedMachineRow } from '@/sync/engine/machines/syncMachines';

const execute = vi.hoisted(() => vi.fn());
const routerPush = vi.hoisted(() => vi.fn());
const machineRpcAck = vi.hoisted(() => vi.fn());
const windowSize = vi.hoisted(() => ({ width: 800, height: 900 }));
const rowCosts = vi.hoisted(() => new Map<string, {
    read(): { renders: number; commits: number }; reset(): void;
}>());
// Physical Socket.IO ACKs only; the scoped RPC, daemon projection and Action owners remain real.
vi.mock('socket.io-client', async (importOriginal) => {
    const actual = await importOriginal<typeof import('socket.io-client')>();
    const { createSocketIoBoundaryStub } = await import('@/dev/testkit/mocks/socketIo');
    const { SOCKET_RPC_EVENTS } = await import('@happier-dev/protocol/socketRpc');
    return { ...actual, io: () => {
        const { socket } = createSocketIoBoundaryStub();
        socket.emitWithAck.mockImplementation(async (event, payload) => event === SOCKET_RPC_EVENTS.CALL
            ? machineRpcAck(payload) : { v: 1, ok: true, admittedSessionIds: [] });
        return socket;
    } };
});
// The real manager and app dialog own cancellable confirmation settlement.
vi.mock('react-native', async () => {
    const native = await (await import('@/dev/testkit/mocks/reactNative'))
        .createReactNativeNativeMock({ platformOS: 'ios' }, { Dimensions: { get: () => windowSize },
            useWindowDimensions: () => windowSize });
    const ReactRuntime = await import('react');
    const { createRenderCommitCounter, useRenderCommitCounter } = await import('@/dev/testkit/performance/counts');
    // The platform pressable is the row's effect boundary; Collection and its row hooks stay real.
    const Pressable = ReactRuntime.forwardRef<React.ComponentRef<typeof native.Pressable>, React.ComponentProps<typeof native.Pressable>>((props, ref) => {
        const counter = ReactRuntime.useMemo(() => {
            const counter = createRenderCommitCounter();
            if (typeof props.testID === 'string') rowCosts.set(props.testID, counter);
            return counter;
        }, [props.testID]);
        useRenderCommitCounter(counter);
        return ReactRuntime.createElement(native.Pressable, { ...props, ref });
    });
    return { ...native, Pressable };
});
// Native layout boundary: react-test-renderer has no host layout, so the page's real tracker places the windowed
// Library at the top of its viewport and it mounts what that viewport reaches, as a user sees it.
vi.mock('@/components/widgets/nearViewport', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/components/widgets/nearViewport')>();
    return { ...original, createScrollViewNearViewportTracker: (...args: Parameters<typeof original.createScrollViewNearViewportTracker>) => ({
        ...original.createScrollViewNearViewportTracker(...args), measureSpan: async () => ({ top: 0 }),
    }) };
});
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/workflows', router: { push: routerPush } }).module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
// Native recycler is a system boundary; real Collection row rendering stays below it.
vi.mock('@legendapp/list/react-native', async (original) => (await import('@/dev/testkit/mocks/legendList'))
    .createCapturingLegendListMock({ original: await original<Record<string, unknown>>() }).module);
let httpBoundary: Awaited<ReturnType<typeof installWorkflowActionHttpBoundary>> | null = null;
let automationDefinitionResponse: ((url: URL, init?: RequestInit) => Promise<Response | undefined>) | null = null;
let machineRows: readonly FetchedMachineRow[] = [];
let appliedSnapshot: typeof import('@/sync/domains/server/serverRuntime')['getActiveServerSnapshot'];
const searchRuntime = { open: () => {}, buildCommands: () => [] };
function Wrapper({ children }: React.PropsWithChildren) {
    return <ModalProvider><InjectedAuthProvider credentials={httpBoundary?.credentials ?? null}>
        <UniversalSearchRuntimeProvider value={searchRuntime}><WorkflowEventsFilterProvider>{children}</WorkflowEventsFilterProvider></UniversalSearchRuntimeProvider>
    </InjectedAuthProvider></ModalProvider>;
}
async function installReadFailureResponse(surface: 'runs' | 'library', failure: () => Response | undefined) {
    const boundary = httpBoundary!;
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    setRuntimeFetch((input, init) => {
        const url = new URL(String(input));
        const selected = surface === 'library' ? url.pathname === '/v1/artifacts'
            : url.pathname === '/v3/automations/runs/workflow-storage'
                && JSON.parse(String(init?.body)).operation === 'list';
        const response = selected ? failure() : undefined;
        return response ? Promise.resolve(response) : boundary.request(input, init);
    });
}
async function confirmDeletion(screen: Awaited<ReturnType<typeof renderScreen>>, accepted = true) {
    const testID = accepted ? 'actions.confirmation-review.decision-approve' : 'actions.confirmation-review.decision-reject';
    await vi.waitFor(async () => {
        await act(async () => {});
        expect(screen.findHostByTestId(testID)).not.toBeNull();
    });
    await screen.pressByTestIdAsync(testID);
}
async function deleteWithConsent(definitionId: string) {
    // A cold editor still has the application's confirmation host after its list unmounts.
    const screen = await renderScreen(<></>, { wrapper: Wrapper });
    try {
        const { deleteWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const deletion = deleteWorkflowDefinition({ definitionId });
        await confirmDeletion(screen);
        return await deletion;
    } finally { await screen.unmount(); }
}

let previous = storage.getState();
let previousAppliedSnapshot = getAppliedActiveServerSnapshot();
let previousRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();
let singleton: Awaited<ReturnType<typeof loadSyncSingletonForTests>> | undefined;
let fixtureHome = 0;
it('offers a checkout, a Machine first, before discovering repository workflows', async () => {
    const { createMachineFixture, createPlainMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { sync } = await import('@/sync/sync');
    execute.mockImplementation(async (actionId: string) => {
        if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
        if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [] } };
        throw new Error(`Unexpected Action ${actionId}`);
    });
    const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
    // No Machine holds a checkout yet: one line leads to adding one, and no picker stands empty.
    await vi.waitFor(() => expect(screen.findHostByTestId('workflow-repository:choose:needs-machine')).not.toBeNull(), { timeout: 3000 });
    expect(screen.findHostByTestId('agent-input-machine-chip')).toBeNull();
    expect(screen.findHostByTestId('agent-input-path-chip')).toBeNull();
    await screen.pressByTestIdAsync('workflow-repository:choose:needs-machine:action');
    expect(routerPush).toHaveBeenCalledWith('/settings/machines/add');
    // The Machine arrives while the page is open; the folder waits, disabled, until it is chosen.
    const machine = createMachineFixture({ id: 'm1', activeAt: Date.now() });
    machineRows = [createPlainMachineRowFixture({ id: machine.id, accountId: 'account-a', machine })];
    await act(async () => { await sync.refreshMachines(); });
    await vi.waitFor(() => expect(screen.findHostByTestId('agent-input-machine-chip')).not.toBeNull(), { timeout: 3000 });
    expect(screen.findHostByTestId('workflow-repository:choose:needs-machine')).toBeNull();
    // A page section states its checkout as a chip row, the way page context reads; labelled field rows belong to forms.
    expect(screen.findHostByTestId('workflow-repository:choose-where-chips')).not.toBeNull();
    expect(screen.findHostByTestId('workflow-repository:choose-machine-row')).toBeNull();
    const folder = () => screen.findAllByTestId('agent-input-path-chip').find((node) => typeof node.props.accessibilityLabel === 'string');
    expect(folder()?.props.disabled).toBe(true);
    const { WorkflowProjectTargetControl } = await import('../editor/WorkflowProjectTargetControl');
    await act(async () => { screen.findByType(WorkflowProjectTargetControl).props.onChange({ machineId: machine.id, directory: '' }); });
    expect(folder()?.props.disabled).toBe(false);
    expect(execute.mock.calls.some(([actionId, input]) => actionId === 'workflow.definition.list'
        && workflowActionAddressesRepositoryV1(actionId, input))).toBe(false);
    // Which files are trusted belongs to a Project, so a plain folder leads to adding it instead of a refused read.
    const choose = (directory: string) => act(async () => {
        screen.findByType(WorkflowProjectTargetControl).props.onChange({ machineId: machine.id, directory });
    });
    await choose('/plain-folder');
    await vi.waitFor(() => expect(screen.findHostByTestId('workflow-repository:needs-project')).not.toBeNull(), { timeout: 3000 });
    await screen.pressByTestIdAsync('workflow-repository:needs-project:action');
    await vi.waitFor(() => expect(screen.findHostByTestId('projects.open.dialog')).not.toBeNull(), { timeout: 3000 });
    // The folder of a Project the Account already has reads its files, however it was chosen.
    await choose('/repo');
    expect(screen.findHostByTestId('workflow-repository:needs-project')).toBeNull();
    await screen.unmount();
});

it.each(['phone', 'sidebar'] as const)('keeps the first checkout through %s search and clears it on a new Home', async (surface) => {
    const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
    const { CollectionShellColumnScope } = await import('@/components/ui/lists/collection/CollectionList');
    const { WorkflowsColumn } = await import('../column/WorkflowsColumn');
    const { WorkflowProjectTargetControl } = await import('../editor/WorkflowProjectTargetControl');
    const { WorkflowRepositorySection, WorkflowRepositoryTarget } = await import('./WorkflowRepositorySection');
    const { createMachineFixture, createPlainMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { sync } = await import('@/sync/sync');
    const sidebar = surface === 'sidebar';
    windowSize.width = sidebar ? 1440 : 390;
    const project = { machineId: 'm1', directory: '/repo' };
    execute.mockImplementation(async (id: string) => {
        if (id === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
        if (id === 'workflow.trigger.list') return { ok: true, result: { sets: [] } };
        if (id === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
        return { ok: false, errorCode: 'unexpected', error: 'Unexpected Action' };
    });
    const screen = await renderScreen(<AppShellColumnContext.Provider value={{ present: sidebar, columnVisible: sidebar }}>
        {sidebar ? <CollectionShellColumnScope><WorkflowsColumn surface="plane" /></CollectionShellColumnScope> : null}
        <WorkflowsDestinationIndex />
    </AppShellColumnContext.Provider>, { wrapper: Wrapper,
        createNodeMock: () => ({
            measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(40, 40, 120, 40),
            scrollTo: () => {},
        }),
    });
    try {
        const field = sidebar ? 'workflows-column:search' : 'workflows-search';
        const firstVisit = () => screen.findByTestId('workflows-home:firstVisit');
        const target = () => screen.findAllByType(WorkflowRepositoryTarget)[0]?.props.target;
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(firstVisit()).not.toBeNull();
        });
        const machine = createMachineFixture({ id: project.machineId, activeAt: Date.now() });
        machineRows = [createPlainMachineRowFixture({ id: machine.id, accountId: 'account-a', machine })];
        await act(async () => { await sync.refreshMachines(); });
        await vi.waitFor(() => expect(screen.findAllByType(WorkflowProjectTargetControl)).not.toHaveLength(0));
        await act(async () => { screen.findByType(WorkflowProjectTargetControl).props.onChange(project); });
        expect(target()).toEqual(project);
        const section = screen.findByType(WorkflowRepositorySection);
        if (!screen.findHostByTestId(field)) await screen.pressByTestIdAsync(`${field}:toggle`);
        const search = (query: string) => act(async () => {
            screen.findAllByTestId(field).find(node => typeof node.props.onChangeText === 'function')!.props.onChangeText(query);
        });
        await search('checks.yaml');
        await vi.waitFor(() => expect(firstVisit()).toBeNull());
        expect(screen.findByType(WorkflowRepositorySection) === section).toBe(true);
        await search('');
        await vi.waitFor(() => expect(firstVisit()).not.toBeNull());
        expect(target()).toEqual(project);

        const originalHome = httpBoundary!.serverId;
        await act(async () => { await openWorkflowLibraryTestHome(); });
        expect(storage.getState().profileScope?.serverId).not.toBe(originalHome);
        await vi.waitFor(() => expect(target()).toBeNull());
    } finally { await screen.unmount(); }
});
beforeEach(async () => {
    machineRows = [];
    installShippedNativeFrameScheduler();
    previous = storage.getState();
    previousAppliedSnapshot = getAppliedActiveServerSnapshot();
    previousRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();
    singleton = await loadSyncSingletonForTests();
    await openWorkflowLibraryTestHome();
});

async function openWorkflowLibraryTestHome() {
    await httpBoundary?.dispose();
    const runtime = await import('@/sync/domains/server/serverRuntime');
    appliedSnapshot = runtime.getActiveServerSnapshot;
    // Each HTTP fixture is a distinct Home: admitted Account/collection state
    // lives beyond a React store restore and must not alias the next fixture.
    const home = await runtime.upsertAndActivateServer({ serverUrl: `http://listsum-${++fixtureHome}.test`, name: 'Library' });
    httpBoundary = await installWorkflowActionHttpBoundary({
        fixtureResponse: (actionId, input) => execute(actionId, input),
        machineRows: () => machineRows,
        automationDefinitions: async (url, init) => automationDefinitionResponse?.(url, init),
        // Every Home opens one Project. Its first census read already carries the row, as a real Home's does.
        projectAccountRows: () => ({ workspaceRefs: [{ id: 'w1', machineId: 'm1', serverId: home.id, rootPath: '/repo',
            label: 'P1', createdAtMs: 1, lastOpenedAtMs: null }] }) });
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    await restoreConnectionToActiveServer(httpBoundary.credentials);
    // Core acquisition owns readiness and applies Account settings. Settle it before
    // controlled settings/Library fixtures, so its initial wake cannot race the scenario.
    const { sync } = await import('@/sync/sync');
    expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
    await sync.resumeSync('server-reachable');
    publishAppliedActiveServerSnapshot(appliedSnapshot());
    const { settingsDefaults } = await import('@/sync/domains/settings/settings');
    storage.setState({ profileScope: { serverId: home.id, accountId: 'account-a' },
        settingsScope: { serverId: home.id, accountId: 'account-a' }, settingsVersion: 1,
        settings: { ...settingsDefaults, experiments: true, featureToggles: { automations: true } },
        workflowRunListWindows: {}, workflowRunsById: {} });
    const { resolveCollectionSpacesV1 } = await import('@happier-dev/protocol/collections/spaces/collectionSpacesV1');
    const { selectCollectionSpace } = await import('@/sync/domains/session/listing/sessionListSpaces');
    const defaultSpace = resolveCollectionSpacesV1(storage.getState().settings.collectionSpacesV1, 'workflow')[0]!;
    expect(await selectCollectionSpace({ serverId: home.id, accountId: 'account-a' }, 'workflow', defaultSpace.id)).toBeUndefined();
    httpBoundary.prime();
}
afterEach(async () => {
    await standardCleanup();
    (await import('./workflowLibraryReads')).resetWorkflowLibraryReadsForTests();
    (await import('@/sync/domains/scope/activeServerAccountScope')).retireActiveServerAccountScopeLifetime();
    execute.mockReset();
    machineRpcAck.mockReset();
    (await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool')).serverScopedRpcSocketPool.resetForTests();
    (await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool')).resetScopedMachineTransportCacheForTests();
    (await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs')).clearDaemonMergedProjectionCacheForTests();
    routerPush.mockClear();
    await httpBoundary?.dispose();
    httpBoundary = null;
    singleton?.dispose();
    singleton = undefined;
    automationDefinitionResponse = null;
    windowSize.width = 800;
    storage.setState(previous);
    publishAppliedActiveServerSnapshot(previousAppliedSnapshot, previousRuntimeAvailable);
});

describe('workflow library page anatomy', () => {
    it.each(['runs', 'library'] as const)('uses the owner remedy for a failed %s read', async surface => {
        const { WorkflowRunsHome } = await import('./WorkflowRunsHome');
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const { useWorkflowDefinitionLibrary, useWorkflowRunWindow } = await import('./workflowLibraryReads');
        let failure: ReturnType<typeof useWorkflowDefinitionLibrary>['failure'] = null;
        function RunsReadOwner() { failure = useWorkflowRunWindow('all').failure; return null; }
        function LibraryReadOwner() { failure = useWorkflowDefinitionLibrary().failure; return null; }
        let refused = false;
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'Unexpected fixture request' };
        });
        await installReadFailureResponse(surface, () => Response.json({ error: refused ? surface === 'runs' ? 'invalid_input' : 'artifact_access_forbidden'
            : surface === 'runs' ? 'currentness_conflict' : 'storage_unavailable' }, { status: refused ? surface === 'runs' ? 422 : 403 : surface === 'runs' ? 409 : 503 }));
        const testID = surface === 'runs' ? 'workflow-runs:failed' : 'workflows-home:failed';
        const screen = await renderScreen(surface === 'runs' ? <><RunsReadOwner /><WorkflowRunsHome /></>
            : <><LibraryReadOwner /><WorkflowsLibraryHome /></>, { wrapper: Wrapper });
        try {
            const notice = () => screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === testID);
            await vi.waitFor(() => expect(notice()).toBeDefined());
            expect(notice()?.props.action?.label).toBe(surface === 'runs' ? 'common.refresh' : 'workflows.retry');
            const previousFailure = failure!;
            refused = true;
            await act(async () => { await notice()!.props.action.onPress(); });
            await vi.waitFor(() => {
                expect(notice()).toBeDefined();
                expect(failure).not.toBeNull();
                expect(failure).not.toBe(previousFailure);
            });
            expect(notice()?.props.action).toBeUndefined();
        } finally { await screen.unmount(); }
    });

    it('uses the owner remedy beside retained Library rows', async () => {
        const { useWorkflowDefinitionLibrary } = await import('./workflowLibraryReads');
        const { SurfaceFreshnessLine } = await import('@/components/ui/surfaces/SurfaceFreshnessLine');
        const definitionId = '10000000-0000-4000-8000-000000000075';
        let response: Response | undefined;
        let retry: (() => void) | undefined;
        let failure: ReturnType<typeof useWorkflowDefinitionLibrary>['failure'] = null;
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [{
                kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Held workflow' }, ownerAccountId: 'account-a', access: 'owner',
                contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
            }] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'Unexpected fixture request' };
        });
        await installReadFailureResponse('library', () => response?.clone());
        function ReadOwner() { const library = useWorkflowDefinitionLibrary(); retry = library.retry; failure = library.failure; return null; }
        const screen = await renderScreen(<><ReadOwner /><WorkflowsLibraryHome /></>, { wrapper: Wrapper });
        try {
            await vi.waitFor(() => expect(screen.findHostByTestId(`workflows-home:row:${definitionId}`)).not.toBeNull());
            response = Response.json({ error: 'storage_unavailable' }, { status: 503 });
            await act(async () => { retry!(); });
            const notice = () => screen.findAllByType(SurfaceFreshnessLine).find(node => node.props.testID === 'workflow-library:refresh-failed');
            await vi.waitFor(() => expect(notice()).toBeDefined());
            expect(notice()?.props.action?.label).toBe('workflows.retry');
            const previousFailure = failure!;
            response = Response.json({ error: 'artifact_access_forbidden' }, { status: 403 });
            await act(async () => { notice()!.props.action.onPress(); });
            await vi.waitFor(() => {
                expect(notice()).toBeDefined();
                expect(failure).not.toBeNull();
                expect(failure).not.toBe(previousFailure);
            });
            expect(notice()?.props.action).toBeUndefined();
            expect(screen.findHostByTestId(`workflows-home:row:${definitionId}`)).not.toBeNull();
        } finally { await screen.unmount(); }
    });

    it('offers one retry when Library run summaries fail and clears it after recovery', async () => {
        const definitionId = '10000000-0000-4000-8000-000000000075';
        let failSummaries = true;
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [{
                kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Held workflow' }, ownerAccountId: 'account-a', access: 'owner',
                contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
            }] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [{
                sourceArtifactId: definitionId, lastRun: null, recent: [], needsYouCount: 0, needsYouRunId: null,
            }], remainingSourceArtifactIds: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'Unexpected fixture request' };
        });
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        const boundary = httpBoundary!;
        setRuntimeFetch((input, init) => {
            if (failSummaries && new URL(String(input)).pathname === '/v3/automations/runs/workflow-storage'
                && JSON.parse(String(init?.body)).operation === 'summaries') {
                return Promise.resolve(Response.json({ error: 'storage_unavailable' }, { status: 503 }));
            }
            return boundary.request(input, init);
        });
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        const { SurfaceFreshnessLine } = await import('@/components/ui/surfaces/SurfaceFreshnessLine');
        const notices = () => screen.findAllByType(SurfaceFreshnessLine);
        await vi.waitFor(() => expect(screen.findHostByTestId(`workflows-home:row:${definitionId}`)).not.toBeNull());
        await vi.waitFor(() => expect(notices()).toHaveLength(1));
        expect(notices()[0]?.props.action?.label).toBe('workflows.retry');
        failSummaries = false;
        await act(async () => { notices()[0]!.props.action.onPress(); });
        await vi.waitFor(() => expect(notices()).toHaveLength(0));
    });

    it('retries the failed plugin continuation from the column and keeps saved rows', async () => {
        const { WorkflowsColumn } = await import('../column/WorkflowsColumn');
        const { createMachineFixture, createPlainMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { RPC_ERROR_CODES } = await import('@happier-dev/protocol/rpc');
        const machine = createMachineFixture({ id: 'column-plugin-retry', activeAt: Date.now() });
        machineRows = [createPlainMachineRowFixture({ id: machine.id, accountId: 'account-a', machine })];
        const { sync } = await import('@/sync/sync');
        await sync.refreshMachines();
        const definitionId = '10000000-0000-4000-8000-000000000075';
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [{
                kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Held workflow' }, ownerAccountId: 'account-a', access: 'owner',
                contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
            }] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [{
                sourceArtifactId: definitionId, lastRun: null, recent: [], needsYouCount: 0, needsYouRunId: null,
            }], remainingSourceArtifactIds: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'Unexpected fixture request' };
        });
        machineRpcAck.mockRejectedValue(new Error('Daemon unavailable'));
        const screen = await renderScreen(<WorkflowsColumn />, { wrapper: Wrapper });
        const { SurfaceFreshnessLine } = await import('@/components/ui/surfaces/SurfaceFreshnessLine');
        const notice = () => screen.findAllByType(SurfaceFreshnessLine).find(node => node.props.testID === 'workflow-library:continuation-failed');
        await vi.waitFor(() => expect(notice()).toBeDefined());
        expect(screen.findHostByTestId(`workflows-column:library:${definitionId}`)).not.toBeNull();
        // An older daemon answers that it does not support plugin inventory. This is a settled page.
        machineRpcAck.mockResolvedValue({ ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });
        await act(async () => { notice()!.props.action.onPress(); });
        await vi.waitFor(() => expect(notice()).toBeUndefined());
        expect(screen.findHostByTestId(`workflows-column:library:${definitionId}`)).not.toBeNull();
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        await act(async () => { await createDefaultActionExecutor().execute('workflow.library.view.set',
            { searchQuery: 'no matching saved workflow' }, { surface: 'agent', serverId: storage.getState().profileScope!.serverId }); });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('common.noMatches'));
        expect(screen.findHostByTestId(`workflows-column:library:${definitionId}`)).toBeNull();
    });

    it.each(['delete', 'export'] as const)('shows the reason when the Library refuses %s', async operation => {
        const definitionId = '10000000-0000-4000-8000-000000000075';
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [{
                kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Held workflow' }, ownerAccountId: 'account-a', access: 'owner',
                contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
            }] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'Unexpected fixture request' };
        });
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        const { Alert } = await import('react-native');
        const alert = vi.spyOn(Alert, 'alert');
        const boundary = httpBoundary!;
        setRuntimeFetch((input, init) => {
            const url = new URL(String(input));
            if ((operation === 'delete' && url.pathname === `/v1/artifacts/${definitionId}` && init?.method === 'DELETE')
                || (operation === 'export' && (url.pathname === `/v1/artifacts/${definitionId}` || url.pathname === '/v1/artifacts/read'))) {
                return Promise.resolve(Response.json({ error: 'artifact_access_forbidden' }, { status: 403 }));
            }
            return boundary.request(input, init);
        });
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        const { ContextMenu } = await import('@happier-dev/plugin-ui');
        const row = () => screen.findAll(node => node.props.testID === `workflows-home:row:${definitionId}`
            && Array.isArray(node.props.secondaryActions))[0];
        await vi.waitFor(() => expect(row()).toBeDefined());
        await act(async () => { row()!.findByType(ContextMenu).props.onSelect(operation); });
        if (operation === 'delete') await confirmDeletion(screen);
        const { WORKFLOW_OPERATION_PROBLEM_COPY_V1 } = await import('@happier-dev/protocol/workflows/workflowProgressV1');
        try {
            await vi.waitFor(() => expect(alert.mock.lastCall?.[1]).toBe(WORKFLOW_OPERATION_PROBLEM_COPY_V1.run_access_denied.key));
        } finally {
            alert.mockRestore();
        }
    });

    it('cold-loads the phone Runs view with one lent toolbar and scoped recovery', async () => {
        windowSize.width = 390;
        let failed = true;
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'Unexpected fixture request' };
        });
        await installReadFailureResponse('runs', () => failed ? Response.json({ error: 'storage_unavailable' }, { status: 503 }) : undefined);
        const screen = await renderScreen(<WorkflowsDestinationIndex view="runs" />, { wrapper: Wrapper });
        try {
            await vi.waitFor(() => expect(screen.findHostByTestId('workflow-runs:failed')).not.toBeNull());
            expect(screen.findHostByTestId('workflows-column-runs-space-title')).not.toBeNull();
            expect(screen.findHostByTestId('workflows-phone:runs-view')).not.toBeNull();
            expect(screen.findHostByTestId('workflow-runs:scope-line')).toBeNull();
            expect(screen.findHostByTestId('workflows-home:scope-line')).toBeNull();
            failed = false;
            await screen.pressByTestIdAsync('workflow-runs:failed:retry');
            await vi.waitFor(() => expect(screen.findHostByTestId('workflow-runs:empty')).not.toBeNull());
        } finally { await screen.unmount(); }
    });

    it.each(['page', 'phone', 'column', 'navigation'] as const)('recovers a failed first Runs read through its scoped Retry (%s)', async surface => {
        const { WorkflowRunsHome } = await import('./WorkflowRunsHome');
        const { WorkflowRunsColumnRows, WorkflowRunsColumnNavigation } = await import('../column/WorkflowRunsColumnRows');
        const { useWorkflowRunCollection } = await import('./useWorkflowRunCollection');
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const page = surface === 'page' || surface === 'phone';
        windowSize.width = surface === 'phone' ? 390 : 1440;
        let failed = true;
        let runStatus: string | undefined;
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'Unexpected fixture request' };
        });
        await installReadFailureResponse('runs', () => failed ? Response.json({ error: 'storage_unavailable' }, { status: 503 }) : undefined);
        function Column() {
            const model = useWorkflowRunCollection(true);
            runStatus = model.runs.status;
            return surface === 'navigation' ? <WorkflowRunsColumnNavigation model={model} testIDPrefix="recovery-runs" />
                : <WorkflowRunsColumnRows model={model} selectedRunId={null} testIDPrefix="recovery-runs" />;
        }
        const prefix = page ? 'workflow-runs' : 'recovery-runs';
        const screen = await renderScreen(page ? <WorkflowRunsHome /> : <Column />, { wrapper: Wrapper });
        try {
            if (!page) await vi.waitFor(() => expect(runStatus).toBe('failed'));
            await vi.waitFor(() => expect(screen.findHostByTestId(`${prefix}:failed`)).not.toBeNull());
            const notice = screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === `${prefix}:failed`)!;
            expect(notice.props.action).toMatchObject({ label: 'workflows.retry' });
            expect(notice.props.diagnosticCode).toBe('storage_unavailable');
            const state = screen.findAll(node => node.props.testID === `${prefix}:failed` && node.props.bindings !== undefined)[0]!;
            expect(state.props.size).toBe(page ? surface === 'phone' ? 'phone' : 'page' : 'line');
            failed = false;
            await screen.pressByTestIdAsync(`${prefix}:failed:retry`);
            await vi.waitFor(() => expect(screen.findHostByTestId(`${prefix}:${surface === 'navigation' ? 'all' : 'empty'}`)).not.toBeNull());
            expect(screen.findHostByTestId(`${prefix}:failed`)).toBeNull();
        } finally { await screen.unmount(); }
    });

    it.each(['page', 'column'] as const)('shows no matches when successful Runs are filtered to Failed (%s)', async surface => {
        const { createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { WORKFLOW_RUN_VIEW_ACTION_IDS } = await import('@happier-dev/protocol/actions/scopeActionIdsV1');
        const { invokeScopeAction } = await import('@/sync/ops/actions/scopeActionFamily');
        const { WorkflowRunsHome } = await import('./WorkflowRunsHome');
        const { WorkflowRunsColumnRows } = await import('../column/WorkflowRunsColumnRows');
        const { useWorkflowRunCollection } = await import('./useWorkflowRunCollection');
        const run = createWorkflowRunSummaryFixture({ id: 'successful-run', state: 'succeeded',
            ownerAccountId: 'account-a', origin: { kind: 'direct' } });
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [run], metadataByRunId: {} } };
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'Unexpected fixture request' };
        });
        function Column() {
            const model = useWorkflowRunCollection(true);
            return <WorkflowRunsColumnRows model={model} selectedRunId={null} testIDPrefix="filtered-runs" />;
        }
        const screen = await renderScreen(surface === 'page' ? <WorkflowRunsHome /> : <Column />, { wrapper: Wrapper });
        const prefix = surface === 'page' ? 'workflow-runs' : 'filtered-runs';
        try {
            await vi.waitFor(() => expect(screen.findHostByTestId(`${prefix}:row:${run.id}`)).not.toBeNull());
            await act(async () => {
                expect(await invokeScopeAction(WORKFLOW_RUN_VIEW_ACTION_IDS.set, {
                    filters: { results: { include: ['failed'], exclude: [] } },
                })).toMatchObject({ ok: true });
            });
            expect(screen.findHostByTestId(`${prefix}:row:${run.id}`)).toBeNull();
            expect(screen.getTextContent()).toContain('common.noMatches');
        } finally { await screen.unmount(); }
    });

    it('narrows Runs to the Workflow its link names, once', async () => {
        const { createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { WORKFLOW_RUN_VIEW_ACTION_IDS } = await import('@happier-dev/protocol/actions/scopeActionIdsV1');
        const { invokeScopeAction } = await import('@/sync/ops/actions/scopeActionFamily');
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { WorkflowRunsHome } = await import('./WorkflowRunsHome');
        const [own, other] = ['saved-a', 'saved-b'].map(sourceArtifactId => createWorkflowRunSummaryFixture({
            id: `run-${sourceArtifactId}`, sourceArtifactId, state: 'succeeded', ownerAccountId: 'account-a', origin: { kind: 'direct' } }));
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [own, other], metadataByRunId: {} } };
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'Unexpected fixture request' };
        });
        let address: Record<string, string> = {};
        function Page() {
            const [params, setParams] = React.useState<Record<string, string>>({ workflow: 'saved-a' });
            address = params;
            return <DestinationInstanceHost tabId="runs-tab" ref={{ kind: 'workflows', params }} pathname="/workflows/runs" focused visible
                navigation={{ push: vi.fn(), back: vi.fn(), replace: vi.fn(), setParams: (values) => setParams((current) => Object.fromEntries(
                    Object.entries({ ...current, ...values }).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))) }}>
                <WorkflowRunsHome />
            </DestinationInstanceHost>;
        }
        const screen = await renderScreen(<Page />, { wrapper: Wrapper });
        try {
            await vi.waitFor(() => expect(screen.findHostByTestId(`workflow-runs:row:${own!.id}`)).not.toBeNull());
            expect(screen.findHostByTestId(`workflow-runs:row:${other!.id}`)).toBeNull();
            expect(address).toEqual({});
            // From then on the filter is the person's: cleared, every Run is back.
            await act(async () => { expect(await invokeScopeAction(WORKFLOW_RUN_VIEW_ACTION_IDS.reset, {})).toMatchObject({ ok: true }); });
            expect(screen.findHostByTestId(`workflow-runs:row:${other!.id}`)).not.toBeNull();
        } finally { await screen.unmount(); }
    });

    it.each(['page', 'column'] as const)('keeps Run date groups current across the Amsterdam DST weekend (%s)', async surface => {
        const { createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { WorkflowRunsHome } = await import('./WorkflowRunsHome');
        const { WorkflowRunsColumnRows } = await import('../column/WorkflowRunsColumnRows');
        const { useWorkflowRunCollection } = await import('./useWorkflowRunCollection');
        const runs = ['2026-03-29T10:00:00+02:00', '2026-03-30T10:00:00+02:00'].map((createdAt, index) =>
            createWorkflowRunSummaryFixture({ id: `calendar-run-${index}`, createdAt: new Date(createdAt).toISOString(),
                ownerAccountId: 'account-a', origin: { kind: 'direct' } }));
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs, metadataByRunId: {} } };
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'Unexpected fixture request' };
        });
        function Column() {
            const model = useWorkflowRunCollection(true);
            return <WorkflowRunsColumnRows model={model} selectedRunId={null} testIDPrefix="calendar-runs" />;
        }
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(new Date('2026-03-30T23:59:30+02:00'));
        const screen = await renderScreen(surface === 'page' ? <WorkflowRunsHome /> : <Column />, { wrapper: Wrapper });
        try {
            const prefix = surface === 'page' ? 'workflow-runs' : 'calendar-runs';
            await vi.waitFor(() => expect(screen.findHostByTestId(`${prefix}:row:${runs[1]!.id}`)).not.toBeNull());
            expect(screen.getTextContent()).toContain('sessionHistory.today');
            expect(screen.getTextContent()).toContain('sessionHistory.yesterday');
            await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
            expect(screen.getTextContent()).not.toContain('sessionHistory.today');
            expect(screen.getTextContent()).toContain('sessionHistory.yesterday');
        } finally { await screen.unmount(); vi.useRealTimers(); }
    });

    it('holds an inline Workflow name after a failed refresh, then replaces or clears it from a settled read', async () => {
        const { renderHook } = await import('@/dev/testkit');
        const { useWorkflowInlineLabelsById } = await import('../triggers/useWorkflowTriggerSetsById');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { AutomationDefinitionListResponseSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
        const id = 'recovery-inline-workflow';
        let name: string | null = 'Morning digest';
        let status = 200;
        let requests = 0;
        automationDefinitionResponse = async (url, init) => {
            if (url.pathname !== '/v3/automations/query' || init?.method !== 'POST') return undefined;
            requests += 1;
            if (status !== 200) return Response.json({ error: status === 403 ? 'forbidden' : 'storage_unavailable' }, { status });
            return Response.json(AutomationDefinitionListResponseSchema.parse({ automations: name === null ? [] : [{
                id, name, description: null, enabled: true, templateVersion: 1, workflowDefinitionId: null,
                scopeSessionId: null, targetType: null, existingSessionId: null, lastRunAt: null,
                createdAt: 1, updatedAt: 1, assignments: [], triggers: [],
            }], nextCursor: null }));
        };
        const hook = await renderHook(() => useWorkflowInlineLabelsById([id], { demanded: true }));
        await vi.waitFor(() => expect(hook.getCurrent().get(id)).toBe(name));
        const heldLabels = hook.getCurrent();
        const scope = storage.getState().profileScope!;
        async function refresh() {
            const before = requests;
            await act(async () => publishHomeAccountChange(scope.serverId, [`automation:${id}`]));
            await vi.waitFor(() => expect(requests).toBeGreaterThan(before));
            await act(async () => {});
        }
        status = 503;
        await refresh();
        expect(hook.getCurrent().get(id)).toBe('Morning digest');
        expect(hook.getCurrent()).toBe(heldLabels);
        status = 200;
        name = 'Evening digest';
        await refresh();
        await vi.waitFor(() => expect(hook.getCurrent().get(id)).toBe(name));
        status = 403;
        await refresh();
        await vi.waitFor(() => expect(hook.getCurrent().get(id)).toBeNull());
        status = 200;
        await refresh();
        await vi.waitFor(() => expect(hook.getCurrent().get(id)).toBe(name));
        name = null;
        await refresh();
        await vi.waitFor(() => expect(hook.getCurrent().get(id)).toBeNull());
    });

    it('never names a trigger-set Workflow by its storage label', async () => {
        const { renderHook } = await import('@/dev/testkit');
        const { useWorkflowInlineLabelsById } = await import('../triggers/useWorkflowTriggerSetsById');
        const { AutomationDefinitionListResponseSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
        const { WORKFLOW_TRIGGER_SET_STORAGE_NAME } = await import('@happier-dev/protocol/workflows/workflowStepLabel');
        const id = 'trigger-set-workflow';
        let addressedReads = 0;
        automationDefinitionResponse = async (url, init) => {
            if (url.pathname !== '/v3/automations/query' || init?.method !== 'POST') return undefined;
            // Only the label read addresses Automations by id; the Account trigger read holds no set here.
            if (JSON.parse(String(init.body))?.automationIds === undefined) return Response.json({ automations: [], nextCursor: null });
            addressedReads += 1;
            return Response.json(AutomationDefinitionListResponseSchema.parse({ automations: [{
                id, name: WORKFLOW_TRIGGER_SET_STORAGE_NAME, description: null, enabled: true, templateVersion: 1,
                workflowDefinitionId: null, scopeSessionId: null, targetType: null, existingSessionId: null, lastRunAt: null,
                createdAt: 1, updatedAt: 1, assignments: [], triggers: [],
            }], nextCursor: null }));
        };
        const hook = await renderHook(() => useWorkflowInlineLabelsById([id], { demanded: true }));
        await vi.waitFor(() => expect(hook.getCurrent().has(id)).toBe(true));
        // The storage label is not a name anyone chose.
        expect(hook.getCurrent().get(id)).toBeNull();
        expect(addressedReads).toBe(1);
    });

    it('names a trigger-set Workflow by what it runs when Runs is the first surface mounted', async () => {
        const { renderHook } = await import('@/dev/testkit');
        const { useWorkflowInlineLabelsById } = await import('../triggers/useWorkflowTriggerSetsById');
        const { AutomationDefinitionDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
        const { AutomationStoredWorkflowDefinitionRecipeV2Schema } = await import('@happier-dev/protocol/automations/automationWorkflowRecipeV2');
        const { WORKFLOW_TRIGGER_SET_STORAGE_NAME } = await import('@happier-dev/protocol/workflows/workflowStepLabel');
        const { createWorkflowDefinitionFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const id = 'first-surface-trigger-set';
        const inlineDefinition = createWorkflowDefinitionFixture({ blocks: [{ kind: 'action', id: 'notify', actionId: 'notifications.notify_me',
            input: { message: { kind: 'literal', value: 'The nightly build finished' } } }] });
        const detail = AutomationDefinitionDetailSchema.parse({ id, name: WORKFLOW_TRIGGER_SET_STORAGE_NAME, description: null, enabled: true,
            workflowDefinitionId: null, scopeSessionId: null, targetType: null, existingSessionId: null,
            templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
            assignments: [{ machineId: 'm1', enabled: true, priority: 0, updatedAt: 1 }],
            executionRecipe: AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({ v: 2, templateVersion: 1,
                workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' }, inlineDefinition } },
                triggerEvidence: null }),
            triggers: [{ id: 't1', revision: 1, enabled: true, createdAt: 1, updatedAt: 1, kind: 'schedule',
                triggerDefinitionEnvelope: null, nextRunAt: null,
                schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } }],
        });
        const { executionRecipe: _privateRecipe, triggers, ...listItem } = detail;
        const listRow = { ...listItem, triggers: triggers.map(({ triggerDefinitionEnvelope: _privateEnvelope, ...trigger }) => trigger) };
        let labelReads = 0;
        automationDefinitionResponse = async (url, init) => {
            if (url.pathname === `/v3/automations/${id}`) return Response.json(detail);
            if (url.pathname !== '/v3/automations/query' || init?.method !== 'POST') return undefined;
            const query = JSON.parse(String(init.body));
            if (query?.automationIds !== undefined) labelReads += 1;
            return Response.json({ automations: [query?.details === true ? detail : listRow], nextCursor: null });
        };
        expect(storage.getState().workflowTriggerSetsById[id]).toBeUndefined();
        // Runs opened directly: no Library or other trigger surface has loaded the Account's sets.
        const hook = await renderHook(() => useWorkflowInlineLabelsById([id], { demanded: true }));
        await vi.waitFor(() => expect(hook.getCurrent().get(id)).toBe('workflows.triggers.then.notifyMe'));
        // The Runs label read stays one addressed read; the name comes from the Account's own trigger read.
        expect(labelReads).toBe(1);
    });

    it('draws "Your workflows" as the scene 8 table: Uses, Trigger, Steps, Last run, opt-in Next run, Last 8 runs, State', async () => {
        windowSize.width = 1440;
        const definitionId = '10000000-0000-4000-8000-000000000083';
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [{
                kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Nightly dependency check' }, ownerAccountId: 'account-a', access: 'owner',
                contentStatus: 'available', stepCount: 3, nextRunAt: null,
                triggers: [{ kind: 'schedule', enabled: false, remainingOccurrences: null,
                    schedule: { kind: 'interval', scheduleExpr: null, everyMs: 3_600_000, timezone: null } }],
            }] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { remainingSourceArtifactIds: [], summaries: [{
                sourceArtifactId: definitionId, recent: [recent({ runId: 'run-waits', state: 'running', attentionRequired: true, invocationAttentionRequired: true })],
                lastRun: null, needsYouCount: 1, needsYouRunId: 'run-waits' }] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'Unexpected fixture request' };
        });
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        try {
            const { HostCollection } = await import('@happier-dev/plugin-ui');
            const library = () => screen.findAllByType(HostCollection).find(node => node.props.testID === 'workflows-home:collection')!;
            await vi.waitFor(() => expect(library().props.model.keys).toEqual([definitionId]));
            const fields = library().props.anatomy.fields as readonly { key: string; defaultHidden?: boolean; render: (row: unknown) => unknown }[];
            const firstRow = () => library().props.model.sections.flatMap((section: { items: unknown[] }) => section.items)[0];
            const stateOf = () => fields.find(field => field.key === 'state')!.render(firstRow()) as
                { props: { state: unknown; needsYouRunId: string | null; onOpenRun: (runId: string) => void } };
            await vi.waitFor(() => expect(stateOf().props.state).toBe('needsYou'));
            expect(fields.map(field => field.key)).toEqual(['uses', 'trigger', 'steps', 'lastRun', 'nextRun', 'recentRuns', 'state']);
            // Next run is the opt-in column (owner 2026-11-19); the rest show by default.
            expect(fields.filter(field => field.defaultHidden === true).map(field => field.key)).toEqual(['nextRun']);
            const row = library().props.model.sections.flatMap((section: { items: unknown[] }) => section.items)[0];
            // Off is said once, in the State cell: the trigger sentence doesn't repeat it.
            expect(fields.find(field => field.key === 'trigger')!.render(row)).not.toContain('workflows.triggers.row.off');
            expect(fields.find(field => field.key === 'steps')!.render(row)).toBe(3);
            // The state speaks in one place (the State cell), and the run that needs you is one press away.
            const state = stateOf();
            expect(state.props.needsYouRunId).toBe('run-waits');
            await act(async () => { state.props.onOpenRun('run-waits'); });
            expect(routerPush).toHaveBeenLastCalledWith(expect.stringContaining('/workflows/runs/run-waits'));
        } finally {
            await screen.unmount();
        }
    });

    it('switches the same workflow library from the table to cards without reading workflow bodies', async () => {
        const previousWidth = windowSize.width;
        windowSize.width = 1440;
        const definitionId = '10000000-0000-4000-8000-000000000082';
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [{
                kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Release notes' }, ownerAccountId: 'account-a', access: 'owner',
                contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
            }] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'Unexpected fixture request' };
        });
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        try {
            const { HostCollection } = await import('@happier-dev/plugin-ui');
            const library = () => screen.findAllByType(HostCollection).find(node => node.props.testID === 'workflows-home:collection')!;
            await vi.waitFor(() => expect(library().props.model.keys).toEqual([definitionId]));
            expect(library().props.presentation).toBe('table');
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const action = createDefaultActionExecutor();
            const scope = storage.getState().profileScope!;
            const context = { surface: 'agent' as const, serverId: scope.serverId, expectedAccountId: scope.accountId };
            const workflowReads = () => execute.mock.calls.map(([id]) => id)
                .filter(id => id === 'workflow.definition.list' || id === 'workflow.run.summaries' || id === 'workflow.definition.get');
            await vi.waitFor(() => expect(workflowReads()).toContain('workflow.run.summaries'));
            const initialReads = workflowReads();
            expect(initialReads).not.toContain('workflow.definition.get');
            await act(async () => {
                expect(await action.execute('settings.set', {
                    anchor: 'appearance.collectionDisplay', value: { kind: 'workflow', presentation: 'grid' },
                }, context)).toMatchObject({ ok: true });
            });
            expect(library().props.presentation).toBe('grid');
            expect(library().props.model.keys).toEqual([definitionId]);
            await screen.pressByTestIdAsync('workflows-home:presentation:table');
            await vi.waitFor(() => expect(library().props.presentation).toBe('table'));
            await vi.waitFor(() => expect(storage.getState().settings.collectionDisplayPreferencesV1.workflow?.presentation).toBe('table'));
            expect(library().props.model.keys).toEqual([definitionId]);
            const settingsVersion = storage.getState().settingsVersion;
            await act(async () => {
                expect(await action.execute('settings.set', {
                    anchor: 'appearance.collectionDisplay', value: { kind: 'workflow', presentation: 'table' },
                }, context)).toMatchObject({ ok: true });
            });
            expect(storage.getState().settingsVersion).toBe(settingsVersion);
            expect(workflowReads()).toEqual(initialReads);
        } finally {
            windowSize.width = previousWidth;
            await screen.unmount();
        }
    });

    it('shows the trigger, last-run age and loaded history in the table, phone list and cards', async () => {
        const { HostCollection } = await import('@happier-dev/plugin-ui');
        const { AutomationDefinitionDetailSchema, AutomationDefinitionDetailsRequestSchema, AutomationDefinitionListRequestSchema,
            AutomationDefinitionListResponseSchema } =
            await import('@happier-dev/protocol/automations/automationApiV3');
        const { createWorkflowAutomationLastRunSummaryFixture, createWorkflowDefinitionFixture, createWorkflowRunRecentSummaryFixture, createWorkflowRunSummaryFixture } =
            await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { formatOnceScheduleInstant } = await import('../triggers/triggerSchedule');
        const accountId = 'account-schedule';
        const inlineDefinition = createWorkflowDefinitionFixture();
        const { t } = await import('@/text');
        const scheduledAt = Date.now();
        const nextAt = scheduledAt + 3_600_000;
        const startedAt = new Date(scheduledAt).toISOString();
        const time = formatOnceScheduleInstant(scheduledAt);
        const once = { kind: 'once', scheduledAt };
        const recurring = { kind: 'interval', everyMs: 3_600_000, scheduleExpr: null, timezone: null };
        const cases = [
            { id: 'missed', schedule: once, remaining: 0, next: null, trigger: t('workflows.triggers.once.missedOn', { time }),
                hasStarted: false, runState: 'missed' as const },
            { id: 'ran', schedule: once, remaining: 0, next: null, trigger: t('workflows.triggers.once.ranOn', { time }),
                hasStarted: true, runState: 'succeeded' as const },
            { id: 'stopped', schedule: once, remaining: 0, next: null, trigger: t('workflows.triggers.once.stoppedOn', { time }),
                hasStarted: false, runState: 'cancelled' as const },
            { id: 'pending', schedule: { ...once, scheduledAt: nextAt }, remaining: 1, next: nextAt,
                trigger: t('workflows.triggers.once.at', { time: formatOnceScheduleInstant(nextAt) }), hasStarted: false },
            { id: 'recurring', schedule: recurring, remaining: null, next: nextAt, trigger: t('workflows.triggers.summary.everyHours', { count: 1 }), hasStarted: true },
            { id: 'waiting', schedule: once, remaining: 0, next: null, trigger: t('workflows.triggers.once.missedOn', { time }),
                hasStarted: false, runState: 'missed' as const, recentRunState: 'queued' as const },
            { id: accountId, schedule: recurring, remaining: null, next: nextAt,
                trigger: t('workflows.triggers.summary.everyHours', { count: 1 }), hasStarted: true },
        ].map((scenario, index) => ({ ...scenario, definitionId: scenario.id === accountId
            ? `account-trigger:${accountId}` : `10000000-0000-4000-8000-00000000007${index}` }));
        const automations = cases.map(({ id, definitionId, schedule, remaining, next, hasStarted, runState }) => AutomationDefinitionDetailSchema.parse({
            id, name: `Scheduled ${id}`, description: null, enabled: true,
            workflowDefinitionId: id === accountId ? null : definitionId, scopeSessionId: null, targetType: null, existingSessionId: null,
            templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
            assignments: [{ machineId: 'm1', enabled: true, priority: 0, updatedAt: 1 }],
            executionRecipe: { v: 2, templateVersion: 1, workflow: { t: 'plain', v: {
                workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
                ...(id === accountId ? { inlineDefinition } : {}),
            } }, triggerEvidence: null },
            triggers: [{ id: `trigger-${id}`, revision: 1, enabled: true, createdAt: 1, updatedAt: 1, kind: 'schedule',
                triggerDefinitionEnvelope: null, nextRunAt: next, remainingOccurrences: remaining, schedule }],
            ...(runState === undefined ? {} : { scheduleOccurrences: [{ triggerId: `trigger-${id}`, triggerRevision: 1,
                scheduledFor: scheduledAt, held: false, startedAt: hasStarted ? scheduledAt : null, runState }] }),
        }));
        const list = AutomationDefinitionListResponseSchema.parse({ automations: automations.map(({
            executionRecipe: _recipe, scheduleOccurrences: _occurrences, triggers, ...definition
        }) => ({ ...definition, triggers: triggers.map(({ triggerDefinitionEnvelope: _envelope, ...trigger }) => trigger) })), nextCursor: null });
        automationDefinitionResponse = async (url, init) => {
            if (url.pathname === '/v3/automations') return Response.json(list);
            if (url.pathname !== '/v3/automations/query' || init?.method !== 'POST') return undefined;
            const input = JSON.parse(String(init.body));
            const details = input?.details === true;
            const query = details ? AutomationDefinitionDetailsRequestSchema.parse(input) : AutomationDefinitionListRequestSchema.parse(input);
            const rows = details ? automations : list.automations;
            return Response.json({ automations: rows.filter(row => row.workflowDefinitionId == null ? query.scope !== 'account_saved'
                : query.scope !== 'account_inline'
                    && (query.workflowDefinitionId === undefined || query.workflowDefinitionId === row.workflowDefinitionId)
                    && (query.workflowDefinitionIds === undefined || query.workflowDefinitionIds.includes(row.workflowDefinitionId))), nextCursor: null });
        };
        const missed = createWorkflowRunSummaryFixture({ id: 'run-missed', sourceArtifactId: cases[0]!.definitionId,
            origin: { kind: 'automation', automationId: 'missed' },
            state: 'missed', workflowCustodyState: 'settled', finishedAt: startedAt });
        execute.mockImplementation(async (actionId: string, input: { automationIds?: string[]; sourceArtifactIds?: string[] }) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: cases.filter(({ id }) => id !== accountId).map(({ id, definitionId, next }) => ({
                kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: `Scheduled ${id}` }, contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: next,
            })) } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [missed], metadataByRunId: {} } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: {
                ...(input.sourceArtifactIds !== undefined ? {
                    remainingSourceArtifactIds: [],
                    summaries: cases.filter(({ id, definitionId }) => id !== 'missed' && input.sourceArtifactIds?.includes(definitionId))
                        .map(({ id, definitionId, runState, recentRunState = runState, hasStarted }) => {
                            const recent = recentRunState === undefined && !hasStarted ? null : createWorkflowRunRecentSummaryFixture({
                                runId: `run-${id}`, state: recentRunState ?? 'succeeded',
                            });
                            return { sourceArtifactId: definitionId, recent: recent ? [recent] : [], needsYouCount: 0, needsYouRunId: null,
                                lastRun: hasStarted ? { ...recent, createdAt: startedAt, startedAt, finishedAt: startedAt } : null };
                        }),
                } : {}),
                ...(input.automationIds !== undefined ? {
                    remainingAutomationIds: [],
                    // A missed occurrence was admitted but never started. The summary endpoint only indexes starts.
                    automationSummaries: cases.filter(({ id }) => input.automationIds?.includes(id)).map(({ id, hasStarted }) => ({
                        automationId: id, lastRun: hasStarted
                            ? createWorkflowAutomationLastRunSummaryFixture({ id: `run-${id}`, startedAt, state: 'succeeded' }) : null,
                    })),
                } : {}),
            } };
            return { ok: false, errorCode: 'unexpected', error: 'Unexpected fixture request' };
        });
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        const previousWidth = windowSize.width;
        try {
            for (const [width, preference, presentation] of [[1440, 'table', 'table'], [390, 'table', 'list'], [1440, 'grid', 'grid']] as const) {
                windowSize.width = width;
                await act(async () => {
                    const { settings } = storage.getState();
                    storage.setState({ settings: { ...settings, collectionDisplayPreferencesV1: {
                        ...settings.collectionDisplayPreferencesV1,
                        workflow: { presentation: preference, lines: 3, details: { trigger: true, steps: false, nextRun: false, lastRun: true } },
                    } } });
                });
                await screen.update(<WorkflowsLibraryHome />);
                const collection = () => screen.findAllByType(HostCollection).find(node => node.props.testID === 'workflows-home:collection');
                const row = (definitionId: string) => {
                    const rowId = `workflows-home:row:${definitionId}`;
                    // Row presses may be layered behind the content; inspect the whole item, including its cells.
                    return screen.findAllByTestId(presentation === 'grid' ? `${rowId}:chrome` : rowId)[0];
                };
                const strips = (definitionId: string) => {
                    const item = row(definitionId);
                    return item === undefined ? [] : findAllHostTestInstances(item, node =>
                        node.props.accessibilityRole === 'image'
                        && String(node.props.accessibilityLabel).startsWith('workflows.destination.strip.'));
                };
                const text = (definitionId: string) => {
                    const item = row(definitionId);
                    return item === undefined ? [] : findAllHostTestInstances(item, node => node.children.some(child => typeof child === 'string'))
                        .flatMap(node => node.children.filter(child => typeof child === 'string'));
                };
                await vi.waitFor(() => {
                    expect(collection()?.props.presentation).toBe(presentation);
                    expect(collection()?.props.model.keys, `${presentation} row keys`)
                        .toEqual(expect.arrayContaining(cases.map(({ definitionId }) => definitionId)));
                });
                await reportCollectionLayout(screen, 'workflows-home:collection', { width, height: 900 });
                const age = t('time.nowShort');
                await vi.waitFor(() => {
                    for (const { id, definitionId } of cases) expect(text(definitionId), `${presentation}: ${id} rendered text`).not.toHaveLength(0);
                    expect(text(cases[1]!.definitionId), `${presentation}: last-started Run is loaded`)
                        .toEqual(expect.arrayContaining([expect.stringContaining(age)]));
                    expect(text(cases.find(({ id }) => id === 'waiting')!.definitionId), `${presentation}: waiting state`).toContain(t('workflows.runState.queued'));
                });
                const unread = cases.find(({ id }) => id === 'missed')!;
                const empty = cases.find(({ id }) => id === 'pending')!;
                const zeroRuns = t('workflows.destination.strip.labelPlain', { count: 0 });
                expect.soft(strips(unread.definitionId), `${presentation}: unread history`).toHaveLength(0);
                const accountRow = cases.find(({ id }) => id === accountId)!;
                expect.soft(strips(accountRow.definitionId), `${presentation}: Account last run`).toHaveLength(1);
                expect(strips(empty.definitionId).map(node => node.props.accessibilityLabel), `${presentation}: loaded empty history`)
                    .toEqual([zeroRuns]);
                expect(strips(empty.definitionId)[0]!.children, `${presentation}: loaded empty places`).toHaveLength(8);
                for (const { id, definitionId, trigger, hasStarted } of cases) {
                    const copy = text(definitionId);
                    if (id === 'waiting') {
                        expect.soft(copy, `${presentation}: waiting trigger`).not.toContain(trigger);
                    } else if (id !== accountId) {
                        expect.soft(copy, `${presentation}: ${id} trigger`).toContain(trigger);
                        if (presentation === 'table') {
                            const row = screen.findAllHostsByTestId(`workflows-home:row:${definitionId}`);
                            const labels = row.map(node => node.props['aria-label'] ?? node.props.accessibilityLabel);
                            expect.soft(labels, `${id}: full trigger on the table row's accessible name`)
                                .toContainEqual(expect.stringContaining(trigger));
                        }
                    }
                    expect.soft(copy.filter(line => line.includes(age) || line === t('workflows.destination.neverRan')),
                        `${presentation}: ${id} last run`).toEqual(hasStarted
                            ? [presentation === 'table' ? age : t('workflows.destination.lastRunStandalone', { age })]
                            : []);
                }
            }
            // The waiting Run's sleeping computer is woken for it: the Workflow's state says so instead of only that it waits.
            const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
            const waitingId = cases.find(({ id }) => id === 'waiting')!.definitionId;
            await act(async () => {
                storage.getState().applyMachines([createMachineFixture({ id: 'guest', active: false, activeAt: 1,
                    managedInputRuntime: { nativeReady: false, wakeState: 'starting', state: 'starting' } })]);
                storage.getState().applyWorkflowRunListPage({ windowId: 'all', mode: 'append', nextCursor: null, lastSuccessfulReadAt: 1,
                    runs: [createWorkflowRunSummaryFixture({ id: 'run-waiting', sourceArtifactId: waitingId, state: 'queued', machineId: 'guest' })] });
            });
            await vi.waitFor(() => expect(findAllHostTestInstances(screen.findAllByTestId(`workflows-home:row:${waitingId}:chrome`)[0]!,
                node => node.children.some(child => typeof child === 'string')).flatMap(node => node.children).join(' '))
                .toContain('managedWake.starting'));
        } finally {
            windowSize.width = previousWidth;
            await screen.unmount();
        }
    });

    it('files the mounted saved Workflow in a subfolder and groups its retained row there', async () => {
        const definitionId = '10000000-0000-4000-8000-000000000098';
        const scope = storage.getState().profileScope!;
        const folder = {
            folderId: 'delivery', folderKey: 'delivery', archivedAt: null, sortKey: null,
            parentFolderId: null, parentFolderKey: null, createdAt: 1, updatedAt: 1,
            display: { t: 'plain', v: { name: 'Delivery', icon: null } },
        };
        const subfolder = {
            ...folder, folderId: 'hotfixes', folderKey: 'hotfixes',
            parentFolderId: folder.folderId, parentFolderKey: folder.folderKey,
            display: { t: 'plain', v: { name: 'Hotfixes', icon: null } },
        };
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [{
                kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Release notes' }, ownerAccountId: scope.accountId, access: 'owner',
                contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
            }] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'Unexpected fixture request' };
        });
        const boundary = httpBoundary!;
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        let assigned: string | null = null;
        setRuntimeFetch((input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v2/session-organization' && url.searchParams.get('entityKind') === 'workflow') {
                expect(url.searchParams.get('includeAllFolderAssignments')).toBe('true');
                expect(url.searchParams.has('assignmentEntityIds')).toBe(false);
                return Promise.resolve(Response.json({ snapshot: {
                    schemaVersion: 1, version: 1, folders: [folder, subfolder], folderAssignments: [], pins: [],
                    tags: [], tagAssignments: [], orderEntries: [], labels: [],
                    entityFolderAssignments: assigned ? [{ entityKind: 'workflow', entityId: definitionId, folderId: assigned }] : [],
                } }));
            }
            if (url.pathname === '/v2/session-organization/batch' && init?.method === 'POST') {
                const previousFolderId = assigned;
                const body = JSON.parse(String(init.body));
                expect(body).toEqual({ sessionIds: [definitionId], op: { kind: 'folder', request: { entityKind: 'workflow', folderId: 'hotfixes' } } });
                assigned = body.op.request.folderId;
                return Promise.resolve(Response.json({ results: [{ sessionId: definitionId, ok: true, result: {
                    entityKind: 'workflow', entityId: definitionId, folderId: assigned, previousFolderId } }] }));
            }
            return boundary.request(input, init);
        });
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        try {
            const { HostCollection } = await import('@happier-dev/plugin-ui');
            const library = () => screen.findAllByType(HostCollection).find(node => node.props.testID === 'workflows-home:collection')!;
            await vi.waitFor(() => expect(library().props.model.keys).toEqual([definitionId]));
            await vi.waitFor(() => expect(storage.getState().organizationWorkflowFolderAssignmentsByServerId[scope.serverId]).toBeDefined());
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            await act(async () => {
                expect(await createDefaultActionExecutor().execute('session.folder.set', {
                    entityKind: 'workflow', entityId: definitionId, folderId: subfolder.folderId,
                }, { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId })).toMatchObject({ ok: true });
            });
            const filedGroup = (library().props.model.sections as readonly {
                items: readonly { key: string }[];
                group: unknown;
            }[]).find(section => section.items.some(item => item.key === definitionId))?.group;
            expect(filedGroup).toMatchObject({
                title: 'Delivery / Hotfixes', section: { key: 'sections' },
            });
            expect(assigned).toBe(subfolder.folderId);
        } finally {
            await screen.unmount();
        }
    });

    it('shows a filed Workflow under its qualified folder path and Project', async () => {
        windowSize.width = 1440;
        const scope = storage.getState().profileScope!;
        const definitionId = '10000000-0000-4000-8000-000000000098';
        const workspace = { t: 'workspaceScope', serverId: scope.serverId, machineId: 'qa-machine', rootPath: '/work/Customer Portal' };
        const release = {
            folderId: 'delivery', folderKey: 'delivery', archivedAt: null, sortKey: null,
            parentFolderId: null, parentFolderKey: null, createdAt: 1, updatedAt: 1,
            display: { t: 'plain', v: { name: 'Delivery', icon: null, workspace } },
        };
        const hotfixes = { ...release, folderId: 'hotfixes', folderKey: 'hotfixes',
            parentFolderId: release.folderId, parentFolderKey: release.folderKey,
            display: { t: 'plain', v: { name: 'Hotfixes', icon: null, workspace } } };
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [{
                kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Release notes' }, ownerAccountId: scope.accountId, access: 'owner',
                contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
            }] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'Unexpected fixture request' };
        });
        const boundary = httpBoundary!;
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        setRuntimeFetch((input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v2/session-organization' && url.searchParams.get('entityKind') === 'workflow') {
                return Promise.resolve(Response.json({ snapshot: {
                    schemaVersion: 1, version: 1, folders: [release, hotfixes], folderAssignments: [], pins: [],
                    tags: [], tagAssignments: [], orderEntries: [], labels: [],
                    entityFolderAssignments: [{ entityKind: 'workflow', entityId: definitionId, folderId: hotfixes.folderId }],
                } }));
            }
            return boundary.request(input, init);
        });
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        try {
            const { HostCollection } = await import('@happier-dev/plugin-ui');
            const collection = () => screen.findAllByType(HostCollection).find(node => node.props.testID === 'workflows-home:collection')!;
            await vi.waitFor(() => expect(collection().props.model.sections).toEqual(expect.arrayContaining([
                expect.objectContaining({ group: expect.objectContaining({
                    title: 'Delivery / Hotfixes', section: expect.objectContaining({ title: 'Customer Portal' }),
                }), items: [expect.objectContaining({ key: definitionId })] }),
            ])));
        } finally {
            await screen.unmount();
        }
    });

    it('groups a Workflow by the viewer’s own authored placement without opening either document', async () => {
        windowSize.width = 1440;
        const scope = storage.getState().profileScope!;
        const placed = '10000000-0000-4000-8000-000000000083';
        const shared = '10000000-0000-4000-8000-000000000084';
        const workspace = { id: 'payments-checkout', machineId: 'machine-1', serverId: scope.serverId,
            rootPath: '/repo/payments', projectKey: 'payments', label: 'Payments', createdAtMs: 1 };
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [
                { definitionId: placed, access: 'owner', ownerAccountId: scope.accountId, metadata: { title: 'Release notes' } },
                { definitionId: shared, access: 'view', ownerAccountId: 'another-account', metadata: { title: 'Shared report' } },
            ].map(row => ({ ...row, kind: 'workflow-definition.v1', revision: { headerVersion: 1, bodyVersion: 1 },
                contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null })) } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'Unexpected fixture request' };
        });
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        try {
            const { HostCollection } = await import('@happier-dev/plugin-ui');
            const library = () => screen.findAllByType(HostCollection).find(node => node.props.testID === 'workflows-home:collection')!;
            await vi.waitFor(() => expect(library().props.model.keys).toEqual(expect.arrayContaining([placed, shared])));
            await act(async () => {
                storage.getState().activateProjectAccountRowsScope(scope);
                storage.getState().applyProjectAccountRowsForScope(scope, {
                    scope, status: 'ready', coverage: 'complete', workspaceRefs: [workspace], relationships: [],
                    organizations: [], revisionsByPhysicalKey: {},
                });
                storage.getState().applyAuthoringMemory({ workflowProjectTargetsByDefinitionId: {
                    [placed]: { machineId: workspace.machineId, directory: workspace.rootPath, workspaceRefId: workspace.id },
                } });
            });
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            await act(async () => {
                expect(await createDefaultActionExecutor().execute('settings.set', {
                    anchor: 'appearance.collectionDisplay', value: { kind: 'workflow', groupBy: 'project' },
                }, { surface: 'agent', serverId: scope.serverId, expectedAccountId: scope.accountId })).toMatchObject({ ok: true });
            });
            const sections = library().props.model.sections;
            expect(sections).toEqual(expect.arrayContaining([
                expect.objectContaining({ group: expect.objectContaining({ title: 'Payments' }), items: [expect.objectContaining({ key: placed })] }),
                expect.objectContaining({ group: expect.objectContaining({ title: 'workflows.destination.sections.noProject' }), items: [expect.objectContaining({ key: shared })] }),
            ]));
            expect(execute.mock.calls.map(([id]) => id)).not.toContain('workflow.definition.get');
        } finally {
            await screen.unmount();
        }
    });

    it.each([['page', false], ['column', false], ['page', true], ['column', true]] as const)('bulk deletes saved definitions after existing confirmation (%s, partial=%s)', async (surface, partial) => {
        const ids = ['10000000-0000-4000-8000-000000000071', '10000000-0000-4000-8000-000000000072'];
        const deleted = new Set<string>();
        execute.mockImplementation(async (actionId: string, input: Record<string, unknown>) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: ids.filter(id => !deleted.has(id)).map(definitionId => ({
                kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: definitionId }, ownerAccountId: 'account-a', access: 'owner',
                contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
            })) } };
            if (actionId === 'workflow.definition.delete') {
                if (partial && input.definitionId === ids[1]) return { ok: false, errorCode: 'artifact_not_found', error: 'Artifact not found' };
                deleted.add(String(input.definitionId));
                return { ok: true, result: { definitionId: input.definitionId, deleted: true } };
            }
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'Unexpected fixture request' };
        });
        const { HostCollection } = await import('@happier-dev/plugin-ui');
        const { WorkflowsColumn } = await import('../column/WorkflowsColumn');
        const { WorkflowCollectionSelection } = await import('./WorkflowCollectionSelection');
        const screen = await renderScreen(surface === 'page' ? <WorkflowsLibraryHome /> : <WorkflowsColumn surface="plane" />, { wrapper: Wrapper });
        try {
            const collection = () => screen.findAllByType(HostCollection).find(node => node.props.testID === 'workflows-home:collection')!;
            await vi.waitFor(() => expect(surface === 'page' ? collection()?.props.model.keys.length : screen.findHostByTestId(`workflows-column:library:${ids[0]}`) !== null).toBe(surface === 'page' ? 2 : true));
            const store = screen.findAllByType(WorkflowCollectionSelection)[0]?.props.store;
            expect(store).toBeDefined();
            await act(async () => { store.selectAllVisible(); });
            expect([...store.getSnapshot().selectedKeys]).toEqual(ids);
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const action = createDefaultActionExecutor();
            const scope = storage.getState().profileScope!;
            const context = { surface: 'agent' as const, serverId: scope.serverId };
            await act(async () => { await action.execute('workflow.library.view.set', { searchQuery: ids[0] }, context); });
            await vi.waitFor(() => expect(store.getSnapshot().visibleOrderedKeys).toEqual([ids[0]]));
            expect([...store.getSnapshot().selectedKeys]).toEqual(ids);
            await act(async () => { await action.execute('workflow.library.view.reset', {}, context); });
            await act(async () => {
                storage.setState({ profileScope: { ...scope, accountId: 'account-b' } });
                await httpBoundary!.refreshAccount();
            });
            await vi.waitFor(() => expect(store.getSnapshot().count).toBe(0));
            await act(async () => {
                storage.setState({ profileScope: scope });
                await httpBoundary!.refreshAccount();
            });
            await vi.waitFor(() => expect(store.getSnapshot().visibleOrderedKeys).toEqual(ids));
            await act(async () => { store.selectAllVisible(); });
            await screen.pressByTestIdAsync('workflows-home:selection:delete');
            expect(deleted.size).toBe(0);
            await confirmDeletion(screen);
            await vi.waitFor(() => expect(deleted.size).toBe(1));
            await confirmDeletion(screen);
            await vi.waitFor(() => expect([...deleted]).toEqual(partial ? [ids[0]] : ids));
            await vi.waitFor(() => expect([...store.getSnapshot().selectedKeys]).toEqual(partial ? [ids[1]] : []));
            if (partial) expect(screen.getTextContent()).toContain(ids[1]);
        } finally { await screen.unmount(); }
    });

    it('reveals the second failed Run in presented order without opening it', async () => {
        const { createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { isJsonObject, StrictJsonValueSchema } = await import('@happier-dev/protocol/json/strictJsonValue');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { WorkflowRunsHome } = await import('./WorkflowRunsHome');
        const { CompactSearchField } = await import('@/components/ui/forms/CompactSearchField');
        const { HostCollection } = await import('@happier-dev/plugin-ui');
        const runs = ['first', 'second'].map((id, index) => createWorkflowRunSummaryFixture({
            id: `reveal-${id}`, ownerAccountId: 'account-a', origin: { kind: 'direct' }, state: 'failed',
            createdAt: index === 0 ? '2026-09-10T10:00:00.000Z' : '2026-09-09T10:00:00.000Z',
        }));
        const metadataByRunId = {
            [runs[0]!.id]: { kind: 'available', value: { title: 'First check' } },
            [runs[1]!.id]: { kind: 'available', value: { title: 'Second check' } },
        };
        execute.mockImplementation(async (id: string) => {
            if (id === 'workflow.run.list') return { ok: true, result: { runs, metadataByRunId } };
            if (id === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            if (id === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'Unexpected fixture request' };
        });
        const screen = await renderMountedCurrentUiContext(<WorkflowEventsFilterProvider><WorkflowRunsHome /></WorkflowEventsFilterProvider>, { withModalProvider: true });
        try {
            const collection = () => screen.findAllByType(HostCollection).find(node => node.props.testID === 'workflow-runs:collection');
            await vi.waitFor(() => expect(collection()?.props.model.keys).toContain(runs[1]!.id));
            const action = createDefaultActionExecutor();
            const scope = storage.getState().profileScope!;
            const context = { surface: 'agent' as const, serverId: scope.serverId, expectedAccountId: scope.accountId };
            const readContext = async () => {
                const result = await action.execute('ui.current_context.read', { includeRevealTargets: true }, context);
                expect(result).toMatchObject({ ok: true });
                const snapshot = result.ok ? StrictJsonValueSchema.parse(result.result) : null;
                return isJsonObject(snapshot) ? snapshot : null;
            };
            const runRevealTargets = (snapshot: Awaited<ReturnType<typeof readContext>>) => {
                const targets = Array.isArray(snapshot?.revealableTargets) ? snapshot.revealableTargets : [];
                return targets.filter(target => isJsonObject(target)
                    && (target.title === 'First check' || target.title === 'Second check'));
            };
            const snapshot = await readContext();
            const targets = runRevealTargets(snapshot);
            expect(targets).toEqual([
                expect.objectContaining({ title: 'First check', description: expect.stringMatching(/failed/i) }),
                expect.objectContaining({ title: 'Second check', description: expect.stringMatching(/failed/i) }),
            ]);
            const target = targets[1];
            if (!isJsonObject(target) || typeof target.id !== 'string') throw new Error('Missing second Run reveal target');
            const targetId = target.id;
            const { workflowRunRowFromSummary } = await import('@/sync/store/domains/workflowRuns');
            const first = runs[0]!;
            await act(async () => {
                storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(
                    { ...first, state: 'succeeded', revision: first.revision + 1 },
                    { kind: 'available', value: { title: 'First check' } },
                )], scope);
            });
            const nextTargets = runRevealTargets(await readContext());
            expect(nextTargets).toEqual([
                expect.objectContaining({ title: 'First check', description: expect.not.stringMatching(/failed/i) }),
                expect.objectContaining({ title: 'Second check', description: expect.stringMatching(/failed/i), id: targetId }),
            ]);
            await act(async () => {
                expect(await action.execute('ui.current_context.reveal', { targetId }, context)).toMatchObject({ ok: true });
            });
            expect(collection()?.props.model.focusKey).toBe(runs[1]!.id);
            expect(collection()?.props.model.selectionStore.getSnapshot().count).toBe(0);
            expect(routerPush).not.toHaveBeenCalled();
            const opened = Array.isArray(snapshot?.commands) && snapshot.commands.find(value =>
                isJsonObject(value) && value.title === 'Second check' && typeof value.description === 'string');
            if (!isJsonObject(opened) || typeof opened.id !== 'string') throw new Error('Missing second Run open command');
            const commandId = opened.id;
            expect(commandId).not.toBe(targetId);
            const search = screen.findAllByType(CompactSearchField).find(node => node.props.testID === 'workflow-runs:search');
            expect(search).toBeDefined();
            await act(async () => { search!.props.onChangeText('First check'); });
            await vi.waitFor(() => expect(collection()?.props.model.keys).toEqual([runs[0]!.id]));
            expect(await action.execute('ui.current_context.reveal', { targetId }, context)).toMatchObject({
                ok: false, errorCode: 'unsupported_action', error: 'current_ui_target_unavailable',
            });
            expect(await action.execute('ui.current_context.command.invoke', { commandId }, context)).toMatchObject({ ok: false });
        } finally { await screen.unmount(); }
    });

    it('draws Run history in a visible unfocused pane and keeps a hidden pane idle', async () => {
        const { createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { WorkflowRunsHome } = await import('./WorkflowRunsHome');
        const { HostCollection } = await import('@happier-dev/plugin-ui');
        const run = createWorkflowRunSummaryFixture({ id: 'background-run', ownerAccountId: 'account-a' });
        execute.mockImplementation(async (id: string) => id === 'workflow.run.list'
            ? { ok: true, result: { runs: [run], metadataByRunId: {} } }
            : { ok: false, errorCode: 'unexpected', error: 'Unexpected fixture request' });
        const route = { kind: 'workflows', params: { view: 'runs' } } as const;
        const surface = (visible: boolean) => <DestinationInstanceHost tabId="runs-beside-settings" ref={route}
            pathname="/workflows" focused={false} visible={visible} stackOwned><WorkflowRunsHome /></DestinationInstanceHost>;
        const screen = await renderScreen(surface(false), { wrapper: Wrapper });
        try {
            expect(execute.mock.calls.filter(([id]) => id === 'workflow.run.list')).toHaveLength(0);
            await screen.update(surface(true));
            await vi.waitFor(() => expect(screen.findAllByType(HostCollection)
                .find(node => node.props.testID === 'workflow-runs:collection')?.props.model.keys).toEqual([run.id]));
        } finally { await screen.unmount(); }
    });

    it.each([['page', false], ['column', false], ['page', true], ['column', true]] as const)('bulk cancels Runs with each observed revision and names failures (%s, partial=%s)', async (surface, partial) => {
        const { createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { Alert } = await import('react-native');
        // The native alert is the platform presentation boundary; cancellation and failure naming stay real.
        const alert = vi.spyOn(Alert, 'alert');
        const runs = [3, 9].map((revision, index) => createWorkflowRunSummaryFixture({ id: `bulk-run-${index}`, revision, ownerAccountId: 'account-a', origin: { kind: 'direct' } }));
        const metadataByRunId = Object.fromEntries(runs.map((run, index) => [run.id, {
            kind: 'available', value: { title: `Dependency check ${index + 1}` },
        } satisfies import('@happier-dev/protocol/workflows/actionsV1').WorkflowRunPrivateMetadataV1]));
        const cancelled: unknown[] = [];
        execute.mockImplementation(async (actionId: string, input: Record<string, unknown>) => {
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs, metadataByRunId } };
            if (actionId === 'workflow.run.cancel') {
                cancelled.push(input);
                if (partial && input.runId === runs[1]!.id) return Response.json({ error: 'currentness_conflict' }, { status: 409 });
                return { ok: true, result: { run: runs.find(run => run.id === input.runId), intent: 'cancel_requested' } };
            }
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'Unexpected fixture request' };
        });
        const { WorkflowRunsHome } = await import('./WorkflowRunsHome');
        const { HostCollection } = await import('@happier-dev/plugin-ui');
        const { WorkflowRunsColumnRows } = await import('../column/WorkflowRunsColumnRows');
        const { useWorkflowRunCollection } = await import('./useWorkflowRunCollection');
        const { WorkflowCollectionSelection } = await import('./WorkflowCollectionSelection');
        function Column() {
            const model = useWorkflowRunCollection(true);
            return <WorkflowRunsColumnRows model={model} selectedRunId={null} testIDPrefix="bulk-runs-column" />;
        }
        const screen = await renderScreen(surface === 'page' ? <WorkflowRunsHome /> : <Column />, { wrapper: Wrapper });
        try {
            const collection = () => screen.findAllByType(HostCollection).find(node => node.props.testID === 'workflow-runs:collection')!;
            await vi.waitFor(() => expect(surface === 'page' ? collection()?.props.model.keys.length : screen.findHostByTestId(`bulk-runs-column:row:${runs[0]!.id}`) !== null).toBe(surface === 'page' ? 2 : true));
            const store = screen.findAllByType(WorkflowCollectionSelection)[0]?.props.store;
            expect(store).not.toBeNull();
            await act(async () => { store.selectAllVisible(); });
            await screen.pressByTestIdAsync('workflow-runs:selection:cancel');
            await vi.waitFor(() => expect(cancelled).toEqual(runs.map(run => ({ runId: run.id, expectedRevision: run.revision }))));
            await vi.waitFor(() => expect([...store.getSnapshot().selectedKeys]).toEqual(partial ? [runs[1]!.id] : []));
            if (partial) {
                const title = metadataByRunId[runs[1]!.id]!.value.title;
                await vi.waitFor(() => expect(alert.mock.calls.map(([name]) => name)).toContain(title));
                const buttons = alert.mock.calls.find(([name]) => name === title)?.[2];
                buttons?.find(button => button.text === 'approvals.technicalDetails')?.onPress?.();
                const technicalDetails = alert.mock.lastCall?.[1];
                expect(technicalDetails).toContain('currentness_conflict');
                expect(technicalDetails).toMatch(/approvals\.failureTechnicalLabels\.requestId: \S+/);
            }
        } finally { await screen.unmount(); alert.mockRestore(); }
    });

    it('returns focus to the moved New action after the last workflow is deleted on a wide page', async () => {
        const { WorkflowsColumn } = await import('../column/WorkflowsColumn');
        const definitionId = '10000000-0000-4000-8000-000000000081';
        const previousWidth = windowSize.width;
        windowSize.width = 1440;
        let deleted = false;
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: deleted ? [] : [{
                kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Last visible workflow' }, ownerAccountId: 'account-a', access: 'owner',
                contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
            }] } };
            if (actionId === 'workflow.definition.delete') {
                deleted = true;
                return { ok: true, result: { definitionId, deleted: true } };
            }
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'Unexpected fixture request' };
        });
        const focused: string[] = [];
        // Host refs are the native focus boundary; column, library, deletion and focus-return owners stay real.
        const screen = await renderScreen(<WorkflowsColumn surface="page" definitionsContent={<WorkflowsLibraryHome />} />, {
            wrapper: Wrapper,
            createNodeMock: element => ({
                focus: () => { if (typeof element.props.testID === 'string') focused.push(element.props.testID); },
                measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(40, 40, 120, 40),
                scrollTo: () => {},
            }),
        });
        try {
            await vi.waitFor(() => expect(screen.findHostByTestId(`workflows-home:row:${definitionId}`)).not.toBeNull());
            focused.length = 0;
            const { ContextMenu } = await import('@happier-dev/plugin-ui');
            const row = screen.findAll(node => node.props.testID === `workflows-home:row:${definitionId}`
                && Array.isArray(node.props.secondaryActions))[0]!;
            await act(async () => { row.findByType(ContextMenu).props.onSelect('delete'); });
            await vi.waitFor(async () => {
                if (screen.findHostByTestId('actions.confirmation-review.decision-approve')) await confirmDeletion(screen);
                expect(deleted).toBe(true);
            });
            await vi.waitFor(() => expect(screen.findHostByTestId(`workflows-home:row:${definitionId}`)).toBeNull());
            await vi.waitFor(() => expect(screen.findHostByTestId('workflows-home:deleted')).not.toBeNull());
            expect(screen.findHostByTestId('workflows-home:new')).not.toBeNull();
            await vi.waitFor(() => expect(focused).toContain('workflows-home:new'));
        } finally {
            await screen.unmount();
            windowSize.width = previousWidth;
        }
    });
    it('retains unknown trigger facts when only scheduler enrichment is unavailable', async () => {
        const { WorkflowDefinitionListResultV1Schema } = await import('@happier-dev/protocol/workflows/actionsV1');
        const { workflowLibraryRowFilterFacts } = await import('./useWorkflowLibraryView');
        const definition = WorkflowDefinitionListResultV1Schema.parse({ definitions: [{
            kind: 'workflow-definition.v1', definitionId: '10000000-0000-4000-8000-000000000054',
            revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Unavailable trigger summary' },
            contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null, triggerSummaryErrorCode: 'storage_unavailable',
        }] }).definitions[0]!;
        expect(workflowLibraryRowFilterFacts({ key: definition.definitionId, group: 'library', definition }, null).triggered).toBeUndefined();
        expect(workflowLibraryRowFilterFacts({ key: definition.definitionId, group: 'library',
            definition: { ...definition, triggerSummaryErrorCode: undefined } }, null).triggered).toBe(false);
        expect(workflowLibraryRowFilterFacts({ key: definition.definitionId, group: 'library', definition }, null).hunts).toBeUndefined();
        expect(workflowLibraryRowFilterFacts({ key: definition.definitionId, group: 'library',
            definition: { ...definition, previewReviewScopes: [] } }, null).hunts).toBe(false);
        expect(workflowLibraryRowFilterFacts({ key: definition.definitionId, group: 'library',
            definition: { ...definition, previewReviewScopes: ['repository'] } }, null).hunts).toBe(true);
    });
    it('keeps readable rows and shows unavailable summaries when the selected trigger query fails', async () => {
        windowSize.width = 1440;
        const definitionId = '10000000-0000-4000-8000-000000000053';
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [{
                kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Readable workflow' }, ownerAccountId: 'account-a', access: 'owner',
                contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
            }] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const { AutomationDefinitionListRequestSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
        automationDefinitionResponse = async (url, init) => {
            if (url.pathname !== '/v3/automations/query' || init?.method !== 'POST') return undefined;
            const query = AutomationDefinitionListRequestSchema.safeParse(JSON.parse(String(init.body)));
            return query.success && query.data.workflowDefinitionIds?.includes(definitionId)
                ? Response.json({ error: 'storage_unavailable' }, { status: 503 }) : undefined;
        };
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        const { HostCollection } = await import('@happier-dev/plugin-ui');
        const { t } = await import('@/text');
        await vi.waitFor(() => {
            const collection = screen.findAllByType(HostCollection).find(node => node.props.testID === 'workflows-home:collection');
            expect(collection?.props.model.keys).toEqual([definitionId]);
            const row = collection?.props.model.sections[0]?.items[0];
            const fields = collection?.props.anatomy.fields as readonly { key: string; render: (item: unknown) => unknown }[];
            // The trigger cell is the row's secondary line: one text element carrying the unavailable word.
            const cell = fields.find(field => field.key === 'trigger')?.render(row) as React.ReactElement<{ children: string }> | null;
            expect(cell?.props.children).toBe(t('common.unavailable'));
        });
        expect(screen.findHostByTestId('workflows-home:failed')).toBeNull();
    });
    it.each(['library', 'column'] as const)('retains the library and creates a distinct draft for each %s Import entrance', async entrance => {
        const { WorkflowsColumnActions } = await import('../column/WorkflowsColumnActions');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            if (actionId === 'workflow.trigger.list') return { ok: true, result: { sets: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            workflows: true, friends: false, inbox: false, externalSessions: false,
        } });
        let current: WorkspaceNavigationContextValue | null = null;
        let libraryId: string | undefined;
        const navigation = (): WorkspaceNavigationContextValue => {
            if (!current) throw new Error('Workspace owner not mounted');
            return current;
        };
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>{owner => {
            current = owner;
            libraryId ??= owner.state.groups[owner.state.focusedGroupId].activeTabId;
            const tab = owner.state.tabs[libraryId];
            return <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname="/workflows"
                focused={owner.state.groups[owner.state.focusedGroupId].activeTabId === tab.id} visible
                navigation={owner.navigationForTab(tab.id)}>
                {entrance === 'library' ? <WorkflowsLibraryHome /> : <WorkflowsColumnActions canCreate />}
            </DestinationInstanceHost>;
        }}</WorkspaceProvider>, { wrapper: Wrapper });
        const activeTab = () => {
            const state = navigation().state;
            return state.tabs[state.groups[state.focusedGroupId].activeTabId];
        };
        // Workspace hydration admits navigation independently of the mounted controls.
        await vi.waitFor(() => expect(navigation().active).toBe(true));
        const library = activeTab();
        const enter = async () => {
            if (entrance === 'column') {
                const menu = screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'workflows-column:add:menu');
                if (!menu) throw new Error('Import menu missing');
                await act(async () => menu.props.onSelect('import'));
            } else {
                const id = await vi.waitFor(() => {
                    const id = ['workflows-home:import', 'workflows-home:firstVisit:import']
                        .find(id => screen.findHostByTestId(id) !== null);
                    if (!id) throw new Error('Import button missing');
                    return id;
                });
                await screen.pressByTestIdAsync(id);
            }
        };
        await enter();
        const first = activeTab();
        expect(first.id).not.toBe(library.id);
        expect(hrefForDestinationRef(catalog, first.target)).toBe('/workflows/new?importJson=1');
        await act(async () => { navigation().openHref('/workflows'); });
        expect(activeTab().id).toBe(library.id);
        await enter();
        expect(activeTab().id).not.toBe(first.id);
        expect(navigation().state.tabs[first.id]).toBe(first);
        expect(navigation().state.tabs[library.id]).toMatchObject({ target: library.target });
    });

    it('retires the busy plugin discovery split after a zero-reader deletion acknowledgement', async () => {
        const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
        const { renderHook } = await import('@/dev/testkit/hooks/renderHook');
        const { useWorkflowDefinitionLibrary } = await import('./workflowLibraryReads');
        const { createMachineFixture, createPlainMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { createWorkflowActionHttpTransport } = await import('@/dev/testkit/fixtures/workflowActionHttpTransport');
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        const { deleteWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const { RPC_ERROR_CODES } = await import('@happier-dev/protocol/rpc');
        const projection = createDeferred<unknown>();
        const admitted = createDeferred<void>();
        machineRpcAck.mockImplementation(async () => { admitted.resolve(); return projection.promise; });
        const machine = createMachineFixture({ id: 'delete-discovery-machine', activeAt: Date.now() });
        machineRows = [createPlainMachineRowFixture({ id: machine.id, accountId: 'account-a', machine })];
        // Admit the real plain Machine content into Sync's bound RPC projection;
        // a display-only Machine fixture lacks its content mode and cannot authorize RPC.
        const { sync } = await import('@/sync/sync');
        await sync.refreshMachines();
        expect(storage.getState().machines[machine.id]?.storageMode).toBe('plain');
        const removedId = '10000000-0000-4000-8000-000000000001';
        const survivorId = '10000000-0000-4000-8000-000000000002';
        const rows = [removedId, survivorId].map(definitionId => ({
            kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
            metadata: { title: definitionId }, ownerAccountId: 'account-a', access: 'owner', contentStatus: 'available',
            stepCount: 1, triggers: [], nextRunAt: null,
        }));
        let deleted = false;
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: deleted ? [rows[1]] : rows } };
            if (actionId === 'workflow.definition.delete') {
                deleted = true;
                return { ok: true, result: { definitionId: removedId, deleted: true } };
            }
            return { ok: false, error: 'Unexpected fixture request' };
        });
        const initial = await renderHook(() => useWorkflowDefinitionLibrary());
        await vi.waitFor(() => {
            expect(initial.getCurrent().definitions.map(row => row.definitionId)).toEqual([removedId, survivorId]);
            expect(initial.getCurrent().loadingMore).toBe(true);
        });
        await admitted.promise;
        await initial.unmount();
        const confirmation = await renderScreen(<></>, { wrapper: Wrapper });
        const deletion = deleteWorkflowDefinition({ definitionId: removedId });
        await confirmDeletion(confirmation);
        await deletion;
        await act(async () => { projection.resolve({ ok: false, error: 'Daemon unavailable', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND }); await projection.promise; });
        expect(execute.mock.calls.filter(call => call[0] === 'workflow.definition.list')).toHaveLength(1);
        // Keep the next genuine HTTP list pending while observing retained state on remount.
        const refresh = createDeferred<Response>();
        const transport = createWorkflowActionHttpTransport({ fixtureResponse: (actionId, input) => execute(actionId, input), accountId: () => 'account-a' });
        setRuntimeFetch((input, init) => new URL(String(input)).pathname === '/v1/artifacts' ? refresh.promise : transport.fetch(input, init));
        const returned = await renderHook(() => useWorkflowDefinitionLibrary());
        expect(returned.getCurrent().loadingMore).toBe(false);
        expect(returned.getCurrent().hasMore).toBe(true);
        expect(returned.getCurrent().definitions.map(row => row.definitionId)).toEqual([survivorId]);
        expect(returned.getCurrent().deletedDefinitionId).toBe(removedId);
        await act(async () => { refresh.resolve(new Response(JSON.stringify({ error: 'Library unavailable' }), { status: 404 })); await refresh.promise; });
        expect(returned.getCurrent().status).toBe('failed');
        expect(returned.getCurrent().loadingMore).toBe(false);
        await returned.unmount();
    });
    it('measures 500 library rows while one summary changes and unrelated arrivals stay quiet', async () => {
        const { WorkflowDefinitionListResultV1Schema } = await import('@happier-dev/protocol/workflows/actionsV1');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const definitions = WorkflowDefinitionListResultV1Schema.parse({ definitions: Array.from({ length: 500 }, (_, index) => ({
            kind: 'workflow-definition.v1', definitionId: `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
            revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: `Budget workflow ${index}` },
            ownerAccountId: 'account-a', access: 'owner', contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
        })) }).definitions;
        const changedId = definitions[0]!.definitionId;
        let changed = false;
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: {
                summaries: definitions.map(row => ({ sourceArtifactId: row.definitionId, lastRun: null, recent: [],
                    needsYouCount: changed && row.definitionId === changedId ? 1 : 0,
                    needsYouRunId: changed && row.definitionId === changedId ? 'budget-attention-run' : null })),
                remainingSourceArtifactIds: [],
            } };
            return { ok: false, errorCode: 'unexpected', error: 'Unexpected fixture request' };
        });
        rowCosts.clear();
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        await vi.waitFor(() => expect(screen.findHostByTestId(`workflows-home:row:${changedId}`)).not.toBeNull());
        const rows = () => [...rowCosts].filter(([id]) => /^workflows-home:row:10000000-0000-4000-8000-\d{12}$/.test(id));
        await vi.waitFor(() => expect(execute.mock.calls.some(([id]) => id === 'workflow.run.summaries')).toBe(true));
        await act(async () => {});
        // 500 definitions, windowed: only the rows near the page's viewport mount.
        expect(rows().length).toBeGreaterThan(0);
        expect(rows().length).toBeLessThan(100);
        const reset = () => { for (const [, counter] of rows()) counter.reset(); };
        reset(); execute.mockClear();
        const serverId = storage.getState().profileScope!.serverId;
        await act(async () => { publishHomeAccountChange(serverId, ['unrelated-budget-session'], { changeKinds: ['session'] }); });
        expect(execute.mock.calls).toHaveLength(0);
        expect(rows().reduce((sum, [, counter]) => sum + counter.read().renders, 0)).toBe(0);
        changed = true;
        await act(async () => { publishHomeAccountChange(serverId, ['workflow-run:budget-attention-run'], { changeKinds: ['account'] }); });
        // Needs you speaks in the row: the State cell's press (table) or the word leading line 2 (list rows).
        await vi.waitFor(() => expect(screen.findHostByTestId(`workflows-home:row:${changedId}:needsYou`) !== null
            || screen.findAll(node => node.props?.testID === `workflows-home:row:${changedId}:state` && node.props.state === 'needsYou').length > 0)
            .toBe(true));
        const measurement = { rows: rows().length,
            changedRowRenders: rowCosts.get(`workflows-home:row:${changedId}`)?.read().renders,
            unrelatedRowRenders: rows().filter(([id]) => !id.startsWith(`workflows-home:row:${changedId}`))
                .reduce((sum, [, counter]) => sum + counter.read().renders, 0),
            reads: execute.mock.calls.filter(([id]) => id === 'workflow.run.summaries').length };
        console.info('FIN-FLOWBUDGET Library arrival', measurement);
        expect(measurement.reads).toBe(1);
        expect(measurement.changedRowRenders).toBe(1);
        expect(measurement.unrelatedRowRenders).toBe(0);
    });

    it('publishes readable rows despite a generic Home wake while queuing the authoritative follow-up', async () => {
        const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const firstPage = createDeferred<unknown>();
        const followUp = createDeferred<unknown>();
        const definitionId = '10000000-0000-4000-8000-000000000001';
        const row = { kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
            metadata: { title: 'Readable while refresh waits' }, ownerAccountId: 'account-a', access: 'owner',
            contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null };
        let reads = 0;
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return ++reads === 1 ? firstPage.promise : followUp.promise;
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        await act(async () => { publishHomeAccountChange(storage.getState().profileScope!.serverId); });
        await act(async () => { firstPage.resolve({ ok: true, result: { definitions: [row] } }); await firstPage.promise; });
        expect(screen.findHostByTestId(`workflows-home:row:${definitionId}`)).not.toBeNull();
        expect(reads).toBe(2);
        await act(async () => { followUp.resolve({ ok: true, result: { definitions: [row] } }); await followUp.promise; });
        expect(screen.findHostByTestId('workflows-home:deleted')).toBeNull();
    });
    it('opens the owner choice from a readable shared Workflow row', async () => {
        const definitionId = '10000000-0000-4000-8000-000000000001';
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [{
                kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Release checklist' }, ownerAccountId: 'original-author', access: 'view',
                contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
            }] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        const row = await vi.waitFor(() => {
            const match = screen.findAll(node => node.props.testID === `workflows-home:row:${definitionId}`
                && Array.isArray(node.props.secondaryActions))[0];
            expect(match).toBeDefined();
            return match!;
        });
        expect(row.props.secondaryActions).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'copyTo' })]));
        await act(async () => { row.props.onSecondaryAction('copyTo'); });
        await vi.waitFor(() => expect(screen.findByTestId('artifact-copy-destination:yours')).toBeTruthy());
    });

    it('projects a cold editor delete acknowledgement without demanding a library read', async () => {
        const { createWorkflowDefinitionFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const removedId = '10000000-0000-4000-8000-000000000001';
        execute.mockImplementation(async (actionId: string, input: Readonly<{ definitionId?: string }>) => {
            // The Home answers "not found" for the Workflow's other Artifacts, such as its profile.
            if (actionId === 'workflow.definition.get' && input.definitionId === removedId) return { ok: true, result: { definitionId: removedId,
                revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Cold editor workflow' }, access: 'owner',
                definition: createWorkflowDefinitionFixture() } };
            if (actionId === 'workflow.definition.delete') return { ok: true, result: { definitionId: removedId, deleted: true } };
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        await deleteWithConsent(removedId);
        expect(execute.mock.calls.map(call => call[0])).not.toContain('workflow.definition.list');
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        expect(screen.findHostByTestId('workflows-home:deleted')).not.toBeNull();
        expect(screen.findHostByTestId('workflows-home:new')).not.toBeNull();
    });
    it.each([false, true])('applies a canonical delete outcome to the warm library while an older list is pending (unmounted=%s)', async (unmounted) => {
        const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const beforeId = '10000000-0000-4000-8000-000000000003';
        const removedId = '10000000-0000-4000-8000-000000000001';
        const neighborId = '10000000-0000-4000-8000-000000000002';
        const rows = [beforeId, removedId, neighborId].map(definitionId => ({
            kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
            metadata: { title: definitionId === removedId ? 'Delete from editor' : 'Surviving workflow' },
            ownerAccountId: 'account-a', access: 'owner', contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
        }));
        const staleRead = createDeferred<unknown>();
        let deleted = false;
        let listReads = 0;
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') {
                if (++listReads === 2) return staleRead.promise;
                return { ok: true, result: { definitions: deleted ? rows.filter(row => row.definitionId !== removedId) : rows } };
            }
            if (actionId === 'workflow.definition.delete') {
                deleted = true;
                return { ok: true, result: { definitionId: removedId, deleted: true } };
            }
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        let screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        const removedRow = () => screen.findHostByTestId(`workflows-home:row:${removedId}`);
        await vi.waitFor(() => expect(removedRow()).not.toBeNull());
        const scope = storage.getState().profileScope!;
        await act(async () => { publishHomeAccountChange(scope.serverId); });
        expect(listReads).toBe(2);
        if (unmounted) await screen.unmount();
        // The editor uses this same writer; no library-row removal callback runs.
        await deleteWithConsent(removedId);
        if (unmounted) {
            await act(async () => { staleRead.resolve({ ok: true, result: { definitions: rows } }); await staleRead.promise; });
            expect(listReads).toBe(2);
            screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        }
        expect(removedRow()).toBeNull();
        expect(screen.findHostByTestId('workflows-home:deleted')).not.toBeNull();
        const { Collection } = await import('@happier-dev/plugin-ui');
        expect(screen.findAllByType(Collection)[0]!.props.selection.focusRequest).toEqual({ key: unmounted ? beforeId : neighborId });
        const resurrected: boolean[] = [];
        const { useWorkflowDefinitionLibrary: useLibrary } = await import('./workflowLibraryReads');
        function DeletionObserver() {
            const library = useLibrary();
            resurrected.push(library.definitions.some(row => row.definitionId === removedId));
            return null;
        }
        const observer = await renderScreen(<DeletionObserver />);
        await act(async () => { staleRead.resolve({ ok: true, result: { definitions: rows } }); await staleRead.promise; });
        expect(resurrected).not.toContain(true);
        expect(removedRow()).toBeNull();
        await observer.unmount();
        await screen.unmount();
        const returned = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        expect(returned.findHostByTestId('workflows-home:deleted')).toBeNull();
        expect(returned.findAllByType(Collection)[0]!.props.selection?.focusRequest).toBeUndefined();
    });
    it.each(['pending', 'receipt', 'pending after runtime reactivation'] as const)('retires the prior Account deletion %s in a kept Library', async (phase) => {
        let deleted = false;
        let settleDelete!: (value: unknown) => void;
        const deletion = new Promise(resolve => { settleDelete = resolve; });
        let admitDelete!: () => void;
        const deletionAdmitted = new Promise<void>(resolve => { admitDelete = resolve; });
        execute.mockImplementation(async (actionId: string) => {
            const accountId = storage.getState().profileScope?.accountId;
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: ['10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002']
                .filter(id => !deleted || id !== '10000000-0000-4000-8000-000000000001').map(definitionId => ({
                    kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                    metadata: { title: `${accountId} ${definitionId}` }, ownerAccountId: 'account-a',
                    access: accountId === 'account-a' ? 'owner' : 'view',
                    contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
                })) } };
            if (actionId === 'workflow.definition.delete') { admitDelete(); return deletion; }
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { workflows: true, friends: false, inbox: false, externalSessions: false } });
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}><WorkflowsLibraryHome /></WorkspaceProvider>, { wrapper: Wrapper });
        const { ContextMenu, Collection } = await import('@happier-dev/plugin-ui');
        const row = (id: string) => screen.findAll(node => node.props.testID === `workflows-home:row:${id}` && Array.isArray(node.props.secondaryActions))[0]!;
        await vi.waitFor(() => expect(row('10000000-0000-4000-8000-000000000001')).toBeDefined());
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const beforeReactivation = captureActiveServerAccountScopeLifetime();
        if (phase === 'pending after runtime reactivation') {
            await act(async () => {
                publishAppliedActiveServerRuntimeAvailability(false);
                publishAppliedActiveServerSnapshot(appliedSnapshot());
            });
        }
        const admittedLifetime = captureActiveServerAccountScopeLifetime();
        let observedRetirement = false;
        const retirementObservation = admittedLifetime?.onRetire(() => { observedRetirement = true; });
        await act(async () => { row('10000000-0000-4000-8000-000000000001').findByType(ContextMenu).props.onSelect('delete'); await Promise.resolve(); });
        await confirmDeletion(screen);
        await deletionAdmitted;
        expect(row('10000000-0000-4000-8000-000000000001').props.busy).toBe(true);
        if (phase === 'receipt') {
            await act(async () => {
                deleted = true;
                settleDelete({ ok: true, result: { definitionId: '10000000-0000-4000-8000-000000000001', deleted: true } });
                await Promise.resolve(); await Promise.resolve();
            });
            await vi.waitFor(async () => {
                await act(async () => {});
                expect(screen.findHostByTestId('workflows-home:deleted')).not.toBeNull();
            });
        }
        await act(async () => {
            storage.getState().activateProfileScope({ serverId: appliedSnapshot().serverId, accountId: 'account-b' });
            await Promise.resolve(); await Promise.resolve();
        });
        if (phase === 'pending after runtime reactivation') {
            expect(beforeReactivation).not.toBe(admittedLifetime);
            expect(beforeReactivation?.isCurrent()).toBe(false);
        }
        expect(admittedLifetime?.isCurrent()).toBe(false);
        expect(observedRetirement).toBe(true);
        expect(captureActiveServerAccountScopeLifetime()?.scope.accountId).toBe('account-b');
        retirementObservation?.dispose();
        expect(screen.getTextContent()).not.toContain('account-a 10000000-0000-4000-8000-000000000002');
        const { settingsDefaults } = await import('@/sync/domains/settings/settings');
        await act(async () => {
            storage.setState({
                settingsScope: { serverId: appliedSnapshot().serverId, accountId: 'account-b' },
                settingsVersion: 1,
                settings: settingsDefaults,
            });
        });
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.getTextContent()).toContain('account-b 10000000-0000-4000-8000-000000000002');
        });
        expect(screen.findHostByTestId('workflows-home:deleted')).toBeNull();
        expect(row('10000000-0000-4000-8000-000000000002').props.busy).toBe(false);
        expect(screen.findAllByType(Collection)[0]!.props.selection?.focusRequest).toBeUndefined();
        if (phase !== 'receipt') {
            expect(row('10000000-0000-4000-8000-000000000001').props.busy).toBe(false);
            await act(async () => {
                settleDelete({ ok: false, errorCode: 'workflow_not_found', error: 'Deletion unavailable' });
                await Promise.resolve(); await Promise.resolve();
            });
            expect(screen.findHostByTestId('workflows-home:deleted')).toBeNull();
            expect(row('10000000-0000-4000-8000-000000000001').props.busy).toBe(false);
        }
    });
    it('keeps a deleting workflow busy until acknowledgement, then names its temporary deletion receipt', async () => {
        const deleted = new Set<string>();
        const ids = ['10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002'];
        let settleDelete!: (value: unknown) => void;
        let deletion = new Promise(resolve => { settleDelete = resolve; });
        let admitDelete!: () => void;
        const deletionAdmitted = new Promise<void>(resolve => { admitDelete = resolve; });
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: ids.filter(id => !deleted.has(id)).map(definitionId => ({
                kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Saved workflow' }, ownerAccountId: 'account-a', access: 'owner',
                contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
            })) } };
            if (actionId === 'workflow.definition.delete') { admitDelete(); return deletion; }
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { workflows: true, friends: false, inbox: false, externalSessions: false } });
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}><WorkflowsLibraryHome /></WorkspaceProvider>, { wrapper: Wrapper });
        const { ContextMenu } = await import('@happier-dev/plugin-ui');
        const row = (id = ids[0]) => screen.findAll(node => node.props.testID === `workflows-home:row:${id}` && Array.isArray(node.props.secondaryActions))[0]!;
        await vi.waitFor(() => expect(row()).toBeDefined());
        const menu = row().findByType(ContextMenu);
        await act(async () => { menu.props.onSelect('delete'); await Promise.resolve(); });
        expect(execute.mock.calls.filter(call => call[0] === 'workflow.definition.delete')).toEqual([]);
        await confirmDeletion(screen);
        await vi.waitFor(() => expect(execute.mock.calls.filter(call => call[0] === 'workflow.definition.delete')).toHaveLength(1));
        await deletionAdmitted;
        expect(row().props.busy).toBe(true);
        expect(menu.props.items?.find((item: { id: string }) => item.id === 'delete')?.destructive).toBe(true);
        expect(screen.findHostByTestId('workflows-home:row:10000000-0000-4000-8000-000000000001')).not.toBeNull();
        expect(row().findByType(ContextMenu).props.disabled).toBe(true);
        // The committed feed can reach the list before this caller receives its delete response.
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        await act(async () => {
            deleted.add(ids[0]!);
            publishHomeAccountChange(storage.getState().profileScope!.serverId, undefined, { workflowDefinitionsAffect: true });
        });
        await vi.waitFor(() => expect(screen.findHostByTestId(`workflows-home:row:${ids[0]}`)).toBeNull());
        await act(async () => {
            settleDelete({ ok: true, result: { definitionId: '10000000-0000-4000-8000-000000000001', deleted: true } });
            await Promise.resolve(); await Promise.resolve();
        });
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.findHostByTestId('workflows-home:row:10000000-0000-4000-8000-000000000001')).toBeNull();
            expect(screen.findHostByTestId('workflows-home:deleted')).not.toBeNull();
        });
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        expect(screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'workflows-home:deleted')?.props.reason)
            .toBe('Saved workflow');
        // The deletion socket may arrive after this caller's named acknowledgement.
        await act(async () => publishHomeAccountChange(storage.getState().profileScope!.serverId, [ids[0]!], {
            source: 'socket', changeKinds: ['artifact'], deletedWorkflowDefinitionIds: [ids[0]!],
        }));
        expect(screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'workflows-home:deleted')?.props.reason)
            .toBe('Saved workflow');
        // A prior completion must not masquerade as the next confirmed deletion's outcome.
        deletion = new Promise(resolve => { settleDelete = resolve; });
        await act(async () => { row(ids[1]).findByType(ContextMenu).props.onSelect('delete'); await Promise.resolve(); });
        await confirmDeletion(screen);
        expect(row(ids[1]).props.busy).toBe(true);
        expect(screen.findHostByTestId('workflows-home:deleted')).toBeNull();
        await act(async () => {
            deleted.add(ids[1]!);
            settleDelete({ ok: true, result: { definitionId: ids[1], deleted: true } });
        });
        expect(screen.findHostByTestId('workflows-home:deleted')).not.toBeNull();
        expect(screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'workflows-home:deleted')?.props.reason)
            .toBe('Saved workflow');
        // Both deletions used the real Action/HTTP path. Let the reader's acknowledgement expire
        // without dismissing it from the test or leaving the page.
        await vi.waitFor(() => expect(screen.findHostByTestId('workflows-home:deleted')).toBeNull(), { timeout: 10_000 });
    });
    it('holds the library rows in its Collection\'s own loading geometry, not selectable placeholder workflows, before the library is known', async () => {
        execute.mockImplementation(() => new Promise(() => {}));
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        // The library's Collection holds its rows' geometry (table, list or cards) and its Library section, so the
        // rows land in place; the generic page Items reserve is gone (TH-PLACEHOLDER-PARITY-1124).
        const collection = screen.findAll(node => node.props.testID === 'workflows-home:collection' && 'model' in node.props)[0]!;
        expect(collection.props.loading).toBe(true);
        expect(collection.props.model.sections.map((section: { group: { key: string } | null; items: unknown[] }) =>
            [section.group?.key, section.items.length])).toEqual([['library', 0]]);
        expect(screen.findHostByTestId('workflows-home:loading')).toBeNull();
        // The filter chips are real controls and stay put; only a placeholder workflow row would be wrong.
        expect(screen.findAll(node => node.props.accessibilityRole === 'checkbox'
            && !String(node.props.testID).includes('-quick-filter:'))).toHaveLength(0);
    });
    it('lists Account workflows in one Library section after both inventories settle', async () => {
        const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
        const accountInventoryRead = createDeferred<void>();
        const savedInventory = createDeferred<void>();
        const [{ AutomationDefinitionDetailSchema, AutomationDefinitionListResponseSchema }, { AutomationStoredWorkflowDefinitionRecipeV2Schema }] = await Promise.all([
            import('@happier-dev/protocol/automations/automationApiV3'), import('@happier-dev/protocol/automations/automationWorkflowRecipeV2')]);
        const { createWorkflowDefinitionFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const inlineDefinition = createWorkflowDefinitionFixture({
            defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
            blocks: [{ kind: 'step', id: 'first', document: { text: 'Morning digest', references: [], attachments: [] },
                input: [], result: { kind: 'text' } }],
        });
        const detail = AutomationDefinitionDetailSchema.parse({ id: 'digest', name: 'Morning digest', description: null, enabled: true,
            workflowDefinitionId: null, scopeSessionId: null, targetType: null, existingSessionId: null,
            templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
            assignments: [{ machineId: 'm1', enabled: true, priority: 0, updatedAt: 1 }],
            executionRecipe: AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({ v: 2, templateVersion: 1,
                workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' }, inlineDefinition } },
                triggerEvidence: null }),
            triggers: [{ id: 't1', revision: 1, enabled: true, createdAt: 1, updatedAt: 1, kind: 'schedule',
                triggerDefinitionEnvelope: null, nextRunAt: null,
                schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } }],
        });
        const { executionRecipe: _privateRecipe, triggers, ...listItem } = detail;
        const list = AutomationDefinitionListResponseSchema.parse({ automations: [{ ...listItem,
            triggers: triggers.map(({ triggerDefinitionEnvelope: _privateEnvelope, ...trigger }) => trigger) }], nextCursor: null });
        automationDefinitionResponse = async (url, init) => {
            if (url.pathname === '/v3/automations/query' && init?.method === 'POST') {
                const { AutomationDefinitionDetailsRequestSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
                const query = AutomationDefinitionDetailsRequestSchema.parse(JSON.parse(String(init.body)));
                if (query.scope !== 'account_saved') accountInventoryRead.resolve();
                return Response.json({ automations: query.scope === 'account_saved' ? [] : [detail], nextCursor: null });
            }
            return url.pathname === '/v3/automations' ? Response.json(list)
                : url.pathname === '/v3/automations/digest' ? Response.json(detail) : undefined;
        };
        // The saved library's first page has not answered yet.
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') {
                await savedInventory.promise;
                return { ok: true, result: { definitions: [] } };
            }
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        await act(async () => { await accountInventoryRead.promise; });
        expect(screen.findByTestId('workflows-home:row:account-trigger:digest')).toBeNull();
        await act(async () => { savedInventory.resolve(); });
        await vi.waitFor(() => expect(screen.findByTestId('workflows-home:row:account-trigger:digest')).not.toBeNull());
        // The rows' own Library section is the only one: no second titled placeholder section above it.
        expect(screen.findHostByTestId('workflows-home:collection:skeleton-row')).toBeNull();
    });
    it('shows a saved chat Repeat and its next date before any run is held', async () => {
        const { AutomationDefinitionDetailSchema, AutomationDefinitionDetailsRequestSchema, AutomationDefinitionListResponseSchema } =
            await import('@happier-dev/protocol/automations/automationApiV3');
        const { buildRepeatResultWrite, createRepeatResultForm } = await import('../repeat/repeatResult');
        const sessionId = 'result-session';
        const automationId = 'shop-report-repeat';
        const artifact: DecryptedArtifact = { id: 'report', title: 'Shop report', isDecrypted: true, headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        const form = createRepeatResultForm({
            result: { artifact, serverId: httpBoundary!.serverId, returnedVersion: 1,
                returned: { v: 1, at: 1, by: { kind: 'session', id: sessionId } } },
            timezone: 'Europe/Amsterdam',
        });
        const saved = buildRepeatResultWrite({ ...form, then: { ...form.then, prompt: 'Prepare the monthly shop report' } }, { artifact }, sessionId);
        if (!saved || saved.kind !== 'add' || 'observationOnly' in saved.request) {
            throw new Error('Expected the Repeat form to build an executable schedule');
        }
        const { display, target, trigger, executionTarget, repeatResult } = saved.request;
        if (!target || target.kind !== 'inline') throw new Error('Expected the Repeat schedule to have an inline workflow');
        const nextRunAt = Date.UTC(new Date().getUTCFullYear() + 1, 4, 4, 7);
        const detail = AutomationDefinitionDetailSchema.parse({
            id: automationId, ...display, enabled: true, workflowDefinitionId: null, scopeSessionId: sessionId,
            targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
            assignments: [{ machineId: 'm1', enabled: true, priority: 0, updatedAt: 1 }],
            executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null,
                workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget, repeatResult,
                    display, inlineDefinition: target.definition } } },
            triggers: [{ ...trigger, id: 'repeat-date', revision: 1, createdAt: 1, updatedAt: 1, nextRunAt,
                triggerDefinitionEnvelope: null }],
        });
        const { executionRecipe: _privateRecipe, triggers, ...listItem } = detail;
        const list = AutomationDefinitionListResponseSchema.parse({ automations: [{ ...listItem,
            triggers: triggers.map(({ triggerDefinitionEnvelope: _privateEnvelope, ...schedule }) => schedule) }], nextCursor: null });
        automationDefinitionResponse = async (url, init) => {
            if (url.pathname === '/v3/automations/query' && init?.method === 'POST') {
                const query = AutomationDefinitionDetailsRequestSchema.parse(JSON.parse(String(init.body)));
                return Response.json({ automations: query.scope === 'account_saved' ? [] : [detail], nextCursor: null });
            }
            return url.pathname === '/v3/automations' ? Response.json(list)
                : url.pathname === `/v3/automations/${automationId}` ? Response.json(detail) : undefined;
        };
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'Unexpected Action' };
        });

        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        await vi.waitFor(() => expect(storage.getState().workflowTriggerSetsById[automationId]).toMatchObject({
            scopeSessionId: sessionId, health: 'available', context: { repeatResult: true }, triggers: [{ nextRunAt }],
        }));
        await vi.waitFor(() => expect(screen.findHostByTestId(`workflows-home:schedule:${automationId}`)).not.toBeNull());
        expect(screen.getTextContent()).toContain('Shop report');
        expect(screen.getTextContent()).toMatch(/repeatResult\.nextLine\(date=.*(?:4 May|May 4).*9:00/);
        expect(screen.findHostByTestId('workflows-home:firstVisit')).toBeNull();
    });
    it('says why a 0.2 schedule for a still encrypted Session waits after encryption was turned off', async () => {
        const { AutomationDefinitionDetailSchema, AutomationDefinitionDetailsRequestSchema, AutomationDefinitionListResponseSchema } =
            await import('@happier-dev/protocol/automations/automationApiV3');
        const detail = AutomationDefinitionDetailSchema.parse({
            id: 'old-schedule', name: 'Scheduled message', description: null, enabled: true, templateVersion: 1,
            workflowDefinitionId: null, scopeSessionId: null, targetType: 'existingSession', existingSessionId: 'session-old',
            lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [{ machineId: 'm1', enabled: true, priority: 0, updatedAt: 1 }],
            templateCiphertext: AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED,
            triggers: [{ id: 't1', revision: 1, enabled: true, createdAt: 1, updatedAt: 1, kind: 'schedule',
                triggerDefinitionEnvelope: null, nextRunAt: null,
                schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'UTC' } }],
        });
        const { templateCiphertext: _template, triggers, ...listItem } = detail;
        const list = AutomationDefinitionListResponseSchema.parse({ automations: [{ ...listItem,
            triggers: triggers.map(({ triggerDefinitionEnvelope: _privateEnvelope, ...trigger }) => trigger) }], nextCursor: null });
        automationDefinitionResponse = async (url, init) => {
            if (url.pathname === '/v3/automations/query' && init?.method === 'POST') {
                const query = AutomationDefinitionDetailsRequestSchema.parse(JSON.parse(String(init.body)));
                return Response.json({ automations: query.scope === 'account_saved' ? [] : [detail], nextCursor: null });
            }
            return url.pathname === '/v3/automations' ? Response.json(list) : undefined;
        };
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Scheduled message'));
        // A page too narrow for the table draws list rows, which say it too.
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('workflows.triggers.legacy.reviewReason'));
        await reportCollectionLayout(screen, 'workflows-home:collection', { width: 1440, height: 900 });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('workflows.destination.columns.trigger'));
        expect(screen.getTextContent()).toContain('workflows.triggers.legacy.reviewReason');
    });
    it('presents the private Account View title, available fallback, and previous Cloud schedule names in the Library', async () => {
        const { AutomationDefinitionDetailSchema, AutomationDefinitionDetailsRequestSchema, AutomationDefinitionListResponseSchema } =
            await import('@happier-dev/protocol/automations/automationApiV3');
        const detail = AutomationDefinitionDetailSchema.parse({
            id: 'revenue-cloud-schedule', name: 'Revenue by day', description: null, enabled: true, templateVersion: 1,
            workflowDefinitionId: null, scopeSessionId: null, targetType: null, existingSessionId: null,
            lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [],
            observationOnly: { kind: 'observationOnly', templateVersion: 1 },
            triggers: [{ id: 't1', revision: 1, enabled: true, createdAt: 1, updatedAt: 1, kind: 'schedule',
                triggerDefinitionEnvelope: null, nextRunAt: null,
                schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'UTC' } }],
        });
        const { triggers, ...listItem } = detail;
        const list = AutomationDefinitionListResponseSchema.parse({ automations: [{ ...listItem,
            triggers: triggers.map(({ triggerDefinitionEnvelope: _privateEnvelope, ...trigger }) => trigger) }], nextCursor: null });
        const viewArtifactId = 'checkout-view-artifact';
        const linked = { id: 'checkout-cloud-schedule', name: AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1, hostedDataViewArtifactId: viewArtifactId };
        const unavailable = { ...linked, id: 'locked-cloud-schedule', hostedDataViewArtifactId: 'unavailable-view-artifact' };
        const title = 'Checkout conversion';
        httpBoundary!.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({ id: viewArtifactId, title,
            header: { kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, title }, isDecrypted: true,
            headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, 'account-a'));
        automationDefinitionResponse = async (url, init) => {
            if (url.pathname === '/v3/automations/query' && init?.method === 'POST') {
                const query = AutomationDefinitionDetailsRequestSchema.parse(JSON.parse(String(init.body)));
                return Response.json({ automations: query.scope === 'account_saved' ? [] : [detail, { ...detail, ...linked }, { ...detail, ...unavailable }], nextCursor: null });
            }
            return url.pathname === '/v3/automations' ? Response.json({ ...list,
                automations: [...list.automations, { ...list.automations[0], ...linked }, { ...list.automations[0], ...unavailable }] }) : undefined;
        };
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        const testID = `workflows-home:row:account-trigger:${detail.id}`;
        const row = () => screen.findAll(node => node.props.testID === testID && Array.isArray(node.props.secondaryActions))[0];
        await vi.waitFor(() => expect(row()).toBeDefined());
        expect(screen.getTextContent()).toContain('Revenue by day');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(title));
        expect(screen.getTextContent()).toContain('workflows.triggers.hosted.view');
        expect(row()?.props.secondaryActions).toMatchObject([{ id: 'remove', destructive: true }]);
        expect(screen.getTextContent()).toContain('setupOnboarding.relayCloudTitle');
        expect(screen.getTextContent()).toContain('UTC');
    });
    it('keeps the workflow and stays quiet when the executor deletion confirmation is cancelled', async () => {
        const definitionId = '10000000-0000-4000-8000-000000000051';
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [{
                kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Keep this workflow' }, ownerAccountId: 'account-a', access: 'owner',
                contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
            }] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        const { ContextMenu, Collection } = await import('@happier-dev/plugin-ui');
        const row = () => screen.findAll(node => node.props.testID === `workflows-home:row:${definitionId}`
            && Array.isArray(node.props.secondaryActions))[0]!;
        await vi.waitFor(() => expect(row()).toBeDefined());
        await act(async () => { row().findByType(ContextMenu).props.onSelect('delete'); });
        await confirmDeletion(screen, false);
        await vi.waitFor(() => expect(screen.findAllByType(Collection)[0]!.props.selection.focusRequest).toEqual({ key: definitionId }));
        expect(row().props.busy).toBe(false);
        expect(execute.mock.calls.filter(call => call[0] === 'workflow.definition.delete')).toEqual([]);
        expect(screen.findHostByTestId('workflows-home:deleted')).toBeNull();
    });
    it('gives a phone one way to add (the column\'s "+" menu rows) and no second overflow in the title bar (DESIGN-9 N6)', async () => {
        windowSize.width = 390;
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [{
                kind: 'workflow-definition.v1', definitionId: '10000000-0000-4000-8000-000000000001', revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Saved workflow' }, ownerAccountId: 'account-a', access: 'owner',
                contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
            }] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            if (actionId === 'workflow.trigger.list') return { ok: true, result: { sets: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        // The Home line is a lazy chunk of the main-screen head: load it first so the first paint can show it.
        await import('@/components/navigation/shell/PhoneMainTabLine');
        const screen = await renderScreen(<DestinationInstanceHost tabId="workflows" ref={{ kind: 'workflows', params: {} }}
            pathname="/workflows" focused visible phone navigation={{ push: routerPush, pushRetainingCurrent: routerPush, replace: () => {}, back: () => {} }}>
            <WorkflowsDestinationIndex />
        </DestinationInstanceHost>, { wrapper: Wrapper });
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        // The canonical Workflows root opts out of native chrome; its page owns identity.
        expect(screen.findHostByTestId('workspace-destination-header')).toBeNull();
        // A phone tab like the others: the Home line, Activity and the account avatar above its large title.
        // The line is a lazy chunk of the main-screen head, so it arrives after the first paint.
        await vi.waitFor(() => {
            expect(screen.findHostByTestId('main-tab-nav-row')).not.toBeNull();
            expect(screen.findHostByTestId('main-header-account-avatar')).not.toBeNull();
        });
        await vi.waitFor(() => expect(screen.findHostByTestId('workflows-home:row:10000000-0000-4000-8000-000000000001')).not.toBeNull());
        // One overflow: the title bar carries no page-actions `⋯` of raw buttons beside the column's own.
        expect(screen.findHostByTestId('page-header-actions.trigger')).toBeNull();
        expect(screen.findHostByTestId('workflows-home:new')).toBeNull();
        // Every workflow start is directly available from the same creation menu.
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const addMenu = screen.findAllByType(DropdownMenu).find((menu) => menu.props.testID === 'workflows-column:add:menu')!;
        expect(addMenu).toBeDefined();
        expect(addMenu.props.items.map((item: { id: string }) => item.id)).toEqual(['blank', 'suite', 'trigger', 'schedule', 'agent', 'example', 'import']);
        await act(async () => { addMenu.props.onSelect('blank'); });
        expect(routerPush).toHaveBeenCalledWith('/workflows/new');
    });
    it('gives a phone-sized web window the same one way to add when no navigation bar shows the title (lab P1)', async () => {
        windowSize.width = 390;
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [{
                kind: 'workflow-definition.v1', definitionId: '10000000-0000-4000-8000-000000000041', revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Saved workflow' }, ownerAccountId: 'account-a', access: 'owner',
                contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
            }] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            if (actionId === 'workflow.trigger.list') return { ok: true, result: { sets: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        try {
            const screen = await renderScreen(<DestinationInstanceHost tabId="workflows" ref={{ kind: 'workflows', params: {} }}
                pathname="/workflows" focused visible navigation={{ push: routerPush, replace: () => {}, back: () => {} }}>
                <WorkflowsDestinationIndex />
            </DestinationInstanceHost>, { wrapper: Wrapper });
            await vi.waitFor(() => expect(screen.findHostByTestId('workflows-home:row:10000000-0000-4000-8000-000000000041')).not.toBeNull());
            // Import, Create with an agent and New workflow are not stacked under the page's name.
            expect(screen.findHostByTestId('workflows-home:new')).toBeNull();
            expect(screen.findHostByTestId('workflows-home:import')).toBeNull();
            expect(screen.findHostByTestId('workflows-home:agent')).toBeNull();
            const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
            const addMenu = screen.findAllByType(DropdownMenu).find((menu) => menu.props.testID === 'workflows-column:add:menu');
            expect(addMenu?.props.items.map((item: { id: string }) => item.id)).toEqual(['blank', 'suite', 'trigger', 'schedule', 'agent', 'example', 'import']);
        } finally {
            windowSize.width = 800;
        }
    });
    it('uses one phone main-screen header for the library title, scope and search', async () => {
        windowSize.width = 390;
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [{
                kind: 'workflow-definition.v1', definitionId: '10000000-0000-4000-8000-000000000051', revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Saved workflow' }, ownerAccountId: 'account-a', access: 'owner',
                contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
            }] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            if (actionId === 'workflow.trigger.list') return { ok: true, result: { sets: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        try {
            const screen = await renderScreen(<DestinationInstanceHost tabId="workflows" ref={{ kind: 'workflows', params: {} }}
                pathname="/workflows" focused visible navigation={{ push: routerPush, replace: () => {}, back: () => {} }}>
                <WorkflowsDestinationIndex />
            </DestinationInstanceHost>, { wrapper: Wrapper });
            await vi.waitFor(() => expect(screen.findHostByTestId('workflows-home:row:10000000-0000-4000-8000-000000000051')).not.toBeNull());
            // The main-screen header lends the library its title, scope and search (b07a8cd698d).
            const header = screen.findHostByTestId('workflows-column:header');
            expect(header).not.toBeNull();
            expect(header?.findAll(node => typeof node.type === 'string' && String(node.props.testID ?? '').startsWith('workflows-column-space-title')).length).toBeGreaterThan(0);
            expect(screen.findHostByTestId('workflows-column:view:definitions')).not.toBeNull();
            expect(screen.findHostByTestId('workflows-home:header')).toBeNull();
            expect(screen.findHostByTestId('workflows-home:scope-line')).toBeNull();
            expect(screen.findHostByTestId('workflows-home:search')).toBeNull();
            const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
            expect(screen.findAllByType(DropdownMenu).some(menu => menu.props.testID === 'workflows-column:add:menu')).toBe(true);
        } finally {
            windowSize.width = 800;
        }
    });
    it.each(['phone', 'beside column'] as const)('keeps Account-only Workflows out of first-visit on %s', async (surface) => {
        const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
        const accountQueryAdmitted = createDeferred<void>();
        const accountQuery = createDeferred<void>();
        const [{ AutomationDefinitionDetailSchema, AutomationDefinitionListResponseSchema}, { AutomationStoredWorkflowDefinitionRecipeV2Schema}, { validateWorkflowDefinition}] = await Promise.all([import('@happier-dev/protocol/automations/automationApiV3'), import('@happier-dev/protocol/automations/automationWorkflowRecipeV2'), import('@happier-dev/protocol/workflows/workflowValidationV1')]);
        const { createWorkflowDefinitionFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const inlineDefinition = createWorkflowDefinitionFixture({
            defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
            blocks: [{ kind: 'step', id: 'first', document: { text: 'Morning digest', references: [], attachments: [] },
                input: [], result: { kind: 'text' } }],
        });
        expect(validateWorkflowDefinition(inlineDefinition).valid).toBe(true);
        const detail = AutomationDefinitionDetailSchema.parse({ id: 'digest', name: 'Morning digest', description: null, enabled: true,
            workflowDefinitionId: null, scopeSessionId: null, targetType: null, existingSessionId: null,
            templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
            assignments: [{ machineId: 'm1', enabled: true, priority: 0, updatedAt: 1 }],
            executionRecipe: AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({ v: 2, templateVersion: 1,
                workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
                    inlineDefinition } },
                triggerEvidence: null }),
            triggers: [{ id: 't1', revision: 1, enabled: true, createdAt: 1, updatedAt: 1, kind: 'schedule',
                triggerDefinitionEnvelope: null, nextRunAt: null,
                schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } }],
        });
        const { executionRecipe: _privateRecipe, triggers, ...listItem } = detail;
        const list = AutomationDefinitionListResponseSchema.parse({ automations: [{ ...listItem,
            triggers: triggers.map(({ triggerDefinitionEnvelope: _privateEnvelope, ...trigger }) => trigger) }], nextCursor: null });
        automationDefinitionResponse = async (url, init) => {
            if (url.pathname === '/v3/automations/query' && init?.method === 'POST') {
                const { AutomationDefinitionDetailsRequestSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
                const query = AutomationDefinitionDetailsRequestSchema.parse(JSON.parse(String(init.body)));
                if (query.scope === 'account_saved') return Response.json({ automations: [], nextCursor: null });
                accountQueryAdmitted.resolve();
                await accountQuery.promise;
                return Response.json({ automations: [detail], nextCursor: null });
            }
            return url.pathname === '/v3/automations' ? Response.json(list)
                : url.pathname === '/v3/automations/digest' ? Response.json(detail) : undefined;
        };
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
        const { WorkflowsColumn } = await import('../column/WorkflowsColumn');
        const besideColumn = surface === 'beside column';
        windowSize.width = besideColumn ? 1440 : 390;
        const screen = await renderScreen(<AppShellColumnContext.Provider value={{ present: besideColumn, columnVisible: besideColumn }}>
            {besideColumn ? <WorkflowsColumn surface="plane" /> : null}
            <WorkflowsDestinationIndex />
        </AppShellColumnContext.Provider>, { wrapper: Wrapper,
            // Native refs supply geometry and scrolling; Popover and Modal own their behavior.
            createNodeMock: () => ({
                measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(40, 40, 120, 40),
                scrollTo: () => {},
            }),
        });
        await accountQueryAdmitted.promise;
        expect(screen.findByTestId('workflows-column:view:runs')).not.toBeNull();
        // An Account Workflow is a Library row: until that read settles this is not yet a first visit.
        expect(screen.findByTestId('workflows-home:firstVisit')).toBeNull();
        expect(screen.findByTestId('workflows-home:empty')).toBeNull();
        await act(async () => { accountQuery.resolve(); });
        await vi.waitFor(() => expect(screen.findByTestId('workflows-home:row:account-trigger:digest')).not.toBeNull());
        if (besideColumn) {
            // Sidebar membership is visible at its row window even without native viewport measurements.
            await vi.waitFor(() => expect(screen.findHostByTestId('workflows-column:row-window:account-trigger:digest'), screen.getTextContent()).not.toBeNull());
            expect(screen.findByTestId('workflows-home:firstVisit')).toBeNull();
            expect(screen.findByTestId('workflows-home:idle')).toBeNull();
            // The history that tells a first visit isn't read; dates that wait for a computer are, since this one has a schedule.
            const listed = execute.mock.calls.filter(([actionId]) => actionId === 'workflow.run.list') as unknown as [string, { states?: readonly string[] }][];
            expect(listed.filter(([, input]) => input.states?.join() !== 'queued')).toHaveLength(0);
            return;
        }
        const { formatClockTime } = await import('../triggers/triggerSchedule');
        await vi.waitFor(() => {
            expect(screen.getTextContent()).toContain(`workflows.triggers.summary.everyDayAt(time=${formatClockTime({ hour: 9, minute: 0 })})`);
        });
        expect(screen.findByTestId('workflows-home:firstVisit')).toBeNull();
        expect(screen.findByTestId('workflow-builtins:builtin:plan-with-a-panel')).not.toBeNull();
        // One Library row: no separate trigger group and no switch of its own; its press opens its settings.
        expect(screen.findByTestId('workflows-column:group:triggers')).toBeNull();
        expect(screen.findByTestId('workflows-column:trigger:digest-switch')).toBeNull();
        await screen.pressByTestIdAsync('workflows-home:row:account-trigger:digest');
        await vi.waitFor(() => expect(screen.findByTestId('workflows-column-trigger-popover')).not.toBeNull());
        // A returning Library keeps the examples one compact row away.
        await reportCollectionLayout(screen, 'workflow-examples:cards');
        expect(screen.findAll(node => /^workflow-examples:.+:use$/.test(String(node.props?.testID ?? ''))).length).toBeGreaterThan(0);
    });
    it('keeps one library toolbar owner with a visible column, collapsed column and phone', async () => {
        windowSize.width = 1440;
        const definitionId = '10000000-0000-4000-8000-000000000071';
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [{
                kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Saved workflow' }, ownerAccountId: 'account-a', access: 'owner',
                contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
            }] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            if (actionId === 'workflow.trigger.list') return { ok: true, result: { sets: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
        const destination = (columnVisible: boolean) => <AppShellColumnContext.Provider value={{ present: true, columnVisible }}>
            <WorkflowsDestinationIndex />
        </AppShellColumnContext.Provider>;
        const screen = await renderScreen(destination(true), { wrapper: Wrapper });
        await vi.waitFor(() => expect(screen.findHostByTestId(`workflows-home:row:${definitionId}`)).not.toBeNull());
        expect(screen.findHostByTestId('workflows-home:idle')).toBeNull();
        // The live wide-index duplication (AUDIT-WF-1213 H6) supersedes the older duplicate-toolbar expectation.
        expect(screen.findHostByTestId('workflows-home:search')).toBeNull();
        expect(screen.findHostByTestId('workflows-home-space-title')).toBeNull();
        expect(screen.findHostByTestId('workflows-home:view')).not.toBeNull();
        // The owner’s 11-19 ruling retains Built-in as a separate index section beside the sidebar.
        expect(screen.findByTestId('workflows-home:builtins')).not.toBeNull();
        expect(screen.findHostByTestId('workflows-home:scope-line')).not.toBeNull();
        await screen.update(destination(false));
        expect(screen.findHostByTestId('workflows-home:search')).not.toBeNull();
        expect(screen.findHostByTestId('workflows-home-space-title')).not.toBeNull();
        windowSize.width = 390;
        await screen.update(destination(false));
        expect(screen.findHostByTestId('workflows-column-space-title')).not.toBeNull();
        expect(screen.findHostByTestId('workflows-home:search')).toBeNull();
        windowSize.width = 1440;
        await screen.update(destination(true));
        // One primary: New workflow opens the blank draft.
        await screen.pressByTestIdAsync('workflows-home:new');
        expect(routerPush).toHaveBeenCalledWith('/workflows/new');
    });
    it('says through the real table and its View menu that Steps is hidden because no row has steps, then draws it once one does', async () => {
        windowSize.width = 1440;
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { t } = await import('@/text');
        const definitionId = '10000000-0000-4000-8000-000000000086';
        // An unreadable body has no step count, so no loaded row fills Steps; a readable one does.
        let readable = false;
        const definition = () => ({
            kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: readable ? 2 : 1, bodyVersion: readable ? 2 : 1 },
            metadata: { title: 'Saved workflow' }, ownerAccountId: 'account-a', access: 'owner', triggers: [], nextRunAt: null,
            ...(readable ? { contentStatus: 'available', stepCount: 3 }
                : { contentStatus: 'unavailable', contentUnavailableReason: 'invalid_body', stepCount: null }),
        });
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [definition()] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            if (actionId === 'workflow.trigger.list') return { ok: true, result: { sets: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
        const screen = await renderScreen(<AppShellColumnContext.Provider value={{ present: true, columnVisible: true }}>
            <WorkflowsDestinationIndex />
        </AppShellColumnContext.Provider>, { wrapper: Wrapper });
        // Opens the View menu when it isn't open, then reads the Steps row's reason.
        const stepsReason = async () => {
            if (screen.findByTestId('workflows-home:view.column:steps') === null) await screen.pressByTestIdAsync('workflows-home:view');
            const steps = screen.findByTestId('workflows-home:view.column:steps')!;
            const says = (key: 'collectionColumns.noValues' | 'collectionColumns.tooNarrow') =>
                steps.findAll(child => child.props.children === t(key)).length > 0;
            return { noValues: says('collectionColumns.noValues'), tooNarrow: says('collectionColumns.tooNarrow') };
        };
        const stepCount = () => {
            const row = screen.findByTestId(`workflows-home:row:${definitionId}:cell`);
            return row !== null && findAllHostTestInstances(row, node => node.children.includes('3')).length > 0;
        };
        try {
            await vi.waitFor(() => expect(screen.findHostByTestId(`workflows-home:row:${definitionId}`)).not.toBeNull());
            await reportCollectionLayout(screen, 'workflows-home:collection', { width: 1440, height: 900 });
            expect(stepCount()).toBe(false);
            expect(await stepsReason()).toEqual({ noValues: true, tooNarrow: false });
            readable = true;
            await act(async () => { publishHomeAccountChange(storage.getState().profileScope!.serverId, undefined, { workflowDefinitionsAffect: true }); });
            await vi.waitFor(() => expect(stepCount(), screen.getTextContent()).toBe(true));
            expect(await stepsReason()).toEqual({ noValues: false, tooNarrow: false });
        } finally {
            await screen.unmount();
        }
    });

    it.each(['', 'no matching workflow'])('says that the Account Workflows failed to load with query %j', async searchQuery => {
        const { SurfaceFreshnessLine } = await import('@/components/ui/surfaces/SurfaceFreshnessLine');
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        let failed = true;
        automationDefinitionResponse = async () => failed ? Response.json({ error: 'storage_unavailable' }, { status: 503 }) : undefined;
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        try {
            const notice = () => screen.findAllByType(SurfaceFreshnessLine).find(node => node.props.testID === 'workflows-home:account-failed');
            await vi.waitFor(() => expect(notice()).toBeDefined());
            if (searchQuery) {
                const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
                const action = createDefaultActionExecutor();
                await act(async () => {
                    expect(await action.execute('workflow.library.view.set', { searchQuery }, {
                        surface: 'agent', serverId: storage.getState().profileScope!.serverId,
                    })).toMatchObject({ ok: true });
                });
            }
            expect(screen.findByTestId('workflows-home:empty')).toBeNull();
            expect(screen.findByTestId('workflows-home:noMatch')).toBeNull();
            failed = false;
            await act(async () => { notice()!.props.action.onPress(); });
            await vi.waitFor(() => expect(notice()).toBeUndefined());
            if (searchQuery) expect(screen.findByTestId('workflows-home:noMatch')).not.toBeNull();
        } finally { await screen.unmount(); }
    });

    it('shows the settled empty library while its first-visit history is pending', async () => {
        let finishHistory!: () => void;
        const history = new Promise<void>(resolve => { finishHistory = resolve; });
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            if (actionId === 'workflow.run.list') {
                await history;
                return { ok: true, result: { runs: [], metadataByRunId: {} } };
            }
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        try {
            await vi.waitFor(() => expect(execute.mock.calls.some(([id]) => id === 'workflow.run.list')).toBe(true));
            await vi.waitFor(() => expect(screen.findByTestId('workflows-home:empty')).not.toBeNull());
            expect(screen.findAll(node => node.props.testID === 'workflows-home:collection' && 'model' in node.props)[0]!.props.loading).toBe(false);
        } finally {
            await act(async () => finishHistory());
            await screen.unmount();
        }
    });

    it('loads first-visit history in a visible unfocused library and releases it while hidden', async () => {
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { readWorkflowRunReadDemand } = await import('@/sync/domains/workflows/workflowRunReadDemand');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the signed-in library Account');
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const reads = () => execute.mock.calls.filter(([id]) => id === 'workflow.run.list').length;
        const navigation = { push: routerPush, replace: () => {}, back: () => {} };
        const route: React.ComponentProps<typeof DestinationInstanceHost>['ref'] = { kind: 'workflows', params: {} };
        const destination = (visible: boolean, focused: boolean) => <DestinationInstanceHost
            tabId="library-history" ref={route} pathname="/workflows" focused={focused} visible={visible} navigation={navigation}>
            <WorkflowsLibraryHome />
        </DestinationInstanceHost>;
        const screen = await renderScreen(destination(true, false), { wrapper: Wrapper });
        try {
            await vi.waitFor(() => expect(screen.findByTestId('workflows-home:firstVisit')).not.toBeNull());
            expect(reads()).toBe(1);
            expect(readWorkflowRunReadDemand(lifetime)).toBe(true);
            await screen.update(destination(false, false));
            expect(readWorkflowRunReadDemand(lifetime)).toBe(false);
            await act(async () => publishHomeAccountChange(lifetime.scope.serverId, ['workflow-run:new-run']));
            expect(reads()).toBe(1);
            await screen.update(destination(true, true));
            await vi.waitFor(() => expect(reads()).toBe(2));
        } finally { await screen.unmount(); }
    });

    it.each([false, true])('reads history for an empty library and distinguishes a first visit (has history: %s)', async (hasHistory) => {
        const { createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: {
                runs: hasHistory ? [createWorkflowRunSummaryFixture({ id: 'old-run', state: 'succeeded' })] : [], metadataByRunId: {},
            } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        await vi.waitFor(() => expect(execute.mock.calls.filter(([actionId]) => actionId === 'workflow.run.list')).toHaveLength(1));
        await vi.waitFor(() => expect(screen.findByTestId('workflows-home:firstVisit') !== null).toBe(!hasHistory));
        if (hasHistory) await vi.waitFor(() => expect(screen.findByTestId('workflows-home:empty')).not.toBeNull());
        if (!hasHistory) {
            // Lab nav-N3: a first look at a few examples drawn as maps, the whole catalog one press away.
            const { WORKFLOW_STARTER_EXAMPLES_V1 } = await import('@happier-dev/protocol/workflows/builtins/examples');
            const { Collection } = await import('@happier-dev/plugin-ui');
            const cards = screen.findAllByType(Collection).find(collection => collection.props.testID === 'workflow-examples:cards');
            expect(cards?.props.model.keys).toEqual(WORKFLOW_STARTER_EXAMPLES_V1.slice(0, 4).map(example => example.key));
            expect(cards?.props.anatomy.card?.body).toBeDefined();
            expect(screen.findByTestId('workflow-examples:more')).not.toBeNull();
        }
    });

    it('N03: demands history only when focused and eligible for first-visit presentation, loading live on eligibility', async () => {
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const action = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, serverId: storage.getState().profileScope!.serverId };
        let definitionsCallCount = 0;
        let finishDefinitions!: () => void;
        const holdDefinitions = new Promise<void>(resolve => { finishDefinitions = resolve; });
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') {
                definitionsCallCount += 1;
                if (definitionsCallCount === 1) await holdDefinitions;
                return { ok: true, result: { definitions: [] } };
            }
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const destination = (focused: boolean) => <DestinationInstanceHost tabId="workflows" ref={{ kind: 'workflows', params: {} }}
            pathname="/workflows" focused={focused} visible={focused} navigation={{ push: routerPush, replace: () => {}, back: () => {} }}>
            <WorkflowsLibraryHome />
        </DestinationInstanceHost>;
        const runListCalls = () => execute.mock.calls.filter(([actionId]) => actionId === 'workflow.run.list');

        // 1. Unfocused mount: 0 history reads.
        const screen = await renderScreen(destination(false), { wrapper: Wrapper });
        expect(runListCalls()).toHaveLength(0);

        // 2. Focus while definitions are still loading, set an active filter (Hunts), then finish definitions load:
        //    libraryIsEmpty becomes true, but firstVisit cannot show while Hunts filter is active -> 0 history reads.
        await screen.update(destination(true));
        await vi.waitFor(() => expect(definitionsCallCount).toBe(1));
        await act(async () => {
            expect(await action.execute('workflow.library.view.set', { filters: { view: 'hunts' } }, context))
                .toMatchObject({ ok: true });
        });
        await act(async () => { finishDefinitions(); });
        await vi.waitFor(() => expect(screen.findByTestId('workflow-builtins:builtin:repository-review')).not.toBeNull());
        expect(screen.findByTestId('workflows-home:firstVisit')).toBeNull();
        expect(runListCalls()).toHaveLength(0);

        // 3. Blur while empty library is loaded, then clear filter while unfocused -> still 0 history reads!
        await screen.update(destination(false));
        await screen.update(destination(true));
        await act(async () => {
            await action.execute('workflow.library.view.reset', {}, context);
        });
        // 4. Focused + eligible: immediately demands history once and shows first-visit presentation.
        await vi.waitFor(() => expect(runListCalls()).toHaveLength(1));
        await vi.waitFor(() => expect(screen.findByTestId('workflows-home:firstVisit')).not.toBeNull());

        // 5. Blur after first-visit loaded: retains presentation without flashing or extra history reads.
        await screen.update(destination(false));
        expect(screen.findByTestId('workflows-home:firstVisit')).not.toBeNull();
        expect(runListCalls()).toHaveLength(1);
        await screen.unmount();
    });
    // A native field mounts only when the magnifier opens it, and the funnel inside it draws the filter menu.
    it.each([['closed', false], ['open', true]] as const)('opens the filter sheet from the phone title menu with search %s', async (_search, searchOpen) => {
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            if (actionId === 'workflow.trigger.list') return { ok: true, result: { sets: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        windowSize.width = 390;
        const screen = await renderScreen(<WorkflowsDestinationIndex />, { wrapper: Wrapper,
            createNodeMock: () => ({
                measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(40, 40, 120, 40),
                scrollTo: () => {},
            }),
        });
        await vi.waitFor(() => expect(screen.findByTestId('workflows-home:firstVisit')).not.toBeNull());
        if (searchOpen) {
            await screen.pressByTestIdAsync('workflows-search:toggle');
            // The field takes the keyboard as it opens, which on native happens only as it mounts.
            expect(screen.findAll(node => node.props.testID === 'workflows-search' && node.props.autoFocus === true)).not.toHaveLength(0);
        } else {
            // Closed search leaves nothing to type in, press or read aloud: no field, and its funnel out of reach.
            expect(screen.findHostByTestId('workflows-search')).toBeNull();
            const reachable = screen.findAllHostsByTestId('workflows-column-space-filter-open').filter(node => {
                for (let at: typeof node.parent = node; at; at = at.parent) {
                    if (at.props.accessibilityElementsHidden === true && at.props.importantForAccessibility === 'no-hide-descendants'
                        && at.props.pointerEvents === 'none') return false;
                }
                return true;
            });
            expect(reachable).toEqual([]);
        }
        await screen.pressByTestIdAsync('workflows-column-space-title');
        await vi.waitFor(() => expect(screen.findByTestId('workflows-column-space-menu-filter')).not.toBeNull());
        expect(screen.findHostByTestId('popover-phone-sheet')).toBeNull();
        await screen.pressByTestIdAsync('workflows-column-space-menu-filter');
        await vi.waitFor(() => expect(screen.findHostByTestId('popover-phone-sheet')).not.toBeNull());
        // The filter opens over the page as it stood: search neither opens nor closes for it.
        expect(screen.findHostByTestId('workflows-search') !== null).toBe(searchOpen);
    });
    it('retains the unsaved Hunts filter and mounted library through pure responsive crossings', async () => {
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            if (actionId === 'workflow.trigger.list') return { ok: true, result: { sets: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
        const destination = (columnVisible: boolean) => <AppShellColumnContext.Provider value={{ present: columnVisible, columnVisible }}>
            <WorkflowsDestinationIndex />
        </AppShellColumnContext.Provider>;
        windowSize.width = 390;
        const screen = await renderScreen(destination(false), { wrapper: Wrapper,
            createNodeMock: () => ({
                measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) => receive(40, 40, 120, 40),
                scrollTo: () => {},
            }),
        });
        await vi.waitFor(() => expect(screen.findByTestId('workflows-home:firstVisit')).not.toBeNull());
        await screen.pressByTestIdAsync('workflows-column-space-title');
        await vi.waitFor(() => expect(screen.findByTestId('workflows-column-space-menu-facet:view:"hunts"')).not.toBeNull());
        await screen.pressByTestIdAsync('workflows-column-space-menu-facet:view:"hunts"');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const action = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, serverId: storage.getState().profileScope!.serverId };
        const library = screen.findByType(WorkflowsLibraryHome);
        for (const width of [800, 1440, 390]) {
            // Only the window and its shell-column presentation change; the route and mounted destination stay put.
            windowSize.width = width;
            await screen.update(destination(width === 1440));
            expect(await action.execute('workflow.library.view.get', {}, context)).toMatchObject({ ok: true,
                result: { view: 'hunts', visibleKeys: ['builtin:repository-review'] } });
            expect(screen.findByTestId('workflows-home:firstVisit')).toBeNull();
            expect(screen.findByTestId('workflow-builtins:builtin:repository-review')).not.toBeNull();
            expect(screen.findByTestId('workflow-builtins:builtin:keep-going')).toBeNull();
            expect(screen.findByType(WorkflowsLibraryHome)).toBe(library);
        }
        expect(routerPush).not.toHaveBeenCalled();
        windowSize.width = 800;
    });
    // The shared owner's folded search holds open for its filter (useCollectionConditionHeader.nativeColumn.test.tsx); this is
    // the column that hands its header's search to the list through a second commit.
    it('opens the filter from View options in the native tablet column while its search is folded', async () => {
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            if (actionId === 'workflow.trigger.list') return { ok: true, result: { sets: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        windowSize.width = 1194;
        const [{ WorkflowsColumn }, { CollectionShellColumnScope }] = await Promise.all([
            import('@/components/workflows/column/WorkflowsColumn'), import('@/components/ui/lists/collection/CollectionList')]);
        const screen = await renderScreen(<CollectionShellColumnScope><WorkflowsColumn /></CollectionShellColumnScope>, { wrapper: Wrapper });
        const filterRows = () => findAllHostTestInstances(screen.root, node => typeof node.props.testID === 'string'
            && node.props.testID.startsWith('dropdown-option-collection-filter'));
        await vi.waitFor(() => expect(screen.findHostByTestId('workflows-column:search:toggle')).not.toBeNull());
        expect(screen.findHostByTestId('workflows-column:search')).toBeNull();

        await screen.pressByTestIdAsync('workflows-column:view-menu');
        await vi.waitFor(() => expect(screen.findByTestId('workflows-column:view-menu:filter')).not.toBeNull());
        await screen.pressByTestIdAsync('workflows-column:view-menu:filter');
        await vi.waitFor(() => expect(filterRows()).not.toHaveLength(0));
        expect(screen.findHostByTestId('workflows-column:search')).not.toBeNull();
        expect(screen.findHostByTestId('workflows-column:search')?.props.autoFocus).not.toBe(true);

        await screen.pressByTestIdAsync('workflows-column-space-filter-open');
        await vi.waitFor(() => expect(filterRows()).toHaveLength(0));
        expect(screen.findHostByTestId('workflows-column:search')).toBeNull();
        await screen.unmount();
    });
    it.each([390, 800, 1440])('reads the saved library once through the Workflows page at width %i', async (width) => {
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            if (actionId === 'workflow.trigger.list') return { ok: true, result: { sets: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
        windowSize.width = width;
        const screen = await renderScreen(<AppShellColumnContext.Provider value={{ present: width === 1440, columnVisible: width === 1440 }}>
            <WorkflowsDestinationIndex />
        </AppShellColumnContext.Provider>, { wrapper: Wrapper });
        await vi.waitFor(() => expect(screen.findByTestId('workflows-home:firstVisit')).not.toBeNull());
        const reads = (actionId: string) => execute.mock.calls.filter(([id]) => id === actionId).length;
        // One library controller reads for the page whatever the viewport class: the phone head's instance is the
        // only one enabled on a phone, and beside the wider chrome the home owns the only enabled one.
        expect({ definitions: reads('workflow.definition.list'), triggers: reads('workflow.trigger.list') })
            .toEqual({ definitions: 1, triggers: 0 });
        windowSize.width = 800;
    });
    it('keeps the Events kind filter through a pure responsive crossing', async () => {
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            if (actionId === 'workflow.trigger.list') return { ok: true, result: { sets: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
        const destination = () => <AppShellColumnContext.Provider value={{ present: false, columnVisible: false }}>
            <WorkflowsDestinationIndex />
        </AppShellColumnContext.Provider>;
        windowSize.width = 390;
        const screen = await renderScreen(destination(), { wrapper: Wrapper });
        await vi.waitFor(() => expect(screen.findByTestId('workflows-home:firstVisit')).not.toBeNull());
        await screen.pressByTestIdAsync('workflows-column:view:events');
        const runKind = () => screen.findHostByTestId('workflows-column:events:filter:run');
        await vi.waitFor(() => expect(runKind()).not.toBeNull());
        await screen.pressByTestIdAsync('workflows-column:events:filter:run');
        expect(runKind()?.props.accessibilityState).toMatchObject({ selected: true });
        for (const width of [800, 390]) {
            windowSize.width = width;
            await screen.update(destination());
            await vi.waitFor(() => expect(runKind()).not.toBeNull());
            expect(runKind()?.props.accessibilityState).toMatchObject({ selected: true });
        }
        windowSize.width = 800;
    });
    it('keeps the one Runs list and its selection through a pure responsive crossing', async () => {
        const { createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const titles = ['Prepare the release', 'Fix a failing test'];
        const runs = titles.map((_, index) =>
            createWorkflowRunSummaryFixture({ id: `crossing-run-${index}`, state: 'succeeded', ownerAccountId: 'account-a' }));
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            if (actionId === 'workflow.trigger.list') return { ok: true, result: { sets: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs, metadataByRunId: Object.fromEntries(
                runs.map((run, index) => [run.id, { kind: 'available', value: { title: titles[index] } }])) } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
        const { HostCollection } = await import('@happier-dev/plugin-ui');
        const destination = (width: number) => <AppShellColumnContext.Provider value={{ present: width === 1440, columnVisible: width === 1440 }}>
            <WorkflowsDestinationIndex view="runs" />
        </AppShellColumnContext.Provider>;
        windowSize.width = 1440;
        const screen = await renderScreen(destination(1440), { wrapper: Wrapper });
        // One mounted Runs collection per viewport class: its selection store is the list's own state.
        const store = () => screen.findAllByType(HostCollection).find(node => node.props.testID === 'workflow-runs:collection')
            ?.props.selection?.multiple?.store;
        await vi.waitFor(() => expect(store()).toBeDefined());
        const first = store()!;
        await act(async () => { first.enter(runs[1]!.id); });
        expect(first.isSelected(runs[1]!.id)).toBe(true);
        // Beside the shell column, then a phone, a wide page with no column, and back.
        for (const width of [390, 800, 1440, 390]) {
            windowSize.width = width;
            await screen.update(destination(width));
            await vi.waitFor(() => expect(store()).toBeDefined());
            expect(store(), `the Runs list is the same instance at ${width}`).toBe(first);
            expect(store()!.isSelected(runs[1]!.id)).toBe(true);
        }
        windowSize.width = 800;
    });
    it('keeps first-visit Workflows narrowed by the active Hunt filter and search', async () => {
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        await vi.waitFor(() => expect(screen.findByTestId('workflows-home:firstVisit')).not.toBeNull());
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const action = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, serverId: storage.getState().profileScope!.serverId };
        await act(async () => {
            expect(await action.execute('workflow.library.view.set', { filters: { view: 'hunts' } }, context))
                .toMatchObject({ ok: true });
        });
        expect(screen.findByTestId('workflows-home:firstVisit')).toBeNull();
        expect(screen.findByTestId('workflow-builtins:builtin:repository-review')).not.toBeNull();
        expect(screen.findByTestId('workflow-builtins:builtin:keep-going')).toBeNull();
        // The examples narrow with the same view: only those whose definition is a Hunt (a whole-repository review).
        await vi.waitFor(() => expect(screen.findByTestId('workflow-examples:cards')).not.toBeNull());
        await reportCollectionLayout(screen, 'workflow-examples:cards');
        expect(screen.findByTestId('workflow-examples:ask-once:use')).toBeNull();
        expect(screen.findByTestId('workflow-examples:review-pull-request:use')).toBeNull();
        expect(screen.findByTestId('workflow-examples:repo-hygiene-sweep:use')).not.toBeNull();
        // No saved Hunt yet: the Hunts view invites one, and New hunt opens the editor on a whole-repository review draft.
        expect(screen.findByTestId('workflows-home:empty')).toBeNull();
        expect(screen.findByTestId('workflows-home:huntsEmpty')).not.toBeNull();
        await screen.pressByTestIdAsync('workflows-home:huntsEmpty:new');
        const opened = routerPush.mock.calls.at(-1)?.[0] as { pathname?: string; params?: { definitionDraftSeedId?: string } } | undefined;
        expect(opened?.pathname).toBe('/workflows/new');
        const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
        const { workflowDefinitionPreviewReviewScopesV1 } = await import('@happier-dev/protocol/workflows/workflowStepLabel');
        const seed = readWorkflowDefinitionDraftSeed(opened?.params?.definitionDraftSeedId ?? '');
        expect(seed?.definition && workflowDefinitionPreviewReviewScopesV1(seed.definition.blocks)).toContain('repository');
        await act(async () => {
            await action.execute('workflow.library.view.set', { filters: { view: 'all' }, searchQuery: 'no matching workflow' }, context);
        });
        expect(screen.findByTestId('workflows-home:firstVisit')).toBeNull();
        expect(screen.findByTestId('workflows-home:noMatch')).not.toBeNull();
        expect(screen.getTextContent()).toContain('common.noMatches');
        await act(async () => { await action.execute('workflow.library.view.set', { filters: { view: 'triggered' }, searchQuery: '' }, context); });
        expect(screen.findByTestId('workflows-home:noMatch')).not.toBeNull();
        expect(screen.getTextContent()).toContain('common.noMatches');
        await act(async () => { await action.execute('workflow.library.view.reset', {}, context); });
        expect(screen.findByTestId('workflows-home:firstVisit')).not.toBeNull();
    });
    it('keeps a saved row retained in the window while it is carried, and releases it after', async () => {
        const definitionId = '10000000-0000-4000-8000-000000000011';
        execute.mockImplementation(async (actionId: string) => actionId === 'workflow.definition.list'
            ? { ok: true, result: { definitions: [{
                kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Carried workflow' }, ownerAccountId: 'account-a', access: 'owner',
                contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
            }] } }
            : { ok: true, result: { definitions: [], summaries: [], remainingSourceArtifactIds: [] } });
        const { Collection } = await import('@happier-dev/plugin-ui');
        const { useEntityDragDropRuntime } = await import('@/components/ui/treeDragDrop/entityDragDropHooks');
        // The realm runtime is a module value; its source id is otherwise private to the row.
        const runtime = useEntityDragDropRuntime();
        const registerSource = vi.spyOn(runtime, 'registerSource');
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        const collection = () => screen.findAllByType(Collection)[0]!;
        await vi.waitFor(() => expect(collection().props.model.keys).toContain(definitionId));
        await vi.waitFor(() => expect(registerSource.mock.calls.some(([source]) => {
            const item = source.getItem();
            return item?.kind === 'workflow' && item.workflowId === definitionId;
        })).toBe(true));
        expect(collection().props.retainedRowKeys).toBeUndefined();
        const source = registerSource.mock.calls.map(([candidate]) => candidate).find(candidate => {
            const item = candidate.getItem();
            return item?.kind === 'workflow' && item.workflowId === definitionId;
        })!;
        registerSource.mockRestore();
        let carry: ReturnType<typeof runtime.begin> = null;
        await act(async () => { carry = runtime.begin(source.id, 'pointer'); });
        expect(carry).not.toBeNull();
        await vi.waitFor(() => expect(collection().props.retainedRowKeys).toEqual([definitionId]));
        await act(async () => { carry?.cancel('test'); });
        await vi.waitFor(() => expect(collection().props.retainedRowKeys).toBeUndefined());
        await screen.unmount();
    });

    it('says where a saved test stopped and never calls one that was not set up a failure', async () => {
        const { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture, createWorkflowRunListStorageFixture, createWorkflowRunSummaryFixture } =
            await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } = await import('@happier-dev/protocol/workflows/workflowStoredContentV1');
        const tests = [
            { definitionId: '10000000-0000-4000-8000-000000000081', runId: 'run-stopped', code: 'workflow_tests_failed' },
            { definitionId: '10000000-0000-4000-8000-000000000082', runId: 'run-not-set-up', code: 'workflow_not_set_up' },
        ];
        const definition = createWorkflowDefinitionFixture({ purpose: 'test', blocks: [{ kind: 'wait', id: 'pay', name: 'Pay the order',
            document: { text: 'Pay', references: [], attachments: [] } }] });
        const storage = await createWorkflowRunListStorageFixture({ definition, runs: tests.map(({ runId, code }) => createWorkflowRunSummaryFixture({
            id: runId, ownerAccountId: 'account-a', state: 'failed', errorCode: code, origin: { kind: 'direct' } })) });
        const failedRow = (runId: string, id: string, parentRecordId: string | null, blockId: string, blockKind: 'root' | 'wait', code: string) => {
            const index = createWorkflowInvocationIndexFixture({ id, runId, parentRecordId, sequence: parentRecordId ? '1' : '0', lifecycle: 'failed' });
            return { index, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
                binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-a', runId, recordId: id, sequence: index.sequence,
                    parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt },
                progress: { kind: 'happier.workflow-progress.v1', blockKind, invocationPath: { blockId, scope: [] }, attempt: index.attempt,
                    logicalInvocationRecordId: id, reason: { code, message: 'It stopped.' } } })) };
        };
        const invocationProgressByRunId = Object.fromEntries(tests.map(({ runId, code }) => [runId, [
            failedRow(runId, `${runId}-root`, null, '$root', 'root', code), failedRow(runId, `${runId}-pay`, `${runId}-root`, 'pay', 'wait', code)]]));
        const detailRequests: string[][] = [];
        execute.mockImplementation(async (actionId: string, input: { runIds?: string[] }) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: tests.map(({ definitionId, runId }) => ({
                kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: runId }, ownerAccountId: 'account-a', access: 'owner', purpose: 'test',
                contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null })) } };
            if (actionId === 'workflow.run.summaries' && input.runIds) {
                detailRequests.push(input.runIds);
                return { ok: true, result: { ...storage, invocationProgressByRunId } };
            }
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { remainingSourceArtifactIds: [], summaries: tests.map(({ definitionId, runId }) => ({
                sourceArtifactId: definitionId, lastRun: null, needsYouCount: 0, needsYouRunId: null,
                recent: [recent({ runId, state: 'failed', failureUnseen: true, attentionRequired: true }), recent({ runId: `${runId}-before`, state: 'succeeded' })] })) } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'Unexpected fixture request' };
        });
        const { WorkflowsColumn } = await import('../column/WorkflowsColumn');
        const screen = await renderScreen(<WorkflowsColumn />, { wrapper: Wrapper });
        try {
            const { WorkflowColumnRow } = await import('../column/WorkflowColumnRow');
            const { WorkflowRunStripView } = await import('./WorkflowRunStripView');
            const { readWorkflowLibraryRowFacts } = await import('./workflowLibraryCells');
            const newest = () => screen.findAllByType(WorkflowRunStripView).map(node => node.props.strip.cells.at(-1));
            await vi.waitFor(() => expect(newest()).toEqual([{ kind: 'failed', runId: 'run-stopped' }, { kind: 'ok', runId: 'run-not-set-up' }]));
            expect(screen.findAllByType(WorkflowColumnRow).map(node => readWorkflowLibraryRowFacts(node.props.row).testStop))
                .toEqual(['workflowSuites.headline.failedAt(step=Pay the order)', 'workflowSuites.headline.stepStoppedTest(step=Pay the order)']);
            expect(screen.getTextContent()).toContain('workflowSuites.headline.failedAt(step=Pay the order)');
            // Passed Runs have nothing more to say, so only the stopped ones are asked about, once.
            expect(detailRequests).toEqual([['run-stopped', 'run-not-set-up']]);
        } finally { await screen.unmount(); }
    });

    it('presents saved workflows in one table and gives built-ins their own action and purpose mark', async () => {
        const definitionIds = ['10000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000006', '10000000-0000-4000-8000-000000000007'];
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: definitionIds.map((definitionId) => (
                { kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                    metadata: { title: definitionId }, ownerAccountId: 'account-a', access: 'owner', contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null })) } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        await vi.waitFor(() => expect(screen.findHostByTestId('workflows-home:row:10000000-0000-4000-8000-000000000007')).not.toBeNull());
        // A populated library needs summaries, not a history-window read just to rule out first visit.
        expect(execute.mock.calls.filter(([actionId]) => actionId === 'workflow.run.list')).toHaveLength(0);
        const { t } = await import('@/text');
        const { HostCollection } = await import('@happier-dev/plugin-ui');
        const savedTable = screen.findAllByType(HostCollection).find(node => node.props.testID === 'workflows-home:collection');
        expect(savedTable?.props.presentation).toBe('table');
        expect(new Set(savedTable?.props.model.keys)).toEqual(new Set(definitionIds));
        expect(screen.findAll((node) => node.type === HostCollection && node.props.testID === 'workflows-home:builtins')).toHaveLength(1);
        const plan = screen.tree.findHostByTestId('workflow-builtins:builtin:plan-with-a-panel');
        expect(plan).not.toBeNull();
        const planCopy = plan!.findAll((node) => typeof node.props.children === 'string').map((node) => node.props.children).join('\n').replace(/\u00a0/g, ' ');
        const { getBuiltinWorkflowCatalogV1} = await import('@happier-dev/protocol/workflows/builtins/catalog');
        const planEntry = getBuiltinWorkflowCatalogV1().find((entry) => entry.id === 'builtin:plan-with-a-panel')!;
        // The lab's Built-in row (scene 8, fix 4): what it does under its name, and its own Start.
        expect(planCopy).toContain(t(planEntry.descriptionKey as never));
        expect(screen.findByTestId('workflow-builtins:builtin:plan-with-a-panel:start')).not.toBeNull();
        const marks = (id: string) => screen.findAll((node) => node.props.testID === `workflow-builtins:${id}`)[0]
            ?.findAll((node) => typeof node.props.name === 'string').map((node) => node.props.name) ?? [];
        expect(marks('builtin:plan-with-a-panel')).toContain('list-checks');
        expect(marks('builtin:review-and-converge')).toContain('shield-check');
        expect(marks('builtin:keep-going')).toContain('target');
        const saved = screen.findAll((node) => node.props.testID === 'workflows-home:row:10000000-0000-4000-8000-000000000005'
            && Array.isArray(node.props.secondaryActions))[0]!;
        expect(saved.findAll((node) => node.props.name === 'caret-right')).toHaveLength(0);
        // Every saved row would carry the same workflow glyph, so none does; built-ins keep their purpose marks (LIST-ICONS-1108).
        expect(saved.findAll((node) => node.props.name === 'tree-structure')).toHaveLength(0);
        const { ContextMenu } = await import('@happier-dev/plugin-ui');
        expect(saved.findByType(ContextMenu).props.triggerIcon).toBe('more');
        // A built-in row is a quiet destination: its page holds Run now / Choose a session… (lab `nav-N1`).
        expect(screen.findAllHostsByTestId('workflow-builtins:builtin:plan-with-a-panel:run')).toHaveLength(0);
        await screen.pressByTestIdAsync('workflow-builtins:builtin:plan-with-a-panel');
        expect(routerPush.mock.calls).toEqual([['/workflows/builtin%3Aplan-with-a-panel']]);
    });
});

describe('workflow library summaries and filter', () => {
    it('binds the Account catalog and device Workflow selection to the mounted filter without a second read', async () => {
        const { CollectionSpacesV1Schema } = await import('@happier-dev/protocol/collections/spaces/collectionSpacesV1');
        const scope = storage.getState().profileScope!;
        const catalog = CollectionSpacesV1Schema.parse({ v: 1, spaces: [{ entityKind: 'workflow', id: 'scheduled', name: 'Scheduled releases',
            icon: { kind: 'icon', name: 'list' }, filter: { view: 'triggered' }, includeNeedsYouEverywhere: false }] });
        const ids = ['10000000-0000-4000-8000-000000000061', '10000000-0000-4000-8000-000000000062'];
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: ids.map((definitionId, index) => ({
                kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: index === 0 ? 'Scheduled release' : 'Manual release' }, ownerAccountId: 'account-a', access: 'owner',
                contentStatus: 'available', stepCount: 1, nextRunAt: null,
                triggers: index === 0 ? [{ kind: 'schedule', schedule: { kind: 'interval', everyMs: 3_600_000, scheduleExpr: null, timezone: null } }] : [],
            })) } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const action = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, serverId: scope.serverId, expectedAccountId: scope.accountId };
        await act(async () => {
            expect(await action.execute('settings.invoke', { anchor: 'workflow.list.spaces', input: {
                kind: 'collection_space', entityKind: 'workflow', mutation: { op: 'create', space: catalog.spaces[0] },
            } }, context)).toMatchObject({ ok: true, result: { status: 'completed' } });
            expect(await action.execute('settings.set', { anchor: 'workflow.list.selectedSpace', value: { spaceId: 'scheduled' } }, context))
                .toMatchObject({ ok: true });
        });
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        await vi.waitFor(() => expect(screen.findHostByTestId(`workflows-home:row:${ids[0]}`)).not.toBeNull());
        expect(await action.execute('workflow.library.view.get', {}, { surface: 'agent', serverId: scope.serverId }))
            .toMatchObject({ ok: true, result: { selectedSpaceId: 'scheduled', filters: { view: 'triggered' } } });
        expect(screen.findHostByTestId(`workflows-home:row:${ids[1]}`)).toBeNull();
        const readCount = execute.mock.calls.filter(call => call[0] === 'workflow.definition.list').length;
        await act(async () => {
            expect(await action.execute('settings.set', { anchor: 'workflow.list.selectedSpace', value: { spaceId: 'all-workflows' } }, context))
                .toMatchObject({ ok: true });
        });
        expect(screen.findHostByTestId(`workflows-home:row:${ids[1]}`)).not.toBeNull();
        expect(execute.mock.calls.filter(call => call[0] === 'workflow.definition.list')).toHaveLength(readCount);
    });

    it('uses admitted Library Actions for the displayed membership, query and unavailable views', async () => {
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const action = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, serverId: storage.getState().profileScope!.serverId };
        expect(await action.execute('workflow.library.view.get', {}, context))
            .toMatchObject({ ok: false, errorCode: 'client_surface_unavailable' });
        const ids = ['10000000-0000-4000-8000-000000000021', '10000000-0000-4000-8000-000000000022'];
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: ids.map((definitionId, index) => ({
                kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: index === 0 ? 'Release notes' : 'Dependency review' }, ownerAccountId: 'account-a', access: 'owner',
                contentStatus: 'available', stepCount: 2, nextRunAt: null,
                previewReviewScopes: index === 0 ? ['repository'] : ['changes'],
                triggers: index === 0 ? [{ kind: 'schedule', schedule: { kind: 'interval', everyMs: 3_600_000, scheduleExpr: null, timezone: null } }] : [],
            })) } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { remainingSourceArtifactIds: [], summaries: ids.map((sourceArtifactId, index) => ({
                sourceArtifactId, recent: [recent({ runId: `run-${index}`, state: index === 0 ? 'succeeded' : 'running' })],
                lastRun: null, needsYouCount: 0, needsYouRunId: null,
            })) } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        const { getBuiltinWorkflowCatalogV1 } = await import('@happier-dev/protocol/workflows/builtins/catalog');
        const builtinIds = getBuiltinWorkflowCatalogV1().map(entry => entry.id);
        await vi.waitFor(async () => expect(await action.execute('workflow.library.view.get', {}, context)).toMatchObject({ ok: true,
            result: { offeredViews: ['all', 'triggered', 'running', 'hunts'] } }));
        // Built-ins are filter rows like the others (R8-7); the home has no view pills of its own.
        expect(screen.findAll(node => /^workflows-home:filter:/.test(String(node.props?.testID ?? '')))).toHaveLength(0);
        expect(await action.execute('workflow.library.view.get', {}, context)).toMatchObject({ ok: true,
            result: { view: 'all', searchQuery: '', offeredViews: ['all', 'triggered', 'running', 'hunts'], visibleKeys: [...ids, ...builtinIds] } });
        const { invokeScopeAction } = await import('@/sync/ops/actions/scopeActionFamily');
        expect(await invokeScopeAction('workflow.library.view.get', {}, { ...context, runtimeAccountId: 'account-b' }))
            .toMatchObject({ ok: false, errorCode: 'client_surface_unavailable' });
        expect(await invokeScopeAction('workflow.library.view.set', { searchQuery: 'foreign' }, { serverId: 'another-home' }))
            .toMatchObject({ ok: false, errorCode: 'client_surface_unavailable' });
        await screen.pressByTestIdAsync('workflows-home-space-title');
        await vi.waitFor(() => expect(screen.findByTestId('workflows-home-space-menu-facet:view:"hunts"')).not.toBeNull());
        await screen.pressByTestIdAsync('workflows-home-space-menu-facet:view:"hunts"');
        expect(await action.execute('workflow.library.view.get', {}, context)).toMatchObject({ ok: true,
            result: { view: 'hunts', visibleKeys: expect.arrayContaining([ids[0], 'builtin:repository-review']) } });
        expect(screen.findHostByTestId(`workflows-home:row:${ids[0]}`)).not.toBeNull();
        expect(screen.findHostByTestId(`workflows-home:row:${ids[1]}`)).toBeNull();
        expect(screen.findByTestId('workflows-home:huntsEmpty')).toBeNull();
        expect(screen.findByTestId('workflows-home:new-hunt')).not.toBeNull();
        await screen.pressByTestIdAsync('workflows-home:new-hunt');
        const opened = routerPush.mock.calls.at(-1)?.[0] as { pathname?: string; params?: { definitionDraftSeedId?: string } } | undefined;
        expect(opened?.pathname).toBe('/workflows/new');
        const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
        const { REPOSITORY_REVIEW_WORKFLOW_V1 } = await import('@happier-dev/protocol/workflows/builtins/repositoryReview');
        expect(readWorkflowDefinitionDraftSeed(opened?.params?.definitionDraftSeedId ?? '')).toEqual({
            name: '', definition: REPOSITORY_REVIEW_WORKFLOW_V1,
        });
        expect(execute.mock.calls.map(([id]) => id)).not.toContain('workflow.definition.get');
        await act(async () => {
            expect(await action.execute('workflow.library.view.set', { filters: { view: 'triggered' } }, context)).toEqual({ ok: true, result: { ok: true } });
        });
        expect(screen.findHostByTestId(`workflows-home:row:${ids[0]}`)).not.toBeNull();
        expect(screen.findHostByTestId(`workflows-home:row:${ids[1]}`)).toBeNull();
        await act(async () => {
            expect(await action.execute('workflow.library.view.set', { filters: { view: 'running' }, searchQuery: '  DEPENDENCY  ' }, context)).toEqual({ ok: true, result: { ok: true } });
        });
        expect(screen.findHostByTestId(`workflows-home:row:${ids[0]}`)).toBeNull();
        expect(screen.findHostByTestId(`workflows-home:row:${ids[1]}`)).not.toBeNull();
        expect(screen.findHostByTestId('workflows-home:search')!.props.value).toBe('  DEPENDENCY  ');
        expect(await action.execute('workflow.library.view.set', { filters: { extensions: {
            'test.retired/stage': { kind: 'boolean', value: true },
        } } }, context)).toMatchObject({ ok: false, errorCode: 'client_control_unavailable' });
        expect(await action.execute('workflow.library.view.get', {}, context)).toMatchObject({ ok: true,
            result: { filters: { view: 'running' }, visibleKeys: [ids[1]] } });
        await act(async () => { await action.execute('workflow.library.view.set', { filters: { view: 'all' } }, context); });
        expect(await action.execute('workflow.library.view.get', {}, context)).toMatchObject({ ok: true,
            result: { view: 'all', searchQuery: '  DEPENDENCY  ', visibleKeys: [ids[1]] } });
        await act(async () => {
            expect(await action.execute('workflow.library.view.reset', {}, context)).toEqual({ ok: true, result: { ok: true } });
        });
        expect(screen.findHostByTestId(`workflows-home:row:${ids[0]}`)).not.toBeNull();
        expect(screen.findHostByTestId(`workflows-home:row:${ids[1]}`)).not.toBeNull();
        await screen.unmount();
        expect(await action.execute('workflow.library.view.set', { searchQuery: 'late' }, context))
            .toMatchObject({ ok: false, errorCode: 'client_surface_unavailable' });
        execute.mockImplementation(async (actionId: string) => actionId === 'workflow.definition.list'
            ? { ok: true, result: { definitions: [] } } : { ok: true, result: { runs: [], metadataByRunId: {} } });
        (await import('./workflowLibraryReads')).resetWorkflowLibraryReadsForTests();
        await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        await act(async () => {
            expect(await action.execute('workflow.library.view.set', { filters: { view: 'running' }, searchQuery: 'atomic' }, context))
                .toEqual({ ok: true, result: { ok: true } });
        });
        expect(await action.execute('workflow.library.view.get', {}, context)).toMatchObject({ ok: true,
            result: { view: 'running', filters: { view: 'running' }, searchQuery: 'atomic', offeredViews: ['all', 'hunts'], visibleKeys: [] } });
    });

    it('retires Library Actions on retained destination blur and Account lifetime replacement', async () => {
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const action = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, serverId: storage.getState().profileScope!.serverId };
        execute.mockImplementation(async (actionId: string) => actionId === 'workflow.definition.list'
            ? { ok: true, result: { definitions: [] } } : { ok: true, result: { runs: [], metadataByRunId: {} } });
        const destination = (focused: boolean) => <DestinationInstanceHost tabId="workflows" ref={{ kind: 'workflows', params: {} }}
            pathname="/workflows" focused={focused} visible={focused} navigation={{ push: routerPush, replace: () => {}, back: () => {} }}>
            <WorkflowsLibraryHome />
        </DestinationInstanceHost>;
        const screen = await renderScreen(destination(false), { wrapper: Wrapper });
        expect(execute.mock.calls.filter(([actionId]) => actionId === 'workflow.definition.list'
            || actionId === 'workflow.run.summaries')).toHaveLength(0);
        await screen.update(destination(true));
        await vi.waitFor(() => expect(execute.mock.calls.filter(([actionId]) => actionId === 'workflow.definition.list'))
            .toHaveLength(1));
        await act(async () => { await action.execute('workflow.library.view.set', { searchQuery: 'retained' }, context); });
        await screen.update(destination(false));
        expect(await action.execute('workflow.library.view.get', {}, context))
            .toMatchObject({ ok: false, errorCode: 'client_surface_unavailable' });
        await screen.update(destination(true));
        expect(await action.execute('workflow.library.view.get', {}, context)).toMatchObject({ ok: true, result: { searchQuery: 'retained' } });
        // Runtime retirement can occur before React has rendered a replacement Account.
        const { invokeScopeAction } = await import('@/sync/ops/actions/scopeActionFamily');
        await act(async () => {
            retireActiveServerAccountScopeLifetime();
            expect(await invokeScopeAction('workflow.library.view.set', { searchQuery: 'stale' }, context))
                .toMatchObject({ ok: false, errorCode: 'client_surface_unavailable' });
        });
        const scope = storage.getState().profileScope!;
        await act(async () => {
            storage.setState({ profileScope: { ...scope, accountId: 'account-b' } });
            await httpBoundary!.refreshAccount();
        });
        expect(await action.execute('workflow.library.view.get', {}, context)).toMatchObject({ ok: true, result: { view: 'all', searchQuery: '' } });
        await act(async () => {
            storage.setState({ profileScope: scope });
            await httpBoundary!.refreshAccount();
        });
        expect(await action.execute('workflow.library.view.get', {}, context)).toMatchObject({ ok: true, result: { view: 'all', searchQuery: '' } });
    });

    it.each(['succeeded', 'interrupted', 'paused'] as const)('offers Running from the shared summaries without treating a %s run as working', async (inactiveState) => {
        // The run that needs you opens from the wide table's State cell (scene 8); list rows say it as a word.
        windowSize.width = 1440;
        const row = (definitionId: string, title: string) => ({ kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
            metadata: { title }, ownerAccountId: 'account-a', access: 'owner', contentStatus: 'available', stepCount: 2, triggers: [], nextRunAt: null });
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [
                row('10000000-0000-4000-8000-000000000011', 'Release notes'), row('10000000-0000-4000-8000-000000000012', 'Dependency review')] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { remainingSourceArtifactIds: [], summaries: [
                { sourceArtifactId: '10000000-0000-4000-8000-000000000011', recent: [recent({ runId: 'run-live', state: 'running', attentionRequired: true, invocationAttentionRequired: true })],
                    lastRun: { ...recent({ runId: 'run-live', state: 'running', attentionRequired: true, invocationAttentionRequired: true }), createdAt: '2026-10-11T08:00:00.000Z', startedAt: '2026-10-11T08:00:00.000Z', finishedAt: null }, needsYouCount: 1, needsYouRunId: 'run-live' },
                { sourceArtifactId: '10000000-0000-4000-8000-000000000012', recent: [recent({ runId: 'run-done', state: inactiveState })],
                    lastRun: { ...recent({ runId: 'run-done', state: inactiveState }), createdAt: '2026-10-10T08:00:00.000Z', startedAt: '2026-10-10T08:00:00.000Z', finishedAt: inactiveState === 'succeeded' ? '2026-10-10T08:05:00.000Z' : null }, needsYouCount: 0, needsYouRunId: null },
            ] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const action = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, serverId: storage.getState().profileScope!.serverId };
        // No saved workflow has a trigger, so that view stays away; Running is offered on its own.
        await vi.waitFor(async () => expect(await action.execute('workflow.library.view.get', {}, context)).toMatchObject({ ok: true,
            result: { offeredViews: ['all', 'running', 'hunts'] } }));
        await act(async () => { await action.execute('workflow.library.view.set', { filters: { view: 'running' } }, context); });
        expect(screen.tree.findHostByTestId('workflows-home:row:10000000-0000-4000-8000-000000000011')).not.toBeNull();
        expect(screen.tree.findHostByTestId('workflows-home:row:10000000-0000-4000-8000-000000000012')).toBeNull();
        // The waiting run opens from the State cell (scene 8): the cell's own press, at the run the summary names.
        const { HostCollection } = await import('@happier-dev/plugin-ui');
        const library = screen.findAllByType(HostCollection).find(node => node.props.testID === 'workflows-home:collection')!;
        const fields = library.props.anatomy.fields as readonly { key: string; render: (row: unknown) => unknown }[];
        const waiting = library.props.model.sections.flatMap((section: { items: { key: string }[] }) => section.items)
            .find((row: { key: string }) => row.key === '10000000-0000-4000-8000-000000000011');
        const state = fields.find(field => field.key === 'state')!.render(waiting) as
            { props: { needsYouRunId: string | null; onOpenRun: (runId: string) => void } };
        expect(state.props.needsYouRunId).toBe('run-live');
        await act(async () => { state.props.onOpenRun('run-live'); });
        expect(routerPush).toHaveBeenLastCalledWith(`/workflows/runs/run-live?serverId=${encodeURIComponent(httpBoundary!.serverId)}`);
    });

    // Scene 8: every row keeps its run strip, a phone's list row too (it ends line 2).
    it.each([[390, 'list'], [800, 'table']] as const)('presents the library at %ipx as a %s with no navigation chrome', async (width, presentation) => {
        windowSize.width = width;
        const id = '10000000-0000-4000-8000-000000000031';
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [{
                kind: 'workflow-definition.v1', definitionId: id, revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Release notes' }, ownerAccountId: 'account-a', access: 'owner', contentStatus: 'available',
                stepCount: 2, triggers: [], nextRunAt: null }] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { remainingSourceArtifactIds: [], summaries: [{
                sourceArtifactId: id, recent: [recent({ runId: 'run-1', state: 'succeeded' })], lastRun: null, needsYouCount: 0, needsYouRunId: null }] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        try {
            // No NavigationTitleChromeProvider: a fresh narrow load without phone chrome is still a phone-sized window.
            const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
            await vi.waitFor(() => expect(screen.findHostByTestId(`workflows-home:row:${id}`)).not.toBeNull());
            const { HostCollection } = await import('@happier-dev/plugin-ui');
            expect(screen.findAllByType(HostCollection).find(collection =>
                collection.props.testID === 'workflows-home:collection')?.props.presentation).toBe(presentation);
            if (presentation === 'list') {
                await vi.waitFor(() => expect(screen.findHostByTestId(`workflows-home:row:${id}:strip`)).not.toBeNull());
            }
        } finally {
            windowSize.width = 800;
        }
    });

    it('shows the list trigger wording and filters attached triggers without losing manual workflows', async () => {
        windowSize.width = 390;
        const timedTriggers = [{ kind: 'schedule' as const, schedule: { kind: 'interval' as const, everyMs: 3_600_000, scheduleExpr: null, timezone: null } }];
        let deletedDefinitionId: string | undefined;
        automationDefinitionResponse = async (url, init) => init?.method === 'DELETE'
            && url.pathname === '/v3/automations/automation-10000000-0000-4000-8000-000000000004'
            ? new Response(JSON.stringify({ ok: true }), { status: 200 }) : undefined;
        execute.mockImplementation(async (actionId: string, input: { definitionId?: string }) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [
                { kind: 'workflow-definition.v1', definitionId: '10000000-0000-4000-8000-000000000003', revision: { headerVersion: 1, bodyVersion: 1 },
                    metadata: { title: 'Manual work' }, ownerAccountId: 'account-a', access: 'owner', contentStatus: 'available', stepCount: 3, triggers: [], nextRunAt: null },
                { kind: 'workflow-definition.v1', definitionId: '10000000-0000-4000-8000-000000000004', revision: { headerVersion: 1, bodyVersion: 1 },
                    metadata: { title: 'Timed work' }, ownerAccountId: 'account-a', access: 'owner', contentStatus: 'available', stepCount: 2, nextRunAt: 1_900_000_000_000,
                    triggers: timedTriggers },
                { kind: 'workflow-definition.v1', definitionId: '10000000-0000-4000-8000-000000000008', revision: { headerVersion: 1, bodyVersion: 1 },
                    metadata: { title: 'Unreadable work' }, ownerAccountId: 'account-a', access: 'owner', contentStatus: 'unavailable', contentUnavailableReason: 'invalid_header', stepCount: null, triggers: [], nextRunAt: null },
                { kind: 'workflow-definition.v1', definitionId: '10000000-0000-4000-8000-000000000009', revision: null, metadata: null,
                    ownerAccountId: 'account-a', access: 'owner', contentStatus: 'unavailable', contentUnavailableReason: 'invalid_header',
                    stepCount: null, triggers: [], nextRunAt: null },
            ].filter(row => row.definitionId !== deletedDefinitionId) } };
            if (actionId === 'workflow.definition.delete') {
                deletedDefinitionId = input.definitionId;
                return { ok: true, result: { definitionId: input.definitionId, deleted: true } };
            }
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const screen = await renderScreen(<WorkflowsLibraryHome />, { wrapper: Wrapper });
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        const { formatTriggerSetSummary, formatNextScheduledRun } = await import('../triggers/formatTriggerSummary');
        const { t } = await import('@/text');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const action = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, serverId: storage.getState().profileScope!.serverId };
        const setView = async (view: 'all' | 'triggered') => {
            await act(async () => { await action.execute('workflow.library.view.set', { filters: { view } }, context); });
        };
        await vi.waitFor(async () => expect(await action.execute('workflow.library.view.get', {}, context)).toMatchObject({ ok: true,
            result: { offeredViews: ['all', 'triggered', 'hunts'] } }));
        const manual = screen.tree.findHostByTestId('workflows-home:row:10000000-0000-4000-8000-000000000003');
        expect(manual).not.toBeNull();
        const copy = manual!.findAll((node) => typeof node.props.children === 'string').map((node) => node.props.children).join('\n');
        // Scene 8 Lines 2: the trigger is the row's detail ("Manual"); the step count is a Lines 3 detail.
        expect(copy).toContain(t('workflows.triggers.summary.manual'));
        expect(copy).not.toContain(formatNextScheduledRun(1_900_000_000_000));
        const timed = screen.tree.findHostByTestId('workflows-home:row:10000000-0000-4000-8000-000000000004');
        expect(timed).not.toBeNull();
        // Next run is the opt-in column (owner 2026-11-19): a row says its trigger instead.
        expect(timed!.findAll(node => typeof node.props.children === 'string').map(node => node.props.children).join('\n'))
            .toContain(formatTriggerSetSummary(timedTriggers));
        const unreadable = screen.tree.findHostByTestId('workflows-home:row:10000000-0000-4000-8000-000000000008');
        expect(unreadable).not.toBeNull();
        const unavailableCopy = unreadable!.findAll(node => typeof node.props.children === 'string').map(node => node.props.children).join('\n');
        expect(unavailableCopy).toContain(t('common.unavailable'));
        expect(unavailableCopy).toContain(t('workflows.contentReasons.invalidHeader'));
        expect(unavailableCopy).not.toContain(t('workflows.examples.stepCount', { count: 0 }));
        const malformed = screen.tree.findHostByTestId('workflows-home:row:10000000-0000-4000-8000-000000000009');
        expect(malformed).not.toBeNull();
        const malformedCopy = malformed!.findAll(node => typeof node.props.children === 'string').map(node => node.props.children).join('\n');
        expect(malformedCopy).toContain(t('common.unavailable'));
        expect(malformedCopy).toContain(t('workflows.contentReasons.invalidHeader'));
        for (const definitionId of ['10000000-0000-4000-8000-000000000008', '10000000-0000-4000-8000-000000000009']) {
            const overflow = screen.findAll(node => node.props.testID === `workflows-home:row:${definitionId}`
                && Array.isArray(node.props.secondaryActions))[0];
            expect(overflow).toBeDefined();
            expect(overflow!.props.secondaryActions.find((action: { id: string }) => action.id === 'run')).toMatchObject({ disabled: true });
            await act(async () => { overflow!.props.onSecondaryAction('run'); });
        }
        expect(routerPush).not.toHaveBeenCalled();
        await setView('triggered');
        expect(screen.tree.findHostByTestId('workflows-home:row:10000000-0000-4000-8000-000000000003')).toBeNull();
        expect(screen.tree.findHostByTestId('workflows-home:row:10000000-0000-4000-8000-000000000004')).not.toBeNull();
        await setView('all');
        expect(screen.tree.findHostByTestId('workflows-home:row:10000000-0000-4000-8000-000000000003')).not.toBeNull();
        await setView('triggered');
        await deleteWithConsent('10000000-0000-4000-8000-000000000004');
        expect(await action.execute('workflow.library.view.get', {}, context)).toMatchObject({ ok: true, result: { offeredViews: ['all', 'hunts'] } });
        expect(screen.tree.findHostByTestId('workflows-home:row:10000000-0000-4000-8000-000000000003')).toBeNull();
    });

    it('memoizes useWorkflowLibraryView controller, skips projectsByWorkflow when groupBy is source, and avoids duplicate ownLibraryView on phone', async () => {
        execute.mockImplementation(async (actionId: string) => {
            if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [{
                kind: 'workflow-definition.v1', definitionId: '10000000-0000-4000-8000-000000000091',
                revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Sample' }, ownerAccountId: 'account-a',
                access: 'owner', contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
            }] } };
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { remainingSourceArtifactIds: [], summaries: [] } };
            if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [], metadataByRunId: {} } };
            return { ok: false, errorCode: 'unexpected', error: 'unexpected' };
        });
        const { useWorkflowLibraryView } = await import('./useWorkflowLibraryView');
        const definitionKey = '10000000-0000-4000-8000-000000000091';
        const controllers: unknown[] = [];
        function HookHarness({ tick, groupBy }: { tick: number; groupBy: 'source' | 'project' }) {
            void tick;
            const ctrl = useWorkflowLibraryView(true, true, { projectGrouping: groupBy === 'project' });
            controllers.push(ctrl);
            return null;
        }
        const hookScreen = await renderScreen(<HookHarness tick={1} groupBy="source" />, { wrapper: Wrapper });
        await vi.waitFor(() => expect((controllers.at(-1) as { libraryCount: number; libraryCoverage: string }).libraryCount).toBeGreaterThan(0));
        await vi.waitFor(() => expect((controllers.at(-1) as { libraryCoverage: string }).libraryCoverage).toBe('complete'));
        // The remembered Project arrives after the Home's own, empty answer to the first read.
        await act(async () => {
            storage.getState().applyAuthoringMemory({
                workflowProjectTargetsByDefinitionId: { [definitionKey]: { machineId: 'm1', directory: '/repo' } },
            });
        });
        const projects = () => (controllers.at(-1) as { projectsByWorkflow: ReadonlyMap<string, { title: string }> }).projectsByWorkflow;
        expect(projects().size).toBe(0);
        const beforeTick = controllers.at(-1);
        await hookScreen.update(<HookHarness tick={2} groupBy="source" />);
        expect(controllers.at(-1)).toBe(beforeTick);
        await hookScreen.update(<HookHarness tick={3} groupBy="project" />);
        await vi.waitFor(() => expect(projects().get(definitionKey)).toMatchObject({ title: expect.any(String) }));
        await hookScreen.unmount();

        // Phone surface borrows lent libraryView without computing a duplicate ownLibraryView.
        const columnModelMod = await import('../column/workflowsColumnModel');
        const splitSpy = vi.spyOn(columnModelMod, 'splitLibraryDefinitions');
        const { WorkflowsColumn } = await import('../column/WorkflowsColumn');
        const previousWidth = windowSize.width;
        windowSize.width = 390;
        try {
            splitSpy.mockClear();
            const phoneScreen = await renderScreen(<WorkflowsColumn surface="page" definitionsContent={<WorkflowsLibraryHome />} />, { wrapper: Wrapper });
            await vi.waitFor(() => expect(phoneScreen.findHostByTestId('workflows-home:row:10000000-0000-4000-8000-000000000091')).not.toBeNull());
            const callsOnMount = splitSpy.mock.calls.length;
            expect(callsOnMount).toBeLessThanOrEqual(2);
            // Verify enabled=false skips splitLibraryDefinitions completely for lent slot.
            function DisabledHarness() {
                useWorkflowLibraryView(false, false, { enabled: false });
                return null;
            }
            splitSpy.mockClear();
            const disabledScreen = await renderScreen(<DisabledHarness />, { wrapper: Wrapper });
            expect(splitSpy).not.toHaveBeenCalled();
            await disabledScreen.unmount();
            await phoneScreen.unmount();
        } finally {
            splitSpy.mockRestore();
            windowSize.width = previousWidth;
        }
    });
});
