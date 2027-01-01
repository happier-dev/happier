import type { ScmWorktreeEnrichmentEntry } from '@happier-dev/protocol/scm';
import type { StorageCategoryVerdict, StorageWorktree } from '../categories/types';
import { check } from '../categories/filesystem';

export type WorktreeVerdictFacts = Readonly<{
    isMain?: boolean;
    isOrphan?: boolean;
    inUse: boolean | 'unknown';
    scm?: ScmWorktreeEnrichmentEntry;
    draft: 'present' | 'absent' | 'unknown';
    pullRequest: StorageWorktree['pullRequestState'];
    pullRequestNumber?: number;
}>;

const unavailable = (cause: string): StorageCategoryVerdict => ({
    ...check, reason: { code: 'facts_unavailable', detail: { cause } },
});

/** Keep reasons outrank incomplete evidence; unknown evidence never establishes Can delete. */
export function worktreeVerdict(facts: WorktreeVerdictFacts): StorageCategoryVerdict {
    const keep = (code: 'main_checkout' | 'in_use' | 'changed_files' | 'unpushed_commits' | 'unsaved_edits' | 'open_pr', detail?: StorageCategoryVerdict['reason']['detail']): StorageCategoryVerdict => {
        const reason = { code, ...(detail ? { detail } : {}) };
        return { verdict: 'keep', reason, collectable: facts.inUse !== 'unknown', loses: [reason] };
    };
    if (facts.isMain) return keep('main_checkout');
    if (facts.inUse === true) return keep('in_use');
    if (facts.isOrphan) return facts.inUse === 'unknown' ? unavailable('worktree_use_unavailable')
        : { verdict: 'caution', collectable: true, reason: { code: 'not_rebuildable', detail: { kind: 'orphan' } } };
    if ((facts.scm?.changeCount ?? 0) > 0) return keep('changed_files', { count: facts.scm!.changeCount! });
    // A squash or rebase merge leaves the branch ahead although its work is in the default branch.
    const mergedByPatchId = facts.scm?.mergedIntoDefault === true && facts.scm?.mergedByPatchId === true;
    if ((facts.scm?.ahead ?? 0) > 0 && !mergedByPatchId) return keep('unpushed_commits', { count: facts.scm!.ahead! });
    if (facts.draft === 'present') return keep('unsaved_edits');
    if (facts.pullRequest === 'open') return keep('open_pr', facts.pullRequestNumber ? { number: facts.pullRequestNumber } : undefined);
    const scm = facts.scm;
    if (facts.inUse === 'unknown') return unavailable('worktree_use_unavailable');
    if (facts.draft === 'unknown') return unavailable('worktree_draft_unavailable');
    if (facts.pullRequest === undefined) return unavailable('worktree_pull_request_unavailable');
    if (!scm || scm.changeCount === undefined || scm.ahead === undefined || scm.upstream === undefined
        || scm.upstreamGone === undefined || !scm.headOid) return unavailable('worktree_git_unavailable');
    // Ahead is measured against a remote upstream or against remote refs. A default branch
    // can refine the reason to "merged"; it is unnecessary when every commit is published.
    const code = scm.mergedIntoDefault ? 'merged_clean' : scm.upstreamGone ? 'branch_gone' : 'clean_pushed';
    const number = code === 'merged_clean' && facts.pullRequest === 'merged' ? facts.pullRequestNumber : undefined;
    const detail = {
        ...(mergedByPatchId ? { mergedByPatchId: true } : {}),
        ...(number !== undefined ? { number } : {}),
    };
    return {
        verdict: 'safe',
        reason: { code, ...(Object.keys(detail).length > 0 ? { detail } : {}) },
        collectable: true,
    };
}
