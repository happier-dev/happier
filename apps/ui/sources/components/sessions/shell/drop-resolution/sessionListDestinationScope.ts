import { sessionFolderProjectAcceptsSessionV1 } from '@happier-dev/protocol/sessions/organization/folders';
import { compareSessionFolderWorkspaceRefs } from '@/sync/domains/session/folders/workspaceRefs';
import { projectGroupIdentityKey } from '@/sync/domains/workspaces/projectGroupDisplay';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import type { QualifiedProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { isSessionListSessionSiblingReorder } from '@/sync/domains/session/listing/sessionListLayout';
import { SESSION_FOLDER_MAX_DEPTH } from '@/sync/domains/session/folders/constants';
import type { SessionListTreeContainerMetadata, SessionListTreeDragSource, SessionListTreeDropResult, SessionListTreeRowMetadata } from './sessionListTreeTypes';

export function readSessionListItemProjectKey(item: SessionListIndexItem): QualifiedProjectKeyV1 | null {
    if (!('projectKey' in item) || !item.projectKey || typeof item.projectKey !== 'object') return null;
    return 'projectKey' in item.projectKey && typeof item.projectKey.projectKey === 'string'
        ? item.projectKey : null;
}

type SessionListSessionItem = Extract<SessionListIndexItem, { type: 'session' }>;

/** One Session standing for the Project a whole selection shares, or null: a Project is never told by its title. */
export function readSharedProjectSessionItem(items: readonly (SessionListIndexItem | null | undefined)[]): SessionListSessionItem | null {
    const first = items[0];
    if (first?.type !== 'session') return null;
    const project = readSessionListItemProjectKey(first);
    return items.every(item => {
        if (item?.type !== 'session') return false;
        const other = readSessionListItemProjectKey(item);
        if (project || other) return project !== null && other !== null
            && projectGroupIdentityKey(project) === projectGroupIdentityKey(other);
        return Boolean(first.workspace && item.workspace && compareSessionFolderWorkspaceRefs(first.workspace, item.workspace));
    }) ? first : null;
}

/** Pin presentation does not take ownership of a Session's Section assignment. */
export function resolveSessionListDestinationFolderId(
    source: SessionListTreeRowMetadata,
    container: SessionListTreeContainerMetadata,
): string | null {
    return container.destinationKind === 'pinned' ? source.folderId : container.folderId;
}

/** What a placement changes: the folder the source belongs to (null: none), or only its order where it already is. */
export type SessionListPlacementChange =
    | Readonly<{ kind: 'membership'; folderId: string | null }>
    | Readonly<{ kind: 'order' }>;

const ORDER_ONLY: SessionListPlacementChange = Object.freeze({ kind: 'order' });

/** The one decision a drop's mark, words and effect all read. */
export function resolveSessionListPlacementChange(
    source: SessionListTreeRowMetadata,
    container: SessionListTreeContainerMetadata,
): SessionListPlacementChange {
    if (source.kind === 'session') {
        const folderId = resolveSessionListDestinationFolderId(source, container);
        return isSessionListSessionSiblingReorder({ sourceFolderId: source.folderId, destinationFolderId: folderId })
            ? ORDER_ONLY : { kind: 'membership', folderId };
    }
    return source.kind === 'folder' && source.containerId !== container.containerId
        ? { kind: 'membership', folderId: container.folderId } : ORDER_ONLY;
}

/**
 * A change of membership carries no position, so the folder or the Project is marked rather than a slot between its
 * rows. Groups without a heading of their own have nothing to mark and keep the line.
 */
export function withSessionListMembershipMark(
    result: SessionListTreeDropResult,
    source: SessionListTreeRowMetadata,
    container: SessionListTreeContainerMetadata,
): SessionListTreeDropResult {
    const change = resolveSessionListPlacementChange(source, container);
    if (change.kind !== 'membership' || result.visual.kind !== 'line') return result;
    const hasHeading = change.folderId !== null
        || (container.destinationKind === 'project' && result.instruction.kind !== 'move-to-root');
    return hasHeading ? { ...result, visual: { kind: 'outline', targetId: container.containerId } } : result;
}

/** Folder depths are zero-based. The branch height counts the moved folder itself. */
export function doesSessionListFolderBranchFit(
    source: SessionListTreeDragSource,
    container: SessionListTreeContainerMetadata,
    maxDepth = SESSION_FOLDER_MAX_DEPTH,
): boolean {
    return source.folderBranchHeight === 0 || container.depth + source.folderBranchHeight <= maxDepth;
}

/**
 * Why a place refuses the source: another Home, the Project rule on a Session, or a folder leaving its own Project or
 * the Sections. `workspace-scope-mismatch` is the structural rest.
 */
export type SessionListContainerMoveRefusal =
    | 'workspace-scope-mismatch' | 'scope-mismatch' | 'folder_project_mismatch' | 'folder_scope_mismatch';

/** Sections own membership within one Home; Project destinations never change execution identity. */
export function resolveSessionListContainerMove(
    source: SessionListTreeRowMetadata,
    container: SessionListTreeContainerMetadata,
    anchor?: SessionListTreeRowMetadata | null,
): 'allowed' | SessionListContainerMoveRefusal {
    const mismatch = 'workspace-scope-mismatch';
    if (source.kind === 'workspace-root') {
        return container.kind === 'workspace-order' && container.containerId === source.containerId ? 'allowed' : mismatch;
    }
    if (container.kind !== 'children') return mismatch;
    const serverId = container.serverId ?? container.workspace?.serverId;
    if (serverId && source.serverId !== serverId) return 'scope-mismatch';
    const isFolder = source.kind === 'folder';
    if (container.destinationKind === 'section') {
        if (!serverId) return mismatch;
        return isFolder && source.workspace ? 'folder_scope_mismatch' : 'allowed';
    }
    if (container.destinationKind === 'section-order') {
        if (!serverId || !isFolder) return mismatch;
        return source.workspace ? 'folder_scope_mismatch' : 'allowed';
    }
    if (container.destinationKind === 'pinned') {
        // The merged Pin heading has no Home of its own. Its rows keep their own addresses.
        if (anchor && anchor.serverId !== source.serverId) return 'scope-mismatch';
        return source.rootId === container.rootId ? 'allowed' : mismatch;
    }
    if (container.destinationKind === 'project') {
        // A folder stays inside the Project it is listed in, whichever of that Project's checkouts it was made in.
        if (isFolder && source.rootId === container.rootId) return 'allowed';
        const workspace = source.item.type === 'session' ? source.item.workspace : source.workspace;
        if (sessionFolderProjectAcceptsSessionV1(container.workspace, {
            projectKey: readSessionListItemProjectKey(source.item), workspace,
        }, container.projectKey)) return 'allowed';
        return isFolder ? 'folder_scope_mismatch' : 'folder_project_mismatch';
    }
    return source.rootId === container.rootId
        && sessionFolderProjectAcceptsSessionV1(container.workspace, { workspace: source.workspace }) ? 'allowed' : mismatch;
}
