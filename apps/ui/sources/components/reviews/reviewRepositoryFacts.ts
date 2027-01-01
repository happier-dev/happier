import { machineScmLogList, machineScmStatusSnapshot, type MachineScmCallOptions } from '@/sync/ops/scm/machineScm';

/** The computer's own refusals before it writes, when the folder is no longer as it was read. */
export const CHANGED_CODES: ReadonlySet<string> = new Set(['COMMIT_HEAD_CHANGED', 'FILE_CHANGED', 'expected_file_absent', 'expected_file_missing', 'hash_mismatch']);

export async function readReviewRepositoryFacts(machineId: string, cwd: string, reads: MachineScmCallOptions) {
    const status = await machineScmStatusSnapshot(machineId, { cwd, detail: 'facts' }, reads);
    if (!status.success) return { kind: 'failed' as const, failure: status };
    const snapshot = 'snapshot' in status ? status.snapshot : undefined;
    const rootPath = snapshot?.repo.rootPath;
    return snapshot?.repo.isRepo && rootPath
        ? { kind: 'ready' as const, snapshot, rootPath }
        : { kind: 'no_repository' as const };
}

export function reviewRepositoryPullRequestTarget(snapshot: Extract<Awaited<ReturnType<typeof readReviewRepositoryFacts>>, { kind: 'ready' }>['snapshot']) {
    const { defaultBranch, defaultRef } = snapshot.repo;
    const { headOid } = snapshot.branch;
    return snapshot.hostingProvider && defaultBranch && defaultRef && headOid ? { defaultBranch, defaultRef, headOid } : null;
}

export async function readReviewPullRequestBase(machineId: string, cwd: string, target: NonNullable<ReturnType<typeof reviewRepositoryPullRequestTarget>>, reads: MachineScmCallOptions) {
    const log = await machineScmLogList(machineId, {
        cwd, limit: 1, revisionRangeFromRef: { baseOid: target.headOid, headRef: target.defaultRef },
    }, reads).catch((error: unknown) => {
        if (reads.signal?.aborted) throw error;
        return { success: false as const, error: error instanceof Error ? error.message : '' };
    });
    const base = log.success && 'revisionRange' in log ? log.revisionRange?.headOid : null;
    return base ? { kind: 'ready' as const, base } : { kind: 'failed' as const, failure: log };
}
