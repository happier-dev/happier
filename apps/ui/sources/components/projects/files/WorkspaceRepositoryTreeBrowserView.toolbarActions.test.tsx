import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createLegendListModuleMock, createModalModuleMock, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import type { StorageState } from '@/sync/store/types';
import { buildWorkspaceCacheKey } from '@/sync/domains/workspaces/workspaceScope';
import { getCachedWorkspaceRepositoryDirectoryEntries, setCachedWorkspaceRepositoryDirectoryEntries } from '@/sync/domains/workspaces/files/workspaceRepositoryDirectory';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineActivityForTest } from '@/dev/testkit/harness/machinePresence';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let previousMachineState: Pick<StorageState, 'machines' | 'machineListByServerId' | 'machineListStatusByServerId'> | null = null;

const promptSpy = vi.fn(async (..._args: any[]) => null as any);
const alertSpy = vi.fn((..._args: any[]) => {});
const workspaceWriteFileSpy = vi.fn(async (..._args: any[]) => ({ success: true } as any));
const workspaceCreateDirectorySpy = vi.fn(async (..._args: any[]) => ({ success: true } as any));
const machineWorkspaceFileListSpy = vi.fn(async (_machineId: string, _input: unknown, _options: unknown) => ({
    ok: true as const, paths: ['src/needle.ts'], truncated: false,
}));
const startUploadsSpy = vi.fn(async (..._args: any[]) => ({ ok: true } as const));
let latestTransferOptions: any = null;

const onOpenFileSpy = vi.fn();
const onOpenFilePinnedSpy = vi.fn();
let serverId = '';
let secondServerId = '';

// Secure credential storage is the boundary; the real query owner resolves its Home binding.
vi.mock('@/auth/storage/tokenStorage', async (importOriginal) => {
    const { createTokenStorageModuleMock } = await import('@/dev/testkit/mocks/tokenStorage');
    return createTokenStorageModuleMock({
        importOriginal,
        tokenStorage: { getCredentialsForServerUrl: async () => ({
            token: 'header.eyJzdWIiOiJhY2NvdW50In0=.signature',
        }) },
    });
});

const latestWorkspaceRepositoryTreeListProps = vi.hoisted(() => ({
    current: null as any,
    rootLoading: false,
}));

const workspaceScmControllerState = vi.hoisted(() => ({
    snapshot: {
        repo: { isRepo: true, rootPath: '/repo', backendId: 'git', mode: '.git' },
        entries: [
            {
                path: 'src/index.ts',
                kind: 'modified',
                previousPath: null,
                hasIncludedDelta: false,
                hasPendingDelta: true,
                stats: { includedAdded: 1, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0, isBinary: false },
            },
        ],
        branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
        hasConflicts: false,
        totals: {
            includedFiles: 0,
            pendingFiles: 0,
            untrackedFiles: 0,
            includedAdded: 0,
            includedRemoved: 0,
            pendingAdded: 0,
            pendingRemoved: 0,
        },
        capabilities: {} as any,
        fetchedAt: 1,
    } as any,
    refresh: vi.fn(async () => {}),
}));

