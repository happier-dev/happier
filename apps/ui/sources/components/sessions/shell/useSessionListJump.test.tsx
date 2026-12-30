// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { storage } from '@/sync/domains/state/storage';
import { KeyboardShortcutProvider, useKeyboardShortcutHandlers } from '@/keyboard/KeyboardShortcutProvider';
import { buildVisibleSessionNavigationEntries } from '@/sync/domains/session/navigation/sessionNavigationOrder';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { createSessionListSelectionStore, SessionListSelectionStoreProvider,
    useOptionalSessionListJumpActive, useSessionListSelectionState } from './selection/SessionListSelectionContext';
import { useSessionListJump } from './useSessionListJump';
import { useSessionListVirtualizedProjection } from './useSessionListVirtualizedProjection';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'web' } });
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

const items: readonly SessionListIndexItem[] = [
    { type: 'header', title: 'Today', headerKind: 'date', groupKey: 'group' },
    ...Array.from({ length: 1000 }, (_, i): SessionListIndexItem => ({ type: 'session', sessionId: String(i), serverId: 'home', groupKey: 'group' })),
];
const entries = buildVisibleSessionNavigationEntries(items);

function key(type: 'keydown' | 'keyup', value: string, modifiers: KeyboardEventInit = {}) {
    document.querySelector('textarea')!.dispatchEvent(new KeyboardEvent(type, {
        key: value, code: value === 'Tab' ? 'Tab' : value, bubbles: true, cancelable: true, ...modifiers,
    }));
}

async function setup(options: Readonly<{ older?: boolean; expanded?: boolean }> = {}) {
    const navigate = vi.fn();
    const scrollToIndex = vi.fn();
    const renders = new Map<string, number>();
    const visibleIndices = new Set([entries[0]!.index, entries[1]!.index]);
    let shellRenders = 0;
    let activate = (_index: number) => {};
    const store = createSessionListSelectionStore({ scopeKey: 'jump', visibleOrderedKeys: entries.map(e => e.occurrenceKey!) });
    const olderRows = options.older ? new Map([['group', { rows: items.filter((item): item is Extract<SessionListIndexItem, { type: 'session' }> => (
        item.type === 'session' && (item.sessionId === '1' || item.sessionId === '2')
    )) }]]) : null;
    const expandedOlderGroups = new Set(options.expanded ? ['group'] : []);
    function Row({ index, open }: { index: number; open: boolean }) {
        const active = useOptionalSessionListJumpActive(entries[index]!.occurrenceKey!, open);
        renders.set(String(index), (renders.get(String(index)) ?? 0) + 1);
        return React.createElement('Row', { testID: `row-${index}`, active });
    }
    function Shell() {
        shellRenders++;
        const [activeIndex, setActiveIndex] = React.useState(0);
        activate = setActiveIndex;
        const projection = useSessionListVirtualizedProjection({ renderedListItems: items, scopeListItems: items, olderRows,
            expandedOlderGroups, isSidebar: true, showSessionSections: true });
        const renderedIds = new Set(projection.nodes.map(node => node.id));
        const navigationEntries = React.useMemo(() => buildVisibleSessionNavigationEntries(projection.navigationItems), [projection.navigationItems]);
        useSessionListSelectionState();
        const visibleCursorRef = React.useRef<string | null>(null);
        const mruCursorRef = React.useRef<string | null>(null);
        const jump = useSessionListJump({ enabled: true, activeSessionKey: entries[activeIndex]!.sessionKey,
            visibleEntries: navigationEntries, mruOrder: entries.slice(0, 4).map(e => e.sessionKey),
            visibleCursorRef, mruCursorRef, selectionStore: store, navigate, scrollToIndex,
            isIndexViewable: (index: number) => visibleIndices.has(index) });
        useKeyboardShortcutHandlers({
            'session.visible.next': () => jump.visible('next'),
            'session.visible.previous': () => jump.visible('previous'),
            'session.mru.next': () => jump.mru('previous'),
            'session.mru.previous': () => jump.mru('next'),
        });
        return <>{entries.map((entry, index) => renderedIds.has(entry.occurrenceKey!)
            ? <Row key={index} index={index} open={index === activeIndex} /> : null)}</>;
    }
    const screen = await renderScreen(<KeyboardShortcutProvider handlers={{}}>
        <SessionListSelectionStoreProvider store={store}><Shell /></SessionListSelectionStoreProvider>
    </KeyboardShortcutProvider>);
    return { screen, navigate, scrollToIndex, renders, store, visibleIndices,
        activate: (index: number) => activate(index), shellRenders: () => shellRenders };
}

