import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createScmCapabilities, ScmWorkingSnapshotSchema } from '@happier-dev/protocol/scm';
import * as React from 'react';
import { renderHook } from '@/dev/testkit';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { hasScmEntriesDemand } from '@/scm/refresh/scmEntriesDemand';
import { scmRepositoryService } from '@/scm/scmRepositoryService';
import { scmStatusSync } from '@/scm/scmStatusSync';
import { storage } from '@/sync/domains/state/storage';
import { admitHomeCredential } from '@/sync/runtime/orchestration/homeAccountChange';
import { projectManager } from '@/sync/runtime/orchestration/projectManager';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { useWorkspaceScmSnapshotController } from './useWorkspaceScmSnapshotController';

type RpcRequest = Parameters<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc').machineRpcWithServerScope>[0];
const rpc = vi.hoisted(() => vi.fn<(request: RpcRequest) => Promise<unknown>>());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
    (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(request => {
        // These scenarios exercise incumbent refresh behavior while native enrollment is pending.
        if (request.method === RPC_METHODS.SCM_WORKSPACE_WATCH) return new Promise(resolve => {
            request.signal?.addEventListener('abort', () => resolve({ status: 'cancelled' }), { once: true });
        });
        return rpc(request);
    }));

const scope = { serverId: 'snapshot-home', machineId: 'snapshot-machine', rootPath: '/snapshot-repo' };
const snapshot = ScmWorkingSnapshotSchema.parse({
    projectKey: 'snapshot-machine:/snapshot-repo', fetchedAt: 1,
    repo: { isRepo: true, rootPath: scope.rootPath, backendId: 'git', mode: '.git' },
    capabilities: createScmCapabilities({ readStatus: true }),
    branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
    hasConflicts: false,
    entries: [{ path: 'src/a.ts', kind: 'modified', previousPath: null,
        stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 1, pendingRemoved: 0, isBinary: false },
        includeStatus: '', pendingStatus: 'pending', hasIncludedDelta: false, hasPendingDelta: true }],
    totals: { includedFiles: 0, pendingFiles: 1, untrackedFiles: 0, includedAdded: 0,
        includedRemoved: 0, pendingAdded: 1, pendingRemoved: 0 },
});

