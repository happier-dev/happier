import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createScmCapabilities, ScmWorkingSnapshotSchema, type ScmStatusSnapshotRequest } from '@happier-dev/protocol/scm';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { createDeferred, createMachineFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));
type RpcRequest = Parameters<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc').machineRpcWithServerScope>[0];
const rpc = vi.hoisted(() => vi.fn<(request: RpcRequest) => Promise<unknown>>());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
    (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(rpc));

const { storage } = await import('@/sync/domains/state/storage');
const { projectManager } = await import('@/sync/runtime/orchestration/projectManager');
const { scmStatusSync } = await import('@/scm/scmStatusSync');
const { useWorkspaceScmFileSnapshot } = await import('@/sync/store/scmHooks');
const { useWorkspaceFileScmStageActions } = await import('./useWorkspaceFileScmStageActions');
const { selectWorkspaceFolderForCommit } = await import('./workspaceScmSnapshot');
const capabilities = createScmCapabilities({ readStatus: true, writeInclude: true, writeExclude: true, writeCommitLineSelection: true });
let home: Awaited<ReturnType<typeof serveActionHomes>>;
let disconnect: (() => Promise<void>) | undefined;
let scope = { serverId: '', machineId: 'machine-1', rootPath: '/stage-repo' };
let sequence = 0;
const snapshot = () => ScmWorkingSnapshotSchema.parse({
    projectKey: 'stage-project', fetchedAt: 1,
    repo: { isRepo: true, rootPath: scope.rootPath, backendId: 'git', mode: '.git' },
    capabilities, branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
    hasConflicts: false,
    entries: [{ path: 'src/a.ts', kind: 'modified', previousPath: null, includeStatus: '', pendingStatus: 'M',
        hasIncludedDelta: false, hasPendingDelta: true,
        stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 1, pendingRemoved: 1, isBinary: false } }],
    totals: { includedFiles: 0, pendingFiles: 1, untrackedFiles: 0, includedAdded: 0,
        includedRemoved: 0, pendingAdded: 1, pendingRemoved: 1 },
});
const diff = ['diff --git a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts',
    '@@ -1 +1 @@', '-old', '+new', ''].join('\n');
function input(overrides: Partial<Parameters<typeof useWorkspaceFileScmStageActions>[0]> = {}) {
    return { scope, filePath: 'src/a.ts', scmSnapshot: snapshot(), scmWriteEnabled: true,
        scmCommitStrategy: 'atomic' as const, includeExcludeEnabled: false,
        diffMode: 'pending' as const, diffContent: null, lineSelectionEnabled: false,
        selectedLineKeys: new Set<string>(), refreshAll: async () => {},
        setSelectedLineKeys: vi.fn(), ...overrides };
}

