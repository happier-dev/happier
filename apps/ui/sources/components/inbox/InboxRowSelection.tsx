import * as React from 'react';
import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_WORK_PANE_METRICS, type HappierListMultiSelectionStore } from '@happier-dev/plugin-ui/presentation';
import { useCollectionRowSelection } from '@/components/ui/lists/collection/useCollectionRowSelection';

import type { InboxItem } from './inboxItems';

type InboxRowSelectionBinding = Readonly<{ store: HappierListMultiSelectionStore; key: string }>;
const InboxRowSelectionContext = React.createContext<InboxRowSelectionBinding | null>(null);

/**
 * Binds the row inside to the Inbox selection, as a Collection row is bound to its list's: the row draws
 * the selection itself (the selected fill, a checkbox in its mark slot while a set is being built), so the
 * scope adds no box or control of its own. Rows subscribe locally; selecting one does not rebuild the Inbox.
 */
export function InboxRowSelectionScope({ item, store, children }: React.PropsWithChildren<{ item: Pick<InboxItem, 'key'>; store: HappierListMultiSelectionStore }>) {
    const binding = React.useMemo(() => ({ store, key: item.key }), [store, item.key]);
    return <InboxRowSelectionContext.Provider value={binding}>{children}</InboxRowSelectionContext.Provider>;
}

/** The enclosing Inbox row's selection, through the Collection row owner; inert outside the Inbox list. */
export function useInboxRowSelection() {
    const binding = React.useContext(InboxRowSelectionContext);
    return useCollectionRowSelection(binding?.store, binding?.key ?? '');
}

/** While rows are being picked, a row's own controls rest: a press anywhere on the row picks it. */
export function InboxRowControls({ children, style, trailing }: React.PropsWithChildren<{
    style?: StyleProp<ViewStyle>;
    /** Beside the row's text: the controls stand next to each other, as the row shell sets its trailing group. */
    trailing?: boolean;
}>) {
    const selection = useInboxRowSelection();
    const picking = selection.isSelectionMode;
    // Focus on a row's control is focus on that row, for the list's own keys and `InboxListFocusReturn`.
    return <View style={style} onFocus={selection.onFocus}>
        <View style={[trailing ? styles.trailing : null, picking ? styles.resting : null]}>{children}</View>
        {picking ? <Pressable testID="inbox.row.pick" accessible={false} focusable={false} onPress={event => { selection.selectOnPress(event); }} style={StyleSheet.absoluteFill} /> : null}
    </View>;
}

const styles = StyleSheet.create(() => ({
    trailing: { flexDirection: 'row', alignItems: 'center', gap: HAPPIER_WORK_PANE_METRICS.rowPaddingPx },
    resting: { opacity: 0.45, pointerEvents: 'none' },
}));
