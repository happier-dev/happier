import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { renderScreen } from '@/dev/testkit';
import type { WorkspaceSyncRelationshipSummary } from '@/sync/domains/sessionHandoff/workspaceSyncRelationshipModel';
import { resetWorkspaceSyncStatusStoreForTests } from '@/sync/domains/sessionHandoff/workspaceSyncStatusStore';
import { installSessionHandoffCommonModuleMocks } from '@/components/sessions/handoff/sessionHandoffTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const routerPushSpy = vi.hoisted(() => vi.fn());
const openDefaultDetailsSpy = vi.hoisted(() => vi.fn());
const mountedExecuteSpy = vi.hoisted(() => vi.fn());
const mountedExecution = vi.hoisted(() => ({ current: true }));

installSessionHandoffCommonModuleMocks({
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({ confirmResult: false }).module;
    },
    storage: async (importOriginal) => {
        const { createPartialStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
        return createPartialStorageModuleMock(importOriginal, {
                useWorkspaceRefs: () => [],
                useWorkspaceSyncRelationships: () => [],
                useMachineDisplayNamesById: () => ({}),
        });
    },
    text: async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
        translate: (key, params) => params ? `${key}:${JSON.stringify(params)}` : key,
    }),
});

vi.mock('@/components/approvals/useMountedActionExecution', () => ({
    useMountedActionExecution: () => ({ execute: mountedExecuteSpy, ready: true, isCurrent: () => mountedExecution.current }),
}));

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: routerPushSpy } }).module;
});

vi.mock('./openWorkspaceSyncRelationshipDetails', () => ({
    openWorkspaceSyncRelationshipDetails: openDefaultDetailsSpy,
}));

vi.mock('@/components/ui/lists/Item', () => ({
    Item: (props: React.PropsWithChildren<Record<string, unknown>>) => React.createElement(
        'Item',
        props,
        props.children,
        props.rightElement as React.ReactNode,
        props.bottomElement as React.ReactNode,
    ),
}));

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: Readonly<Record<string, unknown> & {
        trigger?: (state: Readonly<{ toggle: () => void }>) => React.ReactNode;
    }>) => React.createElement(
        'DropdownMenu',
        props,
        props.trigger?.({ toggle: () => undefined }),
    ),
}));

vi.mock('@/components/ui/buttons/IconButton', () => ({
    IconButton: (props: Record<string, unknown>) => React.createElement('IconButton', props),
}));

const desktopHostState = vi.hoisted(() => ({ isDesktop: false }));
const invokeDesktopHostSpy = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/utils/platform/desktopHost', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/platform/desktopHost')>(),
    isDesktopHost: () => desktopHostState.isDesktop,
    invokeDesktopHost: invokeDesktopHostSpy,
}));

function createSummary(
    conflictCount: number,
    mode: WorkspaceSyncRelationshipSummary['relationship']['mode'] = 'keep_both_in_sync',
): WorkspaceSyncRelationshipSummary {
    return {
        relationshipId: 'relationship-1',
        relationship: {
            v: 1,
            relationshipId: 'relationship-1',
            controllerMachineId: 'machine-alpha',
            alphaWorkspaceRefId: 'workspace-alpha',
            betaWorkspaceRefId: 'workspace-beta',
            mode,
            contentPolicy: {
                v: 1,
                selection: 'git_worktree',
                extraIgnorePatterns: [],
                extraIncludePatterns: [],
                policyDigest: 'sha256:test',
            },
            enabled: true,
            createdAtMs: 1,
            updatedAtMs: 2,
        },
        alpha: {
            workspaceRefId: 'workspace-alpha',
            workspaceRef: { id: 'workspace-alpha', serverId: 'server-1', machineId: 'machine-alpha', rootPath: '/alpha', label: 'Alpha', createdAtMs: 1 },
            label: 'Alpha',
            name: 'Alpha',
            machineName: 'Alpha Mac',
        },
        beta: {
            workspaceRefId: 'workspace-beta',
            workspaceRef: { id: 'workspace-beta', serverId: 'server-1', machineId: 'machine-beta', rootPath: '/beta', label: 'Beta', createdAtMs: 1 },
            label: 'Beta',
            name: 'Beta',
            machineName: 'Beta workstation',
        },
        status: {
            relationshipId: 'relationship-1',
            controllerMachineId: 'machine-alpha',
            state: conflictCount > 0 ? 'conflicted' : 'watching',
            alphaPath: '/alpha',
            betaPath: '/beta',
            mode,
            endpointStates: { alpha: null, beta: null },
            conflictCount,
            lastCycleObservedAtMs: 4,
        },
    };
}

