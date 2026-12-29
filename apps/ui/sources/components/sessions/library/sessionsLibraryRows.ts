import * as React from 'react';
import { readSessionManagerSessionIdV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';

import type { SessionListProjectHeaderViewModelState } from '@/components/sessions/shell/sessionListProjectHeaderViewModels';
import { useSessionListSurfaceDataActiveSignal } from '@/components/sessions/shell/surface/sessionListSurfaceDataActive';
import { useSessionListRowViewModelInput } from '@/components/sessions/shell/row/useSessionListRowViewModelInput';
import { resolveSessionListTreeLevel } from '@/components/sessions/shell/sessionListTreeLevel';
import { buildSessionListIndexNodeId, isSessionListShortcutOccurrence, type SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { readSessionFolderPath, readSessionListFolderPlacement, type SessionListFolderPlacement, type SessionListFolderTreeProjection } from '@/sync/domains/session/folders/sessionListFolders';
import { retainKeyedRows, retainIfEqual } from '@/sync/domains/state/structuralSharing';
import { readSessionListProjectDisplay } from '@/sync/domains/workspaces/projectGroupDisplay';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { readSessionListMeaningfulActivityAt } from '@/sync/domains/session/listing/sessionListOrderingRules';
import { readSessionListRowForServerId, type SessionListRowStateByServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { useSessionListRowsByServerId, type SessionListRowChanges } from '@/sync/store/hooks';

export type SessionsLibraryRow = Readonly<{
    key: string;
    parentKey: string | null;
    groupKey: string;
    projectTitle: string | null;
    item: Extract<SessionListIndexItem, { type: 'session' | 'workflow_run' | 'header' }>;
    /** The structural row carries the inputs needed before live table cells mount. */
    session: SessionListRenderableSession | null;
    sortActivityAt: number;
    folder: SessionListFolderPlacement | null;
    /** The row's visual tree step in its group. */
    treeLevel: number;
}>;

type SessionsLibraryGroup = Readonly<{ key: string; title: string; count: number }>;
type ReadRunUpdatedAt = (item: Extract<SessionListIndexItem, { type: 'workflow_run' }>) => number | undefined;
type SessionsLibraryProjectHeaders = Pick<SessionListProjectHeaderViewModelState, 'projectHeaderViewModelByGroupKey' | 'projectDisplayByKey'>;
type SessionsLibraryProjection = Readonly<{
    rows: readonly SessionsLibraryRow[];
    rowsByKey: ReadonlyMap<string, SessionsLibraryRow>;
    parentKeysByRow: ReadonlyMap<string, string | null>;
    groups: readonly SessionsLibraryGroup[];
    hasFolderRows: boolean;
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
    readRunUpdatedAt?: ReadRunUpdatedAt,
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
        sortActivityAt: number,
        treeLevel = 0,
    ): SessionsLibraryRow => {
        const last = previous?.rowsByKey.get(key);
        folder = retainIfEqual(last?.folder, folder);
        const row = last?.item === item && last.sortActivityAt === sortActivityAt && last.groupKey === groupKey
            && last.parentKey === parentKey && last.projectTitle === projectTitle && last.folder === folder
            && last.treeLevel === treeLevel && sameLibraryColumnInputs(last.session, session)
            ? last : { key, parentKey, groupKey, projectTitle, item, session, sortActivityAt, folder, treeLevel };
        rowsByKey.set(key, row);
        return row;
    };
    const finish = (visible: readonly SessionsLibraryRow[]): SessionsLibraryProjection => {
        for (const row of visible) {
            if (row.item.type !== 'session') continue;
            const group = groups.get(row.groupKey);
            if (group) group.count += 1;
        }
        const sharedGroups = retainKeyedRows(previous?.groups, [...groups.values()], group => group.key);
        const sharedRows = previous?.rows.length === visible.length && visible.every((row, index) => previous.rows[index] === row)
            ? previous.rows : visible;
        const previousParents = previous?.parentKeysByRow;
        const parentKeysByRow = previousParents && (sharedRows === previous?.rows
            || (previousParents.size === visible.length && visible.every(row => previousParents.get(row.key) === row.parentKey)))
            ? previousParents
            : new Map(visible.map(row => [row.key, row.parentKey]));
        return { rows: sharedRows, rowsByKey: sharedRows === previous?.rows ? previous.rowsByKey : rowsByKey,
            parentKeysByRow, groups: sharedGroups, hasFolderRows: visible.some(row => row.item.type === 'header') };
    };
    const groups = new Map<string, { key: string; title: string; count: number }>();
    const foldersByHome = new Map<string, Map<string, SessionsLibraryRow>>();
    let groupKey = '';
    let projectTitle: string | null = null;
    // The row's own Project, as the column rows name it: the enclosing heading may be a Section or a folder.
    const projectTitleForRow = (item: SessionsLibraryRow['item'], groupTitle: string | null) => item.type === 'session'
        ? readSessionListProjectDisplay(item, projectDisplayByKey)?.title ?? null : groupTitle;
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
                    groupKey, projectTitle, item, null, null, 0);
                rows.push(row);
                containers.set(item.folderId, row);
                foldersByHome.set(item.serverId, containers);
                continue;
            }
            groupKey = item.groupKey ?? buildSessionListIndexNodeId(item);
            projectTitle = item.headerKind === 'project'
                ? projectHeaderViewModelByGroupKey.get(groupKey)?.displayTitle ?? item.title
                : null;
            groups.set(groupKey, { key: groupKey, title: projectTitle ?? item.title, count: 0 });
            continue;
        }
        if ((item.type !== 'session' && item.type !== 'workflow_run') || isSessionListShortcutOccurrence(item)) continue;
        const session = item.type === 'session' && item.serverId ? readSession(item.serverId, item.sessionId) : null;
        const folder = folderProjection
            ? readSessionListFolderPlacement(folderProjection, item, readSessionManagerSessionIdV1(session)) : null;
        const sortActivityAt = item.type === 'workflow_run'
            ? readRunUpdatedAt?.(item) ?? 0 : readSessionListMeaningfulActivityAt(session);
        rows.push(rowFor(buildSessionListIndexNodeId(item), item.reportsParentNodeId ?? null,
            groupKey, projectTitleForRow(item, projectTitle), item, session, folder, sortActivityAt));
    }
    // A row whose folder heading this view does not draw stands on its Section's edge.
    const onSectionEdge = new Set<string>();
    if (grouped) {
        for (const [index, row] of rows.entries()) {
            if (row.parentKey) continue;
            const address = row.folder?.path.at(-1)?.address;
            if (!address) continue;
            const parent = foldersByHome.get(address.serverId)?.get(address.folderId);
            const effectiveGroup = row.folder?.effectiveGroup;
            if (parent) {
                rows[index] = rowFor(row.key, parent.key, parent.groupKey, projectTitleForRow(row.item, parent.projectTitle),
                    row.item, row.session, row.folder, row.sortActivityAt);
            } else if (effectiveGroup?.kind === 'section' && groups.has(effectiveGroup.key)) {
                rows[index] = rowFor(row.key, null, effectiveGroup.key, projectTitleForRow(row.item, null),
                    row.item, row.session, row.folder, row.sortActivityAt);
                onSectionEdge.add(row.key);
            }
        }
    }
    // Grouped, the shared tree-level owner places each top row: a Section's own rows on its edge, its first folder one
    // step in, a Project group's rows one step. A row under a heading or its lead stands one step past it.
    const levels = new Map<string, number>();
    const levelOf = (row: SessionsLibraryRow): number => {
        const known = levels.get(row.key);
        if (known !== undefined) return known;
        const parent = row.parentKey === null ? undefined : rowsByKey.get(row.parentKey);
        const level = parent !== undefined ? levelOf(parent) + 1
            : !grouped || onSectionEdge.has(row.key) ? 0 : resolveSessionListTreeLevel(row.item);
        levels.set(row.key, level);
        return level;
    };
    for (const [index, row] of rows.entries()) {
        const level = levelOf(row);
        if (level !== row.treeLevel) {
            rows[index] = rowFor(row.key, row.parentKey, row.groupKey, row.projectTitle,
                row.item, row.session, row.folder, row.sortActivityAt, level);
        }
    }
    if (!activeOnly && !narrowed) return finish(rows);
    const kept = new Set<string>();
    for (const row of rows) {
        if (activeOnly ? row.item.type === 'header' || row.item.section !== 'active'
            || (row.item.type === 'session' && row.item.groupKind === 'loading')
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

export function useSessionsLibraryRowItem(row: SessionsLibraryRow): SessionsLibraryRow {
    const gate = useSessionListSurfaceDataActiveSignal();
    const { session } = useSessionListRowViewModelInput(row.item.type === 'session' ? row.item : undefined, gate);
    return row.session === session ? row : { ...row, session };
}

const NO_HOMES: readonly string[] = Object.freeze([]);

export function useSessionsLibraryRows(
    items: readonly SessionListIndexItem[],
    serverIds: readonly string[] | undefined,
    activeOnly: boolean,
    projectHeaders: SessionsLibraryProjectHeaders,
    folderProjection?: Pick<SessionListFolderTreeProjection, 'foldersByHome' | 'assignmentsBySessionKey'>,
    grouped = false,
    narrowed = false,
    readRunUpdatedAt?: ReadRunUpdatedAt,
) {
    const previous = React.useRef<SessionsLibraryProjection | undefined>(undefined);
    const select = React.useMemo(() => {
        const admittedHomesBySessionId = new Map<string, Set<string>>();
        for (const item of items) {
            if (item.type !== 'session' || !item.serverId || isSessionListShortcutOccurrence(item)) continue;
            const homes = admittedHomesBySessionId.get(item.sessionId) ?? new Set<string>();
            homes.add(item.serverId);
            admittedHomesBySessionId.set(item.sessionId, homes);
        }
        let last: SessionsLibraryProjection | undefined;
        return (rows: SessionListRowStateByServerId, changes: SessionListRowChanges | null) => {
            if (last && changes && !changesLibraryPlacement(rows, changes, admittedHomesBySessionId, folderProjection !== undefined)) {
                return last;
            }
            last = projectSessionsLibraryRows(items, (serverId, sessionId) =>
                readSessionListRowForServerId(rows, serverId, sessionId),
            activeOnly, projectHeaders, folderProjection, grouped, narrowed, last ?? previous.current, readRunUpdatedAt);
            return last;
        };
    }, [activeOnly, folderProjection, grouped, items, narrowed, projectHeaders, readRunUpdatedAt]);
    const projection = useSessionListRowsByServerId(serverIds ?? NO_HOMES, select);
    React.useLayoutEffect(() => { previous.current = projection; }, [projection]);
    return projection;
}

/** Collection fits default columns before mounting a row. Status and Machine need a Session,
 * and Started by also needs its creation provenance. Optional columns are pinned by the user.
 */
function sameLibraryColumnInputs(previous: SessionsLibraryRow['session'], next: SessionsLibraryRow['session']): boolean {
    return Boolean(previous) === Boolean(next)
        && previous?.origin?.kind === next?.origin?.kind
        && previous?.ownerAccountId === next?.ownerAccountId;
}

/** The model reads order, an absent lead's filing, and the inputs for default table columns. */
function changesLibraryPlacement(
    rows: SessionListRowStateByServerId,
    changes: SessionListRowChanges,
    admittedHomesBySessionId: ReadonlyMap<string, ReadonlySet<string>>,
    hasFolders: boolean,
): boolean {
    for (const sessionId of changes.sessionIds) {
        const homes = admittedHomesBySessionId.get(sessionId);
        if (!homes) continue;
        for (const home of homes) {
            const previous = readSessionListRowForServerId(changes.previousRows, home, sessionId);
            const next = readSessionListRowForServerId(rows, home, sessionId);
            if (previous === next) continue;
            if (readSessionListMeaningfulActivityAt(previous) !== readSessionListMeaningfulActivityAt(next)
                || !sameLibraryColumnInputs(previous, next)
                || (hasFolders && readSessionManagerSessionIdV1(previous) !== readSessionManagerSessionIdV1(next))) {
                return true;
            }
        }
    }
    return false;
}
