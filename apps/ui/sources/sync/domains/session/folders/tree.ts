import type {
    SessionFolderV1,
    SessionFolderList,
    SessionFolderListItem,
    SessionFolderWorkspaceRefV1,
} from './types';
import { buildNormalizedSessionFolderWorkspaceRefKey } from './workspaceRefs';

export type SessionFolderTreeItem = Pick<SessionFolderV1, 'id' | 'name' | 'parentId' | 'sortKey'> & Readonly<{
    workspace: SessionFolderWorkspaceRefV1 | null;
    serverId?: string;
}>;

export type SessionFolderTreeNode<TItem extends SessionFolderTreeItem = SessionFolderListItem> = TItem & Readonly<{
    depth: number;
    children: readonly SessionFolderTreeNode<TItem>[];
}>;

export type SessionFolderTree<TItem extends SessionFolderTreeItem = SessionFolderListItem> = Readonly<{
    rootNodes: readonly SessionFolderTreeNode<TItem>[];
    nodesById: ReadonlyMap<string, SessionFolderTreeNode<TItem>>;
}>;

function compareFolders<TItem extends SessionFolderTreeItem>(a: TItem, b: TItem): number {
    const sortA = a.sortKey ?? a.name.toLocaleLowerCase();
    const sortB = b.sortKey ?? b.name.toLocaleLowerCase();
    if (sortA !== sortB) return sortA.localeCompare(sortB);
    return a.id.localeCompare(b.id);
}

const EMPTY_ROOT_NODES: readonly SessionFolderTreeNode<never>[] = Object.freeze([]);
const EMPTY_NODES_BY_ID: ReadonlyMap<string, SessionFolderTreeNode<never>> = new Map();
const EMPTY_FOLDER_TREE: SessionFolderTree<never> = Object.freeze({
    rootNodes: EMPTY_ROOT_NODES,
    nodesById: EMPTY_NODES_BY_ID,
});

export function buildSessionFolderTreeFromFilteredFolders<TItem extends SessionFolderTreeItem>(
    filteredFolders: readonly TItem[],
): SessionFolderTree<TItem> {
    if (filteredFolders.length === 0) {
        return EMPTY_FOLDER_TREE as unknown as SessionFolderTree<TItem>;
    }
    const workspaceFolders = filteredFolders.length > 1
        ? filteredFolders.slice().sort(compareFolders)
        : filteredFolders;
    const childFoldersByParentId = new Map<string | null, TItem[]>();
    for (let i = 0; i < workspaceFolders.length; i += 1) {
        const folder = workspaceFolders[i]!;
        const siblings = childFoldersByParentId.get(folder.parentId);
        if (siblings) siblings.push(folder);
        else childFoldersByParentId.set(folder.parentId, [folder]);
    }

    const nodesById = new Map<string, SessionFolderTreeNode<TItem>>();
    const buildNode = (folder: TItem, depth: number): SessionFolderTreeNode<TItem> => {
        const rawChildren = childFoldersByParentId.get(folder.id);
        const children = rawChildren
            ? rawChildren.map((child) => buildNode(child, depth + 1))
            : EMPTY_ROOT_NODES as readonly SessionFolderTreeNode<TItem>[];
        const node: SessionFolderTreeNode<TItem> = { ...folder, depth, children };
        nodesById.set(folder.id, node);
        return node;
    };

    const rawRoots = childFoldersByParentId.get(null);
    return {
        rootNodes: rawRoots
            ? rawRoots.map((folder) => buildNode(folder, 0))
            : EMPTY_ROOT_NODES as readonly SessionFolderTreeNode<TItem>[],
        nodesById,
    };
}

export function buildSessionFolderTree<TItem extends SessionFolderTreeItem>(
    folders: Readonly<{ v: 1; folders: readonly TItem[] }>,
    workspace: SessionFolderWorkspaceRefV1,
    options: Readonly<{
        includeLockedFolderIds?: ReadonlySet<string>;
    }> = {},
): SessionFolderTree<TItem> {
    const targetKey = buildNormalizedSessionFolderWorkspaceRefKey(workspace);
    const includeLockedFolderIds = options.includeLockedFolderIds;
    const matchingFolders: TItem[] = [];
    for (let i = 0; i < folders.folders.length; i += 1) {
        const folder = folders.folders[i]!;
        if (folder.workspace) {
            if (
                targetKey !== null
                && folder.workspace.t === workspace.t
                && buildNormalizedSessionFolderWorkspaceRefKey(folder.workspace) === targetKey
            ) {
                matchingFolders.push(folder);
            }
        } else if (folder.serverId === workspace.serverId && includeLockedFolderIds?.has(folder.id) === true) {
            matchingFolders.push(folder);
        }
    }
    return buildSessionFolderTreeFromFilteredFolders(matchingFolders);
}
