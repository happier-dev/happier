import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { SessionListViewItem } from '@/sync/domains/session/listing/sessionListViewData';

import { useSessionListGoToProject } from './useSessionListGoToProject';

type HeaderItem = Extract<SessionListViewItem, { type: 'header' }>;
type SessionRow = Extract<SessionListViewItem, { type: 'session' }>;

const PROJECT_KEY = 'server:server-a:project:alpha';
const OTHER_PROJECT_KEY = 'server:server-a:project:beta';

function makeSession(id: string, active: boolean): SessionListRenderableSession {
    return {
        id,
        seq: 0,
        createdAt: 0,
        updatedAt: 0,
        active,
        activeAt: 0,
        archivedAt: null,
        metadata: null,
        metadataVersion: 0,
        agentStateVersion: 0,
        thinking: false,
        thinkingAt: 0,
        presence: 0,
        hasUnreadMessages: false,
        keepVisibleWhenInactive: false,
    };
}

function sectionHeader(headerKind: 'active' | 'inactive'): HeaderItem {
    return { type: 'header', title: headerKind, headerKind, serverId: 'server-a' };
}

function projectHeader(groupKey: string, section: HeaderItem['projectSection']): HeaderItem {
    return { type: 'header', title: groupKey, headerKind: 'project', groupKey, projectSection: section, serverId: 'server-a' };
}

function sessionRow(id: string, overrides: Partial<SessionRow> = {}): SessionRow {
    const section = overrides.section ?? 'active';
    return {
        type: 'session',
        session: makeSession(id, section === 'active'),
        section,
        groupKey: PROJECT_KEY,
        groupKind: 'project',
        serverId: 'server-a',
        ...overrides,
    };
}

function buildSplitList(): SessionListViewItem[] {
    return [
        sectionHeader('active'), // 0
        projectHeader(PROJECT_KEY, 'active'), // 1
        sessionRow('a1'), // 2
        sectionHeader('inactive'), // 3
        projectHeader(PROJECT_KEY, 'inactive'), // 4
        sessionRow('i1', { section: 'inactive' }), // 5
    ];
}

function createListRef() {
    const scrollToIndex = vi.fn();
    return { scrollToIndex, listRef: { current: { scrollToIndex } } };
}

const reducedMotion = vi.hoisted(() => ({ value: false }));
// Host accessibility preference: a platform boundary.
vi.mock('@/hooks/ui/useReducedMotionPreference', () => ({
    useReducedMotionPreference: () => reducedMotion.value,
}));

async function renderGoToProject(items: ReadonlyArray<SessionListViewItem>, listRef: ReturnType<typeof createListRef>['listRef']) {
    return renderHook(
        (props: Readonly<{ items: ReadonlyArray<SessionListViewItem> }>) => useSessionListGoToProject({ items: props.items, listRef }),
        { initialProps: { items } },
    );
}