const { WorkspaceSyncRelationshipRow, WorkspaceSyncRelationshipList } = await import('./WorkspaceSyncRelationshipList');

type RenderedScreen = Awaited<ReturnType<typeof renderScreen>>;
/** The row's secondary line: its folders (when machines lead the title) and its mode. */
function metaLineOf(screen: RenderedScreen): string {
    return screen.findByTestId('workspace-sync-relationship-relationship-1')?.props.subtitle as string;
}
/** The row's one status line, as presented. */
function statusOf(screen: RenderedScreen): Readonly<{ text: string; tone: string; action: string | null }> {
    return screen.findAll((node) => node.props.testID === 'workspace-sync-relationship-relationship-1-status' && 'model' in node.props)[0]?.props.model;
}

describe('WorkspaceSyncRelationshipRow', () => {
    // A failed lifecycle Action records its error in the shared status snapshot; no row test inherits another's.
    beforeEach(() => {
        mountedExecuteSpy.mockClear();
        resetWorkspaceSyncStatusStoreForTests();
    });

    it('publishes the complete row navigation inventory and retires its opaque addresses', async () => {
        const { serveActionHomes } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://sync-controls.test', accountId: 'account-a', currentAccount: true }],
            route: request => request.path === '/v1/kv/bulk' ? Response.json({ values: [] }) : undefined });
        let reader: CurrentUiContextReader | null = null;
        function Observe() { reader = useOptionalCurrentUiContextReader(); return null; }
        const { createCommittedFiberRenderCounter, readTestRendererRoot } = await import('@/dev/testkit/performance/committedFiberCounts');
        const counter = createCommittedFiberRenderCounter();
        let readRoot: ReturnType<typeof readTestRendererRoot> | undefined;
        const opened: string[] = [];
        const summary = createSummary(0);
        const onOpenDetails = (value: WorkspaceSyncRelationshipSummary) => { opened.push(value.relationshipId); };
        const tree = (unrelated: string) => <React.Profiler id="sync-row" onRender={() => { if (readRoot) counter.onCommitRoot(readRoot()); }}>
            <Observe /><span>{unrelated}</span><WorkspaceSyncRelationshipRow summary={summary} onOpenDetails={onOpenDetails} />
        </React.Profiler>;
        const screen = await renderMountedCurrentUiContext(tree('before'));
        readRoot = readTestRendererRoot(screen.tree.root);
        try {
            counter.start();
            await screen.update(tree('unrelated'));
            counter.stop();
            expect(counter.read().rendersFor(WorkspaceSyncRelationshipRow)).toBe(0);
            console.info('Sync unrelated-update row renders:', counter.read().rendersFor(WorkspaceSyncRelationshipRow));
            const current = reader!;
            expect(current.readCurrentUiContext()!.commands.map(row => row.title)).toEqual([
                `approvals.details: ${screen.findByTestId('workspace-sync-relationship-relationship-1')!.props.title}`,
            ]);
            const address = current.readCurrentUiContext()!.commands[0]!.id;
            const command = current.resolveCurrentUiCommand(address)!;
            if (command.command.kind !== 'hostLocal') throw new Error('Expected mounted local command');
            const mountedCommand = command.command;
            await act(async () => {
                expect(await mountedCommand.invoke({ signal: command.retirementSignal, context: { surface: 'agent' } })).toMatchObject({ ok: true });
            });
            expect(opened).toEqual(['relationship-1']);
            await act(async () => { screen.findByTestId('workspace-sync-relationship-relationship-1')!.props.onPress(); });
            expect(opened).toEqual(['relationship-1', 'relationship-1']);
            await screen.update(<Observe />);
            expect(current.readCurrentUiContext()!.commands).toEqual([]);
            expect(current.resolveCurrentUiCommand(address)).toBeNull();
            expect(command.retirementSignal.aborted).toBe(true);
        } finally { await screen.unmount(); await home.dispose(); }
    });

    it('routes termination through its Action even when a private modal would refuse', async () => {
        mountedExecuteSpy.mockResolvedValueOnce({ ok: true, result: { v: 1, relationshipId: 'relationship-1', terminated: true } });
        const screen = await renderScreen(<WorkspaceSyncRelationshipRow summary={createSummary(0)} />);
        const menu = screen.findAllByType('DropdownMenu')[0];

        await act(async () => { menu?.props.onSelect('terminate'); });
        expect(mountedExecuteSpy).toHaveBeenCalledWith('workspace.sync.relationship.terminate', {
            controllerMachineId: 'machine-alpha',
            relationshipId: 'relationship-1',
        });
    });

    it('shows the Sync owner refusal when the Action envelope has a generic code', async () => {
        const { Modal } = await import('@/modal');
        const { readActionFailureDetails } = await import('@/dev/testkit/fixtures/actionFailureDetails');
        vi.mocked(Modal.alert).mockClear();
        const screen = await renderScreen(<WorkspaceSyncRelationshipRow summary={createSummary(0)} />);
        const menu = screen.findAllByType('DropdownMenu')[0];

        mountedExecuteSpy.mockResolvedValueOnce({ ok: false, errorCode: 'credential_scope_denied', error: 'Request refused',
            failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'machine_manage_required', httpStatus: null } });
        await act(async () => { menu?.props.onSelect('enable'); });
        const alert = vi.mocked(Modal.alert);
        await vi.waitFor(() => expect(alert.mock.lastCall?.[1]).toBe('workspaceSync.error.manageRequired'));
        const details = alert.mock.lastCall?.[2]?.find(action => action.text === 'approvals.technicalDetails');
        expect(details?.onPress).toBeTypeOf('function');
        details?.onPress?.();
        expect(readActionFailureDetails(alert.mock.lastCall?.[1])).toMatchObject({
            code: 'credential_scope_denied', causeCode: 'machine_manage_required',
        });
    });

    it('presents nothing when the row left the list before its own Stop settled', async () => {
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.alert).mockClear();
        const screen = await renderScreen(<WorkspaceSyncRelationshipRow summary={createSummary(0)} />);
        const menu = screen.findAllByType('DropdownMenu')[0];

        // The daemon removes the relationship before its Stop settles, so the list drops the row and
        // retires the row's mounted Action interest; the cancelled settle is not a failed Stop.
        mountedExecuteSpy.mockImplementationOnce(async () => {
            mountedExecution.current = false;
            return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
        });
        try {
            await act(async () => { menu?.props.onSelect('terminate'); });
            expect(mountedExecuteSpy).toHaveBeenCalledWith('workspace.sync.relationship.terminate', expect.anything());
        } finally {
            mountedExecution.current = true;
        }
        expect(Modal.alert).not.toHaveBeenCalled();
    });

    it('opens general details from every row while keeping conflict attention and actions row-scoped', async () => {
        const openDetails = vi.fn();
        const openConflicts = vi.fn();
        const summary = createSummary(2);
        const screen = await renderScreen(
            <WorkspaceSyncRelationshipRow
                summary={summary}
                onOpenDetails={openDetails}
                onOpenConflicts={openConflicts}
            />,
        );

        const row = screen.findByTestId('workspace-sync-relationship-relationship-1');
        expect(row?.props.showChevron).toBe(true);
        expect(row?.props.rightElementOutsidePressable).toBe(true);
        await screen.pressByTestIdAsync('workspace-sync-relationship-relationship-1');
        expect(openDetails).toHaveBeenCalledWith(summary);
        expect(openConflicts).not.toHaveBeenCalled();

        // Conflicts are the row's status line, in tone, with Review as its one next step.
        expect(statusOf(screen)).toMatchObject({ text: 'workspaceSync.conflictCount:{"count":2}', tone: 'warn', action: 'review' });
        await act(async () => { screen.findAll((node) => node.props.testID === 'workspace-sync-relationship-relationship-1-status' && 'onReview' in node.props)[0]?.props.onReview(); });
        expect(openConflicts).toHaveBeenCalledWith(summary);
    });

    it('opens general details for a healthy relationship and does not invent conflict attention', async () => {
        const openDetails = vi.fn();
        const summary = createSummary(0);
        const screen = await renderScreen(
            <WorkspaceSyncRelationshipRow summary={summary} onOpenDetails={openDetails} />,
        );

        await screen.pressByTestIdAsync('workspace-sync-relationship-relationship-1');
        expect(openDetails).toHaveBeenCalledWith(summary);
        expect(statusOf(screen)).toMatchObject({ tone: 'quiet', action: null });
        expect(statusOf(screen).text).toContain('workspaceSync.state.watching');
    });

    it('omits Last checked when no cycle observation exists', async () => {
        const summary = createSummary(0);
        if (!summary.status) throw new Error('expected relationship status fixture');
        summary.status.lastCycleObservedAtMs = null;

        const screen = await renderScreen(<WorkspaceSyncRelationshipRow summary={summary} />);

        expect(statusOf(screen).text).not.toContain('workspaceSync.lastChecked');
    });

    it('uses one-way direction and machine display names for relationship and open actions', async () => {
        const summary = createSummary(0, 'keep_synced');
        const screen = await renderScreen(<WorkspaceSyncRelationshipRow summary={summary} />);

        // Plan 02 §5.2: the machines lead; the folders are the secondary line.
        expect(screen.findByTestId('workspace-sync-relationship-relationship-1')?.props.title).toBe('Alpha Mac → Beta workstation');
        expect(metaLineOf(screen)).toContain('Alpha → Beta');
        const menu = screen.findAllByType('DropdownMenu')[0];
        expect(menu?.props.items).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'open-alpha', title: 'workspaceSync.actions.openOnMachine:{"machine":"Alpha Mac"}' }),
            expect.objectContaining({ id: 'open-beta', title: 'workspaceSync.actions.openOnMachine:{"machine":"Beta workstation"}' }),
            expect.objectContaining({ id: 'terminate', title: 'workspaceSync.actions.terminate', destructive: true }),
        ]));
        // Stopping the link is set apart from the routine actions.
        expect(menu?.props.separateCategories).toBe(true);
        const items = menu?.props.items as ReadonlyArray<{ id: string; category?: string }>;
        expect(new Set(items.filter((item) => item.id !== 'terminate').map((item) => item.category))).toEqual(new Set(['link']));
        expect(items.at(-1)).toMatchObject({ id: 'terminate', category: 'stop' });
    });

    it('offers a link change only between folders on computers, not for a folder on a server', async () => {
        const summary = createSummary(0, 'keep_synced');
        const { machineId, ...alphaRef } = summary.alpha.workspaceRef as Readonly<{ id: string; serverId: string; machineId: string; rootPath: string; createdAtMs: number }>;
        const itemIds = (screen: RenderedScreen) => (screen.findAllByType('DropdownMenu')[0]?.props.items as ReadonlyArray<{ id: string }>).map(item => item.id);
        const screen = await renderScreen(<WorkspaceSyncRelationshipRow summary={summary} />);
        expect(itemIds(screen)).toContain('replace');
        await screen.update(<WorkspaceSyncRelationshipRow summary={{ ...summary, alpha: { ...summary.alpha, workspaceRef: {
            ...alphaRef, v: 2, kind: 'managed', managedId: 'guest', controller: { machineId, installationId: 'installation' } } } }} />);
        expect(itemIds(screen)).toContain('open-alpha');
        expect(itemIds(screen)).not.toContain('replace');
    });

    it('tells two folders on the same machine apart in the open actions', async () => {
        const summary = createSummary(0, 'keep_synced');
        const sameNameSummary = {
            ...summary,
            beta: { ...summary.beta, machineName: summary.alpha.machineName },
        };
        const screen = await renderScreen(<WorkspaceSyncRelationshipRow summary={sameNameSummary} />);

        const items = screen.findAllByType('DropdownMenu')[0]?.props.items as ReadonlyArray<{ id: string; title: string }>;
        const titles = items.filter((item) => item.id === 'open-alpha' || item.id === 'open-beta').map((item) => item.title);
        expect(new Set(titles).size).toBe(2);
        expect(titles[0]).toContain('Alpha');
        expect(titles[1]).toContain('Beta');
    });

    it('names the machine once when both folders live on the same machine', async () => {
        const summary = createSummary(0, 'keep_synced');
        const onOneMachine = {
            ...summary,
            serverId: 'server-1',
            beta: {
                ...summary.beta,
                workspaceRef: { id: 'workspace-beta', serverId: 'server-1', machineId: 'machine-alpha', rootPath: '/beta', label: 'Beta', createdAtMs: 1 },
                machineName: summary.alpha.machineName,
            },
        };
        const screen = await renderScreen(<WorkspaceSyncRelationshipRow summary={onOneMachine} />);

        expect(screen.findByTestId('workspace-sync-relationship-relationship-1')?.props.title).toBe('Alpha Mac');
        expect(metaLineOf(screen)).toContain('Alpha → Beta');
        expect(metaLineOf(screen)).not.toContain('Alpha Mac');
    });

    it('keeps a generic attention message for an unmapped daemon error code', async () => {
        const summary = createSummary(0);
        if (!summary.status) throw new Error('expected relationship status fixture');
        summary.status.errorCode = 'indeterminate';

        const screen = await renderScreen(<WorkspaceSyncRelationshipRow summary={summary} />);

        expect(statusOf(screen)).toMatchObject({ text: 'workspaceSync.error.needsAttention', tone: 'bad', action: 'retry' });
    });

    it.each([
        ['workspace_root_in_use', 'workspaceSync.error.rootInUse'],
        ['workspace_root_ownership_lost', 'workspaceSync.error.rootNoLongerAuthorized'],
    ])('shows a recovery step for a paused link with %s', async (errorCode, text) => {
        const summary = createSummary(0);
        if (!summary.status) throw new Error('Expected relationship status');
        const screen = await renderScreen(<WorkspaceSyncRelationshipRow
            summary={{ ...summary, status: { ...summary.status, state: 'paused', errorCode } }} />);

        expect(statusOf(screen)).toMatchObject({ text, action: 'retry' });
    });

    it('retries a paused link held for conflict recovery through Enable', async () => {
        mountedExecuteSpy.mockResolvedValueOnce({ ok: true, result: { v: 1, relationshipId: 'relationship-1', enabled: true } });
        const summary = createSummary(0);
        if (!summary.status) throw new Error('Expected relationship status');
        const screen = await renderScreen(<WorkspaceSyncRelationshipRow
            summary={{ ...summary, status: { ...summary.status, state: 'paused', errorCode: 'workspace_sync_recovery_needed' } }} />);

        await screen.pressByTestIdAsync('workspace-sync-relationship-relationship-1-status-retry');
        expect(mountedExecuteSpy).toHaveBeenCalledWith('workspace.sync.relationship.enable', {
            controllerMachineId: 'machine-alpha',
            relationshipId: 'relationship-1',
        });
        expect(statusOf(screen)).toMatchObject({ text: 'workspaceSync.error.conflictRecoveryNeeded', action: 'retry' });
    });

    it('starts a link again on Retry when its server was out of reach', async () => {
        mountedExecuteSpy.mockResolvedValueOnce({ ok: true, result: { v: 1, relationshipId: 'relationship-1', enabled: true } });
        const summary = createSummary(0);
        const screen = await renderScreen(<WorkspaceSyncRelationshipRow
            summary={{ ...summary, status: { ...summary.status!, state: 'error', errorCode: 'workspace_target_unavailable' } }} />);

        expect(statusOf(screen)).toMatchObject({ text: 'files.pane.workspaceUnavailableReason', action: 'retry' });
        const line = screen.findAll((node) => node.props.testID === 'workspace-sync-relationship-relationship-1-status' && 'model' in node.props)[0];
        await act(async () => { line?.props.onRetry(); });
        expect(mountedExecuteSpy).toHaveBeenCalledWith('workspace.sync.relationship.enable', {
            controllerMachineId: 'machine-alpha',
            relationshipId: 'relationship-1',
        });
    });

    it.each(['engine_problems', 'engine_error'])('uses Sync now on Retry for a running link reporting %s', async (errorCode) => {
        const summary = createSummary(0);
        if (!summary.status) throw new Error('Expected relationship status');
        const recoveredStatus = { ...summary.status, state: 'watching' };
        mountedExecuteSpy.mockResolvedValueOnce({ ok: true, result: { v: 1, relationshipId: summary.relationshipId, status: recoveredStatus } });
        const screen = await renderScreen(<WorkspaceSyncRelationshipRow
            summary={{ ...summary, status: { ...summary.status, state: 'error', errorCode } }} />);

        await screen.pressByTestIdAsync('workspace-sync-relationship-relationship-1-status-retry');
        expect(mountedExecuteSpy).toHaveBeenCalledWith('workspace.sync.relationship.flush', {
            controllerMachineId: 'machine-alpha',
            relationshipId: 'relationship-1',
        });
    });

    it('uses the existing details destination when its host surface has no pane callback', async () => {
        const summary = createSummary(0);
        const screen = await renderScreen(
            <WorkspaceSyncRelationshipRow summary={summary} localWorkspaceRefId="workspace-alpha" />,
        );

        await screen.pressByTestIdAsync('workspace-sync-relationship-relationship-1');
        expect(openDefaultDetailsSpy).toHaveBeenCalledWith(summary, 'workspace-alpha');
    });

    it('reveals only the endpoint rooted on this computer in the OS file manager', async () => {
        desktopHostState.isDesktop = true;
        invokeDesktopHostSpy.mockClear();
        mountedExecuteSpy.mockClear();
        const summary = createSummary(0);
        const screen = await renderScreen(
            <WorkspaceSyncRelationshipRow summary={summary} localMachineId="machine-alpha" />,
        );

        const menu = screen.findAllByType('DropdownMenu')[0];
        const items = menu?.props.items as ReadonlyArray<{ id: string; title: string }>;
        expect(items).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'reveal-alpha', title: 'workspaceSync.actions.openFolder:{"label":"Alpha Mac"}' }),
        ]));
        expect(items.some((item) => item.id === 'reveal-beta')).toBe(false);

        menu?.props.onSelect('reveal-alpha');
        expect(mountedExecuteSpy).toHaveBeenCalledWith('relay.runtime.open_path', { path: '/alpha' });
        expect(invokeDesktopHostSpy).not.toHaveBeenCalled();

        desktopHostState.isDesktop = false;
    });
});