const cancelUploadsSpy = vi.hoisted(() => vi.fn());
const transferHookState = vi.hoisted(() => ({
    uploadState: { status: 'idle' } as any,
    downloadState: { status: 'idle' } as any,
}));
const machineState = vi.hoisted(() => ({
    current: { id: 'm1', active: true, activeAt: Date.now() } as any,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'web', select: (value: any) => value?.default ?? null },
        View: (props: any) => React.createElement('View', props, props.children),
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@expo/vector-icons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

vi.mock('@/modal', () => {
    const modalModuleMock = createModalModuleMock();
    modalModuleMock.spies.prompt.mockImplementation((...args: any[]) => promptSpy(...args));
    modalModuleMock.spies.alert.mockImplementation((...args: any[]) => alertSpy(...args));
    return modalModuleMock.module;
});


vi.mock('@/sync/domains/features/featureDecisionRuntime', () => ({
    useServerFeaturesSnapshotForServerId: () => ({
        status: 'ready',
        features: {
            features: {
                machines: {
                    enabled: true,
                    transfer: { enabled: true, directPeer: { enabled: true } },
                    peerMediation: { enabled: true },
                },
            },
            capabilities: {},
        },
    }),
}));

vi.mock('@/hooks/workspaces/scm/useWorkspaceScmSnapshotController', () => ({
    useWorkspaceScmSnapshotController: () => ({
        snapshot: workspaceScmControllerState.snapshot,
        loading: false,
        error: null,
        refresh: workspaceScmControllerState.refresh,
    }),
}));

vi.mock('@/sync/ops/workspaceFileSystem', () => ({
    workspaceWriteFile: (...args: any[]) => workspaceWriteFileSpy(...args),
    workspaceCreateDirectory: (...args: any[]) => workspaceCreateDirectorySpy(...args),
}));

vi.mock('@/sync/ops/machineWorkspaceFileList', () => ({
    machineWorkspaceFileList: (machineId: string, input: unknown, options: unknown) => machineWorkspaceFileListSpy(machineId, input, options),
}));


vi.mock('@/hooks/workspaces/transfers/useWorkspaceFileTransfers', () => ({
    useWorkspaceFileTransfers: (input: any) => {
        latestTransferOptions = input;
        return {
            uploadState: transferHookState.uploadState,
            downloadState: transferHookState.downloadState,
            startUploads: (...args: any[]) => startUploadsSpy(...args),
            cancelUploads: cancelUploadsSpy,
            startDownload: vi.fn(async () => ({ ok: true })),
            cancelDownload: vi.fn(),
        };
    },
}));



vi.mock('./WorkspaceRepositoryTreeList', () => ({
    WorkspaceRepositoryTreeList: (props: any) => {
        latestWorkspaceRepositoryTreeListProps.current = props;
        React.useEffect(() => {
            props?.onRootLoadingChange?.(latestWorkspaceRepositoryTreeListProps.rootLoading);
        }, [props]);
        return React.createElement('View', { testID: 'workspace-repository-tree-list-stub' });
    },
}));

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: any) => {
        const trigger = typeof props.trigger === 'function'
            ? props.trigger({ toggle: vi.fn(), openMenu: vi.fn(), closeMenu: vi.fn(), open: Boolean(props.open), selectedItem: null })
            : props.trigger;
        return React.createElement('DropdownMenu', props, trigger);
    },
}));

// Virtualization is a third-party boundary; keep the result rows and query owner real.
vi.mock('@legendapp/list/react-native', () => createLegendListModuleMock({ renderItems: true }));

