import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDeferred, createMachineFixture, renderHook, renderScreen, standardCleanup, withPopoverWebGlobals } from '@/dev/testkit';
import { ScmWorkingSnapshotSchema, createScmCapabilities } from '@happier-dev/protocol/scm';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { DaemonFilesystemListDirectoryRequestSchema, DaemonFilesystemListDirectoryResponseSchema, DaemonFilesystemListRootsResponseSchema } from '@happier-dev/protocol/machines/fileBrowser';
import { createAnsweredMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { MachinePathBrowserView } from '@/components/ui/pathBrowser/MachinePathBrowserModal';
import { PathSelectionList } from '@/components/ui/pathPicker/PathSelectionList';
import { getPathBrowserRowTestId } from '@/components/ui/pathBrowser/pathBrowserTestIds';
import { NewSessionMachineSelectionContent } from '@/components/sessions/new/components/NewSessionMachineSelectionContent';
import { AgentInputSelectionListPopover } from '@/components/sessions/agentInput/components/AgentInputSelectionListPopover';
import { createWorkflowActionHttpTransport } from '@/dev/testkit/fixtures/workflowActionHttpTransport';
import { createMachinePoolPrivateViewFixture, createMachinePoolViewFixture } from '@/dev/testkit/fixtures/machinePoolFixtures';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { AUTHORING_MEMORY_ROUTE_V1, AuthoringMemoryListResponseV1Schema } from '@happier-dev/protocol/account/authoringMemory';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { recordMachineRequestSucceeded } from '@/sync/domains/machines/reachability/machineReachability';
import type { SelectionListStep } from '@/components/ui/selectionList';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { authoringMemoryDefaults } from '@/sync/store/domains/authoringMemory';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { FILESYSTEM_BROWSER_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { CLOUD_COMPUTER_OFFER_PATH_V1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createServedHomeAccountToken } from '@/dev/testkit/harness/actionHomesHttpHarness';

/**
 * The Workflow "Where" row consumes New Session's project/checkout owners.
 *
 * HTTP, native RPC, recycler and Radix are the boundaries. The modal host,
 * Machine/checkout pickers, SCM cache and mapper, folder-dialog promise and
 * Workflow project adapter all run for real.
 */

const machineRpc = vi.hoisted(() => vi.fn());
let restorePopoverGlobals: (() => void) | undefined;
let account: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// The socket is the native Machine RPC boundary; scoped routing, guards,
// currentness, parsers and caches all run through their real owners.
installDisconnectedServerSocketBoundary((socket) => {
    configureConnectedServerSocketBoundary(socket);
    socket.timeout = vi.fn<typeof socket.timeout>(() => socket);
    socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event, raw: unknown) => {
        if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
        if (!raw || typeof raw !== 'object' || !('method' in raw) || typeof raw.method !== 'string' || !('params' in raw)) {
            throw new Error('Malformed native Machine RPC');
        }
        return { ok: true, result: await machineRpc({ method: raw.method.slice(raw.method.indexOf(':') + 1), payload: raw.params }) };
    });
});
vi.mock('@/utils/web/radixCjs', async () =>
    (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});
vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return createReactNavigationNativeMock();
});
vi.mock('@legendapp/list/react-native', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/legendList')).createCapturingLegendListMock({
        original: await importOriginal<Record<string, unknown>>(), renderItems: true,
    }).module);
const { ModalProvider } = await import('@/modal/ModalProvider');
// Collect the real placement and lazy Action graphs before a test's execution deadline.
const { WorkflowProjectTargetControl } = await import('./WorkflowProjectTargetControl');
await import('@/sync/ops/actions/defaultActionExecutor');
function ModalHost({ children }: React.PropsWithChildren) {
    return <ModalProvider>{children}</ModalProvider>;
}

const MACHINES = [
    createMachineFixture({ id: 'machine-1', metadata: { ...createMachineFixture().metadata!, displayName: 'Mac Studio', homeDir: '/Users/me', platform: 'darwin' } }),
    createMachineFixture({ id: 'machine-2', metadata: { ...createMachineFixture().metadata!, displayName: 'Linux box', homeDir: '/home/me', platform: 'linux' } }),
];
const HOME_ID = 'srv_workflow_where';
const RECENT_MACHINE_PATHS = [{ machineId: 'machine-2', path: '/home/me/service' }];
const browserReadRequests: Array<Readonly<{ actionId: string; requestId?: string; surface: string; authority: string }>> = [];
const cloneSourceRequests: unknown[] = [];
const presetRows: unknown[] = [];
const poolRows: ReturnType<typeof createMachinePoolPrivateViewFixture>[] = [];
let cloudOffer: unknown = null;

/** A saved cloud preset, managed by the Home unless a computer is named. */
function cloudPreset(controller?: Parameters<typeof createPlainManagedMachinePresetFixture>[0]['controller']) {
    return createPlainManagedMachinePresetFixture({ id: 'cloud', homeId: HOME_ID, revision: 1, name: 'Cloud box',
        owner: { kind: 'account', accountId: 'account-a' }, ...(controller ? { controller } : {}),
        launch: { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, name: 'Cloud box', choices: { templateId: 'base' } } });
}

function repoSnapshot() {
    return ScmWorkingSnapshotSchema.parse({
        projectKey: 'machine-1:/repo/payments',
        fetchedAt: 1,
        repo: {
            isRepo: true,
            rootPath: '/repo/payments',
            backendId: 'git',
            mode: '.git',
            worktrees: [
                { path: '/repo/payments', branch: 'main', isCurrent: true, isMain: true },
                { path: '/repo/payments-feature-auth', branch: 'feature/auth', isCurrent: false },
            ],
        },
        branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
        stashCount: 0,
        hasConflicts: false,
        entries: [],
        capabilities: createScmCapabilities({ readStatus: true }),
        totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0, includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 },
    });
}

function workspaceRef(id: string, rootPath: string, serverId = HOME_ID) {
    return { id, machineId: 'machine-1', serverId, rootPath, createdAtMs: 1 };
}

