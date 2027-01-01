import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { KeyboardShortcutProvider } from '@/keyboard/KeyboardShortcutProvider';
import { ESCAPE_LAYER_PRIORITIES, registerEscapeLayer } from '@/keyboard/escape';
import AnchoredTooltip from '@/components/ui/overlays/AnchoredTooltip';
import type { InboxItem, InboxItemView } from '@/components/inbox/inboxItems';
import type { InboxItemFocus } from '@/components/inbox/inboxItemFocus';
import { useInboxItemNavigation, type InboxItemTriageVerb } from './useInboxItemNavigation';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
// Counts Inbox route derivations; the real route owner still runs underneath.
vi.mock('@/components/inbox/inboxItemFocus', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/inbox/inboxItemFocus')>();
    return { ...actual, createInboxItemRoute: vi.fn(actual.createInboxItemRoute) };
});

const initialSettings = storage.getState().settings;
const opened: string[] = [];
const read: string[] = [];
const triaged: Array<Readonly<{ key: string; action: string }>> = [];
let completeTriage: (action: string) => Promise<boolean> = async () => true;
const initialItems: readonly InboxItem[] = ['first', 'next', 'update', 'mention'].map((id, index) => ({
    key: id, producer: 'live', type: index < 2 ? 'decision' : index === 2 ? 'update' : 'mention',
    view: index < 2 ? 'needs_you' : index === 2 ? 'updates' : 'mentions', title: id, context: null, createdAt: 1,
    read: false, source: { kind: 'session', serverId: 'home-a', id },
    focus: { kind: 'session', serverId: 'home-a', id }, pageRoute: `/session/${id}?serverId=home-a`,
}));
let state: Readonly<{ focus: InboxItemFocus | null; setFocus: React.Dispatch<React.SetStateAction<InboxItemFocus | null>>;
    setItems: React.Dispatch<React.SetStateAction<readonly InboxItem[]>>; setView: React.Dispatch<React.SetStateAction<InboxItemView>>;
    setSelectedResolved: React.Dispatch<React.SetStateAction<boolean>> }> | null = null;

function Probe() {
    const [items, setItems] = React.useState(initialItems);
    const [focus, setFocus] = React.useState<InboxItemFocus | null>(null);
    const [view, setView] = React.useState<InboxItemView>('needs_you');
    const [selectedResolved, setSelectedResolved] = React.useState(false);
    const close = React.useCallback(() => setFocus(null), []);
    const open = React.useCallback((route: string) => { opened.push(route); }, []);
    const markOpened = React.useCallback(async (item: InboxItem) => {
        read.push(item.key);
        setItems(items => items.map(row => row.key === item.key ? { ...row, read: true } : row));
    }, []);
    const triageItem = async (item: InboxItem, action: InboxItemTriageVerb) => {
        triaged.push({ key: item.key, action });
        const applied = await completeTriage(action);
        if (applied && action === 'read.toggle') {
            setItems(items => items.map(row => row.key === item.key ? { ...row, read: !row.read } : row));
        }
        return applied;
    };
    useInboxItemNavigation({ items, view, focus, enabled: true, select: setFocus, close, open, markOpened,
        ...{ selectedResolved }, triageActions: {
            settle: item => triageItem(item, 'settle'), snooze: item => triageItem(item, 'snooze'),
            'read.toggle': item => triageItem(item, 'read.toggle'), archive: item => triageItem(item, 'archive'),
        } });
    state = { focus, setFocus, setItems, setView, setSelectedResolved };
    return null;
}

function key(key: string, overrides: Record<string, unknown> = {}) {
    const event = new Event('keydown', { cancelable: true });
    // Node's generic Event has none of KeyboardEvent's modifier defaults.
    for (const [name, value] of Object.entries({ key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
        altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false, ...overrides })) {
        Object.defineProperty(event, name, { value });
    }
    window.dispatchEvent(event);
}

