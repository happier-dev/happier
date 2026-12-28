import { afterEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { renderHook } from '@/dev/testkit';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useSessionProjectScmSnapshot } from '@/sync/store/scmHooks';

import { storage } from '@/sync/domains/state/storage';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { EMPTY_SCM_CAPABILITIES } from './core/snapshotMappers';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm/operationError';
import { log } from '@/log';

import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { ScmStatusSync } from './scmStatusSync';
import { isSessionPathWithinRepoRoot } from './sync/paths';
import { resolveWorkspaceTargetForSessionFromState } from '@/sync/domains/session/resolveWorkspaceTargetForSessionFromState';
import { registerSuggestionFileSearchCacheClearer } from '@/sync/domains/input/suggestionFileCacheInvalidation';
import { projectManager } from '@/sync/runtime/orchestration/projectManager';
import { removeServerProfile, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import {
    getCachedWorkspaceRepositoryDirectoryEntries,
    setCachedWorkspaceRepositoryDirectoryEntries,
} from '@/sync/domains/workspaces/files/workspaceRepositoryDirectory';

const machineRpc = vi.hoisted(() => vi.fn());
// The authenticated Machine RPC transport is external; repository resolution,
// snapshot mapping, sync lifetimes and storage publication remain real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(machineRpc);
});

function makeSnapshot(entries: ScmWorkingSnapshot['entries']): ScmWorkingSnapshot {
    return {
        projectKey: 'm:/repo',
        fetchedAt: Date.now(),
        repo: { isRepo: true, rootPath: '/repo' },
        branch: { head: 'main', upstream: 'origin/main', ahead: 0, behind: 0, detached: false },
        stashCount: 0,
        hasConflicts: false,
        entries,
        totals: {
            includedFiles: entries.filter((e) => e.hasIncludedDelta).length,
            pendingFiles: entries.filter((e) => e.hasPendingDelta).length,
            untrackedFiles: entries.filter((e) => e.kind === 'untracked').length,
            includedAdded: entries.reduce((acc, e) => acc + e.stats.includedAdded, 0),
            includedRemoved: entries.reduce((acc, e) => acc + e.stats.includedRemoved, 0),
            pendingAdded: entries.reduce((acc, e) => acc + e.stats.pendingAdded, 0),
            pendingRemoved: entries.reduce((acc, e) => acc + e.stats.pendingRemoved, 0),
        },
    };
}

describe('isSessionPathWithinRepoRoot', () => {
    it('matches root path and nested paths only', () => {
        expect(isSessionPathWithinRepoRoot('/repo', '/repo')).toBe(true);
        expect(isSessionPathWithinRepoRoot('/repo/apps/ui', '/repo')).toBe(true);
        expect(isSessionPathWithinRepoRoot('/repo-other', '/repo')).toBe(false);
        expect(isSessionPathWithinRepoRoot('/tmp/repo', '/repo')).toBe(false);
    });

    it('does not reinterpret an unknown home as the filesystem root', () => {
        expect(isSessionPathWithinRepoRoot('~/repo', '/repo')).toBe(false);
        expect(isSessionPathWithinRepoRoot('~/repo-other', '/repo')).toBe(false);
    });
});

