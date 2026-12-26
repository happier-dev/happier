import {
    isWorkspacePathWithinRootV1,
    resolveWorkspaceSubpathV1,
} from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { retainScmEntriesDemand } from '@/scm/refresh/scmEntriesDemand';
import { scmStatusSync } from '@/scm/scmStatusSync';
import { scmRepositoryService, snapshotToScmStatus } from '@/scm/scmRepositoryService';
import { selectScmChangedPaths } from '@/scm/scmStatusFiles';
import { storage } from '@/sync/domains/state/storageStore';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';

export async function refreshWorkspaceScmSnapshot(scope: WorkspaceScopeBase): Promise<ScmWorkingSnapshot | null> {
    const next = await scmRepositoryService.fetchSnapshotForMachinePath({
        serverId: scope.serverId,
        machineId: scope.machineId,
        path: scope.rootPath,
    });
    const state = storage.getState();
    state.updateWorkspaceScmSnapshot(scope, next);
    state.updateWorkspaceScmSnapshotError(scope, null);
    state.updateWorkspaceScmStatus(scope, next ? snapshotToScmStatus(next) : null);

    const activePaths = new Set<string>(
        next?.entries?.map((entry) => String(entry?.path ?? '')).filter(Boolean) ?? [],
    );
    state.pruneWorkspaceScmCommitSelectionPaths(scope, activePaths);
    state.pruneWorkspaceScmCommitSelectionPatches(scope, activePaths);
    return next;
}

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