describe('Inbox selection through the shared keyboard runtime', () => {
    beforeEach(() => {
        opened.length = 0; read.length = 0; triaged.length = 0; state = null;
        completeTriage = async () => true;
        vi.stubGlobal('window', new EventTarget());
        vi.stubGlobal('navigator', { platform: 'Linux' });
        storage.setState({ settings: { ...initialSettings, keyboardSingleKeyShortcutsEnabled: true } });
    });
    afterEach(() => { standardCleanup(); vi.unstubAllGlobals(); storage.setState({ settings: initialSettings }); });

    it('moves past a folded child once and keeps identical Session ids on different Homes distinct', async () => {
        await renderScreen(<KeyboardShortcutProvider handlers={{}}><Probe /></KeyboardShortcutProvider>);
        const child = initialItems[0]!;
        await act(async () => state!.setItems([
            { ...child, key: 'held-workflow', source: { kind: 'workflow_run', serverId: 'home-a', id: 'run' } },
            child,
            { ...child, key: 'other-home', source: { ...child.source, serverId: 'home-b' },
                focus: { kind: 'session', serverId: 'home-b', id: child.focus.id }, pageRoute: '/session/first?serverId=home-b' },
            initialItems[1]!,
        ]));
        await act(async () => key('ArrowDown'));
        expect(state?.focus).toEqual(child.focus);
        await act(async () => key('ArrowDown'));
        expect(state?.focus).toEqual({ kind: 'session', serverId: 'home-b', id: child.focus.id });
        await act(async () => key('ArrowDown'));
        expect(state?.focus).toEqual(initialItems[1]!.focus);
        await act(async () => key('ArrowUp'));
        await act(async () => key('Enter'));
        expect(opened).toEqual(['/session/first?serverId=home-b']);
        await act(async () => key('ArrowUp'));
        await act(async () => key('u'));
        expect(triaged).toEqual([{ key: child.key, action: 'read.toggle' }]);
    });

    it('moves on from the button that takes focus in an opened item, and leaves the keys to a slider', async () => {
        await renderScreen(<KeyboardShortcutProvider handlers={{}}><Probe /></KeyboardShortcutProvider>);
        const focused = (role: string) => ({ target: { nodeType: 1, tagName: role === 'button' ? 'BUTTON' : 'DIV',
            closest: (selector: string) => selector.includes(`[role="${role}"]`) ? {} : null, getAttribute: () => null,
            checkVisibility: () => true } });
        await act(async () => key('ArrowDown'));
        await act(async () => key('ArrowDown', focused('button')));
        expect(state?.focus?.id).toBe('next');
        await act(async () => key('ArrowUp', focused('slider')));
        expect(state?.focus?.id).toBe('next');
        await act(async () => key('ArrowUp', focused('button')));
        expect(state?.focus?.id).toBe('first');
        await act(async () => key('Enter', focused('button')));
        expect(opened).toEqual([]);
        // Enter chooses an answer of the question in the pane; it doesn't open the item's page.
        for (const choice of ['radio', 'checkbox']) await act(async () => key('Enter', focused(choice)));
        expect(opened).toEqual([]);
        await act(async () => key('e', focused('button')));
        expect(triaged).toEqual([{ key: 'first', action: 'settle' }]);
    });

    it('keeps moving while the tooltip of the button in focus is open', async () => {
        const anchorRef = React.createRef<never>();
        await renderScreen(<KeyboardShortcutProvider handlers={{}}><Probe />
            <AnchoredTooltip anchorRef={anchorRef} label="Important" /></KeyboardShortcutProvider>);
        await act(async () => key('ArrowDown'));
        await act(async () => key('ArrowDown'));
        expect(state?.focus?.id).toBe('next');
    });

    it('leaves a letter key to the Session row in focus while an item is open', async () => {
        const toggled = vi.fn();
        await renderScreen(<KeyboardShortcutProvider handlers={{ 'sessions.triage.toggleRead': toggled }}><Probe /></KeyboardShortcutProvider>);
        await act(async () => key('ArrowDown'));
        await act(async () => key('u'));
        expect(toggled).toHaveBeenCalledTimes(1);
        expect(triaged).toEqual([]);
    });

    it('keeps local navigation available and respects the letter-key preference', async () => {
        storage.setState({ settings: { ...initialSettings, keyboardSingleKeyShortcutsEnabled: false } });
        await renderScreen(<KeyboardShortcutProvider handlers={{}}><Probe /></KeyboardShortcutProvider>);
        await act(async () => key('ArrowDown'));
        expect(state?.focus?.id).toBe('first');
        await act(async () => key('j'));
        expect(state?.focus?.id).toBe('first');
        await act(async () => key('Enter'));
        expect(opened).toEqual(['/session/first?serverId=home-a']);
        await act(async () => {
            storage.setState({ settings: { ...storage.getState().settings,
                keyboardShortcutDisabledCommandIdsV1: ['inbox.item.next', 'inbox.item.close'] } });
        });
        await act(async () => key('ArrowDown'));
        expect(state?.focus?.id).toBe('first');
        await act(async () => key('Escape'));
        expect(state?.focus?.id).toBe('first');
        await act(async () => {
            storage.setState({ settings: { ...storage.getState().settings, keyboardSingleKeyShortcutsEnabled: true,
                keyboardShortcutDisabledCommandIdsV1: [] } });
        });
        await act(async () => key('j'));
        expect(state?.focus?.id).toBe('next');
        await act(async () => key('Escape'));
        expect(state?.focus).toBeNull();
    });

    it.each([['e', 'settle'], ['h', 'snooze'], ['#', 'archive']] as const)(
        'applies %s to the highlighted item and advances only after completion', async (binding, action) => {
            let finish!: (applied: boolean) => void;
            completeTriage = () => new Promise(resolve => { finish = resolve; });
            await renderScreen(<KeyboardShortcutProvider handlers={{}}><Probe /></KeyboardShortcutProvider>);
            await act(async () => key('j'));
            await act(async () => key(binding));
            expect(triaged).toEqual([{ key: 'first', action }]);
            expect(state?.focus?.id).toBe('first');
            // A settled row can leave the list before its Action finishes.
            await act(async () => state!.setItems(items => items.filter(row => row.key !== 'first')));
            await act(async () => finish(true));
            expect(state?.focus?.id).toBe('next');
        },
    );

    it('keeps read toggles, canceled actions and a newer user selection in place', async () => {
        await renderScreen(<KeyboardShortcutProvider handlers={{}}><Probe /></KeyboardShortcutProvider>);
        await act(async () => key('j'));
        await act(async () => key('u'));
        expect(triaged).toEqual([{ key: 'first', action: 'read.toggle' }]);
        expect(state?.focus?.id).toBe('first');
        completeTriage = async () => false;
        await act(async () => key('e'));
        expect(state?.focus?.id).toBe('first');
        await act(async () => state!.setItems(items => [...items, { ...initialItems[0]!, key: 'last',
            focus: { kind: 'session', serverId: 'home-a', id: 'last' } }]));
        let finish!: (applied: boolean) => void;
        completeTriage = () => new Promise(resolve => { finish = resolve; });
        await act(async () => key('h'));
        await act(async () => { key('j'); });
        await act(async () => { key('j'); });
        await act(async () => finish(true));
        expect(state?.focus?.id).toBe('last');
    });

    it('closes a completed last item and does not triage while a modal holds focus', async () => {
        await renderScreen(<KeyboardShortcutProvider handlers={{}}><Probe /></KeyboardShortcutProvider>);
        await act(async () => state!.setItems([initialItems[0]!]));
        await act(async () => key('j'));
        const removeModal = registerEscapeLayer({ priority: ESCAPE_LAYER_PRIORITIES.modal, onEscape: () => {} });
        try { await act(async () => key('e')); expect(triaged).toEqual([]); }
        finally { removeModal(); }
        await act(async () => key('e'));
        expect(triaged).toEqual([{ key: 'first', action: 'settle' }]);
        expect(state?.focus).toBeNull();
    });

    it('does not automatically read an informational item again after explicitly marking it unread', async () => {
        await renderScreen(<KeyboardShortcutProvider handlers={{}}><Probe /></KeyboardShortcutProvider>);
        await act(async () => { state!.setView('updates'); state!.setFocus(initialItems[2]!.focus); });
        expect(read).toEqual(['update']);
        await act(async () => key('u'));
        expect(triaged).toEqual([{ key: 'update', action: 'read.toggle' }]);
        expect(read).toEqual(['update']);
    });

    it('moves selection, opens the full page and closes without reading Needs you or stealing an editor/modal key', async () => {
        await renderScreen(<KeyboardShortcutProvider handlers={{}}><Probe /></KeyboardShortcutProvider>);
        await act(async () => key('ArrowDown'));
        expect(state?.focus?.id).toBe('first');
        await act(async () => key('j'));
        expect(state?.focus?.id).toBe('next');
        await act(async () => key('Enter'));
        expect(opened).toEqual(['/session/next?serverId=home-a']);
        expect(read).toEqual([]);
        await act(async () => { key('k', { target: { tagName: 'TEXTAREA' } }); key('k', { isComposing: true }); });
        expect(state?.focus?.id).toBe('next');
        const removeModal = registerEscapeLayer({ priority: ESCAPE_LAYER_PRIORITIES.modal, onEscape: () => {} });
        try {
            await act(async () => { key('k'); key('Escape'); });
            expect(state?.focus?.id).toBe('next');
        } finally { removeModal(); }
        await act(async () => key('Escape'));
        expect(state?.focus).toBeNull();
    });

    it('keeps a resolved detail selected until the person moves on; informational opens read only the selected row', async () => {
        await renderScreen(<KeyboardShortcutProvider handlers={{}}><Probe /></KeyboardShortcutProvider>);
        await act(async () => key('ArrowDown'));
        await act(async () => {
            state!.setSelectedResolved(true);
            state!.setItems(items => items.map(row => row.key === 'first' ? { ...row, type: 'update', view: 'updates' } : row));
        });
        expect(state?.focus?.id).toBe('first');
        await act(async () => key('j'));
        expect(state?.focus?.id).toBe('next');
        expect(read).toEqual([]);
        await act(async () => { state!.setView('updates'); state!.setFocus(initialItems[2]!.focus); });
        expect(read).toEqual(['update']);
        await act(async () => state!.setItems(items => items.filter(row => row.key !== 'update')));
        expect(state?.focus?.id).toBe('update');
        await act(async () => { state!.setView('mentions'); state!.setFocus(initialItems[3]!.focus); });
        expect(read).toEqual(['update', 'mention']);
        await act(async () => state!.setItems(items => items.filter(row => row.key !== 'mention')));
        expect(state?.focus?.id).toBe('mention');
    });

    it('keeps the selected request through hydration gaps and a confirmed answer until Next item', async () => {
        await renderScreen(<KeyboardShortcutProvider handlers={{}}><Probe /></KeyboardShortcutProvider>);
        await act(async () => key('ArrowDown'));
        await act(async () => state!.setItems(items => items.filter(row => row.key !== 'first')));
        expect(state?.focus?.id).toBe('first');
        await act(async () => state!.setItems(initialItems));
        expect(state?.focus?.id).toBe('first');
        await act(async () => state!.setItems(items => items.filter(row => row.key !== 'first')));
        expect(state?.focus?.id).toBe('first');
        await act(async () => state!.setSelectedResolved(true));
        expect(state?.focus?.id).toBe('first');
        await act(async () => key('j'));
        expect(state?.focus?.id).toBe('next');
        expect(read).toEqual([]);
    });

    it('consumes an answered selection with no survivor instead of opening a later arrival', async () => {
        await renderScreen(<KeyboardShortcutProvider handlers={{}}><Probe /></KeyboardShortcutProvider>);
        await act(async () => key('ArrowDown'));
        await act(async () => { state!.setItems([]); state!.setSelectedResolved(true); });
        expect(state?.focus?.id).toBe('first');
        await act(async () => state!.setItems([initialItems[1]!]));
        expect(state?.focus?.id).toBe('first');
    });
    it('finds the selected row without deriving a route per Inbox row on every render', async () => {
        const { createInboxItemRoute } = await import('@/components/inbox/inboxItemFocus');
        const routes = vi.mocked(createInboxItemRoute);
        await renderScreen(<KeyboardShortcutProvider handlers={{}}><Probe /></KeyboardShortcutProvider>);
        const many: readonly InboxItem[] = Array.from({ length: 200 }, (_, index) => ({ ...initialItems[0]!, key: `row-${index}`,
            title: `row-${index}`, source: { kind: 'session', serverId: 'home-a', id: `row-${index}` },
            focus: { kind: 'session', serverId: 'home-a', id: `row-${index}` } }));
        await act(async () => state!.setItems(many));
        routes.mockClear();
        // Renders with nothing selected never derive a route.
        for (const resolved of [true, false, true]) await act(async () => state!.setSelectedResolved(resolved));
        const unselected = routes.mock.calls.length;
        await act(async () => state!.setFocus({ kind: 'session', serverId: 'home-a', id: 'row-150' }));
        routes.mockClear();
        // A selection is found once per Inbox change: a re-render derives only the selection's own key, never one per row.
        for (const resolved of [false, true, false]) await act(async () => state!.setSelectedResolved(resolved));
        expect(unselected).toBe(0);
        expect(routes.mock.calls.length).toBeLessThanOrEqual(3 * 3);
        await act(async () => key('ArrowDown'));
        expect(state?.focus?.id).toBe('row-151');
    });
});