describe('repository scope snapshot publication and reuse', () => {
    const initialState = storage.getState();
    afterEach(() => {
        storage.setState(initialState, true);
        machineRpc.mockReset();
        vi.restoreAllMocks();
    });

    it('walks a registered Home Session list once per read and publishes only changed SCM facts', async () => {
        const { id: serverId } = await upsertServerProfile({ serverUrl: 'https://scm-status-scale.example.test' });
        const root = '/scale-repo';
        const machine = createMachineFixture({ id: 'scale-machine' });
        const base = createSessionFixture({ serverId });
        const sessions = Object.fromEntries(Array.from({ length: 3000 }, (_, index) => {
            const id = `scale-session-${index}`;
            return [id, createSessionFixture({ id, serverId, metadata: { ...base.metadata!, machineId: machine.id, path: root } })];
        }));
        let walks = 0;
        const rows = new Proxy(sessions, { ownKeys: (target) => {
            walks++;
            return Reflect.ownKeys(target);
        } });
        storage.setState({
            sessions,
            machineListByServerId: { [serverId]: [machine] },
            sessionListRowsByServerId: { [serverId]: rows },
        });
        const checkout = { ...makeSnapshot([]), repo: { isRepo: true, rootPath: root }, capabilities: EMPTY_SCM_CAPABILITIES };
        machineRpc.mockResolvedValue({ success: true, snapshot: checkout });
        const syncer = new ScmStatusSync();
        const target = resolveWorkspaceTargetForSessionFromState(storage.getState(), { sessionId: 'scale-session-0', serverId })!;
        let publications = 0;
        const unsubscribe = projectManager.subscribeScmSnapshots(() => { publications++; }, new Set([target.workspaceCacheKey]));
        const sync = syncer.getSync('scale-session-0', serverId);
        const measureRead = async () => {
            walks = 0;
            publications = 0;
            const start = performance.now();
            await sync.invalidateAndAwait();
            return { walks, publications, ms: Math.round(performance.now() - start) };
        };
        try {
            const opening = await measureRead();
            console.info('SCM first read', opening);
            const snapshot = storage.getState().getSessionProjectScmSnapshot('scale-session-0', serverId);
            expect(snapshot?.repo.rootPath).toBe(root);
            expect(storage.getState().getSessionProjectScmSnapshot('scale-session-2999', serverId)).toBe(snapshot);
            const unchanged = await measureRead();
            console.info('SCM unchanged read', unchanged);
            expect(machineRpc).toHaveBeenCalledTimes(2);
            expect([opening, unchanged]).toMatchObject([
                { walks: 1, publications: 1 },
                { walks: 1, publications: 0 },
            ]);

            machineRpc.mockResolvedValue({ success: true, snapshot: { ...checkout, branch: { ...checkout.branch, head: 'updated' } } });
            const changed = await measureRead();
            console.info('SCM changed read', changed);
            expect(changed).toMatchObject({ walks: 1, publications: 1 });
            expect(storage.getState().getSessionProjectScmSnapshot('scale-session-2999', serverId)?.branch.head).toBe('updated');

            machineRpc.mockRejectedValue(Object.assign(new Error(RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE), {
                rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
            }));
            expect(await measureRead()).toMatchObject({ walks: 0, publications: 1 });
            const failure = storage.getState().getSessionProjectScmSnapshotError('scale-session-0', serverId);
            expect(failure?.errorCode).toBe('BACKEND_UNAVAILABLE');
            expect(storage.getState().getSessionProjectScmSnapshotError('scale-session-2999', serverId)).toBe(failure);
            expect(await measureRead()).toMatchObject({ walks: 0, publications: 0 });
            expect(storage.getState().getSessionProjectScmSnapshotError('scale-session-0', serverId)).toBe(failure);
            expect(machineRpc).toHaveBeenCalledTimes(5);
        } finally {
            unsubscribe();
            syncer.stopEntriesDemandAdmissions();
            syncer.stopEntriesDemandReleases();
            sync.stop();
            await removeServerProfile(serverId);
        }
    });

    it('offers Start only for an admitted managed workspace whose provider reports it stopped', async () => {
        const rootPath = '/managed-stopped-repository';
        const scope = { serverId: 'exact-home', machineId: 'stopped-controller', rootPath,
            workspace: { v: 2, kind: 'managed', serverId: 'exact-home', workspaceId: 'stopped-project', managedId: 'guest',
                controller: { machineId: 'stopped-controller', installationId: 'install' }, rootPath } } as const;
        const syncer = new ScmStatusSync();
        const readError = () => storage.getState().getWorkspaceScmSnapshotError(scope);
        const refresh = () => syncer.getWorkspaceSync(scope).invalidateAndAwait();

        machineRpc.mockResolvedValueOnce({ success: false, errorCode: 'BACKEND_UNAVAILABLE', actionErrorCode: 'managed_power_required' });
        await refresh();
        expect(readError()).toMatchObject({ errorCode: 'managed_power_required', nextAction: { kind: 'start_workspace' } });
        expect(storage.getState().getWorkspaceScmSnapshotError({
            serverId: scope.serverId, machineId: scope.machineId, rootPath,
        })).toBeNull();

        // A folder that was not open yet is refused before any Git read: the daemon's plain failure reply.
        machineRpc.mockResolvedValueOnce({ success: true, snapshot: null });
        await refresh();
        machineRpc.mockResolvedValueOnce({ error: 'The workspace is stopped', errorCode: 'managed_power_required' });
        await refresh();
        expect(readError()).toMatchObject({ errorCode: 'managed_power_required', nextAction: { kind: 'start_workspace' } });

        machineRpc.mockResolvedValueOnce({ success: false, errorCode: 'BACKEND_UNAVAILABLE', actionErrorCode: 'workspace_target_unavailable' });
        await refresh();
        expect(readError()).toMatchObject({ errorCode: 'BACKEND_UNAVAILABLE' });
        expect(readError()).not.toHaveProperty('nextAction');
    });

    it.each([undefined, 'exact-home'])('preserves refresh failure identity on Home %s through real repository publication', async (serverId) => {
        const machine = createMachineFixture({ id: 'r297-machine' });
        const base = createSessionFixture();
        const session = createSessionFixture({ id: 'r297-session', metadata: { ...base.metadata!, machineId: machine.id, path: '/r297-repo' } });
        storage.setState({
            machines: { [machine.id]: machine }, sessions: { [session.id]: session },
            ...(serverId ? {
                machineListByServerId: { [serverId]: [machine] },
                sessionListRowsByServerId: { [serverId]: { [session.id]: session } },
            } : {}),
        });
        const syncer = new ScmStatusSync();
        const detail = 'TypeError: Snapshot normalization failed';
        const logCount = () => log.getLogs().filter(line => line.includes(detail)).length;
        const before = logCount();
        try {
            machineRpc.mockRejectedValueOnce(new TypeError('Snapshot normalization failed\nprivate second line'));
            await syncer.getSync(session.id, serverId).invalidateAndAwait();
            const failure = storage.getState().getSessionProjectScmSnapshotError(session.id, serverId);
            expect(failure).toMatchObject({ errorCode: 'REPOSITORY_REFRESH_FAILED' });
            expect(failure?.message).not.toBe(RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE);
            expect(failure?.message).not.toContain('normalization');
            expect(logCount() - before).toBe(1);

            // The transport succeeds, then the real snapshot normalizer throws locally.
            machineRpc.mockResolvedValueOnce({ success: true, snapshot: { ...makeSnapshot([]), repo: undefined } });
            await syncer.getSync(session.id, serverId).invalidateAndAwait();
            expect(storage.getState().getSessionProjectScmSnapshotError(session.id, serverId))
                .toMatchObject({ errorCode: 'REPOSITORY_REFRESH_FAILED' });

            machineRpc.mockRejectedValueOnce(Object.assign(new Error(RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE), {
                rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
            }));
            await syncer.getSync(session.id, serverId).invalidateAndAwait();
            expect(storage.getState().getSessionProjectScmSnapshotError(session.id, serverId)).toMatchObject({
                errorCode: 'BACKEND_UNAVAILABLE', message: RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE,
            });
        } finally {
            syncer.stop(session.id, serverId);
        }
    });

    it('clears the exact Home workspace directory cache of the refreshed repository only', async () => {
        const serverId = 'cache-home';
        const machine = createMachineFixture({ id: 'cache-machine' });
        const otherMachine = createMachineFixture({ id: 'cache-other-machine' });
        const otherHome = 'cache-other-home';
        const base = createSessionFixture();
        const refreshed = createSessionFixture({ id: 'cache-session', metadata: { ...base.metadata!, machineId: machine.id, path: '/cache-repo' } });
        const other = createSessionFixture({ id: 'cache-other', metadata: { ...base.metadata!, machineId: machine.id, path: '/cache-other-repo' } });
        const nested = createSessionFixture({ id: 'cache-nested', metadata: { ...refreshed.metadata!, path: '/cache-repo/src' } });
        const elsewhere = createSessionFixture({ id: 'cache-elsewhere', metadata: { ...refreshed.metadata!, machineId: otherMachine.id } });
        const homeRows = Object.fromEntries([refreshed, other, nested, elsewhere].map(session => [session.id, session]));
        storage.setState({
            machines: { [machine.id]: machine, [otherMachine.id]: otherMachine },
            sessions: homeRows,
            machineListByServerId: { [serverId]: [machine, otherMachine], [otherHome]: [machine] },
            sessionListRowsByServerId: { [serverId]: homeRows, [otherHome]: { [refreshed.id]: refreshed } },
        });
        const workspaceCacheKey = (sessionId: string) => {
            const target = resolveWorkspaceTargetForSessionFromState(storage.getState(), { sessionId, serverId });
            expect(target).not.toBeNull();
            return target!.workspaceCacheKey;
        };
        const entries = [{ name: 'README.md', type: 'file' as const }];
        for (const sessionId of [refreshed.id, other.id]) {
            setCachedWorkspaceRepositoryDirectoryEntries({ workspaceCacheKey: workspaceCacheKey(sessionId), directoryPath: '', entries });
        }
        const checkout = { ...makeSnapshot([]), repo: { isRepo: true, rootPath: '/cache-repo' }, capabilities: EMPTY_SCM_CAPABILITIES };
        machineRpc.mockResolvedValue({ success: true, snapshot: checkout });
        const syncer = new ScmStatusSync();
        try {
            // The other repository's Session holds a sync too, so only the project filter can keep its cache.
            syncer.getSync(other.id, serverId);
            await syncer.getSync(refreshed.id, serverId).invalidateAndAwait();
            const readSnapshot = storage.getState().getSessionProjectScmSnapshot;
            const snapshot = readSnapshot(refreshed.id, serverId);
            expect(snapshot?.repo.rootPath).toBe('/cache-repo');
            expect(readSnapshot(nested.id, serverId)).toBe(snapshot);
            expect(workspaceCacheKey(nested.id)).not.toBe(workspaceCacheKey(refreshed.id));
            expect(readSnapshot(other.id, serverId)).toBeNull();
            expect(readSnapshot(elsewhere.id, serverId)).toBeNull();
            expect(readSnapshot(refreshed.id, otherHome)).toBeNull();
            // The first checkout seen is the baseline: the listing just read still describes it.
            expect(getCachedWorkspaceRepositoryDirectoryEntries({ workspaceCacheKey: workspaceCacheKey(refreshed.id), directoryPath: '' })).toEqual(entries);

            machineRpc.mockResolvedValue({ success: true, snapshot: { ...checkout, branch: { ...checkout.branch, head: 'another-branch' } } });
            await syncer.getSync(refreshed.id, serverId).invalidateAndAwait();
            expect(getCachedWorkspaceRepositoryDirectoryEntries({ workspaceCacheKey: workspaceCacheKey(refreshed.id), directoryPath: '' })).toBeNull();
            expect(getCachedWorkspaceRepositoryDirectoryEntries({ workspaceCacheKey: workspaceCacheKey(other.id), directoryPath: '' })).toEqual(entries);
        } finally {
            syncer.stop(refreshed.id, serverId);
            syncer.stop(nested.id, serverId);
            syncer.stop(other.id, serverId);
        }
    });

    it.each(['parent', 'child', 'concurrent'] as const)('reads both checkouts and preserves the nested selection (%s)', async (first) => {
        const { id: serverId } = await upsertServerProfile({ serverUrl: 'https://scm-nested.example.test' });
        const machine = createMachineFixture({ id: 'nested-machine' });
        const root = `/nested-checkouts-${first}`;
        const childRoot = `${root}/embedded`;
        const base = createSessionFixture({ serverId });
        const session = (id: string, path: string) => createSessionFixture({
            id, serverId, metadata: { ...base.metadata!, path, machineId: machine.id },
        });
        const sessions = {
            parent: session('parent', root),
            member: session('member', `${root}/src`),
            child: session('child', childRoot),
            childMember: session('childMember', `${childRoot}/src`),
        };
        storage.setState({
            sessions, machineListByServerId: { [serverId]: [machine] },
            sessionListRowsByServerId: { [serverId]: sessions },
        });
        const entry = {
            path: 'child.txt', previousPath: null, kind: 'modified' as const, includeStatus: '.', pendingStatus: 'M',
            hasIncludedDelta: false, hasPendingDelta: true,
            stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 1, pendingRemoved: 0, isBinary: false },
        };
        let parentBranch = 'main';
        machineRpc.mockImplementation(async ({ payload }) => {
            const nested = payload?.cwd === childRoot || payload?.cwd === `${childRoot}/src`;
            const snapshot = makeSnapshot(nested ? [entry] : []);
            return { success: true, snapshot: { ...snapshot, capabilities: EMPTY_SCM_CAPABILITIES,
                repo: { isRepo: true, rootPath: nested ? childRoot : root },
                branch: { ...snapshot.branch, head: nested ? 'nested' : parentBranch } } };
        });
        const requestedPaths = () => machineRpc.mock.calls
            .filter(([request]) => request?.method === RPC_METHODS.SCM_STATUS_SNAPSHOT)
            .map(([request]) => request.payload.cwd);
        const snapshot = (id: keyof typeof sessions) => storage.getState().getSessionProjectScmSnapshot(id, serverId);
        const syncer = new ScmStatusSync();
        const refresh = (id: keyof typeof sessions) => syncer.getSync(id, serverId).invalidateAndAwait();
        try {
            if (first === 'concurrent') {
                await Promise.all([refresh('parent'), refresh('child')]);
            } else {
                await refresh(first);
                await refresh(first === 'parent' ? 'child' : 'parent');
            }
            const selection = () => storage.getState().getSessionProjectScmCommitSelectionPaths('child', serverId);
            storage.getState().markSessionProjectScmCommitSelectionPaths('child', ['child.txt'], serverId);

            parentBranch = 'main-updated';
            await refresh('parent');
            expect(snapshot('parent')?.branch.head).toBe('main-updated');
            expect(snapshot('member')).toBe(snapshot('parent'));
            expect(snapshot('child')?.branch.head).toBe('nested');
            expect(snapshot('childMember')).toBe(snapshot('child'));
            expect(selection()).toEqual(['child.txt']);
            await refresh('child');
            expect(requestedPaths()).toEqual(first === 'child'
                ? [childRoot, root, root, childRoot] : [root, childRoot, root, childRoot]);
            await refresh('member');
            expect(snapshot('member')).toBe(snapshot('parent'));
            expect(syncer.getSync('member', serverId)).toBe(syncer.getSync('parent', serverId));
        } finally {
            syncer.stopEntriesDemandAdmissions();
            syncer.stopEntriesDemandReleases();
            for (const id of Object.keys(sessions)) syncer.stop(id, serverId);
            await removeServerProfile(serverId);
        }
    });

    it.each(([1, 5, 30] as const).flatMap(count =>
        (['shared', 'distinct', 'symlink'] as const).flatMap(layout =>
            (['sequential', 'concurrent'] as const).map(order => ({ count, layout, order })),
        ),
    ))('opens $count Sessions in $layout folders ($order) with one read per folder', async ({ count, layout, order }) => {
        const name = `folder-${layout}-${order}-${count}`;
        const { id: serverId } = await upsertServerProfile({ serverUrl: 'https://scm-open-folders.example.test' });
        const machine = createMachineFixture({ id: name });
        const root = `/work/test/checkout/${name}`;
        const base = createSessionFixture({ serverId });
        const session = (id: string, path: string) => createSessionFixture({
            id, serverId, metadata: { ...base.metadata!, path, machineId: machine.id },
        });
        const parent = session(`${name}-parent`, root);
        const folders = Array.from({ length: count }, (_, index) => layout === 'symlink' ? `${root}-link`
            : `${root}/folder-${layout === 'shared' ? 0 : index}`);
        const members = folders.map((path, index) => session(`${name}-${index}`, path));
        const sessions = Object.fromEntries([parent, ...members].map(row => [row.id, row]));
        storage.setState({
            sessions, machines: { [machine.id]: machine },
            machineListByServerId: { [serverId]: [machine] }, sessionListRowsByServerId: { [serverId]: sessions },
        });
        machineRpc.mockResolvedValue({ success: true, snapshot: {
            ...makeSnapshot([]), repo: { isRepo: true, rootPath: root }, capabilities: EMPTY_SCM_CAPABILITIES,
        } });
        const requestedPaths = () => machineRpc.mock.calls
            .filter(([request]) => request?.method === RPC_METHODS.SCM_STATUS_SNAPSHOT)
            .map(([request]) => request.payload.cwd);
        const syncer = new ScmStatusSync();
        const open = async (id: string) => {
            await syncer.invalidateFromAutoRefreshAndAwait(id, serverId);
            await syncer.getSync(id, serverId).awaitQueue();
        };
        try {
            await open(parent.id);
            machineRpc.mockClear();
            if (order === 'sequential') {
                for (const { id } of members) await open(id);
            } else {
                await Promise.all(members.map(({ id }) => open(id)));
            }
            const opened = requestedPaths();
            machineRpc.mockClear();
            // Changes applies its loaded Sessions by bare ID, including those opened by exact Home.
            for (const { id } of members) syncer.invalidate(id);
            await Promise.all(members.map(({ id }) => syncer.getSync(id).awaitQueue()));
            expect({ opened: opened.toSorted(), afterChanges: requestedPaths() }).toEqual({
                opened: [...new Set(folders)].toSorted(), afterChanges: [],
            });
            for (const { id } of members) {
                expect(storage.getState().getSessionProjectScmSnapshot(id, serverId)?.repo.rootPath).toBe(root);
                expect(syncer.getSync(id, serverId)).toBe(syncer.getSync(parent.id, serverId));
            }
        } finally {
            syncer.stopEntriesDemandAdmissions();
            syncer.stopEntriesDemandReleases();
            for (const id of Object.keys(sessions)) {
                syncer.stop(id, serverId);
                syncer.stop(id);
            }
            await removeServerProfile(serverId);
        }
    });

    it('refreshes the covering checkout for a push from an unopened folder', async () => {
        const { id: serverId } = await upsertServerProfile({ serverUrl: 'https://scm-folder-push.example.test' });
        const rootPath = '/folder-push';
        const childPath = `${rootPath}/embedded`;
        const machine = createMachineFixture({ id: 'folder-push-machine' });
        const base = createSessionFixture({ serverId });
        const session = (id: string, path: string) => createSessionFixture({
            id, serverId, metadata: { ...base.metadata!, path, machineId: machine.id },
        });
        const parent = session('folder-push-parent', rootPath);
        const child = session('folder-push-child', childPath);
        const member = session('folder-push-member', `${rootPath}/src`);
        const childMember = session('folder-push-child-member', `${childPath}/src`);
        const sessions = Object.fromEntries([parent, child, member, childMember].map(row => [row.id, row]));
        storage.setState({
            sessions, machineListByServerId: { [serverId]: [machine] }, sessionListRowsByServerId: { [serverId]: sessions },
        });
        const scope = (rootPath: string) => ({ serverId, machineId: machine.id, rootPath });
        let branch = 'main';
        machineRpc.mockImplementation(async ({ payload }) => ({ success: true, snapshot: {
            ...makeSnapshot([]), repo: { isRepo: true, rootPath: payload.cwd }, capabilities: EMPTY_SCM_CAPABILITIES,
            branch: { head: branch, upstream: null, ahead: 0, behind: 0, detached: false },
        } }));
        const syncer = new ScmStatusSync();
        const retain = (root: string) => syncer.retainAutoRefresh({
            scope: scope(root), intervalMs: 0, refreshOnRetain: false, watchOnRetain: false,
        });
        const releases = [retain(rootPath), retain(childPath)];
        try {
            await syncer.invalidateFromUserAndAwait(parent.id, serverId);
            await syncer.invalidateFromUserAndAwait(child.id, serverId);
            machineRpc.mockClear();
            branch = 'updated';
            await syncer.invalidateFromMutationAndAwait(member.id, serverId);
            await syncer.invalidateFromMutationAndAwait(childMember.id, serverId);
            const state = storage.getState();
            expect({
                reads: machineRpc.mock.calls.map(([request]) => request.payload.cwd),
                parent: state.getWorkspaceScmSnapshot(scope(rootPath))?.branch.head,
                child: state.getWorkspaceScmSnapshot(scope(childPath))?.branch.head,
            }).toEqual({ reads: [rootPath, childPath], parent: 'updated', child: 'updated' });
        } finally {
            for (const release of releases) release();
            syncer.stopEntriesDemandAdmissions();
            syncer.stopEntriesDemandReleases();
            for (const id of Object.keys(sessions)) syncer.stop(id, serverId);
            await removeServerProfile(serverId);
        }
    });

    it('refreshes the inner Project at its own address after the outer Session paints it', async () => {
        const { id: serverId } = await upsertServerProfile({ serverUrl: 'https://scm-project-checkout.example.test' });
        const outer = '/project-checkout';
        const inner = `${outer}/embedded`;
        const machine = createMachineFixture({ id: 'project-checkout-machine' });
        const base = createSessionFixture({ serverId });
        const session = (id: string, path: string) => createSessionFixture({
            id, serverId, metadata: { ...base.metadata!, path, machineId: machine.id },
        });
        const parent = session('project-checkout-parent', outer);
        const child = session('project-checkout-child', inner);
        const sessions = { [parent.id]: parent, [child.id]: child };
        storage.setState({
            sessions, machineListByServerId: { [serverId]: [machine] }, sessionListRowsByServerId: { [serverId]: sessions },
        });
        machineRpc.mockImplementation(async ({ payload }) => ({ success: true, snapshot: {
            ...makeSnapshot([]), repo: { isRepo: true, rootPath: payload.cwd }, capabilities: EMPTY_SCM_CAPABILITIES,
        } }));
        const syncer = new ScmStatusSync();
        const scope = { serverId, machineId: machine.id, rootPath: inner };
        try {
            await syncer.invalidateFromUserAndAwait(parent.id, serverId);
            expect(storage.getState().getWorkspaceScmSnapshot(scope)?.repo.rootPath).toBe(outer);
            await syncer.invalidateFromUserAndAwait(scope);
            expect({
                requested: machineRpc.mock.calls.at(-1)?.[0].payload.cwd,
                rootPath: storage.getState().getWorkspaceScmSnapshot(scope)?.repo.rootPath,
            }).toEqual({ requested: inner, rootPath: inner });
        } finally {
            syncer.stopEntriesDemandAdmissions();
            syncer.stopEntriesDemandReleases();
            syncer.stop(parent.id, serverId);
            syncer.getWorkspaceSync(scope).stop();
            await removeServerProfile(serverId);
        }
    });

    it.each([
        { scenario: 'Project opened first', removesInnerCheckout: false },
        { scenario: 'inner checkout removed', removesInnerCheckout: true },
    ])('replaces a Session snapshot from a different checkout ($scenario)', async ({ removesInnerCheckout }) => {
        const { id: serverId } = await upsertServerProfile({ serverUrl: 'https://scm-session-checkout.example.test' });
        const outer = removesInnerCheckout ? '/removed-checkout' : '/known-checkout';
        const inner = `${outer}/in`;
        const memberPath = removesInnerCheckout ? inner : `${inner}/src`;
        const machine = createMachineFixture({ id: 'session-checkout-machine' });
        const base = createSessionFixture({ serverId });
        const session = (id: string, path: string) => createSessionFixture({
            id: `${outer.slice(1)}-${id}`, serverId, metadata: { ...base.metadata!, path, machineId: machine.id },
        });
        const parent = session('parent', outer);
        const member = session('member', memberPath);
        const sessions = { [parent.id]: parent, [member.id]: member };
        storage.setState({
            sessions, machineListByServerId: { [serverId]: [machine] }, sessionListRowsByServerId: { [serverId]: sessions },
        });
        let innerExists = true;
        machineRpc.mockImplementation(async ({ payload }) => ({
            success: true,
            snapshot: {
                ...makeSnapshot([]),
                repo: { isRepo: true, rootPath: innerExists && payload.cwd !== outer ? inner : outer },
                capabilities: EMPTY_SCM_CAPABILITIES,
            },
        }));
        const readPaths = () => machineRpc.mock.calls
            .filter(([request]) => request?.method === RPC_METHODS.SCM_STATUS_SNAPSHOT)
            .map(([request]) => request.payload.cwd);
        const syncer = new ScmStatusSync();
        const scope = { serverId, machineId: machine.id, rootPath: inner };
        const open = (id: string) => syncer.invalidateFromAutoRefreshAndAwait(id, serverId);
        const refresh = (id: string) => syncer.invalidateFromUserAndAwait(id, serverId);
        const memberRoot = () => storage.getState().getSessionProjectScmSnapshot(member.id, serverId)?.repo.rootPath;
        try {
            await open(parent.id);
            expect(memberRoot()).toBe(outer);
            if (removesInnerCheckout) {
                await open(member.id);
                expect(memberRoot()).toBe(inner);
                innerExists = false;
                await refresh(parent.id);
                await refresh(member.id);
                expect({ reads: readPaths(), root: memberRoot() }).toEqual({
                    reads: [outer, inner, outer, inner], root: outer,
                });
            } else {
                await syncer.ensureWorkspaceFreshForMountAndAwait(scope, { detail: 'summary' });
                expect(storage.getState().getWorkspaceScmSnapshot(scope)?.repo.rootPath).toBe(inner);
                await open(member.id);
                const openedRoot = memberRoot();
                await refresh(member.id);
                expect({ reads: readPaths(), openedRoot, refreshedRoot: memberRoot() }).toEqual({
                    reads: [outer, inner, memberPath, inner], openedRoot: inner, refreshedRoot: inner,
                });
            }
        } finally {
            syncer.stopEntriesDemandAdmissions();
            syncer.stopEntriesDemandReleases();
            syncer.stop(parent.id, serverId);
            syncer.stop(member.id, serverId);
            syncer.getWorkspaceSync(scope).stop();
            await removeServerProfile(serverId);
        }
    });

    it('keeps identical session and repository IDs on different Homes in independent sync lifetimes', () => {
        const machine = createMachineFixture({ id: 'm' });
        const base = createSessionFixture();
        const session = createSessionFixture({ id: 'same', metadata: { ...base.metadata!, machineId: 'm', path: '/repo' } });
        storage.setState({
            sessions: { same: session },
            machineListByServerId: { a: [machine], b: [machine] },
            sessionListRowsByServerId: { a: { same: session }, b: { same: session } },
        });
        const syncer = new ScmStatusSync();
        const a = syncer.getSync('same', 'a');
        const b = syncer.getSync('same', 'b');
        expect(a).not.toBe(b);
        expect(syncer.getSync('same', 'a')).toBe(a);
        syncer.stop('same', 'b');
        expect(syncer.getSync('same', 'a')).toBe(a);
        syncer.stop('same', 'a');
    });

    it('clears only the deleted carrier Home when the same Session id lives on another Home', () => {
        const machine = createMachineFixture({ id: 'm', active: true, activeAt: 1 });
        const base = createSessionFixture();
        const session = createSessionFixture({ id: 'same', metadata: { ...base.metadata!, machineId: 'm', path: '/repo' } });
        storage.setState({
            machines: { m: machine },
            machineListByServerId: { a: [machine], b: [machine] },
            sessions: { same: session },
            sessionListRowsByServerId: { a: { same: session }, b: { same: session } },
        });
        const syncer = new ScmStatusSync();
        const a = syncer.getSync('same', 'a');
        const b = syncer.getSync('same', 'b');

        // The canonical deletion owner knows the retired carrier's Home; clearing by
        // bare id alone leaves the exact-Home mapping and its project sync alive.
        syncer.clearForSession('same', 'a');

        expect(syncer.getSync('same', 'a')).not.toBe(a);
        expect(syncer.getSync('same', 'b')).toBe(b);
        syncer.stop('same', 'a');
        syncer.stop('same', 'b');
    });

    it.each([
        { root: 'c:/users/alice/repo', home: 'C:\\Users\\Alice\\', member: 'C:\\Users\\Alice\\Repo/src', late: '\\\\?\\C:\\USERS\\ALICE\\repo\\late', sibling: 'C:\\Users\\Alice\\repo2' },
        { root: '//server/share/repo', home: '\\\\Server\\Share\\', member: '\\\\?\\UNC\\SERVER\\SHARE\\Repo\\src', late: '\\\\server\\SHARE\\repo/late', sibling: '\\\\server\\share\\repo2' },
        { root: '/home/alice/repo', home: '/home/alice/', member: '~/repo/src', late: '~\\repo/late', sibling: '/home/alice2/repo' },
    ])('publishes and reuses $root across equivalent path spellings', async ({ root, home, member, late, sibling }) => {
        const machine = createMachineFixture();
        const session = (id: string, path: string, machineId = machine.id) => {
            const base = createSessionFixture();
            return createSessionFixture({ id, metadata: { ...base.metadata!, path, machineId, homeDir: undefined } });
        };
        storage.setState({
            machines: { [machine.id]: { ...machine, metadata: { ...machine.metadata!, homeDir: home } } },
            sessions: {
                root: session('root', root),
                member: session('member', member),
                sibling: session('sibling', sibling),
                otherMachine: session('otherMachine', member, 'other-machine'),
            },
        });
        const rpc = machineRpc.mockResolvedValue({
            success: true,
            snapshot: { ...makeSnapshot([]), repo: { isRepo: true, rootPath: root }, capabilities: EMPTY_SCM_CAPABILITIES },
        });
        const syncer = new ScmStatusSync();
        try {
            await syncer.getSync('root').invalidateAndAwait();
            expect(storage.getState().getSessionProjectScmSnapshotError('root')).toBeNull();
            const snapshot = storage.getState().getSessionProjectScmSnapshot('root');
            expect(snapshot).not.toBeNull();
            expect(storage.getState().getSessionProjectScmSnapshot('member')).toEqual(snapshot);
            expect(storage.getState().getSessionProjectScmSnapshot('sibling')).toBeNull();
            expect(storage.getState().getSessionProjectScmSnapshot('otherMachine')).toBeNull();

            storage.setState({ sessions: { ...storage.getState().sessions, late: session('late', late) } });
            const rpcCount = rpc.mock.calls.length;
            syncer.getSync('late');
            expect(storage.getState().getSessionProjectScmSnapshot('late')).toEqual(snapshot);
            expect(rpc.mock.calls.length).toBe(rpcCount);
        } finally {
            for (const id of ['root', 'member', 'late', 'sibling', 'otherMachine']) syncer.stop(id);
        }
    });
});

