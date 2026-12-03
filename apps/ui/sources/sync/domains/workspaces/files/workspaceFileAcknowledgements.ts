import { resolveMachineAbsolutePath } from '@/sync/domains/fileSystem/resolveMachineAbsolutePath';
import { resolvePathRelativeToRoot } from '@/utils/path/resolvePathRelativeToRoot';
import {
    normalizeWorkspaceRootPath,
    normalizeWorkspaceScopeBase,
    tryBuildWorkspaceCacheKey,
    type WorkspaceScopeBase,
} from '@/sync/domains/workspaces/workspaceScope';

export type AcknowledgedWorkspaceFileWrite = Readonly<{ path: string; hash: string | null }>;
type Target = WorkspaceScopeBase & Readonly<{ accountId: string }>;
type Listener = (write: AcknowledgedWorkspaceFileWrite) => void;
const listeners = new Map<string, Set<Listener>>();
type WorkspaceListener = (relativePaths: readonly string[]) => void;
const workspaceListeners = new Map<string, Set<WorkspaceListener>>();

function workspaceWriteKey(target: Target): string | null {
    const workspace = tryBuildWorkspaceCacheKey(target);
    const accountId = target.accountId.trim();
    return workspace && accountId ? JSON.stringify([workspace, accountId]) : null;
}

/** Catalogs observe one batch of acknowledged paths for their exact checkout. */
export function subscribeAcknowledgedWorkspaceWrites(target: Target, listener: WorkspaceListener): () => void {
    const key = workspaceWriteKey(target);
    if (!key) return () => {};
    const subscribed = workspaceListeners.get(key) ?? new Set<WorkspaceListener>();
    subscribed.add(listener);
    workspaceListeners.set(key, subscribed);
    return () => {
        if (!subscribed.delete(listener)) return;
        if (subscribed.size === 0) workspaceListeners.delete(key);
    };
}

function fileKey(target: Target, path: string): string | null {
    const scope = normalizeWorkspaceScopeBase(target);
    const accountId = target.accountId.trim();
    if (!scope || !accountId) return null;
    const absolutePath = normalizeWorkspaceRootPath(resolveMachineAbsolutePath({
        rootPath: scope.rootPath, requestPath: path, pathKind: 'workspace_entry',
    }));
    return absolutePath ? JSON.stringify([scope.workspace ? tryBuildWorkspaceCacheKey(scope) : scope.serverId,
        accountId, scope.machineId, absolutePath]) : null;
}

/** Mounted saved-byte readers share acknowledgements; this holds neither file bytes nor history. */
export function subscribeAcknowledgedWorkspaceFileWrites(target: Target, path: string, listener: Listener): () => void {
    const key = fileKey(target, path);
    if (!key) return () => {};
    const subscribed = listeners.get(key) ?? new Set<Listener>();
    subscribed.add(listener);
    listeners.set(key, subscribed);
    return () => {
        subscribed.delete(listener);
        if (subscribed.size === 0) listeners.delete(key);
    };
}

/** Only validated successful writer results enter this owner; hashes remain the writer's evidence. */
export function acknowledgeWorkspaceFileWrites(target: Target, writes: readonly AcknowledgedWorkspaceFileWrite[]): void {
    for (const write of writes) {
        const key = fileKey(target, write.path);
        if (!key) continue;
        for (const listener of [...listeners.get(key) ?? []]) {
            try { listener(write); }
            catch { /* A reader cannot turn an acknowledged mutation into a failed write. */ }
        }
    }
    if (workspaceListeners.size === 0 || writes.length === 0) return;
    const key = workspaceWriteKey(target);
    const subscribed = key ? workspaceListeners.get(key) : undefined;
    if (!subscribed) return;
    const relativePaths = writes.flatMap(({ path }) => {
        const absolute = resolveMachineAbsolutePath({ rootPath: target.rootPath, requestPath: path, pathKind: 'workspace_entry' });
        const relative = resolvePathRelativeToRoot({ path: absolute, root: target.rootPath, preservePathSpelling: true });
        return relative === null ? [] : [relative];
    });
    if (relativePaths.length === 0) return;
    for (const listener of [...subscribed]) {
        try { listener(relativePaths); }
        catch { /* An observer cannot turn an acknowledged mutation into a failed write. */ }
    }
}
