import { describe, expect, it, vi } from 'vitest';

import {
    createWorkspaceEmptyTab,
    createWorkspaceState,
    reduceWorkspaceState,
    selectWorkspaceVisibleGroup,
    type WorkspaceState,
    type WorkspaceTab,
} from './workspaceState';
import {
    applyCloseDetailsGroup,
    applyOpenDetailsTab,
    applySetActiveDetailsTab,
    applySplitDetailsGroup,
    createEmptyPaneDetailsState,
} from '../panes/details/workspace/detailsWorkspaceReducer';
import type { DetailsTab, PaneDetailsState } from '../panes/details/workspace/detailsWorkspaceTypes';

function makeWorkspaceTab(index: number, overrides?: Partial<WorkspaceTab>): WorkspaceTab {
    return {
        id: `tab-${index}`,
        target: { kind: 'session', params: { sessionId: `session-${index}` } },
        pinned: false,
        preview: false,
        ...overrides,
    };
}

function buildLargeWorkspaceState(tabCount: number): WorkspaceState {
    let state = createWorkspaceState(makeWorkspaceTab(0));
    const tabs: Record<string, WorkspaceTab> = { 'tab-0': state.tabs['tab-0']! };
    const tabIds: string[] = ['tab-0'];
    const mru: string[] = ['tab-0'];
    const fallbackTitlesByTabId: Record<string, string> = { 'tab-0': 'Session 0' };
    for (let i = 1; i < tabCount; i += 1) {
        const tab = makeWorkspaceTab(i);
        tabs[tab.id] = tab;
        tabIds.push(tab.id);
        mru.unshift(tab.id);
        fallbackTitlesByTabId[tab.id] = `Session ${i}`;
    }
    return {
        ...state,
        tabs,
        groups: {
            'group:1': {
                id: 'group:1',
                tabIds,
                activeTabId: tabIds[tabIds.length - 1]!,
                mru,
            },
        },
        fallbackTitlesByTabId,
    };
}

function makeDetailsTab(index: number, overrides?: Partial<DetailsTab>): DetailsTab {
    return {
        key: `file:src/file-${index}.ts`,
        kind: 'file',
        title: `file-${index}.ts`,
        resource: { kind: 'file', path: `src/file-${index}.ts` },
        ...overrides,
    };
}

describe('W1 workspaceState cost contract & parity', () => {
    it('closes K tabs in one batched O(N) pass instead of K sequential full-record clones', () => {
        const N = 250;
        const state = buildLargeWorkspaceState(N);
        const toClose = Array.from({ length: N - 1 }, (_, i) => `tab-${i + 1}`);
        const replacement = createWorkspaceEmptyTab('tab-replacement');

        const fromEntriesSpy = vi.spyOn(Object, 'fromEntries');
        try {
            const next = reduceWorkspaceState(state, {
                type: 'closeTabs',
                groupId: 'group:1',
                tabIds: toClose,
                newTab: replacement,
            });

            // Behavioral parity: only tab-0 remains active; recentlyClosed keeps original indices
            // in reverse close order (last closed tab at head).
            expect(next.groups['group:1']!.tabIds).toEqual(['tab-0']);
            expect(next.groups['group:1']!.activeTabId).toBe('tab-0');
            expect(Object.keys(next.tabs)).toEqual(['tab-0']);
            expect(Object.keys(next.fallbackTitlesByTabId)).toEqual(['tab-0']);
            expect(next.recentlyClosed).toHaveLength(N - 1);
            expect(next.recentlyClosed[0]!.tab.id).toBe(`tab-${N - 1}`);
            expect(next.recentlyClosed[0]!.index).toBe(N - 1);
            expect(next.recentlyClosed[next.recentlyClosed.length - 1]!.tab.id).toBe('tab-1');
            expect(next.recentlyClosed[next.recentlyClosed.length - 1]!.index).toBe(1);

            // Cost contract: batched closeTabs must not invoke Object.fromEntries O(K) times.
            expect(fromEntriesSpy.mock.calls.length).toBeLessThanOrEqual(4);
        } finally {
            fromEntriesSpy.mockRestore();
        }
    });

    it('preserves fallbackTitlesByTabId identity on openTab without title or removed previews and skips filter allocations when all tabs are visible', () => {
        const state = buildLargeWorkspaceState(100);
        const fromEntriesSpy = vi.spyOn(Object, 'fromEntries');
        try {
            const opened = reduceWorkspaceState(state, {
                type: 'openTab',
                groupId: 'group:1',
                tab: makeWorkspaceTab(100),
            });
            expect(opened.fallbackTitlesByTabId).toBe(state.fallbackTitlesByTabId);
            expect(fromEntriesSpy.mock.calls.length).toBe(0);

            const filterSpy = vi.spyOn(Array.prototype, 'filter');
            try {
                const visible = selectWorkspaceVisibleGroup(opened, opened.groups['group:1']!, { windowId: 'win-1' });
                expect(visible).toBe(opened.groups['group:1']);
                expect(filterSpy.mock.calls.length).toBe(0);
            } finally {
                filterSpy.mockRestore();
            }
        } finally {
            fromEntriesSpy.mockRestore();
        }
    });
});

