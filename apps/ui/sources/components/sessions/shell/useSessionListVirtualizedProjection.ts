import * as React from 'react';

import type { ColumnLeadingRow } from '@/components/appShell/destinations/ColumnDestinationRows';
import { t } from '@/text';
import { describeWorkStatusBucket } from '@/components/work/status/workStatusBuckets';
import { ATTENTION_PLACEMENT_GROUP_KEY_V1 } from '@/sync/domains/session/listing/sessionListAttentionPlacement';
import { buildRecentSessionListDateGroupKey, buildSessionListDateGroups } from '@/sync/domains/session/listing/sessionListDateGroups';
import { PINNED_GROUP_KEY_V1 } from '@/sync/domains/session/listing/sessionListOrderingStateV1';
import {
    areSessionListIndexItemsEqual,
    buildSessionListIndexEntityId,
    buildSessionListIndexNodeId,
    type SessionListIndexItem,
} from '@/sync/domains/sessionList/sessionListIndex';
import type { projectOlderSessionRows } from '@/sync/domains/session/listing/nestSessionListReports';
import { resolveSessionListHeaderCollapseKey } from './resolveSessionListHeaderViewState';
import { resolveSessionListRowViewModelAdjacency } from './sessionListRowViewModels';
import { resolveSessionListTreeLevel } from './sessionListTreeLevel';
import { SESSION_LIST_SUPPORTING_SECTIONS_NODE, type MixedWorkVirtualizedRows, type SessionListVirtualizedNode } from './sessionListVirtualizedNodes';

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
    mixedWork?: MixedWorkVirtualizedRows;
    collapsedGroups?: Readonly<Record<string, boolean>>;
}>): Readonly<{
    nodes: ReadonlyArray<SessionListVirtualizedNode>;
    navigationItems: readonly SessionListIndexItem[];
    /** Rows this view holds, including those a folded group or "Older" hides: folding never makes a list empty. */
    visibleEntityCount: number;
}> {
    const { renderedListItems, scopeListItems, olderRows, expandedOlderGroups, isSidebar, showSessionSections, mixedWork, collapsedGroups } = input;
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
        const hidden = new Set<string>();
        const disclosures = new Map<string, NonNullable<SessionListVirtualizedNode['olderSessions']>>();
        for (const [groupKey, { rows }] of olderRows ?? []) {
            const expanded = expandedOlderGroups.has(groupKey);
            const ids = rows.map(buildSessionListIndexNodeId);
            if (!expanded) for (const id of ids) hidden.add(id);
            disclosures.set(ids[ids.length - 1]!, { groupKey, count: rows.length, expanded });
        }
        const visibleEntityIds = new Set<string>();
        for (const item of scopeListItems) {
            if (item.type !== 'header') visibleEntityIds.add(buildSessionListIndexEntityId(item));
        }
        // A folded Run still owns its Review's place. A Run outside this filtered scope does not.
        const placement = prepareMixedWorkPlacement(listItems, hidden, visibleEntityIds, mixedWork);
        // Search can also draw matches from outside that scope.
        if (scopeListItems !== renderedListItems) for (const item of renderedListItems) {
            if (item.type !== 'header') visibleEntityIds.add(buildSessionListIndexEntityId(item));
        }
        for (const [anchor, replacements] of placement.replacements) {
            visibleEntityIds.delete(anchor);
            for (const replacement of replacements) visibleEntityIds.add(replacement.id);
        }
        for (const id of placement.independentIds) visibleEntityIds.add(id);
        let dateIndex = 0;
        let attentionInserted = false;
        const emitDateGroup = (group: (typeof placement.dates)[number]) => {
            const header = { type: 'header', headerKind: 'date', title: group.title, groupKey: group.key } as const;
            navigationItems.push(header);
            nodes.push({ id: buildSessionListIndexNodeId(header), kind: 'header', headerKind: 'date', headerItem: header });
            if (!collapsedGroups?.[group.key]) nodes.push(...group.rows);
        };
        const emitAttention = () => {
            attentionInserted = true;
            if (placement.attention.length === 0) return;
            const key = placement.attentionHeader?.groupKey ?? ATTENTION_PLACEMENT_GROUP_KEY_V1;
            if (!placement.attentionHeader) {
                const header = { type: 'header', headerKind: 'attention', title: describeWorkStatusBucket('needs_you'), groupKey: key } as const;
                navigationItems.push(header);
                nodes.push({ id: buildSessionListIndexNodeId(header), kind: 'header', headerKind: 'attention', headerItem: header });
            }
            if (!collapsedGroups?.[key]) nodes.push(...placement.attention);
        };
        let supportingSectionsInserted = !showSessionSections;
        let pinnedBoardsInserted = false;
        listItems.forEach((item, index) => {
            const attention = isAttentionItem(item);
            if (!attentionInserted && !attention) emitAttention();
            const leadingBand = attention || (item.type === 'header'
                ? item.headerKind === 'working' || item.headerKind === 'pinned'
                : item.groupKind === 'working' || item.groupKind === 'pinned');
            if (!supportingSectionsInserted && !leadingBand) {
                nodes.push(SESSION_LIST_SUPPORTING_SECTIONS_NODE);
                supportingSectionsInserted = true;
            }
            if (item.type === 'header' && item.headerKind === 'date' && item.groupKey) {
                while (dateIndex < placement.dates.length && placement.dates[dateIndex]!.key > item.groupKey) {
                    emitDateGroup(placement.dates[dateIndex++]!);
                }
            }
            const nextItem = listItems[index + 1];
            const group = placement.dates[dateIndex];
            let dateRows: readonly SessionListVirtualizedNode[] | undefined;
            if (group && item.groupKey === group.key && nextItem?.groupKey !== group.key) {
                dateIndex += 1;
                if (!collapsedGroups?.[group.key]) dateRows = group.rows;
            }
            const id = buildSessionListIndexNodeId(item);
            const replacements = placement.replacements.get(id);
            if (replacements) {
                if (!hidden.has(id)) nodes.push(...replacements.map(node => atTreeLevel(node, item)));
                if (dateRows) nodes.push(...dateRows);
                return;
            }
            const olderSessions = disclosures.get(id);
            if (hidden.has(id)) {
                if (olderSessions) nodes.push({ id: `older-sessions:${olderSessions.groupKey}`, kind: 'older_sessions', olderSessions });
                if (dateRows) nodes.push(...dateRows);
                return;
            }
            navigationItems.push(item);
            const adjacency = item.type === 'workflow_run' ? resolveSessionListRowViewModelAdjacency(listItems, index) : null;
            const isGroupTail = adjacency ? adjacency.isLast || adjacency.isSingle : undefined;
            const followed = !isSidebar && item.type !== 'header' && nextItem !== undefined && nextItem.type !== 'header' ? true : undefined;
            const collapsed = item.type === 'header' && collapsedGroups?.[resolveSessionListHeaderCollapseKey(item)] === true
                ? true : undefined;
            const cached = previous.get(id);
            if (cached && areSessionListIndexItemsEqual(cached.item, item) && cached.node.isGroupTail === isGroupTail
                && cached.node.followed === followed && cached.node.collapsed === collapsed) {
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
                        ...(collapsed ? { collapsed } : {}),
                    },
                };
                next.set(id, entry);
                nodes.push(entry.node);
            }
            if (!pinnedBoardsInserted && item.type === 'header' && item.headerKind === 'pinned') {
                if (!pinnedCollapsed) nodes.push(...pinnedBoardNodes);
                pinnedBoardsInserted = true;
            }
            const linked = placement.linked.get(id);
            if (linked) nodes.push(...linked.map(node => atTreeLevel(node, item)));
            if (olderSessions) nodes.push({ id: `older-sessions:${olderSessions.groupKey}`, kind: 'older_sessions', olderSessions });
            if (dateRows) nodes.push(...dateRows);
        });
        if (!attentionInserted) emitAttention();
        if (!supportingSectionsInserted) nodes.push(SESSION_LIST_SUPPORTING_SECTIONS_NODE);
        for (; dateIndex < placement.dates.length; dateIndex++) emitDateGroup(placement.dates[dateIndex]!);
        if (mixedWork) nodes.push(...mixedWork.statuses);
        virtualizedNodeCacheRef.current = next;
        const previousNodes = previousVirtualizedNodesRef.current;
        const output = areVirtualizedNodeArraysReferenceEqual(previousNodes, nodes) ? previousNodes : nodes;
        previousVirtualizedNodesRef.current = output;
        return { nodes: output, navigationItems, visibleEntityCount: visibleEntityIds.size };
    }, [collapsedGroups, expandedOlderGroups, isSidebar, listItems, mixedWork, olderRows, pinnedBoardNodes, pinnedCollapsed, renderedListItems, scopeListItems, showSessionSections]);
}

