import { scmPathMatchesScopePath } from '@happier-dev/protocol/scm/pathScope';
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

/** Commit from a document opens with only that document's changed files selected; the person can still add others. */
export async function selectWorkspaceFolderForCommit(scope: WorkspaceScopeBase, folderPath: string): Promise<void> {
    let snapshot: ScmWorkingSnapshot | null;
    try {
        snapshot = await refreshWorkspaceScmSnapshot(scope);
    } catch {
        // Source Control reads the checkout itself when it opens and shows why it could not.
        return;
    }
    const root = snapshot?.repo.rootPath;
    if (!snapshot || !root) return;
    // Changed paths start at the repository root, which can lie above the opened folder.
    const parent = root.endsWith('/') ? root : `${root}/`;
    const nested = scope.rootPath.startsWith(parent) ? `${scope.rootPath.slice(parent.length)}/` : '';
    const paths = selectScmChangedPaths(snapshot)
        .filter(changedPath => scmPathMatchesScopePath({ changedPath, scopePath: nested + folderPath }));
    if (!paths.length) return;
    const state = storage.getState();
    state.clearWorkspaceScmCommitSelectionPaths(scope);
    state.clearWorkspaceScmCommitSelectionPatches(scope);
    state.markWorkspaceScmCommitSelectionPaths(scope, paths);
}
