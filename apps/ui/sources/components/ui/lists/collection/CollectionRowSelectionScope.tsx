import * as React from 'react';
import { useHappierCollectionRowFocus, type HappierCollectionRowFocus, type HappierListMultiSelectionStore } from '@happier-dev/plugin-ui/presentation';

export const CollectionRowSelectionContext = React.createContext<Readonly<{
    store: HappierListMultiSelectionStore;
    focus: HappierCollectionRowFocus;
    requestFocus: (key: string) => void;
}> | null>(null);

/** Raw core lists bind their physical rows to the same focus lifecycle as plugin List and Collection. */
export function CollectionRowSelectionScope({ store, onReveal, children }: React.PropsWithChildren<{
    store: HappierListMultiSelectionStore;
    onReveal?: (key: string) => void;
}>) {
    const focus = useHappierCollectionRowFocus();
    const revealRef = React.useRef(onReveal);
    revealRef.current = onReveal;
    const value = React.useMemo(() => ({ store, focus,
        requestFocus: (key: string) => focus.request(key, () => {
            store.setFocusedKey(key);
            revealRef.current?.(key);
        }),
    }), [focus, store]);
    React.useEffect(() => store.subscribe(() => {
        const key = focus.requestedKey();
        if (key === null) return;
        const snapshot = store.getSnapshot();
        if (snapshot.focusedKey !== key || !snapshot.visibleOrderedKeys.includes(key)) focus.abandon();
    }), [focus, store]);
    return <CollectionRowSelectionContext.Provider value={value}>{children}</CollectionRowSelectionContext.Provider>;
}
