import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createReducer } from '@happier-dev/session-core/reducer';
import { createDeferred, createMachineFixture, createSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { addFolderListingHomeForTests } from '@/dev/testkit/harness/folderListingHome';
import { useFolderGalleryModel } from './gallery/useFolderGalleryModel';
import { useWorkspaceRepositoryTreeBrowser } from './useWorkspaceRepositoryTreeBrowser';
import { clearCachedWorkspaceRepositoryDirectoryEntries } from '@/sync/domains/workspaces/files/workspaceRepositoryDirectory';
import { buildWorkspaceCacheKey } from '@/sync/domains/workspaces/workspaceScope';
import { storage } from '@/sync/domains/state/storageStore';

type FolderList = Parameters<typeof addFolderListingHomeForTests>[1]['list'];
const directoryRpc = vi.fn<FolderList>();
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
// Collect the real Action graph once, outside the timed cases.
await import('@/sync/ops/actions/defaultActionExecutor');

const originalStorage = storage.getState();
afterEach(async () => { await standardCleanup(); storage.setState(originalStorage); });

describe('useWorkspaceRepositoryTreeBrowser', () => {
    beforeEach(async () => {
        await homes.reset();
        directoryRpc.mockReset();
        await addFolderListingHomeForTests(homes, { serverIdentityId: 'srv_reload_home', list: request => directoryRpc(request),
            machineIds: ['listing-machine', 'write-machine', 'm1'] });
    });
    it.each([500, 501])('preserves the listing boundary and incompleteness for %i files through fresh, warm and offline trees', async (count) => {
        const scope = { serverId: 'srv_reload_home', machineId: 'listing-machine', rootPath: `/listing-${count}` };
        const workspaceCacheKey = buildWorkspaceCacheKey(scope);
        clearCachedWorkspaceRepositoryDirectoryEntries({ workspaceCacheKey });
        const files = Array.from({ length: count }, (_, index) => ({
            name: `f${String(index + 1).padStart(4, '0')}.txt`, type: 'file' as const, size: 1,
        }));
        directoryRpc.mockImplementation(async () => ({ success: true, entries: files.slice(0, 500), truncated: count > 500 }));
        const expectListing = (nodes: ReturnType<typeof useWorkspaceRepositoryTreeBrowser>['nodes']) => {
            expect(nodes.filter(node => node.type === 'file')).toHaveLength(500);
            expect(nodes.filter(node => node.type === 'file').at(-1)?.name).toBe('f0500.txt');
            expect(nodes.filter(node => node.type === 'info')).toEqual(count > 500 ? [expect.objectContaining({
                infoKind: 'truncated', entryCount: 500, parentDirectoryPath: '',
            })] : []);
        };
        const hook = await renderHook(() => useWorkspaceRepositoryTreeBrowser({ scope, enabled: true }));
        await waitForHomeGovernance(() => expectListing(hook.getCurrent().nodes));
        expect(directoryRpc.mock.calls[0]?.[0].payload).not.toHaveProperty('continuation');
        await hook.unmount();
        const { warmWorkspaceRepositoryDirectoryCache } = await import('@/sync/domains/workspaces/files/workspaceRepositoryDirectory');
        expect(await warmWorkspaceRepositoryDirectoryCache({ scope, directoryPath: '' }))
            .toMatchObject({ ok: true, truncated: count > 500 });
        const offline = await renderHook(() => useWorkspaceRepositoryTreeBrowser({ scope, enabled: false }));
        expectListing(offline.getCurrent().nodes);
        await offline.unmount();
        clearCachedWorkspaceRepositoryDirectoryEntries({ workspaceCacheKey });
    });

    it('appends a negotiated page through the rooted Files Action', async () => {
        const scope = { serverId: 'srv_reload_home', machineId: 'listing-machine', rootPath: '/paged-listing' };
        const machine = createMachineFixture({ id: scope.machineId, active: true,
            operationProtocolCapabilities: { filesystemDirectoryPaging: { protocolVersions: [1] } } });
        storage.setState({
            machines: { [scope.machineId]: machine },
            machineListByServerId: { [scope.serverId]: [machine] },
            machineRecordsByServerId: { [scope.serverId]: { [scope.machineId]: machine } },
        });
        const nextContinuation = { type: 'file', name: 'first.ts' } as const;
        directoryRpc.mockImplementation(async ({ payload }) => payload.continuation === null
            ? { success: true, entries: [{ type: 'file', name: 'first.ts' }], truncated: true, nextContinuation }
            : { success: true, entries: [{ type: 'file', name: 'last.ts' }], truncated: false });
        const hook = await renderHook(() => useWorkspaceRepositoryTreeBrowser({ scope, enabled: true }));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().nodes.at(-1)).toMatchObject({
                infoKind: 'more', continuation: nextContinuation,
            }));
            await act(async () => hook.getCurrent().loadMoreDirectory('', nextContinuation));
            expect(directoryRpc.mock.calls.map(([request]) => request.payload.continuation)).toEqual([null, nextContinuation]);
            expect(hook.getCurrent().nodes.map(node => node.path)).toEqual(['first.ts', 'last.ts']);
        } finally {
            await hook.unmount();
        }
    });

    it('keeps known Files and Media through an offline open and a refused background read', async () => {
        const scope = { serverId: 'srv_reload_home', machineId: 'listing-machine', rootPath: '/cached-media' };
        const open = (online: boolean) => renderHook(() => ({
            files: useWorkspaceRepositoryTreeBrowser({ scope, enabled: online }),
            media: useFolderGalleryModel({ scope, folderPath: '', enabled: true, online }),
        }));
        directoryRpc.mockResolvedValue({
            success: true, truncated: false, entries: [{ name: 'photo.png', type: 'file' }],
        });
        const first = await open(true);
        await waitForHomeGovernance(() => {
            expect(first.getCurrent().files.nodes.map(node => node.path)).toEqual(['photo.png']);
            expect(first.getCurrent().media.items).toHaveLength(1);
        });
        await first.unmount();

        directoryRpc.mockClear();
        const offline = await open(false);
        expect(offline.getCurrent().files.nodes.map(node => node.path)).toEqual(['photo.png']);
        expect(offline.getCurrent().media.items).toHaveLength(1);
        expect(offline.getCurrent().media.stale).toBe(true);
        expect(directoryRpc).not.toHaveBeenCalled();
        await offline.unmount();

        const refused = createDeferred<{ success: false; errorCode: string; error: string }>();
        directoryRpc.mockReturnValue(refused.promise);
        const reopened = await open(true);
        await waitForHomeGovernance(() => expect(directoryRpc).toHaveBeenCalledTimes(1));
        expect(reopened.getCurrent().files.rootLoading).toBe(false);
        expect(reopened.getCurrent().media.loading).toBe(false);
        await act(async () => refused.resolve({ success: false, errorCode: 'EACCES', error: 'Permission denied' }));
        expect(reopened.getCurrent().files.nodes.map(node => node.path)).toEqual(['photo.png']);
        expect(reopened.getCurrent().files.rootError).toBeNull();
        expect(reopened.getCurrent().media.items).toHaveLength(1);
        expect(reopened.getCurrent().media.failure).toBeNull();
        await reopened.unmount();

        directoryRpc.mockResolvedValue({ success: false, errorCode: 'ENOENT', error: 'Folder removed' });
        const gone = await open(true);
        await waitForHomeGovernance(() => {
            expect(gone.getCurrent().files.rootError).toBe('root_not_found');
            expect(gone.getCurrent().files.nodes).toEqual([]);
            expect(gone.getCurrent().media.failure).toMatchObject({ errorCode: 'ENOENT' });
            expect(gone.getCurrent().media.items).toEqual([]);
        });
        await gone.unmount();
        const offlineAfterRemoval = await open(false);
        expect(offlineAfterRemoval.getCurrent().files.nodes).toEqual([]);
        expect(offlineAfterRemoval.getCurrent().media.items).toEqual([]);
        await offlineAfterRemoval.unmount();
    });

    it.each([
        ['a deleted Project folder', '', 'ENOENT', 'root_not_found'],
        ['a Project folder replaced by a file', '', 'ENOTDIR', 'root_not_found'],
        ['a deleted folder inside the Project', 'src', 'ENOENT', 'ENOENT'],
        ['a folder without access', '', 'EACCES', 'EACCES'],
    ])('keeps the typed cause the computer gave for %s', async (_name, rootDirectoryPath, errorCode, expected) => {
        const scope = { serverId: 'srv_reload_home', machineId: 'listing-machine', rootPath: `/cause-${errorCode}-${rootDirectoryPath}` };
        directoryRpc.mockImplementation(async () => ({ success: false, errorCode, error: `${errorCode}: refused, scandir '${scope.rootPath}'` }));
        const hook = await renderHook(() => useWorkspaceRepositoryTreeBrowser({ scope, enabled: true, rootDirectoryPath }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().rootError).toBe(expected));
        await hook.unmount();
    });

    it('reopens the Project tree after the saved SSH sign-in is corrected', async () => {
        const scope = { serverId: 'srv_reload_home', machineId: 'listing-machine', rootPath: '/corrected-ssh' };
        directoryRpc.mockImplementation(async () => ({ success: false,
            errorCode: 'ssh_password_authentication_failed', error: 'private SSH diagnostic' }));
        const refused = await renderHook(() => useWorkspaceRepositoryTreeBrowser({ scope, enabled: true }));
        try {
            await waitForHomeGovernance(() => expect(refused.getCurrent().rootError).toBe('ssh_password_authentication_failed'));
        } finally {
            await refused.unmount();
        }
        directoryRpc.mockImplementation(async () => ({ success: true, entries: [{ name: 'ready.ts', type: 'file' }], truncated: false }));
        const reopened = await renderHook(() => useWorkspaceRepositoryTreeBrowser({ scope, enabled: true }));
        try {
            await waitForHomeGovernance(() => expect(reopened.getCurrent().nodes.map(node => node.path)).toEqual(['ready.ts']));
            expect(reopened.getCurrent().rootError).toBeNull();
        } finally {
            await reopened.unmount();
        }
    });

    it('reconciles real Write settlements through the transcript reducer and queues edits without guessing shell paths', async () => {
        const scope = { serverId: 'srv_reload_home', machineId: 'write-machine', rootPath: '/write-repo' };
        const sessionId = 'tree-write-stream';
        storage.setState({ sessions: { [sessionId]: createSessionFixture({ id: sessionId, serverId: scope.serverId,
            active: true, activeAt: Date.now(), thinking: true, thinkingAt: Date.now(), latestTurnStatus: 'in_progress',
            metadata: { path: scope.rootPath, machineId: scope.machineId, host: 'test' } }) },
            machines: { [scope.machineId]: createMachineFixture({ id: scope.machineId, active: true }) },
            sessionMessages: { [sessionId]: { messageIdsOldestFirst: [], messagesById: {}, messagesMap: {},
                reducerState: createReducer(), messagesVersion: 1, isLoaded: true,
                latestThinkingMessageId: null, latestThinkingMessageActivityAtMs: null } },
            sessionListRowsByServerId: {}, sessionListIndexByServerId: {}, ordinarySessionListMembershipByServerId: {},
            getProjectForSession: () => null,
        });
        let children: string[] = [];
        const listed: string[] = [];
        directoryRpc.mockImplementation(async request => {
            const path = String(request.payload.path);
            listed.push(path);
            return { success: true, truncated: false, entries: path === scope.rootPath
                ? [{ name: 'src', type: 'directory' }]
                : children.map(name => ({ name, type: 'file' })) };
        });
        const expandedPaths = ['src'];
        const onExpandedPathsChange = () => {};
        const hook = await renderHook(({ paused }: { paused: boolean }) => useWorkspaceRepositoryTreeBrowser({
            scope, enabled: true, expandedPaths, onExpandedPathsChange, reconciliationPaused: paused,
        }), { initialProps: { paused: false } });
        await waitForHomeGovernance(() => {
            expect(hook.getCurrent().nodes.map(node => node.path)).toEqual(['src']);
            expect(hook.getCurrent().nodes[0]?.isLoadingChildren).toBe(false);
        });
        const applyCall = (id: string, name: string, input: unknown) => storage.getState().applyMessages(sessionId, [{
            id: `call-${id}`, localId: null, createdAt: Date.now(), role: 'agent', isSidechain: false,
            content: [{ type: 'tool-call', id, name, input, description: null, uuid: `uuid-${id}`, parentUUID: null }],
        }]);
        const applyResult = (id: string, error = false) => storage.getState().applyMessages(sessionId, [{
            id: `result-${id}`, localId: null, createdAt: Date.now() + 1, role: 'agent', isSidechain: false,
            content: [{ type: 'tool-result', tool_use_id: id, content: 'settled', is_error: error,
                uuid: `result-uuid-${id}`, parentUUID: null }],
        }]);
        await act(async () => { applyCall('write', 'Write', { file_path: `${scope.rootPath}/src/created.ts`, content: 'hello' }); });
        expect([...hook.getCurrent().liveFileWrites.keys()]).toEqual(['src/created.ts']);
        expect(hook.getCurrent().nodes.map(node => node.path)).toEqual(['src']);
        listed.length = 0;
        children = ['created.ts'];
        await act(async () => { applyResult('write'); });
        await waitForHomeGovernance(() => expect(hook.getCurrent().nodes.map(node => node.path)).toEqual(['src', 'src/created.ts']));
        expect(listed).toEqual([`${scope.rootPath}/src`]);
        expect(hook.getCurrent().liveFileWrites.size).toBe(0);
        await hook.rerender({ paused: true });
        children = ['created.ts', 'batched.ts'];
        await act(async () => { applyCall('batched', 'Write', { file_path: 'src/batched.ts', content: 'partial' }); applyResult('batched', true); });
        expect(hook.getCurrent().nodes.map(node => node.path)).not.toContain('src/batched.ts');
        await hook.rerender({ paused: false });
        await waitForHomeGovernance(() => expect(hook.getCurrent().nodes.map(node => node.path)).toContain('src/batched.ts'));
        listed.length = 0;
        children = ['created.ts', 'batched.ts', 'shell.ts'];
        await act(async () => { applyCall('shell', 'Bash', { command: 'touch src/shell.ts' }); applyResult('shell'); });
        expect(listed).toEqual([]);
        expect(hook.getCurrent().nodes.map(node => node.path)).not.toContain('src/shell.ts');
    });

    it('reloads the mounted real tree after its qualified workspace directory cache is cleared', async () => {
        const scope = { serverId: 'srv_reload_home', machineId: 'm1', rootPath: '/reload-repo' };
        let name = 'before.ts';
        directoryRpc.mockImplementation(async request => {
            const path = String(request.payload.path);
            return { success: true, truncated: false, entries: [
                { name, type: 'file' },
            ] };
        });
        const hook = await renderHook(() => useWorkspaceRepositoryTreeBrowser({ scope, enabled: true }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().nodes.map(node => node.path)).toEqual(['before.ts']));
        expect(directoryRpc).toHaveBeenCalledWith(expect.objectContaining({ serverId: scope.serverId,
            machineId: scope.machineId, payload: expect.objectContaining({ path: scope.rootPath }) }));
        name = 'after.ts';
        await act(async () => clearCachedWorkspaceRepositoryDirectoryEntries({ workspaceCacheKey: buildWorkspaceCacheKey(scope) }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().nodes.map(node => node.path)).toEqual(['after.ts']));
        await hook.unmount();
    });
});
