import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { buildProjectAccountRowPhysicalKeyV1, PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowMutationRequestV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ScmWorkingSnapshotSchema } from '@happier-dev/protocol/scm';

import { createDeferred, createMachineFixture, renderScreen } from '@/dev/testkit';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { getSessionDraftSnapshot } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { readNewSessionDraftFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { applyProjectAccountRowsFixture, createPlainProjectAccountRowListFixture, createProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createHomeGovernanceHarness } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installSessionDetailsPanelNonRnModuleMocks } from '@/components/sessions/panes/sessionDetailsPanelNonRnModuleMocks';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { PAGE_COLUMN_MAX_WIDTH_PX } from '@/components/ui/layout/contentWidthMode';
import { settingsParse } from '@/sync/domains/settings/settings';
import { projectLastActiveRootPathState, projectLastActiveWorktreeIdState } from '@/sync/domains/state/navigationUiState';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { replacePersistentUiStateForTest } from '@/dev/testkit/harness/persistentUiState';
import { paneUiState } from '@/sync/domains/state/filePaneUiState';
import { EMPTY_PERSISTED_PANE_SCOPE_STATE } from '@/components/appShell/panes/model/paneScopePersistenceSchema';
import { createWorkspaceActionAdapter, workspaceActionFailure } from '@/components/appShell/workspace/workspaceActions';
import { createWorkspaceNavigationAdapter } from '@/components/appShell/workspace/workspaceNavigationAdapter';
import { createWorkspaceState, reduceWorkspaceState } from '@/components/appShell/workspace/workspaceState';
import { registerMountedWorkspaceAction } from '@/components/appShell/workspace/workspaceActionRuntime';
import { resolveCompactAppDestinations } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import type { WorkspaceActionOutcome } from '@/components/appShell/workspace/workspaceActions';
import { PresentationNoticeHost } from '@/components/sessions/presentation/PresentationNoticeHost';
import { readPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

installSessionDetailsPanelNonRnModuleMocks();
const viewport = vi.hoisted(() => ({ width: 1440, height: 900 }));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Dimensions: { get: () => ({ ...viewport, scale: 1, fontScale: 1 }) },
        useWindowDimensions: () => ({ ...viewport, scale: 1, fontScale: 1 }),
    });
});
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
const daemon = vi.hoisted(() => vi.fn());
// Only the addressed daemon transport is replaced; SCM selection, storage and pane lifecycle stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: daemon }));

const { storage } = await import('@/sync/domains/state/storage');
const { buildProjectPaneScopeId } = await import('./detail/projectPaneScope');
const { ProjectDestinationBody } = await import('./detail/ProjectDestinationBody');
const { ProjectDetailScreen } = await import('./ProjectDetailScreen');
const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
const { router: nativeRouter } = await import('expo-router');
const { ProjectRightPanel } = await import('./detail/ProjectRightPanel');
const { ProjectCockpitShell } = await import('@/components/workspaceCockpit/project/ProjectCockpitShell');
const { ProjectShellHeaderHost } = await import('./shell/ProjectShellHeaderHost');
const { ProjectCheckoutChip } = await import('./shell/ProjectShellHeader');
const { ProjectScriptsBody } = await import('./projectSetup/ProjectScriptsBody');
const { ServerFolderUnavailableState } = await import('./ServerFolderUnavailableState');
const { PageBottomBarSeatProvider } = await import('@/components/ui/layout/useFloatingChromeClearance');
const { Modal } = await import('@/modal');
const { WidgetArea } = await import('@/components/widgets/area/WidgetArea');
const { ProjectOverviewWidgets } = await import('./detail/ProjectOverviewWidgets');
const { useProjectNewSessionAction } = await import('./useProjectNewSessionAction');
const { useProjectRouteActions } = await import('./detail/useProjectRouteActions');
const { useProjectInitialResource } = await import('./detail/useProjectInitialResource');
const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
const disposeActionLoader = await installRealActionExecutorModuleLoader();
afterAll(disposeActionLoader);