beforeEach(async () => {
    restorePopoverGlobals = withPopoverWebGlobals();
    browserReadRequests.length = 0;
    cloneSourceRequests.length = 0;
    presetRows.length = 0;
    poolRows.length = 0;
    cloudOffer = null;
    const { clearCachedMachineFileBrowserRoots, clearCachedMachineFileBrowserEntries } = await import('@/sync/domains/input/machineFileBrowser');
    for (const machine of MACHINES) {
        clearCachedMachineFileBrowserRoots({ machineId: machine.id });
        clearCachedMachineFileBrowserEntries({ machineId: machine.id });
    }
    machineRpc.mockReset();
    machineRpc.mockImplementation(async ({ method, payload }: { method: string; payload: unknown }) => {
        if (method === RPC_METHODS.SCM_WORKTREES_ENRICHMENT) return { success: true, entries: [] };
        if (method === RPC_METHODS.DAEMON_FILESYSTEM_LIST_ROOTS) return DaemonFilesystemListRootsResponseSchema.parse({
            ok: true, roots: [{ id: 'root', label: 'Root', path: '/' }],
        });
        if (method === RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY) {
            const request = DaemonFilesystemListDirectoryRequestSchema.parse(payload);
            return DaemonFilesystemListDirectoryResponseSchema.parse({ ok: true, path: request.path, truncated: false,
                entries: request.path === '/' ? [{ name: 'Users', path: '/Users', type: 'directory' }, { name: 'repo', path: '/repo', type: 'directory' }]
                    : request.path === '/Users' ? [{ name: 'me', path: '/Users/me', type: 'directory' }]
                    : request.path === '/Users/me' ? [{ name: 'unbound', path: '/Users/me/unbound', type: 'directory' }]
                    : request.path === '/repo' ? [{ name: 'payments', path: '/repo/payments', type: 'directory' },
                        { name: 'payments-feature-auth', path: '/repo/payments-feature-auth', type: 'directory' }]
                    : [],
            });
        }
        if (method === RPC_METHODS.SCM_STATUS_SNAPSHOT) return { success: true, snapshot: repoSnapshot() };
        throw new Error(`Unexpected native Machine RPC: ${method}`);
    });
    const transport = createWorkflowActionHttpTransport({ fixtureResponse: async () => ({ ok: true, result: { definitions: [] } }), accountId: () => 'account-a' });
    const readActions = await Promise.all(Object.values(FILESYSTEM_BROWSER_ACTION_IDS_V1).map(actionId =>
        createExternalActionAccountHttpBoundary({ serverUrl: 'https://workflow-where.test', serverIdentityId: HOME_ID,
            accountId: 'account-a', machineId: 'machine-1', actionId, tokenEpoch: 0,
            execute: async (input, context) => {
                browserReadRequests.push({ actionId, requestId: context.requestId,
                    surface: context.invocation.surface, authority: context.invocation.authority });
                const method = actionId === FILESYSTEM_BROWSER_ACTION_IDS_V1.listRoots ? RPC_METHODS.DAEMON_FILESYSTEM_LIST_ROOTS
                    : actionId === FILESYSTEM_BROWSER_ACTION_IDS_V1.browseDirectory ? RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY
                        : RPC_METHODS.DAEMON_WORKSPACE_FILES_LIST;
                return machineRpc({ method, payload: input });
            },
        })));
    const settings = { ...settingsDefaults, actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, actions: {},
        approvalWaivedSurfaces: Object.fromEntries(Object.values(FILESYSTEM_BROWSER_ACTION_IDS_V1).map(id => [id, ['ui', 'agent']])),
    }) };
    const machineRows = MACHINES.map(machine => ({
        ...createPlainMachineRowFixture({ id: machine.id, accountId: 'account-a', machine: { ...machine, activeAt: Date.now() } }),
        ...(machine.id === 'machine-1' ? { installationMlDsa65PublicKey: readActions[0]!.machine.installationMlDsa65PublicKey } : {}),
        metadata: encodePlainMachineStoredContent(machine.metadata),
    }));
    account = await restoreServerAccountForTest({ serverUrl: 'https://workflow-where.test', serverIdentityId: HOME_ID, accountId: 'account-a',
        credentials: { token: createServedHomeAccountToken('account-a', true) }, request: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v2/account/settings' && (init?.method ?? 'GET') === 'GET') return Response.json(
            AccountSettingsV2GetResponseSchema.parse({ content: { t: 'plain', v: settings }, version: 1 }));
        if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return Response.json(createPlainProjectAccountRowListFixture({ workspaceRefs: [
            workspaceRef('ref-main', '/repo/payments', HOME_ID),
            workspaceRef('ref-feature', '/repo/payments-feature-auth', HOME_ID),
        ] }));
        if (path === AUTHORING_MEMORY_ROUTE_V1) return Response.json(AuthoringMemoryListResponseV1Schema.parse({ rows: [
            { key: 'recentMachinePaths', revision: 0, content: { t: 'plain', v: RECENT_MACHINE_PATHS } },
        ] }));
        if (path === '/v1/machines') return Response.json(machineRows);
        if (path === CLOUD_COMPUTER_OFFER_PATH_V1 && cloudOffer) return Response.json(cloudOffer);
        if (path === '/v1/projects/sources/source-app') return Response.json({ ok: true, canManage: false, source: { id: 'source-app', revision: 1,
            name: 'App', owner: { kind: 'team', teamId: 'team-a' }, audience: [], createdByAccountId: 'account-b' } });
        if (path === '/v1/machines/pools/list') return Response.json({ pools: poolRows });
        if (path === '/v1/machines/presets/list') return Response.json({ kind: 'listed', presets: presetRows });
        if (path === '/v1/identity/github-apps/clone-sources/list' && init?.method === 'POST') {
            const body = JSON.parse(String(init.body)) as Readonly<{ kind: string; installationId?: string }>;
            cloneSourceRequests.push(body);
            return Response.json(body.kind === 'installations'
                ? { kind: 'installations', installations: [{ id: 'installation-7', owner: { kind: 'home' },
                    githubOrganizationLogin: 'acme', githubAppSlug: 'happier' }] }
                : { kind: 'repositories', repositories: [{ id: 42, nameWithOwner: 'acme/private', defaultBranch: 'trunk', private: true }],
                    nextPage: null });
        }
        if (path === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body,
            id => machineRows.find(row => row.id === id) ?? null);
        const machine = machineRows.find(row => path === `/v1/machines/${row.id}`);
        if (machine) return Response.json({ machine });
        for (const readAction of readActions) {
            const response = await readAction.handle(new URL(String(url)), init);
            if (response) return response;
        }
        // Keep the restored Account's real profile/bootstrap contracts intact;
        // the canonical HTTP fixture owns all otherwise empty Account domains.
        return transport.fetch(url, init);
    } });
    const scope = { serverId: HOME_ID, accountId: 'account-a' };
    // Hydrate through Sync so the plain Machine content mode is available to
    // active RPC as well as scoped RPC; a display fixture has no storage-mode authority.
    await (await import('@/sync/sync')).sync.refreshMachines();
    // Display the full rows admitted by Sync, including their canonical live-presence slices.
    for (let index = 0; index < MACHINES.length; index++) {
        const admitted = storage.getState().machines[MACHINES[index]!.id];
        if (!admitted) throw new Error('Expected admitted Machine fixture');
        MACHINES[index] = admitted;
    }
    for (const machine of MACHINES) {
        machine.activeAt = Date.now();
        recordMachineRequestSucceeded({ ...scope, machineId: machine.id });
    }
    const workspaceRefs = [
            workspaceRef('ref-main', '/repo/payments'),
            workspaceRef('ref-feature', '/repo/payments-feature-auth'),
        ];
    storage.setState({ profileScope: scope,
        projectAccountRows: { scope, status: 'ready', coverage: 'complete', workspaceRefs,
            relationships: [], organizations: [], revisionsByPhysicalKey: {} },
        settings,
        authoringMemory: { ...authoringMemoryDefaults, recentMachinePaths: RECENT_MACHINE_PATHS } });
});

afterEach(async () => {
    await standardCleanup();
    restorePopoverGlobals?.();
    await account?.dispose();
    account = undefined;
});

async function renderControl(props: Readonly<Record<string, unknown>>) {
    return renderScreen(React.createElement(WorkflowProjectTargetControl, {
        machineName: 'Mac Studio',
        machines: MACHINES,
        testIDPrefix: 'workflow-editor',
        ...props,
    } as never), { wrapper: ModalHost });
}

function stepOptions(step: SelectionListStep, sectionId: string) {
    const section = step.sections.find((candidate) => candidate.id === sectionId);
    return section?.kind === 'static' ? section.options : [];
}