describe('WorkspaceRepositoryTreeBrowserView (toolbar actions)', () => {
    beforeEach(async () => {
        const { upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
        serverId = (await upsertServerProfile({ serverUrl: 'https://toolbar-server.example.test' })).id;
        secondServerId = (await upsertServerProfile({ serverUrl: 'https://toolbar-server-b.example.test' })).id;
        const { workspaceFileSearchCache } = await import('@/sync/domains/workspaces/files/workspaceFileSearch');
        workspaceFileSearchCache.clearAll();
        promptSpy.mockReset();
        alertSpy.mockClear();
        workspaceWriteFileSpy.mockClear();
        workspaceCreateDirectorySpy.mockClear();
        onOpenFileSpy.mockClear();
        onOpenFilePinnedSpy.mockClear();
        machineWorkspaceFileListSpy.mockClear();
        startUploadsSpy.mockClear();
        latestTransferOptions = null;
        latestWorkspaceRepositoryTreeListProps.current = null;
        latestWorkspaceRepositoryTreeListProps.rootLoading = false;
        transferHookState.uploadState = { status: 'idle' } as any;
        transferHookState.downloadState = { status: 'idle' } as any;
        machineState.current = createMachineFixture({ id: 'm1', activeAt: Date.now() });
        publishMachineActivityForTest([machineState.current]);
        const { getStorage } = await import('@/sync/domains/state/storage');
        const fixtureStore = getStorage();
        previousMachineState = {
            machines: fixtureStore.getState().machines,
            machineListByServerId: fixtureStore.getState().machineListByServerId,
            machineListStatusByServerId: fixtureStore.getState().machineListStatusByServerId,
        };
        await act(async () => {
            fixtureStore.setState({
                machines: { m1: machineState.current },
                machineListByServerId: {
                    [serverId]: [machineState.current],
                    [secondServerId]: [machineState.current],
                },
                machineListStatusByServerId: { [serverId]: 'idle', [secondServerId]: 'idle' },
            });
        });
        for (const server of [serverId, secondServerId]) getStorage().getState().setWorkspaceRepositoryTreeExpandedPaths({ serverId: server, machineId: 'm1', rootPath: '/repo' }, ['src']);
        const fixtureState = getStorage().getState();
        expect(fixtureState.machines.m1).toBe(machineState.current);
        expect(fixtureState.machineListByServerId[serverId]?.[0]).toBe(machineState.current);
        const { resolveServerScopedMachine } = await import('@/sync/domains/machines/resolveServerScopedMachine');
        expect(resolveServerScopedMachine(fixtureState, serverId, 'm1')).toBe(machineState.current);
    });

    afterEach(async () => {
        if (previousMachineState) {
            const { getStorage } = await import('@/sync/domains/state/storage');
            const machineStateToRestore = previousMachineState;
            await act(async () => {
                getStorage().setState(machineStateToRestore);
            });
            previousMachineState = null;
        }
        standardCleanup();
    });

    async function settle(): Promise<void> {
        await flushHookEffects({ cycles: 2, turns: 2 });
    }

    async function renderView(overrides: Partial<React.ComponentProps<typeof import('./WorkspaceRepositoryTreeBrowserView').WorkspaceRepositoryTreeBrowserView>> = {}) {
        const { WorkspaceRepositoryTreeBrowserView } = await import('./WorkspaceRepositoryTreeBrowserView');
        return await renderScreen(
            <WorkspaceRepositoryTreeBrowserView
                scope={{ serverId, machineId: 'm1', rootPath: '/repo' }}
                onOpenFile={onOpenFileSpy}
                onOpenFilePinned={onOpenFilePinnedSpy}
                {...overrides}
            />,
        );
    }

    /**
     * A workspace is addressed by `{ serverId, machineId, rootPath }` — all three, because a
     * machine id is only unique within the server that reaches it.
     *
     * This view is where that came apart: it passed the server-scoped cache key while calling
     * the search WITHOUT the server, so the index was read through whichever server
     * `machineRpcWithServerScope` falls back to and then stored under the correctly-scoped
     * key, where the composer's own (correctly addressed) search read it back. The view now
     * forwards the one `scope` it was given, and the owner derives the key from it — so this
     * asserts the whole address reaches the search, on the wire rather than on rendered rows,
     * because rows look identical either way. That is what made the omission survive.
     */
    it('addresses the file search at the server the workspace is on', async () => {
        const screen = await renderView({
            scope: { serverId: secondServerId, machineId: 'm1', rootPath: '/repo' },
            searchQuery: 'needle',
        });

        await vi.waitFor(() => expect(machineWorkspaceFileListSpy).toHaveBeenCalledTimes(1));
        expect(machineWorkspaceFileListSpy.mock.calls[0]).toEqual([
            'm1', expect.objectContaining({ rootPath: '/repo' }),
            expect.objectContaining({ serverId: secondServerId, signal: expect.any(AbortSignal) }),
        ]);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('needle.ts'));
    });

    /**
     * Contracting the address into one `scope` OBJECT moved the search effect's dependency from
     * three primitive strings to an object identity. Several hosts build that prop inline, and
     * `useSessionWorkspaceTarget` rebuilds its result whenever the machine/session collections
     * change identity — so an unstabilized scope re-runs the search on EVERY render.
     *
     * That is not theoretical: it was reproduced here as an unbounded render loop that
     * exhausted the test runner's heap. The view therefore memoizes the scope on its three
     * FIELDS, and this pins it: a host that hands over a brand-new (but equal) literal on every
     * render must still produce exactly one search.
     */
    it('does not re-search when a host passes a new but equal scope object on every render', async () => {
        const { WorkspaceRepositoryTreeBrowserView } = await import('./WorkspaceRepositoryTreeBrowserView');
        let bumpHostState: () => void = () => {};

        function UnstableScopeHost() {
            const [, setTick] = React.useState(0);
            bumpHostState = () => setTick((n) => n + 1);
            return (
                <WorkspaceRepositoryTreeBrowserView
                    // Deliberately a fresh object literal on every render.
                    scope={{ serverId: secondServerId, machineId: 'm1', rootPath: '/repo' }}
                    searchQuery="needle"
                    onOpenFile={onOpenFileSpy}
                    onOpenFilePinned={onOpenFilePinnedSpy}
                />
            );
        }

        await renderScreen(<UnstableScopeHost />);
        await vi.waitFor(() => expect(machineWorkspaceFileListSpy).toHaveBeenCalledTimes(1));

        // Three more host renders, three more fresh-but-equal scope literals.
        for (let i = 0; i < 3; i++) {
            await act(async () => {
                bumpHostState();
                await settle();
            });
        }
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 250));
            await settle();
        });

        expect(machineWorkspaceFileListSpy).toHaveBeenCalledTimes(1);
    });

    const menu = (screen: Awaited<ReturnType<typeof renderView>>, testID: string) => screen.findByTestId(testID);
    const menuItem = (screen: Awaited<ReturnType<typeof renderView>>, testID: string, id: string) =>
        menu(screen, testID)?.props.items.find((item: any) => item.id === id);

    it('prunes the same tree to the changed files under Changed, and All restores it', async () => {
        const screen = await renderView();
        expect(latestWorkspaceRepositoryTreeListProps.current?.changedOnly).toBe(false);

        await act(async () => {
            screen.pressByTestId('workspace-repository-tree-show-changed');
            await settle();
        });

        expect(screen.findAllByTestId('workspace-repository-tree-list-stub')).toHaveLength(1);
        expect(latestWorkspaceRepositoryTreeListProps.current?.changedOnly).toBe(true);
        await act(async () => {
            screen.pressByTestId('workspace-repository-tree-show-all');
            await settle();
        });
        expect(latestWorkspaceRepositoryTreeListProps.current?.changedOnly).toBe(false);
    });

    it('offers All | Changed only while something changed, and shows every file when nothing did (lab FB1z)', async () => {
        const changed = workspaceScmControllerState.snapshot;
        try {
            // A snapshot is immutable (its changed-file list is memoized by identity): nothing changed is a new one.
            workspaceScmControllerState.snapshot = { ...changed, entries: [] };
            const screen = await renderView();
            expect(screen.findByTestId('workspace-repository-tree-show-changed')).toBeNull();
            expect(latestWorkspaceRepositoryTreeListProps.current?.changedOnly).toBe(false);
        } finally {
            workspaceScmControllerState.snapshot = changed;
        }
        const screen = await renderView();
        expect(screen.findByTestId('workspace-repository-tree-show-changed')).toBeTruthy();
    });

    it('shows the tree loading on the View menu while the root refreshes', async () => {
        latestWorkspaceRepositoryTreeListProps.rootLoading = true;
        const screen = await renderView();
        await act(async () => {
            latestWorkspaceRepositoryTreeListProps.current?.onRootLoadingChange?.(true);
            await settle();
        });
        expect(screen.findByTestId('workspace-repository-tree-refresh-loading')).toBeTruthy();
    });

    it('leaves Collapse all out of the View menu when no folders are expanded', async () => {
        const screen = await renderView({
            expandedPaths: [],
            onExpandedPathsChange: vi.fn(),
        });

        expect(menu(screen, 'workspace-repository-tree-view-menu')?.props.items.map((item: any) => item.id)).toEqual([
            'workspace-repository-tree-toggle-details',
            'workspace-repository-tree-refresh',
        ]);
    });

    it('creates a file under the workspace root via workspaceWriteFile', async () => {
        promptSpy.mockResolvedValueOnce('src/new-file.ts');

        const screen = await renderView();

        await act(async () => {
            menu(screen, 'repository-tree-create-menu')?.props.onSelect('repository-tree-create-file');
            await settle();
        });

        expect(workspaceWriteFileSpy).toHaveBeenCalledWith(
            { machineId: 'm1', rootPath: '/repo', serverId },
            'src/new-file.ts',
            '',
            null,
            { signal: expect.any(AbortSignal) },
        );
        expect(onOpenFilePinnedSpy).toHaveBeenCalledWith('src/new-file.ts');
    });

    it('keeps the + control busy while the new file is being written, and releases it when the write settles', async () => {
        promptSpy.mockResolvedValueOnce('src/slow-file.ts');
        let finishWrite: (value: { success: true }) => void = () => {};
        workspaceWriteFileSpy.mockImplementationOnce(() => new Promise((resolve) => { finishWrite = resolve; }));

        const screen = await renderView();
        expect(screen.findByTestId('repository-tree-create-button-spinner')).toBeNull();

        await act(async () => {
            menu(screen, 'repository-tree-create-menu')?.props.onSelect('repository-tree-create-file');
            await settle();
        });
        expect(workspaceWriteFileSpy).toHaveBeenCalledTimes(1);
        expect(screen.findByTestId('repository-tree-create-button-spinner')).toBeTruthy();

        await act(async () => {
            finishWrite({ success: true });
            await settle();
        });
        expect(screen.findByTestId('repository-tree-create-button-spinner')).toBeNull();
        expect(onOpenFilePinnedSpy).toHaveBeenCalledWith('src/slow-file.ts');
    });

    it('releases the + control and keeps the error alert when the write fails', async () => {
        promptSpy.mockResolvedValueOnce('src/failing-file.ts');
        workspaceWriteFileSpy.mockResolvedValueOnce({ success: false, error: 'Machine row request timed out' } as any);

        const screen = await renderView();
        await act(async () => {
            menu(screen, 'repository-tree-create-menu')?.props.onSelect('repository-tree-create-file');
            await settle();
        });

        expect(alertSpy).toHaveBeenCalledWith('common.error', 'Machine row request timed out');
        expect(screen.findByTestId('repository-tree-create-button-spinner')).toBeNull();
    });

    it('creates a directory under the workspace root via workspaceCreateDirectory', async () => {
        promptSpy.mockResolvedValueOnce('src/new-folder');

        const screen = await renderView();

        await act(async () => {
            menu(screen, 'repository-tree-create-menu')?.props.onSelect('repository-tree-create-folder');
            await settle();
        });

        expect(workspaceCreateDirectorySpy).toHaveBeenCalledWith(
            { machineId: 'm1', rootPath: '/repo', serverId },
            'src/new-folder',
        );
    });

    it('wires workspace uploads through the canonical workspace transfer hook and refreshes after upload success', async () => {
        const screen = await renderView();
        const { searchWorkspaceFiles } = await import('@/sync/domains/workspaces/files/workspaceFileSearch');
        const search = { scope: { serverId, machineId: 'm1', rootPath: '/repo' }, query: 'needle' };
        await searchWorkspaceFiles(search);
        expect(machineWorkspaceFileListSpy).toHaveBeenCalledTimes(1);
        const cache = { workspaceCacheKey: buildWorkspaceCacheKey(search.scope), directoryPath: '' };
        const other = { ...cache, workspaceCacheKey: buildWorkspaceCacheKey({ ...search.scope, serverId: secondServerId }) };
        setCachedWorkspaceRepositoryDirectoryEntries({ ...cache, entries: [{ name: 'old.ts', type: 'file' }] });
        setCachedWorkspaceRepositoryDirectoryEntries({ ...other, entries: [{ name: 'keep.ts', type: 'file' }] });
        expect(getCachedWorkspaceRepositoryDirectoryEntries(cache)?.map(entry => entry.name)).toEqual(['old.ts']);

        expect(menuItem(screen, 'repository-tree-create-menu', 'repository-tree-upload-files')).toBeTruthy();
        expect(latestTransferOptions?.workspaceScope).toEqual({
            serverId,
            machineId: 'm1',
            rootPath: '/repo',
        });
        expect(typeof latestTransferOptions?.onAfterUploadSuccess).toBe('function');

        await act(async () => {
            latestTransferOptions.onAfterUploadSuccess();
            await settle();
        });

        // The next read must reach transport again after the upload invalidates this workspace.
        await searchWorkspaceFiles(search);
        expect(machineWorkspaceFileListSpy).toHaveBeenCalledTimes(2);
        expect(getCachedWorkspaceRepositoryDirectoryEntries(cache)).toBeNull();
        expect(getCachedWorkspaceRepositoryDirectoryEntries(other)?.map(entry => entry.name)).toEqual(['keep.ts']);
        expect(workspaceScmControllerState.refresh).toHaveBeenCalled();
    });

    it('keeps desktop workspace uploads available after the window is hidden and shown', async () => {
        const { getStorage } = await import('@/sync/domains/state/storage');
        const { bindNativeLoopbackTunnelRuntimeActivity } = await import('@/sync/runtime/nativeLoopbackTunnels/runtime');
        const { isRuntimeActive, subscribeToRuntimeActiveChange } = await import('@/utils/runtime/isRuntimeActive');
        const { invalidateIrohMachineTransferLifecycleAvailability, irohMachineTransferRuntimeActivity,
            startIrohMachineTransferTunnel } = await import('@/sync/runtime/nativeIrohTunnels/machineTransferLifecycle');
        const documentBoundary = Object.assign(new EventTarget(), { visibilityState: 'visible' });
        const invoke = vi.fn(async (command: string, _args?: unknown) => {
            if (command === 'iroh_get_availability') return { available: true };
            if (command === 'iroh_start_machine_tunnel') return { leaseId: 'workspace-lease', localPort: 48001 };
            if (command === 'iroh_stop_machine_tunnel') return undefined;
            throw new Error(`Unexpected desktop command: ${command}`);
        });
        const endpointId = 'a'.repeat(64);
        const store = getStorage();
        const previousEligibility = store.getState().localSettings.homeApplicationCarrierEligibility;
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
        invalidateIrohMachineTransferLifecycleAvailability();
        const { WorkspaceRepositoryTreeBrowserView } = await import('./WorkspaceRepositoryTreeBrowserView');
        const scope = { serverId, machineId: 'm1', rootPath: '/repo' };
        const machine = createMachineFixture({
            id: scope.machineId, activeAt: Date.now(),
            operationProtocolCapabilities: { irohMachineEndpoint: { protocolVersions: [1], endpointId } },
            operationProtocolCapabilitiesRevision: 1,
            daemonState: { status: 'running', transfer: {
                supported: { import: true, export: true },
                listenerClasses: { loopback_http: { enabled: true, configured: true, active: false },
                    tailscale_serve_https: { enabled: false, configured: false, active: false } },
                lifecycle: { mode: 'lazy_idle_shutdown', version: 1 },
            } },
        });
        await act(async () => {
            publishMachineActivityForTest([machine]);
            store.setState({ machines: { m1: machine }, machineListByServerId: { [serverId]: [machine] } });
            store.getState().applyLocalSettings({ homeApplicationCarrierEligibility: 'automatic' }, { persist: false });
        });
        const render = (onOpenFile: () => void) => <WorkspaceRepositoryTreeBrowserView scope={scope} onOpenFile={onOpenFile} />;
        const screen = await renderScreen(render(onOpenFileSpy));
        const uploadItem = () => menuItem(screen, 'repository-tree-create-menu', 'repository-tree-upload-files');
        vi.stubGlobal('document', documentBoundary);
        const lifecycle = bindNativeLoopbackTunnelRuntimeActivity({
            isActive: isRuntimeActive,
            subscribe: subscribeToRuntimeActiveChange,
            runtimes: [irohMachineTransferRuntimeActivity],
        });
        try {
            await vi.waitFor(() => expect(uploadItem()?.disabled).toBe(false));
            const lease = await startIrohMachineTransferTunnel({ endpointId, handshakeJson: '{}' });
            await act(async () => {
                documentBoundary.visibilityState = 'hidden';
                documentBoundary.dispatchEvent(new Event('visibilitychange'));
            });
            expect(invoke).toHaveBeenCalledWith('iroh_stop_machine_tunnel', { leaseId: lease.leaseId });
            await act(async () => {
                documentBoundary.visibilityState = 'visible';
                documentBoundary.dispatchEvent(new Event('visibilitychange'));
            });
            await screen.update(render(vi.fn()));

            expect(invoke.mock.calls.map(([command]) => command)).toEqual([
                'iroh_get_availability', 'iroh_start_machine_tunnel', 'iroh_stop_machine_tunnel',
            ]);
            expect(uploadItem()?.disabled).toBe(false);
        } finally {
            lifecycle.remove();
            vi.unstubAllGlobals();
            await screen.unmount();
            invalidateIrohMachineTransferLifecycleAvailability();
            store.getState().applyLocalSettings({ homeApplicationCarrierEligibility: previousEligibility }, { persist: false });
        }
    });

    it('returns an inline Project gallery to List without remounting', async () => {
        const { useRepositoryTreeBrowserState } = await import('@/hooks/workspaces/files/repositoryTreeBrowserState');
        const { buildWorkspaceCacheKey } = await import('@/sync/domains/workspaces/workspaceScope');
        const { WorkspaceRepositoryTreeBrowserView } = await import('./WorkspaceRepositoryTreeBrowserView');
        const scope = { serverId, machineId: 'm1', rootPath: '/repo' };
        let browser!: ReturnType<typeof useRepositoryTreeBrowserState>;
        function ProjectFiles() {
            browser = useRepositoryTreeBrowserState(buildWorkspaceCacheKey(scope));
            return <WorkspaceRepositoryTreeBrowserView scope={scope} onOpenFile={onOpenFileSpy} />;
        }
        const screen = await renderScreen(<ProjectFiles />);
        await act(async () => { browser.showGallery('images'); });
        expect(browser.view).toBe('gallery');
        const list = screen.findHostByTestId('workspace-repository-tree-view-list');
        expect(list).not.toBeNull();
        await act(async () => { list!.props.onPress(); });
        expect(browser.view).toBe('list');
    });

    it('keeps transfer actions unavailable for a daemon without a current transfer declaration', async () => {
        machineState.current = {
            id: 'm1',
            active: true,
            activeAt: Date.now(),
            daemonState: { status: 'running' },
        } as any;
        const { getStorage } = await import('@/sync/domains/state/storage');
        getStorage().setState({ machines: { m1: machineState.current }, machineListByServerId: { [serverId]: [machineState.current] } });

        const screen = await renderView();

        expect(menuItem(screen, 'repository-tree-create-menu', 'repository-tree-upload-files')?.disabled).toBe(true);
    });

    it('returns to List when a folder search result is opened from Media', async () => {
        const media = React.createElement('View', { testID: 'test-media' });
        machineWorkspaceFileListSpy.mockResolvedValueOnce({ ok: true, paths: ['src/needle/index.ts'], truncated: false });
        const { useRepositoryTreeBrowserState } = await import('@/hooks/workspaces/files/repositoryTreeBrowserState');
        const key = buildWorkspaceCacheKey({ serverId, machineId: 'm1', rootPath: '/repo' });
        let browse!: ReturnType<typeof useRepositoryTreeBrowserState>;
        function BrowseState() { browse = useRepositoryTreeBrowserState(key); return null; }
        await renderScreen(<BrowseState />);
        const screen = await renderView({ gallery: { media } });
        await screen.pressByTestIdAsync('workspace-repository-tree-show-media');
        expect(screen.findHostByTestId('test-media')).not.toBeNull();
        await act(async () => browse.setSearchQuery('needle'));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('needle'));
        const folder = screen.root.findAll(node => typeof node.props.onFolderPress === 'function').at(0);
        expect(folder).toBeDefined();
        await act(async () => folder!.props.onFolderPress({ fullPath: 'src/needle/' }));
        expect(browse.searchQuery).toBe('');
        expect(screen.findHostByTestId('workspace-repository-tree-list-stub')).not.toBeNull();
        expect(screen.findHostByTestId('test-media')).toBeNull();
    });

    it('keeps the active transfer visible through Gallery, Media and List', async () => {
        transferHookState.uploadState = {
            status: 'uploading',
            totalFiles: 2,
            completedFiles: 1,
            uploadedBytes: 50,
            totalBytes: 100,
        } as any;

        const media = React.createElement('View', { testID: 'test-media' });
        const screen = await renderView({ gallery: { media } });

        expect(screen.findByTestId('repository-tree-transfer-status')).toBeTruthy();
        expect(screen.findByTestId('repository-tree-upload-status')).toBeTruthy();
        for (const id of ['view-gallery', 'show-media', 'show-all', 'view-list']) {
            const control = screen.findHostByTestId(`workspace-repository-tree-${id}`);
            expect(control).not.toBeNull();
            await act(async () => control!.props.onPress());
            expect(screen.findHostByTestId('repository-tree-upload-status')).not.toBeNull();
            if (id === 'view-gallery' || id === 'show-media') {
                cancelUploadsSpy.mockClear();
                const cancel = screen.findHostByTestId('repository-tree-upload-cancel')!;
                await act(async () => cancel.props.onPress());
                expect(cancelUploadsSpy).toHaveBeenCalledOnce();
                const uploading = transferHookState.uploadState;
                transferHookState.uploadState = { status: 'error', reason: 'other', error: 'Could not upload' };
                const { WorkspaceRepositoryTreeBrowserView } = await import('./WorkspaceRepositoryTreeBrowserView');
                const props = { scope: { serverId, machineId: 'm1', rootPath: '/repo' }, gallery: { media }, onOpenFile: onOpenFileSpy };
                await screen.update(<WorkspaceRepositoryTreeBrowserView {...props} />);
                expect(screen.findHostByTestId('repository-tree-upload-failure')).not.toBeNull();
                transferHookState.uploadState = uploading;
                await screen.update(<WorkspaceRepositoryTreeBrowserView {...props} />);
            }
        }
        expect(screen.findAllByTestId('repository-tree-transfer-status').filter(node => typeof node.type === 'string')).toHaveLength(1);
    });
});
