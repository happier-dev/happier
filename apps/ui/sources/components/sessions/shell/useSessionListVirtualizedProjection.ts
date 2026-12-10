import * as React from 'react';

import {
    areSessionListIndexItemsEqual,
    buildSessionListIndexEntityId,
    buildSessionListIndexNodeId,
    type SessionListIndexItem,
} from '@/sync/domains/sessionList/sessionListIndex';
import type { projectOlderSessionRows } from '@/sync/domains/session/listing/nestSessionListReports';
import { resolveSessionListRowViewModelAdjacency } from './sessionListRowViewModels';
import { SESSION_LIST_SUPPORTING_SECTIONS_NODE, type SessionListVirtualizedNode } from './sessionListVirtualizedNodes';

/** The one projection that decides which rows the Session list actually renders. */
export function useSessionListVirtualizedProjection(input: Readonly<{
    renderedListItems: readonly SessionListIndexItem[];
    olderRows: ReturnType<typeof projectOlderSessionRows> | null;
    expandedOlderGroups: ReadonlySet<string>;
    isSidebar: boolean;
    showSessionSections: boolean;
}>): Readonly<{
    nodes: ReadonlyArray<SessionListVirtualizedNode>;
    navigationItems: readonly SessionListIndexItem[];
    visibleEntityCount: number;
}> {
    const { renderedListItems, olderRows, expandedOlderGroups, isSidebar, showSessionSections } = input;
    const [virtualizedNodeCacheRef] = React.useState(() => ({ current: new Map<string, Readonly<{
        item: SessionListIndexItem;
        node: SessionListVirtualizedNode;
    }>>() }));
    const previousVirtualizedNodesRef = React.useRef<ReadonlyArray<SessionListVirtualizedNode>>([]);
    return React.useMemo(() => {
        const previous = virtualizedNodeCacheRef.current;
        const next = new Map<string, Readonly<{
            item: SessionListIndexItem;
            node: SessionListVirtualizedNode;
        }>>();
        const nodes: SessionListVirtualizedNode[] = [];
        const navigationItems: SessionListIndexItem[] = [];
        const visibleEntityIds = new Set<string>();
        const hidden = new Set<string>();
        const disclosures = new Map<string, NonNullable<SessionListVirtualizedNode['olderSessions']>>();
        for (const [groupKey, { rows }] of olderRows ?? []) {
            const expanded = expandedOlderGroups.has(groupKey);
            const ids = rows.map(buildSessionListIndexNodeId);
            if (!expanded) for (const id of ids) hidden.add(id);
            disclosures.set(ids[ids.length - 1]!, { groupKey, count: rows.length, expanded });
        }
        let supportingSectionsInserted = !showSessionSections;
        renderedListItems.forEach((item, index) => {
            if (item.type !== 'header') visibleEntityIds.add(buildSessionListIndexEntityId(item));
            const attentionBand = item.type === 'header'
                ? item.headerKind === 'attention' || item.headerKind === 'working'
                : item.groupKind === 'attention' || item.groupKind === 'working';
            if (!supportingSectionsInserted && !attentionBand) {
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
            const adjacency = item.type === 'workflow_run' ? resolveSessionListRowViewModelAdjacency(renderedListItems, index) : null;
            const isGroupTail = adjacency ? adjacency.isLast || adjacency.isSingle : undefined;
            const nextItem = renderedListItems[index + 1];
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
                        ...(item.type === 'header' ? { headerKind: item.headerKind } : {}),
                        isGroupTail,
                        ...(followed ? { followed } : {}),
                    },
                };
                next.set(id, entry);
                nodes.push(entry.node);
            }
            if (olderSessions) nodes.push({ id: `older-sessions:${olderSessions.groupKey}`, kind: 'older_sessions', olderSessions });
        });
        if (!supportingSectionsInserted) nodes.push(SESSION_LIST_SUPPORTING_SECTIONS_NODE);
        virtualizedNodeCacheRef.current = next;
        const previousNodes = previousVirtualizedNodesRef.current;
        const output = areVirtualizedNodeArraysReferenceEqual(previousNodes, nodes) ? previousNodes : nodes;
        previousVirtualizedNodesRef.current = output;
        return { nodes: output, navigationItems, visibleEntityCount: visibleEntityIds.size };
    }, [expandedOlderGroups, isSidebar, olderRows, renderedListItems, showSessionSections]);
}

function areVirtualizedNodeArraysReferenceEqual(
    left: ReadonlyArray<SessionListVirtualizedNode>,
    right: ReadonlyArray<SessionListVirtualizedNode>,
): boolean {
    if (left.length !== right.length) return false;
    return left.every((node, index) => node === right[index]);
}
