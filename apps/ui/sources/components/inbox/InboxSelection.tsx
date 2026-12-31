import { SELECTION_BAR_LIST_TYPES } from '@/components/ui/selection/selectionBarListTypes';
import * as React from 'react';
import { Platform, Pressable, View, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_WORK_PANE_METRICS, createHappierListMultiSelectionStore, type HappierListMultiSelectionStore } from '@happier-dev/plugin-ui/presentation';
import { SelectionActionBar } from '@/components/ui/selection/SelectionActionBar';
import { CollectionRowSelectionContext } from '@/components/ui/lists/collection/CollectionRowSelectionScope';
import { useCollectionRowSelection } from '@/components/ui/lists/collection/useCollectionRowSelection';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { usePublishCurrentUiContext } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { InboxModel } from '@/hooks/inbox/useInboxModel';
import { showLaterChoices } from '@/components/reminders/laterMenu/showLaterChoices';
import { bindLaterWriter, useLaterMenuChoices, writeLaterResult, type LaterChoices } from '@/components/reminders/laterMenu/useLaterMenu';
import { answerQuestions } from './questions/AnswerQuestionsAction';
import { askAboutQuestions } from './questions/askAboutQuestions';
import type { InboxQuestion } from './questions/inboxQuestions';
import type { InboxItemFocus } from './inboxItemFocus';
import { findInboxItemForFocus } from './inboxItemNavigation';
import type { InboxItem } from './inboxItems';
import { projectInboxBulkTargets } from './inboxBulkTargets';
import { alertInboxNoticeDismissalFailure } from './noticeDismissalFailure';
import type { InvestigationSource } from './investigation/investigation';
import { InvestigationStart } from './investigation/InvestigationStart';
import { projectInvestigationSelection } from './investigation/investigationSelection';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { readSessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';

/** One selection for the whole Inbox: what was picked under Needs you stays picked while Mentions is looked through. */
export function useInboxSelection(items: readonly InboxItem[], visible: readonly InboxItem[]) {
    const lifetime = useActiveServerAccountScopeLifetime();
    const scopeKey = JSON.stringify(lifetime?.scope ?? null);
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

/**
 * Keeps the keyboard in the list: closing the item open beside it brings focus back to that item's row, and an
 * answered row that takes the focused control with it hands focus to the row in its place.
 */
export function InboxListFocusReturn({ focus, items }: Readonly<{
    /** The item open beside the list; null where the list is the whole page. */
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
    const shown = React.useRef(items);
    const successor = React.useRef<string | null>(null);
    // `useInboxSelection`, in the list around this, forgets a row that left in its own layout effect, which runs after this one.
    React.useLayoutEffect(() => {
        const before = shown.current;
        shown.current = items;
        const focusedKey = binding?.store.getSnapshot().focusedKey ?? null;
        if (before === items || focusedKey === null || items.some(item => item.key === focusedKey)) return;
        const at = before.findIndex(item => item.key === focusedKey);
        if (at < 0) return;
        const left = new Set(items.map(item => item.key));
        successor.current = [...before.slice(at + 1), ...before.slice(0, at).reverse()].find(item => left.has(item.key))?.key ?? null;
    }, [binding, items]);
    React.useEffect(() => {
        const key = successor.current;
        successor.current = null;
        if (key !== null && Platform.OS === 'web' && document.activeElement === document.body) binding?.requestFocus(key);
    }, [binding, items]);
    return null;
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

export function InboxSelectionBar({ store, model, questions, placement }: { store: HappierListMultiSelectionStore; model: InboxModel; questions: readonly InboxQuestion[]; placement?: 'inline' | 'pinned' }) {
    const selectedKeys = React.useSyncExternalStore(store.subscribe, () => store.getSnapshot().selectedKeys, () => store.getSnapshot().selectedKeys);
    const count = selectedKeys.size;
    const phone = useDeviceType() === 'phone';
    const [busy, setBusy] = React.useState(false);
    const targets = React.useMemo(() => projectInboxBulkTargets(model.items, selectedKeys, model.targetBySessionAddress, model.accountNotices, questions, model.sessionCandidates),
        [model.items, selectedKeys, model.targetBySessionAddress, model.accountNotices, questions, model.sessionCandidates]);
    const { selectedActionTargets } = targets;
    // One look stays in one Home: the first picked row's.
    const investigationHome = count > 1 ? model.items.find(item => selectedKeys.has(item.key) && item.type !== 'approval')?.focus.serverId ?? null : null;
    const { binding: investigator } = useServerCredentialAccountScopeBinding(investigationHome);
    const investigated = React.useMemo(() => investigator && investigationHome ? projectInvestigationSelection(model.items, selectedKeys, questions, investigator,
        sessionId => readSessionDisplayTitle({ sessionId, serverId: investigationHome })) : [], [investigationHome, investigator, model.items, questions, selectedKeys]);
    const [investigation, setInvestigation] = React.useState<Readonly<{ lifetime: ServerAccountScopeLifetime; sources: readonly InvestigationSource[] }> | null>(null);
    const endInvestigation = React.useCallback((started: boolean) => {
        setInvestigation(null);
        if (started) store.exit();
    }, [store]);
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
    const fitsOf = (fits: number) => fits === count ? undefined : { words: t('answerTogether.position', { current: fits, total: count }), count: String(fits) };
    const askSomebody = () => askAboutQuestions(targets.questions.map(({ member }) => member), undefined,
        model.items.some(item => item.type === 'approval' && selectedKeys.has(item.key)));
    const laterChoices: LaterChoices = { wording: 'later', current: null, canSchedule: true, canClear: false, bind: () => {
        const write = (remindAt: number | null, signal?: AbortSignal) => writeLaterResult(async () => {
            const results = await Promise.allSettled(targets.later.map(target => target.kind === 'notice'
                ? model.setAccountNoticeReminder(target.entry, remindAt, signal) : model.setReminder(target.session, remindAt, signal)));
            const done = new Set(targets.later.filter((_, i) => results[i]?.status === 'fulfilled').map(target => target.key));
            store.setSelectedKeys([...store.getSnapshot().selectedKeys].filter(key => !done.has(key)));
            for (const result of results) if (result.status === 'rejected') throw result.reason;
        });
        return { schedule: write, clear: signal => write(null, signal) };
    } };
    const laterMenu = useLaterMenuChoices(laterChoices, targets.later.length > 0);
    const readReason = targets.sessions.length === 0 ? t('inbox.bulk.readUnavailable')
        : targets.sessions.every(({ target }) => model.readUnavailableReasonBySessionAddress.has(target.key))
            ? model.readUnavailableReasonBySessionAddress.get(targets.sessions[0]!.target.key) : undefined;
    // A phone's bar has room for what is done most; the rest waits under its menu, saying what it does.
    const rare = phone ? 'menu' as const : 'inline' as const;
    // A verb that applies to some rows runs on those. Keep a disabled read verb when none applies, so the
    // selection still explains what it can do rather than leaving an empty action bar.
    return <>
    {investigation ? <InvestigationStart {...investigation} onEnd={endInvestigation} /> : null}
    <SelectionActionBar listType={SELECTION_BAR_LIST_TYPES.inbox} testID="inbox.selection" placement={placement} visible={count > 0} label={label} count={count}
        status={targets.sessions.length === 0 && targets.notices.length === 0 && targets.questions.length === 0 ? readReason : undefined} statusTestID="inbox.selection.reason"
        dismiss={{ label: t('answerTogether.selectNone'), onPress: store.exit }} actions={[
            ...(targets.questions.length > 0 ? [{ id: 'answer', testID: 'inbox.selection.answer', label: t('answerTogether.together'), fits: fitsOf(targets.counts.questions),
                renderIcon: (color: string, size: number) => <Icon name="check-circle" size={size} color={color} />,
                disabled: busy, emphasis: 'primary' as const, onPress: () => answerQuestions(targets.questions, { view: 'check', results: placement === 'inline' ? 'here' : 'inbox', onSent: store.exit }) },
            { id: 'ask', testID: 'inbox.selection.ask', label: t('askSomebody.open'), fits: fitsOf(targets.counts.questions),
                renderIcon: (color: string, size: number) => <Icon name="users" size={size} color={color} />,
                disabled: busy, onPress: askSomebody }] : []),
            ...(investigator && investigated.length > 1 ? [{ id: 'investigate', testID: 'inbox.selection.investigate', label: t('investigation.open'), fits: fitsOf(Math.min(investigated.length, count)),
                renderIcon: (color: string, size: number) => investigation ? <ActivitySpinner size={size} color={color} /> : <Icon name="graph" size={size} color={color} />,
                disabled: busy || investigation !== null, onPress: () => setInvestigation({ lifetime: investigator, sources: investigated }) }] : []),
            ...(targets.later.length > 0 ? [{ id: 'later', testID: 'inbox.selection.later', label: t('sessionsList.reminders.later'), fits: fitsOf(targets.counts.later),
                renderIcon: (color: string, size: number) => <Icon name="clock" size={size} color={color} />,
                disabled: busy, onPress: () => showLaterChoices(laterChoices),
                choices: { onSelect: (id: string) => { void laterMenu.select(id, bindLaterWriter(laterChoices.bind).writer); },
                    items: (laterMenu.item?.submenu.items ?? []).map(item => ({ id: item.id, label: item.title, testID: item.testID ?? `inbox.${item.id}`,
                        renderIcon: (color: string, size: number) => <Icon name="clock" size={size} color={color} /> })) } }] : []),
            ...(targets.sessions.length > 0 || targets.notices.length === 0 && targets.questions.length === 0 ? [{ id: 'read', testID: 'inbox.selection.read', label: t('inbox.bulk.read'), fits: fitsOf(targets.counts.sessions || count),
                placement: rare, description: t('answerTogether.readStays'),
                renderIcon: (color: string, size: number) => <Icon name="envelope-open" size={size} color={color} />,
                disabled: busy || Boolean(readReason), accessibilityLabel: readReason,
                onPress: read }] : []),
            ...(targets.notices.length > 0 ? [{ id: 'dismiss', testID: 'inbox.selection.dismiss', label: t('inbox.bulk.dismiss'), fits: fitsOf(targets.counts.notices),
                placement: rare, description: t('answerTogether.dismissOnly'),
                renderIcon: (color: string, size: number) => <Icon name="bell-slash" size={size} color={color} />,
                disabled: busy, onPress: dismiss }] : []),
        ]} />
    </>;
}
