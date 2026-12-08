import * as React from 'react';
import { I18nManager, Platform } from 'react-native';
import type { ListMultiSelectionStore } from '@happier-dev/plugin-ui/components';
import { CollectionRowSelectionContext } from './CollectionRowSelectionScope';
import type { HappierFocusable } from '@happier-dev/plugin-ui/presentation';
import type { ItemProps } from '@/components/ui/lists/Item';
import { readHappierPointerModifiers, resolveHappierListMultiSelectionKeyboardIntent, resolveHappierListMultiSelectionPointerAction,
    resolveHappierPointerPlatform, parseHappierListMultiSelectionRowSnapshot, HAPPIER_LIST_MULTI_SELECTION_INERT_ROW_SNAPSHOT } from '@happier-dev/plugin-ui/presentation';

const noopSubscribe = () => () => {};

/** A row binds gestures to the shared collection selection owner. */
export function useCollectionRowSelection(store: ListMultiSelectionStore | undefined, id: string) {
    const context = React.useContext(CollectionRowSelectionContext);
    const binding = context?.store === store ? context : null;
    const pressableRef = React.useCallback((target: HappierFocusable | null) => binding?.focus.register(id, target), [binding, id]);
    const snapshot = React.useSyncExternalStore(store?.subscribe ?? noopSubscribe,
        () => store?.getRowSnapshot(id) ?? HAPPIER_LIST_MULTI_SELECTION_INERT_ROW_SNAPSHOT);
    const flags = parseHappierListMultiSelectionRowSnapshot(snapshot);
    const platform = resolveHappierPointerPlatform(Platform.OS);
    /** Applies the selection intent for this key; true when the key was the selection's. */
    const handleKey = (key: string, event: unknown): boolean => {
        if (!store) return false;
        const current = store.getSnapshot();
        const intent = resolveHappierListMultiSelectionKeyboardIntent({ key,
            ...readHappierPointerModifiers(event), platform, rtl: I18nManager.isRTL,
            entries: current.visibleOrderedKeys.map(key => ({
                disabled: !current.eligibleKeys.has(current.entityKeysByOccurrenceKey?.get(key) ?? key),
            })),
            currentIndex: current.visibleOrderedKeys.indexOf(current.focusedKey ?? id) });
        if (!intent || intent.kind === 'exit' && !current.isSelectionMode) return false;
        switch (intent.kind) {
            case 'exit': store.exit(); break;
            case 'selectAllVisible': store.selectAllVisible(); break;
            case 'toggleFocused': store.toggle(current.focusedKey ?? id); break;
            case 'extendRange': {
                const target = current.visibleOrderedKeys[intent.toIndex];
                if (!current.anchorKey) store.replaceWith(current.focusedKey ?? id);
                store.selectRange(target);
                // The range's moving end is the row the next Shift+Arrow extends from.
                if (binding) binding.requestFocus(target); else store.setFocusedKey(target);
                break;
            }
        }
        return true;
    };
    const onKeyDown: ItemProps['onKeyDown'] = event => {
        if (event.defaultPrevented || event.altKey || event.target && event.currentTarget && event.target !== event.currentTarget) return;
        if (handleKey(event.key ?? event.nativeEvent?.key ?? '', event)) event.preventDefault?.();
    };
    /** The same keys for a row drawn on `HappierPressable`, whose keyboard hook reports whether it took the key. */
    const onPressableKeyDown = (key: string, event: unknown): boolean =>
        (event as { altKey?: boolean } | null)?.altKey !== true && handleKey(key, event);
    return { ...flags, pressableRef, onKeyDown, onPressableKeyDown,
        onFocus: () => { binding?.focus.abandon(); store?.setFocusedKey(id); },
        onLongPress: store ? () => store.toggle(id) : undefined,
        selectOnPress: (event: unknown) => {
            if (!store) return false;
            binding?.focus.abandon();
            const action = resolveHappierListMultiSelectionPointerAction({ ...readHappierPointerModifiers(event), platform,
                isSelectionMode: store.getSnapshot().isSelectionMode });
            if (action === 'open') return false;
            if (action === 'selectRange') store.selectRange(id); else store.toggle(id);
            return true;
        },
    };
}
