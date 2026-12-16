import { createSessionFolderSiblingIdentityV1 } from '@happier-dev/protocol/sessions/organization/folders';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { workspaceRefResolutionContextV1 } from '@/sync/domains/workspaces/workspaceRefs';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import type { SessionListLayoutChoice } from '@/sync/domains/session/listing/sessionListLayout';

import {
    buildSessionSectionGroupKey,
    isSessionSectionGroupKey,
    readSessionProjectFolderGroupScope,
    readSessionSectionGroupAddress,
} from '../organization/sections';
import { buildSessionFolderAssignmentKey } from './assignmentKeys';
import { buildSessionFolderCollapseKey } from './collapseKeys';
import { buildSessionFolderTreeFromFilteredFolders, type SessionFolderTreeNode } from './tree';
import type {
    SessionFolderList,
    SessionFolderListItem,
    SessionFolderWorkspaceRefV1,
} from './types';
import {
    buildSessionFolderWorkspaceRefKey,
    resolveDurableWorkspaceRefForSessionListHeader,
} from './workspaceRefs';

export type FolderAwareSessionListIndexResult = Readonly<{
    items: ReadonlyArray<SessionListIndexItem>;
}>;

export type SessionListFolderTreeProjection = FolderAwareSessionListIndexResult & Readonly<{
    foldersByHome: ReadonlyMap<string, ReadonlyMap<string, SessionFolderListItem>>;
    assignmentsBySessionKey: Readonly<Record<string, string | null | undefined>>;
}>;

type QualifiedFolder = Readonly<{ serverId: string; folderId: string }>;

export type SessionFolderPathSegment = Readonly<{ address: QualifiedFolder; title: string }>;

export type SessionListFolderPlacement = Readonly<{
    assignedFolder: QualifiedFolder | null;
    effectiveGroup: Readonly<{ kind: 'section' | 'project'; serverId: string; key: string }> | null;
    path: readonly SessionFolderPathSegment[];
    withLead: boolean;
}>;

/** Root-to-folder path from the same lookup used for list placement, even for collapsed groups. */
export function readSessionFolderPath(
    projection: Pick<SessionListFolderTreeProjection, 'foldersByHome'>,
    address: QualifiedFolder,
): readonly SessionFolderPathSegment[] {
    const folders = projection.foldersByHome.get(address.serverId);
    const path: SessionFolderPathSegment[] = [];
    const visited = new Set<string>();
    let folder = folders?.get(address.folderId);
    while (folder && !visited.has(folder.id)) {
        visited.add(folder.id);
        path.push({ address: { serverId: address.serverId, folderId: folder.id }, title: folder.name });
        folder = folder.parentId ? folders?.get(folder.parentId) : undefined;
    }
    return path.reverse();
}

/** Read the row after report nesting. Nesting moves its group while preserving its own folder id. */
export function readSessionListFolderPlacement(
    projection: Pick<SessionListFolderTreeProjection, 'foldersByHome' | 'assignmentsBySessionKey'>,
    item: Extract<SessionListIndexItem, { type: 'session' | 'workflow_run' }>,
    admittedManagerId?: string | null,
): SessionListFolderPlacement {
    const { serverId } = item;
    const assignedFolder = serverId && item.folderId ? { serverId, folderId: item.folderId } : null;
    // The row's admitted manager identity outlives membership in this particular window.
    const leadFolderId = !item.reportsParentNodeId && serverId && admittedManagerId
        ? projection.assignmentsBySessionKey[buildSessionFolderAssignmentKey(serverId, admittedManagerId)] : null;
    const leadFolder = leadFolderId && serverId ? projection.foldersByHome.get(serverId)?.get(leadFolderId) : undefined;
    const withLead = (item.type === 'session' && item.reportsParentContext !== undefined) || Boolean(leadFolder);
    const groupKey = leadFolder ? (leadFolder.workspace
        ? formatSessionFolderGroupKey(leadFolder.serverId, buildSessionFolderWorkspaceRefKey(leadFolder.workspace), leadFolder.id)
        : buildSessionSectionGroupKey({ serverId: leadFolder.serverId, sectionId: leadFolder.id }))
        : item.groupKind === 'folder' ? item.groupKey : undefined;
    if (!groupKey) return { assignedFolder, effectiveGroup: null,
        path: item.type === 'workflow_run' && assignedFolder ? readSessionFolderPath(projection, assignedFolder) : [], withLead };

    if (isSessionSectionGroupKey(groupKey)) {
        const section = readSessionSectionGroupAddress(groupKey);
        const path = section ? readSessionFolderPath(projection, { serverId: section.serverId, folderId: section.sectionId }) : [];
        const root = path[0]?.address;
        const effectiveGroup = root ? {
            kind: 'section' as const,
            serverId: root.serverId,
            key: buildSessionSectionGroupKey({ serverId: root.serverId, sectionId: root.folderId }),
        } : null;
        return { assignedFolder, effectiveGroup, path, withLead };
    }

    const project = readSessionProjectFolderGroupScope(groupKey);
    if (!project) return { assignedFolder, effectiveGroup: null, path: [], withLead };
    const path = project.folderId
        ? readSessionFolderPath(projection, { serverId: project.serverId, folderId: project.folderId })
        : [];
    return {
        assignedFolder,
        effectiveGroup: { kind: 'project', serverId: project.serverId,
            key: formatSessionFolderGroupKey(project.serverId, project.workspaceKey, null) },
        path,
        withLead,
    };
}

