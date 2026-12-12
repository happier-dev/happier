import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import type { ColumnLeadingRow } from '@/components/appShell/destinations/ColumnDestinationRows';
import type { SessionListRowViewModel } from './sessionListRowViewModels';

export type SessionListVirtualizedNode = Readonly<{
    id: string;
    kind: SessionListIndexItem['type'] | 'supporting_sections' | 'older_sessions' | 'pinned_board';
    pinnedBoardRow?: ColumnLeadingRow;
    olderSessions?: Readonly<{ groupKey: string; count: number; expanded: boolean }>;
    headerKind?: Extract<SessionListIndexItem, { type: 'header' }>['headerKind'];
    headerItem?: Extract<SessionListIndexItem, { type: 'header' }>;
    rowViewModel?: SessionListRowViewModel | null;
    isGroupTail?: boolean;
    /** A row another row of its section follows (not a header): it draws the one list-row rule under it. */
    followed?: boolean;
}>;

/** A measured presentation cell, never a Session or a selectable entity. */
export const SESSION_LIST_SUPPORTING_SECTIONS_NODE: SessionListVirtualizedNode = Object.freeze({
    id: 'session-list-supporting-sections', kind: 'supporting_sections',
});