describe('W2 detailsWorkspaceReducer structural sharing & batched group close cost contract', () => {
    it('retains unchanged group, tabsByKey, and tabState references across tab open/activate in another group', () => {
        let state: PaneDetailsState = createEmptyPaneDetailsState();
        state = applyOpenDetailsTab(state, { tab: makeDetailsTab(0), openAs: 'pinned' });
        state = applyOpenDetailsTab(state, { tab: makeDetailsTab(1), openAs: 'pinned' });
        state = applySplitDetailsGroup(state, { axis: 'horizontal', groupId: 'group:1' });
        state = applyOpenDetailsTab(state, { tab: makeDetailsTab(2), openAs: 'pinned' });
        state = {
            ...state,
            tabState: {
                'file:src/file-0.ts': { scrollTop: 42 },
            },
        };

        const group1Before = state.groupsById['group:1']!;
        const group1TabKeysBefore = group1Before.tabKeys;
        const tabStateBefore = state.tabState;

        // Open a new pinned tab in focused group:2 — group:1 and tabState are untouched.
        const afterOpen = applyOpenDetailsTab(state, { tab: makeDetailsTab(3), openAs: 'pinned' });
        expect(afterOpen.groupsById['group:1']).toBe(group1Before);
        expect(afterOpen.groupsById['group:1']!.tabKeys).toBe(group1TabKeysBefore);
        expect(afterOpen.tabState).toBe(tabStateBefore);

        // Activating an existing tab in group:2 retains tabsByKey, tabState, and group:1.
        const afterActivate = applySetActiveDetailsTab(afterOpen, 'file:src/file-2.ts');
        expect(afterActivate.groupsById['group:1']).toBe(group1Before);
        expect(afterActivate.tabsByKey).toBe(afterOpen.tabsByKey);
        expect(afterActivate.tabState).toBe(tabStateBefore);
    });

    it('closes a multi-tab details group in one batched O(N) pass instead of per-tab O(K*N) cleanup loops', () => {
        let state: PaneDetailsState = createEmptyPaneDetailsState();
        state = applyOpenDetailsTab(state, { tab: makeDetailsTab(0), openAs: 'pinned' });
        state = applySplitDetailsGroup(state, { axis: 'horizontal', groupId: 'group:1' });

        // Populate 120 tabs into group:2 directly to test close scaling.
        const tabCount = 120;
        const tabsByKey: Record<string, any> = { ...state.tabsByKey };
        const tabState: Record<string, unknown> = { 'file:src/file-0.ts': { line: 1 } };
        const group2Keys: string[] = [];
        for (let i = 1; i <= tabCount; i += 1) {
            const tab = makeDetailsTab(i);
            tabsByKey[tab.key] = { ...tab, isPinned: true, isPreview: false };
            tabState[tab.key] = { line: i };
            group2Keys.push(tab.key);
        }
        state = {
            ...state,
            tabsByKey,
            tabState,
            groupsById: {
                ...state.groupsById,
                'group:2': {
                    id: 'group:2',
                    tabKeys: group2Keys,
                    activeTabKey: group2Keys[group2Keys.length - 1]!,
                    mru: [...group2Keys].reverse(),
                },
            },
        };

        const group1Before = state.groupsById['group:1']!;
        const fromEntriesSpy = vi.spyOn(Object, 'fromEntries');
        try {
            const closed = applyCloseDetailsGroup(state, 'group:2');
            expect(closed.groupsById['group:2']).toBeUndefined();
            expect(closed.groupsById['group:1']).toBe(group1Before);
            expect(Object.keys(closed.tabsByKey)).toEqual(['file:src/file-0.ts']);
            expect(Object.keys(closed.tabState)).toEqual(['file:src/file-0.ts']);
            // Cost contract: single batched pass, never O(tabCount) Object.fromEntries rebuilds.
            expect(fromEntriesSpy.mock.calls.length).toBeLessThanOrEqual(4);
        } finally {
            fromEntriesSpy.mockRestore();
        }
    });
});
