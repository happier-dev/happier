import { afterEach, describe, expect, it } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';
import type { ColumnLeadingRow } from '@/components/appShell/destinations/ColumnDestinationRows';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { PINNED_GROUP_KEY_V1 } from '@/sync/domains/session/listing/sessionListOrderingStateV1';
import { useSessionListVirtualizedProjection } from './useSessionListVirtualizedProjection';

const board: ColumnLeadingRow = {
    id: 'board:launch', testID: 'pinned-board-launch', title: 'Launch board', icon: 'squares-four',
    href: '/boards/launch', selected: false, onPress: () => {},
};
const pinned: SessionListIndexItem = {
    type: 'header', headerKind: 'pinned', title: 'Pinned', groupKey: PINNED_GROUP_KEY_V1,
};
const sessions: SessionListIndexItem = {
    type: 'header', headerKind: 'sessions', title: 'Sessions', groupKey: 'sessions',
};
const base = {
    olderRows: null, expandedOlderGroups: new Set<string>(), isSidebar: true, showSessionSections: true,
    pinnedBoardRows: [board], pinnedCollapsed: false,
};

describe('Session list pinned board placement', () => {
    afterEach(standardCleanup);

    it('places boards under the shared Pinned header and before Drafts without adding session navigation entries', async () => {
        const items: readonly SessionListIndexItem[] = [
            { type: 'header', headerKind: 'attention', title: 'Needs you', groupKey: 'attention' },
            { type: 'session', sessionId: 'attention', groupKind: 'attention' },
            pinned,
            { type: 'session', sessionId: 'pinned', groupKind: 'pinned', groupKey: PINNED_GROUP_KEY_V1 },
            sessions,
        ];
        const hook = await renderHook(() => useSessionListVirtualizedProjection({ ...base, renderedListItems: items, scopeListItems: items }));
        expect(hook.getCurrent().nodes.map(node => node.kind === 'header' ? node.headerKind : node.kind)).toEqual([
            'attention', 'session', 'pinned', 'pinned_board', 'session', 'supporting_sections', 'sessions',
        ]);
        expect(hook.getCurrent().navigationItems).toEqual(items);
        expect(hook.getCurrent().visibleEntityCount).toBe(2);
    });

    it('keeps one Pinned header for boards alone, respects its fold, and preserves unchanged session nodes', async () => {
        const items: readonly SessionListIndexItem[] = [sessions, { type: 'session', sessionId: 'ordinary' }];
        const hook = await renderHook(({ collapsed }: { collapsed: boolean }) => useSessionListVirtualizedProjection({
            ...base, renderedListItems: items, scopeListItems: items, pinnedCollapsed: collapsed,
        }), { initialProps: { collapsed: false } });
        const initial = hook.getCurrent();
        expect(initial.nodes.map(node => node.kind === 'header' ? node.headerKind : node.kind)).toEqual([
            'pinned', 'pinned_board', 'supporting_sections', 'sessions', 'session',
        ]);
        expect(initial.navigationItems[0]).toMatchObject({ type: 'header', headerKind: 'pinned', groupKey: PINNED_GROUP_KEY_V1 });
        const sessionNode = initial.nodes.at(-1);
        await hook.rerender({ collapsed: true });
        expect(hook.getCurrent().nodes.map(node => node.kind === 'header' ? node.headerKind : node.kind)).toEqual([
            'pinned', 'supporting_sections', 'sessions', 'session',
        ]);
        expect(hook.getCurrent().nodes.at(-1)).toBe(sessionNode);
    });
});
