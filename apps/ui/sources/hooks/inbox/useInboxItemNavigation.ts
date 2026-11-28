import * as React from 'react';
import { useKeyboardShortcutHandlers } from '@/keyboard/KeyboardShortcutProvider';
import type { KeyboardShortcutDisposition, KeyboardShortcutHandlers } from '@/keyboard/runtime';
import { ESCAPE_LAYER_PRIORITIES, getMaxEscapeKeyBlockerPriority, useEscapeLayer } from '@/keyboard/escape';
import { resolveInboxItemPageRoute } from '@/components/inbox/inboxItemFocus';
import type { InboxItemFocus } from '@/components/inbox/inboxItemFocus';
import { findInboxItemForFocus, moveInboxItem,
    readInboxItemSelectionKey as selectionKey } from '@/components/inbox/inboxItemNavigation';
import { selectInboxItemsForView, type InboxItem, type InboxItemView } from '@/components/inbox/inboxItems';

export type InboxItemTriageVerb = 'settle' | 'snooze' | 'read.toggle' | 'archive';
export type InboxItemTriageActions = Readonly<Partial<Record<InboxItemTriageVerb, (item: InboxItem) => Promise<boolean>>>>;

/** URL selection and explicit mail-key navigation; source owners keep every lifecycle. */
export function useInboxItemNavigation(options: Readonly<{
    items: readonly InboxItem[];
    view: InboxItemView;
    focus: InboxItemFocus | null;
    enabled: boolean;
    select: (focus: InboxItemFocus) => void;
    open: (route: string) => void;
    close: () => void;
    markOpened: (item: InboxItem) => Promise<void>;
    /** Source owners expose only the operations this highlighted item supports. */
    triageActions?: InboxItemTriageActions;
}>): void {
    const current = React.useRef(options);
    current.current = options;
    const focusKey = selectionKey(options.focus);
    // Found once per Inbox change or selection change, not on every render.
    const selected = React.useMemo(() => findInboxItemForFocus(options.items, options.focus),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- the selection is identified by its key, not its object.
        [options.items, focusKey]);
    const openedSelection = React.useRef<string | null>(null);
    // Selection is a real read intent only in the two informational views. Answering remains at the request owner.
    React.useEffect(() => {
        const intent = focusKey ? JSON.stringify([options.view, focusKey]) : null;
        if (intent === null) openedSelection.current = null;
        if (!options.enabled || !selected || selected.view !== options.view || openedSelection.current === intent) return;
        openedSelection.current = intent;
        if (selected.view !== 'needs_you' && !selected.read) void options.markOpened(selected);
    }, [focusKey, options.enabled, options.markOpened, options.view, selected]);

    const navigate = React.useCallback((direction: -1 | 1): KeyboardShortcutDisposition => {
        const active = current.current;
        if (!active.enabled || getMaxEscapeKeyBlockerPriority() > ESCAPE_LAYER_PRIORITIES.pane) return 'pass';
        const items = selectInboxItemsForView(active.items, active.view);
        const focused = findInboxItemForFocus(items, active.focus);
        const next = moveInboxItem(items, focused?.key ?? null, direction);
        if (!next) return 'pass';
        active.select(next.focus);
        return 'handled';
    }, []);
    const open = React.useCallback((): KeyboardShortcutDisposition => {
        const active = current.current;
        if (!active.enabled || getMaxEscapeKeyBlockerPriority() > ESCAPE_LAYER_PRIORITIES.pane) return 'pass';
        const focused = findInboxItemForFocus(active.items.filter(item => item.view === active.view), active.focus);
        if (!focused) return 'pass';
        active.open(active.focus?.kind === 'session' ? resolveInboxItemPageRoute(active.focus) : focused.pageRoute);
        return 'handled';
    }, []);
    const triage = React.useCallback((verb: InboxItemTriageVerb): KeyboardShortcutDisposition => {
        const active = current.current;
        if (!active.enabled || getMaxEscapeKeyBlockerPriority() > ESCAPE_LAYER_PRIORITIES.pane) return 'pass';
        const action = active.triageActions?.[verb];
        const items = selectInboxItemsForView(active.items, active.view);
        const focused = findInboxItemForFocus(items, active.focus);
        if (!focused || !action) return 'pass';
        const next = items[items.indexOf(focused) + 1];
        void action(focused).then(applied => {
            const latest = current.current;
            if (!applied || verb === 'read.toggle' || !latest.enabled || latest.view !== active.view
                || selectionKey(latest.focus) !== selectionKey(focused.focus)) return;
            const survivor = next && findInboxItemForFocus(selectInboxItemsForView(latest.items, latest.view), next.focus);
            if (survivor) latest.select(survivor.focus);
            else latest.close();
        });
        return 'handled';
    }, []);
    const canSettle = Boolean(options.triageActions?.settle);
    const canSnooze = Boolean(options.triageActions?.snooze);
    const canToggleRead = Boolean(options.triageActions?.['read.toggle']);
    const canArchive = Boolean(options.triageActions?.archive);
    const handlers = React.useMemo<KeyboardShortcutHandlers>(() => options.enabled ? {
        'inbox.item.next': () => navigate(1), 'inbox.item.previous': () => navigate(-1), 'inbox.item.open': open,
        'inbox.item.close': () => {
            const active = current.current;
            if (!active.focus || getMaxEscapeKeyBlockerPriority() > ESCAPE_LAYER_PRIORITIES.pane) return 'pass';
            active.close();
            return 'handled';
        },
        ...(canSettle ? { 'inbox.item.settle': () => triage('settle') } : {}),
        ...(canSnooze ? { 'inbox.item.snooze': () => triage('snooze') } : {}),
        ...(canToggleRead ? { 'inbox.item.read.toggle': () => triage('read.toggle') } : {}),
        ...(canArchive ? { 'inbox.item.archive': () => triage('archive') } : {}),
    } : {}, [canArchive, canSettle, canSnooze, canToggleRead, navigate, open, options.enabled, triage]);
    useKeyboardShortcutHandlers(handlers);
    useEscapeLayer({ priority: ESCAPE_LAYER_PRIORITIES.pane, enabled: options.enabled && options.focus !== null,
        onEscape: () => { current.current.close(); } });
}