describe('WorkspaceSyncRelationshipList', () => {
    it('opens Add machine from Project availability without creating a Session', async () => {
        const onAddMachine = vi.fn();
        const screen = await renderScreen(
            <WorkspaceSyncRelationshipList workspaceRefId="workspace-alpha" onAddMachine={onAddMachine} />,
        );

        await screen.pressByTestIdAsync('workspace-sync-add-machine');
        expect(onAddMachine).toHaveBeenCalledOnce();
    });

    it('says what sync does and offers only its action when nothing is linked yet', async () => {
        const screen = await renderScreen(
            <WorkspaceSyncRelationshipList workspaceRefId="workspace-alpha" onAddMachine={vi.fn()} />,
        );

        const text = screen.getTextContent();
        expect(text).toContain('workspaceSync.title');
        expect(text).toContain('workspaceSync.emptyDescription');
        expect(screen.findByTestId('workspace-sync-add-machine')).toBeTruthy();
        // No dead row beside the action, and no mechanism text under it.
        expect(screen.findByTestId('workspace-sync-none')).toBeNull();
        expect(text).not.toContain('workspaceSync.footer');
    });

    it('keeps a quiet empty line where no action can be offered', async () => {
        const screen = await renderScreen(<WorkspaceSyncRelationshipList />);

        expect(screen.findByTestId('workspace-sync-none')).toBeTruthy();
    });
});