describe('changed-file delivery follows consumption', () => {
    const initialState = storage.getState();
    afterEach(() => {
        storage.setState(initialState, true);
        machineRpc.mockReset();
        vi.restoreAllMocks();
    });

    it.each([undefined, 'exact-home'])('reads counts only until a list consumer is presented, and agent edits read no list (Home %s)', async (serverId) => {
        const machine = createMachineFixture({ id: `delivery-machine-${serverId ?? 'active'}` });
        const base = createSessionFixture();
        const session = createSessionFixture({ id: `delivery-session-${serverId ?? 'active'}`,
            metadata: { ...base.metadata!, machineId: machine.id, path: `/delivery-repo-${serverId ?? 'active'}` } });
        storage.setState({
            machines: { [machine.id]: machine }, sessions: { [session.id]: session },
            ...(serverId ? {
                machineListByServerId: { [serverId]: [machine] },
                sessionListRowsByServerId: { [serverId]: { [session.id]: session } },
            } : {}),
        });
        const rootPath = `/delivery-repo-${serverId ?? 'active'}`;
        const entry = (path: string) => ({ path, previousPath: null, kind: 'modified' as const, includeStatus: '.', pendingStatus: 'M',
            hasIncludedDelta: false, hasPendingDelta: true,
            stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 2, pendingRemoved: 1, isBinary: false } });
        let edits = 1;
        machineRpc.mockImplementation(async (request) => {
            // A Machine read takes time: a pane's own refresh arrives while the list upgrade is in flight.
            await new Promise((resolve) => setTimeout(resolve, 30));
            const full = makeSnapshot(Array.from({ length: edits }, (_, index) => entry(`src/file-${index}.ts`)));
            const snapshot = { ...full, repo: { isRepo: true, rootPath }, capabilities: EMPTY_SCM_CAPABILITIES };
            return { success: true, snapshot: request.payload?.detail === 'summary'
                ? { ...snapshot, entries: [], detail: 'summary', summary: { changedFiles: edits, includedAdded: 0, includedRemoved: 0, pendingAdded: 2 * edits, pendingRemoved: edits } }
                : snapshot };
        });
        const details = () => machineRpc.mock.calls.filter(([request]) => request?.method === RPC_METHODS.SCM_STATUS_SNAPSHOT)
            .map(([request]) => request.payload?.detail ?? 'full');
        const syncer = new ScmStatusSync();
        try {
            // Session open (composer only), then three agent edits.
            await syncer.getSync(session.id, serverId).invalidateAndAwait();
            for (let edit = 0; edit < 3; edit += 1) {
                edits += 1;
                await syncer.invalidateFromMutationAndAwait(session.id, serverId);
            }
            expect(details()).toEqual(['summary']);
            expect(storage.getState().getSessionProjectScmSnapshot(session.id, serverId)?.detail).toBe('summary');
            expect(storage.getState().getSessionProjectScmSnapshot(session.id, serverId)?.summary?.changedFiles).toBe(1);

            // The Git/Review pane is presented (list demand + its visible refresh): one full read, and
            // edits read the list while it stays.
            machineRpc.mockClear();
            const release = syncer.retainEntriesDemand(session.id, serverId);
            const stopAutoRefresh = syncer.retainAutoRefresh({ sessionId: session.id, serverId, intervalMs: 0 });
            await vi.waitFor(() => expect(details()).toHaveLength(1));
            await syncer.getSync(session.id, serverId).awaitQueue();
            await new Promise((resolve) => setTimeout(resolve, 20));
            expect(details()).toEqual(['full']);
            stopAutoRefresh();
            edits += 1;
            await syncer.invalidateFromMutationAndAwait(session.id, serverId);
            expect(details()).toEqual(['full', 'full']);
            expect(storage.getState().getSessionProjectScmSnapshot(session.id, serverId)?.entries).toHaveLength(edits);

            release();
            machineRpc.mockClear();
            edits += 1;
            await syncer.invalidateFromMutationAndAwait(session.id, serverId);
            expect(details()).toEqual([]);
        } finally {
            syncer.stop(session.id, serverId);
        }
    });
});