describe('workflow project target control', () => {
    it('shows the saved container project folder in the editable and read-only placement', async () => {
        const { t } = await import('@/text');
        const target = { machineId: 'machine-1', directory: { kind: 'devcontainerWorkspace' as const } };
        const label = t('newSession.folder.containerProjectFolder');
        for (const props of [{}, { onChange: vi.fn() }]) {
            const screen = await renderControl({ ...props, target, part: 'folder' });
            expect(screen.getTextContent()).toContain(label);
            await screen.unmount();
        }
    });

    it('says the container project folder of a Dev Container preset in every presentation and in its open picker', async () => {
        const label = t('newSession.folder.containerProjectFolder');
        const target = { machineId: 'machine-1', directory: '~', sessionPlacement: {
            kind: 'preset', homeId: HOME_ID, presetId: 'dev-box', projectFiles: { kind: 'none' } } };
        const conversation = { kind: 'fresh', directory: { kind: 'devcontainerWorkspace' } };
        const renderRow = (_row: string, _label: string, control: React.ReactNode) => control;
        const renderChip = (chip: { field: string; value: string | null }) => React.createElement('Chip', { key: chip.field }, chip.value);
        const presentations = [{ presentation: 'rows', renderRow }, { presentation: 'field' }, { presentation: 'chip' },
            { presentation: 'inline' }, { presentation: 'sentence', renderChip }];
        for (const presentation of presentations) for (const editing of [{}, { onChange: vi.fn() }]) {
            const screen = await renderControl({ ...presentation, ...editing, target, conversation });
            expect(screen.getTextContent(), JSON.stringify([presentation.presentation, Object.keys(editing)])).toContain(label);
            await screen.unmount();
        }
        const onChange = vi.fn();
        const screen = await renderControl({ target, conversation, onChange });
        await screen.pressByTestIdAsync('agent-input-path-chip');
        const { SelectionList } = await import('@/components/ui/selectionList');
        const picker = await vi.waitFor(() => {
            const list = screen.findAllByType(SelectionList).find(node => node.props.testID === 'cloud-code-picker');
            expect(list).toBeDefined();
            return list!;
        });
        expect(picker.props.selectedOptionId).toBe('container-project-folder');
        await screen.pressByTestIdAsync('cloud-code-picker:cloud-code:option:no-folder');
        expect(onChange).toHaveBeenLastCalledWith(target);
        await screen.unmount();
    });

    it.each([false, true])('selects the requester workspace for member placement (shared %s)', async isShared => {
        const memberMachine = createMachineFixture({ ...MACHINES[1], isShared,
            access: { custodian: { accountId: isShared ? 'custodian-account' : 'account-a', displayName: 'Machine owner' },
                role: isShared ? 'use' : 'manage', resourceMode: 'plain', accessState: 'ready' },
            metadata: { ...MACHINES[1]!.metadata!, agentIsolation: { enabled: true, memberProvisioning: 'linuxUsersV1' } } });
        const machines = [MACHINES[0]!, memberMachine];
        storage.getState().applyMachines(machines, true, { sourceServerId: account!.home.id });
        machineRpc.mockImplementation(async ({ method }) => {
            if (method === RPC_METHODS.MACHINES_AGENT_ISOLATION_STATUS) return {
                protection: 'member_separated', status: { kind: 'effective', platform: 'linux' },
                directories: { home: '/member/home', workspace: '/member/workspace' },
            };
            if (method === RPC_METHODS.SCM_WORKTREES_ENRICHMENT) return { success: true, entries: [] };
            if (method === RPC_METHODS.SCM_STATUS_SNAPSHOT) return { success: true, snapshot: repoSnapshot() };
            throw new Error(`Unexpected native Machine RPC: ${method}`);
        });
        const onChange = vi.fn();
        const screen = await renderControl({ machines, target: null, onChange });
        // Machine and folder are New Session's two chips (owner 2026-11-12): the Machine chip opens its picker.
        await screen.pressByTestIdAsync('agent-input-machine-chip');
        await screen.pressByTestIdAsync('workflow-editor-machine-option:machine-2');
        await vi.waitFor(async () => expect(onChange).toHaveBeenCalledWith({ machineId: 'machine-2', directory: '/member/workspace' }));
    });

    it('keeps a selected shared Machine when its requester directory is unavailable', async () => {
        const sharedMachine = createMachineFixture({ ...MACHINES[1], isShared: true,
            access: { custodian: { accountId: 'custodian-account', displayName: 'Machine owner' },
                role: 'use', resourceMode: 'plain', accessState: 'ready' },
            metadata: { ...MACHINES[1]!.metadata!, agentIsolation: { enabled: true, memberProvisioning: 'linuxUsersV1' } } });
        const machines = [MACHINES[0]!, sharedMachine];
        storage.getState().applyMachines(machines, true, { sourceServerId: account!.home.id });
        machineRpc.mockImplementation(async ({ method }) => {
            if (method === RPC_METHODS.MACHINES_AGENT_ISOLATION_STATUS) return null;
            if (method === RPC_METHODS.SCM_WORKTREES_ENRICHMENT) return { success: true, entries: [] };
            if (method === RPC_METHODS.SCM_STATUS_SNAPSHOT) return { success: true, snapshot: repoSnapshot() };
            throw new Error(`Unexpected native Machine RPC: ${method}`);
        });
        const onChange = vi.fn();
        const screen = await renderControl({
            machines,
            target: { machineId: 'machine-1', directory: '/repo/payments', workspaceRefId: 'ref-main' },
            onChange,
        });
        await screen.pressByTestIdAsync('agent-input-machine-chip');
        await screen.pressByTestIdAsync('workflow-editor-machine-option:machine-2');
        await vi.waitFor(() => expect(onChange).toHaveBeenCalledWith({ machineId: 'machine-2', directory: '' }));
    });

    it('names and changes the computer that runs the work while its folder is on another one', async () => {
        const { WorkflowRunComposer } = await import('../run/WorkflowRunComposer');
        const { setWorkflowProjectFilesSource } = await import('@/sync/domains/workflows/workflowProjectTarget');
        type Target = import('@/sync/domains/workflows/workflowProjectTarget').WorkflowAuthoringTarget;
        const serverId = HOME_ID;
        const provisioner = { pluginId: 'example.sandbox', localId: 'local' };
        const [laptop, tower] = MACHINES as [typeof MACHINES[number], typeof MACHINES[number]];
        const studio = createAnsweredMachineFixture({ ...tower, id: 'studio', isShared: true, accessClass: 'full',
            access: { custodian: { accountId: 'nora', displayName: 'Nora' }, role: 'use', resourceMode: 'plain', accessState: 'ready' },
            metadata: { ...tower.metadata!, displayName: 'Nora Studio', isolationPolicyV1: {
                configuredSandboxes: { development: { provisioner, presetId: 'dev-box' }, release: { provisioner, presetId: 'release-box' } },
                workKinds: { sessions: { kind: 'directly' }, botsChannels: { kind: 'directly' }, automationsWorkflows: { kind: 'directly' } },
            } } });
        const machines = [laptop, tower, studio];
        storage.getState().applyMachines(machines, true, { sourceServerId: account!.home.id });
        const source = { target: { serverId, machineId: laptop.id }, directory: '/repo/payments' };
        const started = setWorkflowProjectFilesSource({ machineId: studio.id, directory: '/studio/app',
            sessionPlacement: { kind: 'machine', target: { serverId, machineId: studio.id }, configuredSandbox: {
                kind: 'sandbox', configuredSandboxId: 'development', lifecycle: 'fresh', provisioner, presetId: 'dev-box' } } },
        { id: 'ref-main', serverId, machineId: laptop.id, rootPath: '/repo/payments' });
        let target: Target = started;
        let change: (next: Target) => void = () => {};
        function Start() {
            const [project, setProject] = React.useState<Target>(started);
            target = project;
            change = setProject;
            return <WorkflowRunComposer inputs={[]} values={{}} onChangeValues={() => {}} onRun={() => {}} onCancel={() => {}}
                machineId={project.machineId} startPlacement={{ target: project, onChange: setProject, machines,
                    machineName: machines.find(machine => machine.id === project.machineId)?.metadata?.displayName ?? null,
                    testID: 'where', testIDPrefix: 'where' }} />;
        }
        const screen = await renderScreen(<Start />, { wrapper: ModalHost });
        const shows = (words: string) => screen.getTextContent().includes(words);
        const choose = async (option: string) => {
            await screen.pressByTestIdAsync('where');
            await screen.pressByTestIdAsync(`where-machine-option:${option}`);
        };
        expect(shows('Nora Studio')).toBe(true);
        expect(shows('Mac Studio')).toBe(false);
        expect(shows('machineRequester.runsOn')).toBe(true);

        // Another sandbox of that computer, its defaults, and another computer each keep the folder.
        await choose('sandbox:release');
        expect(target).toMatchObject({ sessionPlacement: { target: { machineId: studio.id }, configuredSandbox: { presetId: 'release-box' }, projectFilesSource: source } });
        await choose('sandbox-default');
        expect(target).toMatchObject({ sessionPlacement: { target: { machineId: studio.id }, projectFiles: { kind: 'copy_once' }, projectFilesSource: source } });
        expect(target).not.toHaveProperty('sessionPlacement.configuredSandbox');
        await act(async () => change(started));
        await choose(tower.id);
        expect(target).toEqual({ machineId: laptop.id, directory: '/repo/payments', workspaceRefId: 'ref-main',
            sessionPlacement: { kind: 'machine', target: { serverId, machineId: tower.id }, projectFiles: { kind: 'copy_once' }, projectFilesSource: source } });
        expect(shows('machineRequester.runsOn')).toBe(false);

        // The folder's own computer needs no copy.
        await act(async () => change(started));
        await choose(laptop.id);
        expect(target).toEqual({ machineId: laptop.id, directory: '/repo/payments', workspaceRefId: 'ref-main' });
    });

    it("keeps a shared computer's requester folder read alive when choosing where to start", async () => {
        const { WorkflowRunComposer } = await import('../run/WorkflowRunComposer');
        const sharedMachine = createMachineFixture({
            ...MACHINES[1],
            isShared: true,
            access: { custodian: { accountId: 'owner-account', displayName: 'Machine owner' },
                role: 'use', resourceMode: 'plain', accessState: 'ready' },
            metadata: { ...MACHINES[1]!.metadata!, agentIsolation: { enabled: true, memberProvisioning: 'linuxUsersV1' } },
        });
        const machines = [MACHINES[0]!, sharedMachine];
        storage.getState().applyMachines(machines, true, { sourceServerId: account!.home.id });
        const requesterStatus = createDeferred<{
            protection: 'member_separated';
            status: { kind: 'effective'; platform: 'linux' };
            directories: { home: string; workspace: string };
        }>();
        const serveMachineRpc = machineRpc.getMockImplementation()!;
        machineRpc.mockImplementation(request => request.method === RPC_METHODS.MACHINES_AGENT_ISOLATION_STATUS
            ? requesterStatus.promise : serveMachineRpc(request));
        const start = vi.fn();
        const initial = { machineId: MACHINES[0]!.id, directory: '/Users/me/original' };
        function Start() {
            const [target, setTarget] = React.useState<import('@/sync/domains/workflows/workflowProjectTarget').WorkflowAuthoringTarget>(initial);
            return <WorkflowRunComposer inputs={[]} values={{}} onChangeValues={() => {}} onCancel={() => {}}
                onRun={() => start(target)} startPlacement={{ target, onChange: setTarget, machines,
                    machineName: machines.find(machine => machine.id === target.machineId)?.metadata?.displayName ?? null,
                    testID: 'workflow-start-where-chip', testIDPrefix: 'workflow-start-where' }} />;
        }
        const screen = await renderScreen(<Start />, { wrapper: ModalHost });
        await screen.pressByTestIdAsync('workflow-start-where-chip');
        const option = 'workflow-start-where-machine-option:machine-2';
        await screen.pressByTestIdAsync(option);
        expect(screen.findHostByTestId(option)).toBeTruthy();
        await vi.waitFor(() => expect(machineRpc).toHaveBeenCalledWith(
            expect.objectContaining({ method: RPC_METHODS.MACHINES_AGENT_ISOLATION_STATUS })));
        await act(async () => requesterStatus.resolve({ protection: 'member_separated',
            status: { kind: 'effective', platform: 'linux' },
            directories: { home: '/requester/home', workspace: '/requester/workspace' } }));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Linux box'));
        await screen.pressByTestIdAsync('workflow-start-where-chip-folder');
        await act(async () => {
            screen.findByType(PathSelectionList).props.onCommit('/requester/workspace/selected');
        });
        await screen.pressByTestIdAsync('workflow-run-inputs-run');
        expect(start).toHaveBeenCalledWith({ machineId: sharedMachine.id, directory: '/requester/workspace/selected' });
    });

    it('opens placement and edits its directory through mounted commands using the same project adapter', async () => {
        const { WorkflowProjectTargetControl } = await import('./WorkflowProjectTargetControl');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { readCurrentUiContextActionReader } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { ACTION_ID_FAMILIES_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const onChange = vi.fn();
        function Controlled() {
            const [target, setTarget] = React.useState<import('@/sync/domains/workflows/workflowProjectTarget').WorkflowAuthoringTarget>(
                { machineId: 'machine-1', directory: '/repo/payments', workspaceRefId: 'ref-main' });
            return <WorkflowProjectTargetControl machineName="Mac Studio" machines={MACHINES} target={target}
                presentation="field" currentUiContextCommandScope="coach-placement" testIDPrefix="coach-placement"
                onChange={next => { onChange(next); setTarget(next); }} />;
        }
        const screen = await renderMountedCurrentUiContext(<Controlled />, { withModalProvider: true });
        const executor = createDefaultActionExecutor();
        let invocationNumber = 0;
        const invoke = async (key: string, input?: import('@happier-dev/protocol/plugins/ui').PluginUiJsonValueV1) => {
            const command = await vi.waitFor(() => {
                const commands = readCurrentUiContextActionReader({ surface: 'agent' })!.readCurrentUiContext()!.commands;
                const selected = commands.find(row => row.description?.includes(`coach-placement.${key}`));
                expect(selected, JSON.stringify({ key, commands })).toBeDefined();
                return selected!;
            });
            await act(async () => {
                const outcome = await executor.execute(ACTION_ID_FAMILIES_V1.current_ui_context[1], { commandId: command!.id,
                    ...(input === undefined ? {} : { input }) }, { surface: 'agent', authority: 'account_automation',
                    expectedAccountId: 'account-a', actionRequestId: `trigger-placement-agent-${++invocationNumber}` });
                expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true });
            });
        };
        // `open` opens the Machine chip's picker (New Session's); there is no combined Where popover.
        expect(screen.findAllByType(NewSessionMachineSelectionContent)).toHaveLength(0);
        await invoke('open');
        expect(screen.findAllByType(NewSessionMachineSelectionContent)).toHaveLength(1);
        await invoke('browse');
        await vi.waitFor(() => expect(screen.findByTestId(getPathBrowserRowTestId('/repo/payments-feature-auth'))).not.toBeNull());
        const browserContext = screen.findAllByType(MachinePathBrowserView)[0]?.props.callerContext as
            import('@happier-dev/protocol/actions/executor/types').ActionExecutorContext | undefined;
        const { readCredentialAuthorityKind } = await import('@/auth/context/credentialAuthority');
        expect(browserReadRequests.length, JSON.stringify({
            credentialAuthorityKind: readCredentialAuthorityKind(account!.credentials.token),
            browserCaller: browserContext && { surface: browserContext.surface, authority: browserContext.authority,
                callerKind: browserContext.actionCaller?.kind, externalCredential: Boolean(browserContext.externalActionCredential),
                externalAuthorization: Boolean(browserContext.externalActionExecutionAuthorization),
                sessionAuthorization: Boolean(browserContext.rpcSessionAuthorization) },
            nativeMethods: machineRpc.mock.calls.map(([request]) => request.method),
        })).toBeGreaterThan(0);
        expect(browserReadRequests).toEqual(expect.arrayContaining([expect.objectContaining({
            actionId: FILESYSTEM_BROWSER_ACTION_IDS_V1.browseDirectory,
            surface: 'agent', authority: 'account_automation',
        })]));
        expect(browserReadRequests.every(request => request.surface === 'agent' && request.authority === 'account_automation')).toBe(true);
        expect(browserReadRequests.every(request => Boolean(request.requestId) && request.requestId !== 'trigger-placement-agent-2')).toBe(true);
        expect(new Set(browserReadRequests.map(request => request.requestId)).size).toBe(browserReadRequests.length);
        await invoke('browser.activate', { path: '/repo/payments-feature-auth' });
        await invoke('browser.confirm');
        expect(onChange, JSON.stringify({ profileScope: storage.getState().profileScope,
            projectAccountRows: storage.getState().projectAccountRows })).toHaveBeenLastCalledWith({
            machineId: 'machine-1', directory: '/repo/payments-feature-auth', workspaceRefId: 'ref-feature' });
        await vi.waitFor(() => expect(screen.findByTestId('coach-placement-project-checkout')).not.toBeNull());
        await invoke('checkout.open');
        const picker = screen.findAllByType(AgentInputSelectionListPopover).find(node => node.props.open)!;
        const main = stepOptions(picker.props.rootStep as SelectionListStep, 'worktree:quick-actions')
            .find(option => option.id === 'current_path');
        expect(main).toBeDefined();
        await invoke('checkout.list.activate', { id: main!.id });
        expect(onChange).toHaveBeenLastCalledWith({ machineId: 'machine-1', directory: '/repo/payments', workspaceRefId: 'ref-main' });
        await invoke('machine.activate', { id: 'machine-2' });
        expect(onChange).toHaveBeenLastCalledWith({ machineId: 'machine-2', directory: '/home/me/service' });
        await invoke('close');
        expect(screen.findAllByType(NewSessionMachineSelectionContent)).toHaveLength(0);
    });
    it('picks an existing checkout through the New Session picker and rebinds its project', async () => {
        const onChange = vi.fn();
        const screen = await renderControl({
            target: { machineId: 'machine-1', directory: '/repo/payments', workspaceRefId: 'ref-main' },
            onChange,
        });
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.findByTestId('workflow-editor-project-checkout'), JSON.stringify({
                nativeRequests: machineRpc.mock.calls, rendered: screen.getTextContent(),
            })).not.toBeNull();
        });

        const worktreeStatusReads = () => machineRpc.mock.calls.filter(([request]) =>
            request.method === RPC_METHODS.SCM_WORKTREES_ENRICHMENT);
        expect(worktreeStatusReads()).toHaveLength(0);

        await screen.pressByTestIdAsync('workflow-editor-project-checkout');
        await vi.waitFor(() => expect(worktreeStatusReads().length).toBeGreaterThan(0));
        const popover = screen.findAllByType(AgentInputSelectionListPopover).find(node => node.props.open)!;
        const rootStep = popover.props.rootStep as SelectionListStep;

        // A new worktree is the Workspace policy's job here, so the picker offers
        // existing checkouts only — never a create path the project cannot carry.
        expect(stepOptions(rootStep, 'worktree:quick-actions').map((option) => option.id))
            .toEqual(['current_path']);
        const feature = stepOptions(rootStep, 'worktree:existing')
            .find((option) => option.subtitle === '/repo/payments-feature-auth');
        if (!feature) throw new Error('Expected the alternate checkout in the real picker');
        await screen.pressByTestIdAsync(`selection-list:${rootStep.id}:option:${feature.id}`);

        expect(onChange, JSON.stringify({ profileScope: storage.getState().profileScope,
            projectAccountRows: storage.getState().projectAccountRows })).toHaveBeenCalledWith({
            machineId: 'machine-1',
            directory: '/repo/payments-feature-auth',
            workspaceRefId: 'ref-feature',
        });
    });

    it('lays Machine, Folder and Workspace on the host rows, and the checkout picker writes the workflow Workspace', async () => {
        const { Text } = await import('@/components/ui/text/Text');
        const onChange = vi.fn();
        const onWorkspace = vi.fn();
        const rows: string[] = [];
        const screen = await renderControl({
            target: { machineId: 'machine-1', directory: '/repo/payments', workspaceRefId: 'ref-main' },
            onChange,
            presentation: 'rows',
            renderRow: (row: string, label: string, control: React.ReactNode) => {
                rows.push(row);
                return <React.Fragment key={row}><Text>{label}</Text>{control}</React.Fragment>;
            },
            workspace: { value: undefined, onChange: onWorkspace },
        });
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.findByTestId('workflow-editor-project-checkout')).not.toBeNull();
        });
        expect(new Set(rows)).toEqual(new Set(['machine', 'folder', 'workspace']));
        // U8 R10 item 3: Machine and Workspace already say the direct placement.
        expect(screen.getTextContent()).not.toContain(t('machineDetailPage.isolation.outcome.directly', { machine: 'Mac Studio' }));

        await screen.pressByTestIdAsync('workflow-editor-project-checkout');
        let popover = screen.findAllByType(AgentInputSelectionListPopover).find(node => node.props.open)!;
        // WF-ACCEPT-1119B item 8b: the Workspace field's picker opens below its field when there is room, flipping
        // only when short, as the Approval select does (the shared field-picker rule).
        const { Popover } = await import('@/components/ui/popover/Popover');
        expect(popover.findByType(Popover).props).toMatchObject({ placement: 'bottom', flip: true });
        let rootStep = popover.props.rootStep as SelectionListStep;
        // A workflow creates its worktree per run: "New worktree" selects in place, no branch or name steps.
        const quickActions = stepOptions(rootStep, 'worktree:quick-actions');
        expect(quickActions.map((option) => option.id)).toEqual(['current_path', 'create_git_worktree']);
        expect(quickActions[1]!.openStep).toBeUndefined();
        await screen.pressByTestIdAsync(`selection-list:${rootStep.id}:option:create_git_worktree`);
        expect(onWorkspace).toHaveBeenLastCalledWith({ kind: 'new_worktree', source: { kind: 'original' } });
        expect(onChange).not.toHaveBeenCalled();

        await screen.pressByTestIdAsync('workflow-editor-project-checkout');
        popover = screen.findAllByType(AgentInputSelectionListPopover).find(node => node.props.open)!;
        rootStep = popover.props.rootStep as SelectionListStep;
        await screen.pressByTestIdAsync(`selection-list:${rootStep.id}:option:current_path`);
        expect(onWorkspace).toHaveBeenLastCalledWith({ kind: 'project_checkout' });
    });

    it('refreshes Workspace on reopen, keeps the selection and rows, and shares a pending machine read', async () => {
        let snapshot = repoSnapshot();
        let reply: Promise<unknown> | undefined;
        const read = machineRpc.getMockImplementation()!;
        const readFacts = vi.fn(async () => reply ?? { success: true, snapshot });
        machineRpc.mockImplementation(request => request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT
            ? readFacts() : read(request));
        const onWorkspace = vi.fn();
        const screen = await renderControl({
            target: { machineId: 'machine-1', directory: '/repo/payments', workspaceRefId: 'ref-main' },
            onChange: vi.fn(),
            workspace: { value: { kind: 'new_worktree', source: { kind: 'original' } }, onChange: onWorkspace },
        });
        const open = () => screen.pressByTestIdAsync('workflow-editor-project-checkout');
        const popover = () => screen.findAllByType(AgentInputSelectionListPopover).find(node => node.props.open)!;
        const close = async () => {
            await act(async () => { popover().props.onRequestClose(); });
        };
        const checkoutPaths = () => stepOptions(popover().props.rootStep as SelectionListStep, 'worktree:existing')
            .map(option => option.subtitle);

        await open();
        await vi.waitFor(() => expect(checkoutPaths()).toContain('/repo/payments-feature-auth'));
        const selected = popover().props.selectedOptionId;
        await close();

        // The Machine changes independently of the editor and its SCM cache.
        const newPath = '/repo/payments-billing';
        snapshot = ScmWorkingSnapshotSchema.parse({
            ...snapshot, fetchedAt: 2,
            repo: { ...snapshot.repo, worktrees: [...(snapshot.repo.worktrees ?? []),
                { path: newPath, branch: 'billing', isCurrent: false }] },
        });
        const nextRead = createDeferred<unknown>();
        reply = nextRead.promise;
        const readsBeforeReopen = readFacts.mock.calls.length;
        await open();
        expect(checkoutPaths()).toEqual(['/repo/payments-feature-auth']);
        expect(popover().props.selectedOptionId).toBe(selected);
        await vi.waitFor(() => expect(readFacts).toHaveBeenCalledTimes(readsBeforeReopen + 1));

        await close();
        await open();
        expect(checkoutPaths()).toEqual(['/repo/payments-feature-auth']);
        await act(async () => { nextRead.resolve({ success: true, snapshot }); });
        await vi.waitFor(() => expect(checkoutPaths()).toContain(newPath));
        expect(readFacts).toHaveBeenCalledTimes(readsBeforeReopen + 1);
        expect(popover().props.selectedOptionId).toBe(selected);
        expect(onWorkspace).not.toHaveBeenCalled();

        await close();
        reply = Promise.resolve({ success: false, error: 'Machine unavailable' });
        await open();
        await vi.waitFor(() => expect(readFacts).toHaveBeenCalledTimes(readsBeforeReopen + 2));
        expect(checkoutPaths()).toContain(newPath);
        expect(popover().props.selectedOptionId).toBe(selected);
    });

    it('opens the step-scope checkout picker from another control, with the step rows, and closes on a choice', async () => {
        const { WorkflowStepWorkspacePicker } = await import('./WorkflowProjectTargetControl');
        const sameAsWorkflow = vi.fn();
        const fromStep = vi.fn();
        const onClose = vi.fn();
        const anchorRef = React.createRef<never>();
        const screen = await renderScreen(React.createElement(WorkflowStepWorkspacePicker, {
            place: { target: { machineId: 'machine-1', directory: '/repo/payments', workspaceRefId: 'ref-main' }, machineName: 'Mac Studio', machines: MACHINES },
            workspace: { value: undefined, onChange: vi.fn(), step: {
                sameAsWorkflow: { subtitle: 'Workflow default · Project folder', onSelect: sameAsWorkflow },
                fromSteps: [{ blockId: 'plan', optionId: 'workspace_from_step:plan', label: 'Plan', onSelect: fromStep }],
                selection: undefined,
            } },
            anchorRef,
            onClose,
            testIDPrefix: 'workflow-editor-step-ask-workspace',
        } as never), { wrapper: ModalHost });
        // Mounted open, hung from the chip: no trigger of its own, the step's rows first.
        expect(screen.findByTestId('workflow-editor-step-ask-workspace-project-checkout')).toBeNull();
        const popover = screen.findAllByType(AgentInputSelectionListPopover).find(node => node.props.open)!;
        expect(popover.props.anchorRef).toBe(anchorRef);
        const rootStep = popover.props.rootStep as SelectionListStep;
        const stepRows = stepOptions(rootStep, 'worktree:step-scope');
        expect(stepRows.map((option) => option.id)[0]).toBe('workspace_same_as_workflow');
        await screen.pressByTestIdAsync(`selection-list:${rootStep.id}:option:workspace_same_as_workflow`);
        expect(sameAsWorkflow).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalled();
    });

    it.each(['rows', 'field'] as const)('says No folder for work without one to a person who can only read it (%s)', async presentation => {
        const { Text } = await import('@/components/ui/text/Text');
        const screen = await renderControl({
            target: { machineId: 'machine-1', directory: { kind: 'managed' } }, presentation, machines: undefined, onChange: undefined,
            renderRow: (row: string, label: string, control: React.ReactNode) => <React.Fragment key={row}><Text>{label}</Text>{control}</React.Fragment>,
        });
        try { expect(screen.getTextContent()).toContain(t('newSession.folder.noFolder')); } finally { await screen.unmount(); }
    });

    it.each(['rows', 'sentence'] as const)('shows the plain offline Machine fact in Workflow placement %s (J6)', async presentation => {
        const { Text } = await import('@/components/ui/text/Text');
        const { recordMachineRequestFailed } = await import('@/sync/domains/machines/reachability/machineReachability');
        const screen = await renderControl({
            target: { machineId: 'machine-1', directory: '/repo/payments', workspaceRefId: 'ref-main' },
            onChange: vi.fn(),
            presentation,
            renderRow: (row: string, label: string, control: React.ReactNode) => <React.Fragment key={row}><Text>{label}</Text>{control}</React.Fragment>,
            renderChip: () => null,
            workspace: { value: undefined, onChange: vi.fn() },
        });
        try {
            const offline = t('machineDetailPage.offlineBannerTitle', { machine: 'Mac Studio' });
            const sessionDraft = t('machineDetailPage.isolation.outcome.offline', { machine: 'Mac Studio' });
            expect(screen.getTextContent()).not.toContain(offline);
            expect(screen.getTextContent()).not.toContain(sessionDraft);
            await act(async () => {
                recordMachineRequestFailed({ serverId: HOME_ID, accountId: 'account-a', machineId: 'machine-1' });
            });
            await vi.waitFor(() => {
                const text = screen.getTextContent();
                expect(text.includes(offline) || text.includes(sessionDraft)).toBe(true);
            });
            expect(screen.getTextContent()).toContain(offline);
            expect(screen.getTextContent()).not.toContain(sessionDraft);
        } finally {
            await screen.unmount();
        }
    });
    it('edits a saved cloud preset\'s Project files on its outcome line and saves them with the placement (P2 07)', async () => {
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const onChange = vi.fn();
        const sessionPlacement = { kind: 'preset' as const, homeId: HOME_ID, presetId: 'boat-node-22',
            projectFilesSource: { target: { serverId: HOME_ID, machineId: 'machine-1' }, directory: '/repo/payments' } };
        const screen = await renderControl({
            target: { machineId: 'machine-1', directory: '/repo/payments', workspaceRefId: 'ref-main', sessionPlacement },
            onChange,
        });
        const menu = () => screen.findAllByType(DropdownMenu)
            .find(candidate => candidate.props.testID === 'session-placement-isolation-outcome.project-files');
        await vi.waitFor(() => expect(menu()).toBeDefined());
        // The preset's name isn't read here; "saved" would stand there without what is saved.
        expect(screen.getTextContent()).toContain(t('machineDetailPage.projectFiles.intoNew', { name: undefined }));
        await act(async () => { menu()!.props.onSelect('keep_both_in_sync'); });
        expect(onChange).toHaveBeenLastCalledWith({ machineId: 'machine-1', directory: '/repo/payments', workspaceRefId: 'ref-main',
            sessionPlacement: { ...sessionPlacement, projectFiles: { kind: 'sync', mode: 'keep_both_in_sync' } } });
    });

    it('copies a local non-repository Project folder through the shared cloud Code picker', async () => {
        const source = { ...workspaceRef('ref-notes', '/Users/me/Notes'), label: 'Notes' };
        const rows = storage.getState().projectAccountRows;
        if (!rows) throw new Error('Expected opened Project census');
        storage.setState({ projectAccountRows: { ...rows, workspaceRefs: [...rows.workspaceRefs, source] } });
        const onChange = vi.fn();
        const screen = await renderControl({
            target: { machineId: 'machine-2', directory: '/home/me/service', sessionPlacement: {
                kind: 'preset', homeId: HOME_ID, presetId: 'boat-node-22', projectFiles: { kind: 'none' },
            } },
            onChange,
        });
        await screen.pressByTestIdAsync('agent-input-path-chip');
        await vi.waitFor(() => expect(screen.findByTestId('cloud-code-picker')).not.toBeNull());
        const { SelectionList } = await import('@/components/ui/selectionList');
        const code = screen.findAllByType(SelectionList).find(node => node.props.testID === 'cloud-code-picker');
        expect(code, 'Expected one shared Code picker').toBeDefined();
        expect(stepOptions(code!.props.rootStep as SelectionListStep, 'projects').map(option => option.id))
            .toContain('folder:ref-notes');
        await screen.pressByTestIdAsync('cloud-code-picker:cloud-code:option:folder:ref-notes');
        expect(onChange).toHaveBeenLastCalledWith({ machineId: 'machine-1', directory: '/Users/me/Notes', workspaceRefId: 'ref-notes',
            sessionPlacement: { kind: 'preset', homeId: HOME_ID, presetId: 'boat-node-22',
                projectFiles: { kind: 'copy_once' }, projectFilesSource: {
                    target: { serverId: HOME_ID, machineId: 'machine-1' }, directory: '/Users/me/Notes',
                } } });
    });
    it('saves the exact Home App installation and repository from the shared Code picker', async () => {
        const onChange = vi.fn();
        const screen = await renderControl({ target: { machineId: 'machine-2', directory: '/home/me/service',
            sessionPlacement: { kind: 'preset', homeId: HOME_ID, presetId: 'boat-node-22', projectFiles: { kind: 'none' } } }, onChange });
        await screen.pressByTestIdAsync('agent-input-path-chip');
        const { SelectionList } = await import('@/components/ui/selectionList');
        const code = await vi.waitFor(() => {
            const picker = screen.findAllByType(SelectionList).find(node => node.props.testID === 'cloud-code-picker');
            expect(picker).toBeDefined();
            return picker!;
        });
        const app = (code.props.rootStep as SelectionListStep).sections.find(section => section.id === 'github-app-installations');
        if (app?.kind !== 'dynamic') throw new Error('Expected requester App directory in Code picker');
        const installations = await app.resolve('', new AbortController().signal);
        const installation = installations.options[0]?.openStep;
        if (!installation) throw new Error('Expected an authorized App installation');
        const repositories = installation.sections[0];
        if (repositories?.kind !== 'dynamic') throw new Error('Expected App repository directory');
        const rows = await repositories.resolve('', new AbortController().signal);
        await act(async () => { rows.options[0]?.onSelect?.(); });
        expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ machineId: 'machine-2', directory: '/home/me/service',
            sessionPlacement: { kind: 'preset', homeId: HOME_ID, presetId: 'boat-node-22', projectFiles: {
                kind: 'git_clone', branch: 'trunk', source: expect.objectContaining({
                    repository: { nameWithOwner: 'acme/private', defaultBranch: 'trunk' } }),
                gitHubApp: { installationId: 'installation-7', repositoryId: 42 },
            } } }));
        expect(cloneSourceRequests).toEqual(expect.arrayContaining([
            { kind: 'installations' }, { kind: 'repositories', installationId: 'installation-7' },
        ]));
    });
    it('saves a fixed-controller preset on its controller Machine instead of the prior laptop', async () => {
        const { SessionPlacementChips } = await import('@/components/sessions/new/placement/SessionPlacementChips');
        const onChange = vi.fn();
        const screen = await renderControl({ target: { machineId: 'machine-1', directory: '/repo/payments', workspaceRefId: 'ref-main' }, onChange });
        const chips = screen.findAllByType(SessionPlacementChips)[0];
        if (!chips?.props.onSelectManagedPreset) throw new Error('Expected shared preset picker');
        await act(async () => { chips.props.onSelectManagedPreset(cloudPreset({ machineId: 'machine-2', installationId: 'installation-2' }).opened); });
        expect(onChange).toHaveBeenLastCalledWith({ machineId: 'machine-2', directory: '/home/me/service',
            sessionPlacement: { kind: 'preset', homeId: HOME_ID, presetId: 'cloud' } });
    });
    it('finds the preset\'s Machine when the host only allows the choice, and never replaces a missing Machine silently', async () => {
        const { SessionPlacementChips } = await import('@/components/sessions/new/placement/SessionPlacementChips');
        storage.getState().applyMachines(MACHINES, true, { sourceServerId: account!.home.id });
        const choose = async (props: Record<string, unknown>, controller?: Parameters<typeof cloudPreset>[0]) => {
            const onChange = vi.fn();
            const screen = await renderControl({ machines: undefined, machineEditable: true, target: null, machineName: null, onChange, ...props });
            await act(async () => { screen.findAllByType(SessionPlacementChips)[0]!.props.onSelectManagedPreset(cloudPreset(controller).opened); });
            await screen.unmount();
            return onChange;
        };
        const preset = { kind: 'preset', homeId: HOME_ID, presetId: 'cloud' };
        const controller = { machineId: 'machine-2', installationId: 'installation-2' };
        expect(await choose({ purpose: 'trigger' }, controller)).toHaveBeenLastCalledWith({ machineId: 'machine-2',
            directory: '/home/me/service', sessionPlacement: preset });
        // A Workflow and its trigger set can be kept on a cloud computer alone; every other start needs a Machine.
        expect(await choose({ purpose: 'workflow' })).toHaveBeenLastCalledWith({ directory: '~', sessionPlacement: preset });
        expect(await choose({ purpose: 'trigger' })).toHaveBeenLastCalledWith({ directory: '~', sessionPlacement: preset });
        expect(await choose({ purpose: 'trigger', target: { directory: '~', sessionPlacement: { ...preset, presetId: 'other',
            projectFiles: { kind: 'none' } } } })).toHaveBeenLastCalledWith({ directory: '~', sessionPlacement: { ...preset, projectFiles: { kind: 'none' } } });
        expect(await choose({})).not.toHaveBeenCalled();
    });
    it('says No folder in the field and on the line until a folder is chosen, then names that folder in both', async () => {
        const preset = { kind: 'preset' as const, homeId: HOME_ID, presetId: 'boat-node-22' };
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const line = (screen: Awaited<ReturnType<typeof renderControl>>) => {
            const node = screen.findByTestId('session-placement-isolation-outcome');
            if (!node) throw new Error('Expected the outcome line');
            return screen.getTextContent();
        };
        const field = (screen: Awaited<ReturnType<typeof renderControl>>) =>
            String(screen.findByTestId('agent-input-path-chip')?.props.accessibilityLabel);
        const empty = await renderControl({ target: { machineId: 'machine-1', directory: '~', sessionPlacement: preset }, onChange: vi.fn() });
        expect(line(empty)).toContain(t('newSession.folder.noFolder'));
        expect(field(empty)).toBe(t('newSession.folder.a11y.none'));
        expect(line(empty)).not.toContain(t('machineDetailPage.projectFiles.homeFolder'));
        expect(empty.findAllByType(DropdownMenu).some(menu =>
            menu.props.testID === 'session-placement-isolation-outcome.project-files')).toBe(false);
        await empty.unmount();
        const chosen = await renderControl({ target: { machineId: 'machine-1', directory: '/repo/payments', sessionPlacement: { ...preset,
            projectFilesSource: { target: { serverId: HOME_ID, machineId: 'machine-1' }, directory: '/repo/payments' } } }, onChange: vi.fn() });
        expect(line(chosen)).not.toContain(t('newSession.folder.noFolder'));
        expect(line(chosen)).toContain(t('machineDetailPage.projectFiles.copies', { folder: '/repo/payments' }));
        expect(field(chosen)).not.toBe(t('newSession.folder.a11y.none'));
        await chosen.unmount();
    });
    it('keeps the chosen folder when another cloud preset is chosen', async () => {
        const { SessionPlacementChips } = await import('@/components/sessions/new/placement/SessionPlacementChips');
        const onChange = vi.fn();
        const files = { projectFiles: { kind: 'copy_once' as const },
            projectFilesSource: { target: { serverId: HOME_ID, machineId: 'machine-1' }, directory: '/repo/payments' } };
        const screen = await renderControl({ target: { machineId: 'machine-1', directory: '/repo/payments',
            sessionPlacement: { kind: 'preset', homeId: HOME_ID, presetId: 'boat-node-22', ...files } }, onChange });
        await act(async () => { screen.findAllByType(SessionPlacementChips)[0]!.props.onSelectManagedPreset(cloudPreset().opened); });
        expect(onChange).toHaveBeenLastCalledWith({ machineId: 'machine-1', directory: '/repo/payments',
            sessionPlacement: { kind: 'preset', homeId: HOME_ID, presetId: 'cloud', ...files } });
    });

    it('gives a start\'s Machine Pool a folder to copy, and keeps the own folder for going back', async () => {
        const { WorkflowStartPlacementPicker } = await import('./WorkflowProjectTargetControl');
        const source = { ...workspaceRef('ref-notes', '/Users/me/Notes'), label: 'Notes' };
        const rows = storage.getState().projectAccountRows;
        if (!rows) throw new Error('Expected opened Project census');
        storage.setState({ projectAccountRows: { ...rows, workspaceRefs: [...rows.workspaceRefs, source] } });
        const onChange = vi.fn();
        const onChangePool = vi.fn();
        const target = { machineId: 'machine-1', directory: '/repo/payments' };
        const pool = { directory: '~' as const, sessionPlacement: { kind: 'pool' as const, homeId: HOME_ID, poolId: 'pool-1', projectFiles: { kind: 'none' as const } } };
        const shared = { target, pool, onChange, onChangePool, machines: MACHINES, machineName: 'Mac Studio', machineHomeDir: null,
            testIDPrefix: 'workflow-editor', args: { maxHeight: 600, requestClose: () => {} } as never };
        const folder = await renderScreen(<WorkflowStartPlacementPicker {...shared} picker="folder" />, { wrapper: ModalHost });
        await vi.waitFor(() => expect(folder.findByTestId('cloud-code-picker:cloud-code:option:folder:ref-notes')).not.toBeNull());
        await folder.pressByTestIdAsync('cloud-code-picker:cloud-code:option:folder:ref-notes');
        expect(onChangePool.mock.calls).toEqual([[{ directory: '~', sessionPlacement: { kind: 'pool', homeId: HOME_ID, poolId: 'pool-1',
            projectFiles: { kind: 'copy_once' }, projectFilesSource: { target: { serverId: HOME_ID, machineId: 'machine-1' }, directory: '/Users/me/Notes' } } }]]);
        expect(onChange).not.toHaveBeenCalled();
        await folder.unmount();
        const machine = await renderScreen(<WorkflowStartPlacementPicker {...shared} picker="machine" />, { wrapper: ModalHost });
        await machine.pressByTestIdAsync('workflow-editor-machine-option:machine-1');
        await vi.waitFor(() => expect(onChange).toHaveBeenCalledWith(target));
    });

    it('only offers Pools a Trigger can resolve', async () => {
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit');
        const home = account!.home.id;
        const own = createMachinePoolViewFixture({ name: 'My computers' });
        const team = createMachinePoolViewFixture({ id: 'a90d550b-c573-4af4-95d8-6aca4aff1526', name: 'Team computers' });
        poolRows.push(createMachinePoolPrivateViewFixture(own), createMachinePoolPrivateViewFixture({
            ...team,
            pool: { ...team.pool, audience: { kind: 'team', teamId: 'team-a' } },
            access: { canManage: false, canResolve: false, canViewMembers: false },
        }));
        primeServerFeaturesSnapshot({ serverId: home, snapshot: { status: 'ready',
            features: createRootLayoutFeaturesResponse({ features: { machines: { pools: { enabled: true } } } }) } });
        await act(async () => { storage.getState().applyMachines(MACHINES, true, { sourceServerId: home }); });
        const screen = await renderControl({
            purpose: 'trigger',
            machines: undefined,
            machineEditable: true,
            target: { machineId: 'machine-1', directory: '/repo/payments' },
            onChange: vi.fn(),
            onChangePool: vi.fn(),
        });
        try {
            await screen.pressByTestIdAsync('agent-input-machine-chip');
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('My computers'));
            expect(screen.getTextContent()).not.toContain('Team computers');
        } finally { await screen.unmount(); }
    });

    it.each([
        ['trigger', false], ['workflow', false], ['workflow', true],
    ] as const)('selects a preset for a %s without a visible computer (Team controller: %s)', async (purpose, teamController) => {
        presetRows.push(teamController ? createPlainManagedMachinePresetFixture({
            id: 'cloud', homeId: HOME_ID, revision: 1, name: 'Team container',
            owner: { kind: 'team', teamId: 'team-a' }, teamAcquireDelegated: true,
            controller: { machineId: 'team-controller', installationId: 'team-installation' },
            launch: { provider: { pluginId: 'happier.devcontainer', localId: 'devcontainer' },
                schemaVersion: 1, name: 'Team container', choices: {} },
        }) : cloudPreset());
        await act(async () => { storage.getState().applyMachines([], true, { sourceServerId: account!.home.id }); });
        const { Modal } = await import('@/modal');
        const show = vi.spyOn(Modal, 'show');
        const onChange = vi.fn();
        const screen = await renderControl({ purpose, machines: undefined, machineEditable: true, target: null, machineName: null, onChange });
        const option = `workflow-editor-machine-managed-machine:${HOME_ID}:preset:cloud:1`;
        await screen.pressByTestIdAsync('agent-input-machine-chip');
        await vi.waitFor(() => expect(screen.findByTestId(option), screen.getTextContent()).not.toBeNull());
        // A machine made for one Session only is nothing this place can keep.
        expect(screen.findByTestId(`workflow-editor-machine-managed-machine:${HOME_ID}:one-off`)).toBeNull();
        await screen.pressByTestIdAsync(option);
        expect(onChange).toHaveBeenLastCalledWith({ directory: '~', sessionPlacement: { kind: 'preset', homeId: HOME_ID, presetId: 'cloud' } });
        expect(show).not.toHaveBeenCalled();
        show.mockRestore();
    });
    it('puts the cloud computer of the Team that owns the chosen folder\'s Project first', async () => {
        cloudOffer = { sizes: ['small'], sources: [{ includedMillicredits: 30_000, availableMillicredits: 30_000 },
            { team: { id: 'team-a', name: 'Atelier' }, includedMillicredits: 30_000, availableMillicredits: 12_000 }] };
        const rows = storage.getState().projectAccountRows!;
        await act(async () => storage.setState({ projectAccountRows: { ...rows, workspaceRefs: rows.workspaceRefs.map(ref =>
            ref.id === 'ref-main' ? { ...ref, source: { sourceId: 'source-app', revision: 1 } } : ref) } }));
        const order = async (target: Record<string, unknown>) => {
            const screen = await renderControl({ target, onChange: vi.fn() });
            await screen.pressByTestIdAsync('agent-input-machine-chip');
            const cloud = () => screen.findAll(node => /:cloud:(own|team-a)$/.test(String(node.props?.testID ?? '')))
                .map(node => String(node.props.testID).split(':').at(-1));
            await vi.waitFor(() => expect(cloud()).toContain('team-a'));
            const [first] = cloud();
            await screen.unmount();
            return first;
        };
        expect(await order({ machineId: 'machine-1', directory: '/repo/payments', workspaceRefId: 'ref-main' })).toBe('team-a');
        expect(await order({ machineId: 'machine-1', directory: '/repo/payments-feature-auth', workspaceRefId: 'ref-feature' })).toBe('own');
    });
    it('starts a newly selected Machine in its default folder without the previous binding', async () => {
        const onChange = vi.fn();
        const screen = await renderControl({
            target: { machineId: 'machine-1', directory: '/repo/payments', workspaceRefId: 'ref-main' },
            onChange,
        });

        await screen.pressByTestIdAsync('agent-input-machine-chip');
        await screen.pressByTestIdAsync('workflow-editor-machine-option:machine-2');

        expect(onChange).toHaveBeenCalledWith({ machineId: 'machine-2', directory: '/home/me/service' });
    });

    it('selects an existing Restricted Machine for a pressed Workflow', async () => {
        const onChange = vi.fn();
        const restricted = { ...MACHINES[1]!, accessClass: 'restricted' as const };
        const screen = await renderControl({ purpose: 'workflow', machines: [MACHINES[0]!, restricted],
            target: { machineId: 'machine-1', directory: '/repo/payments' }, onChange });

        await screen.pressByTestIdAsync('agent-input-machine-chip');
        await screen.pressByTestIdAsync('workflow-editor-machine-option:machine-2');

        expect(onChange).toHaveBeenCalledWith({ machineId: 'machine-2', directory: '/home/me/service' });
    });

    it('shows a Restricted Machine with its reason and never takes it', async () => {
        const onChange = vi.fn();
        const restricted = { ...MACHINES[1]!, accessClass: 'restricted' as const };
        const screen = await renderControl({ purpose: 'trigger', machines: [MACHINES[0]!, restricted],
            target: { machineId: 'machine-1', directory: '/repo/payments' }, onChange });

        await screen.pressByTestIdAsync('agent-input-machine-chip');
        const row = screen.findHostByTestId('workflow-editor-machine-option:machine-2');
        expect(row?.props.accessibilityState?.disabled).toBe(true);
        expect(screen.getTextContent()).toContain(t('errors.restrictedMachineOperationUnsupported'));
        expect(screen.findHostByTestId('workflow-editor-machine-option:machine-1')?.props.accessibilityState?.disabled).not.toBe(true);
        expect(onChange).not.toHaveBeenCalled();
    });

    it('offers a computer that is off, and no computer made for the Run, to work that waits for the person\'s own', async () => {
        presetRows.push(cloudPreset());
        storage.getState().applyMachines([MACHINES[0]!, createAnsweredMachineFixture({ ...MACHINES[1]!, active: false, activeAt: 1 })], true, { sourceServerId: account!.home.id });
        const place = { purpose: 'trigger', machines: undefined, machineEditable: true, target: { machineId: 'machine-1', directory: '/repo/payments' } };
        const preset = `workflow-editor-machine-managed-machine:${HOME_ID}:preset:cloud:1`;
        const ordinary = await renderControl({ ...place, onChange: vi.fn() });
        await ordinary.pressByTestIdAsync('agent-input-machine-chip');
        await vi.waitFor(() => expect(ordinary.findByTestId(preset)).not.toBeNull());
        expect(ordinary.findHostByTestId('workflow-editor-machine-option:machine-2')?.props.accessibilityState?.disabled).toBe(true);
        await ordinary.unmount();

        const onChange = vi.fn();
        const waiting = await renderControl({ ...place, waitsForOwnComputer: true, onChange });
        await waiting.pressByTestIdAsync('agent-input-machine-chip');
        await vi.waitFor(() => expect(waiting.findHostByTestId('workflow-editor-machine-option:machine-2')).not.toBeNull());
        expect(waiting.findByTestId(preset)).toBeNull();
        await waiting.pressByTestIdAsync('workflow-editor-machine-option:machine-2');
        expect(onChange).toHaveBeenLastCalledWith({ machineId: 'machine-2', directory: '/home/me/service' });
    });

    it('can select an existing Restricted Machine for an Account schedule', async () => {
        const onChange = vi.fn();
        const restricted = { ...MACHINES[1]!, accessClass: 'restricted' as const };
        const screen = await renderControl({ purpose: 'trigger', allowRestrictedSchedule: true, machines: [MACHINES[0]!, restricted],
            target: { machineId: 'machine-1', directory: '/repo/payments' }, onChange });

        await screen.pressByTestIdAsync('agent-input-machine-chip');
        await screen.pressByTestIdAsync('workflow-editor-machine-option:machine-2');

        expect(onChange).toHaveBeenCalledWith({ machineId: 'machine-2', directory: '/home/me/service' });
    });

    it('returns a Workflow Project from the mounted Machine and folder picker without starting a Run', async () => {
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { createPluginActionInputSelectionHostApiHandler } = await import(
            '@/components/plugins/surfaces/pluginActionInputSelectionHostApi'
        );
        const context = await captureLazyActionAccountContext(account!.home.id);
        const selectionLifetime = new AbortController();
        const screen = await renderScreen(<></>, { wrapper: ModalHost });
        try {
            const handler = createPluginActionInputSelectionHostApiHandler({ host: {
                serverId: account!.home.id, machineId: 'machine-1', targetPluginId: 'happier.design',
                accountLifetime: context.accountLifetime, signal: selectionLifetime.signal,
            }, isCurrent: () => true });
            let finished: unknown;
            await act(async () => {
                void Promise.resolve(handler({ version: 1, method: 'selectActionInput', requestId: 'run-placement',
                    surface: { pluginId: 'happier.design', contributionId: 'design', surfaceId: 'design-studio',
                        placement: 'appSurface', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [] },
                    payload: { hostAction: { action: 'workflow.run.start', projection: 'workflowPlacement' } },
                })).then(result => { finished = result; }, error => { finished = error; });
            });
            const machineRowTestId = 'workflow-run-placement-machine-option:machine-2';
            await vi.waitFor(() => expect(screen.findHostByTestId(machineRowTestId)).toBeTruthy());
            expect(finished).toBeUndefined();
            // The census carries the Machine's content. Its live availability arrives separately.
            await act(async () => {
                storage.getState().applyMachineActivityUpdates([
                    { id: 'machine-2', active: true, activeAt: Date.now() },
                ], { sourceServerId: context.accountLifetime.scope.serverId });
            });
            const machineRow = screen.findHostByTestId(machineRowTestId);
            expect(machineRow?.props.accessibilityState?.disabled).not.toBe(true);
            await screen.pressByTestIdAsync(machineRowTestId);
            expect(screen.findAllByType(PathSelectionList)).toHaveLength(1);
            await act(async () => {
                screen.findByType(PathSelectionList).props.onCommit('/home/me/selected');
            });
            await vi.waitFor(() => expect(finished).toEqual({ kind: 'workflowPlacement',
                project: { machineId: 'machine-2', directory: '/home/me/selected' } }));
        } finally { selectionLifetime.abort(); screen.unmount(); context.dispose(); }
    });

    it('chooses the folder through New Session\'s folder chip and path picker without changing the target', async () => {
        const onChange = vi.fn();
        const { Modal } = await import('@/modal');
        const show = vi.spyOn(Modal, 'show');
        const screen = await renderControl({ target: { machineId: 'machine-1', directory: '/repo/payments' }, onChange });
        const before = show.mock.calls.length;
        await screen.pressByTestIdAsync('agent-input-path-chip');
        // The new-session path picker (type a path, suggestions, favourites, browse), never a second folder control.
        expect(screen.findAllByType(PathSelectionList)).toHaveLength(1);
        expect(screen.findAllByType(MachinePathBrowserView)).toHaveLength(0);
        expect(show.mock.calls).toHaveLength(before);
        expect(onChange).not.toHaveBeenCalled();
        show.mockRestore();
    });

    it.each([
        ['Review on Linux', 'review', 'linux', '/srv/remote-user', '~/repo', '/srv/remote-user/repo'],
        ['Review with an absolute folder', 'review', 'linux', '/srv/remote-user', '/projects/repo', '/projects/repo'],
        ['Hunt', undefined, 'linux', '/srv/remote-user', '~/repo', '/srv/remote-user/repo'],
        ['Run on Windows', 'run', 'win32', String.raw`D:\Users\Remote`, String.raw`~\repo/child`, String.raw`D:\Users\Remote\repo\child`],
    ] as const)('uses the selected Machine folder when typing a path for %s', async (_title, purpose, platform, homeDir, typed, expected) => {
        const { WorkflowStartPlacementPicker } = await import('./WorkflowProjectTargetControl');
        const machine = MACHINES[1]!;
        const otherMachine = { ...machine, metadata: { ...machine.metadata!, homeDir, platform } };
        const target = { machineId: otherMachine.id, directory: '/old-folder' };
        const onChange = vi.fn();
        const input = new EventTarget();
        const screen = await renderScreen(<WorkflowStartPlacementPicker
            target={target} onChange={onChange} machines={[MACHINES[0]!, otherMachine]}
            machineName="Remote box" machineHomeDir="/home/local-user"
            machinePoolPurpose={purpose} picker="folder" testIDPrefix="workflow-editor"
            args={{ maxHeight: 600, requestClose: () => {} } as never}
        />, { wrapper: ModalHost, createNodeMock: element => element.type === 'TextInput' ? {
            focus() {},
            addEventListener: input.addEventListener.bind(input),
            removeEventListener: input.removeEventListener.bind(input),
        } : {} });
        try {
            await act(async () => { screen.changeTextByTestId('path-selection-list:header:input', typed); });
            await act(async () => {
                input.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Enter' }));
            });
            expect(onChange).toHaveBeenLastCalledWith({ machineId: otherMachine.id, directory: expected });
        } finally { await screen.unmount(); }
    });

    it('closes the folder picker when the host moves to another Machine, applying nothing', async () => {
        const onChange = vi.fn();
        const opened = { machineId: 'machine-1', directory: '/repo/payments', workspaceRefId: 'ref-main' };
        const screen = await renderControl({ target: opened, onChange });

        await screen.pressByTestIdAsync('agent-input-path-chip');
        expect(screen.findAllByType(PathSelectionList)).toHaveLength(1);
        const { WorkflowProjectTargetControl } = await import('./WorkflowProjectTargetControl');
        // The host moved to another target while the picker was open.
        await screen.update(React.createElement(WorkflowProjectTargetControl, {
            machineName: 'Linux box',
            machines: MACHINES,
            testIDPrefix: 'workflow-editor',
            target: { machineId: 'machine-2', directory: '/home/me/service' },
            onChange,
        } as never));

        expect(screen.findAllByType(PathSelectionList)).toHaveLength(0);
        expect(onChange).not.toHaveBeenCalled();
    });

    it('drops a stale project binding when a browsed folder names another project', async () => {
        const onChange = vi.fn();
        const screen = await renderControl({
            target: { machineId: 'machine-1', directory: '/repo/payments', workspaceRefId: 'ref-main' },
            onChange,
        });

        await screen.pressByTestIdAsync('agent-input-path-chip');
        expect(screen.findAllByType(PathSelectionList)).toHaveLength(1);
        await act(async () => {
            screen.findByType(PathSelectionList).props.onCommit('/Users/me/unbound');
        });

        expect(onChange).toHaveBeenCalledWith({ machineId: 'machine-1', directory: '/Users/me/unbound' });
    });

    it('presents Machine and project as one settings row holding New Session\'s two chips', async () => {
        const onChange = vi.fn();
        const screen = await renderControl({
            presentation: 'field',
            title: 'Runs on',
            subtitle: 'All of this workflow\'s triggers run here.',
            target: { machineId: 'machine-1', directory: '/Users/me/project' },
            onChange,
        });

        // One row: its label, its consequence and the Machine and folder chips; no combined Where popover.
        expect(screen.getTextContent()).toContain('Runs on');
        expect(screen.findByTestId('agent-input-machine-chip')).not.toBeNull();
        expect(screen.findByTestId('agent-input-path-chip')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-where-popover')).toBeNull();
        expect(screen.findAllByType(NewSessionMachineSelectionContent)).toHaveLength(0);

        await screen.pressByTestIdAsync('agent-input-machine-chip');
        await screen.pressByTestIdAsync('workflow-editor-machine-option:machine-2');
        expect(onChange).toHaveBeenCalledWith({ machineId: 'machine-2', directory: '/home/me/service' });
    });

    it('shows a host-fixed target read-only and names an unresolved Machine truthfully', async () => {
        // No change handler: the host fixes the target (a one-shot Automation).
        const fixed = await renderControl({
            target: { machineId: 'machine-1', directory: '/Users/me/project' },
        });
        expect(fixed.getTextContent()).toContain('~/project');
        expect(fixed.findByTestId('workflow-editor-project-checkout')).toBeNull();
        await fixed.unmount();

        const unresolved = await renderControl({ target: null, machines: undefined, machineName: null });
        expect(unresolved.getTextContent()).toContain('workflows.editor.targetRequired');
    });
});