describe('useSessionListGoToProject', () => {
    afterEach(() => {
        standardCleanup();
        reducedMotion.value = false;
        vi.useRealTimers();
    });

    it('scrolls the list to the header of the row\'s project in the row\'s own activity section', async () => {
        const { scrollToIndex, listRef } = createListRef();
        const hook = await renderGoToProject(buildSplitList(), listRef);

        hook.getCurrent().getRowGoToProjectHandler('server-a:a1')();
        expect(scrollToIndex).toHaveBeenLastCalledWith({ index: 1, animated: true, viewPosition: 0 });

        hook.getCurrent().getRowGoToProjectHandler('server-a:i1')();
        expect(scrollToIndex).toHaveBeenLastCalledWith({ index: 4, animated: true, viewPosition: 0 });
        expect(scrollToIndex).toHaveBeenCalledTimes(2);
    });

    it('goes to the project of a row that a placement lifted out of it', async () => {
        const { scrollToIndex, listRef } = createListRef();
        const lifted = sessionRow('p1', {
            section: 'inactive',
            groupKey: 'pinned-v1',
            groupKind: 'pinned',
            pinned: true,
            homeGroupKey: PROJECT_KEY,
        });
        const hook = await renderGoToProject([lifted, ...buildSplitList()], listRef);

        hook.getCurrent().getRowGoToProjectHandler('server-a:p1')();

        expect(scrollToIndex).toHaveBeenCalledWith({ index: 5, animated: true, viewPosition: 0 });
    });

    it('reads the list as it is when the action runs, through the handler it handed out earlier', async () => {
        const { scrollToIndex, listRef } = createListRef();
        const hook = await renderGoToProject(buildSplitList(), listRef);
        const handler = hook.getCurrent().getRowGoToProjectHandler('server-a:i1');

        await hook.rerender({ items: [sessionRow('new'), sessionRow('newer'), ...buildSplitList()] });
        handler();

        expect(scrollToIndex).toHaveBeenCalledWith({ index: 6, animated: true, viewPosition: 0 });
    });

    it('does nothing when the row or its project header is no longer in the list', async () => {
        const { scrollToIndex, listRef } = createListRef();
        const hook = await renderGoToProject(buildSplitList(), listRef);
        const handler = hook.getCurrent().getRowGoToProjectHandler('server-a:i1');

        hook.getCurrent().getRowGoToProjectHandler('server-a:missing')();
        await hook.rerender({ items: [sessionRow('i1', { section: 'inactive' })] });
        handler();

        expect(scrollToIndex).not.toHaveBeenCalled();
    });

    it('does nothing while the list is not mounted', async () => {
        const { listRef } = createListRef();
        const hook = await renderGoToProject(buildSplitList(), { current: null } as unknown as typeof listRef);

        expect(() => hook.getCurrent().getRowGoToProjectHandler('server-a:a1')()).not.toThrow();
    });

    it('lists the projects the list shows and keeps that set while only rows change', async () => {
        const { listRef } = createListRef();
        const hook = await renderGoToProject(buildSplitList(), listRef);
        const initial = hook.getCurrent().projectHeaderGroupKeys;
        expect([...initial]).toEqual([PROJECT_KEY]);

        await hook.rerender({ items: [...buildSplitList(), sessionRow('another')] });
        expect(hook.getCurrent().projectHeaderGroupKeys).toBe(initial);

        await hook.rerender({ items: [...buildSplitList(), projectHeader(OTHER_PROJECT_KEY, 'inactive')] });
        expect([...hook.getCurrent().projectHeaderGroupKeys].sort()).toEqual([PROJECT_KEY, OTHER_PROJECT_KEY]);
    });

    it('flashes the header it scrolled to three times, once the scroll has arrived', async () => {
        vi.useFakeTimers();
        let arrive = () => {};
        const scrollToIndex = vi.fn(() => new Promise<void>((resolve) => { arrive = resolve; }));
        const hook = await renderGoToProject(buildSplitList(), { current: { scrollToIndex } } as never);
        const { headerBlink } = hook.getCurrent();
        const target = projectHeader(PROJECT_KEY, 'inactive');
        const other = projectHeader(PROJECT_KEY, 'active');
        const seen: boolean[] = [];
        headerBlink.subscribe(() => seen.push(headerBlink.isInverted(target)));

        hook.getCurrent().getRowGoToProjectHandler('server-a:i1')();
        await vi.advanceTimersByTimeAsync(1000);
        expect(seen).toEqual([]);

        arrive();
        await vi.advanceTimersByTimeAsync(0);
        expect(headerBlink.isInverted(target)).toBe(true);
        expect(headerBlink.isInverted(other)).toBe(false);

        await vi.advanceTimersByTimeAsync(2000);
        expect(seen).toEqual([true, false, true, false, true, false]);
        vi.useRealTimers();
    });

    it('jumps without animating and holds one highlight for people who asked for less motion', async () => {
        vi.useFakeTimers();
        reducedMotion.value = true;
        const { scrollToIndex, listRef } = createListRef();
        const hook = await renderGoToProject(buildSplitList(), listRef);
        const { headerBlink } = hook.getCurrent();
        const seen: boolean[] = [];
        headerBlink.subscribe(() => seen.push(headerBlink.isInverted(projectHeader(PROJECT_KEY, 'active'))));

        hook.getCurrent().getRowGoToProjectHandler('server-a:a1')();
        await vi.advanceTimersByTimeAsync(2000);

        expect(scrollToIndex).toHaveBeenCalledWith({ index: 1, animated: false, viewPosition: 0 });
        expect(seen).toEqual([true, false]);
    });

    it('lands the header below whatever covers the top of the list', async () => {
        const { scrollToIndex, listRef } = createListRef();
        const hook = await renderHook(() => useSessionListGoToProject({ items: buildSplitList(), listRef, topInsetPx: 48 }));

        hook.getCurrent().getRowGoToProjectHandler('server-a:a1')();

        expect(scrollToIndex).toHaveBeenCalledWith({ index: 1, animated: true, viewPosition: 0, viewOffset: -48 });
    });

    it('waits to flash until the header is on screen, and gives up waiting eventually', async () => {
        vi.useFakeTimers();
        let visible = { startIndex: 20, endIndex: 30 };
        const list = { scrollToIndex: vi.fn(), computeVisibleIndices: () => visible };
        const hook = await renderGoToProject(buildSplitList(), { current: list } as never);
        const { headerBlink } = hook.getCurrent();
        const target = projectHeader(PROJECT_KEY, 'active');

        hook.getCurrent().getRowGoToProjectHandler('server-a:a1')();
        await vi.advanceTimersByTimeAsync(400);
        expect(headerBlink.isInverted(target)).toBe(false);

        visible = { startIndex: 1, endIndex: 8 };
        await vi.advanceTimersByTimeAsync(60);
        expect(headerBlink.isInverted(target)).toBe(true);

        await vi.advanceTimersByTimeAsync(2000);
        visible = { startIndex: 20, endIndex: 30 };
        const seen: boolean[] = [];
        headerBlink.subscribe(() => seen.push(headerBlink.isInverted(target)));
        hook.getCurrent().getRowGoToProjectHandler('server-a:a1')();
        await vi.advanceTimersByTimeAsync(5000);
        expect(seen).toContain(true);
    });

    it('hands out one stable handler per session', async () => {
        const { listRef } = createListRef();
        const hook = await renderGoToProject(buildSplitList(), listRef);
        const first = hook.getCurrent().getRowGoToProjectHandler('server-a:a1');

        await hook.rerender({ items: [...buildSplitList(), sessionRow('another')] });

        expect(hook.getCurrent().getRowGoToProjectHandler('server-a:a1')).toBe(first);
        expect(hook.getCurrent().getRowGoToProjectHandler('server-a:i1')).not.toBe(first);
    });
});
