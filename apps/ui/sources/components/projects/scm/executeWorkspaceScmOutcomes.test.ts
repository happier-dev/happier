import { beforeEach, describe, expect, it, vi } from 'vitest';
import { REMOVE_INDEX_LOCK_CONFIRMATION_TOKEN, type ScmOperationOutcome, type ScmRemoteResponse } from '@happier-dev/protocol/scm';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { EMPTY_SCM_CAPABILITIES } from '@/scm/core/snapshotMappers';
import type { machineScmCommitCreate, machineScmCommitUndoLast } from '@/sync/ops/scm/machineScm';
import { Modal } from '@/modal';

const { commit, undo, push, removeIndexLock } = vi.hoisted(() => ({
    commit: vi.fn<typeof machineScmCommitCreate>(),
    undo: vi.fn<typeof machineScmCommitUndoLast>(),
    push: vi.fn<() => Promise<ScmRemoteResponse>>(),
    removeIndexLock: vi.fn(async () => ({ success: true, removed: true, lockPath: '/repo/.git/index.lock' })),
}));
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ confirmResult: true }).module;
});
// Machine RPC is the system boundary; storage, projectManager and internal SCM logic stay real.
vi.mock('@/sync/ops/scm/machineScm', () => ({ machineScmCommitCreate: commit, machineScmCommitUndoLast: undo, machineScmRemotePush: push, machineScmRepositoryRemoveIndexLock: removeIndexLock }));

import { storage } from '@/sync/domains/state/storage';
import { projectManager } from '@/sync/runtime/orchestration/projectManager';
import { selectScmWriteOperation } from '@/scm/operations/selectScmWriteOperation';
import { executeWorkspaceScmCommit, executeWorkspaceScmCommitUndoLast } from './executeWorkspaceScmCommit';
import { executeWorkspaceScmRemoteOperation } from './executeWorkspaceScmRemoteOperation';
import { runWorkspaceScmMutation } from '@/scm/operations/runSessionScmMutation';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ScmRpcFailure } from '@/sync/ops/scm/scmRpcFailure';

const scope = { serverId: 'server-1', machineId: 'machine-1', rootPath: '/repo' };
const snapshot = {
    projectKey: 'server-1:machine-1:/repo', fetchedAt: 1,
    repo: { isRepo: true, rootPath: '/repo', backendId: 'git', mode: '.git' },
    capabilities: { ...EMPTY_SCM_CAPABILITIES, writeRemotePush: true },
    branch: { head: 'main', upstream: 'origin/main', ahead: 1, behind: 0, detached: false },
    hasConflicts: false, entries: [],
    totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0, includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 },
} satisfies ScmWorkingSnapshot;
const input = () => ({
    scope, commitMessage: 'Commit message', scmCommitStrategy: 'atomic' as const,
    commitSelectionPaths: ['a.ts'], commitSelectionPatches: [],
    refreshScmData: vi.fn(async () => {}), setScmOperationBusy: vi.fn(), setScmOperationStatus: vi.fn(), tracking: null,
});
const pushInput = () => ({
    ...input(), kind: 'push' as const, scmSnapshot: snapshot, scmWriteEnabled: true,
    scmPushRejectPolicy: 'prompt_fetch' as const,
});
const outcomeLine = (target = scope) => selectScmWriteOperation({
    inFlight: storage.getState().getWorkspaceScmInFlightOperation(target),
    log: storage.getState().getWorkspaceScmOperationLog(target), machineReachable: true,
});