describe('read-only Machine and project field', () => {
    it('tells someone who cannot edit what is, never to choose (FIN-DESIGN-REVIEW M7)', async () => {
        const unset = await renderControl({ presentation: 'field', target: null, machines: undefined, machineName: null });
        expect(unset.getTextContent()).toContain('workflows.editor.targetNotChosen');
        expect(unset.getTextContent()).not.toContain('workflows.editor.targetRequired');
        await unset.unmount();
        const foreign = await renderControl({ presentation: 'field', target: { machineId: 'machine-x', directory: '/srv/app' },
            machines: undefined, machineName: null });
        expect(foreign.getTextContent()).toContain('workflows.editor.targetOtherMachine');
    });
});

describe('workflow where summary', () => {
    it('names the cloud preset and only what its start brings', async () => {
        const read = async (sessionPlacement: Record<string, unknown>) => {
            const screen = await renderControl({ presentation: 'field', machines: undefined, target: { machineId: 'machine-1',
                directory: '/Users/me/project', sessionPlacement: { kind: 'preset', homeId: HOME_ID, presetId: 'boat-node-22', ...sessionPlacement } } });
            const content = screen.getTextContent();
            await screen.unmount();
            return content;
        };
        const name = 'managedMachines.picker.newMachine';
        expect(await read({})).toContain(`${name} · newSession.folder.noFolder`);
        expect(await read({ projectFiles: { kind: 'git_clone', source: { connectionId: 'c', repository: { nameWithOwner: 'acme/payments' } }, branch: 'main' } }))
            .toContain(`${name} · acme/payments`);
        expect(await read({ projectFilesSource: { target: { serverId: HOME_ID, machineId: 'machine-1' }, directory: '/srv/shop' } }))
            .toContain(`${name} · /srv/shop`);
    });

    it('keeps the Machine and its folder apart even when the folder is the root', async () => {
        const { useWorkflowPlace } = await import('./WorkflowProjectTargetControl');
        const place = async (directory: string, machineHomeDir?: string) => {
            const hook = await renderHook(() => useWorkflowPlace({ target: { machineId: 'machine-1', directory },
                machineName: 'Mac Studio', ...(machineHomeDir ? { machineHomeDir } : {}) }));
            const { summary } = hook.getCurrent();
            await hook.unmount();
            return summary;
        };
        expect(await place('/', '/Users/me')).toBe('Mac Studio · /');
        expect(await place('/Users/me/project', '/Users/me')).toBe('Mac Studio · ~/project');
        expect(await place('/Users/me/', '/Users/me')).toBe('Mac Studio · workspacePresentation.homeFolder');
        expect(await place('~\\')).toBe('Mac Studio · workspacePresentation.homeFolder');
    });

    it('labels a container project folder separately from managed no-folder', async () => {
        const { useWorkflowPlace } = await import('./WorkflowProjectTargetControl');
        const container = await renderHook(() => useWorkflowPlace({
            target: { machineId: 'machine-1', directory: { kind: 'devcontainerWorkspace' } },
            machineName: 'Dev Container',
        }));
        expect(container.getCurrent().summary).toBe('Dev Container · newSession.folder.containerProjectFolder');
        await container.unmount();
        const managed = await renderHook(() => useWorkflowPlace({
            target: { machineId: 'machine-1', directory: { kind: 'managed' } },
            machineName: 'Managed Machine',
        }));
        expect(managed.getCurrent().summary).toBe('Managed Machine · newSession.folder.noFolder');
        await managed.unmount();
    });
});
