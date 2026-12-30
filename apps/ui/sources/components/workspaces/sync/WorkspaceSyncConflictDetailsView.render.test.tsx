import * as React from 'react';
import { StyleSheet } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceSyncConflictInspectRpcResultV1Schema } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';

import { createCapturingLegendListMock, pressTestInstance, pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { createWorkspaceSyncHarness, createWorkspaceSyncRelationshipsListFixture } from '@/dev/testkit/harness/workspaceSyncHarness';
import { applyProjectAccountRowsFixture, createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createWorkspaceSyncStatusWatchBoundary } from '@/dev/testkit/harness/workspaceSyncStatusWatchBoundary';

const statusWatches = createWorkspaceSyncStatusWatchBoundary();

const machineRpc = vi.hoisted(() => vi.fn());
const confirmResolution = vi.hoisted(() => vi.fn(async (_title: string, _body: string) => false));
const { module: capturedLegendList, state: legendListState } = createCapturingLegendListMock({ renderItems: true, renderItemLimit: 20 });
let includeThirdEndpoint = false;
let machineDisplayNames: Record<string, string> = {};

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
    return createTextModuleMock({ translate: key => key });
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { confirm: confirmResolution } }).module;
});
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@legendapp/list/react-native', async importOriginal => ({
    ...await importOriginal<typeof import('@legendapp/list/react-native')>(), ...capturedLegendList,
}));
const workspace = createWorkspaceSyncHarness(request => request.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_WATCH
    ? statusWatches.watch({ ...(request.payload as Readonly<{ sinceRevision?: number }>), signal: request.signal })
    : machineRpc(request));
await workspace.ready;
const { WorkspaceSyncConflictDetailsView } = await import('./WorkspaceSyncConflictDetailsView');

beforeEach(async () => { statusWatches.reset(); await workspace.reset(); });

const alpha = { kind: 'file' as const, digest: 'a'.repeat(40), executable: false, size: 3 };
const beta = { kind: 'file' as const, digest: 'b'.repeat(40), executable: true, size: 3 };
const conflict = (path: string, relationshipId = 'link-1') => ({ relationshipId, path,
    alpha: { kind: 'file', digest: alpha.digest, size: alpha.size },
    beta: { kind: 'file', digest: beta.digest, size: beta.size },
});

function inspection(path: string, previewWorkspaceRefId?: string) {
    return {
        controllerMachineId: 'machine-a', hubWorkspaceRefId: 'hub', path,
        endpoints: [
            { workspaceRefId: 'hub', outcome: 'observed', observation: alpha, selections: [] },
            { workspaceRefId: 'spoke', outcome: 'observed', observation: beta, selections: [] },
        ],
        versions: [
            { endpointWorkspaceRefIds: ['hub'], entry: alpha,
                ...(previewWorkspaceRefId === 'hub' ? { preview: { workspaceRefId: 'hub', preview: { status: 'text', text: 'one', digest: alpha.digest, size: 3 } } } : {}) },
            { endpointWorkspaceRefIds: ['spoke'], entry: beta,
                ...(previewWorkspaceRefId === 'spoke' ? { preview: { workspaceRefId: 'spoke', preview: { status: 'text', text: 'two', digest: beta.digest, size: 3 } } } : {}) },
        ],
        coverage: { complete: true },
    };
}

afterEach(async () => {
    standardCleanup();
    vi.unstubAllGlobals();
    legendListState.reset();
    legendListState.refHandle.scrollToOffset.mockReset();
    machineRpc.mockReset();
    confirmResolution.mockClear();
    includeThirdEndpoint = false;
    machineDisplayNames = {};
    await workspace.dispose();
    statusWatches.reset();
});

