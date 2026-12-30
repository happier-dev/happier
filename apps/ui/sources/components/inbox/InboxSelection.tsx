import { SELECTION_BAR_LIST_TYPES } from '@/components/ui/selection/selectionBarListTypes';
import * as React from 'react';
import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { createHappierListMultiSelectionStore, type HappierListMultiSelectionStore } from '@happier-dev/plugin-ui/presentation';
import { SelectionActionBar } from '@/components/ui/selection/SelectionActionBar';
import { CollectionRowSelectionContext } from '@/components/ui/lists/collection/CollectionRowSelectionScope';
import { useCollectionRowSelection } from '@/components/ui/lists/collection/useCollectionRowSelection';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { usePublishCurrentUiContext } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import type { InboxModel } from '@/hooks/inbox/useInboxModel';
import { showLaterChoices } from '@/components/reminders/laterMenu/showLaterChoices';
import { writeLaterResult } from '@/components/reminders/laterMenu/useLaterMenu';
import { answerQuestions } from './questions/AnswerQuestionsAction';
import { askAboutQuestions } from './questions/askAboutQuestions';
import type { InboxQuestion } from './questions/inboxQuestions';
import type { InboxItemFocus } from './inboxItemFocus';
import { findInboxItemForFocus } from './inboxItemNavigation';
import type { InboxItem } from './inboxItems';
import { projectInboxBulkTargets } from './inboxBulkTargets';
import { alertInboxNoticeDismissalFailure } from './noticeDismissalFailure';

export function useInboxSelection(items: readonly InboxItem[], visible: readonly InboxItem[], view: string) {
    const lifetime = useActiveServerAccountScopeLifetime();
    const scopeKey = JSON.stringify([lifetime?.scope, view]);
    const [store] = React.useState(() => createHappierListMultiSelectionStore({ scopeKey, visibleOrderedKeys: [] }));
    React.useLayoutEffect(() => {
        store.updateScope({ scopeKey, visibleOrderedKeys: visible.map(item => item.key), eligibleKeys: items.map(item => item.key) });
    }, [items, visible, scopeKey, store]);
    return store;
}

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

/** Returning from an Inbox split detail brings focus back to its row in the same list. */
export function InboxSplitDetailFocusReturn({ focus, items }: Readonly<{
    focus: InboxItemFocus | null;
    items: readonly Pick<InboxItem, 'key' | 'focus' | 'source'>[];
}>) {
    const binding = React.useContext(CollectionRowSelectionContext);
    const previous = React.useRef<{ scopeKey: string; rowKey: string } | null>(null);
    React.useEffect(() => {
        if (!binding) return;
        const { scopeKey } = binding.store.getSnapshot();
        const closed = previous.current;
        const row = findInboxItemForFocus(items, focus);
        previous.current = row ? { scopeKey, rowKey: row.key } : null;
        if (focus === null && closed?.scopeKey === scopeKey && items.some(item => item.key === closed.rowKey)) {
            binding.requestFocus(closed.rowKey);
        }
    }, [binding, focus, items]);
    return null;
}

/** The enclosing Inbox row's selection, through the Collection row owner; inert outside the Inbox list. */
export function useInboxRowSelection() {
    const binding = React.useContext(InboxRowSelectionContext);
    return useCollectionRowSelection(binding?.store, binding?.key ?? '');
}

/** While rows are being picked, a row's own controls rest: a press anywhere on the row picks it. */
export function InboxRowControls({ children, style }: React.PropsWithChildren<{ style?: StyleProp<ViewStyle> }>) {
    const selection = useInboxRowSelection();
    const picking = selection.isSelectionMode;
    return <View style={style}>
        <View style={picking ? styles.resting : null}>{children}</View>
        {picking ? <Pressable testID="inbox.row.pick" accessible={false} focusable={false} onPress={event => { selection.selectOnPress(event); }} style={StyleSheet.absoluteFill} /> : null}
    </View>;
}

const styles = StyleSheet.create(() => ({ resting: { opacity: 0.45, pointerEvents: 'none' } }));