function isAttentionItem(item: SessionListIndexItem): boolean {
    return item.type === 'header' ? item.headerKind === 'attention' : item.groupKind === 'attention';
}

const indentedSourceNodes = new WeakMap<SessionListVirtualizedNode, SessionListVirtualizedNode>();

/** A source row under (or in place of) a list row stands as far in as that row, as one unchanged node. */
function atTreeLevel(node: SessionListVirtualizedNode, item: SessionListIndexItem): SessionListVirtualizedNode {
    const treeLevel = resolveSessionListTreeLevel(item);
    if (treeLevel === 0) return node;
    const known = indentedSourceNodes.get(node);
    if (known?.treeLevel === treeLevel) return known;
    const indented = { ...node, treeLevel };
    indentedSourceNodes.set(node, indented);
    return indented;
}

function prepareMixedWorkPlacement(
    listItems: readonly SessionListIndexItem[],
    hidden: ReadonlySet<string>,
    scopedEntityIds: ReadonlySet<string>,
    mixedWork?: MixedWorkVirtualizedRows,
) {
    const replacements = new Map<string, SessionListVirtualizedNode[]>();
    const linked = new Map<string, SessionListVirtualizedNode[]>();
    const attention: SessionListVirtualizedNode[] = [];
    const independentIds: string[] = [];
    const dates: Array<Readonly<{ key: string; title: string; rows: SessionListVirtualizedNode[] }>> = [];
    const entries = mixedWork?.entries;
    if (!entries?.length) return { replacements, linked, attention, independentIds, dates };

    const anchoredOccurrences = entries.some(entry => entry.after)
        ? new Set(listItems.map(buildSessionListIndexNodeId))
        : undefined;
    const attentionHeader = listItems.find((item): item is Extract<SessionListIndexItem, { type: 'header' }> =>
        item.type === 'header' && item.headerKind === 'attention');
    const dated: typeof entries[number][] = [];
    const add = (bucket: Map<string, SessionListVirtualizedNode[]>, id: string, node: SessionListVirtualizedNode) => {
        const rows = bucket.get(id);
        if (rows) rows.push(node);
        else bucket.set(id, [node]);
    };
    for (const entry of [...entries].sort((a, b) => b.updatedAt - a.updatedAt)) {
        if (entry.replaces && scopedEntityIds.has(entry.replaces)) {
            add(replacements, entry.replaces, entry.node);
            continue;
        }
        independentIds.push(entry.node.id);
        if (entry.attention) attention.push(entry.node);
        else if (entry.after && anchoredOccurrences?.has(entry.after) && !hidden.has(entry.after)) add(linked, entry.after, entry.node);
        else dated.push(entry);
    }
    for (const group of buildSessionListDateGroups({ items: dated, readMeaningfulActivityAt: entry => entry.updatedAt })) {
        dates.push({ key: buildRecentSessionListDateGroupKey(group.dateKey), title: group.title, rows: group.items.map(entry => entry.node) });
    }
    return { replacements, linked, attention, independentIds, dates, attentionHeader };
}

function areVirtualizedNodeArraysReferenceEqual(
    left: ReadonlyArray<SessionListVirtualizedNode>,
    right: ReadonlyArray<SessionListVirtualizedNode>,
): boolean {
    if (left.length !== right.length) return false;
    return left.every((node, index) => node === right[index]);
}
