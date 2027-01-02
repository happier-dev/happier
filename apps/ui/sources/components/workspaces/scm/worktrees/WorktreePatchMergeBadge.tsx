import * as React from 'react';

import { StatusPill } from '@/components/ui/status/StatusPill';
import { t } from '@/text';

import type { RepoWorktreeRow } from '../branches/buildWorkspaceScmBranchPopoverItems';

/** What the badge says, for the row's spoken label; null when the branch isn't known to be merged this way. */
export function readWorktreePatchMergeLabel(worktree: RepoWorktreeRow): string | null {
    const mergedByPatchId = worktree.mergeStatus === undefined
        ? worktree.mergedByPatchId === true
        : worktree.mergeStatus === 'merged_patch_id';
    return mergedByPatchId ? t('sessionGitBranches.mergedByPatchId') : null;
}

export function renderWorktreePatchMergeBadge(worktree: RepoWorktreeRow): React.ReactElement | null {
    const label = readWorktreePatchMergeLabel(worktree);
    if (label === null) return null;
    return (
        <StatusPill
            testID={`workspace-worktree-merged-patch-id:${worktree.path}`}
            variant="success"
            label={label}
        />
    );
}