export function InboxSelectionBar({ store, model, questions, placement }: { store: HappierListMultiSelectionStore; model: InboxModel; questions: readonly InboxQuestion[]; placement?: 'inline' | 'pinned' }) {
    const selectedKeys = React.useSyncExternalStore(store.subscribe, () => store.getSnapshot().selectedKeys, () => store.getSnapshot().selectedKeys);
    const count = selectedKeys.size;
    const [busy, setBusy] = React.useState(false);
    const targets = React.useMemo(() => projectInboxBulkTargets(model.items, selectedKeys, model.targetBySessionAddress, model.accountNotices, questions, model.sessionCandidates),
        [model.items, selectedKeys, model.targetBySessionAddress, model.accountNotices, questions, model.sessionCandidates]);
    const { selectedActionTargets } = targets;
    usePublishCurrentUiContext(React.useMemo(() => ({ selectedActionTargets }), [selectedActionTargets]));
    const label = t('inbox.bulk.selected', { count });
    const dismiss = async () => {
        const notices = targets.notices;
        setBusy(true);
        try {
            const results = await Promise.allSettled(notices.map(({ entry }) => model.dismissAccountNotice(entry)));
            const succeeded = new Set(notices.filter((_, i) => results[i]?.status === 'fulfilled').map(item => item.key));
            store.setSelectedKeys([...store.getSnapshot().selectedKeys].filter(key => !succeeded.has(key)));
            for (const result of results) if (result.status === 'rejected') alertInboxNoticeDismissalFailure(result.reason);
        } finally { setBusy(false); }
    };
    const read = async () => {
        setBusy(true);
        try {
            const results = await model.markRead(targets.sessions.map(({ target }) => target));
            const succeeded = new Set(targets.sessions.filter(({ target }) => results.get(target.key) === 'succeeded').map(({ key }) => key));
            store.setSelectedKeys([...store.getSnapshot().selectedKeys].filter(key => !succeeded.has(key)));
        } finally { setBusy(false); }
    };
    // A verb says for how many of the picked rows it does something, unless that is all of them.
    const labelFor = (label: string, fits: number) => fits === count ? label : t('answerTogether.someOf', { label, fits, total: count });
    const askSomebody = () => askAboutQuestions(targets.questions.map(({ member }) => member), undefined,
        model.items.some(item => item.type === 'approval' && selectedKeys.has(item.key)));
    const later = async () => {
        const write = (remindAt: number | null, signal?: AbortSignal) => writeLaterResult(async () => {
            const results = await Promise.allSettled(targets.later.map(target => target.kind === 'notice'
                ? model.setAccountNoticeReminder(target.entry, remindAt, signal) : model.setReminder(target.session, remindAt, signal)));
            const done = new Set(targets.later.filter((_, i) => results[i]?.status === 'fulfilled').map(target => target.key));
            store.setSelectedKeys([...store.getSnapshot().selectedKeys].filter(key => !done.has(key)));
            for (const result of results) if (result.status === 'rejected') throw result.reason;
        });
        await showLaterChoices({ wording: 'later', current: null, canSchedule: true, canClear: false, bind: () => ({ schedule: write, clear: signal => write(null, signal) }) });
    };
    const readReason = targets.sessions.length === 0 ? t('inbox.bulk.readUnavailable')
        : targets.sessions.every(({ target }) => model.readUnavailableReasonBySessionAddress.has(target.key))
            ? model.readUnavailableReasonBySessionAddress.get(targets.sessions[0]!.target.key) : undefined;
    // A verb that applies to some rows runs on those. Keep a disabled read verb when none applies, so the
    // selection still explains what it can do rather than leaving an empty action bar.
    return <SelectionActionBar listType={SELECTION_BAR_LIST_TYPES.inbox} testID="inbox.selection" placement={placement} visible={count > 0} label={label} count={count}
        status={targets.sessions.length === 0 && targets.notices.length === 0 && targets.questions.length === 0 ? readReason : undefined} statusTestID="inbox.selection.reason"
        dismiss={{ label: t('common.cancel'), onPress: store.exit }} actions={[
            ...(targets.questions.length > 0 ? [{ id: 'answer', testID: 'inbox.selection.answer', label: labelFor(t('answerTogether.together'), targets.counts.questions),
                renderIcon: (color: string, size: number) => <Icon name="check-circle" size={size} color={color} />,
                disabled: busy, emphasis: 'primary' as const, onPress: () => answerQuestions(targets.questions) },
            { id: 'ask', testID: 'inbox.selection.ask', label: labelFor(t('askSomebody.open'), targets.counts.questions),
                renderIcon: (color: string, size: number) => <Icon name="users" size={size} color={color} />,
                disabled: busy, onPress: askSomebody }] : []),
            ...(targets.later.length > 0 ? [{ id: 'later', testID: 'inbox.selection.later', label: labelFor(t('sessionsList.reminders.later'), targets.counts.later),
                renderIcon: (color: string, size: number) => <Icon name="clock" size={size} color={color} />,
                disabled: busy, onPress: later }] : []),
            ...(targets.sessions.length > 0 || targets.notices.length === 0 && targets.questions.length === 0 ? [{ id: 'read', testID: 'inbox.selection.read', label: labelFor(t('inbox.bulk.read'), targets.counts.sessions || count),
                renderIcon: (color: string, size: number) => <Icon name="envelope-open" size={size} color={color} />,
                disabled: busy || Boolean(readReason), accessibilityLabel: readReason,
                onPress: read }] : []),
            ...(targets.notices.length > 0 ? [{ id: 'dismiss', testID: 'inbox.selection.dismiss', label: labelFor(t('inbox.bulk.dismiss'), targets.counts.notices),
                renderIcon: (color: string, size: number) => <Icon name="bell-slash" size={size} color={color} />,
                disabled: busy, emphasis: 'destructive' as const, onPress: dismiss }] : []),
        ]} />;
}
