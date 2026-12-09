import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import type { SessionListLayoutChoice } from '@/sync/domains/session/listing/sessionListLayout';

import { buildSessionFolderAssignmentKey } from './assignmentKeys';
import { buildSessionFolderCollapseKey } from './collapseKeys';
import { buildSessionFolderTreeFromFilteredFolders, getSessionFolderLocaleComparator, type SessionFolderTreeNode } from './tree';
import type {
    SessionFolderList,
    SessionFolderListItem,
    SessionFolderWorkspaceRefV1,
} from './types';
import {
    buildNormalizedSessionFolderWorkspaceRefKey,
    buildSessionFolderWorkspaceRefKey,
    resolveDurableWorkspaceRefForSessionListHeader,
} from './workspaceRefs';

export type FolderAwareSessionListIndexResult = Readonly<{
    items: ReadonlyArray<SessionListIndexItem>;
}>;

type ProjectGroup = Readonly<{
    header: Extract<SessionListIndexItem, { type: 'header' }>;
    sessions: ReadonlyArray<Extract<SessionListIndexItem, { type: 'session' }>>;
    workspace: SessionFolderWorkspaceRefV1 | null;
}>;

const JSON_STRING_ESCAPE_RE = /["\\\u0000-\u001f\ud800-\udfff]/;
const EMPTY_FOLDER_ITEMS: readonly SessionFolderListItem[] = Object.freeze([]);

function formatSessionFolderGroupKey(
    serverId: string,
    workspaceKey: string,
    folderId: string | null,
): string {
    if (
        !JSON_STRING_ESCAPE_RE.test(serverId)
        && !JSON_STRING_ESCAPE_RE.test(workspaceKey)
        && (folderId === null || !JSON_STRING_ESCAPE_RE.test(folderId))
    ) {
        return folderId === null
            ? `["folder-group","${serverId}","${workspaceKey}",null]`
            : `["folder-group","${serverId}","${workspaceKey}","${folderId}"]`;
    }
    return JSON.stringify(['folder-group', serverId, workspaceKey, folderId]);
}

function formatLockedFolderGroupKey(serverId: string, folderId: string): string {
    if (!JSON_STRING_ESCAPE_RE.test(serverId) && !JSON_STRING_ESCAPE_RE.test(folderId)) {
        return `["locked-folder","${serverId}","${folderId}"]`;
    }
    return JSON.stringify(['locked-folder', serverId, folderId]);
}

function cloneSessionWithFolder(
    session: Extract<SessionListIndexItem, { type: 'session' }>,
    folderId: string | null,
    folderDepth: number,
    groupKey: string,
    workspace: SessionFolderWorkspaceRefV1,
): Extract<SessionListIndexItem, { type: 'session' }> {
    return {
        ...session,
        groupKey,
        groupKind: 'folder',
        folderId,
        folderDepth,
        workspace,
        variant: 'no-path',
    };
}

export function buildSessionFolderGroupKey(params: Readonly<{
    serverId: string | null | undefined;
    workspace: SessionFolderWorkspaceRefV1;
    folderId: string | null;
}>): string {
    return formatSessionFolderGroupKey(
        String(params.serverId ?? params.workspace.serverId).trim(),
        buildSessionFolderWorkspaceRefKey(params.workspace),
        params.folderId,
    );
}

type PushFolderNodeContext = Readonly<{
    out: SessionListIndexItem[];
    workspace: SessionFolderWorkspaceRefV1;
    workspaceKey: string;
    trimmedServerId: string;
    serverId: string | null | undefined;
    workspaceScopeHint?: Readonly<{ serverId: string; machineId: string; rootPath: string }> | null;
    seedSessionId?: string | null;
    hasCollapsedGroups: boolean;
    collapsedGroupKeys: Readonly<Record<string, boolean>>;
    sessionsByFolderId: ReadonlyMap<string, ReadonlyArray<Extract<SessionListIndexItem, { type: 'session' }>>>;
}>;

function pushFolderNode(node: SessionFolderTreeNode, ctx: PushFolderNodeContext): void {
    const groupKey = formatSessionFolderGroupKey(ctx.trimmedServerId, ctx.workspaceKey, node.id);
    ctx.out.push({
        type: 'header',
        title: node.name,
        headerKind: 'folder',
        groupKey,
        serverId: ctx.serverId ?? undefined,
        workspaceScopeHint: ctx.workspaceScopeHint ?? null,
        seedSessionId: ctx.seedSessionId ?? null,
        folderId: node.id,
        folderDepth: node.depth,
        workspace: ctx.workspace,
        displayState: node.displayState,
    });

    if (ctx.hasCollapsedGroups) {
        const collapseKey = buildSessionFolderCollapseKey({
            serverId: ctx.serverId ?? null,
            workspace: ctx.workspace,
            folderId: node.id,
        });
        if (ctx.collapsedGroupKeys[collapseKey] === true) {
            return;
        }
    }

    for (let i = 0; i < node.children.length; i += 1) {
        pushFolderNode(node.children[i]!, ctx);
    }

    const folderSessions = ctx.sessionsByFolderId.get(node.id);
    if (folderSessions) {
        const sessionDepth = node.depth + 1;
        for (let i = 0; i < folderSessions.length; i += 1) {
            ctx.out.push(cloneSessionWithFolder(folderSessions[i]!, node.id, sessionDepth, groupKey, ctx.workspace));
        }
    }
}

function splitProjectGroups(source: ReadonlyArray<SessionListIndexItem>): ProjectGroup[] {
    const groups: ProjectGroup[] = [];
    let current: {
        header: Extract<SessionListIndexItem, { type: 'header' }>;
        sessions: Array<Extract<SessionListIndexItem, { type: 'session' }>>;
        workspace: SessionFolderWorkspaceRefV1 | null;
    } | null = null;

    const flush = () => {
        if (current) {
            groups.push({
                header: current.header,
                sessions: current.sessions,
                workspace: current.workspace,
            });
        }
        current = null;
    };

    for (const item of source) {
        if (item.type === 'header' && item.headerKind === 'project') {
            flush();
            current = {
                header: item,
                sessions: [],
                workspace: resolveDurableWorkspaceRefForSessionListHeader(item),
            };
            continue;
        }
        if (item.type === 'header') {
            flush();
            groups.push({ header: item, sessions: [], workspace: null });
            continue;
        }
        if (current && item.type === 'session') {
            current.sessions.push(item);
        }
    }
    flush();
    return groups;
}

function hasAnyTruthyValue(record: Readonly<Record<string, unknown>>): boolean {
    for (const key in record) {
        if (record[key]) return true;
    }
    return false;
}

function hasAnyCollapsedEntry(record: Readonly<Record<string, boolean>>): boolean {
    for (const key in record) {
        if (record[key] === true) return true;
    }
    return false;
}

export function applySessionFolderTreeToSessionListIndex(params: Readonly<{
    source: ReadonlyArray<SessionListIndexItem>;
    folders: SessionFolderList;
    assignmentsBySessionKey: Readonly<Record<string, string | null | undefined>>;
    collapsedGroupKeys: Readonly<Record<string, boolean>>;
}>): FolderAwareSessionListIndexResult {
    const out: SessionListIndexItem[] = [];
    const groups = splitProjectGroups(params.source);

    // Pre-index all folders once in O(F) instead of scanning all F folders per group in O(G * F).
    const folderByIdByServer = new Map<string, Map<string, SessionFolderListItem>>();
    const foldersByWorkspaceKey = new Map<string, SessionFolderListItem[]>();
    const unlockedWorkspaceNullByServer = new Map<string, SessionFolderListItem[]>();
    let hasAnyLockedFolders = false;

    const allFolders = params.folders.folders;
    for (let i = 0; i < allFolders.length; i += 1) {
        const folder = allFolders[i]!;
        let serverMap = folderByIdByServer.get(folder.serverId);
        if (!serverMap) {
            serverMap = new Map();
            folderByIdByServer.set(folder.serverId, serverMap);
        }
        serverMap.set(folder.id, folder);

        if (folder.workspace) {
            const workspaceKey = buildNormalizedSessionFolderWorkspaceRefKey(folder.workspace);
            if (workspaceKey !== null) {
                let bucket = foldersByWorkspaceKey.get(workspaceKey);
                if (!bucket) {
                    bucket = [];
                    foldersByWorkspaceKey.set(workspaceKey, bucket);
                }
                bucket.push(folder);
            }
        } else {
            let bucket = unlockedWorkspaceNullByServer.get(folder.serverId);
            if (!bucket) {
                bucket = [];
                unlockedWorkspaceNullByServer.set(folder.serverId, bucket);
            }
            bucket.push(folder);
        }

        if (folder.displayState?.status === 'locked') {
            hasAnyLockedFolders = true;
        }
    }

    const renderedFolderIdsByServer = hasAnyLockedFolders ? new Map<string, Set<string>>() : null;
    const hasAssignments = hasAnyTruthyValue(params.assignmentsBySessionKey);
    const hasCollapsedGroups = hasAnyCollapsedEntry(params.collapsedGroupKeys);

    for (let groupIndex = 0; groupIndex < groups.length; groupIndex += 1) {
        const group = groups[groupIndex]!;
        if (!group.workspace || group.header.headerKind !== 'project') {
            out.push(group.header);
            for (let i = 0; i < group.sessions.length; i += 1) out.push(group.sessions[i]!);
            continue;
        }

        const groupWorkspace = group.workspace;
        const groupServerId = groupWorkspace.serverId;
        const headerServerId = group.header.serverId;
        const sessionCount = group.sessions.length;

        // Compute each session's assignment key once instead of twice.
        let sessionAssignedFolderIds: Array<string | null> | null = null;
        let assignedFolderIds: Set<string> | null = null;
        if (hasAssignments && sessionCount > 0) {
            sessionAssignedFolderIds = new Array<string | null>(sessionCount);
            for (let i = 0; i < sessionCount; i += 1) {
                const session = group.sessions[i]!;
                const folderId = params.assignmentsBySessionKey[
                    buildSessionFolderAssignmentKey(
                        session.serverId ?? headerServerId ?? null,
                        session.sessionId,
                        session.keyParts,
                    )
                ] ?? null;
                sessionAssignedFolderIds[i] = folderId;
                if (folderId) {
                    assignedFolderIds ??= new Set();
                    assignedFolderIds.add(folderId);
                }
            }
        }

        const serverLockedCandidates = groupServerId !== null
            ? unlockedWorkspaceNullByServer.get(groupServerId)
            : undefined;
        if (assignedFolderIds && serverLockedCandidates && groupServerId !== null) {
            const folderById = folderByIdByServer.get(groupServerId);
            if (folderById) {
                const initialIds = [...assignedFolderIds];
                for (let i = 0; i < initialIds.length; i += 1) {
                    const folderId = initialIds[i]!;
                    let parentId = folderById.get(folderId)?.parentId ?? null;
                    let seen: Set<string> | null = null;
                    while (parentId) {
                        if (parentId === folderId || seen?.has(parentId)) break;
                        assignedFolderIds.add(parentId);
                        seen ??= new Set<string>([folderId]);
                        seen.add(parentId);
                        parentId = folderById.get(parentId)?.parentId ?? null;
                    }
                }
            }
        }

        const normalizedGroupWorkspaceKey = buildNormalizedSessionFolderWorkspaceRefKey(groupWorkspace);
        const workspaceMatchedFolders = normalizedGroupWorkspaceKey !== null
            ? foldersByWorkspaceKey.get(normalizedGroupWorkspaceKey)
            : undefined;

        let filteredFolders: readonly SessionFolderListItem[];
        if (serverLockedCandidates && assignedFolderIds) {
            const combined = workspaceMatchedFolders ? workspaceMatchedFolders.slice() : [];
            for (let i = 0; i < serverLockedCandidates.length; i += 1) {
                const candidate = serverLockedCandidates[i]!;
                if (assignedFolderIds.has(candidate.id)) {
                    combined.push(candidate);
                }
            }
            filteredFolders = combined;
        } else {
            filteredFolders = workspaceMatchedFolders ?? EMPTY_FOLDER_ITEMS;
        }

        const tree = buildSessionFolderTreeFromFilteredFolders(filteredFolders);
        const knownFolderIds = tree.nodesById;

        if (renderedFolderIdsByServer && knownFolderIds.size > 0 && groupServerId !== null) {
            let renderedForServer = renderedFolderIdsByServer.get(groupServerId);
            if (!renderedForServer) {
                renderedForServer = new Set();
                renderedFolderIdsByServer.set(groupServerId, renderedForServer);
            }
            for (const folderId of knownFolderIds.keys()) {
                renderedForServer.add(folderId);
            }
        }

        const sessionsByFolderId = new Map<string, Array<Extract<SessionListIndexItem, { type: 'session' }>>>();
        const rootSessions: Array<Extract<SessionListIndexItem, { type: 'session' }>> = [];
        for (let i = 0; i < sessionCount; i += 1) {
            const session = group.sessions[i]!;
            const assignedFolderId = sessionAssignedFolderIds ? sessionAssignedFolderIds[i]! : null;
            if (assignedFolderId && knownFolderIds.has(assignedFolderId)) {
                let bucket = sessionsByFolderId.get(assignedFolderId);
                if (!bucket) {
                    bucket = [];
                    sessionsByFolderId.set(assignedFolderId, bucket);
                }
                bucket.push(session);
            } else {
                rootSessions.push(session);
            }
        }

        out.push(group.header);

        const trimmedServerId = String(headerServerId ?? groupWorkspace.serverId).trim();
        const rawWorkspaceKey = buildSessionFolderWorkspaceRefKey(groupWorkspace);
        const rootGroupKey = formatSessionFolderGroupKey(trimmedServerId, rawWorkspaceKey, null);
        if (tree.rootNodes.length > 0) {
            const pushContext: PushFolderNodeContext = {
                out,
                workspace: groupWorkspace,
                workspaceKey: rawWorkspaceKey,
                trimmedServerId,
                serverId: headerServerId,
                workspaceScopeHint: group.header.workspaceScopeHint,
                seedSessionId: group.header.seedSessionId,
                hasCollapsedGroups,
                collapsedGroupKeys: params.collapsedGroupKeys,
                sessionsByFolderId,
            };
            for (let i = 0; i < tree.rootNodes.length; i += 1) {
                pushFolderNode(tree.rootNodes[i]!, pushContext);
            }
        }
        for (let i = 0; i < rootSessions.length; i += 1) {
            out.push(cloneSessionWithFolder(rootSessions[i]!, null, 0, rootGroupKey, groupWorkspace));
        }
    }

    if (!hasAnyLockedFolders) {
        return { items: out };
    }

    const remainingLockedFolders: SessionFolderListItem[] = [];
    for (let i = 0; i < allFolders.length; i += 1) {
        const folder = allFolders[i]!;
        if (
            folder.displayState?.status === 'locked'
            && !renderedFolderIdsByServer!.get(folder.serverId)?.has(folder.id)
        ) {
            remainingLockedFolders.push(folder);
        }
    }
    if (remainingLockedFolders.length === 0) {
        return { items: out };
    }

    const compareLocale = getSessionFolderLocaleComparator();
    remainingLockedFolders.sort((left, right) => {
        const leftSort = left.sortKey ?? '';
        const rightSort = right.sortKey ?? '';
        if (leftSort !== rightSort) return compareLocale(leftSort, rightSort);
        return left.id === right.id ? 0 : compareLocale(left.id, right.id);
    });

    const remainingByServer = new Map<string, Set<string>>();
    for (let i = 0; i < remainingLockedFolders.length; i += 1) {
        const folder = remainingLockedFolders[i]!;
        let serverSet = remainingByServer.get(folder.serverId);
        if (!serverSet) {
            serverSet = new Set();
            remainingByServer.set(folder.serverId, serverSet);
        }
        serverSet.add(folder.id);
    }

    const rootLockedFolders: SessionFolderListItem[] = [];
    const childrenByParentByServer = new Map<string, Map<string, SessionFolderListItem[]>>();
    for (let i = 0; i < remainingLockedFolders.length; i += 1) {
        const folder = remainingLockedFolders[i]!;
        if (folder.parentId && remainingByServer.get(folder.serverId)?.has(folder.parentId)) {
            let serverChildren = childrenByParentByServer.get(folder.serverId);
            if (!serverChildren) {
                serverChildren = new Map();
                childrenByParentByServer.set(folder.serverId, serverChildren);
            }
            let siblings = serverChildren.get(folder.parentId);
            if (!siblings) {
                siblings = [];
                serverChildren.set(folder.parentId, siblings);
            }
            siblings.push(folder);
        } else {
            rootLockedFolders.push(folder);
        }
    }

    const visitedByServer = new Map<string, Set<string>>();
    const appendLockedFolder = (folder: SessionFolderListItem, depth: number) => {
        let serverVisited = visitedByServer.get(folder.serverId);
        if (!serverVisited) {
            serverVisited = new Set();
            visitedByServer.set(folder.serverId, serverVisited);
        }
        if (serverVisited.has(folder.id)) return;
        serverVisited.add(folder.id);
        out.push({
            type: 'header',
            title: '',
            headerKind: 'folder',
            groupKey: formatLockedFolderGroupKey(folder.serverId, folder.id),
            serverId: folder.serverId,
            folderId: folder.id,
            folderDepth: depth,
            displayState: folder.displayState,
        });
        const children = childrenByParentByServer.get(folder.serverId)?.get(folder.id);
        if (children) {
            for (let i = 0; i < children.length; i += 1) {
                appendLockedFolder(children[i]!, depth + 1);
            }
        }
    };
    for (let i = 0; i < rootLockedFolders.length; i += 1) {
        appendLockedFolder(rootLockedFolders[i]!, 0);
    }
    for (let i = 0; i < remainingLockedFolders.length; i += 1) {
        appendLockedFolder(remainingLockedFolders[i]!, 0);
    }

    return { items: out };
}

/** Applies organization and folder-tree presentation without narrowing membership. */
export function resolveFolderAwareSessionListSourceForLayout(params: Readonly<{
    source: ReadonlyArray<SessionListIndexItem>;
    layoutChoice: SessionListLayoutChoice;
    foldersFeatureEnabled: boolean;
    folderViewModeV1: unknown;
    folders: SessionFolderList;
    assignmentsBySessionKey: Readonly<Record<string, string | null | undefined>>;
    collapsedGroupKeys: Readonly<Record<string, boolean>>;
}>): FolderAwareSessionListIndexResult {
    if (!params.foldersFeatureEnabled) return { items: params.source };
    const hasAssignments = hasAnyTruthyValue(params.assignmentsBySessionKey);
    let changed = false;
    const annotated = new Array<SessionListIndexItem>(params.source.length);
    for (let i = 0; i < params.source.length; i += 1) {
        const item = params.source[i]!;
        if (item.type !== 'session') {
            annotated[i] = item;
            continue;
        }
        const folderId = hasAssignments
            ? (params.assignmentsBySessionKey[buildSessionFolderAssignmentKey(item.serverId, item.sessionId, item.keyParts)] ?? null)
            : null;
        if (item.folderId === folderId) {
            annotated[i] = item;
        } else {
            annotated[i] = { ...item, folderId };
            changed = true;
        }
    }
    const source = changed ? annotated : params.source;
    if (params.folderViewModeV1 !== 'tree') return { items: source };
    if (params.layoutChoice === 'recent_activity') return { items: source };
    return applySessionFolderTreeToSessionListIndex({
        source,
        folders: params.folders,
        assignmentsBySessionKey: params.assignmentsBySessionKey,
        collapsedGroupKeys: params.collapsedGroupKeys,
    });
}
