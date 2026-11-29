import * as React from 'react';
import { I18nManager, Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { createHappierListMultiSelectionStore, readHappierPointerModifiers, resolveHappierListMultiSelectionKeyboardIntent,
    resolveHappierListMultiSelectionPointerAction, resolveHappierPointerPlatform, parseHappierListMultiSelectionRowSnapshot, type HappierListMultiSelectionStore } from '@happier-dev/plugin-ui/presentation';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { SelectionActionBar, SELECTION_ACTION_BAR_RESERVE_PX } from '@/components/ui/selection/SelectionActionBar';
import { Icon } from '@/components/ui/icons/Icon';
import { useUnistyles } from 'react-native-unistyles';
import { Modal } from '@/modal';
import { t } from '@/text';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { usePublishCurrentUiContext } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import type { InboxModel } from '@/hooks/inbox/useInboxModel';
import type { InboxItem } from './inboxItems';
import { projectInboxBulkTargets } from './inboxBulkTargets';
import { alertInboxNoticeDismissalFailure } from './noticeDismissalFailure';

const SELECT_DATA = Object.freeze({ inboxSelect: 'true' });

export function useInboxSelection(items: readonly InboxItem[], visible: readonly InboxItem[], view: string) {
    const lifetime = useActiveServerAccountScopeLifetime();
    const scopeKey = JSON.stringify([lifetime?.scope, view]);
    const [store] = React.useState(() => createHappierListMultiSelectionStore({ scopeKey, visibleOrderedKeys: [] }));
    React.useLayoutEffect(() => {
        store.updateScope({ scopeKey, visibleOrderedKeys: visible.map(item => item.key), eligibleKeys: items.map(item => item.key) });
    }, [items, visible, scopeKey, store]);
    return store;
}

/** Rows subscribe locally; selecting one row does not rebuild the Inbox projection. */
export function InboxSelectionRow({ item, store, children }: React.PropsWithChildren<{ item: InboxItem; store: HappierListMultiSelectionStore }>) {
    const rowSnapshot = React.useSyncExternalStore(store.subscribe, () => store.getRowSnapshot(item.key), () => store.getRowSnapshot(item.key));
    const { isSelected: selected, isFocused } = parseHappierListMultiSelectionRowSnapshot(rowSnapshot);
    React.useLayoutEffect(() => {
        if (isFocused && typeof document !== 'undefined') document.getElementById(`inbox.selection.${item.key}`)?.focus();
    }, [isFocused, item.key]);
    const { theme } = useUnistyles();
    const platform = resolveHappierPointerPlatform(Platform.OS);
    const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        const target = event.target as HTMLElement;
        if (!target.closest?.('[data-inbox-select]')
            && target.closest?.('button,[role="button"],input,textarea,[contenteditable="true"]')) return;
        const state = store.getSnapshot();
        const entries = state.visibleOrderedKeys.map(() => ({ disabled: false }));
        const intent = resolveHappierListMultiSelectionKeyboardIntent({ ...readHappierPointerModifiers(event),
            key: event.key, platform, entries, currentIndex: state.visibleOrderedKeys.indexOf(item.key), rtl: I18nManager.isRTL });
        if (!intent) return;
        event.preventDefault(); event.stopPropagation();
        store.setFocusedKey(item.key);
        if (intent.kind === 'toggleFocused') store.toggle(item.key);
        else if (intent.kind === 'exit') store.exit();
        else if (intent.kind === 'selectAllVisible') store.selectAllVisible();
        else {
            const key = state.visibleOrderedKeys[intent.toIndex]!;
            if (!state.anchorKey) store.replaceWith(item.key);
            store.selectRange(key);
            store.setFocusedKey(key);
        }
    };
    const onClickCapture = (event: React.MouseEvent<HTMLDivElement>) => {
        if ((event.target as HTMLElement).closest?.('[data-inbox-select],button,[role="button"],input')) return;
        const action = resolveHappierListMultiSelectionPointerAction({ ...readHappierPointerModifiers(event), platform,
            isSelectionMode: store.getSnapshot().isSelectionMode });
        if (action === 'open') return;
        event.preventDefault(); event.stopPropagation();
        if (action === 'selectRange') store.selectRange(item.key); else store.toggle(item.key);
    };
    return <View testID={`inbox.selection-row.${item.key}`} style={styles.row} {...(Platform.OS === 'web' ? { onKeyDown, onClickCapture } : {})}>
        <HappierPressable testID={`inbox.select.${item.key}`} nativeID={`inbox.selection.${item.key}`}
            accessibilityRole="checkbox" accessibilityLabel={item.title} checked={selected}
            dataSet={SELECT_DATA}
            onPress={event => { store.setFocusedKey(item.key); if (readHappierPointerModifiers(event).shiftKey) store.selectRange(item.key); else store.toggle(item.key); }} style={styles.checkbox}>
            <Icon name={selected ? 'check-square' : 'square'} size={18} color={theme.colors.text.secondary} />
        </HappierPressable>
        <View style={styles.content}>{children}</View>
    </View>;
}

