import * as React from 'react';

import { mergeWorktreesEnrichmentIntoSnapshot, scmRepositoryService } from '@/scm/scmRepositoryService';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';

import { filterVisibleRepoWorktreeRows } from './filterVisibleRepoWorktreeRows';
import { sortRepoWorktreeRows } from './sortRepoWorktreeRows';

/**
 * The worktree rows of a branch menu. A status snapshot carries no merge facts of sibling worktrees, so they are
 * read for the visible siblings while the menu is open; a closed menu asks for nothing.
 */
export function useRepoWorktreeRows(input: Readonly<{
    snapshot: ScmWorkingSnapshot | null;
    open: boolean;
    serverId?: string | null;
    /** Null when no computer can be asked; the rows then show only what the snapshot knows. */
    machineId: string | null;
    path: string | null;
}>) {
    const { machineId, open, path, serverId, snapshot } = input;
    const worktreeList = snapshot?.repo.worktrees;
    const request = React.useMemo(() => {
        if (!open || !machineId || !path || !worktreeList) return null;
        const worktreePaths = filterVisibleRepoWorktreeRows(worktreeList)
            .filter(worktree => worktree.isCurrent !== true)
            .map(worktree => worktree.path);
        return worktreePaths.length > 0
            ? { ...(serverId ? { serverId } : {}), machineId, path, worktreePaths }
            : null;
    }, [machineId, open, path, serverId, worktreeList]);
    const [enrichment, setEnrichment] = React.useState<{
        request: NonNullable<typeof request>;
        entries: NonNullable<Awaited<ReturnType<typeof scmRepositoryService.fetchWorktreesEnrichment>>>;
    } | null>(null);

    React.useEffect(() => {
        if (!request) return;
        let cancelled = false;
        void scmRepositoryService.fetchWorktreesEnrichment(request).then(entries => {
            if (!cancelled && entries) setEnrichment({ request, entries });
        });
        return () => { cancelled = true; };
    }, [request]);

    return React.useMemo(() => {
        const worktrees = snapshot && request && enrichment?.request === request
            ? mergeWorktreesEnrichmentIntoSnapshot(snapshot, enrichment.entries).repo.worktrees
            : worktreeList;
        return sortRepoWorktreeRows(filterVisibleRepoWorktreeRows(worktrees ?? []));
    }, [enrichment, request, snapshot, worktreeList]);
}
