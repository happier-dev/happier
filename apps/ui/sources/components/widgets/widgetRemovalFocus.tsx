import * as React from 'react';
import type { WidgetLayoutItemV1 } from '@happier-dev/protocol/widgets';

import { readDocumentFocusReturnTarget, restoreFocusToBestTarget, type FocusReturnRef, type FocusReturnTarget } from '@/keyboard/focusReturn';

/**
 * Where focus goes when a person removes a card from its own menu: that menu leaves with the card, so the next card's
 * menu takes the focus, else the previous one's, else the surface's Add. Every surface that lists cards provides
 * its order here; every card and group menu takes part through `useWidgetMenuFocus`.
 */
type WidgetRemovalFocus = Readonly<{
    register: (id: string, target: FocusReturnTarget) => void;
    leaving: (id: string) => void;
}>;

const WidgetRemovalFocusContext = React.createContext<WidgetRemovalFocus | null>(null);

/** The menus of a layout in reading order: a group's own, then its widgets'. */
export function listWidgetMenuIds(items: readonly WidgetLayoutItemV1[]): string[] {
    return items.flatMap(item => item.kind === 'group' ? [item.id, ...item.children.map(child => child.instance.id)] : [item.instance.id]);
}

export function WidgetRemovalFocusProvider(props: Readonly<{
    /** The drawn cards' ids in reading order; null while the layout is not known. */
    order: readonly string[] | null;
    fallbackRef: FocusReturnRef;
    children: React.ReactNode;
}>) {
    const { order, fallbackRef } = props;
    const [state] = React.useState(() => ({
        order,
        menus: new Map<string, FocusReturnTarget>(),
        removed: null as Readonly<{ id: string; order: readonly string[] }> | null,
    }));
    const [value] = React.useState<WidgetRemovalFocus>(() => ({
        register: (id, target) => { if (target) state.menus.set(id, target); else state.menus.delete(id); },
        leaving: id => { state.removed = state.order ? { id, order: state.order } : null; },
    }));
    React.useEffect(() => {
        state.order = order;
        const removed = state.removed;
        if (!removed || !order || order.includes(removed.id)) return;
        state.removed = null;
        // The write takes a moment: a person who has moved on in the meantime keeps their place.
        if (typeof document !== 'undefined' && readDocumentFocusReturnTarget(document)) return;
        const at = removed.order.indexOf(removed.id);
        const next = [...removed.order.slice(at + 1), ...removed.order.slice(0, at).reverse()].find(id => state.menus.has(id));
        restoreFocusToBestTarget({ current: next === undefined ? null : state.menus.get(next) }, fallbackRef);
    }, [fallbackRef, order, state]);
    return <WidgetRemovalFocusContext.Provider value={value}>{props.children}</WidgetRemovalFocusContext.Provider>;
}

/** One card's or group's menu: `ref` goes on its trigger, and `leaving` runs as its Remove is chosen. */
export function useWidgetMenuFocus(id: string) {
    const surface = React.useContext(WidgetRemovalFocusContext);
    return React.useMemo(() => ({
        ref: (target: FocusReturnTarget) => surface?.register(id, target),
        leaving: () => surface?.leaving(id),
    }), [id, surface]);
}
