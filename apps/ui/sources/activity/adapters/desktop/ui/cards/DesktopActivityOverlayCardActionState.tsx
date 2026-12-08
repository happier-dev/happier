import * as React from 'react';
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { DesktopActivityOverlayActionDescriptor } from '../shared/desktopActivityOverlayUiModel';

type CardActionState = Readonly<{
    /** What settled the ask: the chosen words and, for a permission choice, its kind (an allow or a refusal). */
    answer: Readonly<{ label: string; choiceKind: DesktopActivityOverlayActionDescriptor['choiceKind'] | null }> | null;
    /** The choice in flight: from its press until it settles or fails, the ask no longer waits on the person. */
    sending: Readonly<{ actionId: string; atMs: number }> | null;
    failure: Readonly<{ action: DesktopActivityOverlayActionDescriptor; label: string; errorCode?: string }> | null;
    freeAnswerOpen: boolean;
    freeAnswer: string;
}>;
const EMPTY: CardActionState = { answer: null, sending: null, failure: null, freeAnswerOpen: false, freeAnswer: '' };
type InventoryState = Readonly<Record<string, CardActionState>>;
const CardActionStateContext = React.createContext<StoreApi<InventoryState> | null>(null);

/** Interactive state lives as long as its card inventory, independently of recycled rows. */
export function DesktopActivityOverlayCardActionStateProvider(props: React.PropsWithChildren<Readonly<{
    cards: readonly Readonly<{ id: string }>[];
}>>): React.ReactElement {
    const [store] = React.useState(() => createStore<InventoryState>(() => ({})));
    React.useEffect(() => {
        const ids = new Set(props.cards.map(card => card.id));
        const state = store.getState();
        const entries = Object.entries(state).filter(([id]) => ids.has(id));
        if (entries.length !== Object.keys(state).length) store.setState(Object.fromEntries(entries), true);
    }, [props.cards, store]);
    return <CardActionStateContext.Provider value={store}>{props.children}</CardActionStateContext.Provider>;
}

export function useDesktopActivityOverlayCardActionState(cardId: string) {
    const store = React.useContext(CardActionStateContext);
    if (!store) throw new Error('Card actions require their overlay inventory');
    const state = useStore(store, values => values[cardId] ?? EMPTY);
    const update = React.useCallback((patch: Partial<CardActionState>) => {
        store.setState(values => ({ [cardId]: { ...(values[cardId] ?? EMPTY), ...patch } }));
    }, [cardId, store]);
    return { state, update };
}

/**
 * When the person answered this ask: the press time of the choice that is sending or has settled, else null while it
 * still waits on them. The wait stops there (the counterpart of the island's `Text(timerInterval:pauseTime:)`).
 */
export function useDesktopActivityOverlayCardAnsweredAtMs(cardId: string): number | null {
    const store = React.useContext(CardActionStateContext);
    if (!store) throw new Error('Card actions require their overlay inventory');
    return useStore(store, values => values[cardId]?.sending?.atMs ?? null);
}

/** Whether every one of these asks has settled, so their asker no longer waits on the person. */
export function useDesktopActivityOverlayCardsSettled(cardIds: readonly string[]): boolean {
    const store = React.useContext(CardActionStateContext);
    if (!store) throw new Error('Card actions require their overlay inventory');
    return useStore(store, values => cardIds.length > 0 && cardIds.every(id => values[id]?.answer != null));
}
