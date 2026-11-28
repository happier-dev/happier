import * as React from 'react';
import { I18nManager, Platform } from 'react-native';
import type { ListMultiSelectionStore } from '@happier-dev/plugin-ui/components';
import type { ItemProps } from '@/components/ui/lists/Item';
import { readHappierPointerModifiers, resolveHappierListMultiSelectionKeyboardIntent, resolveHappierListMultiSelectionPointerAction,
    resolveHappierPointerPlatform, parseHappierListMultiSelectionRowSnapshot, HAPPIER_LIST_MULTI_SELECTION_INERT_ROW_SNAPSHOT } from '@happier-dev/plugin-ui/presentation';

const noopSubscribe = () => () => {};

/** A row binds gestures to the shared collection selection owner. */
export function useCollectionRowSelection(store: ListMultiSelectionStore | undefined, id: string) {
    const snapshot = React.useSyncExternalStore(store?.subscribe ?? noopSubscribe,
        () => store?.getRowSnapshot(id) ?? HAPPIER_LIST_MULTI_SELECTION_INERT_ROW_SNAPSHOT);
    const flags = parseHappierListMultiSelectionRowSnapshot(snapshot);
    const platform = resolveHappierPointerPlatform(Platform.OS);
    const onKeyDown: ItemProps['onKeyDown'] = event => {
        if (!store || event.defaultPrevented || event.altKey || event.target && event.currentTarget && event.target !== event.currentTarget) return;
        const current = store.getSnapshot();
        const intent = resolveHappierListMultiSelectionKeyboardIntent({ key: event.key ?? event.nativeEvent?.key ?? '',
            ...readHappierPointerModifiers(event), platform, rtl: I18nManager.isRTL,
            entries: current.visibleOrderedKeys.map(() => ({ disabled: false })),
            currentIndex: current.visibleOrderedKeys.indexOf(current.focusedKey ?? id) });
        if (!intent) return;
        event.preventDefault?.();
        switch (intent.kind) {
            case 'exit': store.exit(); break;
            case 'selectAllVisible': store.selectAllVisible(); break;
            case 'toggleFocused': store.toggle(current.focusedKey ?? id); break;
            case 'extendRange':
                if (!current.anchorKey) store.replaceWith(id);
                store.selectRange(current.visibleOrderedKeys[intent.toIndex]);
                break;
        }
    };
    return { ...flags, onKeyDown,
        onFocus: () => store?.setFocusedKey(id),
        onLongPress: store ? () => store.toggle(id) : undefined,
        selectOnPress: (event: unknown) => {
            if (!store) return false;
            const action = resolveHappierListMultiSelectionPointerAction({ ...readHappierPointerModifiers(event), platform,
                isSelectionMode: store.getSnapshot().isSelectionMode });
            if (action === 'open') return false;
            if (action === 'selectRange') store.selectRange(id); else store.toggle(id);
            return true;
        },
    };
}