export function InboxSelectionBar({ store, model, placement }: { store: HappierListMultiSelectionStore; model: InboxModel; placement?: 'inline' | 'pinned' }) {
    const selectedKeys = React.useSyncExternalStore(store.subscribe, () => store.getSnapshot().selectedKeys, () => store.getSnapshot().selectedKeys);
    const count = selectedKeys.size;
    const [busy, setBusy] = React.useState(false);
    const targets = React.useMemo(() => projectInboxBulkTargets(model.items, selectedKeys, model.targetBySessionAddress, model.accountNotices),
        [model.items, selectedKeys, model.targetBySessionAddress, model.accountNotices]);
    const { selectedActionTargets } = targets;
    usePublishCurrentUiContext(React.useMemo(() => ({ selectedActionTargets }), [selectedActionTargets]));
    const label = t('inbox.bulk.selected', { count });
    const dismiss = async () => {
        const notices = targets.notices;
        if (!await Modal.confirm(t('inbox.actionOperations.dismiss'), t('inbox.bulk.confirmDismiss', { count: notices.length }),
            { confirmText: t('inbox.actionOperations.dismiss'), destructive: true })) return;
        setBusy(true);
        try {
            const results = await Promise.allSettled(notices.map(({ entry }) => model.dismissAccountNotice(entry)));
            const succeeded = new Set(notices.filter((_, i) => results[i]?.status === 'fulfilled').map(item => item.key));
            store.setSelectedKeys([...store.getSnapshot().selectedKeys].filter(key => !succeeded.has(key)));
            for (const result of results) if (result.status === 'rejected') alertInboxNoticeDismissalFailure(result.reason);
        } finally { setBusy(false); }
    };
    const readReason = targets.readTargets.map(target => model.readUnavailableReasonBySessionAddress.get(target.key)).find(Boolean);
    // Only what applies to the selection is offered, as a plain verb (as Discussions' bar does); a verb that applies
    // to some of the rows runs on those.
    return <SelectionActionBar testID="inbox.selection" placement={placement} visible={count > 0} label={label}
        dismiss={{ label: t('common.cancel'), onPress: store.exit }} actions={[
            ...(targets.readTargets.length > 0 ? [{ id: 'read', testID: 'inbox.selection.read', label: t('inbox.bulk.read'),
                disabled: busy || Boolean(readReason), accessibilityLabel: readReason,
                onPress: async () => { setBusy(true); try { await model.markRead(targets.readTargets); } finally { setBusy(false); } } }] : []),
            ...(targets.notices.length > 0 ? [{ id: 'dismiss', testID: 'inbox.selection.dismiss', label: t('inbox.bulk.dismiss'),
                disabled: busy, emphasis: 'destructive' as const, onPress: dismiss }] : []),
        ]} />;
}

/** What a page keeps clear under its last row while its pinned selection bar shows. */
export function InboxSelectionBarReserve({ store }: { store: HappierListMultiSelectionStore }) {
    const selecting = React.useSyncExternalStore(store.subscribe, () => store.getSnapshot().selectedKeys.size > 0, () => false);
    return selecting ? <View style={{ height: SELECTION_ACTION_BAR_RESERVE_PX }} /> : null;
}
const styles = StyleSheet.create(theme => ({
    row: { flexDirection: 'row', alignItems: 'center' },
    checkbox: { padding: theme.space.s8, minWidth: theme.space.s40, minHeight: theme.space.s40, alignItems: 'center', justifyContent: 'center' },
    content: { flex: 1, minWidth: 0 },
}));
