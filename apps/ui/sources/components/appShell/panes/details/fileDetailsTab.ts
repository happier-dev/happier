import type { FileTargetAnchor, WorkspaceFileLinkView } from '@/utils/url/sessionFileDeepLink';
import type { ReviewCommentSource } from '@/sync/domains/input/reviewComments/reviewCommentTypes';
import { normalizeWorkspaceRootPathV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import type { StorageState } from '@/sync/store/types';
import { resolveWorkspaceTargetForSessionFromState } from '@/sync/domains/session/resolveWorkspaceTargetForSessionFromState';
import { parseSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { parseProjectPaneScopeId } from '@/components/projects/detail/projectPaneScope';
import { readProjectAccountWorkspaceRefs } from '@/sync/domains/workspaces/projectAccountRows';
import { resolveWorkspaceRefById } from '@/sync/domains/workspaces/workspaceRefs';
import { createRepositoryTreePathMapping } from '@/components/workspaces/files/repositoryTree/repositoryTreePathMapping';
import type { DetailsTab } from './workspace/detailsWorkspaceTypes';

function readFileDetailsScopeRoot(scopeId?: string, state = scopeId ? readRegisteredStorageState() : null): string | null {
    if (!state || !scopeId) return null;
    const session = parseSessionPaneScopeId(scopeId);
    const project = parseProjectPaneScopeId(scopeId);
    const ref = project ? resolveWorkspaceRefById(readProjectAccountWorkspaceRefs(state) ?? [], project.workspaceRefId, project.serverId) : null;
    // A file keeps its tab while the Session's computer is not loaded yet, or asleep: the folder is the Session's own.
    const scopeRoot = session ? resolveWorkspaceTargetForSessionFromState(state, session.address ?? session.sessionId, { includeOffline: true })?.rootPath
        : ref?.kind === 'resolved' ? ref.ref.rootPath : null;
    return normalizeWorkspaceRootPathV1(scopeRoot);
}

/** An explicit base is meaningful only when it differs from the destination's ordinary base. */
export function resolveFileDetailsRootPath(rootPath: string | undefined, scopeId?: string, state?: StorageState): string | undefined {
    const root = normalizeWorkspaceRootPathV1(rootPath);
    return root && root !== readFileDetailsScopeRoot(scopeId, state) ? root : undefined;
}

/** All direct, routed and Action file placements enter the same pane admission. */
export function normalizeFileDetailsTab<T extends DetailsTab>(tab: T, scopeId: string): T {
    if (tab.kind !== 'file' || !tab.resource || typeof tab.resource !== 'object') return tab;
    const resource = tab.resource;
    if (!('path' in resource) || typeof resource.path !== 'string') return tab;
    const explicitRoot = 'rootPath' in resource && typeof resource.rootPath === 'string' ? resource.rootPath : undefined;
    const { key, rootPath } = resolveFileDetailsAddress(resource.path, explicitRoot, scopeId);
    if (tab.key === key && (!('rootPath' in resource) || resource.rootPath === rootPath)) return tab;
    const { rootPath: _root, ...rest } = resource as Readonly<Record<string, unknown>>;
    return { ...tab, key, resource: { ...rest, ...(rootPath ? { rootPath } : {}) } };
}

/** File identity and resource shape are shared by Session and Project panes. */
export function workspaceFileDetailsTabKey(path: string, rootPath?: string, scopeId?: string): string {
    return resolveFileDetailsAddress(path, rootPath, scopeId).key;
}

/** An external root keeps its own address when a Session opens an in-folder file. */
export function isScopeRelativeFileDetailsTabKey(key: string): boolean {
    return key.startsWith('file:');
}

function resolveFileDetailsAddress(path: string, rootPath?: string, scopeId?: string) {
    const root = normalizeWorkspaceRootPathV1(rootPath);
    if (!root) return { key: `file:${path}`, rootPath: undefined };
    const scopeRoot = readFileDetailsScopeRoot(scopeId);
    if (root === scopeRoot) return { key: `file:${path}`, rootPath: undefined };

    // The resource keeps the repository address for SCM. A file inside the pane's
    // folder keeps the key (and draft) it already has when opened from Files.
    const scopePath = scopeRoot ? createRepositoryTreePathMapping(scopeRoot, root).toWorkspacePath(path) : null;
    return { key: scopePath ? `file:${scopePath}` : `file-root:${JSON.stringify([root, path])}`, rootPath: root };
}

export function createWorkspaceFileDetailsTab(fullPath: string, anchor?: FileTargetAnchor, anchorSource?: ReviewCommentSource, view?: WorkspaceFileLinkView) {
    const fileName = fullPath.split(/[\\/]/).pop() ?? fullPath;
    return {
        key: workspaceFileDetailsTabKey(fullPath, view?.rootPath),
        kind: 'file' as const,
        title: fileName,
        resource: { kind: 'file' as const, path: fullPath, ...(anchor ? { anchor } : {}), ...(anchorSource ? { anchorSource } : {}),
            ...(view?.rootPath ? { rootPath: view.rootPath } : {}),
            ...(view?.view ? { fileView: view.view } : {}),
            ...(view?.viewer ? { fileViewer: view.viewer } : {}),
            ...(view?.filePosition ? { filePosition: JSON.stringify(view.filePosition) } : {}),
            ...(view?.blame === undefined ? {} : { blame: view.blame }),
            ...(view?.blameRequest ? { blameRequest: view.blameRequest } : {}),
            ...(view?.openAs ? { fileOpenAs: view.openAs } : {}),
        },
    };
}