describe('a retained Session surface holds its list without reading it', () => {
    const initialState = storage.getState();
    afterEach(() => {
        storage.setState(initialState, true);
        machineRpc.mockReset();
        vi.restoreAllMocks();
    });

    it('keeps rows hidden without RPCs, revalidates stale mutations on show, and frees them on close', async () => {
        const machine = createMachineFixture({ id: 'retained-machine' });
        const base = createSessionFixture();
        const rootPath = '/retained-repo';
        const session = createSessionFixture({ id: 'retained-session', metadata: { ...base.metadata!, machineId: machine.id, path: rootPath } });
        storage.setState({ machines: { [machine.id]: machine }, sessions: { [session.id]: session } });
        const entry = (path: string) => ({ path, previousPath: null, kind: 'modified' as const, includeStatus: '.', pendingStatus: 'M',
            hasIncludedDelta: false, hasPendingDelta: true,
            stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 2, pendingRemoved: 1, isBinary: false } });
        let edits = 1;
        let listRead: Promise<void> | null = null;
        machineRpc.mockImplementation(async (request) => {
            if (request?.payload?.detail !== 'summary' && listRead) await listRead;
            const full = makeSnapshot(Array.from({ length: edits }, (_, index) => entry(`src/file-${index}.ts`)));
            const snapshot = { ...full, repo: { isRepo: true, rootPath }, capabilities: EMPTY_SCM_CAPABILITIES };
            return { success: true, snapshot: request.payload?.detail === 'summary'
                ? { ...snapshot, entries: [], detail: 'summary', summary: { changedFiles: edits, includedAdded: 0, includedRemoved: 0, pendingAdded: 2 * edits, pendingRemoved: edits } }
                : snapshot };
        });
        const details = () => machineRpc.mock.calls.filter(([request]) => request?.method === RPC_METHODS.SCM_STATUS_SNAPSHOT)
            .map(([request]) => request.payload?.detail ?? 'full');
        let presented = true;
        const wrapper = ({ children }: { children?: React.ReactNode }) => React.createElement(PluginSurfaceFocusEligibilityProvider,
            { active: true, presentationActive: presented, children });
        const syncer = new ScmStatusSync();
        const hook = await renderHook(() => useSessionProjectScmSnapshot(session.id, null), { wrapper });
        const stored = () => storage.getState().getSessionProjectScmSnapshot(session.id, null);
        try {
            await syncer.getSync(session.id, null).invalidateAndAwait();
            await vi.waitFor(() => expect(hook.getCurrent()?.entries).toHaveLength(1));
            const shown = hook.getCurrent();

            // Hidden with nothing moved: rows stay everywhere and mutations issue no reads.
            presented = false;
            await hook.rerender();
            expect(hook.getCurrent()).toBe(shown);
            machineRpc.mockClear();
            await syncer.invalidateFromMutationAndAwait(session.id, null);
            expect(details()).toEqual([]);
            expect(stored()?.entries).toHaveLength(1);

            // Showing a mutation-stale slot revalidates once, even when its files remain equal.
            machineRpc.mockClear();
            presented = true;
            await hook.rerender();
            await syncer.getSync(session.id, null).awaitQueue();
            await new Promise((resolve) => setTimeout(resolve, 20));
            expect(details()).toEqual(['full']);
            expect(hook.getCurrent()).toBe(shown);

            // Hidden while an edit lands: the slot stays stale and the hidden reader keeps its rows.
            presented = false;
            await hook.rerender();
            edits += 1;
            await syncer.invalidateFromMutationAndAwait(session.id, null);
            expect(stored()?.entries).toHaveLength(1);
            expect(hook.getCurrent()).toBe(shown);

            // Shown after moving: rows at once, one background list read, then the new rows.
            machineRpc.mockClear();
            let answerListRead!: () => void;
            listRead = new Promise((resolve) => { answerListRead = resolve; });
            presented = true;
            await hook.rerender();
            expect(hook.getCurrent()).toBe(shown);
            answerListRead();
            await vi.waitFor(() => expect(hook.getCurrent()?.entries).toHaveLength(2));
            expect(details()).toEqual(['full']);

            // Closing frees the slot's rows.
            await hook.unmount();
            await vi.waitFor(() => expect(stored()?.entries).toEqual([]));
            expect(stored()).toMatchObject({ detail: 'summary', summary: { changedFiles: 2 } });
        } finally {
            syncer.stop(session.id, null);
        }
    });
});

