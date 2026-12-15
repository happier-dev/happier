import * as React from 'react';
import { readSessionManagerSessionIdV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';

import type { SessionListProjectHeaderViewModelState } from '@/components/sessions/shell/sessionListProjectHeaderViewModels';
import { buildSessionListIndexNodeId, isSessionListShortcutOccurrence, type SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { readSessionFolderPath, readSessionListFolderPlacement, type SessionListFolderPlacement, type SessionListFolderTreeProjection } from '@/sync/domains/session/folders/sessionListFolders';
import { retainKeyedRows, retainIfEqual } from '@/sync/domains/state/structuralSharing';
import { readSessionListProjectDisplay } from '@/sync/domains/workspaces/projectGroupDisplay';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';

export type SessionsLibraryRow = Readonly<{
    key: string;
    parentKey: string | null;
    groupKey: string;
    projectTitle: string | null;
    item: Extract<SessionListIndexItem, { type: 'session' | 'workflow_run' | 'header' }>;
    session: SessionListRenderableSession | null;
    folder: SessionListFolderPlacement | null;
}>;

type SessionsLibraryGroup = Readonly<{ key: string; title: string }>;
type SessionsLibraryProjectHeaders = Pick<SessionListProjectHeaderViewModelState, 'projectHeaderViewModelByGroupKey' | 'projectDisplayByKey'>;
type SessionsLibraryProjection = Readonly<{
    rows: readonly SessionsLibraryRow[];
    rowsByKey: ReadonlyMap<string, SessionsLibraryRow>;
    groups: readonly SessionsLibraryGroup[];
    folderBranches: ReadonlyMap<string, SessionsLibraryRow>;
}>;

/** Consume the pane's canonical preorder. A matching descendant keeps its admitted ancestors. */
export function projectSessionsLibraryRows(
    items: readonly SessionListIndexItem[],
    readSession: (serverId: string, sessionId: string) => SessionListRenderableSession | null,
    activeOnly: boolean,
    { projectHeaderViewModelByGroupKey, projectDisplayByKey }: SessionsLibraryProjectHeaders,
    folderProjection?: Pick<SessionListFolderTreeProjection, 'foldersByHome' | 'assignmentsBySessionKey'>,
    grouped = false,
    narrowed = false,
    previous?: SessionsLibraryProjection,
): SessionsLibraryProjection {
    const rows: SessionsLibraryRow[] = [];
    const rowsByKey = new Map<string, SessionsLibraryRow>();
    const rowFor = (
        key: string,
        parentKey: string | null,
        groupKey: string,
        projectTitle: string | null,
        item: SessionsLibraryRow['item'],
        session: SessionsLibraryRow['session'],
        folder: SessionsLibraryRow['folder'],
    ): SessionsLibraryRow => {
        const last = previous?.rowsByKey.get(key);
        folder = retainIfEqual(last?.folder, folder);
        const row = last?.item === item && last.session === session && last.groupKey === groupKey
            && last.parentKey === parentKey && last.projectTitle === projectTitle && last.folder === folder
            ? last : { key, parentKey, groupKey, projectTitle, item, session, folder };
        rowsByKey.set(key, row);
        return row;
    };
    const finish = (visible: readonly SessionsLibraryRow[]): SessionsLibraryProjection => {
        const sharedGroups = retainKeyedRows(previous?.groups, [...groups.values()], group => group.key);
        const sharedRows = previous?.rows.length === visible.length && visible.every((row, index) => previous.rows[index] === row)
            ? previous.rows : visible;
        const headers = visible.filter(row => row.item.type === 'header');
        const lastFolders = previous?.folderBranches;
        const folderBranches = lastFolders?.size === headers.length && headers.every(row => lastFolders.get(row.key) === row)
            ? lastFolders : new Map(headers.map(row => [row.key, row] as const));
        return { rows: sharedRows, rowsByKey: sharedRows === previous?.rows ? previous.rowsByKey : rowsByKey, groups: sharedGroups, folderBranches };
    };
    const groups = new Map<string, { key: string; title: string }>();
    const foldersByHome = new Map<string, Map<string, SessionsLibraryRow>>();
    let groupKey = '';
    let projectTitle: string | null = null;
    // The row's own Project, as the column rows name it: the enclosing heading may be a Section or a folder.
    const ownProjectTitle = (item: SessionsLibraryRow['item']) => item.type === 'session'
        ? readSessionListProjectDisplay(item, projectDisplayByKey)?.title ?? undefined : undefined;
    for (const item of items) {
        if (item.type === 'header') {
            // Section headers have no workspace. Project folders stay inside their Project group.
            if (item.headerKind === 'folder' && (item.workspace || item.folderDepth !== 0)) {
                if (!grouped || !folderProjection || !item.serverId || !item.folderId) continue;
                const key = buildSessionListIndexNodeId(item);
                const address = { serverId: item.serverId, folderId: item.folderId };
                const containers = foldersByHome.get(item.serverId) ?? new Map<string, SessionsLibraryRow>();
                const parent = readSessionFolderPath(folderProjection, address).at(-2);
                const row = rowFor(key, parent ? containers.get(parent.address.folderId)?.key ?? null : null,
                    groupKey, projectTitle, item, null, null);
                rows.push(row);
                containers.set(item.folderId, row);
                foldersByHome.set(item.serverId, containers);
                continue;
            }
            groupKey = item.groupKey ?? buildSessionListIndexNodeId(item);
            projectTitle = item.headerKind === 'project'
                ? projectHeaderViewModelByGroupKey.get(groupKey)?.displayTitle ?? item.title
                : null;
            groups.set(groupKey, { key: groupKey, title: projectTitle ?? item.title });
            continue;
        }
        if ((item.type !== 'session' && item.type !== 'workflow_run') || isSessionListShortcutOccurrence(item)) continue;
        const session = item.type === 'session' && item.serverId ? readSession(item.serverId, item.sessionId) : null;
        const folder = folderProjection
            ? readSessionListFolderPlacement(folderProjection, item, readSessionManagerSessionIdV1(session)) : null;
        rows.push(rowFor(buildSessionListIndexNodeId(item), item.reportsParentNodeId ?? null,
            groupKey, ownProjectTitle(item) ?? projectTitle, item, session, folder));
    }
    if (grouped) {
        for (const [index, row] of rows.entries()) {
            if (row.parentKey) continue;
            const address = row.folder?.path.at(-1)?.address;
            if (!address) continue;
            const parent = foldersByHome.get(address.serverId)?.get(address.folderId);
            const effectiveGroup = row.folder?.effectiveGroup;
            if (parent) {
                rows[index] = rowFor(row.key, parent.key, parent.groupKey, ownProjectTitle(row.item) ?? parent.projectTitle, row.item, row.session, row.folder);
            } else if (effectiveGroup?.kind === 'section' && groups.has(effectiveGroup.key)) {
                rows[index] = rowFor(row.key, null, effectiveGroup.key, ownProjectTitle(row.item) ?? null, row.item, row.session, row.folder);
            }
        }
    }
    if (!activeOnly && !narrowed) return finish(rows);
    const kept = new Set<string>();
    for (const row of rows) {
        if (activeOnly ? row.session?.active !== true && !(row.item.type === 'workflow_run' && row.item.section === 'active')
            : row.item.type === 'header') continue;
        let key: string | null | undefined = row.key;
        while (key && !kept.has(key)) {
            kept.add(key);
            key = rowsByKey.get(key)?.parentKey;
        }
    }
    for (const key of rowsByKey.keys()) if (!kept.has(key)) rowsByKey.delete(key);
    return finish(rows.filter(row => kept.has(row.key)));
}

export function useSessionsLibraryRows(
    items: readonly SessionListIndexItem[],
    readSession: (serverId: string, sessionId: string) => SessionListRenderableSession | null,
    activeOnly: boolean,
    projectHeaders: SessionsLibraryProjectHeaders,
    folderProjection?: Pick<SessionListFolderTreeProjection, 'foldersByHome' | 'assignmentsBySessionKey'>,
    grouped = false,
    narrowed = false,
) {
    const previous = React.useRef<SessionsLibraryProjection | undefined>(undefined);
    const projection = React.useMemo(() => projectSessionsLibraryRows(
        items, readSession, activeOnly, projectHeaders, folderProjection, grouped, narrowed, previous.current,
    ), [items, readSession, activeOnly, projectHeaders, folderProjection, grouped, narrowed]);
    React.useLayoutEffect(() => { previous.current = projection; }, [projection]);
    return projection;
}
