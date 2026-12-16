import * as React from 'react';

import type { ColumnLeadingRow } from '@/components/appShell/destinations/ColumnDestinationRows';
import { t } from '@/text';
import { PINNED_GROUP_KEY_V1 } from '@/sync/domains/session/listing/sessionListOrderingStateV1';
import {
    areSessionListIndexItemsEqual,
    buildSessionListIndexEntityId,
    buildSessionListIndexNodeId,
    type SessionListIndexItem,
} from '@/sync/domains/sessionList/sessionListIndex';
import type { projectOlderSessionRows } from '@/sync/domains/session/listing/nestSessionListReports';
import { resolveSessionListRowViewModelAdjacency } from './sessionListRowViewModels';
import { SESSION_LIST_SUPPORTING_SECTIONS_NODE, type SessionListVirtualizedNode } from './sessionListVirtualizedNodes';

const NO_PINNED_BOARD_ROWS: readonly ColumnLeadingRow[] = Object.freeze([]);

/** The one projection that decides which rows the Session list actually renders. */
export function useSessionListVirtualizedProjection(input: Readonly<{
    renderedListItems: readonly SessionListIndexItem[];
    /** Every row this view holds, folded groups included. */
    scopeListItems: readonly SessionListIndexItem[];
    olderRows: ReturnType<typeof projectOlderSessionRows> | null;
    expandedOlderGroups: ReadonlySet<string>;
    isSidebar: boolean;
    showSessionSections: boolean;
    pinnedBoardRows?: readonly ColumnLeadingRow[];
    pinnedCollapsed?: boolean;
}>): Readonly<{
    nodes: ReadonlyArray<SessionListVirtualizedNode>;
    navigationItems: readonly SessionListIndexItem[];
    /** Rows this view holds, including those a folded group or "Older" hides: folding never makes a list empty. */
    visibleEntityCount: number;
}> {
    const { renderedListItems, scopeListItems, olderRows, expandedOlderGroups, isSidebar, showSessionSections } = input;
    const pinnedBoardRows = input.pinnedBoardRows ?? NO_PINNED_BOARD_ROWS;
    const pinnedCollapsed = input.pinnedCollapsed === true;
    const pinnedTitle = t('projects.groups.pinned');
    const pinnedBoardNodes = React.useMemo<readonly SessionListVirtualizedNode[]>(() => pinnedBoardRows.map(row => ({
        id: row.id, kind: 'pinned_board', pinnedBoardRow: row,
    })), [pinnedBoardRows]);
    const listItems = React.useMemo(() => {
        if (pinnedBoardRows.length === 0 || renderedListItems.some(item => item.type === 'header' && item.headerKind === 'pinned')) {
            return renderedListItems;
        }
        const header: SessionListIndexItem = { type: 'header', headerKind: 'pinned', title: pinnedTitle, groupKey: PINNED_GROUP_KEY_V1 };
        const firstOrdinaryIndex = renderedListItems.findIndex(item => item.type === 'header'
            ? item.headerKind !== 'attention' && item.headerKind !== 'working'
            : item.groupKind !== 'attention' && item.groupKind !== 'working');
        const index = firstOrdinaryIndex < 0 ? renderedListItems.length : firstOrdinaryIndex;
        return [...renderedListItems.slice(0, index), header, ...renderedListItems.slice(index)];
    }, [pinnedBoardRows.length, pinnedTitle, renderedListItems]);
    const visibleEntityCount = React.useMemo(() => {
        const ids = new Set<string>();
        // A search can append matches from outside the view, so the drawn rows count too.
        for (const items of scopeListItems === renderedListItems ? [renderedListItems] : [scopeListItems, renderedListItems]) {
            for (const item of items) if (item.type !== 'header') ids.add(buildSessionListIndexEntityId(item));
        }
        return ids.size;
    }, [renderedListItems, scopeListItems]);
    const [virtualizedNodeCacheRef] = React.useState(() => ({ current: new Map<string, Readonly<{
        item: SessionListIndexItem;
        node: SessionListVirtualizedNode;
    }>>() }));
    const previousVirtualizedNodesRef = React.useRef<ReadonlyArray<SessionListVirtualizedNode>>([]);
    const projection = React.useMemo(() => {
        const previous = virtualizedNodeCacheRef.current;
        const next = new Map<string, Readonly<{
            item: SessionListIndexItem;
            node: SessionListVirtualizedNode;
        }>>();
        const nodes: SessionListVirtualizedNode[] = [];
        const navigationItems: SessionListIndexItem[] = [];
        const hidden = new Set<string>();
        const disclosures = new Map<string, NonNullable<SessionListVirtualizedNode['olderSessions']>>();
        for (const [groupKey, { rows }] of olderRows ?? []) {
            const expanded = expandedOlderGroups.has(groupKey);
            const ids = rows.map(buildSessionListIndexNodeId);
            if (!expanded) for (const id of ids) hidden.add(id);
            disclosures.set(ids[ids.length - 1]!, { groupKey, count: rows.length, expanded });
        }
        let supportingSectionsInserted = !showSessionSections;
        let pinnedBoardsInserted = false;
        listItems.forEach((item, index) => {
            const leadingBand = item.type === 'header'
                ? item.headerKind === 'attention' || item.headerKind === 'working' || item.headerKind === 'pinned'
                : item.groupKind === 'attention' || item.groupKind === 'working' || item.groupKind === 'pinned';
            if (!supportingSectionsInserted && !leadingBand) {
                nodes.push(SESSION_LIST_SUPPORTING_SECTIONS_NODE);
                supportingSectionsInserted = true;
            }
            const id = buildSessionListIndexNodeId(item);
            const olderSessions = disclosures.get(id);
            if (hidden.has(id)) {
                if (olderSessions) nodes.push({ id: `older-sessions:${olderSessions.groupKey}`, kind: 'older_sessions', olderSessions });
                return;
            }
            navigationItems.push(item);
            const adjacency = item.type === 'workflow_run' ? resolveSessionListRowViewModelAdjacency(listItems, index) : null;
            const isGroupTail = adjacency ? adjacency.isLast || adjacency.isSingle : undefined;
            const nextItem = listItems[index + 1];
            const followed = !isSidebar && item.type !== 'header' && nextItem !== undefined && nextItem.type !== 'header' ? true : undefined;
            const cached = previous.get(id);
            if (cached && areSessionListIndexItemsEqual(cached.item, item) && cached.node.isGroupTail === isGroupTail
                && cached.node.followed === followed) {
                next.set(id, cached);
                nodes.push(cached.node);
            } else {
                const entry = {
                    item,
                    node: {
                        id,
                        kind: item.type,
                        ...(item.type === 'header' ? { headerKind: item.headerKind, headerItem: item } : {}),
                        isGroupTail,
                        ...(followed ? { followed } : {}),
                    },
                };
                next.set(id, entry);
                nodes.push(entry.node);
            }
            if (!pinnedBoardsInserted && item.type === 'header' && item.headerKind === 'pinned') {
                if (!pinnedCollapsed) nodes.push(...pinnedBoardNodes);
                pinnedBoardsInserted = true;
            }
            if (olderSessions) nodes.push({ id: `older-sessions:${olderSessions.groupKey}`, kind: 'older_sessions', olderSessions });
        });
        if (!supportingSectionsInserted) nodes.push(SESSION_LIST_SUPPORTING_SECTIONS_NODE);
        virtualizedNodeCacheRef.current = next;
        const previousNodes = previousVirtualizedNodesRef.current;
        const output = areVirtualizedNodeArraysReferenceEqual(previousNodes, nodes) ? previousNodes : nodes;
        previousVirtualizedNodesRef.current = output;
        return { nodes: output, navigationItems };
    }, [expandedOlderGroups, isSidebar, listItems, olderRows, pinnedBoardNodes, pinnedCollapsed, showSessionSections]);
    return React.useMemo(() => ({ ...projection, visibleEntityCount }), [projection, visibleEntityCount]);
}

function areVirtualizedNodeArraysReferenceEqual(
    left: ReadonlyArray<SessionListVirtualizedNode>,
    right: ReadonlyArray<SessionListVirtualizedNode>,
): boolean {
    if (left.length !== right.length) return false;
    return left.every((node, index) => node === right[index]);
}