describe('session list held jump', () => {
    const initialSettings = storage.getState().settings;
    beforeEach(() => {
        vi.stubGlobal('navigator', { platform: 'Win32' });
        document.body.innerHTML = '<textarea data-testid="session-composer-input">draft</textarea>';
        document.querySelector('textarea')!.focus();
        storage.setState({ settings: { ...initialSettings, keyboardShortcutOverridesV1: {
            'session.mru.next': [{ binding: 'Ctrl+Tab', allowInEditable: true }],
            'session.mru.previous': [{ binding: 'Ctrl+Shift+Tab', allowInEditable: true }],
        } } });
    });
    afterEach(async () => { await standardCleanup(); storage.setState({ settings: initialSettings }); vi.unstubAllGlobals(); });

    it('steps repeat cursor paint locally and opens exactly once on Alt release', async () => {
        const { screen, navigate, scrollToIndex, renders, shellRenders, activate, store } = await setup();
        const initialRenders = shellRenders();
        renders.clear();
        await act(async () => { key('keydown', 'ArrowDown', { altKey: true }); });
        expect(navigate).not.toHaveBeenCalled();
        expect(screen.findByProps({ testID: 'row-0' }).props.active).toBe(false);
        expect(screen.findByProps({ testID: 'row-1' }).props.active).toBe(true);
        expect([...renders.keys()].sort()).toEqual(['0', '1']);
        renders.clear();
        await act(async () => { key('keydown', 'ArrowDown', { altKey: true, repeat: true }); });
        expect([...renders.keys()].sort()).toEqual(['1', '2']);
        for (let i = 0; i < 18; i++) await act(async () => { key('keydown', 'ArrowDown', { altKey: true, repeat: true }); });
        expect(shellRenders()).toBe(initialRenders);
        expect(navigate).not.toHaveBeenCalled();
        expect(scrollToIndex).toHaveBeenLastCalledWith(entries[20]!.index);
        await act(async () => { key('keyup', 'Alt'); });
        expect(navigate).toHaveBeenCalledExactlyOnceWith(entries[20]);
        expect(screen.findByProps({ testID: 'row-20' }).props.active).toBe(true);
        expect(screen.findByProps({ testID: 'row-0' }).props.active).toBe(false);
        await act(async () => { activate(20); });
        expect(screen.findByProps({ testID: 'row-20' }).props.active).toBe(true);
        expect(store.getJumpRowActive(entries[20]!.occurrenceKey!)).toBeNull();
        await act(async () => { key('keyup', 'Alt'); window.dispatchEvent(new Event('blur')); });
        expect(navigate).toHaveBeenCalledTimes(1);
        expect(document.querySelector('textarea')!.value).toBe('draft');
    });

    it('cancels on Escape, restores open paint, and starts the next jump from the open session', async () => {
        const { screen, navigate } = await setup();
        await act(async () => {
            key('keydown', 'ArrowDown', { altKey: true });
            key('keydown', 'ArrowDown', { altKey: true, repeat: true });
            key('keydown', 'Escape', { altKey: true });
            key('keyup', 'Alt');
        });
        expect(navigate).not.toHaveBeenCalled();
        expect(screen.findByProps({ testID: 'row-0' }).props.active).toBe(true);
        expect(screen.findByProps({ testID: 'row-1' }).props.active).toBe(false);
        await act(async () => { key('keydown', 'ArrowDown', { altKey: true }); key('keyup', 'Alt'); });
        expect(navigate).toHaveBeenCalledExactlyOnceWith(entries[1]);
    });

    it('keeps in-view rows in place and reveals the cursor only when it leaves the viewport', async () => {
        const { scrollToIndex } = await setup();
        await act(async () => { key('keydown', 'ArrowDown', { altKey: true }); });
        expect(scrollToIndex).not.toHaveBeenCalled();
        await act(async () => { key('keydown', 'ArrowDown', { altKey: true, repeat: true }); });
        expect(scrollToIndex).toHaveBeenCalledExactlyOnceWith(entries[2]!.index);
    });

    it('releases committed paint when a superseding route activates', async () => {
        const { screen, activate, store } = await setup();
        await act(async () => { key('keydown', 'ArrowDown', { altKey: true }); key('keyup', 'Alt'); });
        expect(screen.findByProps({ testID: 'row-1' }).props.active).toBe(true);
        await act(async () => { activate(3); });
        expect(screen.findByProps({ testID: 'row-1' }).props.active).toBe(false);
        expect(screen.findByProps({ testID: 'row-3' }).props.active).toBe(true);
        expect(store.getJumpRowActive(entries[1]!.occurrenceKey!)).toBeNull();
    });

    it('walks only emitted rows while Older sessions is collapsed, and includes its rows when expanded', async () => {
        const collapsed = await setup({ older: true });
        expect(collapsed.screen.findByTestId('row-1')).toBeNull();
        await act(async () => { key('keydown', 'ArrowDown', { altKey: true }); key('keyup', 'Alt'); });
        expect(collapsed.navigate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: '3' }));
        collapsed.navigate.mockClear();
        await act(async () => { key('keydown', 'Tab', { ctrlKey: true }); key('keyup', 'Control'); });
        expect(collapsed.navigate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: '3' }));
        await collapsed.screen.unmount();
        const expanded = await setup({ older: true, expanded: true });
        expect(expanded.screen.findByTestId('row-1')).not.toBeNull();
        await act(async () => { key('keydown', 'ArrowDown', { altKey: true }); key('keyup', 'Alt'); });
        expect(expanded.navigate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: '1' }));
    });

    it('settles visible and MRU jumps on blur, with no second open on a late release', async () => {
        const { navigate } = await setup();
        await act(async () => { key('keydown', 'ArrowDown', { altKey: true }); window.dispatchEvent(new Event('blur')); key('keyup', 'Alt'); });
        expect(navigate).toHaveBeenCalledExactlyOnceWith(entries[1]);
        navigate.mockClear();
        await act(async () => { key('keydown', 'Tab', { ctrlKey: true }); key('keydown', 'Tab', { ctrlKey: true, repeat: true }); });
        expect(navigate).not.toHaveBeenCalled();
        await act(async () => { window.dispatchEvent(new Event('blur')); key('keyup', 'Control'); });
        expect(navigate).toHaveBeenCalledExactlyOnceWith(entries[2]);
    });

    it('walks MRU forward and backward without opening until Control is released', async () => {
        const { navigate } = await setup();
        for (let i = 0; i < 3; i++) await act(async () => { key('keydown', 'Tab', { ctrlKey: true, repeat: i > 0 }); });
        await act(async () => { key('keydown', 'Tab', { ctrlKey: true, shiftKey: true }); key('keyup', 'Shift', { ctrlKey: true }); });
        expect(navigate).not.toHaveBeenCalled();
        await act(async () => { key('keyup', 'Control'); });
        expect(navigate).toHaveBeenCalledExactlyOnceWith(entries[2]);
    });

    it('cancels unmounted gestures without opening a session', async () => {
        const { screen, navigate, store } = await setup();
        await act(async () => { key('keydown', 'ArrowDown', { altKey: true }); });
        await screen.unmount();
        key('keyup', 'Alt');
        expect(navigate).not.toHaveBeenCalled();
        expect(store.getJumpRowActive(entries[1]!.occurrenceKey!)).toBeNull();
    });

    it('clears paint after same-session settlement and committed-jump unmount', async () => {
        const { screen, navigate, store } = await setup();
        await act(async () => { key('keydown', 'ArrowUp', { altKey: true }); key('keyup', 'Alt'); });
        expect(navigate).toHaveBeenCalledExactlyOnceWith(entries[0]);
        expect(store.getJumpRowActive(entries[0]!.occurrenceKey!)).toBeNull();
        await act(async () => { key('keydown', 'ArrowDown', { altKey: true }); key('keyup', 'Alt'); });
        expect(store.getJumpRowActive(entries[1]!.occurrenceKey!)).toBe(true);
        await screen.unmount();
        expect(store.getJumpRowActive(entries[1]!.occurrenceKey!)).toBeNull();
    });
});
