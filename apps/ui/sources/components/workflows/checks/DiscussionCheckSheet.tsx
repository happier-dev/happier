import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/settings/notificationChannels';
import { deriveAutomationDefinitionDisplayV1 } from '@happier-dev/protocol/automations/automationDefinitionDisplayV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { WorkflowActionTextBindingV1 } from '@happier-dev/protocol/workflows/workflowActionTextV1';
import type { WorkflowListReadingRowV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useDiscussionParticipantProfiles } from '@/components/discussions/useDiscussionParticipantProfiles';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { formatServiceCheckMoment } from '@/components/projects/deployments/formatServiceCheckMoment';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { FieldValueItem } from '@/components/ui/forms/FieldValueItem';
import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { FieldCardRowsContext, ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { resolveTriggerEditorHref } from '@/components/workflows/triggers/triggerEditorDestination';
import { formatNotificationSendTo } from '@/components/workflows/triggers/useNotificationSendToChoice';
import { useNotifyMeChannelOptions } from '@/components/workflows/triggers/useTriggerThenOptions';
import { BesideSelect } from '@/components/workflows/triggers/TriggerPopover';
import { useOfficeComputerChoice } from '@/components/workspaces/files/file/useOfficeComputerChoice';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { createDiscussionClient } from '@/sync/api/discussions/discussionActions';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { addWorkflowTrigger, removeWorkflowTrigger, updateWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import type { CheckedDiscussion } from './CheckDiscussionRows';
import { CheckSendTo } from './CheckSendTo';
import { CheckSentenceChoice, checkSentenceStyle, keepWhole } from './CheckSentence';
import { CheckLooksLine, checkLooksText } from './CheckSettings';
import { ASKED_FIELDS, readDiscussionCheck } from './discussionCheck';
import { CheckMessagePreview, VIEW_CHECK_SHEET } from './ViewCheckSheet';
import { buildDiscussionListCheckWrite, defaultCheckSchedule, isCheckOn, type CheckDraftValue } from './viewCheck';

const n = 'projects.deployments.monitoring.metric' as const;
const CHOICE_MARK = '\u0001';
const SHOWN_DAYS = 14;
/** As many as stand beside each other; the rest are counted. */
const SHOWN_QUESTIONS = 3;
/** As many as stand above each other on one day; the rest are counted. */
const SHOWN_A_DAY = 4;

type Change = NonNullable<ReturnType<typeof readDiscussionCheck>>['source']['change'];
type ExistingDiscussionCheck = Readonly<{ set: WorkflowTriggerSetV1; check: NonNullable<ReturnType<typeof readDiscussionCheck>> }>;
export type DiscussionCheckSheetProps = Readonly<{
    discussion: CheckedDiscussion;
    existing?: ExistingDiscussionCheck;
    lifetime: ServerAccountScopeLifetime;
}>;
/** One question somebody asked the person. `open` is null when it can't be told whether they answered. */
export type AskedQuestionRow = Readonly<{ id: string; authorId: string; at: number; open: boolean | null }>;
export type AskedQuestionsRead = readonly AskedQuestionRow[] | 'loading' | 'failed';

/** Tell me when somebody asks me something in a Discussion: the window of every other check, over the questions there. */
export function showDiscussionCheckSheet(props: DiscussionCheckSheetProps): void {
    Modal.show({ component: DiscussionCheckSheet, ...VIEW_CHECK_SHEET, props });
}

export function DiscussionCheckSheet(props: DiscussionCheckSheetProps & CustomModalInjectedProps) {
    const { discussion, lifetime, onClose } = props;
    const { questions, retry } = useAskedQuestions(discussion.id, lifetime);
    React.useEffect(() => {
        const retirement = lifetime.onRetire(onClose);
        return () => retirement.dispose();
    }, [lifetime, onClose]);
    const authorIds = React.useMemo(() => Array.isArray(questions) ? questions.map(({ authorId }: AskedQuestionRow) => authorId) : [], [questions]);
    const { accounts } = useDiscussionParticipantProfiles({ scope: lifetime.scope, roster: null, accountIds: authorIds, enabled: true, accountLifetime: lifetime });
    const nameOf = React.useCallback((accountId: string) => resolveAccountDisplayName({ accountId, profile: accounts.get(accountId)?.profile }).name, [accounts]);
    return <DiscussionCheckForm {...props} questions={questions} retry={retry} nameOf={nameOf} />;
}

const defaultTitle = (change: Change) => t(change === 'new' ? `${n}.askedTitleNew` : `${n}.askedTitleOpen`);
const plainMessage = (text: string): WorkflowActionTextBindingV1 => ({ kind: 'text', document: { text, references: [] }, input: [] });

export function DiscussionCheckForm(props: DiscussionCheckSheetProps & CustomModalInjectedProps & Readonly<{
    questions: AskedQuestionsRead;
    retry: () => void;
    nameOf: (accountId: string) => string;
}>) {
    const { discussion, existing, lifetime, setChrome, onClose, questions, retry, nameOf } = props;
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const gutter = useFlowSheetGutterPx();
    const router = useRouter();
    const phone = useDeviceType() === 'phone';
    const stored = existing?.check;
    const usualWords = t(`${n}.askedWords`, { name: discussion.title });
    const [change, setChange] = React.useState<Change>(stored?.source.change ?? 'new_unanswered');
    // Only what somebody wrote: the usual title follows the choice in the sentence.
    const [ownTitle, setOwnTitle] = React.useState(stored && stored.value.title !== defaultTitle(stored.source.change) ? stored.value.title : '');
    const storedMessage = stored?.value.message ?? null;
    const [message, setMessage] = React.useState(storedMessage && storedMessage.document.text !== usualWords ? storedMessage : null);
    const [sendTo, setSendTo] = React.useState(stored?.value.sendTo ?? []);
    const [when, setWhen] = React.useState(() => stored?.value.when ?? defaultCheckSchedule('hour'));
    const [enabled, setEnabled] = React.useState(existing ? isCheckOn(existing.set) : true);
    const [chosenMachineId, setMachineId] = React.useState(stored?.machineId ?? null);
    const [pending, setPending] = React.useState<'save' | 'stop' | null>(null);
    const [failure, setFailure] = React.useState<string | null>(null);

    // Another person's computer signs in as that person, who reads other questions.
    const computers = useOfficeComputerChoice({ scope: lifetime.scope, away: '' }).filter(computer => computer.ownerName === null);
    const machineId = chosenMachineId ?? computers[0]?.machineId ?? null;
    const machineName = useServerScopedMachineLabel(lifetime.scope.serverId, machineId) ?? t('viewChecks.thisComputer');
    // A saved check keeps its computer in the list while that one is off.
    const lookers = machineId === null || computers.some(computer => computer.machineId === machineId) ? computers : [{ machineId, name: machineName }, ...computers];
    const channels = useNotifyMeChannelOptions(true, lifetime);
    const channelOptions = channels.result?.kind === 'ready' ? channels.result.options : [];
    const further = sendTo.filter(({ channelId }) => channelId !== BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID).map(({ channelId, destination }) =>
        formatNotificationSendTo(channelOptions.find(option => option.value === channelId)?.label ?? channelId, destination));
    const where = further.length === 0 ? t('viewChecks.where') : [t('viewChecks.phone'), t('viewChecks.inbox'), ...further].join(', ');

    const title = ownTitle.trim() ? ownTitle : defaultTitle(change);
    const value = React.useMemo<CheckDraftValue>(() => ({ title, message: message?.document.text.trim() ? message : plainMessage(usualWords), sendTo, when }),
        [title, message, usualWords, sendTo, when]);
    const fields = stored?.source.askedRequestFields ?? ASKED_FIELDS;
    const built = React.useMemo(() => buildDiscussionListCheckWrite({ kind: 'discussion_list', discussionId: discussion.id, askedRequestFields: fields, change }, value, machineId),
        [discussion.id, fields, change, value, machineId]);
    const missing = built.ready ? null : t(built.missing === 'machine' ? `${n}.askedNoComputer` : built.missing === 'schedule' ? 'viewChecks.needsSchedule' : `${n}.askedFailed`);

    const act = React.useCallback(async (kind: 'save' | 'stop', run: () => Promise<unknown>, fallback: string) => {
        setPending(kind);
        setFailure(null);
        try {
            await run();
            onClose();
        } catch (error) {
            setFailure(resolveWorkflowProblemPresentation(error).message || fallback);
        } finally {
            setPending(null);
        }
    }, [onClose]);
    const save = React.useCallback(() => {
        if (!built.ready) return;
        const { write } = built;
        void act('save', () => {
            if (!existing) return addWorkflowTrigger({ ...write, display: deriveAutomationDefinitionDisplayV1({ title: discussion.title }) }, { accountLifetime: lifetime });
            const { enabled: _enabled, ...trigger } = write.trigger;
            return updateWorkflowTrigger({ automationId: existing.set.automationId, triggerId: existing.check.triggerId, expectedRevision: existing.set.revision,
                patch: { target: write.target, project: write.project, trigger, enabled, executionTarget: write.executionTarget, inputs: write.inputs } }, { accountLifetime: lifetime });
        }, t('viewChecks.saveFailed'));
    }, [built, act, existing, discussion.title, lifetime, enabled]);
    const stop = React.useCallback(async () => {
        if (!existing || !await Modal.confirm(t('viewChecks.stopTitle'), t('viewChecks.stopBody'), { confirmText: t('viewChecks.stop'), destructive: true })) return;
        await act('stop', () => removeWorkflowTrigger({ automationId: existing.set.automationId }, { confirmed: true, accountLifetime: lifetime }), t('viewChecks.stopFailed'));
    }, [existing, act, lifetime]);

    React.useEffect(() => {
        const line = failure ?? missing;
        const [before, after] = t(`${n}.askedSentence`, { name: keepWhole(discussion.title), change: CHOICE_MARK }).split(CHOICE_MARK);
        setChrome?.({ kind: 'card', header: 'question', screenKey: 'form', subtitle: null,
            title: <Text style={checkSentenceStyle}>{before}<CheckSentenceChoice testID="view-check.change" label={t(`${n}.askedChoice`)} selectedId={change} onSelect={setChange}
                items={[{ id: 'new_unanswered', title: t(`${n}.askedOpen`), subtitle: t(`${n}.askedOpenHint`) }, { id: 'new', title: t(`${n}.askedNew`), subtitle: t(`${n}.askedNewHint`) }]} />{after}</Text>,
            footer: <ModalCardFooterActions cancel={{ onPress: onClose }} phoneCancel status={line} statusTestID="view-check.status" note={null}
                lead={line ? undefined : existing ? <TextLinkButton testID="view-check.stop" size="meta" label={t('viewChecks.stop')} onPress={() => { void stop(); }} />
                    : <View style={styles.where}>
                        <Icon name="bell" size={14} color={theme.colors.text.secondary} />
                        <Text testID="view-check.where" variant="meta" numberOfLines={1} style={[styles.quiet, styles.whereWords]}>{where}</Text>
                    </View>}>
                <RoundButton testID="view-check.submit" title={t(existing ? 'common.save' : 'viewChecks.start')} disabled={!built.ready || pending !== null}
                    accessibilityHint={missing ?? undefined} loading={pending === 'save'} onPress={save} />
            </ModalCardFooterActions> });
    }, [setChrome, failure, missing, discussion.title, change, onClose, existing, stop, where, built.ready, pending, save, styles, theme]);

    return <CorePluginUiPresentationScope><ListPresentationProvider value="page" pageInsets="contained" sectionRhythm="column">
        <View style={[styles.body, { paddingHorizontal: gutter }]}>
            <AskedQuestions questions={questions} retry={retry} nameOf={nameOf} change={change} saved={Boolean(existing)} />
            <View style={styles.part}>
                <Text variant="heading" accessibilityRole="header" aria-level={2}>{t('viewChecks.then')}</Text>
                <View style={phone ? styles.stack : styles.beside}>
                    <CheckMessagePreview title={title} text={value.message.document.text} label={t('viewChecks.asExample')} curve={null} />
                    <View style={styles.fields}><FieldCardRowsContext.Provider value>
                        <FieldValueItem testID="view-check.title" fieldTestID="view-check.title.field" title={t('viewChecks.messageTitle')} accessoryLayout="stacked"
                            value={ownTitle} committedValue={ownTitle} allowEmpty placeholder={defaultTitle(change)} onDraftChange={setOwnTitle} onCommit={setOwnTitle} />
                        <FieldValueItem testID="view-check.words" fieldTestID="view-check.words.field" title={t('viewChecks.messageText')} accessoryLayout="stacked"
                            value={message?.document.text ?? ''} committedValue={message?.document.text ?? ''} allowEmpty placeholder={usualWords}
                            onDraftChange={text => setMessage(plainMessage(text))} onCommit={text => setMessage(plainMessage(text))} />
                        <CheckSendTo testID="view-check.to" selected={sendTo} machineId={machineId} onChange={next => setSendTo([...next])} homeTells={false} options={channelOptions}
                            failure={channels.result?.kind === 'failed' ? { message: resolveWorkflowProblemPresentation(channels.result.error).message, retry: channels.retry } : null} />
                        <Text variant="meta" style={styles.quiet}>{t('viewChecks.noAi')}</Text>
                    </FieldCardRowsContext.Provider></View>
                </View>
                {existing ? <TextLinkButton testID="view-check.workflow" size="body" icon="tree-structure" trailingIcon="caret-right" label={t('viewChecks.openWorkflow')} onPress={() => {
                    onClose();
                    router.push(resolveTriggerEditorHref({ automationId: existing.set.automationId, triggerId: existing.check.triggerId, serverId: lifetime.scope.serverId }));
                }} /> : null}
            </View>
            <View style={styles.settings}>
                <Text variant="heading" accessibilityRole="header" aria-level={2}>{t('viewChecks.settings')}</Text>
                <ItemGroup header="none">
                    <CheckLooksLine when={when} onWhenChange={setWhen} home={false} tooOften={false} instead={null} cost={null}
                        looks={checkLooksText(when, false, machineId ? machineName : null)} enabled={existing ? enabled : null} onEnabledChange={setEnabled}
                        who={lookers.length > 1 && machineId !== null ? <BesideSelect testID="view-check.who" title={t('viewChecks.whoLooks')} selectedId={machineId}
                            items={lookers.map(computer => ({ id: computer.machineId, title: computer.name }))} onSelect={setMachineId} /> : null} />
                </ItemGroup>
            </View>
        </View>
    </ListPresentationProvider></CorePluginUiPresentationScope>;
}

type AskedQuestionsProps = Pick<React.ComponentProps<typeof DiscussionCheckForm>, 'questions' | 'retry' | 'nameOf'> & Readonly<{ change: Change; saved: boolean }>;

/** A new check: the last two weeks, with the questions it is about filled in. A saved one: who waits for the person's answer now. */
function AskedQuestions({ questions, retry, nameOf, change, saved }: AskedQuestionsProps) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const phone = useDeviceType() === 'phone';
    const [openedAt] = React.useState(Date.now);
    if (questions === 'loading' || questions === 'failed') return <View style={styles.room}>
        {questions === 'loading' ? <SurfaceStateCard testID="view-check.reading" kind="loading" size="line" title={t('common.loading')} />
            : <SurfaceStateCard testID="view-check.not-read" kind="error" size="line" title={t(`${n}.askedFailed`)}
                action={{ testID: 'view-check.read-again', label: t('common.retry'), onPress: retry }} />}
    </View>;
    const today = new Date(openedAt);
    const days = Array.from({ length: SHOWN_DAYS }, (_, index) => {
        const day = (offset: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - SHOWN_DAYS + 1 + index + offset);
        const from = day(0), to = day(1).getTime();
        return { date: from.getDate(), asked: questions.filter(({ at }) => at >= from.getTime() && at < to) };
    });
    const about = (question: AskedQuestionRow) => change === 'new' || question.open === true;
    const lately = days.flatMap(({ asked }) => asked);
    // The longest wait stands first.
    const open = questions.filter(question => question.open === true).sort((left, right) => left.at - right.at);
    const rest = open.length - SHOWN_QUESTIONS;
    const all = t(`${n}.askedLately`, { count: lately.length });
    return <View style={styles.part}>
        {!saved ? <View testID="view-check.days" accessible accessibilityRole="image" accessibilityLabel={all} style={styles.days}>
            {days.map(({ date, asked }) => <View key={date} style={styles.day}>
                {asked.length > SHOWN_A_DAY ? <Text variant="meta" style={styles.quiet}>{`+${asked.length - SHOWN_A_DAY}`}</Text> : null}
                {asked.slice(-SHOWN_A_DAY).map(question => <Icon key={question.id} name="question" size={phone ? ICON_SIZE.md : ICON_SIZE.lg}
                    weight={about(question) ? 'fill' : 'regular'} color={about(question) ? theme.colors.text.primary : theme.colors.text.tertiary} />)}
                <Text variant="meta" style={styles.date}>{date}</Text>
            </View>)}
        </View>
            : open.length === 0 ? <View style={styles.room}><SurfaceStateCard testID="view-check.none-open" kind="empty" size="line" title={t(`${n}.askedNone`)} /></View>
            : <View testID="view-check.open" style={styles.cards}>{open.slice(0, SHOWN_QUESTIONS).map(({ id, authorId, at }) => <View key={id} style={styles.card}>
                <Icon name="question" size={44} color={theme.colors.text.primary} />
                <Text variant="body" emphasis="semiBold" numberOfLines={1} style={styles.cardName}>{nameOf(authorId)}</Text>
                <Text variant="meta" numberOfLines={2} style={styles.cardSince}>{t(`${n}.since`, { time: formatServiceCheckMoment(at, openedAt) })}</Text>
            </View>)}</View>}
        <Text testID="view-check.would" variant="reading" style={styles.would}>
            {[saved && rest > 0 ? t(`${n}.askedMore`, { count: rest }) : null, all,
                !saved && change !== 'new' && lately.length > 0 ? t(`${n}.askedStillOpen`, { count: lately.filter(about).length }) : null,
                t(`${n}.askedNext`)].filter(Boolean).join(' ')}
        </Text>
    </View>;
}

/** Everything somebody asked the person in this Discussion, read once while the window opens. */
function useAskedQuestions(discussionId: string, lifetime: ServerAccountScopeLifetime) {
    const [questions, setQuestions] = React.useState<AskedQuestionsRead>('loading');
    const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
    React.useEffect(() => {
        const controller = new AbortController();
        setQuestions('loading');
        void createDiscussionClient({ scope: lifetime.scope, availability: 'available' }).read(discussionId, { askedRequestFields: ['authorAccountId', 'createdAt'] }, controller.signal)
            .then(outcome => outcome.kind === 'succeeded' && outcome.value.askedRequests ? outcome.value.askedRequests.rows.flatMap(readQuestion) : 'failed' as const, () => 'failed' as const)
            .then(next => { if (!controller.signal.aborted) setQuestions(next); });
        return () => controller.abort();
    }, [discussionId, lifetime, attempt]);
    return { questions, retry };
}

function readQuestion({ id, fields: { authorAccountId, createdAt }, answered }: WorkflowListReadingRowV1): readonly AskedQuestionRow[] {
    return typeof authorAccountId === 'string' && typeof createdAt === 'number'
        ? [{ id, authorId: authorAccountId, at: createdAt, open: answered === null ? null : !answered }] : [];
}

const stylesheet = StyleSheet.create(theme => ({
    body: { gap: theme.space.s24 },
    part: { gap: theme.space.s12 },
    settings: { gap: theme.space.s4 },
    days: { flexDirection: 'row', gap: 6, minHeight: 156, alignItems: 'stretch' },
    day: { flex: 1, minWidth: 0, justifyContent: 'flex-end', alignItems: 'center', gap: theme.space.s2 },
    date: { alignSelf: 'stretch', textAlign: 'center', color: theme.colors.text.secondary, marginTop: theme.space.s4, paddingTop: 3,
        borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    would: { alignSelf: 'center', maxWidth: 400, textAlign: 'center' },
    room: { minHeight: 156, justifyContent: 'center' },
    cards: { flexDirection: 'row', gap: theme.space.s10, paddingTop: theme.space.s16 },
    card: { flex: 1, minWidth: 0, alignItems: 'center', gap: theme.space.s2, paddingTop: 20, paddingBottom: theme.space.s16, paddingHorizontal: theme.space.s8,
        borderRadius: 14, backgroundColor: theme.colors.surface.inset },
    cardSince: { textAlign: 'center', color: theme.colors.text.secondary },
    cardName: { marginTop: theme.space.s10, maxWidth: '100%' },
    beside: { flexDirection: 'row', gap: theme.space.s16 },
    stack: { gap: theme.space.s16 },
    fields: { flex: 1, minWidth: 0, gap: theme.space.s12 },
    quiet: { color: theme.colors.text.secondary },
    where: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, flexShrink: 1, minWidth: 0 },
    whereWords: { flexShrink: 1 },
}));