describe('workspace SCM public write outcomes', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        projectManager.clear();
        commit.mockReset().mockResolvedValue({ success: true, commitSha: 'commit-1' });
        undo.mockReset().mockResolvedValue({ success: true, undoneCommitSha: 'a'.repeat(40), headOid: 'b'.repeat(40), outcome: {
            v: 1, kind: 'succeeded', effect: { kind: 'branch', name: 'HEAD', headOid: 'b'.repeat(40) }, repositoryState: { headOid: 'b'.repeat(40), hasConflicts: false, operation: null }, nextActions: [{ kind: 'refresh' }],
        } });
        push.mockReset().mockResolvedValue({ success: true });
        removeIndexLock.mockClear();
        vi.mocked(Modal.alert).mockClear();
        storage.getState().markWorkspaceScmCommitSelectionPaths(scope, ['a.ts']);
        storage.getState().updateWorkspaceScmSnapshotError(scope, null);
    });
    it('retains Action refusal diagnostics in the Workspace outcome line', async () => {
        const refusal: ActionExecuteFailure = { ok: false, errorCode: 'credential_scope_denied', error: 'Refused', requestId: 'workspace-refusal', effectAttempted: false,
            failureCause: { phase: 'execution_authorization', errorClass: 'Error', errorCode: 'machine_manage_required', httpStatus: 403 } };
        const response = { ...refusal, success: false, errorCode: 'BACKEND_UNAVAILABLE', actionErrorCode: refusal.errorCode } satisfies ScmRpcFailure;
        push.mockResolvedValueOnce(response);
        await executeWorkspaceScmRemoteOperation(pushInput());
        expect(outcomeLine()).toMatchObject({ failure: refusal });
    });
    it('passes the captured server scope to a successful commit and clears real selection', async () => {
        const request = input();
        request.commitSelectionPaths = [];
        expect(await executeWorkspaceScmCommit(request)).toEqual({ ok: true });
        expect(commit).toHaveBeenCalledWith('machine-1', { cwd: '/repo', message: 'Commit message', scope: { kind: 'all-pending' } }, { serverId: 'server-1' });
        expect(storage.getState().getWorkspaceScmCommitSelectionPaths(scope)).toEqual([]);
    });

    it('recovers a selected-file commit refused by the live index lock', async () => {
        commit.mockResolvedValueOnce({
            success: false,
            errorCode: 'INDEX_LOCKED',
            error: "EEXIST: file already exists, open '/repo/.git/index.lock'",
            publication: { state: 'not_published', expectedHeadOid: 'a'.repeat(40), expectedRef: 'refs/heads/main', indexReconciliation: 'not_required' },
        });

        expect(await executeWorkspaceScmCommit(input())).toEqual({ ok: true });
        expect(removeIndexLock).toHaveBeenCalledWith(
            'machine-1',
            { cwd: '/repo', confirmed: true, confirmationToken: REMOVE_INDEX_LOCK_CONFIRMATION_TOKEN },
            { serverId: 'server-1' },
        );
        const request = { cwd: '/repo', message: 'Commit message', scope: { kind: 'paths', include: ['a.ts'] } };
        expect(commit.mock.calls.map(([, commitRequest]) => commitRequest)).toEqual([request, request]);
        expect(outcomeLine()).toMatchObject({ phase: 'succeeded', result: { sha: 'commit-1' } });
        expect(storage.getState().getWorkspaceScmCommitSelectionPaths(scope)).toEqual([]);
    });

    it('undoes exactly the displayed workspace commit through the canonical lock and leaves selection staged', async () => {
        const request = { scope, expectedHeadOid: 'a'.repeat(40), refreshScmData: vi.fn(async () => {}) };
        await executeWorkspaceScmCommitUndoLast(request);
        expect(undo).toHaveBeenCalledWith('machine-1', { cwd: '/repo', expectedHeadOid: 'a'.repeat(40) }, { serverId: 'server-1', onDispatched: expect.any(Function) });
        expect(outcomeLine()).toMatchObject({ phase: 'succeeded', action: 'commit_undo', outcome: { repositoryState: { headOid: 'b'.repeat(40) } } });
        expect(storage.getState().getWorkspaceScmCommitSelectionPaths(scope)).toEqual(['a.ts']);
        expect(request.refreshScmData).toHaveBeenCalled();
        expect(storage.getState().getWorkspaceScmInFlightOperation(scope)).toBeNull();
    });
    it('preserves an undo refusal and refreshes neither repository nor selection', async () => {
        const outcome: ScmOperationOutcome = { v: 1, kind: 'needs_input', errorCode: 'COMMIT_UNDO_HEAD_CHANGED', nextActions: [{ kind: 'refresh' }] };
        undo.mockResolvedValue({ success: false, outcome });
        const request = { scope, expectedHeadOid: 'a'.repeat(40), refreshScmData: vi.fn(async () => {}) };
        await executeWorkspaceScmCommitUndoLast(request);
        expect(outcomeLine()).toMatchObject({ phase: 'needs_input', action: 'commit_undo', outcome });
        expect(request.refreshScmData).not.toHaveBeenCalled();
        expect(storage.getState().getWorkspaceScmCommitSelectionPaths(scope)).toEqual(['a.ts']);
    });
    it('keeps an applied undo visible when the snapshot controller retains a refresh failure', async () => {
        await executeWorkspaceScmCommitUndoLast({
            scope, expectedHeadOid: 'a'.repeat(40),
            refreshScmData: async () => {
                storage.getState().updateWorkspaceScmSnapshotError(scope, { message: 'status unavailable', at: 1 });
            },
        });
        expect(outcomeLine()).toMatchObject({
            phase: 'effect_applied_with_warning', action: 'commit_undo',
            outcome: { errorCode: 'REPOSITORY_REFRESH_FAILED', effect: { kind: 'branch', name: 'HEAD', headOid: 'b'.repeat(40) }, nextActions: [{ kind: 'refresh' }] },
        });
        expect(storage.getState().getWorkspaceScmCommitSelectionPaths(scope)).toEqual(['a.ts']);
    });
    it('offers stale index-lock recovery and retries the same scoped push', async () => {
        push.mockResolvedValueOnce({ success: false, errorCode: 'COMMAND_FAILED', error: "fatal: Unable to create '/repo/.git/index.lock': File exists." });
        await executeWorkspaceScmRemoteOperation(pushInput());
        expect(removeIndexLock).toHaveBeenCalledWith('machine-1', { cwd: '/repo', confirmed: true, confirmationToken: REMOVE_INDEX_LOCK_CONFIRMATION_TOKEN }, { serverId: 'server-1' });
        expect(push).toHaveBeenCalledTimes(2);
        // The replay is the same press: the Action's confirmation (if any) was answered on the first attempt.
        const request = { cwd: '/repo', remote: 'origin', branch: 'main' };
        expect(push).toHaveBeenNthCalledWith(1, 'machine-1', request, { serverId: 'server-1', confirmedByPerson: false, onDispatched: expect.any(Function) });
        expect(push).toHaveBeenNthCalledWith(2, 'machine-1', request, { serverId: 'server-1', confirmedByPerson: true, onDispatched: expect.any(Function) });
        expect(outcomeLine()).toMatchObject({ phase: 'succeeded' });
    });
    it('keeps a commit warning authoritative over the legacy success bit and retires its landed selection', async () => {
        const outcome: ScmOperationOutcome = { v: 1, kind: 'effect_applied_with_warning', errorCode: 'INDEX_RECONCILIATION_FAILED', effect: { kind: 'commit', commitSha: 'commit-1' }, nextActions: [{ kind: 'reconcile_index' }] };
        commit.mockResolvedValue({ success: true, commitSha: 'commit-1', outcome });
        expect(await executeWorkspaceScmCommit(input())).toEqual({ ok: false });
        expect(outcomeLine()).toMatchObject({ phase: outcome.kind, outcome });
        expect(storage.getState().getWorkspaceScmCommitSelectionPaths(scope)).toEqual([]);
        expect(Modal.alert).not.toHaveBeenCalled();
    });
    it('shows a published candidate without the legacy SHA and only refreshes the repository', async () => {
        const candidateOid = 'b'.repeat(40);
        commit.mockResolvedValue({ success: false, errorCode: 'INDEX_RECONCILIATION_FAILED', publication: { state: 'published', candidateOid, expectedHeadOid: 'a'.repeat(40), expectedRef: 'refs/heads/main', indexReconciliation: 'failed' } });
        const request = input();
        expect(await executeWorkspaceScmCommit(request)).toEqual({ ok: false });
        expect(outcomeLine()).toMatchObject({ phase: 'effect_applied_with_warning', result: { sha: candidateOid } });
        expect(request.refreshScmData).toHaveBeenCalledTimes(1);
        expect(commit).toHaveBeenCalledTimes(1);
        expect(storage.getState().getWorkspaceScmCommitSelectionPaths(scope)).toEqual([]);
    });
    it('records transport loss as unknown and keeps commit selection', async () => {
        commit.mockRejectedValue(new Error('socket closed'));
        expect(await executeWorkspaceScmCommit(input())).toEqual({ ok: false });
        expect(outcomeLine()).toMatchObject({ phase: 'outcome_unknown', outcome: { reconciliation: { kind: 'repository_status', cwd: '/repo' }, nextActions: [{ kind: 'refresh' }] } });
        expect(storage.getState().getWorkspaceScmCommitSelectionPaths(scope)).toEqual(['a.ts']);
    });
    it('retains the successful commit and reports the applied effect when refresh fails', async () => {
        vi.spyOn(Date, 'now').mockReturnValue(1);
        commit.mockResolvedValue({ success: true, outcome: { v: 1, kind: 'succeeded', effect: { kind: 'commit', commitSha: 'commit-1' }, nextActions: [] } });
        const request = input();
        request.refreshScmData.mockRejectedValue(new Error('status unavailable'));
        expect(await executeWorkspaceScmCommit(request)).toEqual({ ok: true });
        expect(outcomeLine()).toMatchObject({ phase: 'effect_applied_with_warning', outcome: { errorCode: 'REPOSITORY_REFRESH_FAILED', effect: { kind: 'commit', commitSha: 'commit-1' }, nextActions: [{ kind: 'refresh' }] } });
        expect(storage.getState().getWorkspaceScmCommitSelectionPaths(scope)).toEqual([]);
        expect(Modal.alert).not.toHaveBeenCalled();
    });
    it.each(['commit', 'push'] as const)('reports an applied %s with a warning when the status reader retains a failure', async (kind) => {
        const request = pushInput();
        request.refreshScmData.mockImplementation(async () => {
            storage.getState().updateWorkspaceScmSnapshotError(scope, { message: 'Status read failed', at: 1 });
        });
        if (kind === 'commit') expect(await executeWorkspaceScmCommit(request)).toEqual({ ok: true });
        else await executeWorkspaceScmRemoteOperation(request);
        expect(outcomeLine()).toMatchObject({
            phase: 'effect_applied_with_warning',
            outcome: {
                errorCode: 'REPOSITORY_REFRESH_FAILED',
                effect: kind === 'commit' ? { kind: 'commit', commitSha: 'commit-1' } : { kind: 'remote', remote: 'origin', branch: 'main' },
                nextActions: [{ kind: 'refresh' }],
            },
        });
        expect(kind === 'commit' ? commit : push).toHaveBeenCalledTimes(1);
    });

    it('keeps remote warnings and their exact recovery actions', async () => {
        const outcome: ScmOperationOutcome = { v: 1, kind: 'effect_applied_with_warning', errorCode: 'REPOSITORY_REFRESH_FAILED', effect: { kind: 'remote', remote: 'origin', branch: 'main' }, nextActions: [{ kind: 'refresh' }] };
        push.mockResolvedValue({ success: false, outcome });
        await executeWorkspaceScmRemoteOperation(pushInput());
        expect(outcomeLine()).toMatchObject({ phase: outcome.kind, outcome });
    });
    it('gets Connect a repository from Project admission when the guest has no upstream', async () => {
        const target = { ...scope, workspace: { v: 2 as const, kind: 'managed' as const, serverId: scope.serverId,
            workspaceId: 'guest-checkout', managedId: 'guest', rootPath: scope.rootPath,
            controller: { machineId: scope.machineId, installationId: 'installation' } } };
        const outcome: ScmOperationOutcome = { v: 1, kind: 'needs_input', errorCode: 'REMOTE_AUTH_REQUIRED',
            nextActions: [{ kind: 'connect_repository' }] };
        push.mockResolvedValue({ success: false, outcome });
        const noUpstream = { ...snapshot, branch: { ...snapshot.branch, upstream: null },
            capabilities: { ...snapshot.capabilities, changeSetModel: 'index' as const } };

        await executeWorkspaceScmRemoteOperation({ ...pushInput(), scmSnapshot: noUpstream });
        expect(push).not.toHaveBeenCalled();
        vi.mocked(Modal.alert).mockClear();

        await executeWorkspaceScmRemoteOperation({ ...pushInput(), scope: target, scmSnapshot: noUpstream });
        expect(push).toHaveBeenCalledWith(scope.machineId, { cwd: scope.rootPath }, expect.objectContaining({
            serverId: scope.serverId, workspace: target.workspace,
        }));
        expect(outcomeLine(target)).toMatchObject({ phase: 'needs_input', outcome });
        expect(Modal.alert).not.toHaveBeenCalled();
    });
    it('uses the observed upstream identity for a workspace force-with-lease push and preserves typed rejection', async () => {
        // The Git producer classifies a stale force lease as non-fast-forward,
        // retaining both refresh and reconciliation choices for the person.
        const outcome: ScmOperationOutcome = { v: 1, kind: 'needs_input', errorCode: 'REMOTE_NON_FAST_FORWARD', nextActions: [{ kind: 'refresh' }, { kind: 'choose_reconcile' }] };
        push.mockResolvedValue({ success: false, outcome });
        await executeWorkspaceScmRemoteOperation({
            ...pushInput(),
            scmSnapshot: {
                ...snapshot,
                capabilities: { ...snapshot.capabilities, writeRemotePolicies: true, writeRemoteForceWithLease: true },
                branch: { ...snapshot.branch, upstreamOid: 'a'.repeat(40) },
            },
            policy: { pushMode: 'force_with_lease', expectedRemoteOid: 'a'.repeat(40) },
        });
        expect(push).toHaveBeenCalledWith('machine-1', {
            cwd: '/repo', remote: 'origin', branch: 'main',
            pushMode: 'force_with_lease', expectedRemoteOid: 'a'.repeat(40),
        }, { serverId: 'server-1', confirmedByPerson: false, onDispatched: expect.any(Function) });
        expect(outcomeLine()).toMatchObject({ phase: 'needs_input', outcome });
        expect(Modal.alert).not.toHaveBeenCalled();
    });
    it('keeps an unknown push result and its remote reconciliation target', async () => {
        push.mockRejectedValue(new Error('socket closed'));
        await executeWorkspaceScmRemoteOperation(pushInput());
        expect(outcomeLine()).toMatchObject({ phase: 'outcome_unknown', outcome: { reconciliation: { kind: 'remote_ref', remote: 'origin', branch: 'main' }, nextActions: [{ kind: 'refresh' }] } });
    });
    it('keeps an applied remote effect when refresh fails', async () => {
        const request = pushInput();
        request.refreshScmData.mockRejectedValue(new Error('status unavailable'));
        await executeWorkspaceScmRemoteOperation(request);
        expect(outcomeLine()).toMatchObject({ phase: 'effect_applied_with_warning', outcome: { errorCode: 'REPOSITORY_REFRESH_FAILED', effect: { kind: 'remote', remote: 'origin', branch: 'main' }, nextActions: [{ kind: 'refresh' }] } });
    });
    it('records workspace branch warnings through the same mutation owner as sessions without replaying applied effects', async () => {
        const outcome: ScmOperationOutcome = { v: 1, kind: 'effect_applied_with_warning', errorCode: 'INDEX_RECONCILIATION_FAILED', effect: { kind: 'branch', name: 'feature' }, nextActions: [{ kind: 'reconcile_index' }] };
        const run = vi.fn(async () => ({ success: false, outcome, error: "Unable to create '/repo/.git/index.lock': File exists" }));
        const result = await runWorkspaceScmMutation({ state: storage.getState(), scope, cwd: '/repo', operation: 'branch_merge', fallbackError: 'Merge failed', run });
        expect(result.started).toBe(true);
        expect(outcomeLine()).toMatchObject({ phase: outcome.kind, outcome });
        expect(run).toHaveBeenCalledTimes(1);
    });
    it('classifies a missing branch result as unknown and releases the real workspace lock', async () => {
        await runWorkspaceScmMutation({ state: storage.getState(), scope, cwd: '/repo', operation: 'branch_merge', fallbackError: 'Merge failed', run: async () => { throw new Error('socket closed'); } });
        expect(outcomeLine()).toMatchObject({ phase: 'outcome_unknown', outcome: { reconciliation: { kind: 'repository_status', cwd: '/repo' }, nextActions: [{ kind: 'refresh' }] } });
        expect(storage.getState().getWorkspaceScmInFlightOperation(scope)).toBeNull();
    });
    it('leaves an existing operation and its busy presentation intact when the workspace lock denies another write', async () => {
        const held = storage.getState().beginWorkspaceScmOperation(scope, 'push');
        const run = vi.fn(async () => ({ success: true }));
        const setScmOperationBusy = vi.fn();
        const result = await runWorkspaceScmMutation({ state: storage.getState(), scope, cwd: '/repo', operation: 'branch_merge', fallbackError: 'Merge failed', run, setScmOperationBusy });
        expect(result.started).toBe(false);
        expect(run).not.toHaveBeenCalled();
        expect(setScmOperationBusy).not.toHaveBeenCalled();
        expect(storage.getState().getWorkspaceScmInFlightOperation(scope)).toEqual(held.started ? held.operation : null);
    });
});