describe('useWorkspaceScmSnapshotController', () => {
    beforeEach(() => {
        projectManager.clear();
        storage.setState(storage.getInitialState(), true);
        rpc.mockReset().mockResolvedValue({ success: true, snapshot });
    });
    it('waits for measured demand, reads one page and appends only the next requested rows without pruning unseen selections', async () => {
        const machine = createMachineFixture({ id: scope.machineId, activeAt: Date.now(),
            operationProtocolCapabilities: { scmStatusSnapshotPaging: { protocolVersions: [1] } } });
        storage.setState({ machines: { [machine.id]: machine }, machineListByServerId: { [scope.serverId]: [machine] },
            machineListStatusByServerId: { [scope.serverId]: 'idle' } });
        const entries = Array.from({ length: 11 }, (_, index) => ({ ...snapshot.entries[0]!, path: `src/${index}.ts` }));
        const summary = { changedFiles: entries.length, includedAdded: 0, includedRemoved: 0, pendingAdded: entries.length, pendingRemoved: 0 };
        rpc.mockImplementation(async ({ payload }) => {
            const request = payload as { entriesPage?: { limit: number; cursor?: number; path?: string } };
            const page = request.entriesPage;
            const cursor = page?.cursor ?? 0;
            const selected = page?.path ? entries.filter(entry => entry.path === page.path)
                : entries.slice(cursor, page ? cursor + page.limit : undefined);
            return { success: true, snapshot: { ...snapshot, entries: selected, summary,
                totals: { ...snapshot.totals, pendingFiles: entries.length },
                ...(page ? { entriesPage: { totalFiles: entries.length,
                    nextCursor: page.path || cursor + page.limit >= entries.length ? null : cursor + page.limit } } : {}) } };
        });
        storage.getState().markWorkspaceScmCommitSelectionPaths(scope, ['src/10.ts', 'deleted.ts']);
        let entriesPageSize: number | null = null;
        const hook = await renderHook(() => useWorkspaceScmSnapshotController(scope, { entriesPageSize }));
        expect(rpc).not.toHaveBeenCalled();
        entriesPageSize = 3;
        await hook.rerender();
        await vi.waitFor(() => expect(hook.getCurrent().snapshot?.entries).toHaveLength(3));
        expect(rpc).toHaveBeenCalledTimes(1);
        expect(rpc.mock.calls[0]?.[0].payload).toMatchObject({ entriesPage: { limit: 3 } });
        expect(new Set(storage.getState().getWorkspaceScmCommitSelectionPaths(scope))).toEqual(new Set(['src/10.ts', 'deleted.ts']));
        await hook.getCurrent().loadMore();
        await vi.waitFor(() => expect(hook.getCurrent().snapshot?.entries.map(entry => entry.path)).toEqual(entries.slice(0, 6).map(entry => entry.path)));
        expect(rpc).toHaveBeenCalledTimes(2);
        expect(rpc.mock.calls[1]?.[0].payload).toMatchObject({ entriesPage: { limit: 3, cursor: 3 } });
        await hook.getCurrent().loadFile('src/10.ts');
        await vi.waitFor(() => expect(hook.getCurrent().snapshot?.entries).toHaveLength(7));
        expect(hook.getCurrent().snapshot?.entriesPage).toEqual({ totalFiles: 11, nextCursor: 6 });
        expect(rpc.mock.calls[2]?.[0].payload).toMatchObject({ entriesPage: { limit: 3, path: 'src/10.ts' } });
        await hook.getCurrent().loadMore();
        await vi.waitFor(() => expect(hook.getCurrent().snapshot?.entries).toHaveLength(10));
        expect(rpc.mock.calls[3]?.[0].payload).toMatchObject({ entriesPage: { limit: 3, cursor: 6 } });
        expect(new Set(hook.getCurrent().snapshot?.entries.map(entry => entry.path)).size).toBe(10);
        await hook.getCurrent().loadMore();
        await vi.waitFor(() => expect(hook.getCurrent().snapshot?.entriesPage?.nextCursor).toBeNull());
        expect(hook.getCurrent().snapshot?.entries).toHaveLength(11);
        expect(storage.getState().getWorkspaceScmCommitSelectionPaths(scope)).toEqual(['src/10.ts']);
        await hook.unmount();
    });
    it('reads accepted repository facts without a mount probe, while retaining explicit refresh', async () => {
        storage.getState().updateWorkspaceScmSnapshot(scope, snapshot);
        const hook = await renderHook(() => useWorkspaceScmSnapshotController(scope, { refreshOnMount: false }));
        expect(hook.getCurrent().snapshot).toBe(snapshot);
        expect(rpc).not.toHaveBeenCalled();
        await hook.getCurrent().refresh();
        expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ method: RPC_METHODS.SCM_STATUS_SNAPSHOT }));
        await hook.unmount();
    });
    describe('a retained surface', () => {
        const summaryOf = (changedFiles: number) => ({ ...snapshot, entries: [], detail: 'summary' as const, fetchedAt: 2,
            totals: { ...snapshot.totals, pendingFiles: changedFiles },
            summary: { changedFiles, includedAdded: 0, includedRemoved: 0, pendingAdded: changedFiles, pendingRemoved: 0 } });
        async function mountRetained() {
            let presented = true;
            const wrapper = ({ children }: { children?: React.ReactNode }) => (
                <PluginSurfaceFocusEligibilityProvider active presentationActive={presented}>{children}</PluginSurfaceFocusEligibilityProvider>);
            const hook = await renderHook(() => useWorkspaceScmSnapshotController(scope), { wrapper });
            await vi.waitFor(() => expect(hook.getCurrent().snapshot?.entries).toHaveLength(1));
            rpc.mockClear();
            return { hook, setPresented: async (next: boolean) => { presented = next; await hook.rerender(); } };
        }
        const readIsSummary = () => rpc.mock.calls.at(-1)?.[0]?.payload as Readonly<{ detail?: string }> | undefined;

        it('keeps its rows while hidden and revalidates once on return even when the counts did not move', async () => {
            const { hook, setPresented } = await mountRetained();
            const shown = hook.getCurrent().snapshot;
            await setPresented(false);
            expect(hook.getCurrent().snapshot).toBe(shown);
            // A hidden Review demands nothing: another reader's refresh of this slot reads counts only.
            expect(hasScmEntriesDemand({ kind: 'workspace', scope })).toBe(false);
            const { tryBuildWorkspaceCacheKey } = await import('@/sync/domains/workspaces/workspaceScope');
            const { getWorkspaceRepositoryDirectoryRevision } = await import('@/sync/domains/workspaces/files/workspaceRepositoryDirectoryRevision');
            const { setCachedWorkspaceRepositoryDirectoryEntries, getCachedWorkspaceRepositoryDirectoryEntries } = await import('@/sync/domains/workspaces/files/workspaceRepositoryDirectory');
            const workspaceCacheKey = tryBuildWorkspaceCacheKey(scope)!;
            const listing = { workspaceCacheKey, directoryPath: '' };
            setCachedWorkspaceRepositoryDirectoryEntries({ ...listing, entries: [{ name: 'a.ts', type: 'file' }] });
            const directoryRevision = getWorkspaceRepositoryDirectoryRevision(workspaceCacheKey);
            rpc.mockResolvedValue({ success: true, snapshot: summaryOf(1) });
            const counts = await renderHook(() => useWorkspaceScmSnapshotController(scope, { detail: 'summary', refreshOnMount: false }));
            await counts.getCurrent().refresh();
            expect(readIsSummary()?.detail).toBe('summary');
            expect(storage.getState().getWorkspaceScmSnapshot(scope)?.entries).toHaveLength(1);
            expect(getWorkspaceRepositoryDirectoryRevision(workspaceCacheKey)).toBe(directoryRevision);
            expect(getCachedWorkspaceRepositoryDirectoryEntries(listing)).toEqual([{ name: 'a.ts', type: 'file' }]);

            rpc.mockClear();
            await setPresented(true);
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(hook.getCurrent().snapshot).toBe(shown);
            expect(rpc).toHaveBeenCalledTimes(1);
            expect(getWorkspaceRepositoryDirectoryRevision(workspaceCacheKey)).toBe(directoryRevision);

            rpc.mockResolvedValue({ success: true, snapshot: { ...snapshot, branch: { ...snapshot.branch, head: 'release' } } });
            await counts.getCurrent().refresh();
            await vi.waitFor(() => expect(hook.getCurrent().snapshot?.branch.head).toBe('release'));
            expect(getWorkspaceRepositoryDirectoryRevision(workspaceCacheKey)).toBe(directoryRevision + 1);
            expect(getCachedWorkspaceRepositoryDirectoryEntries(listing)).toBeNull();
            await counts.unmount();
            await hook.unmount();
        });

        it('notices a hidden rename on return without a push or changed counts, with one background read', async () => {
            const { hook, setPresented } = await mountRetained();
            const shown = hook.getCurrent().snapshot;
            await setPresented(false);
            expect(rpc).not.toHaveBeenCalled();
            const moved = { ...snapshot, fetchedAt: 3,
                entries: [{ ...snapshot.entries[0]!, path: 'src/renamed.ts' }] };
            let answer!: (value: unknown) => void;
            rpc.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
            await setPresented(true);
            expect(hook.getCurrent().snapshot).toBe(shown);
            expect(rpc).toHaveBeenCalledTimes(1);
            answer({ success: true, snapshot: moved });
            await vi.waitFor(() => expect(hook.getCurrent().snapshot?.entries[0]?.path).toBe('src/renamed.ts'));
            await hook.rerender();
            expect(rpc).toHaveBeenCalledTimes(1);
            await hook.unmount();
        });

        it('shows its held rows at once and revalidates in the background once when the slot moved', async () => {
            const { hook, setPresented } = await mountRetained();
            const shown = hook.getCurrent().snapshot;
            await setPresented(false);
            rpc.mockResolvedValue({ success: true, snapshot: summaryOf(2) });
            const counts = await renderHook(() => useWorkspaceScmSnapshotController(scope, { detail: 'summary', refreshOnMount: false }));
            await counts.getCurrent().refresh();
            expect(storage.getState().getWorkspaceScmSnapshot(scope)).toMatchObject({ detail: 'summary', summary: { changedFiles: 2 } });
            expect(hook.getCurrent().snapshot).toBe(shown);

            const moved = { ...snapshot, fetchedAt: 3, entries: [snapshot.entries[0]!, { ...snapshot.entries[0]!, path: 'src/b.ts' }],
                totals: { ...snapshot.totals, pendingFiles: 2 } };
            let answer!: (value: unknown) => void;
            rpc.mockReset().mockImplementation(() => new Promise(resolve => { answer = resolve; }));
            await setPresented(true);
            await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));
            expect(readIsSummary()?.detail).toBeUndefined();
            // The read is in flight: the reader still has its rows, not a loading state.
            expect(hook.getCurrent().snapshot).toBe(shown);
            answer({ success: true, snapshot: moved });
            await vi.waitFor(() => expect(hook.getCurrent().snapshot?.entries).toHaveLength(2));
            expect(rpc).toHaveBeenCalledTimes(1);
            await counts.unmount();
            await hook.unmount();
        });

        const cachedRows = () => scmRepositoryService.readCachedSnapshotForMachinePath({
            serverId: scope.serverId, machineId: scope.machineId, path: scope.rootPath })?.entries.length ?? 0;

        it('frees the list when it closes, from the slot and the repository cache', async () => {
            const { hook } = await mountRetained();
            const state = storage.getState();
            expect(cachedRows()).toBe(1);
            await hook.unmount();
            await vi.waitFor(() => expect(state.getWorkspaceScmSnapshot(scope)?.entries).toEqual([]));
            expect(state.getWorkspaceScmSnapshot(scope)).toMatchObject({ detail: 'summary', summary: { changedFiles: 1 } });
            expect(cachedRows()).toBe(0);

            rpc.mockClear();
            const reopened = await renderHook(() => useWorkspaceScmSnapshotController(scope));
            await vi.waitFor(() => expect(reopened.getCurrent().snapshot?.entries).toHaveLength(1));
            expect(rpc).toHaveBeenCalled();
            await reopened.unmount();
        });

        it('frees the cached list on close even after the slot already moved to counts while hidden', async () => {
            const { hook, setPresented } = await mountRetained();
            await setPresented(false);
            rpc.mockResolvedValue({ success: true, snapshot: summaryOf(2) });
            const counts = await renderHook(() => useWorkspaceScmSnapshotController(scope, { detail: 'summary', refreshOnMount: false }));
            await counts.getCurrent().refresh();
            expect(storage.getState().getWorkspaceScmSnapshot(scope)?.detail).toBe('summary');
            expect(cachedRows()).toBe(1);
            await hook.unmount();
            await vi.waitFor(() => expect(cachedRows()).toBe(0));
            await counts.unmount();
        });
    });
    it('gives a counts reader no rows it could pin, while another consumer holds the list', async () => {
        const list = await renderHook(() => useWorkspaceScmSnapshotController(scope));
        const counts = await renderHook(() => useWorkspaceScmSnapshotController(scope, { detail: 'summary', refreshOnMount: false }));
        await vi.waitFor(() => expect(list.getCurrent().snapshot?.entries).toHaveLength(1));
        await vi.waitFor(() => expect(counts.getCurrent().snapshot?.summary?.changedFiles).toBe(1));
        const shown = counts.getCurrent().snapshot;
        expect(shown?.entries).toEqual([]);
        expect(shown).toMatchObject({ detail: 'summary', branch: { head: 'main' } });
        await counts.rerender();
        expect(counts.getCurrent().snapshot).toBe(shown);
        await counts.unmount();
        await list.unmount();
    });
    it('keeps the list while another presented consumer of the same workspace still holds it', async () => {
        const state = storage.getState();
        let presented = true;
        const wrapper = ({ children }: { children?: React.ReactNode }) => (
            <PluginSurfaceFocusEligibilityProvider active presentationActive={presented}>{children}</PluginSurfaceFocusEligibilityProvider>);
        const visible = await renderHook(() => useWorkspaceScmSnapshotController(scope));
        const hidden = await renderHook(() => useWorkspaceScmSnapshotController(scope, { refreshOnMount: false }), { wrapper });
        await vi.waitFor(() => expect(visible.getCurrent().snapshot?.entries).toHaveLength(1));
        rpc.mockClear();
        presented = false;
        await hidden.rerender();
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(hasScmEntriesDemand({ kind: 'workspace', scope })).toBe(true);
        expect(state.getWorkspaceScmSnapshot(scope)?.entries).toHaveLength(1);
        expect(visible.getCurrent().snapshot?.entries).toHaveLength(1);
        expect(rpc).not.toHaveBeenCalled();
        await hidden.unmount();
        await visible.unmount();
    });
    it('refreshes the addressed workspace, publishes status and prunes only its obsolete selections', async () => {
        const state = storage.getState();
        const other = { ...scope, serverId: 'other-home' };
        state.markWorkspaceScmCommitSelectionPaths(scope, ['src/a.ts', 'deleted.ts']);
        for (const path of ['src/a.ts', 'deleted.ts']) state.upsertWorkspaceScmCommitSelectionPatch(scope, { path, patch: 'retained patch' });
        state.markWorkspaceScmCommitSelectionPaths(other, ['deleted.ts']);
        state.updateWorkspaceScmSnapshotError(scope, { message: 'old error', at: 0 });

        const hook = await renderHook(() => useWorkspaceScmSnapshotController(scope));
        await vi.waitFor(() => expect(hook.getCurrent().snapshot?.entries.map(entry => entry.path)).toEqual(['src/a.ts']));
        expect(rpc).toHaveBeenCalledWith(expect.objectContaining({
            serverId: scope.serverId, machineId: scope.machineId, method: RPC_METHODS.SCM_STATUS_SNAPSHOT,
            payload: expect.objectContaining({ cwd: scope.rootPath }),
        }));
        expect(hook.getCurrent()).toMatchObject({ loading: false, error: null, snapshot: { branch: { head: 'main' } } });
        expect(state.getWorkspaceScmSnapshot(scope)?.entries.map(entry => entry.path)).toEqual(['src/a.ts']);
        expect(state.getWorkspaceScmSnapshotError(scope)).toBeNull();
        expect(state.getWorkspaceScmStatus(scope)).not.toBeNull();
        expect(state.getWorkspaceScmCommitSelectionPaths(scope)).toEqual(['src/a.ts']);
        expect(state.getWorkspaceScmCommitSelectionPatches(scope).map(patch => patch.path)).toEqual(['src/a.ts']);
        expect(state.getWorkspaceScmCommitSelectionPaths(other)).toEqual(['deleted.ts']);
        await hook.unmount();
    });

    it('coalesces concurrent and sequential mount refreshes on the same workspace while preserving checkout switch and explicit refresh (A4)', async () => {
        const first = await renderHook(() => useWorkspaceScmSnapshotController(scope, { detail: 'summary' }));
        await vi.waitFor(() => expect(first.getCurrent().snapshot?.branch.head).toBe('main'));
        expect(rpc).toHaveBeenCalledTimes(1);

        // Sequential sibling mount (e.g. Overview widget or Code tab mounting right after Header)
        // must reuse the fresh snapshot without firing a 2nd scm.status.snapshot RPC.
        const second = await renderHook(() => useWorkspaceScmSnapshotController(scope, { detail: 'summary' }));
        await new Promise(resolve => setTimeout(resolve, 10));
        expect(second.getCurrent().snapshot?.branch.head).toBe('main');
        expect(rpc).toHaveBeenCalledTimes(1);

        // Switching checkout (new rootPath) must fetch fresh for the new checkout.
        const otherCheckout = { ...scope, rootPath: '/snapshot-repo-worktree' };
        const switched = await renderHook(() => useWorkspaceScmSnapshotController(otherCheckout, { detail: 'summary' }));
        await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));

        // Explicit user refresh must always force a fresh read.
        await second.getCurrent().refresh();
        expect(rpc).toHaveBeenCalledTimes(3);

        await switched.unmount();
        await second.unmount();
        await first.unmount();
    });

    it('refreshes on mount when a hidden mutation invalidated the workspace within the freshness lease (A4)', async () => {
        const mutationScope = { serverId: 'mutation-home', machineId: 'mutation-machine', rootPath: '/mutation-repo' };
        const initialSnapshot = {
            ...snapshot,
            projectKey: 'mutation-machine:/mutation-repo',
            repo: { ...snapshot.repo, rootPath: mutationScope.rootPath },
            branch: { ...snapshot.branch, head: 'main' },
        };
        const mutatedSnapshot = {
            ...initialSnapshot,
            fetchedAt: 2,
            branch: { ...snapshot.branch, head: 'feature/mutated' },
        };
        rpc.mockResolvedValueOnce({ success: true, snapshot: initialSnapshot });

        // Register a live session mapped to this workspace so unmounting the SCM view retains
        // project freshness lease state while dropping active autoRefresh demand.
        const sessionId = 'sess-hidden-mutation';
        const machine = createMachineFixture({ id: mutationScope.machineId });
        const baseSession = createSessionFixture();
        const session = createSessionFixture({
            id: sessionId,
            metadata: { ...baseSession.metadata!, machineId: machine.id, path: mutationScope.rootPath },
        });
        storage.setState({
            machines: { [machine.id]: machine },
            sessions: { [session.id]: session },
            machineListByServerId: { [mutationScope.serverId]: [machine] },
            sessionListRowsByServerId: { [mutationScope.serverId]: { [session.id]: session } },
        });
        scmStatusSync.getSync(sessionId, mutationScope.serverId);

        const first = await renderHook(() => useWorkspaceScmSnapshotController(mutationScope, { detail: 'summary' }));
        await vi.waitFor(() => expect(first.getCurrent().snapshot?.branch.head).toBe('main'));
        expect(rpc).toHaveBeenCalledTimes(1);
        await first.unmount();

        // Confirm the freshness lease is active before the hidden mutation.
        expect(scmStatusSync.isWorkspaceSnapshotFreshForMount(mutationScope, { detail: 'summary' })).toBe(true);

        // Trigger a hidden mutation while no SCM view is mounted.
        scmStatusSync.invalidateFromMutation(sessionId, mutationScope.serverId);
        // No live demand while hidden, so mutation marks the workspace stale without firing an RPC yet.
        expect(rpc).toHaveBeenCalledTimes(1);
        expect(scmStatusSync.isWorkspaceSnapshotFreshForMount(mutationScope, { detail: 'summary' })).toBe(false);

        // Next mount within the 30s lease MUST treat the snapshot as stale and refresh.
        rpc.mockResolvedValueOnce({ success: true, snapshot: mutatedSnapshot });
        const remounted = await renderHook(() => useWorkspaceScmSnapshotController(mutationScope, { detail: 'summary' }));
        await vi.waitFor(() => expect(remounted.getCurrent().snapshot?.branch.head).toBe('feature/mutated'));
        expect(rpc).toHaveBeenCalledTimes(2);

        await remounted.unmount();
        scmStatusSync.clearForSession(sessionId, mutationScope.serverId);
    });

    it('scopes accountLeft cache cleanup to the departed Home while preserving unaffected Homes (A4)', async () => {
        const homeAScope = { serverId: 'departure-home-a', machineId: 'machine-a', rootPath: '/repo-a' };
        const homeBScope = { serverId: 'departure-home-b', machineId: 'machine-b', rootPath: '/repo-b' };
        const snapshotA = {
            ...snapshot,
            projectKey: 'machine-a:/repo-a',
            repo: { ...snapshot.repo, rootPath: homeAScope.rootPath },
            branch: { ...snapshot.branch, head: 'branch-a' },
        };
        const snapshotB = {
            ...snapshot,
            projectKey: 'machine-b:/repo-b',
            repo: { ...snapshot.repo, rootPath: homeBScope.rootPath },
            branch: { ...snapshot.branch, head: 'branch-b' },
        };
        rpc.mockImplementation(async ({ serverId }) => ({
            success: true,
            snapshot: serverId === homeAScope.serverId ? snapshotA : snapshotB,
        }));

        // Establish initial credentials for Home A so replacing them later triggers accountLeft for Home A only.
        admitHomeCredential(homeAScope.serverId, { token: 'token-home-a-1', secret: 'secret-home-a-1' });
        admitHomeCredential(homeBScope.serverId, { token: 'token-home-b-1', secret: 'secret-home-b-1' });

        const mountA = await renderHook(() => useWorkspaceScmSnapshotController(homeAScope, { detail: 'summary' }));
        const mountB = await renderHook(() => useWorkspaceScmSnapshotController(homeBScope, { detail: 'summary' }));
        await vi.waitFor(() => {
            expect(mountA.getCurrent().snapshot?.branch.head).toBe('branch-a');
            expect(mountB.getCurrent().snapshot?.branch.head).toBe('branch-b');
        });
        expect(rpc).toHaveBeenCalledTimes(2);
        expect(scmStatusSync.isWorkspaceSnapshotFreshForMount(homeAScope, { detail: 'summary' })).toBe(true);
        expect(scmStatusSync.isWorkspaceSnapshotFreshForMount(homeBScope, { detail: 'summary' })).toBe(true);

        // Trigger accountLeft on Home A only.
        admitHomeCredential(homeAScope.serverId, { token: 'token-home-a-2', secret: 'secret-home-a-2' });

        // Home A's freshness lease MUST be cleared while Home B's remains fresh!
        expect(scmStatusSync.isWorkspaceSnapshotFreshForMount(homeAScope, { detail: 'summary' })).toBe(false);
        expect(scmStatusSync.isWorkspaceSnapshotFreshForMount(homeBScope, { detail: 'summary' })).toBe(true);

        await mountA.unmount();
        await mountB.unmount();
    });
});
