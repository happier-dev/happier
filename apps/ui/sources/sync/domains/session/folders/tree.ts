import { compareSessionSectionOrderV1 } from '@happier-dev/protocol/sessions/organization/folders';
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
    branchHeight: number;
    children: readonly SessionFolderTreeNode<TItem>[];
}>;

export type SessionFolderTree<TItem extends SessionFolderTreeItem = SessionFolderListItem> = Readonly<{
    rootNodes: readonly SessionFolderTreeNode<TItem>[];
    nodesById: ReadonlyMap<string, SessionFolderTreeNode<TItem>>;
}>;

let cachedFolderCollatorCtor: typeof Intl.Collator | undefined;
let cachedFolderCollator: Intl.Collator | null = null;

const fallbackLocaleCompare = (left: string, right: string): number => left.localeCompare(right);

export function getSessionFolderLocaleComparator(): (left: string, right: string) => number {
    const Ctor = typeof Intl !== 'undefined' ? Intl.Collator : undefined;
    if (typeof Ctor === 'function') {
        if (cachedFolderCollatorCtor !== Ctor) {
            cachedFolderCollatorCtor = Ctor;
            try {
                cachedFolderCollator = new Ctor();
            } catch {
                cachedFolderCollator = null;
            }
        }
        if (cachedFolderCollator) return cachedFolderCollator.compare;
    }
    return fallbackLocaleCompare;
}

const EMPTY_ROOT_NODES: readonly SessionFolderTreeNode<never>[] = Object.freeze([]);
const EMPTY_NODES_BY_ID: ReadonlyMap<string, SessionFolderTreeNode<never>> = new Map<string, SessionFolderTreeNode<never>>();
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
    let workspaceFolders: readonly TItem[];
    if (filteredFolders.length > 1) {
        const compare = getSessionFolderLocaleComparator();
        const count = filteredFolders.length;
        const fallbackNames = new Array<string>(count);
        const indices = new Array<number>(count);
        for (let i = 0; i < count; i += 1) {
            const folder = filteredFolders[i]!;
            fallbackNames[i] = folder.sortKey == null ? folder.name.toLocaleLowerCase() : '';
            indices[i] = i;
        }
        indices.sort((ia, ib) => {
            const left = filteredFolders[ia]!;
            const right = filteredFolders[ib]!;
            if (left.sortKey == null && right.sortKey == null) {
                const byName = compare(fallbackNames[ia]!, fallbackNames[ib]!);
                if (byName !== 0) return byName;
            }
            return compareSessionSectionOrderV1(
                { sectionId: left.id, sortKey: left.sortKey ?? null },
                { sectionId: right.id, sortKey: right.sortKey ?? null },
            );
        });
        const sorted = new Array<TItem>(count);
        for (let i = 0; i < count; i += 1) sorted[i] = filteredFolders[indices[i]!]!;
        workspaceFolders = sorted;
    } else {
        workspaceFolders = filteredFolders;
    }
    const availableIds = new Set(workspaceFolders.map(folder => folder.id));
    const childFoldersByParentId = new Map<string | null, TItem[]>();
    for (let i = 0; i < workspaceFolders.length; i += 1) {
        const folder = workspaceFolders[i]!;
        const parentId = folder.parentId && availableIds.has(folder.parentId) ? folder.parentId : null;
        const siblings = childFoldersByParentId.get(parentId);
        if (siblings) siblings.push(folder);
        else childFoldersByParentId.set(parentId, [folder]);
    }

    const nodesById = new Map<string, SessionFolderTreeNode<TItem>>();
    const buildNode = (folder: TItem, depth: number): SessionFolderTreeNode<TItem> => {
        const rawChildren = childFoldersByParentId.get(folder.id);
        const children = rawChildren
            ? rawChildren.map((child) => buildNode(child, depth + 1))
            : EMPTY_ROOT_NODES as readonly SessionFolderTreeNode<TItem>[];
        const branchHeight = 1 + children.reduce((largest, child) => Math.max(largest, child.branchHeight), 0);
        const node: SessionFolderTreeNode<TItem> = { ...folder, depth, branchHeight, children };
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
