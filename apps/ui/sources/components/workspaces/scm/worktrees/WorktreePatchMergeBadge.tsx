import * as React from 'react';

import { StatusPill } from '@/components/ui/status/StatusPill';
import { t } from '@/text';

import type { RepoWorktreeRow } from '../branches/buildWorkspaceScmBranchPopoverItems';

export function renderWorktreePatchMergeBadge(worktree: RepoWorktreeRow): React.ReactElement | null {
    const mergedByPatchId = worktree.mergeStatus === undefined
        ? worktree.mergedByPatchId === true
        : worktree.mergeStatus === 'merged_patch_id';
    if (!mergedByPatchId) return null;
    return (
        <StatusPill
            testID={`workspace-worktree-merged-patch-id:${worktree.path}`}
            variant="success"
            label={t('sessionGitBranches.mergedByPatchId')}
        />
    );
}
