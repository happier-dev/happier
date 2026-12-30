import { afterEach, describe, expect, it } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';
import type { ColumnLeadingRow } from '@/components/appShell/destinations/ColumnDestinationRows';
import { buildSessionListIndexNodeId, type SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { PINNED_GROUP_KEY_V1 } from '@/sync/domains/session/listing/sessionListOrderingStateV1';
import type { SessionListVirtualizedNode } from './sessionListVirtualizedNodes';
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
        const anchor = { type: 'session', serverId: 'home-a', sessionId: 'ordinary' } as const;
        const day = 'recent:day:2026-02-01';
        const now = new Date(2026, 1, 1, 12).getTime();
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

    it('places a Discussion in Needs you and a Review at its qualified Run occurrence', async () => {
        const run = { type: 'workflow_run', serverId: 'home-a', runId: 'run' } as const;
        const other = { ...run, serverId: 'home-b' };
        const anchor = { type: 'session', serverId: 'home-a', sessionId: 'ordinary' } as const;
        const day = 'recent:day:2026-02-01';
        const now = new Date(2026, 1, 1, 12).getTime();
        const items: readonly SessionListIndexItem[] = [
            { type: 'header', headerKind: 'attention', title: 'Needs you', groupKey: 'attention' },
            { type: 'session', sessionId: 'attention', groupKind: 'attention' },
            pinned, sessions, run, other, anchor,
            { type: 'header', headerKind: 'date', title: 'Recent', groupKey: day },
            { type: 'session', sessionId: 'recent', groupKind: 'date', groupKey: day },
        ];
        const folded: SessionListIndexItem = { type: 'session', serverId: 'home-a', sessionId: 'folded' };
        const scopeListItems = [...items.slice(0, -1), folded];
        const inputs = { ...base, renderedListItems: items, scopeListItems, mixedWork: {
            entries: [
                { node: { id: 'discussion', kind: 'my_work_source' as const }, attention: true, updatedAt: 100 },
                { node: { id: 'review', kind: 'my_work_source' as const }, replaces: buildSessionListIndexNodeId(run), updatedAt: 99 },
                { node: { id: 'linked-discussion', kind: 'my_work_source' as const },
                    after: buildSessionListIndexNodeId(anchor), updatedAt: now },
                { node: { id: 'standalone-discussion', kind: 'my_work_source' as const }, updatedAt: now },
            ],
            statuses: [{ id: 'review-continuation', kind: 'my_work_source' as const }],
        } };
        const hook = await renderHook(() => useSessionListVirtualizedProjection(inputs));
        const ids = hook.getCurrent().nodes.map(node => node.id);
        expect(ids).not.toContain(buildSessionListIndexNodeId(run));
        expect(ids.indexOf('discussion')).toBeLessThan(ids.indexOf(buildSessionListIndexNodeId(pinned)));
        expect(ids.indexOf('discussion')).toBeGreaterThan(ids.indexOf(buildSessionListIndexNodeId(items[0]!)));
        expect(ids.indexOf('review')).toBe(ids.indexOf(buildSessionListIndexNodeId(other)) - 1);
        expect(ids.indexOf('linked-discussion')).toBe(ids.indexOf(buildSessionListIndexNodeId(anchor)) + 1);
        expect(hook.getCurrent().nodes.find(node => node.id === 'linked-discussion')?.treeLevel).toBeUndefined();
        expect(ids.indexOf('standalone-discussion')).toBe(ids.indexOf(buildSessionListIndexNodeId(items.at(-1)!)) + 1);
        expect(hook.getCurrent().nodes.filter(node => node.headerKind === 'date')).toHaveLength(1);
        expect(ids.at(-1)).toBe('review-continuation');
        expect(ids).not.toContain(buildSessionListIndexNodeId(folded));
        expect(hook.getCurrent().visibleEntityCount).toBe(9);
    });

    it('places a Review when search excludes its Run and keeps the joined row inside a folded group', async () => {
        const run = { type: 'workflow_run', serverId: 'home-a', runId: 'run' } as const;
        const other = { ...run, serverId: 'home-b' };
        const items = [sessions, run, other];
        const withoutAnchor = [sessions, other];
        const review = { id: 'review', kind: 'my_work_source' } as const;
        const mixedWork = { entries: [{ node: review, replaces: buildSessionListIndexNodeId(run),
            attention: true, updatedAt: 99 }], statuses: [] };
        const hook = await renderHook(({ searched, folded }: { searched: boolean; folded: boolean }) => useSessionListVirtualizedProjection({
            ...base, mixedWork, renderedListItems: searched || folded ? withoutAnchor : items,
            scopeListItems: searched ? withoutAnchor : items,
        }), { initialProps: { searched: true, folded: false } });
        const nodes = () => hook.getCurrent().nodes;
        expect(nodes().filter(node => node.id === review.id)).toEqual([review]);
        expect(nodes().findIndex(node => node.id === review.id)).toBe(nodes().findIndex(node => node.headerKind === 'attention') + 1);
        await hook.rerender({ searched: false, folded: false });
        expect(nodes().filter(node => node.id === review.id)).toHaveLength(1);
        expect(nodes().some(node => node.id === buildSessionListIndexNodeId(run))).toBe(false);
        await hook.rerender({ searched: false, folded: true });
        expect(nodes().some(node => node.id === review.id)).toBe(false);
        expect(hook.getCurrent().visibleEntityCount).toBe(2);
    });

    it('stands a Discussion as far in as the Session it belongs to, and keeps its node still', async () => {
        const inProject = { type: 'session', serverId: 'home-a', sessionId: 'in-project', groupKind: 'project', groupKey: 'shop' } as const;
        const entry = { node: { id: 'linked-discussion', kind: 'my_work_source' as const }, after: buildSessionListIndexNodeId(inProject), updatedAt: 1 };
        const hook = await renderHook((props: { statuses: readonly SessionListVirtualizedNode[] }) => useSessionListVirtualizedProjection({
            ...base, renderedListItems: [sessions, inProject], scopeListItems: [sessions, inProject],
            mixedWork: { entries: [entry], statuses: props.statuses } }), { initialProps: { statuses: [] as readonly SessionListVirtualizedNode[] } });
        const linked = () => hook.getCurrent().nodes.find(node => node.id === 'linked-discussion');
        const first = linked();
        expect(first?.treeLevel).toBe(1);
        await hook.rerender({ statuses: [{ id: 'more', kind: 'my_work_source' }] });
        expect(linked()).toBe(first);
    });
});