const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
const otherHomeUrl = 'https://other-project-home.test';
const otherHome = createHomeGovernanceHarness();
let projectRows: ReturnType<typeof createPlainProjectAccountRowListFixture> | undefined;
let machineHttpObserver: ((path: string, init?: RequestInit) => Response | Promise<Response> | null) | undefined;
const runtime = installSessionPaneRuntimeTestHarness({
    scopeId: ({ serverId }) => buildProjectPaneScopeId('wr_1', serverId),
    additionalRequestOrigins: [otherHomeUrl],
    request: async (url, init) => {
        const target = new URL(String(url));
        if (target.origin === otherHomeUrl) return otherHome.request(url, init);
        const observedMachine = machineHttpObserver ? await machineHttpObserver(target.pathname, init) : null;
        if (observedMachine) return observedMachine;
        if (projectRows && target.pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return Response.json(projectRows);
        if (projectRows && target.pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`) {
            const { mutations } = ProjectAccountRowMutationRequestV1Schema.parse(JSON.parse(String(init?.body)));
            const rows = new Map(projectRows.rows.map(row => [buildProjectAccountRowPhysicalKeyV1(row.key), row]));
            const updated = mutations.map(({ key, content, expectedRevision }) => {
                const physicalKey = buildProjectAccountRowPhysicalKeyV1(key);
                expect(rows.get(physicalKey)?.revision ?? 'absent').toBe(expectedRevision);
                const row = { key, content, revision: expectedRevision === 'absent' ? 0 : expectedRevision + 1 };
                rows.set(physicalKey, row);
                return row;
            });
            projectRows = { ...projectRows, rows: [...rows.values()] };
            return Response.json({ status: 'updated', rows: updated, cursor: 1 });
        }
        return artifacts.handle(target.pathname, init);
    },
});
const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
const { CurrentUiContextProvider } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
const { CurrentUiContextActionHost } = await import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort');
const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const worktrees = [
    { id: 'gitwt_main', path: '/repo', branch: 'main', isCurrent: true, isMain: true },
    { id: 'gitwt_feature', path: '/repo/.worktrees/feature-auth', branch: 'feature/auth', isCurrent: false },
    { id: 'gitwt_persisted', path: '/repo/.worktrees/feature-persisted', branch: 'feature/persisted', isCurrent: false },
    { id: 'gitwt_hydrated', path: '/repo/.worktrees/feature-hydrated', branch: 'feature/hydrated', isCurrent: false },
];
const snapshot = ScmWorkingSnapshotSchema.parse({
    projectKey: 'machine-1:/repo', fetchedAt: 1,
    repo: { isRepo: true, rootPath: '/repo', backendId: 'git', mode: '.git', worktrees },
    capabilities: { readStatus: true, readDiffFile: true, readDiffCommit: true, readLog: true,
        writeInclude: false, writeExclude: false, writeCommit: false, writeDiscard: false,
        writeCommitPathSelection: false, writeCommitLineSelection: false, writeBackout: false,
        writeRemoteFetch: false, writeRemotePull: false, writeRemotePush: false, worktreeCreate: false,
        changeSetModel: 'index', supportedDiffAreas: ['pending'] },
    branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
    hasConflicts: false, entries: [],
    totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0,
        includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 },
});
let workspaceRef: WorkspaceRefV1;
let unregisterWorkspace: (() => void) | undefined;
let initializeWorkspaceNavigation: (href: string) => void;
const commitWorkspaceUrl = vi.fn<(href: string) => void>();
afterEach(() => {
    unregisterWorkspace?.();
    unregisterWorkspace = undefined;
    retirePresentationNotice();
});
beforeEach(async () => {
    viewport.width = 1440;
    viewport.height = 900;
    artifacts.clear();
    projectRows = undefined;
    machineHttpObserver = undefined;
    daemon.mockReset();
    daemon.mockImplementation(async (request: { method: string }) =>
        request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT ? { success: true, snapshot }
            : { success: false, errorCode: 'FEATURE_UNSUPPORTED', error: 'No fixture response for this daemon operation' });
    await vi.waitFor(() => expect(storage.getState().projectAccountRows?.status).toBe('ready'));
    workspaceRef = { id: 'wr_1', serverId: runtime.serverId, machineId: 'machine-1', rootPath: '/repo',
        label: 'Project Alpha', projectKey: 'project-alpha', createdAtMs: 1, lastOpenedAtMs: null };
    applyProjectAccountRowsFixture(storage, { workspaceRefs: [workspaceRef,
        ...worktrees.slice(1).map(tree => ({ ...workspaceRef, id: tree.id, rootPath: tree.path }))] });
    const connected = createMachineFixture({ id: 'machine-1', activeAt: Date.now(), presenceProtocolVersion: 1 });
    storage.getState().applyMachines([connected], true, { sourceServerId: runtime.serverId,
        activityUpdates: [{ id: connected.id, active: connected.active, activeAt: connected.activeAt }] });
    storage.setState({ settings: settingsParse({ ...storage.getState().settings,
        actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } } }),
        sessions: {}, localSettings: { ...storage.getState().localSettings,
        uiMultiPanePanelsEnabled: true } });
    replacePersistentUiStateForTest(projectLastActiveRootPathState, {});
    replacePersistentUiStateForTest(projectLastActiveWorktreeIdState, {});
    storage.getState().updateWorkspaceScmSnapshot({ serverId: runtime.serverId, machineId: 'machine-1', rootPath: '/repo' }, snapshot);
    // FIXPAR1-BRIEF.md:7 keeps checkout selection behind the mounted Workspace Action owner.
    // Mount its real reducer/navigation/guard; only the external router commit is inert here.
    let workspace = createWorkspaceState({ id: 'project', target: { kind: 'project', params: {
        workspaceRefId: workspaceRef.id, serverId: runtime.serverId, pageId: 'context',
    } }, pinned: false, preview: false });
    let nextId = 0;
    const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
        externalSessions: false, inbox: true, workflows: false, friends: false,
    } });
    const navigation = createWorkspaceNavigationAdapter({ getState: () => workspace, getCatalog: () => catalog,
        dispatch: action => { workspace = reduceWorkspaceState(workspace, action); }, createId: () => `project:${++nextId}`,
        onChange: () => {}, transport: { commit: commitWorkspaceUrl } });
    initializeWorkspaceNavigation = href => navigation.initialize(href);
    navigation.initialize(`/projects/wr_1/context?serverId=${runtime.serverId}`);
    commitWorkspaceUrl.mockClear();
    const execute = createWorkspaceActionAdapter({ getState: () => workspace, navigation,
        readCanvas: () => null, createId: () => `project:${++nextId}` });
    unregisterWorkspace = registerMountedWorkspaceAction(async request => {
        let result: WorkspaceActionOutcome = workspaceActionFailure('workspace_navigation_cancelled');
        await runGuardedNavigation(async () => { result = await execute(request.actionId, request.input); });
        return result;
    });
});
function setPreferences(rootPath: string, worktreeId: string) {
    projectLastActiveRootPathState.set('wr_1', rootPath);
    projectLastActiveWorktreeIdState.set('wr_1', worktreeId);
}
function selectionKey() { return `project-selection:v1:${JSON.stringify([runtime.serverId, 'wr_1'])}`; }
it('keeps Project route and New Session owners asleep during deferred File drafts and dirty pin metadata', async () => {
    let ownerRenders = 0;
    const scopeId = buildProjectPaneScopeId('wr_1', runtime.serverId);
    function ProjectRouteOwner() {
        const pane = useAppPaneScope(scopeId, () => null);
        useProjectInitialResource(pane, workspaceRef);
        useProjectRouteActions({ workspaceRef, activeRootPath: '/repo', pane });
        useProjectNewSessionAction({ workspaceRef, activeRootPath: '/repo', scopeId });
        ownerRenders += 1;
        return null;
    }
    await renderScreen(<runtime.Wrapper><ProjectRouteOwner /></runtime.Wrapper>);
    await act(async () => runtime.pane.openDetailsTab({ key: 'file:src/a.ts', kind: 'file', title: 'a.ts',
        resource: { kind: 'file', path: 'src/a.ts' } }, { intent: 'preview', present: false }));
    ownerRenders = 0;
    for (let index = 0; index < 20; index += 1) {
        await act(async () => {
            runtime.pane.patchDetailsTabState('file:src/a.ts', { accountId: 'account-a', isEditingFile: true,
                editorOriginalHash: 'base-hash', editorText: `draft ${index}` }, { persist: false });
            if (index === 0) runtime.pane.pinDetailsTab('file:src/a.ts', { persist: false });
        });
    }
    expect(ownerRenders).toBe(0);
});
async function mount(props: Partial<React.ComponentProps<typeof ProjectDetailScreen>> = {}) {
    const screen = await renderScreen(<runtime.Wrapper><ProjectDetailScreen workspaceRefId="wr_1"
        serverId={runtime.serverId} page="context" {...props} /></runtime.Wrapper>);
    await act(async () => runtime.pane.openRight({ tabId: 'files' }));
    await vi.waitFor(() => expect(screen.findAllByType(ProjectRightPanel).length).toBeGreaterThan(0));
    return screen;
}
function rootPath(screen: Awaited<ReturnType<typeof mount>>) {
    const main = screen.findByType(ProjectCockpitShell);
    const right = screen.findByType(ProjectRightPanel);
    const header = screen.findByType(ProjectShellHeaderHost);
    expect(right.props.activeRootPath).toBe(main.props.activeRootPath);
    expect(header.props.activeRootPath).toBe(main.props.activeRootPath);
    return main.props.activeRootPath as string;
}

describe('ProjectDetailScreen active worktree selection', () => {
    it('opens one managed checkout observation and does not redraw on an unchanged heartbeat', async () => {
        const controller = createMachineFixture({ id: 'machine-1', active: true, activeAt: Date.now(), presenceProtocolVersion: 1 });
        const source = { sourceServerId: runtime.serverId };
        storage.getState().applyMachines([controller], true, source);
        storage.getState().markMachineListSettled(runtime.serverId);
        storage.getState().applyMachineActivityUpdates([{ id: controller.id, active: true, activeAt: controller.activeAt + 1 }], source);
        workspaceRef = { v: 2, kind: 'managed', id: 'wr_1', serverId: runtime.serverId,
            managedId: 'guest', controller: { machineId: controller.id, installationId: 'installation' },
            rootPath: '/repo', projectKey: 'project-alpha', createdAtMs: 1 };
        applyProjectAccountRowsFixture(storage, { workspaceRefs: [workspaceRef] });
        daemon.mockImplementation(async (request: { method: string; payload?: {
            observationOnly?: boolean; sinceRevision?: number;
        }; signal?: AbortSignal }) => {
            if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) return { success: true, snapshot };
            if (request.method !== RPC_METHODS.SCM_WORKSPACE_WATCH) throw new Error(`Unexpected RPC ${request.method}`);
            if (!request.payload?.observationOnly && request.payload?.sinceRevision === undefined) return { status: 'ready', revision: 1 };
            return new Promise(resolve => request.signal?.addEventListener('abort', () => resolve({ status: 'cancelled' }), { once: true }));
        });
        const commits = vi.fn();
        const screen = await renderScreen(<runtime.Wrapper><React.Profiler id="remote-project-page" onRender={commits}>
            <ProjectDetailScreen workspaceRefId="wr_1" serverId={runtime.serverId} page="context" />
        </React.Profiler></runtime.Wrapper>);
        const methods = () => daemon.mock.calls.map(([request]) => request.method);
        await vi.waitFor(() => expect(methods().filter(method => method === RPC_METHODS.SCM_STATUS_SNAPSHOT)).toHaveLength(2));
        expect(methods().filter(method => method === RPC_METHODS.SCM_WORKSPACE_WATCH)).toHaveLength(3);
        expect(methods()).toHaveLength(5);
        expect(commits).toHaveBeenCalled();
        commits.mockClear();
        const rpcCount = daemon.mock.calls.length;
        const publish = (active: boolean, activeAt: number) => act(async () => {
            storage.getState().applyMachineActivityUpdates([{ id: controller.id, active, activeAt }], source);
        });
        await publish(true, controller.activeAt + 2);
        expect(commits).not.toHaveBeenCalled();
        expect(daemon).toHaveBeenCalledTimes(rpcCount);
        await publish(false, controller.activeAt + 3);
        expect(daemon).toHaveBeenCalledTimes(rpcCount);
        expect(commits).toHaveBeenCalled();
        expect(commits.mock.calls.length).toBeLessThanOrEqual(2);
        await screen.unmount();
    });

    it('keeps the accepted managed checkout available to the bottom terminal owner', async () => {
        const { ProjectPagePaneScopeHost } = await import('./detail/PluginProjectPageBody');
        const { resolveProjectTerminalScope } = await import('./detail/projectTerminalScope');
        workspaceRef = { v: 2, kind: 'managed', id: 'wr_1', serverId: runtime.serverId,
            managedId: 'guest', controller: { machineId: 'machine-1', installationId: 'installation' },
            rootPath: '/repo', projectKey: 'project-alpha', createdAtMs: 1 };
        applyProjectAccountRowsFixture(storage, { workspaceRefs: [workspaceRef] });
        const screen = await renderScreen(<runtime.Wrapper><ProjectDetailScreen workspaceRefId="wr_1"
            serverId={runtime.serverId} page="context" /></runtime.Wrapper>);
        const paneHost = screen.findByType(ProjectPagePaneScopeHost);
        const terminal = paneHost.props.bottomPaneBuiltinAdapter.render();
        expect(resolveProjectTerminalScope(buildProjectPaneScopeId('wr_1', runtime.serverId), terminal.props.workspace))
            .toMatchObject({ machineId: 'machine-1', workspace: { kind: 'managed', managedId: 'guest' } });
    });

    it('reads the managed checkout branch instead of a same-path controller summary in Project context', async () => {
        const { useProjectContext } = await import('./useProjectContext');
        const { workspaceScopeFromProject } = await import('@/sync/domains/workspaces/workspaceScope');
        workspaceRef = { v: 2, kind: 'managed', id: 'wr_1', serverId: runtime.serverId,
            managedId: 'guest', controller: { machineId: 'machine-1', installationId: 'installation' },
            rootPath: '/repo', projectKey: 'project-alpha', createdAtMs: 1 };
        applyProjectAccountRowsFixture(storage, { workspaceRefs: [workspaceRef] });
        storage.getState().updateWorkspaceScmSnapshot(workspaceScopeFromProject(workspaceRef, '/repo'), {
            ...snapshot, branch: { ...snapshot.branch, head: 'guest-branch' },
        });
        let branch: string | undefined;
        function ContextProbe() {
            branch = useProjectContext({ serverId: runtime.serverId, projectRef: workspaceRef, activeCheckout: workspaceRef }).target?.branch;
            return null;
        }
        await renderScreen(<runtime.Wrapper><ContextProbe /></runtime.Wrapper>);
        expect(branch).toBe('guest-branch');
    });
    it('names the selected Machine identically in the Project header and Checkouts when hosts repeat', async () => {
        const { ProjectBuiltinWidgetBody } = await import('./widgets/ProjectBuiltinWidgetBody');
        const { ProjectShellHeader } = await import('./shell/ProjectShellHeader');
        const { WidgetGlanceRow } = await import('@/components/widgets/glance/WidgetGlanceRow');
        const named = (id: string) => createMachineFixture({ id, metadata: {
            ...createMachineFixture().metadata!, host: 'NODE3-5-36-33', displayName: 'NODE3-5-36-33',
        } });
        storage.getState().applyMachines([named('machine-1'), named('machine-2')], true, { sourceServerId: runtime.serverId });
        const screen = await renderScreen(<runtime.Wrapper>
            <ProjectShellHeaderHost workspaceRef={workspaceRef} activeRootPath="/repo" onSelectRootPath={() => {}} page="overview" />
            <ProjectBuiltinWidgetBody id="project_checkouts" checkout={workspaceRef} testID="checkouts"
                workspace={{ serverId: runtime.serverId, workspaceId: workspaceRef.id, machineId: workspaceRef.machineId!, rootPath: '/repo' }} />
        </runtime.Wrapper>);
        const headerName = screen.findByType(ProjectShellHeader).props.checkout.machineName;
        expect(headerName).toBe('NODE3-5-36-33 · machine-1');
        const checkout = screen.findAllByType(WidgetGlanceRow).find(node => node.props.testID === 'checkouts.here');
        expect(checkout?.props.fact.split(' · ').slice(0, 2).join(' · ')).toBe(headerName);
        await screen.unmount();
    });
    it('names no Machine while its name is resolving, never its id (resolving is its own state)', async () => {
        const { ProjectShellHeader } = await import('./shell/ProjectShellHeader');
        // Its record has arrived but its content is still opening: no name yet, and no id standing in for one.
        const machine = createMachineFixture({ id: 'machine-1' });
        storage.getState().applyMachines([{ ...machine, metadata: null, availability: undefined }], true, { sourceServerId: runtime.serverId });
        const screen = await renderScreen(<runtime.Wrapper>
            <ProjectShellHeaderHost workspaceRef={workspaceRef} activeRootPath="/repo" onSelectRootPath={() => {}} page="overview" />
        </runtime.Wrapper>);
        const checkout = () => screen.findByType(ProjectShellHeader).props.checkout;
        expect([checkout().machineName, checkout().machineNameParts.name]).toEqual(['', '']);
        // The display metadata the Projects tree names it by names the chip too, before its content opens.
        await act(async () => {
            storage.getState().replaceMachineDisplays([{ ...machine, metadata: { ...machine.metadata!, displayName: 'Build machine' } }],
                { sourceServerId: runtime.serverId });
        });
        expect(checkout().machineNameParts.name).toBe('Build machine');
        await screen.unmount();
    });
    it('renders the comparison-seeded review Start form from phone Project Changes', async () => {
        viewport.width = 390;
        viewport.height = 844;
        const changedSnapshot = ScmWorkingSnapshotSchema.parse({ ...snapshot,
            entries: [{ path: 'notes.md', previousPath: null, kind: 'modified', includeStatus: '.', pendingStatus: 'M',
                hasIncludedDelta: false, hasPendingDelta: true,
                stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 1, pendingRemoved: 0, isBinary: false } }],
            totals: { ...snapshot.totals, pendingFiles: 1, pendingAdded: 1 },
        });
        daemon.mockImplementation(async (request: { method: string }) => request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT
            ? { success: true, snapshot: changedSnapshot }
            : { success: false, errorCode: 'FEATURE_UNSUPPORTED', error: 'No fixture response for this daemon operation' });
        storage.getState().updateWorkspaceScmSnapshot({ serverId: runtime.serverId, machineId: 'machine-1', rootPath: '/repo' }, changedSnapshot);
        const { Modal, ModalProvider } = await import('@/modal');
        const screen = await renderScreen(<runtime.Wrapper>
            <ProjectDetailScreen workspaceRefId="wr_1" serverId={runtime.serverId} page="changes" />
            <ModalProvider>{null}</ModalProvider>
        </runtime.Wrapper>);
        try {
            const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
            await vi.waitFor(() => expect(screen.findByTestId('scm-comparison-phone-actions')).not.toBeNull());
            // The first page of files is asked for once the review knows how many rows it can show.
            const { WorkspaceScmReviewBody } = await import('@/components/projects/scm/WorkspaceScmReviewBody');
            await vi.waitFor(() => expect(screen.findAllByType(Reflect.get(WorkspaceScmReviewBody, 'type'))).toHaveLength(1));
            await act(async () => screen.findByType(Reflect.get(WorkspaceScmReviewBody, 'type'))
                .findAll(node => typeof node.props.onLayout === 'function')[0]!.props.onLayout({ nativeEvent: { layout: { width: 390, height: 844 } } }));
            let menu!: ReturnType<typeof screen.root.find>;
            await vi.waitFor(() => {
                menu = screen.root.find(node => node.type === DropdownMenu && node.props.testID === 'scm-comparison-phone-actions'
                    && node.props.items.some((item: { id: string }) => item.id === 'start-review'));
                expect(menu.props.items.find((item: { id: string }) => item.id === 'start-review').disabled).toBe(false);
            });
            await act(async () => menu.props.onSelect('start-review'));
            await vi.waitFor(() => expect(screen.findByTestId('execution-run-start-form')).not.toBeNull());
            expect(screen.getTextContent()).toContain('scmComparison.scope.workingTree');
            expect(screen.getTextContent()).toContain('scmComparison.onBranch(branch=main)');
            // The form names the reviewed folder by its own name, not its whole path.
            expect(screen.getTextContent()).toContain('runPage.launcher.descriptions.review(folder=repo)');
        } finally {
            await act(async () => Modal.hideAll());
            await screen.unmount();
        }
    });
    it('publishes the focused Project and accepted checkout through the real current-context Action without paths or sibling reads', async () => {
        const otherProject = { ...workspaceRef, id: 'wr_other', projectKey: 'project-beta', label: 'Project Beta', rootPath: '/other' };
        applyProjectAccountRowsFixture(storage, { workspaceRefs: [workspaceRef,
            ...worktrees.slice(1).map(tree => ({ ...workspaceRef, id: tree.id, rootPath: tree.path })), otherProject] });
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: runtime.serverId, expectedAccountId: 'account-a' };
        const tree = (active: boolean, feature = false, other = false, showProject = true) => <runtime.Wrapper><MainAppTabStateProvider>
            <CurrentUiContextProvider><CurrentUiContextActionHost />
                <PluginSurfaceFocusEligibilityProvider active={active} currentUiContextActive={active}>
                    {showProject ? <ProjectDetailScreen workspaceRefId={other ? otherProject.id : workspaceRef.id} serverId={runtime.serverId} page="context"
                        activeRootPath={other ? otherProject.rootPath : feature ? '/repo/.worktrees/feature-auth' : '/repo'}
                        activeWorktreeId={feature ? 'gitwt_feature' : null} isFocused={active} /> : null}
                </PluginSurfaceFocusEligibilityProvider>
            </CurrentUiContextProvider>
        </MainAppTabStateProvider></runtime.Wrapper>;
        const screen = await renderScreen(tree(true));
        const executor = createDefaultActionExecutor();
        const read = () => executor.execute('ui.current_context.read', {}, context);
        expect(await read()).toMatchObject({ ok: true, result: { entity: { kind: 'project', label: 'Project Alpha',
            reference: { serverId: runtime.serverId, projectKey: 'project-alpha', workspaceId: 'wr_1',
                machineId: 'machine-1', worktreeId: null } } } });
        await screen.update(tree(true, true));
        const requests = daemon.mock.calls.length;
        const selected = await read();
        expect(selected).toMatchObject({ ok: true, result: { entity: { reference: {
            workspaceId: 'gitwt_feature', worktreeId: 'gitwt_feature' } } } });
        expect(JSON.stringify(selected)).not.toContain('/repo');
        expect(daemon.mock.calls.length).toBe(requests);
        await screen.update(tree(false, true));
        const inactive = await read();
        expect(inactive).toMatchObject({ ok: true });
        expect(inactive).not.toMatchObject({ result: { entity: expect.anything() } });
        await screen.update(tree(true, true));
        expect(await read()).toMatchObject({ ok: true, result: { entity: { reference: { workspaceId: 'gitwt_feature' } } } });
        await screen.update(tree(true, false, true));
        expect(await read()).toMatchObject({ ok: true, result: { entity: { label: 'Project Beta', reference: {
            projectKey: 'project-beta', workspaceId: 'wr_other', worktreeId: null } } } });
        await screen.update(tree(true, false, true, false));
        const leftProject = await read();
        expect(leftProject).toMatchObject({ ok: true });
        expect(leftProject).not.toMatchObject({ result: { entity: expect.anything() } });
        await screen.unmount();
    });
    it('keeps a removed plugin page unavailable without probing SCM until its Files companion opens', async () => {
        const selection = { kind: 'plugin', destination: { pluginId: 'acme.removed', localId: 'builds' }, subPath: 'runs/42' } as const;
        // A visible Files companion legitimately reads SCM independently of the page body.
        paneUiState.set(buildProjectPaneScopeId('wr_1', runtime.serverId), {
            ...EMPTY_PERSISTED_PANE_SCOPE_STATE,
            right: { isOpen: false, activeTabId: 'files', selectedDestination: null, tabState: {} },
        });
        const screen = await renderScreen(<runtime.Wrapper><ProjectDetailScreen workspaceRefId="wr_1"
            serverId={runtime.serverId} selection={selection} /></runtime.Wrapper>);
        expect(screen.findHostByTestId('plugin-app-page-unavailable')).not.toBeNull();
        expect(screen.findAllByType(ProjectOverviewWidgets)).toHaveLength(0);
        expect(screen.findHostByTestId('project-shell-header')).not.toBeNull();
        expect(screen.findAllByType(ProjectRightPanel)).toHaveLength(0);
        expect(daemon.mock.calls.filter(([request]) => request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT)).toHaveLength(0);
        await act(async () => runtime.pane.openRight({ tabId: 'files' }));
        await vi.waitFor(() => expect(daemon.mock.calls.filter(([request]) => request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT)).toHaveLength(1));
        expect(screen.findAllByType(ProjectRightPanel).length).toBeGreaterThan(0);
        expect(screen.findHostByTestId('plugin-app-page-unavailable')).not.toBeNull();
        expect(screen.findAllByType(ProjectOverviewWidgets)).toHaveLength(0);
        await screen.unmount();
    });
    it('keeps the Project header on the wide page column for every page while Overview/Code bodies are wide and the rest keep the default cap', async () => {
        storage.setState({ localSettings: { ...storage.getState().localSettings, uiContentWidthMode: 'compact' } });
        const renderProject = (page: 'overview' | 'code' | 'changes' | 'scripts' | 'services' | 'context') => (
            <runtime.Wrapper><ProjectDetailScreen workspaceRefId="wr_1" serverId={runtime.serverId} page={page} /></runtime.Wrapper>
        );
        const screen = await renderScreen(renderProject('overview'));
        const flattenStyle = (style: unknown): Record<string, unknown> => Array.isArray(style)
            ? Object.assign({}, ...style.map(flattenStyle))
            : style && typeof style === 'object' ? style as Record<string, unknown> : {};
        const headerWidth = () => flattenStyle(screen.findHostByTestId('project-shell-header')?.props.style).maxWidth;
        const columnWidth = (component: typeof screen.root) => {
            const column = component.findAll(node => typeof node.type === 'string'
                && flattenStyle(node.props.style).maxWidth !== undefined)[0];
            return flattenStyle(column?.props.style).maxWidth;
        };
        await vi.waitFor(() => expect(screen.findAllByTestId('project-overview').length).toBeGreaterThan(0));
        expect(headerWidth()).toBe(PAGE_COLUMN_MAX_WIDTH_PX.wide);
        expect(columnWidth(screen.findByType(ProjectOverviewWidgets))).toBe(PAGE_COLUMN_MAX_WIDTH_PX.wide);

        await screen.update(renderProject('code'));
        expect(headerWidth()).toBe(PAGE_COLUMN_MAX_WIDTH_PX.wide);
        await vi.waitFor(() => expect(screen.findHostByTestId('workspace-code')).not.toBeNull());
        const codeSurface = screen.findHostByTestId('workspace-code');
        expect(codeSurface ? columnWidth(codeSurface) : undefined).toBe(PAGE_COLUMN_MAX_WIDTH_PX.wide);

        for (const page of ['changes', 'scripts', 'services', 'context'] as const) {
            await screen.update(renderProject(page));
            expect(headerWidth()).toBe(PAGE_COLUMN_MAX_WIDTH_PX.wide);
        }
        // The header is the only wide column left on Context, so a reading-width column is the body's.
        await vi.waitFor(() => expect(screen.root.findAll(node => typeof node.type === 'string'
            && flattenStyle(node.props.style).maxWidth === PAGE_COLUMN_MAX_WIDTH_PX.reading).length).toBeGreaterThan(0));
        expect(screen.findByType(ProjectShellHeaderHost).props.activeRootPath).toBe('/repo');
    });

    it('preserves a dismissed project pane and its restored plugin destination on entry', async () => {
        const destination = { kind: 'plugin' as const, destination: { pluginId: 'acme.review', localId: 'project-review' } };
        const screen = await renderScreen(<runtime.Wrapper />);
        await act(async () => {
            runtime.pane.selectRightDestination(destination);
            runtime.pane.closeRight();
        });
        await screen.update(<runtime.Wrapper><ProjectDetailScreen workspaceRefId="wr_1"
            serverId={runtime.serverId} page="context" /></runtime.Wrapper>);
        expect(runtime.pane.scopeState?.right.isOpen).toBe(false);
        expect(runtime.pane.scopeState?.right.selectedDestination).toEqual(destination);
    });

    it('keeps the main panel, header and right panel in sync when the active worktree changes', async () => {
        const screen = await mount();
        expect(rootPath(screen)).toBe('/repo');
        const settingsWrite = vi.spyOn(storage.getState(), 'applyLocalSettings');
        try {
            await act(async () => screen.findByType(ProjectRightPanel).props.onSelectRootPath('/repo/.worktrees/feature-auth'));
            expect(rootPath(screen)).toBe('/repo/.worktrees/feature-auth');
            expect(projectLastActiveRootPathState.read(selectionKey())).toBe('/repo/.worktrees/feature-auth');
            expect(projectLastActiveWorktreeIdState.read(selectionKey())).toBe('gitwt_feature');
            expect(settingsWrite).not.toHaveBeenCalled();
        } finally { settingsWrite.mockRestore(); }
    });

    it('binds Overview and Open elsewhere to a newly discovered Git worktree selected in Projects', async () => {
        const scope = storage.getState().projectAccountRows!.scope;
        const worktreePath = '/repo-sibling';
        const sibling = { id: 'gitwt_sibling', path: worktreePath, branch: 'feature/sibling', isCurrent: false };
        const prunable = { id: 'gitwt_prunable', path: '/old-checkout', branch: 'old', isCurrent: false, isPrunable: true };
        const scm = { ...snapshot, repo: { ...snapshot.repo, worktrees: [worktrees[0], sibling, prunable] } };
        daemon.mockImplementation(async ({ method, payload }: { method: string; payload?: { cwd?: string } }) =>
            method === RPC_METHODS.SCM_STATUS_SNAPSHOT ? { success: true, snapshot: {
                ...scm, branch: { ...scm.branch, head: payload?.cwd === worktreePath ? sibling.branch : 'main' },
            } } : { success: false, errorCode: 'FEATURE_UNSUPPORTED' });
        storage.getState().updateWorkspaceScmSnapshot({ serverId: runtime.serverId, machineId: 'machine-1', rootPath: '/repo' }, scm);
        projectRows = createPlainProjectAccountRowListFixture({ workspaceRefs: [workspaceRef] });
        const oldCheckouts = storage.getState().projectAccountRows?.workspaceRefs ?? [];
        storage.getState().applyProjectAccountRowsForScope(scope, createProjectAccountRowsFixture(scope, { workspaceRefs: [workspaceRef] }), 'census', {
            refreshSucceeded: true,
            absentPhysicalKeys: oldCheckouts.filter(ref => ref.id !== workspaceRef.id).map(ref =>
                buildProjectAccountRowPhysicalKeyV1({ kind: 'workspace-ref', serverId: ref.serverId, id: ref.id })),
        });
        expect(storage.getState().projectAccountRows?.workspaceRefs).toEqual([workspaceRef]);

        const pathname = '/projects/wr_1/overview';
        const destination = (worktreeId?: string) => <runtime.Wrapper>
            <DestinationInstanceHost tabId="project" ref={{ kind: 'project', params: {
                workspaceRefId: workspaceRef.id, serverId: runtime.serverId, ...(worktreeId ? { worktreeId } : {}),
            } }} pathname={pathname} visible focused stackOwned navigation={nativeRouter}>
                <ProjectDestinationBody />
            </DestinationInstanceHost>
        </runtime.Wrapper>;
        initializeWorkspaceNavigation(`${pathname}?serverId=${runtime.serverId}`);
        const screen = await renderScreen(destination());
        const chip = () => screen.findAllByType(ProjectCheckoutChip)
            .find(node => node.props.testID === 'project-shell-header.checkout')!.props.checkout;
        expect.soft(chip().choices.map((item: { subtitle?: string }) => item.subtitle)).not.toContain(prunable.path);
        const choice = chip().choices.find((item: { subtitle?: string }) => item.subtitle === worktreePath);
        expect(choice).toBeDefined();
        await act(async () => chip().onSelect(choice!.id));
        const href = commitWorkspaceUrl.mock.lastCall?.[0];
        expect(href).toBeDefined();
        const selectedRoute = new URL(href!, 'https://app.test');
        expect(selectedRoute.pathname).toBe(pathname);
        expect(selectedRoute.searchParams.get('worktreeId')).toBe(sibling.id);
        await screen.update(destination(selectedRoute.searchParams.get('worktreeId')!));
        await vi.waitFor(() => expect(screen.findByType(ProjectCockpitShell).props.activeRootPath).toBe(worktreePath));
        const acceptedCheckout = storage.getState().projectAccountRows?.workspaceRefs.find(ref => ref.rootPath === worktreePath);
        expect.soft(acceptedCheckout).toMatchObject({ projectKey: workspaceRef.projectKey ?? workspaceRef.id });
        expect.soft(projectRows.rows).toContainEqual(expect.objectContaining({ key: expect.objectContaining({ id: acceptedCheckout?.id }) }));
        expect.soft(screen.findAllByType(WidgetArea).map(area => area.props.context.projectContext?.providedContext.checkout[0]))
            .toContainEqual(expect.objectContaining({ rootPath: worktreePath }));

        vi.mocked(Modal.show).mockClear();
        await act(async () => chip().onSelect(chip().choices.find((item: { category?: string }) => item.category === 'open')!.id));
        await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledWith(expect.objectContaining({
            chrome: expect.objectContaining({ testID: 'projects.open.dialog' }),
        })));
        const modal = vi.mocked(Modal.show).mock.lastCall?.[0];
        const draftId = String(typeof modal === 'object' && 'props' in modal ? (modal.props as { routeParams: { draftId: string } }).routeParams.draftId : '');
        const draft = getSessionDraftSnapshot(scope, { kind: 'projectOpen', draftId });
        expect(draft).toMatchObject({ document: { selection: { value: {
            source: { kind: 'workspace', workspaceId: acceptedCheckout?.id, checkout: { rootPath: worktreePath, workspaceId: acceptedCheckout?.id } },
        } } } });
        await screen.unmount();
    });

    it.each([true, false])('opens New Session at the selected checkout (saved: %s)', async (saved) => {
        if (!saved) {
            const scope = storage.getState().projectAccountRows!.scope;
            storage.getState().applyProjectAccountRowsForScope(scope, createProjectAccountRowsFixture(scope, { workspaceRefs: [workspaceRef] }), 'census', {
                refreshSucceeded: true,
                absentPhysicalKeys: worktrees.slice(1).map(tree =>
                    buildProjectAccountRowPhysicalKeyV1({ kind: 'workspace-ref', serverId: runtime.serverId, id: tree.id })),
            });
            expect(storage.getState().projectAccountRows?.workspaceRefs).toEqual([workspaceRef]);
        }
        const worktreePath = worktrees[1].path;
        const screen = await mount({ activeRootPath: worktreePath });
        expect(rootPath(screen)).toBe(worktreePath);
        const navigate = vi.spyOn(nativeRouter, 'push');
        onTestFinished(() => { navigate.mockRestore(); });

        await screen.pressByTestIdAsync('project-shell-header.newSession');
        await vi.waitFor(() => expect(navigate).toHaveBeenLastCalledWith({
            pathname: '/new',
            params: expect.objectContaining({ draftId: expect.any(String), draftServerId: runtime.serverId, draftAccountId: 'account-a' }),
        }));
        const route = navigate.mock.lastCall?.[0];
        const draftId = typeof route === 'object' && typeof route.params?.draftId === 'string' ? route.params.draftId : '';
        const draft = readNewSessionDraftFromRepository({ scope: { serverId: runtime.serverId, accountId: 'account-a' }, draftId });
        expect(draft).toMatchObject({ selectedPath: worktreePath, selectedMachineId: workspaceRef.machineId, targetServerId: runtime.serverId });
        if (saved) {
            expect(draft?.authoringOrigin).toMatchObject({ kind: 'project', workspace: { rootPath: worktreePath } });
        } else {
            expect(draft?.authoringOrigin).toBeUndefined();
        }
        await screen.unmount();
    });

    it.each([1440, 390])('uses the addressed Home’s checkout menu at viewport %i despite colliding ids', async width => {
        onTestFinished(() => otherHome.reset());
        const otherProfileId = await otherHome.addHome({ name: 'Other Home', serverUrl: otherHomeUrl,
            serverIdentityId: 'srv_other_project_home', accountId: 'account-b', active: false });
        const otherServerId = resolveServerProfileScopeIdForIdentifier(otherProfileId);
        const other = { ...workspaceRef, serverId: otherServerId, rootPath: '/other', projectKey: 'other-project' };
        const sibling = { ...other, id: 'gitwt_feature', machineId: 'other-machine',
            rootPath: '/other/sibling', label: 'Other Home sibling' };
        otherHome.answer(otherProfileId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, {
            body: createPlainProjectAccountRowListFixture({ workspaceRefs: [other, sibling] }),
        });

        const siblingMachine = createMachineFixture({ id: sibling.machineId, activeAt: Date.now(),
            metadata: { ...createMachineFixture().metadata!, host: 'addressed-machine' } });
        storage.getState().applyMachines([siblingMachine], true, { sourceServerId: otherServerId, sourceAccountId: 'account-b' });
        const addressedSnapshot = {
            ...snapshot, repo: { ...snapshot.repo, rootPath: other.rootPath, worktrees: [] },
            branch: { ...snapshot.branch, head: 'addressed-branch' },
        };
        daemon.mockImplementation(async ({ method, payload }: { method: string; payload?: { cwd?: string } }) =>
            method === RPC_METHODS.SCM_STATUS_SNAPSHOT
                ? { success: true, snapshot: payload?.cwd === other.rootPath ? addressedSnapshot : snapshot }
                : { success: false, errorCode: 'FEATURE_UNSUPPORTED' });
        storage.getState().updateWorkspaceScmSnapshot({
            serverId: otherServerId, machineId: 'machine-1', rootPath: other.rootPath,
        }, addressedSnapshot);

        viewport.width = width;
        const renderProject = (serverId: string) => <runtime.Wrapper><ProjectDetailScreen workspaceRefId="wr_1"
            serverId={serverId} page="context" isFocused /></runtime.Wrapper>;
        const screen = await renderScreen(renderProject(runtime.serverId));
        await vi.waitFor(() => expect(screen.findByType(ProjectCockpitShell).props.activeRootPath).toBe(workspaceRef.rootPath));
        setPreferences(sibling.rootPath, sibling.id);
        await screen.update(renderProject(otherServerId));
        await vi.waitFor(() => expect(screen.findByType(ProjectCockpitShell).props.activeRootPath).toBe(other.rootPath));
        const checkout = screen.findByType(ProjectCheckoutChip).props.checkout;
        expect.soft(checkout.choices).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: `ref:${sibling.id}`, title: sibling.label,
                subtitle: expect.stringContaining('addressed-machine') }),
        ]));
        expect.soft(readPresentationNotice()).toBeNull();

        vi.mocked(Modal.show).mockClear();
        const push = vi.spyOn(nativeRouter, 'push');
        onTestFinished(() => { push.mockRestore(); });
        await act(async () => checkout.onSelect(checkout.choices.find((item: { category?: string }) => item.category === 'open')!.id));
        let draftId: string;
        if (width === 390) {
            await vi.waitFor(() => expect(push).toHaveBeenLastCalledWith({
                pathname: '/projects/open', params: { draftId: expect.any(String), serverId: otherServerId },
            }));
            const route = push.mock.lastCall?.[0];
            draftId = typeof route === 'object' ? String(route.params?.draftId) : '';
        } else {
            await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledWith(expect.objectContaining({
                chrome: expect.objectContaining({ testID: 'projects.open.dialog' }),
            })));
            const modal = vi.mocked(Modal.show).mock.lastCall?.[0];
            draftId = String(typeof modal === 'object' && 'props' in modal ? (modal.props as { routeParams: { draftId: string } }).routeParams.draftId : '');
        }
        expect(getSessionDraftSnapshot({ serverId: otherServerId, accountId: 'account-b' }, { kind: 'projectOpen', draftId }))
            .toMatchObject({ document: { selection: { value: { serverId: otherServerId, ref: 'addressed-branch',
                source: { kind: 'workspace', workspaceId: other.id, checkout: { serverId: otherServerId, rootPath: other.rootPath } },
            } } } });
        expect(storage.getState().profileScope?.serverId).toBe(runtime.serverId);
        await screen.unmount();
    });

    it('uses the addressed checkout in Scripts page and rail and refuses an unresolved worktree', async () => {
        onTestFinished(() => otherHome.reset());
        const profileId = await otherHome.addHome({ name: 'Other Home', serverUrl: otherHomeUrl,
            serverIdentityId: 'srv_other_project_home', accountId: 'account-b', active: false });
        const serverId = resolveServerProfileScopeIdForIdentifier(profileId);
        const checkout = { ...workspaceRef, serverId, rootPath: '/other/scripts', projectKey: 'other-project' };
        const unlistedWorktree = { id: 'gitwt_unlisted', path: '/other/scripts-unlisted', branch: 'unlisted', isCurrent: false };
        const addressedSnapshot = { ...snapshot, repo: { ...snapshot.repo, rootPath: checkout.rootPath,
            worktrees: [{ ...worktrees[0], path: checkout.rootPath }, unlistedWorktree] } };
        daemon.mockImplementation(async ({ method, payload }: { method: string; payload?: { cwd?: string } }) =>
            method === RPC_METHODS.SCM_STATUS_SNAPSHOT
                ? { success: true, snapshot: payload?.cwd === checkout.rootPath ? addressedSnapshot : snapshot }
                : { success: false, errorCode: 'FEATURE_UNSUPPORTED' });
        storage.getState().updateWorkspaceScmSnapshot({
            serverId, machineId: 'machine-1', rootPath: checkout.rootPath,
        }, addressedSnapshot);
        otherHome.answer(profileId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, {
            body: createPlainProjectAccountRowListFixture({ workspaceRefs: [checkout] }),
        });

        const scopeId = buildProjectPaneScopeId(checkout.id, serverId);
        let openRight: ReturnType<typeof useAppPaneScope>['openRight'];
        function RailProbe() {
            openRight = useAppPaneScope(scopeId, () => null).openRight;
            return null;
        }
        const renderProject = (activeRootPath: string) => <runtime.Wrapper>
            <RailProbe />
            <ProjectDetailScreen workspaceRefId={checkout.id} serverId={serverId} page="scripts"
                activeRootPath={activeRootPath} />
        </runtime.Wrapper>;
        const screen = await renderScreen(renderProject(checkout.rootPath));
        try {
            await act(async () => openRight({ tabId: 'scripts' }));
            await vi.waitFor(() => {
                const scripts = screen.findAllByType(ProjectScriptsBody).map(node => node.props);
                expect(scripts).toEqual(expect.arrayContaining([
                    expect.objectContaining({ workspace: expect.objectContaining({ serverId, rootPath: checkout.rootPath }),
                        testID: 'project-scripts-screen' }),
                    expect.objectContaining({ workspace: expect.objectContaining({ serverId, rootPath: checkout.rootPath }),
                        testID: 'project-rightpanel-scripts' }),
                ]));
            });
            await screen.update(renderProject(unlistedWorktree.path));
            await vi.waitFor(() => {
                expect(screen.findByType(ProjectCockpitShell).props.activeRootPath).toBe(unlistedWorktree.path);
                expect(screen.findAllByType(ProjectScriptsBody)).toHaveLength(0);
                expect(screen.findAllByType(ServerFolderUnavailableState).filter(node => node.props.addressUnknown)).toHaveLength(2);
            });
        } finally { await screen.unmount(); }
    });

    it('prefers the persisted active worktree path when the screen is uncontrolled', async () => {
        setPreferences('/repo/.worktrees/feature-persisted', 'gitwt_persisted');
        expect(rootPath(await mount())).toBe('/repo/.worktrees/feature-persisted');
    });

    it('falls back to the base project root when a persisted worktree path no longer exists', async () => {
        setPreferences('/repo/.worktrees/deleted-worktree', 'gitwt_deleted');
        const screen = await mount();
        expect(rootPath(screen)).toBe('/repo');
        expect(readPresentationNotice()).toMatchObject({ severity: 'warning', message: 'projects.detail.missingWorktreeRecovered' });
        expect(projectLastActiveRootPathState.readAll()).toEqual({
            wr_1: '/repo/.worktrees/deleted-worktree', [selectionKey()]: '/repo',
        });
    });

    it('replaces the deleted checkout in the Project destination URL after discovery', async () => {
        initializeWorkspaceNavigation(`/projects/wr_1/context?serverId=${runtime.serverId}&worktreeId=gitwt_deleted`);
        commitWorkspaceUrl.mockClear();
        const screen = await renderScreen(<runtime.Wrapper>
            <DestinationInstanceHost tabId="project" ref={{ kind: 'project', params: {
                workspaceRefId: workspaceRef.id, serverId: runtime.serverId, worktreeId: 'gitwt_deleted',
            } }} pathname="/projects/wr_1/context" visible focused stackOwned navigation={nativeRouter}>
                <ProjectDestinationBody />
            </DestinationInstanceHost>
        </runtime.Wrapper>);
        expect(screen.findByType(ProjectCockpitShell).props.activeRootPath).toBe('/repo');
        expect(readPresentationNotice()).toMatchObject({ severity: 'warning', message: 'projects.detail.missingWorktreeRecovered' });
        await vi.waitFor(() => {
            const href = commitWorkspaceUrl.mock.lastCall?.[0];
            expect(href).toBeDefined();
            const repaired = new URL(href!, 'http://localhost');
            expect(repaired.pathname).toBe('/projects/wr_1/context');
            expect(repaired.searchParams.get('worktreeId')).toBe('@root');
        });
    });

    it('dismisses the worktree recovery notice after the controlled route switches to the repaired checkout', async () => {
        const onSelectRootPath = vi.fn();
        const projectWithShellNotice = (activeRootPath: string) => <runtime.Wrapper>
            <PresentationNoticeHost />
            <ProjectDetailScreen workspaceRefId="wr_1" activeRootPath={activeRootPath} onSelectRootPath={onSelectRootPath} />
        </runtime.Wrapper>;
        const screen = await renderScreen(projectWithShellNotice('/repo'));
        const updateCheckout = (activeRootPath: string) => screen.update(projectWithShellNotice(activeRootPath));
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            await updateCheckout('/repo/.worktrees/deleted-worktree');
            expect(onSelectRootPath).toHaveBeenCalledWith('/repo');
            expect(screen.findByTestId('current-session-presentation-notice')).not.toBeNull();
            await updateCheckout('/repo');
            expect(screen.findByTestId('current-session-presentation-notice')).not.toBeNull();
            await act(async () => { vi.runOnlyPendingTimers(); });
            expect(screen.findByTestId('current-session-presentation-notice')).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it('repairs a controlled invalid worktree path through onSelectRootPath so route-backed screens recover', async () => {
        const onSelectRootPath = vi.fn();
        const screen = await mount({ activeRootPath: '/repo/.worktrees/deleted-worktree', onSelectRootPath });
        expect(rootPath(screen)).toBe('/repo');
        expect(onSelectRootPath).toHaveBeenCalledWith('/repo');
    });

    it('does not repair or persist route-backed worktree state while unfocused', async () => {
        const onSelectRootPath = vi.fn();
        await mount({ activeRootPath: '/repo/.worktrees/deleted-worktree', isFocused: false, onSelectRootPath });
        expect(onSelectRootPath).not.toHaveBeenCalled();
        expect(projectLastActiveRootPathState.readAll()).toEqual({});
    });

    it('adopts a persisted active worktree path when device state hydrates after mount', async () => {
        const screen = await mount();
        expect(rootPath(screen)).toBe('/repo');
        await act(async () => setPreferences('/repo/.worktrees/feature-hydrated', 'gitwt_hydrated'));
        expect(rootPath(screen)).toBe('/repo/.worktrees/feature-hydrated');
    });

    it('keeps the main repository selected when the user explicitly switches back from a worktree', async () => {
        setPreferences('/repo/.worktrees/feature-persisted', 'gitwt_persisted');
        const screen = await mount();
        expect(rootPath(screen)).toBe('/repo/.worktrees/feature-persisted');
        await act(async () => screen.findByType(ProjectRightPanel).props.onSelectRootPath('/repo'));
        expect(rootPath(screen)).toBe('/repo');
        expect(projectLastActiveRootPathState.readAll()).toEqual({
            wr_1: '/repo/.worktrees/feature-persisted', [selectionKey()]: '/repo',
        });
        expect(projectLastActiveWorktreeIdState.readAll()).toEqual({
            wr_1: 'gitwt_persisted', [selectionKey()]: '@root',
        });
    });

    // The File page's kept key row and a selection's Ask bar report to this seat so they stack instead of overlapping
    // (as on the Session cockpit); a page the Project hosts without it would let the Ask bar cover the key row.
    it('seats the page and its details companion under one bottom-bar seat so the Ask bar clears the Edit key row', async () => {
        const screen = await mount({ page: 'code' });
        await act(async () => runtime.pane.openDetailsTab({ key: 'file:a', kind: 'file', title: 'a', resource: { kind: 'file', path: 'a' } }));
        const ancestors: unknown[] = [];
        for (let node = screen.findByType(ProjectCockpitShell).parent; node; node = node.parent) ancestors.push(node.type);
        expect(ancestors).toContain(PageBottomBarSeatProvider);
    });

    // Plan 12 §§2/4 replaced the three-segment forceOverviewMode owner with route-owned pages.
    // Details is now a companion; opening it must not silently choose a different primary page.
    it('renders the explicit Overview page on desktop', async () => {
        const screen = await mount({ page: 'overview' });
        expect(screen.findByType(ProjectCockpitShell).props.surface).toBe('overview');
        expect(screen.findByType(ProjectOverviewWidgets).props.activeRootPath).toBe('/repo');
    });

    it('keeps an explicit Overview visible when it is opened while details already exist', async () => {
        const screen = await renderScreen(<runtime.Wrapper />);
        await act(async () => runtime.pane.openDetailsTab({ key: 'file:a', kind: 'file', title: 'a', resource: { kind: 'file', path: 'a' } }));
        await screen.update(<runtime.Wrapper><ProjectDetailScreen workspaceRefId="wr_1"
            serverId={runtime.serverId} page="overview" /></runtime.Wrapper>);
        expect(screen.findByType(ProjectCockpitShell).props.surface).toBe('overview');
        expect(screen.findByType(ProjectOverviewWidgets).props.activeRootPath).toBe('/repo');
    });

    // Lane 12 Fork C ruling 23:16Z: "Available on" (Machines with a checkout, Add machine) is reachable from the Project.
    it('opens the Project\'s Available on details from its own menu, in the details pane', async () => {
        const { ProjectShellHeaderHost } = await import('./shell/ProjectShellHeaderHost');
        const screen = await mount({ page: 'overview' });
        const action = (screen.findByType(ProjectShellHeaderHost).props.menuActions as { id: string; onSelect: () => void }[])
            .find((candidate) => candidate.id === 'availableOn');
        expect(action, 'the Project menu offers Available on').toBeDefined();
        await act(async () => action!.onSelect());
        expect(runtime.pane.scopeState?.details.isOpen).toBe(true);
        expect(runtime.pane.scopeState?.details.tabs.map((tab) => tab.kind)).toContain('workspaceInfo');
        // The page under it stays the route's own Overview.
        expect(screen.findByType(ProjectCockpitShell).props.surface).toBe('overview');
    });

    it.each([1440, 390])('lets an agent open Available on at viewport %i and retires the command with the Project', async (width) => {
        viewport.width = width;
        const { CurrentUiContextSnapshotV1Schema } = await import('@happier-dev/protocol/plugins/ui/currentUiContext');
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: runtime.serverId, expectedAccountId: 'account-a' };
        const tree = (showProject: boolean) => <runtime.Wrapper><MainAppTabStateProvider>
            <CurrentUiContextProvider><CurrentUiContextActionHost />
                <PluginSurfaceFocusEligibilityProvider active currentUiContextActive>
                    {showProject ? <ProjectDetailScreen workspaceRefId="wr_1" serverId={runtime.serverId} page="overview" isFocused /> : null}
                </PluginSurfaceFocusEligibilityProvider>
            </CurrentUiContextProvider>
        </MainAppTabStateProvider></runtime.Wrapper>;
        const screen = await renderScreen(tree(true));
        try {
            const executor = createDefaultActionExecutor();
            const result = await executor.execute('ui.current_context.read', {}, context);
            expect(result.ok).toBe(true);
            if (!result.ok) throw new Error(result.errorCode);
            const command = CurrentUiContextSnapshotV1Schema.parse(result.result).commands
                .find(candidate => candidate.title === 'workspaceSync.availableOn');
            expect(command, 'the Project menu operation is discoverable through the current UI Action').toBeDefined();
            if (!command) throw new Error('Available on command is missing');
            await act(async () => {
                expect(await executor.execute('ui.current_context.command.invoke', { commandId: command.id }, context))
                    .toMatchObject({ ok: true });
            });
            expect(runtime.pane.scopeState?.details.isOpen).toBe(true);
            expect(runtime.pane.scopeState?.details.tabs.map(tab => tab.kind)).toContain('workspaceInfo');
            expect(screen.findByType(ProjectCockpitShell).props.surface).toBe('overview');
            await screen.update(tree(false));
            expect(await executor.execute('ui.current_context.command.invoke', { commandId: command.id }, context))
                .toMatchObject({ ok: false });
        } finally {
            await screen.unmount();
        }
    });

    it('retains the route-owned Overview and checkout when a details companion opens', async () => {
        const screen = await mount({ page: 'overview' });
        await act(async () => runtime.pane.openDetailsTab({ key: 'file:a', kind: 'file', title: 'a', resource: { kind: 'file', path: 'a' } }));
        expect(screen.findByType(ProjectCockpitShell).props.surface).toBe('overview');
        expect(screen.findByType(ProjectOverviewWidgets).props.activeRootPath).toBe('/repo');
        expect(runtime.pane.scopeState?.details.isOpen).toBe(true);
    });

    it('loads the opened Project target computer through read-batch without waiting for a stalled full machine list', async () => {
        const machineRow = createPlainMachineRowFixture({
            id: 'machine-1',
            accountId: 'account-a',
            machine: createMachineFixture({ id: 'machine-1', active: true, activeAt: Date.now(), presenceProtocolVersion: 1 }),
        });
        const holdFullList = createDeferred<void>();
        const readBatchRequests: string[][] = [];
        machineHttpObserver = async (path, init) => {
            if (path === '/v1/machines') {
                await holdFullList.promise;
                return Response.json([machineRow]);
            }
            if (path === '/v1/machines/read-batch') {
                const body = JSON.parse(String(init?.body ?? '{}')) as { machineIds?: string[] };
                readBatchRequests.push(Array.isArray(body.machineIds) ? body.machineIds : []);
                return createMachineReadBatchResponseFixture(body, id => (id === machineRow.id ? machineRow : null));
            }
            return null;
        };
        storage.setState({ machines: {}, machineListByServerId: {}, machineRecordsByServerId: {}, machineListStatusByServerId: {} });
        const screen = await renderScreen(<runtime.Wrapper><ProjectDetailScreen workspaceRefId="wr_1"
            serverId={runtime.serverId} page="overview" isFocused /></runtime.Wrapper>);
        try {
            await vi.waitFor(() => {
                expect(readBatchRequests).toEqual([['machine-1']]);
                expect(storage.getState().machines['machine-1']?.id).toBe('machine-1');
            });
            expect(storage.getState().machineListStatusByServerId[runtime.serverId]).not.toBe('idle');
        } finally {
            holdFullList.resolve();
            machineHttpObserver = undefined;
            await screen.unmount();
        }
    });
});
