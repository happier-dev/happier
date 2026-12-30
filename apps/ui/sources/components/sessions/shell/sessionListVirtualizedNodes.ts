import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import type { ColumnLeadingRow } from '@/components/appShell/destinations/ColumnDestinationRows';
import type { SessionListRowViewModel } from './sessionListRowViewModels';
import type { ReactElement } from 'react';

export type SessionListVirtualizedNode = Readonly<{
    id: string;
    kind: SessionListIndexItem['type'] | 'supporting_sections' | 'older_sessions' | 'pinned_board' | 'my_work_source';
    sourceRow?: ReactElement;
    pinnedBoardRow?: ColumnLeadingRow;
    olderSessions?: Readonly<{ groupKey: string; count: number; expanded: boolean }>;
    headerKind?: Extract<SessionListIndexItem, { type: 'header' }>['headerKind'];
    headerItem?: Extract<SessionListIndexItem, { type: 'header' }>;
    /** A header's own fold: a mounted header redraws its disclosure when only its group folds. */
    collapsed?: boolean;
    rowViewModel?: SessionListRowViewModel | null;
    isGroupTail?: boolean;
    /** A row another row of its section follows (not a header): it draws the one list-row rule under it. */
    followed?: boolean;
    /** Tree steps a source row takes from the Session it stands under. */
    treeLevel?: number;
}>;

export function findSessionListVirtualizedOccurrenceIndex(
    nodes: readonly SessionListVirtualizedNode[], occurrenceId: string,
): number {
    return nodes.findIndex(node => node.id === occurrenceId);
}

/** Admitted source rows carry just the placement facts the Session list needs. */
export type MixedWorkVirtualizedRows = Readonly<{
    entries: readonly Readonly<{
        node: SessionListVirtualizedNode;
        updatedAt: number;
        attention?: boolean;
        replaces?: string;
        after?: string;
    }>[];
    statuses: readonly SessionListVirtualizedNode[];
}>;

/** A measured presentation cell, never a Session or a selectable entity. */
export const SESSION_LIST_SUPPORTING_SECTIONS_NODE: SessionListVirtualizedNode = Object.freeze({
    id: 'session-list-supporting-sections', kind: 'supporting_sections',
});
