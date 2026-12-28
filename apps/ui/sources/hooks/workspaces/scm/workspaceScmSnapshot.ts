import {
    isWorkspacePathWithinRootV1,
    resolveWorkspaceSubpathV1,
} from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { retainScmEntriesDemand } from '@/scm/refresh/scmEntriesDemand';
import { scmStatusSync } from '@/scm/scmStatusSync';
import { selectScmChangedPaths } from '@/scm/scmStatusFiles';
import { storage } from '@/sync/domains/state/storageStore';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';

/** Replace the selection with the opened folder's current changes, including when there are none. */
export async function selectWorkspaceFolderForCommit(scope: WorkspaceScopeBase, folderPath: string): Promise<void> {
    const repositoryRoot = storage.getState().getWorkspaceScmSnapshot(scope)?.repo.rootPath;
    const releaseEntries = retainScmEntriesDemand({ kind: 'workspace', scope });
    // The existing refresh queue reads list demand at the repository root once it knows that root.
    const releaseRepositoryEntries = repositoryRoot && repositoryRoot !== scope.rootPath
        ? retainScmEntriesDemand({ kind: 'workspace', scope: { ...scope, rootPath: repositoryRoot } })
        : undefined;
    try {
        await scmStatusSync.invalidateFromUserAndAwait(scope);
        const state = storage.getState();
        state.clearWorkspaceScmCommitSelectionPaths(scope);
        state.clearWorkspaceScmCommitSelectionPatches(scope);
        if (state.getWorkspaceScmSnapshotError(scope)) return;
        const snapshot = state.getWorkspaceScmSnapshot(scope);
        if (!snapshot || snapshot.detail || snapshot.entriesPage?.nextCursor != null) return;
        const includesCommitPath = createWorkspaceCommitFolderMatcher(scope.rootPath, snapshot.repo.rootPath, folderPath);
        const paths = selectScmChangedPaths(snapshot).filter(includesCommitPath);
        if (paths.length > 0) state.markWorkspaceScmCommitSelectionPaths(scope, paths);
    } finally {
        releaseRepositoryEntries?.();
        releaseEntries();
    }
}

export function createWorkspaceCommitFolderMatcher(
    workspaceRoot: string,
    repositoryRoot: string | null | undefined,
    folderPath: string | undefined,
): (changedPath: string) => boolean {
    if (folderPath === undefined) return () => true;
    if (!repositoryRoot) return () => false;
    const folder = resolveWorkspaceSubpathV1(workspaceRoot, folderPath);
    if (!folder.ok || !isWorkspacePathWithinRootV1(folder.path, repositoryRoot)) return () => false;
    const prefix = repositoryRoot.endsWith('/') || repositoryRoot.endsWith('\\') ? repositoryRoot : repositoryRoot + '/';
    return changedPath => isWorkspacePathWithinRootV1(prefix + changedPath, folder.path);
}