describe('workspace conflict comparison', () => {
    it('updates the open conflict surface after an engine-only change without a Machine publication', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        let visibility = 'visible';
        const document = new EventTarget();
        Object.defineProperty(document, 'visibilityState', { get: () => visibility });
        vi.stubGlobal('document', document);
        let currentPath = 'before.txt';
        let cycle = 1;
        const currentStatuses = () => [{
            relationshipId: 'link-1', controllerMachineId: 'machine-a', state: 'conflicted' as const,
            alphaPath: '/hub', betaPath: '/spoke', mode: 'keep_both_in_sync' as const,
            endpointStates: { alpha: null, beta: null }, conflictCount: 1, lastCycleObservedAtMs: cycle,
        }];
        machineRpc.mockImplementation(async (input: { machineId: string; method: string; payload: { path?: string; preview?: { workspaceRefId: string } } }) => {
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST) return createWorkspaceSyncRelationshipsListFixture(currentStatuses(), input.machineId);
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST) return {
                status: 'page', relationshipId: 'link-1', totalCount: 1, nextCursor: null, conflicts: [conflict(currentPath)],
            };
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT) {
                return inspection(input.payload.path ?? currentPath, input.payload.preview?.workspaceRefId);
            }
            throw new Error(`Unexpected RPC ${input.method}`);
        });
        try {
            const screen = await renderScreen(<WorkspaceSyncConflictDetailsView resource={{
                kind: 'workspaceSyncConflicts', hubWorkspaceRefId: 'hub', workspaceRefId: 'spoke',
                controllerMachineId: 'machine-a', serverId: workspace.serverId,
            }} />);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('before.txt'));
            currentPath = 'after.txt';
            cycle = 2;
            await act(async () => { statusWatches.publish(currentStatuses()); await vi.advanceTimersByTimeAsync(0); });
            expect(screen.getTextContent()).toContain('after.txt');
            expect(screen.getTextContent()).not.toContain('before.txt');

            await act(async () => {
                visibility = 'hidden';
                document.dispatchEvent(new Event('visibilitychange'));
            });
            const readsWhileVisible = machineRpc.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST).length;
            expect(statusWatches.parkedCount()).toBe(0);
            currentPath = 'returned.txt';
            cycle = 3;
            statusWatches.publish(currentStatuses());
            await act(async () => { await vi.advanceTimersByTimeAsync(600_000); });
            expect(machineRpc.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST)).toHaveLength(readsWhileVisible);
            await act(async () => {
                visibility = 'visible';
                document.dispatchEvent(new Event('visibilitychange'));
            });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('returned.txt'));
            await screen.unmount();
        } finally {
            vi.useRealTimers();
        }
    });

    it('retires the observer of an unanswered resolution when the conflict view unmounts', async () => {
        let resolutionSignal: AbortSignal | undefined;
        machineRpc.mockImplementation(async (input: { method: string; signal: AbortSignal;
            payload: { path?: string; preview?: { workspaceRefId: string } } }) => {
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST) return createWorkspaceSyncRelationshipsListFixture([]);
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST) return {
                status: 'page', relationshipId: 'link-1', totalCount: 1, nextCursor: null, conflicts: [conflict('first.txt')],
            };
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT) {
                return inspection(input.payload.path ?? 'first.txt', input.payload.preview?.workspaceRefId);
            }
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE) {
                resolutionSignal = input.signal;
                return await new Promise((_resolve, reject) => input.signal.addEventListener('abort',
                    () => reject(new Error('aborted')), { once: true }));
            }
            throw new Error(`Unexpected RPC ${input.method}`);
        });
        const screen = await renderScreen(<WorkspaceSyncConflictDetailsView resource={{
            kind: 'workspaceSyncConflicts', hubWorkspaceRefId: 'hub', workspaceRefId: 'spoke',
            controllerMachineId: 'machine-a', serverId: workspace.serverId, initialPath: 'first.txt',
        }} />);
        await vi.waitFor(() => expect(screen.find((node) => node.props.title === 'workspaceSync.review.useNamedVersion').props.disabled).toBe(false));
        confirmResolution.mockResolvedValueOnce(true);
        act(() => { pressTestInstance(screen.find(node => node.props.title === 'workspaceSync.review.useNamedVersion'), 'submit reviewed version'); });
        await vi.waitFor(() => expect(resolutionSignal).toBeDefined());
        await screen.unmount();
        expect(resolutionSignal?.aborted).toBe(true);
        expect(machineRpc.mock.calls.filter(([input]) => input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE)).toHaveLength(1);
    });
    it('navigates the named version group with arrows and presents ineligible targets as information', async () => {
        includeThirdEndpoint = true;
        await workspace.seedProject({ includeThirdEndpoint });
        machineRpc.mockImplementation(async (input: { method: string; payload: { path?: string; relationshipId?: string; preview?: { workspaceRefId: string } } }) => {
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST) return createWorkspaceSyncRelationshipsListFixture([]);
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST) {
                const relationshipId = input.payload.relationshipId ?? 'link-1';
                return { status: 'page', relationshipId, totalCount: 1, nextCursor: null, conflicts: [conflict('first.txt', relationshipId)] };
            }
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT) {
                const pair = inspection(input.payload.path ?? 'first.txt', input.payload.preview?.workspaceRefId);
                return { ...pair,
                    endpoints: [...pair.endpoints, { workspaceRefId: 'third', outcome: 'observed', observation: alpha, selections: [] }],
                    versions: [{ ...pair.versions[0], endpointWorkspaceRefIds: ['hub', 'third'] }, pair.versions[1]],
                };
            }
            throw new Error(`Unexpected RPC ${input.method}`);
        });
        const focusByName = new Map<string, ReturnType<typeof vi.fn>>();
        const { WorkspaceSyncConflictDetailsView } = await import('./WorkspaceSyncConflictDetailsView');
        const screen = await renderScreen(<WorkspaceSyncConflictDetailsView resource={{
            kind: 'workspaceSyncConflicts', hubWorkspaceRefId: 'hub', workspaceRefId: 'spoke',
            controllerMachineId: 'machine-a', serverId: workspace.serverId, initialPath: 'first.txt',
        }} />, { createNodeMock: (element) => {
            const props = element.props;
            if (element.type !== 'Pressable' || typeof props !== 'object' || props === null
                || !('role' in props) || props.role !== 'radio'
                || !('accessibilityLabel' in props) || typeof props.accessibilityLabel !== 'string') return {};
            const focus = vi.fn();
            focusByName.set(props.accessibilityLabel, focus);
            return { focus };
        } });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('workspaceSync.review.chooseTargets'));

        const group = screen.findAll((node) => typeof node.type === 'string' && node.props.role === 'radiogroup');
        expect(group).toHaveLength(1);
        expect(group[0]?.props['aria-label']).toBe('workspaceSync.review.versions');
        const radios = () => screen.findAll((node) => typeof node.type === 'string' && node.props.role === 'radio');
        expect(radios().map((row) => row.props['aria-checked'])).toEqual([true, false]);
        expect(radios().map((row) => row.props.tabIndex)).toEqual([0, -1]);

        const ineligible = screen.findAll((node) => node.props.mode === 'info'
            && typeof node.props.title === 'string' && node.props.title.includes('/third'));
        expect(ineligible.length).toBeGreaterThan(0);
        for (const row of ineligible) {
            expect(row.findAll((node) => typeof node.type === 'string' && node.props.role === 'checkbox')).toHaveLength(0);
            expect(row.findAll((node) => typeof node.type === 'string' && node.props['aria-checked'] !== undefined)).toHaveLength(0);
        }

        const event = { key: 'ArrowDown', nativeEvent: { key: 'ArrowDown' }, preventDefault: vi.fn(), stopPropagation: vi.fn() };
        await act(async () => { radios()[0]?.props.onKeyDown?.(event); });
        expect(event.preventDefault).toHaveBeenCalledOnce();
        expect(event.stopPropagation).toHaveBeenCalledOnce();
        expect(radios().map((row) => row.props['aria-checked'])).toEqual([false, true]);
        expect(radios().map((row) => row.props.tabIndex)).toEqual([-1, 0]);
        expect([...focusByName.entries()].find(([name]) => name.includes('/spoke'))?.[1]).toHaveBeenCalledOnce();
        await screen.unmount();
    });

    it('renders paged paths and keeps the selected comparison through compact and wide layouts', async () => {
        machineDisplayNames = { 'machine-a': 'workspace-sync-browser-qa-44e44982-121d-4b9d-9666-bbe9b62ea2ff' };
        await workspace.seedProject({ machineDisplayNames });
        let refreshed = false;
        machineRpc.mockImplementation(async (input: { method: string; payload: { cursor?: string; path?: string; preview?: { workspaceRefId: string } } }) => {
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST) return createWorkspaceSyncRelationshipsListFixture([]);
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST) {
                return input.payload.cursor
                    ? { status: 'page', relationshipId: 'link-1', totalCount: 2, nextCursor: null, conflicts: [conflict('second.txt')] }
                    : refreshed
                        ? { status: 'page', relationshipId: 'link-1', totalCount: 2, nextCursor: null, conflicts: [conflict('first.txt'), conflict('second.txt')] }
                        : { status: 'page', relationshipId: 'link-1', totalCount: 2, nextCursor: 'page-2', conflicts: [conflict('first.txt')] };
            }
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT) {
                return inspection(input.payload.path ?? 'first.txt', input.payload.preview?.workspaceRefId);
            }
            throw new Error(`Unexpected RPC ${input.method}`);
        });
        const { WorkspaceSyncConflictDetailsView } = await import('./WorkspaceSyncConflictDetailsView');
        const screen = await renderScreen(<WorkspaceSyncConflictDetailsView resource={{
            kind: 'workspaceSyncConflicts', hubWorkspaceRefId: 'hub', workspaceRefId: 'spoke',
            controllerMachineId: 'machine-a', serverId: workspace.serverId,
        }} />);
        await vi.waitFor(() => expect(machineRpc.mock.calls.map(([input]) => input.method)).toContain(RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST));
        await vi.waitFor(() => expect(legendListState.props?.data.map((row: { path: string }) => row.path)).toEqual(['first.txt']));
        expect(screen.getTextContent()).toContain('first.txt');

        const more = screen.find((node) => typeof node.props.title === 'string' && node.props.title.includes('workspaceSync.review.moreOnLink'));
        await pressTestInstanceAsync(more, 'load next conflict page');
        await vi.waitFor(() => expect(legendListState.props?.data.map((row: { path: string }) => row.path)).toEqual(['first.txt', 'second.txt']));
        expect(screen.getTextContent()).toContain('second.txt');
        await act(async () => { legendListState.props.onScroll({ nativeEvent: { contentOffset: { y: 200 } } }); });

        const first = screen.find((node) => node.props.title === 'first.txt' && typeof node.props.onPress === 'function');
        expect(first.props.copy).toBe('first.txt');
        await pressTestInstanceAsync(first, 'first conflict path');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('workspaceSync.review.comparison'));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('one'));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('two'));
        expect(screen.findAll((node) => node.props.title === 'workspaceSync.review.useNamedVersion')).toHaveLength(1);
        await pressTestInstanceAsync(screen.find((node) => node.props.title === 'workspaceSync.review.useNamedVersion'), 'review selected version');
        expect(confirmResolution).toHaveBeenCalledTimes(1);
        const confirmation = confirmResolution.mock.calls[0]?.[1];
        expect(confirmation).toContain('workspaceSync.review.regular');
        expect(confirmation).toContain('workspaceSync.review.executable');

        const pane = screen.find((node) => typeof node.props.onLayout === 'function');
        await act(async () => { pane.props.onLayout({ nativeEvent: { layout: { width: 1000 } } }); });
        expect(StyleSheet.flatten(legendListState.props.style)).toMatchObject({ width: 320 });
        expect(screen.getTextContent()).toContain('first.txt');
        expect(screen.getTextContent()).toContain('second.txt');
        expect(screen.getTextContent()).toContain('workspaceSync.review.comparison');
        await act(async () => { pane.props.onLayout({ nativeEvent: { layout: { width: 600 } } }); });
        expect(StyleSheet.flatten(legendListState.props.style)).toMatchObject({ display: 'none' });
        const useVersion = screen.find((node) => node.props.title === 'workspaceSync.review.useNamedVersion');
        expect(screen.getTextContent()).toContain(machineDisplayNames['machine-a']);
        expect(useVersion.props.accessibilityLabel).toBe('workspaceSync.review.useNamedVersion');
        expect(useVersion.props.titleNumberOfLines).toBe('complete');
        const useVersionText = screen.find((node) => node.props.children === 'workspaceSync.review.useNamedVersion'
            && Object.hasOwn(node.props, 'numberOfLines'));
        expect(useVersionText.props.numberOfLines).toBeUndefined();
        expect(useVersionText.props.allowFontScaling).not.toBe(false);
        expect(screen.getTextContent()).toContain('workspaceSync.review.comparison');
        expect(screen.getTextContent()).toContain('one');
        expect(screen.getTextContent()).toContain('two');

        const refresh = screen.findAll((node) => node.props.accessibilityLabel === 'workspaceSync.actions.refresh' && typeof node.props.onPress === 'function')[0];
        const inspectionCount = machineRpc.mock.calls.filter(([input]) => input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT).length;
        refreshed = true;
        await pressTestInstanceAsync(refresh, 'refresh selected comparison');
        await vi.waitFor(() => expect(machineRpc.mock.calls.filter(([input]) => input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT).length).toBeGreaterThan(inspectionCount));
        expect(screen.getTextContent()).toContain('one');
        expect(screen.getTextContent()).toContain('two');
        expect(screen.getTextContent()).toContain('first.txt');
        expect(legendListState.props?.data).toHaveLength(2);
        const scrollCompletion: { current?: () => void } = {};
        legendListState.refHandle.scrollToOffset.mockImplementationOnce(() => new Promise<void>((resolve) => { scrollCompletion.current = resolve; }));
        const requestFrame = vi.fn((callback: FrameRequestCallback) => { callback(0); return 1; });
        vi.stubGlobal('requestAnimationFrame', requestFrame);
        vi.stubGlobal('cancelAnimationFrame', vi.fn());
        const back = screen.find((node) => node.props.accessibilityLabel === 'common.back' && typeof node.props.onPress === 'function');
        act(() => { pressTestInstance(back, 'return to conflict paths'); });
        expect(StyleSheet.flatten(legendListState.props.style)).not.toMatchObject({ display: 'none' });
        expect(legendListState.refHandle.scrollToOffset).toHaveBeenCalledWith({ offset: 200, animated: false });
        expect(requestFrame).not.toHaveBeenCalled();
        await act(async () => { scrollCompletion.current?.(); });
        expect(requestFrame).toHaveBeenCalledOnce();
        await screen.unmount();
    });

    it('names a server folder by its server, never by an id', async () => {
        const { storage } = await import('@/sync/domains/state/storage');
        const controller = { machineId: 'machine-a', installationId: 'installation-a' };
        const seeded = storage.getState().projectAccountRows;
        applyProjectAccountRowsFixture(storage, { relationships: [...(seeded?.relationships ?? [])],
            workspaceRefs: (seeded?.workspaceRefs ?? []).map(ref => ref.id === 'hub'
                ? { v: 2 as const, kind: 'managed' as const, id: 'hub', serverId: ref.serverId, managedId: 'server-1', controller, rootPath: '/hub', createdAtMs: 1 } : ref) });
        const provider = { pluginId: 'happier.machine.ssh', localId: 'ssh' };
        workspace.home.answer(workspace.serverId, `POST ${managedMachineActionEndpointPathV1('machines.managed.list')}`, { body: { machines: [ManagedMachineV1Schema.parse({
            id: 'server-1', homeId: workspace.serverIdentityId, custodianAccountId: workspace.accountId,
            launch: { provider, schemaVersion: 1, name: 'Walk server', choices: {} }, controller, enrolledMachineId: 'server-machine', allocation: 'bound',
            resource: { contributionRef: provider, schemaVersion: 1, value: {} }, bootstrapInstalled: true,
            creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
            observation: { availability: 'present', power: 'running', storage: 'retained', observedAt: 1 },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false })] } });
        machineRpc.mockImplementation(async (input: { method: string; payload: { path?: string; preview?: { workspaceRefId: string } } }) => {
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST) return createWorkspaceSyncRelationshipsListFixture([]);
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST) return { status: 'page', relationshipId: 'link-1', totalCount: 1,
                nextCursor: null, conflicts: [conflict('first.txt')] };
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT) return inspection(input.payload.path ?? 'first.txt', input.payload.preview?.workspaceRefId);
            throw new Error(`Unexpected RPC ${input.method}`);
        });
        const screen = await renderScreen(<WorkspaceSyncConflictDetailsView resource={{ kind: 'workspaceSyncConflicts', hubWorkspaceRefId: 'hub',
            workspaceRefId: 'spoke', controllerMachineId: 'machine-a', serverId: workspace.serverId, initialPath: 'first.txt' }} />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Walk server · /hub'));
        expect(screen.getTextContent()).not.toContain('hub · /hub');
        await screen.unmount();
    });
    it('names a link whose status read failed the way its row does, never as still checking', async () => {
        machineRpc.mockImplementation(async (input: { method: string }) => {
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST) throw new Error('controller unreachable');
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST) {
                return { status: 'page', relationshipId: 'link-1', totalCount: 0, nextCursor: null, conflicts: [] };
            }
            throw new Error(`Unexpected RPC ${input.method}`);
        });
        const screen = await renderScreen(<WorkspaceSyncConflictDetailsView resource={{
            kind: 'workspaceSyncConflicts', hubWorkspaceRefId: 'hub', workspaceRefId: 'spoke',
            controllerMachineId: 'machine-a', serverId: workspace.serverId,
        }} />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('workspaceSync.state.controllerUnavailable'));
        expect(screen.getTextContent()).not.toContain('workspaceSync.state.loading');
        await screen.unmount();
    });

    it('does not present observations from the previous controller when the active scope changes', async () => {
        machineRpc.mockImplementation(async (input: { method: string; machineId: string; payload: { path?: string; preview?: { workspaceRefId: string } } }) => {
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST) return createWorkspaceSyncRelationshipsListFixture([]);
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST) {
                return { status: 'page', relationshipId: 'link-1', totalCount: 1, nextCursor: null, conflicts: [conflict('first.txt')] };
            }
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT) {
                if (input.machineId === 'machine-z') return new Promise(() => {});
                return inspection(input.payload.path ?? 'first.txt', input.payload.preview?.workspaceRefId);
            }
            throw new Error(`Unexpected RPC ${input.method}`);
        });
        const { WorkspaceSyncConflictDetailsView } = await import('./WorkspaceSyncConflictDetailsView');
        const resource = { kind: 'workspaceSyncConflicts' as const, hubWorkspaceRefId: 'hub',
            workspaceRefId: 'spoke', controllerMachineId: 'machine-a', serverId: workspace.serverId, initialPath: 'first.txt' };
        const screen = await renderScreen(<WorkspaceSyncConflictDetailsView resource={resource} />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('workspaceSync.review.versions'));
        await screen.update(<WorkspaceSyncConflictDetailsView resource={{ ...resource,
            hubWorkspaceRefId: 'other-hub', controllerMachineId: 'machine-z', workspaceRefId: 'other-ref',
        }} />);
        expect(screen.getTextContent()).not.toContain('workspaceSync.review.versions');
        await screen.unmount();
    });

    it('reobserves the first conflict page on reopened demand while retaining the last loaded rows', async () => {
        let pageReads = 0;
        const refreshCompletion: { current?: (value: unknown) => void } = {};
        machineRpc.mockImplementation(async (input: { method: string }) => {
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST) return createWorkspaceSyncRelationshipsListFixture([]);
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST) {
                pageReads += 1;
                return pageReads === 1
                    ? { status: 'page', relationshipId: 'link-1', totalCount: 2, nextCursor: 'old-cursor', conflicts: [conflict('old.txt')] }
                    : new Promise((resolve) => { refreshCompletion.current = resolve; });
            }
            throw new Error(`Unexpected RPC ${input.method}`);
        });
        const { WorkspaceSyncConflictDetailsView } = await import('./WorkspaceSyncConflictDetailsView');
        const resource = { kind: 'workspaceSyncConflicts' as const, hubWorkspaceRefId: 'hub',
            workspaceRefId: 'spoke', controllerMachineId: 'machine-a', serverId: workspace.serverId };
        const first = await renderScreen(<WorkspaceSyncConflictDetailsView resource={resource} />);
        await vi.waitFor(() => expect(first.getTextContent()).toContain('old.txt'));
        await first.unmount();

        const reopened = await renderScreen(<WorkspaceSyncConflictDetailsView resource={resource} />);
        await vi.waitFor(() => expect(pageReads).toBe(2));
        expect(reopened.getTextContent()).toContain('old.txt');
        expect(reopened.find((node) => typeof node.props.title === 'string'
            && node.props.title.includes('workspaceSync.review.moreOnLink')).props.disabled).toBe(true);
        await act(async () => { refreshCompletion.current?.({ status: 'page', relationshipId: 'link-1', totalCount: 1,
            nextCursor: null, conflicts: [conflict('new.txt')] }); });
        await vi.waitFor(() => expect(reopened.getTextContent()).toContain('new.txt'));
        expect(reopened.getTextContent()).not.toContain('old.txt');
        await reopened.unmount();
    });

    it('requires an explicit destination choice in a three-endpoint set and names untouched workspaces in confirmation', async () => {
        includeThirdEndpoint = true;
        await workspace.seedProject({ includeThirdEndpoint });
        machineRpc.mockImplementation(async (input: { method: string; payload: { relationshipId?: string; path?: string; preview?: { workspaceRefId: string } } }) => {
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST) return createWorkspaceSyncRelationshipsListFixture([]);
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST) {
                const relationshipId = input.payload.relationshipId ?? 'link-1';
                return { status: 'page', relationshipId, totalCount: 1, nextCursor: null, conflicts: [conflict('first.txt', relationshipId)] };
            }
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT) {
                const pair = inspection(input.payload.path ?? 'first.txt', input.payload.preview?.workspaceRefId);
                const third = { kind: 'file' as const, digest: 'c'.repeat(40), executable: false, size: 3 };
                return { ...pair,
                    endpoints: [...pair.endpoints, { workspaceRefId: 'third', outcome: 'observed', observation: third, selections: [] }],
                    versions: [...pair.versions, { endpointWorkspaceRefIds: ['third'], entry: third }],
                };
            }
            throw new Error(`Unexpected RPC ${input.method}`);
        });
        const { WorkspaceSyncConflictDetailsView } = await import('./WorkspaceSyncConflictDetailsView');
        const screen = await renderScreen(<WorkspaceSyncConflictDetailsView resource={{
            kind: 'workspaceSyncConflicts', hubWorkspaceRefId: 'hub', workspaceRefId: 'spoke',
            controllerMachineId: 'machine-a', serverId: workspace.serverId, initialPath: 'first.txt',
        }} />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('workspaceSync.review.chooseTargets'));
        expect(screen.findAll((node) => node.props.title === 'workspaceSync.review.compareNamedVersion'
            && typeof node.props.onPress === 'function')).toHaveLength(2);
        expect(screen.find((node) => node.props.title === 'workspaceSync.review.useNamedVersion').props.disabled).toBe(true);
        const target = screen.find((node) => node.props.accessibilityRole === 'checkbox'
            && typeof node.props.title === 'string' && node.props.title.includes('/spoke'));
        await pressTestInstanceAsync(target, 'choose spoke destination');
        expect(screen.find((node) => node.props.title === 'workspaceSync.review.useNamedVersion').props.disabled).toBe(false);
        await pressTestInstanceAsync(screen.find((node) => node.props.title === 'workspaceSync.review.useNamedVersion'), 'review chosen destination');
        const confirmation = confirmResolution.mock.calls[0]?.[1];
        expect(confirmation).toContain('/spoke');
        expect(confirmation).toContain('/third');
        expect(confirmation).toContain('workspaceSync.review.notSelected');
        const { buildReviewedWorkspaceSyncResolution } = await import('@/sync/domains/sessionHandoff/workspaceSyncConflictReviewModel');
        const inspected = WorkspaceSyncConflictInspectRpcResultV1Schema.parse({ ...inspection('first.txt'),
            endpoints: [...inspection('first.txt').endpoints, { workspaceRefId: 'third', outcome: 'observed' as const,
                observation: { kind: 'file' as const, digest: 'c'.repeat(40), executable: false, size: 3 }, selections: [] }],
            versions: [...inspection('first.txt').versions, { endpointWorkspaceRefIds: ['third'],
                entry: { kind: 'file' as const, digest: 'c'.repeat(40), executable: false, size: 3 } }],
        });
        const approvedRequest = buildReviewedWorkspaceSyncResolution({ inspection: inspected,
            sourceWorkspaceRefId: 'hub', selectedTargetWorkspaceRefIds: ['spoke'], relationshipIds: ['link-1', 'link-2'] });
        expect(approvedRequest).not.toBeNull();
        if (approvedRequest) {
            await screen.update(<WorkspaceSyncConflictDetailsView resource={{
                kind: 'workspaceSyncConflicts', hubWorkspaceRefId: 'hub', workspaceRefId: 'spoke',
                controllerMachineId: 'machine-a', serverId: workspace.serverId, initialPath: 'first.txt',
            }} approvedRequest={approvedRequest} embedded />);
            expect(screen.getTextContent()).toContain('workspaceSync.review.notSelected');
            expect(screen.findAll((node) => typeof node.type === 'string' && node.props.role === 'radio')).toHaveLength(0);
            expect(screen.findAll((node) => typeof node.type === 'string' && node.props['aria-checked'] !== undefined)).toHaveLength(0);
        }
        const keepRequest = buildReviewedWorkspaceSyncResolution({ inspection: WorkspaceSyncConflictInspectRpcResultV1Schema.parse({
            ...inspected, preservationOptions: [{ status: 'available',
                source: { workspaceRefId: 'spoke', expected: beta },
                destination: { workspaceRefId: 'hub', path: 'first.happier-conflict.txt', expected: { kind: 'missing' } },
                consequence: { propagatingToWorkspaceRefIds: [] },
            }],
        }), sourceWorkspaceRefId: 'hub', selectedTargetWorkspaceRefIds: ['spoke'],
        relationshipIds: ['link-1', 'link-2'], strategy: 'keep_both' });
        expect(keepRequest).not.toBeNull();
        if (keepRequest) {
            await screen.update(<WorkspaceSyncConflictDetailsView resource={{
                kind: 'workspaceSyncConflicts', hubWorkspaceRefId: 'hub', workspaceRefId: 'spoke',
                controllerMachineId: 'machine-a', serverId: workspace.serverId, initialPath: 'first.txt',
            }} approvedRequest={keepRequest} embedded />);
            expect(screen.find((node) => node.props.title === 'workspaceSync.review.preserveAt').props.copy)
                .toBe('first.happier-conflict.txt');
        }
        await screen.unmount();
    });

    it('keeps the reviewed comparison and explains a destination refusal after access is lowered', async () => {
        let accessLowered = false;
        machineRpc.mockImplementation(async (input: { method: string; payload: { path?: string; preview?: { workspaceRefId: string } } }) => {
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST) return createWorkspaceSyncRelationshipsListFixture([]);
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST) {
                return { status: 'page', relationshipId: 'link-1', totalCount: 1, nextCursor: null, conflicts: [conflict('first.txt')] };
            }
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT) {
                const reviewed = inspection(input.payload.path ?? 'first.txt', input.payload.preview?.workspaceRefId);
                if (!accessLowered) return reviewed;
                return { ...reviewed, endpoints: [reviewed.endpoints[0], { workspaceRefId: 'spoke',
                    outcome: 'revoked', selections: [] }], versions: reviewed.versions.slice(0, 1), coverage: { complete: false } };
            }
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE && accessLowered) {
                return { endpoints: [{ workspaceRefId: 'spoke', status: 'failed', errorCode: 'workspace_copy_not_owned' }] };
            }
            throw new Error(`Unexpected RPC ${input.method}`);
        });
        const screen = await renderScreen(<WorkspaceSyncConflictDetailsView resource={{
            kind: 'workspaceSyncConflicts', hubWorkspaceRefId: 'hub', workspaceRefId: 'spoke',
            controllerMachineId: 'machine-a', serverId: workspace.serverId, initialPath: 'first.txt',
        }} />);
        const useVersion = () => screen.find((node) => node.props.title === 'workspaceSync.review.useNamedVersion');
        await vi.waitFor(() => {
            expect(useVersion().props.disabled).toBe(false);
            expect(screen.getTextContent()).toContain('one');
            expect(screen.getTextContent()).toContain('two');
        });
        accessLowered = true;
        confirmResolution.mockResolvedValueOnce(true);
        await pressTestInstanceAsync(useVersion(), 'submit reviewed version');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('workspaceSync.review.result'));
        const text = screen.getTextContent();
        expect.soft(text).toContain('workspaceSync.error.requesterAccessUnavailable');
        expect.soft(text).not.toContain('workspace_copy_not_owned');
        expect.soft(text).toContain('one');
        expect.soft(text).toContain('two');
        expect(screen.find((node) => node.props.title === 'workspaceSync.review.inspectCurrentVersions')).toBeDefined();
        await screen.unmount();
    });

    it('keeps a failed review visible until an explicit successful reinspection permits a new choice', async () => {
        let holdReinspection = false;
        const reinspectionCompletion: { current?: (value: unknown) => void } = {};
        machineRpc.mockImplementation(async (input: { machineId: string; method: string; payload: { path?: string; preview?: { workspaceRefId: string } } }) => {
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST) return createWorkspaceSyncRelationshipsListFixture([]);
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST) {
                return { status: 'page', relationshipId: 'link-1', totalCount: 1, nextCursor: null, conflicts: [conflict('first.txt')] };
            }
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT) {
                if (holdReinspection && !input.payload.preview) return new Promise((resolve) => { reinspectionCompletion.current = resolve; });
                return inspection(input.payload.path ?? 'first.txt', input.payload.preview?.workspaceRefId);
            }
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE) throw new Error('Endpoint offline');
            throw new Error(`Unexpected RPC ${input.method}`);
        });
        const { WorkspaceSyncConflictDetailsView } = await import('./WorkspaceSyncConflictDetailsView');
        const screen = await renderScreen(<WorkspaceSyncConflictDetailsView resource={{
            kind: 'workspaceSyncConflicts', hubWorkspaceRefId: 'hub', workspaceRefId: 'spoke',
            controllerMachineId: 'machine-a', serverId: workspace.serverId, initialPath: 'first.txt',
        }} />);
        await vi.waitFor(() => expect(screen.find((node) => node.props.title === 'workspaceSync.review.useNamedVersion').props.disabled).toBe(false));
        confirmResolution.mockResolvedValueOnce(true);
        await pressTestInstanceAsync(screen.find((node) => node.props.title === 'workspaceSync.review.useNamedVersion'), 'submit reviewed version');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('common.requestFailed'));
        expect(machineRpc.mock.calls.filter(([input]) => input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE)).toHaveLength(1);
        expect(screen.findAll((node) => node.props.title === 'workspaceSync.review.useNamedVersion')).toHaveLength(0);
        expect(screen.getTextContent()).toContain('one');
        holdReinspection = true;
        const inspectAgain = screen.find((node) => node.props.title === 'workspaceSync.review.inspectCurrentVersions');
        await pressTestInstanceAsync(inspectAgain, 'inspect current versions');
        expect(screen.getTextContent()).toContain('common.requestFailed');
        expect(screen.findAll((node) => node.props.title === 'workspaceSync.review.useNamedVersion')).toHaveLength(0);
        await act(async () => { reinspectionCompletion.current?.(inspection('first.txt')); });
        await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('common.requestFailed'));
        expect(screen.find((node) => node.props.title === 'workspaceSync.review.useNamedVersion').props.disabled).toBe(false);
        expect(machineRpc.mock.calls.filter(([input]) => input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE)).toHaveLength(1);
        holdReinspection = false;
        confirmResolution.mockResolvedValueOnce(true);
        await pressTestInstanceAsync(screen.find((node) => node.props.title === 'workspaceSync.review.useNamedVersion'), 'submit another reviewed version');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('common.requestFailed'));
        expect(machineRpc.mock.calls.filter(([input]) => input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE)).toHaveLength(2);
        await screen.update(<WorkspaceSyncConflictDetailsView resource={{
            kind: 'workspaceSyncConflicts', hubWorkspaceRefId: 'other-hub', workspaceRefId: 'other-ref',
            controllerMachineId: 'machine-z', serverId: workspace.serverId, initialPath: 'first.txt',
        }} />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('workspaceSync.review.versions'));
        expect(screen.getTextContent()).not.toContain('common.requestFailed');
        await screen.unmount();
    });
    // The first lifecycle case installs the app-lifetime document watch before any mounted context.
    it('publishes modal close through the mounted owner using the shell close handler', async () => {
        const { Modal } = await import('@/modal');
        const { openWorkspaceSyncConflictDetails } = await import('./openWorkspaceSyncRelationshipDetails');
        const { publishAppliedActiveServerSnapshot, getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        publishAppliedActiveServerSnapshot({ serverId: workspace.serverId, serverUrl: 'https://workspace-sync.test', generation: 0 });
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        let reader: ReturnType<typeof useOptionalCurrentUiContextReader> = null;
        function Observe() { reader = useOptionalCurrentUiContextReader(); return null; }
        openWorkspaceSyncConflictDetails({ kind: 'workspaceSyncConflicts', hubWorkspaceRefId: 'missing',
            workspaceRefId: 'missing', controllerMachineId: 'machine-a', serverId: workspace.serverId });
        const config = vi.mocked(Modal.show).mock.lastCall![0];
        const onClose = vi.fn();
        const screen = await renderMountedCurrentUiContext(<><Observe />{React.createElement(config.component, { ...config.props, onClose })}</>);
        const current = reader!;
        try {
            expect(current.readCurrentUiContext()!.commands.map(command => command.title)).toEqual(['common.close']);
            const row = current.readCurrentUiContext()!.commands[0]!;
            const { command, retirementSignal } = current.resolveCurrentUiCommand(row.id)!;
            if (command.kind !== 'hostLocal') throw new Error('expected_local');
            await act(async () => { await command.invoke({ signal: retirementSignal, context: { surface: 'agent' } }); });
            expect(onClose).toHaveBeenCalledTimes(1);
            await screen.update(<Observe />);
            expect(current.resolveCurrentUiCommand(row.id)).toBeNull();
        } finally { await screen.unmount(); publishAppliedActiveServerSnapshot(previousApplied, previousAvailable); }
    });

    it('publishes the complete conflict draft inventory and withdraws detail commands on back', async () => {
        await workspace.seedProject({ includeThirdEndpoint: true });
        machineRpc.mockImplementation(async (input: { method: string; payload: { path?: string; relationshipId?: string; preview?: { workspaceRefId: string } } }) => {
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST) return createWorkspaceSyncRelationshipsListFixture([]);
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST) return {
                status: 'page', relationshipId: input.payload.relationshipId ?? 'link-1', totalCount: 1, nextCursor: null, conflicts: [conflict('first.txt')],
            };
            if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT) {
                const pair = inspection(input.payload.path ?? 'first.txt', input.payload.preview?.workspaceRefId);
                const third = { ...alpha, digest: 'c'.repeat(40) };
                return { ...pair, endpoints: [...pair.endpoints, { workspaceRefId: 'third', outcome: 'observed', observation: third, selections: [] }],
                    versions: [...pair.versions, { endpointWorkspaceRefIds: ['third'], entry: third }] };
            }
            throw new Error(`Unexpected RPC ${input.method}`);
        });
        const { publishAppliedActiveServerSnapshot, getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        publishAppliedActiveServerSnapshot({ serverId: workspace.serverId, serverUrl: 'https://workspace-sync.test', generation: 0 });
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        let reader: ReturnType<typeof useOptionalCurrentUiContextReader> = null;
        function Observe() { reader = useOptionalCurrentUiContextReader(); return null; }
        const { createCommittedFiberRenderCounter, readTestRendererRoot } = await import('@/dev/testkit/performance/committedFiberCounts');
        const counter = createCommittedFiberRenderCounter();
        let readRoot: ReturnType<typeof readTestRendererRoot> | undefined;
        const resource = { kind: 'workspaceSyncConflicts' as const, hubWorkspaceRefId: 'hub', workspaceRefId: 'spoke',
            controllerMachineId: 'machine-a', serverId: workspace.serverId, initialPath: 'first.txt' };
        const tree = (unrelated: string) => <React.Profiler id="conflicts" onRender={() => { if (readRoot) counter.onCommitRoot(readRoot()); }}>
            <Observe /><span>{unrelated}</span><WorkspaceSyncConflictDetailsView resource={resource} /></React.Profiler>;
        const { Item } = await import('@/components/ui/lists/Item');
        const baseline = await renderScreen(tree('without publication'));
        readRoot = readTestRendererRoot(baseline.tree.root);
        try {
            await vi.waitFor(() => expect(baseline.getTextContent()).toContain('workspaceSync.review.comparison'));
            counter.start();
            await baseline.update(tree('unrelated without publication'));
            counter.stop();
            expect(counter.read().rendersFor(Item)).toBe(0);
            console.info('Conflict choice-row baseline unrelated-update renders:', counter.read().rendersFor(Item));
        } finally { await baseline.unmount(); }
        readRoot = undefined;
        const screen = await renderMountedCurrentUiContext(tree('before'));
        readRoot = readTestRendererRoot(screen.tree.root);
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('workspaceSync.review.comparison'));
            counter.start();
            await screen.update(tree('after'));
            counter.stop();
            expect(counter.read().rendersFor(WorkspaceSyncConflictDetailsView)).toBe(0);
            expect(counter.read().rendersFor(Item)).toBe(0);
            console.info('Conflict choice-row published unrelated-update renders:', counter.read().rendersFor(Item));
            const current = reader!;
            expect(current.readCurrentUiContext()!.commands.map(command => command.title)).toEqual([
                'common.back', 'workspaceSync.review.versions: machine-a · /hub', 'workspaceSync.review.versions: machine-b · /spoke', 'workspaceSync.review.versions: machine-c · /third',
                'workspaceSync.review.compareNamedVersion', 'workspaceSync.review.compareNamedVersion',
                'workspaceSync.review.chooseTargets: machine-b · /spoke', 'workspaceSync.review.chooseTargets: machine-c · /third',
                'workspaceSync.review.askAgent',
            ]);
            const invoke = async (title: string, match = 0) => {
                const row = current.readCurrentUiContext()!.commands.filter(command => command.title === title)[match]!;
                const command = current.resolveCurrentUiCommand(row.id)!;
                const { command: mountedCommand, retirementSignal } = command;
                if (mountedCommand.kind !== 'hostLocal') throw new Error('expected_local');
                await act(async () => { await mountedCommand.invoke({ signal: retirementSignal, context: { surface: 'agent' } }); });
            };
            const radios = () => screen.findAll(node => typeof node.type === 'string' && node.props.role === 'radio');
            await invoke('workspaceSync.review.versions: machine-b · /spoke');
            expect(radios().map(row => row.props['aria-checked'])).toEqual([false, true, false]);
            await pressTestInstanceAsync(radios()[0]!);
            expect(radios().map(row => row.props['aria-checked'])).toEqual([true, false, false]);
            await invoke('workspaceSync.review.compareNamedVersion', 1);
            expect(screen.findAll(node => node.props?.title === 'machine-c · /third' && node.props.mode === 'info').length).toBeGreaterThan(0);
            await pressTestInstanceAsync(screen.findAll(node => node.props?.title === 'workspaceSync.review.compareNamedVersion' && typeof node.props.onPress === 'function')[0]!);
            expect(screen.findAll(node => node.props?.title === 'machine-c · /third' && node.props.mode === 'info')).toHaveLength(0);
            const checkboxes = () => screen.findAll(node => typeof node.type === 'string' && node.props.role === 'checkbox');
            const selected = checkboxes()[0]!.props['aria-checked'];
            await invoke('workspaceSync.review.chooseTargets: machine-b · /spoke');
            expect(checkboxes()[0]!.props['aria-checked']).toBe(!selected);
            await pressTestInstanceAsync(checkboxes()[0]!);
            expect(checkboxes()[0]!.props['aria-checked']).toBe(selected);
            const { router } = await import('expo-router');
            const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
            const { createNewSessionComposerDocumentOwner } = await import('@/components/sessions/composer/newSessionComposerDocumentOwner');
            vi.mocked(router.push).mockClear();
            // Browser startup prepares durable drafts before an authoring control can open one.
            const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
            await prepareSessionDraftPersistenceStorage();
            await invoke('workspaceSync.review.askAgent');
            await vi.waitFor(() => expect(router.push).toHaveBeenCalledOnce(), { timeout: 10_000 });
            const opened = vi.mocked(router.push).mock.lastCall![0];
            if (typeof opened !== 'object' || !opened.params || typeof opened.params.draftId !== 'string') throw new Error('expected_authored_draft');
            expect(opened.pathname).toBe('/new');
            const scope = { serverId: workspace.serverIdentityId, accountId: workspace.accountId };
            expect(readNewSessionDraftFromRepository({ scope, draftId: opened.params.draftId })).toMatchObject({
                selectedMachineId: 'machine-a', selectedPath: '/hub',
            });
            expect(createNewSessionComposerDocumentOwner({ scope, ref: { kind: 'newSession', instanceId: opened.params.draftId } }).read().document.text)
                .toBe('workspaceSync.review.askAgentPrompt');
            await pressTestInstanceAsync(screen.findAll(node => node.props?.title === 'workspaceSync.review.askAgent' && typeof node.props.onPress === 'function')[0]!);
            await vi.waitFor(() => expect(router.push).toHaveBeenCalledTimes(2));
            const pressed = vi.mocked(router.push).mock.lastCall![0];
            if (typeof pressed !== 'object' || !pressed.params || typeof pressed.params.draftId !== 'string') throw new Error('expected_pressed_draft');
            expect(readNewSessionDraftFromRepository({ scope, draftId: pressed.params.draftId })).toMatchObject({
                selectedMachineId: 'machine-a', selectedPath: '/hub',
            });
            expect(createNewSessionComposerDocumentOwner({ scope, ref: { kind: 'newSession', instanceId: pressed.params.draftId } }).read().document.text)
                .toBe('workspaceSync.review.askAgentPrompt');
            expect(machineRpc.mock.calls.filter(([input]) => input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE)).toHaveLength(0);
            const address = current.readCurrentUiContext()!.commands[0]!.id;
            const { command, retirementSignal } = current.resolveCurrentUiCommand(address)!;
            if (command.kind !== 'hostLocal') throw new Error('expected_local');
            await act(async () => { await command.invoke({ signal: retirementSignal, context: { surface: 'agent' } }); });
            expect(current.readCurrentUiContext()!.commands).toEqual([]);
            expect(current.resolveCurrentUiCommand(address)).toBeNull();
            await pressTestInstanceAsync(screen.find(node => node.props?.title === 'first.txt' && typeof node.props.onPress === 'function'));
            await vi.waitFor(() => expect(current.readCurrentUiContext()!.commands.length).toBeGreaterThan(0));
            await pressTestInstanceAsync(screen.find(node => node.props?.accessibilityLabel === 'common.back' && typeof node.props.onPress === 'function'));
            expect(current.readCurrentUiContext()!.commands).toEqual([]);
            await pressTestInstanceAsync(screen.find(node => node.props?.title === 'first.txt' && typeof node.props.onPress === 'function'));
            await vi.waitFor(() => expect(current.readCurrentUiContext()!.commands.length).toBeGreaterThan(0));
            const retiredAddresses = current.readCurrentUiContext()!.commands.map(command => command.id);
            await screen.update(<Observe />);
            expect(current.readCurrentUiContext()!.commands).toEqual([]);
            for (const retiredAddress of retiredAddresses) expect(current.resolveCurrentUiCommand(retiredAddress)).toBeNull();
        } finally { await screen.unmount(); publishAppliedActiveServerSnapshot(previousApplied, previousAvailable); }
    });

    it('distinguishes same-named folders in the link summary', async () => {
        const { storage } = await import('@/sync/domains/state/storage');
        const { createProjectAccountRowsSync } = await import('@/sync/engine/projects/projectAccountRowsSync');
        const { createApiProjectAccountRowsTransport } = await import('@/sync/api/account/apiProjectAccountRows');
        const { createProjectAccountRowCipherV1 } = await import('@happier-dev/protocol/projects/projectAccountRowCipherV1');
        const { admitAccountWritePolicy } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const seeded = storage.getState().projectAccountRows!;
        const workspaceRefs = seeded.workspaceRefs.map(ref => ({
            ...ref, machineId: 'machine-a', rootPath: ref.id === 'hub' ? '/tmp/sync-source/plain' : '/tmp/sync-target/plain',
        }));
        const census = createPlainProjectAccountRowListFixture({ workspaceRefs, relationships: seeded.relationships });
        const owner = createProjectAccountRowsSync({
            scope: seeded.scope,
            transport: createApiProjectAccountRowsTransport({ request: async () => Response.json(census) }),
            cipher: createProjectAccountRowCipherV1({ mode: 'plain', writePolicy: admitAccountWritePolicy({
                mode: 'plain', accountScopedWriteV2At: null,
            }), material: null, randomBytes: length => new Uint8Array(length) }),
            isCurrent: () => true,
            apply: (...args) => storage.getState().applyProjectAccountRowsForScope(seeded.scope, ...args),
        });
        await owner.refresh();
        machineRpc.mockImplementation(async ({ method }) => {
            if (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST) return createWorkspaceSyncRelationshipsListFixture([]);
            if (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST) return {
                status: 'page', relationshipId: 'link-1', totalCount: 0, nextCursor: null, conflicts: [],
            };
            throw new Error(`Unexpected RPC ${method}`);
        });
        const screen = await renderScreen(<WorkspaceSyncConflictDetailsView resource={{
            kind: 'workspaceSyncConflicts', hubWorkspaceRefId: 'hub', workspaceRefId: 'spoke',
            controllerMachineId: 'machine-a', serverId: workspace.serverId,
        }} />);
        try {
            expect(screen.getTextContent()).toContain('/tmp/sync-source/plain ↔ /tmp/sync-target/plain');
        } finally {
            await screen.unmount();
        }
    });

});