describe('active-Home refresh lifecycle through real repository publication', () => {
    const initialState = storage.getState();
    afterEach(() => {
        storage.setState(initialState, true);
        machineRpc.mockReset();
        vi.restoreAllMocks();
    });

    // The project registry and repository service are module singletons, so every scenario owns distinct ids.
    function seedRepository(machineId: string, sessions: Readonly<Record<string, string>>) {
        const machine = createMachineFixture({ id: machineId });
        storage.setState({
            machines: { [machine.id]: machine },
            sessions: Object.fromEntries(Object.entries(sessions).map(([id, path]) => [id, repositorySession(id, machine.id, path)])),
        });
    }
    function repositorySession(id: string, machineId: string, path: string) {
        const base = createSessionFixture();
        return createSessionFixture({ id, metadata: { ...base.metadata!, machineId, path } });
    }
    function snapshotReply(rootPath: string, head = 'main') {
        const snapshot = makeSnapshot([]);
        return {
            success: true,
            snapshot: { ...snapshot, repo: { isRepo: true, rootPath }, branch: { ...snapshot.branch, head }, capabilities: EMPTY_SCM_CAPABILITIES },
        };
    }
    const snapshotRequests = () => machineRpc.mock.calls.filter(([request]) => request?.method === RPC_METHODS.SCM_STATUS_SNAPSHOT);
    const published = (sessionId: string) => storage.getState().getSessionProjectScmSnapshot(sessionId);

    it('publishes a refresh only when the repository signature changes', async () => {
        seedRepository('dedupe-machine', { 'dedupe-session': '/dedupe-repo' });
        machineRpc
            .mockResolvedValueOnce(snapshotReply('/dedupe-repo'))
            .mockResolvedValueOnce(snapshotReply('/dedupe-repo'))
            .mockResolvedValueOnce(snapshotReply('/dedupe-repo', 'feature'));
        const clearedSearchCaches: Array<string | undefined> = [];
        const unregisterClearer = registerSuggestionFileSearchCacheClearer((sessionId) => clearedSearchCaches.push(sessionId));
        const syncer = new ScmStatusSync();
        const sync = syncer.getSync('dedupe-session');
        try {
            await sync.invalidateAndAwait();
            const first = published('dedupe-session');
            expect(first?.branch.head).toBe('main');
            expect(clearedSearchCaches).toEqual(['dedupe-session']);

            let notifications = 0;
            const unsubscribe = storage.subscribe(() => { notifications += 1; });
            try {
                // Only fetchedAt can differ: subscribers are not woken and keep the same snapshot object.
                await sync.invalidateAndAwait();
                expect(notifications).toBe(0);
                expect(published('dedupe-session')).toBe(first);
                // An unchanged signature keeps the file-search caches.
                expect(clearedSearchCaches).toEqual(['dedupe-session']);

                await sync.invalidateAndAwait();
                expect(notifications).toBeGreaterThan(0);
            } finally {
                unsubscribe();
            }
            expect(published('dedupe-session')?.branch.head).toBe('feature');
            expect(clearedSearchCaches).toEqual(['dedupe-session', 'dedupe-session']);
            expect(snapshotRequests()).toHaveLength(3);
        } finally {
            unregisterClearer();
            syncer.stop('dedupe-session');
        }
    });

    it('hydrates a session that joined the repository scope although the signature is unchanged', async () => {
        seedRepository('join-machine', { 'join-root': '/join-repo' });
        machineRpc.mockResolvedValue(snapshotReply('/join-repo'));
        const syncer = new ScmStatusSync();
        try {
            await syncer.getSync('join-root').invalidateAndAwait();
            const first = published('join-root');
            expect(first).not.toBeNull();

            // The member appears without registering a sync of its own; the next unchanged refresh reaches it.
            storage.setState({ sessions: { ...storage.getState().sessions, 'join-member': repositorySession('join-member', 'join-machine', '/join-repo/packages/app') } });
            expect(published('join-member')).toBeNull();
            await syncer.getSync('join-root').invalidateAndAwait();

            expect(published('join-member')).toEqual(first);
            expect(published('join-root')).toBe(first);
            expect(snapshotRequests()).toHaveLength(2);
        } finally {
            syncer.stop('join-root');
        }
    });

    it('keeps a held session-path sync refreshing after it moves to the repository root key', async () => {
        seedRepository('move-machine', { 'move-session': '/move-repo/packages/app' });
        machineRpc
            .mockResolvedValueOnce(snapshotReply('/move-repo'))
            .mockResolvedValueOnce(snapshotReply('/move-repo', 'feature/refreshed'));
        const syncer = new ScmStatusSync();
        const sync = syncer.getSync('move-session');
        try {
            await sync.invalidateAndAwait();
            expect(syncer.getSync('move-session')).toBe(sync);

            await sync.invalidateAndAwait();
            expect(snapshotRequests()).toHaveLength(2);
            expect(published('move-session')?.branch.head).toBe('feature/refreshed');
        } finally {
            syncer.stop('move-session');
        }
    });

    it('fetches when an automatic refresh arrives before any sync was requested', async () => {
        seedRepository('auto-machine', { 'auto-session': '/auto-repo' });
        machineRpc.mockResolvedValue(snapshotReply('/auto-repo'));
        const syncer = new ScmStatusSync();
        try {
            syncer.invalidateFromAutoRefresh('auto-session');
            await syncer.getSync('auto-session').awaitQueue();
            expect(snapshotRequests()).toHaveLength(1);
            expect(published('auto-session')?.repo.rootPath).toBe('/auto-repo');
        } finally {
            syncer.stop('auto-session');
        }
    });

    it('refreshes the session project workspace when the session metadata no longer carries a path', async () => {
        seedRepository('project-machine', { 'project-session': '/project-repo' });
        // The project registry observed the workspace before the path left the session metadata.
        expect(storage.getState().getProjectForSession('project-session')?.key.rootPath).toBe('/project-repo');
        storage.setState({ sessions: { 'project-session': repositorySession('project-session', 'project-machine', '') } });
        machineRpc.mockResolvedValue(snapshotReply('/project-repo'));
        const syncer = new ScmStatusSync();
        try {
            syncer.invalidateFromAutoRefresh('project-session');
            await syncer.getSync('project-session').awaitQueue();
            expect(snapshotRequests()).toHaveLength(1);
            expect(snapshotRequests()[0]?.[0]).toMatchObject({ machineId: 'project-machine', payload: expect.objectContaining({ cwd: '/project-repo' }) });
        } finally {
            syncer.stop('project-session');
        }
    });

    it('rate limits automatic refreshes per project without holding user refreshes', async () => {
        const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
        seedRepository('rate-machine', { 'rate-session': '/rate-repo' });
        machineRpc.mockResolvedValue(snapshotReply('/rate-repo'));
        const syncer = new ScmStatusSync();
        const autoRefresh = async () => {
            syncer.invalidateFromAutoRefresh('rate-session');
            await syncer.getSync('rate-session').awaitQueue();
        };
        try {
            await autoRefresh();
            expect(snapshotRequests()).toHaveLength(1);

            now.mockReturnValue(1_000_000 + 29_999);
            await autoRefresh();
            expect(snapshotRequests()).toHaveLength(1);

            await syncer.invalidateFromUserAndAwait('rate-session');
            expect(snapshotRequests()).toHaveLength(2);

            // The automatic lease spans one interval; it is not a one-shot.
            now.mockReturnValue(1_000_000 + 30_000);
            await autoRefresh();
            expect(snapshotRequests()).toHaveLength(3);
        } finally {
            syncer.stop('rate-session');
        }
    });

    it.each([
        ['an automatic refresh past its interval', (syncer: ScmStatusSync, sessionId: string) => syncer.invalidateFromAutoRefresh(sessionId)],
        ['a workspace mutation', (syncer: ScmStatusSync, sessionId: string) => syncer.invalidateFromMutation(sessionId)],
    ])('keeps an unsupported repository suspended against %s until the user refreshes', async (label, invalidate) => {
        const now = vi.spyOn(Date, 'now').mockReturnValue(2_000_000);
        const id = `unsupported-${label.split(' ').at(-1)}`;
        seedRepository(`${id}-machine`, { [id]: `/${id}-repo` });
        machineRpc
            .mockResolvedValueOnce({ success: false, errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'RPC method not available' })
            .mockResolvedValue(snapshotReply(`/${id}-repo`));
        const syncer = new ScmStatusSync();
        try {
            syncer.invalidateFromAutoRefresh(id);
            await syncer.getSync(id).awaitQueue();
            expect(storage.getState().getSessionProjectScmSnapshotError(id)).toMatchObject({
                errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, message: 'RPC method not available',
            });

            // Past the automatic-refresh interval, only the suspension can hold this invalidation.
            now.mockReturnValue(2_000_000 + 300_000);
            invalidate(syncer, id);
            await syncer.getSync(id).awaitQueue();
            expect(snapshotRequests()).toHaveLength(1);

            await syncer.invalidateFromUserAndAwait(id);
            expect(snapshotRequests()).toHaveLength(2);
            expect(storage.getState().getSessionProjectScmSnapshotError(id)).toBeNull();
            expect(published(id)?.repo.rootPath).toBe(`/${id}-repo`);
        } finally {
            syncer.stop(id);
        }
    });
});