type ProjectGroup = Readonly<{
    header: Extract<SessionListIndexItem, { type: 'header' }> | null;
    rows: ReadonlyArray<Exclude<SessionListIndexItem, { type: 'header' }>>;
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

function cloneSessionWithFolder(
    session: Extract<SessionListIndexItem, { type: 'session' }>,
    folderId: string | null,
    folderDepth: number,
    groupKey: string,
    workspace: SessionFolderWorkspaceRefV1 | null,
    projectGroupKey: string | undefined,
): Extract<SessionListIndexItem, { type: 'session' }> {
    return {
        ...session,
        groupKey,
        groupKind: 'folder',
        folderProjectGroupKey: projectGroupKey,
        folderId,
        folderDepth,
        ...(workspace ? { workspace: session.workspace ?? workspace, variant: 'no-path' as const } : {}),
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
    workspace: SessionFolderWorkspaceRefV1 | null;
    workspaceKey: string;
    trimmedServerId: string;
    serverId: string | null | undefined;
    workspaceScopeHint?: Readonly<{ serverId: string; machineId: string; rootPath: string }> | null;
    projectKey?: Extract<SessionListIndexItem, { type: 'header' }>['projectKey'];
    /** The Project group this tree stands in; a Section's tree stands in none. */
    projectGroupKey?: string;
    seedSessionId?: string | null;
    hasCollapsedGroups: boolean;
    collapsedGroupKeys: Readonly<Record<string, boolean>>;
    sessionsByFolderId: ReadonlyMap<string, ReadonlyArray<Extract<SessionListIndexItem, { type: 'session' }>>>;
}>;

function pushFolderNode(node: SessionFolderTreeNode, ctx: PushFolderNodeContext): void {
    const groupKey = ctx.workspace
        ? formatSessionFolderGroupKey(ctx.trimmedServerId, ctx.workspaceKey, node.id)
        : buildSessionSectionGroupKey({ serverId: ctx.trimmedServerId, sectionId: node.id });
    ctx.out.push({
        type: 'header',
        title: node.name,
        headerKind: 'folder',
        groupKey,
        serverId: ctx.serverId ?? undefined,
        workspaceScopeHint: ctx.workspaceScopeHint ?? null,
        seedSessionId: ctx.seedSessionId ?? null,
        projectKey: ctx.projectKey,
        folderId: node.id,
        folderDepth: node.depth,
        folderBranchHeight: node.branchHeight,
        folderWorkspace: node.workspace,
        ...(ctx.workspace ? { workspace: ctx.workspace } : {}),
        displayState: node.displayState,
    });

    if (ctx.hasCollapsedGroups) {
        const collapseKey = ctx.workspace
            ? buildSessionFolderCollapseKey({ serverId: ctx.serverId ?? null, workspace: ctx.workspace, folderId: node.id })
            : groupKey;
        if (ctx.collapsedGroupKeys[collapseKey] === true) return;
    }

    for (let i = 0; i < node.children.length; i += 1) {
        pushFolderNode(node.children[i]!, ctx);
    }

    const folderSessions = ctx.sessionsByFolderId.get(node.id);
    if (folderSessions) {
        const sessionDepth = node.depth + 1;
        for (let i = 0; i < folderSessions.length; i += 1) {
            ctx.out.push(cloneSessionWithFolder(folderSessions[i]!, node.id, sessionDepth, groupKey, ctx.workspace, ctx.projectGroupKey));
        }
    }
}

function splitProjectGroups(source: ReadonlyArray<SessionListIndexItem>): ProjectGroup[] {
    const groups: ProjectGroup[] = [];
    let current: {
        header: Extract<SessionListIndexItem, { type: 'header' }> | null;
        rows: Array<Exclude<SessionListIndexItem, { type: 'header' }>>;
        workspace: SessionFolderWorkspaceRefV1 | null;
    } | null = null;

    const flush = () => {
        if (current) {
            groups.push({
                header: current.header,
                rows: current.rows,
                workspace: current.workspace,
            });
        }
        current = null;
    };

    for (const item of source) {
        if (item.type === 'header') {
            flush();
            current = {
                header: item,
                rows: [],
                workspace: item.headerKind === 'project' ? resolveDurableWorkspaceRefForSessionListHeader(item) : null,
            };
        } else {
            current ??= { header: null, rows: [], workspace: null };
            current.rows.push(item);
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
    workspaceRefs?: readonly WorkspaceRefV1[];
    assignmentsBySessionKey: Readonly<Record<string, string | null | undefined>>;
    collapsedGroupKeys: Readonly<Record<string, boolean>>;
}>): SessionListFolderTreeProjection {
    const out: SessionListIndexItem[] = [];

    // Pre-index all folders once in O(F) instead of scanning all F folders per group in O(G * F).
    const folderByIdByServer = new Map<string, Map<string, SessionFolderListItem>>();
    const projectFolders: SessionFolderListItem[] = [];
    const unlockedWorkspaceNullByServer = new Map<string, SessionFolderListItem[]>();
    const sectionMembersByServer = new Map<string, Map<string, Extract<SessionListIndexItem, { type: 'session' }>[]>>();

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
            projectFolders.push(folder);
        } else {
            let bucket = unlockedWorkspaceNullByServer.get(folder.serverId);
            if (!bucket) {
                bucket = [];
                unlockedWorkspaceNullByServer.set(folder.serverId, bucket);
            }
            bucket.push(folder);
        }

    }

    const hasCollapsedGroups = hasAnyCollapsedEntry(params.collapsedGroupKeys);
    const unfiled: SessionListIndexItem[] = [];
    for (const item of params.source) {
        if (item.type !== 'session') {
            unfiled.push(item);
            continue;
        }
        const serverId = item.serverId;
        const folderId = params.assignmentsBySessionKey[buildSessionFolderAssignmentKey(
            serverId, item.sessionId, item.keyParts,
        )] ?? null;
        const folder = serverId && folderId ? folderByIdByServer.get(serverId)?.get(folderId) : undefined;
        if (!serverId || !folder || folder.workspace) {
            unfiled.push((item.folderId ?? null) === folderId ? item : { ...item, folderId });
            continue;
        }
        let byFolder = sectionMembersByServer.get(serverId);
        if (!byFolder) {
            byFolder = new Map();
            sectionMembersByServer.set(serverId, byFolder);
        }
        const members = byFolder.get(folder.id);
        if (members) members.push(item);
        else byFolder.set(folder.id, [item]);
    }
    for (const [serverId, folders] of unlockedWorkspaceNullByServer) {
        const tree = buildSessionFolderTreeFromFilteredFolders(folders);
        const context: PushFolderNodeContext = {
            out, workspace: null, workspaceKey: '', trimmedServerId: serverId, serverId,
            hasCollapsedGroups, collapsedGroupKeys: params.collapsedGroupKeys,
            sessionsByFolderId: sectionMembersByServer.get(serverId) ?? new Map(),
        };
        for (const node of tree.rootNodes) pushFolderNode(node, context);
    }
    const groups = splitProjectGroups(unfiled);
    const observedCheckouts = groups.flatMap(({ header, workspace }) => header?.headerKind === 'project' && header.projectKey
        ? [{ workspace, project: header.projectKey }] : []);
    const siblingIdentity = createSessionFolderSiblingIdentityV1(params.workspaceRefs, workspaceRefResolutionContextV1(), observedCheckouts);
    const foldersByWorkspaceKey = new Map<string, SessionFolderListItem[]>();
    for (const folder of projectFolders) {
        const key = siblingIdentity(folder.serverId, null, folder.workspace);
        const bucket = foldersByWorkspaceKey.get(key);
        if (bucket) bucket.push(folder);
        else foldersByWorkspaceKey.set(key, [folder]);
    }

    for (let groupIndex = 0; groupIndex < groups.length; groupIndex += 1) {
        const group = groups[groupIndex]!;
        if (!group.workspace || group.header?.headerKind !== 'project') {
            if (group.header) out.push(group.header);
            out.push(...group.rows);
            continue;
        }

        const groupWorkspace = group.workspace;
        const groupServerId = groupWorkspace.serverId;
        const headerServerId = group.header.serverId;
        const workspaceKey = siblingIdentity(headerServerId ?? groupServerId, null, group.header.projectKey ?? groupWorkspace);
        const tree = buildSessionFolderTreeFromFilteredFolders(foldersByWorkspaceKey.get(workspaceKey) ?? EMPTY_FOLDER_ITEMS);
        const knownFolderIds = tree.nodesById;

        const sessionsByFolderId = new Map<string, Array<Extract<SessionListIndexItem, { type: 'session' }>>>();
        const rootRows: Array<Exclude<SessionListIndexItem, { type: 'header' }>> = [];
        for (const session of group.rows) {
            if (session.type !== 'session') {
                rootRows.push(session);
                continue;
            }
            const assignedFolderId = session.folderId;
            if (assignedFolderId && knownFolderIds.has(assignedFolderId)) {
                let bucket = sessionsByFolderId.get(assignedFolderId);
                if (!bucket) {
                    bucket = [];
                    sessionsByFolderId.set(assignedFolderId, bucket);
                }
                bucket.push(session);
            } else {
                rootRows.push(session);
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
                projectKey: group.header.projectKey,
                projectGroupKey: group.header.groupKey,
                seedSessionId: group.header.seedSessionId,
                hasCollapsedGroups,
                collapsedGroupKeys: params.collapsedGroupKeys,
                sessionsByFolderId,
            };
            for (let i = 0; i < tree.rootNodes.length; i += 1) {
                pushFolderNode(tree.rootNodes[i]!, pushContext);
            }
        }
        for (const item of rootRows) {
            out.push(item.type === 'session' ? cloneSessionWithFolder(item, item.folderId ?? null, 0, rootGroupKey, groupWorkspace, group.header.groupKey) : item);
        }
    }

    return { items: out, foldersByHome: folderByIdByServer, assignmentsBySessionKey: params.assignmentsBySessionKey };
}

/** Applies organization and folder-tree presentation without narrowing membership. */
export function resolveFolderAwareSessionListSourceForLayout(params: Readonly<{
    source: ReadonlyArray<SessionListIndexItem>;
    layoutChoice: SessionListLayoutChoice;
    foldersFeatureEnabled: boolean;
    folderViewModeV1: unknown;
    folders: SessionFolderList;
    workspaceRefs?: readonly WorkspaceRefV1[];
    assignmentsBySessionKey: Readonly<Record<string, string | null | undefined>>;
    collapsedGroupKeys: Readonly<Record<string, boolean>>;
}>): FolderAwareSessionListIndexResult {
    if (!params.foldersFeatureEnabled) return { items: params.source };
    if (params.folderViewModeV1 === 'tree' && params.layoutChoice !== 'recent_activity') {
        return applySessionFolderTreeToSessionListIndex(params);
    }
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
    return { items: changed ? annotated : params.source };
}
