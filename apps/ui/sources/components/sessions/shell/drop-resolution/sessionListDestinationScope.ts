import { sessionFolderProjectAcceptsSessionV1 } from '@happier-dev/protocol/sessions/organization/folders';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import type { QualifiedProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { SESSION_FOLDER_MAX_DEPTH } from '@/sync/domains/session/folders/constants';
import type { SessionListTreeContainerMetadata, SessionListTreeDragSource, SessionListTreeRowMetadata } from './sessionListTreeTypes';

export function readSessionListItemProjectKey(item: SessionListIndexItem): QualifiedProjectKeyV1 | null {
    if (!('projectKey' in item) || !item.projectKey || typeof item.projectKey !== 'object') return null;
    return 'projectKey' in item.projectKey && typeof item.projectKey.projectKey === 'string'
        ? item.projectKey : null;
}

/** Pin presentation does not take ownership of a Session's Section assignment. */
export function resolveSessionListDestinationFolderId(
    source: SessionListTreeRowMetadata,
    container: SessionListTreeContainerMetadata,
): string | null {
    return container.destinationKind === 'pinned' ? source.folderId : container.folderId;
}

/** Folder depths are zero-based. The branch height counts the moved folder itself. */
export function doesSessionListFolderBranchFit(
    source: SessionListTreeDragSource,
    container: SessionListTreeContainerMetadata,
    maxDepth = SESSION_FOLDER_MAX_DEPTH,
): boolean {
    return source.folderBranchHeight === 0 || container.depth + source.folderBranchHeight <= maxDepth;
}

/** Sections own membership within one Home; Project destinations never change execution identity. */
export function resolveSessionListContainerMove(
    source: SessionListTreeRowMetadata,
    container: SessionListTreeContainerMetadata,
): 'allowed' | 'workspace-scope-mismatch' | 'folder_project_mismatch' {
    const mismatch = 'workspace-scope-mismatch';
    if (source.kind === 'workspace-root') {
        return container.kind === 'workspace-order' && container.containerId === source.containerId ? 'allowed' : mismatch;
    }
    if (container.kind !== 'children') return mismatch;
    const serverId = container.serverId ?? container.workspace?.serverId;
    if (serverId && source.serverId !== serverId) return mismatch;
    if (container.destinationKind === 'section') {
        return (source.kind === 'session' || !source.workspace) && serverId ? 'allowed' : mismatch;
    }
    if (container.destinationKind === 'section-order') {
        return source.kind === 'folder' && !source.workspace && serverId ? 'allowed' : mismatch;
    }
    if (container.destinationKind === 'pinned') return source.rootId === container.rootId ? 'allowed' : mismatch;
    if (container.destinationKind === 'project') {
        const workspace = source.item.type === 'session' ? source.item.workspace : source.workspace;
        if (sessionFolderProjectAcceptsSessionV1(container.workspace, {
            projectKey: readSessionListItemProjectKey(source.item), workspace,
        }, container.folderId === null ? container.projectKey : null)) return 'allowed';
        return source.kind === 'session' && container.folderId ? 'folder_project_mismatch' : mismatch;
    }
    return source.rootId === container.rootId
        && sessionFolderProjectAcceptsSessionV1(container.workspace, { workspace: source.workspace }) ? 'allowed' : mismatch;
}