describe('useWorkspaceFileScmStageActions', () => {
    beforeEach(async () => {
        projectManager.clear();
        home = await serveActionHomes({ homes: [{ key: 'stage', serverUrl: `https://stage-${++sequence}.test`,
            accountId: 'stage-account', currentAccount: true, settings: {
                actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
                    'scm.change.include': ['ui'], 'scm.change.exclude': ['ui'],
                } }),
            } }], route: request => request.path === '/v1/account/encryption/currentness'
                ? Response.json(createPlainAccountEncryptionCurrentnessFixture()) : undefined });
        disconnect = await home.restoreActiveConnection();
        scope = { ...scope, serverId: home.homes.stage!.id };
        rpc.mockReset().mockImplementation(async request =>
            request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT ? { success: true, snapshot: snapshot() }
                : request.method === RPC_METHODS.SCM_BACKEND_DESCRIBE ? { success: true, capabilities }
                : { success: true });
    });
    afterEach(async () => {
        await standardCleanup();
        await disconnect?.(); disconnect = undefined;
        await home?.dispose();
    });
    it('marks/unmarks real atomic selection and removes the superseded line patch', async () => {
        storage.getState().upsertWorkspaceScmCommitSelectionPatch(scope, { path: 'src/a.ts', patch: 'old patch' });
        const hook = await renderHook(() => useWorkspaceFileScmStageActions(input()));
        await act(async () => { await hook.getCurrent().handleStage(true); });
        expect(storage.getState().getWorkspaceScmCommitSelectionPaths(scope)).toEqual(['src/a.ts']);
        expect(storage.getState().getWorkspaceScmCommitSelectionPatches(scope)).toEqual([]);
        await act(async () => { await hook.getCurrent().handleStage(false); });
        expect(storage.getState().getWorkspaceScmCommitSelectionPaths(scope)).toEqual([]);
        expect(storage.getState().getWorkspaceScmCommitSelectionPatches(scope)).toEqual([]);
        expect(rpc).not.toHaveBeenCalled();
    });
    it('refuses an invalid atomic line selection without throwing or clearing the selected lines', async () => {
        const request = input({ diffContent: diff, lineSelectionEnabled: true, selectedLineKeys: new Set(['additions:999']) });
        const hook = await renderHook(() => useWorkspaceFileScmStageActions(request));
        let result: unknown;
        let caught: unknown = null;
        try { await act(async () => { result = await hook.getCurrent().applySelectedLines(); }); }
        catch (error) { caught = error; }
        expect(caught).toBeNull();
        expect(result).toBe(false);
        expect(request.setSelectedLineKeys).not.toHaveBeenCalled();
        expect(storage.getState().getWorkspaceScmCommitSelectionPatches(scope)).toEqual([]);
        expect(rpc).not.toHaveBeenCalled();
    });
    it('persists a valid atomic line patch and clears the selection only after accepting it', async () => {
        storage.getState().markWorkspaceScmCommitSelectionPaths(scope, ['src/a.ts']);
        const request = input({ diffContent: diff, lineSelectionEnabled: true, selectedLineKeys: new Set(['additions:1']) });
        const hook = await renderHook(() => useWorkspaceFileScmStageActions(request));
        let result: unknown;
        await act(async () => { result = await hook.getCurrent().applySelectedLines(); });
        expect(result).toBe(true);
        expect(storage.getState().getWorkspaceScmCommitSelectionPaths(scope)).toEqual([]);
        expect(storage.getState().getWorkspaceScmCommitSelectionPatches(scope)).toEqual([
            expect.objectContaining({ path: 'src/a.ts', patch: expect.stringContaining('+new') }),
        ]);
        expect(request.setSelectedLineKeys).toHaveBeenCalledWith(new Set());
        expect(rpc).not.toHaveBeenCalled();
    });
    it('stages a whole file and refreshes the demanded page after the pre-write read', async () => {
        const machine = createMachineFixture({ id: scope.machineId, operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { scmStatusSnapshotPaging: { protocolVersions: [1] } } });
        storage.setState({ machineListByServerId: { ...storage.getState().machineListByServerId, [scope.serverId]: [machine] } });
        const finishPreWriteRead = createDeferred<void>();
        const statusReads: Array<{ afterStage: boolean; page: ScmStatusSnapshotRequest['entriesPage'] }> = [];
        let staged = false;
        rpc.mockImplementation(async request => {
            if (request.method === RPC_METHODS.SCM_CHANGE_INCLUDE) {
                staged = true;
                return { success: true };
            }
            if (request.method !== RPC_METHODS.SCM_STATUS_SNAPSHOT) return { success: true, capabilities };
            const { entriesPage } = request.payload as ScmStatusSnapshotRequest;
            const afterStage = staged;
            statusReads.push({ afterStage, page: entriesPage });
            if (!afterStage) await finishPreWriteRead.promise;
            const base = snapshot();
            const entry = base.entries[0]!;
            const changedEntry = afterStage ? { ...entry, includeStatus: 'M', pendingStatus: '',
                hasIncludedDelta: true, hasPendingDelta: false,
                stats: { ...entry.stats, includedAdded: 1, includedRemoved: 1, pendingAdded: 0, pendingRemoved: 0 } } : entry;
            const rows = [changedEntry, { ...entry, path: 'src/second.ts' }];
            return { success: true, snapshot: { ...base,
                entries: entriesPage ? rows.slice(0, entriesPage.limit) : rows,
                totals: { includedFiles: afterStage ? 1 : 0, pendingFiles: afterStage ? 1 : 2, untrackedFiles: 0,
                    includedAdded: afterStage ? 1 : 0, includedRemoved: afterStage ? 1 : 0,
                    pendingAdded: afterStage ? 1 : 2, pendingRemoved: afterStage ? 1 : 2 },
                ...(entriesPage ? { entriesPage: { totalFiles: rows.length, nextCursor: 1 } } : {}),
            } };
        });
        let includedWhenFileRefreshed: boolean | undefined;
        const request = input({ scmCommitStrategy: 'git_staging', includeExcludeEnabled: true,
            refreshAll: async () => {
                includedWhenFileRefreshed = storage.getState().getWorkspaceScmSnapshot(scope)?.entries[0]?.hasIncludedDelta;
            } });
        const hook = await renderHook(() => {
            useWorkspaceScmFileSnapshot(scope, request.filePath);
            return useWorkspaceFileScmStageActions(request);
        });
        await act(async () => {
            const preWriteRead = scmStatusSync.getWorkspaceSync(scope).invalidateAndAwait();
            try {
                await vi.waitFor(() => expect(statusReads).toHaveLength(1));
                const stage = hook.getCurrent().handleStage(true);
                try {
                    await vi.waitFor(() => expect(storage.getState().getWorkspaceScmOperationLog(scope).at(-1))
                        .toMatchObject({ operation: 'stage', status: 'success' }));
                } finally {
                    finishPreWriteRead.resolve();
                    await stage;
                }
            } finally {
                finishPreWriteRead.resolve();
                await preWriteRead;
            }
        });
        expect(rpc).toHaveBeenCalledWith(expect.objectContaining({
            serverId: scope.serverId, machineId: scope.machineId, method: RPC_METHODS.SCM_CHANGE_INCLUDE,
            payload: expect.objectContaining({ cwd: scope.rootPath, paths: ['src/a.ts'] }),
        }));
        expect(statusReads).toEqual([
            { afterStage: false, page: { limit: 1 } },
            { afterStage: true, page: { limit: 1 } },
        ]);
        expect(includedWhenFileRefreshed).toBe(true);
        expect(storage.getState().getWorkspaceScmInFlightOperation(scope)).toBeNull();
        expect(hook.getCurrent().isApplyingStage).toBe(false);
    });
    it('refreshes the file after selected lines stage even if the repository status read fails', async () => {
        rpc.mockImplementation(async request => {
            if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) throw new TypeError('Checkout is offline');
            return { success: true, capabilities };
        });
        const request = input({ scmCommitStrategy: 'git_staging', includeExcludeEnabled: true,
            diffContent: diff, lineSelectionEnabled: true, selectedLineKeys: new Set(['additions:1']),
            refreshAll: vi.fn(async () => {}),
        });
        const hook = await renderHook(() => useWorkspaceFileScmStageActions(request));
        await act(async () => { await expect(hook.getCurrent().applySelectedLines()).resolves.toBe(true); });
        expect(rpc).toHaveBeenCalledWith(expect.objectContaining({
            serverId: scope.serverId, machineId: scope.machineId, method: RPC_METHODS.SCM_CHANGE_INCLUDE,
            payload: expect.objectContaining({ cwd: scope.rootPath, patch: expect.stringContaining('+new') }),
        }));
        expect(storage.getState().getWorkspaceScmOperationLog(scope).at(-1)).toMatchObject({ operation: 'stage', status: 'success' });
        expect(storage.getState().getWorkspaceScmSnapshotError(scope)).toMatchObject({ errorCode: 'REPOSITORY_REFRESH_FAILED' });
        expect(request.refreshAll).toHaveBeenCalledOnce();
        expect(request.setSelectedLineKeys).toHaveBeenCalledWith(new Set());
        expect(storage.getState().getWorkspaceScmInFlightOperation(scope)).toBeNull();
        expect(hook.getCurrent().isApplyingStage).toBe(false);
    });
    it.each(['clean', 'unreadable'] as const)('leaves no previous selection when the Design is %s', async state => {
        storage.getState().markWorkspaceScmCommitSelectionPaths(scope, ['src/a.ts']);
        storage.getState().upsertWorkspaceScmCommitSelectionPatch(scope, {
            path: 'src/second.ts', patch: 'an earlier selection',
        });
        const base = snapshot();
        rpc.mockImplementation(async request => {
            if (request.method !== RPC_METHODS.SCM_STATUS_SNAPSHOT) return { success: true, capabilities };
            if (state === 'unreadable') throw new Error('Checkout is offline');
            return { success: true, snapshot: {
                ...base, entries: [base.entries[0]!, { ...base.entries[0]!, path: 'src/second.ts' }],
            } };
        });
        await selectWorkspaceFolderForCommit(scope, 'designs/pricing');
        expect({
            paths: storage.getState().getWorkspaceScmCommitSelectionPaths(scope),
            patches: storage.getState().getWorkspaceScmCommitSelectionPatches(scope),
        }).toEqual({ paths: [], patches: [] });
    });
    it.each([
        { root: '/stage-repo', repo: '/stage-repo', prefix: '' },
        { root: '/stage-repo', repo: '/', prefix: 'stage-repo/' },
        { root: 'C:/Source/Stage-Repo', repo: 'c:/source', prefix: 'Stage-Repo/' },
    ])('selects only the opened folder in a known repository at $repo', async ({ repo, prefix, root }) => {
        const requestedScope = { ...scope, rootPath: root };
        const base = snapshot();
        const inside = `${prefix}designs/pricing/work.json`;
        const changed = ['src/a.ts', inside, `${prefix}designs/pricing-2/work.json`];
        const repoSnapshot = { ...base, repo: { ...base.repo, rootPath: repo } };
        storage.getState().updateWorkspaceScmSnapshot(requestedScope, repoSnapshot);
        rpc.mockImplementation(async request => {
            if (request.method !== RPC_METHODS.SCM_STATUS_SNAPSHOT) return { success: true, capabilities };
            const summary = (request.payload as { detail?: string }).detail === 'summary';
            const entries = summary ? [] : changed.map(path => ({ ...base.entries[0]!, path }));
            return { success: true, snapshot: { ...repoSnapshot, entries, ...(summary ? { detail: 'summary' } : {}) } };
        });
        storage.getState().markWorkspaceScmCommitSelectionPaths(requestedScope, ['src/a.ts']);
        await selectWorkspaceFolderForCommit(requestedScope, 'designs/pricing');
        expect(storage.getState().getWorkspaceScmCommitSelectionPaths(requestedScope)).toEqual([inside]);
    });
});
