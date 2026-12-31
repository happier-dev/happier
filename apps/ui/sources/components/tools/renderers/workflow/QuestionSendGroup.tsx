import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS, HAPPIER_WORK_PANE_METRICS, HappierProgress } from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { workTextStyle } from '@/components/work/workTextStyle';
import type { QuestionAnswerFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import type { RememberQuestionAnswer } from './botQuestionMemory';

/** `waiting`: the Home keeps the answer for the computer. The question itself says so, so no outcome repeats it. */
export type GroupedQuestionResult = 'sent' | 'waiting' | 'replaced' | 'unconfirmed' | QuestionAnswerFailure;

type ReadyQuestion = Readonly<{
    id: string;
    dismissAction?: React.ReactNode;
    /** The foot's words for this question alone; "Submit answer" without them. */
    sendLabel?: string;
    label: string;
    send: () => Promise<GroupedQuestionResult>;
    remember?: RememberQuestionAnswer;
    sendDetached?: () => Promise<GroupedQuestionResult>;
    watchWithdrawal?: (withdraw: () => void) => () => void;
    replyFromComposer?: (text: string) => Promise<GroupedQuestionResult>;
    /** Moves on from its Session as one answer would; the set calls it once, after its whole Send settled. */
    moveOn?: () => void;
}>;

/** A question as the group holds it: who asked it travels beside the question, never inside its words. */
type GroupedQuestion = ReadyQuestion & Readonly<{ asker: string | null }>;

type QuestionOutcome = Readonly<{
    id: string;
    label: string;
    asker: string | null;
    result: Exclude<GroupedQuestionResult, 'waiting'>;
    composerOffline?: true;
}>;

type QuestionGroupState = Readonly<{
    ready: readonly GroupedQuestion[];
    dismissAction?: React.ReactNode;
    sendLabel?: string;
    /** What the person adds to the only question's answer, in the foot beside its Send. */
    footNote?: React.ReactNode;
    total: number;
    /** Questions of the set whose given answer the Home keeps for the computer: nothing left to answer or send. */
    waiting: number;
    /** How many answers the running Send holds; 0 when none runs. */
    sendingCount: number;
    results: readonly QuestionOutcome[];
}>;

/** Every question in the group, answered or not, so its one Send can say how many are ready (lab W1 "3 of 3 answered"), and what that Send did. */
function createReadyQuestionGroup() {
    const questions = new Map<string, Readonly<{ question: GroupedQuestion; ready: boolean }>>();
    const detached = new Map<string, () => void>();
    const listeners = new Set<() => void>();
    const waiting = new Set<object>();
    let state: QuestionGroupState = { ready: [], total: 0, waiting: 0, sendingCount: 0, results: [] };
    // A newly settled answer can move on once all registered questions are settled.
    const settledIds = new Set<string>();
    function removeDetached(id: string) {
        const unsubscribe = detached.get(id);
        if (!unsubscribe) return false;
        questions.delete(id);
        detached.delete(id);
        unsubscribe();
        return true;
    }
    function settle(ids: readonly string[], moveOn: (() => void) | undefined) {
        const previousSize = settledIds.size;
        let removed = false;
        for (const id of ids) {
            settledIds.add(id);
            if (removeDetached(id)) removed = true;
        }
        if (removed) publishQuestions();
        if (settledIds.size === previousSize || [...questions.values()].some(({ question }) => !settledIds.has(question.id))) return;
        moveOn?.();
    }
    function publish(next: Partial<QuestionGroupState>) {
        state = { ...state, ...next };
        listeners.forEach(listener => listener());
    }
    function publishQuestions() {
        const entries = [...questions.values()];
        publish({
            ready: entries.filter(({ question, ready }) => ready && !settledIds.has(question.id)
                && !state.results.some(({ id, result }) => id === question.id
                    && (result === 'replaced' || result === 'unconfirmed' && detached.has(id))))
                .map(entry => entry.question),
            total: entries.length,
            dismissAction: entries[0]?.question.dismissAction,
            sendLabel: entries[0]?.question.sendLabel,
        });
    }
    function readComposerQuestion() {
        if (questions.size !== 1 || waiting.size > 0) return undefined;
        const question = questions.values().next().value?.question;
        return question?.replyFromComposer === undefined || settledIds.has(question.id)
            || state.results.some(({ id, result }) => id === question.id && result === 'replaced') ? undefined : question;
    }
    function clearComposerReplyFailure(id: string) {
        const matches = (outcome: QuestionOutcome) => outcome.id === id && outcome.composerOffline === true;
        if (state.results.some(matches)) publish({ results: state.results.filter(outcome => !matches(outcome)) });
    }
    async function sendAnswers(sendingNow: readonly GroupedQuestion[], isCurrentComposerDraft?: () => boolean) {
        if (state.sendingCount > 0 || sendingNow.length === 0) return [];
        publish({ sendingCount: sendingNow.length });
        try {
            const results = await Promise.all(sendingNow.map(async ({ id, label, asker, send }) => {
                let result: GroupedQuestionResult;
                try {
                    result = await send();
                } catch (error) {
                    result = { failure: error instanceof Error ? error.message : t('errors.failedToSendMessage') };
                }
                const outcome = { id, label, asker, result };
                const previous = state.results.findIndex(entry => entry.id === id);
                const composerOffline = isCurrentComposerDraft && typeof result === 'object' && result.homeUnreachable === true;
                if (composerOffline && !isCurrentComposerDraft()) return outcome;
                if (result !== 'waiting') {
                    const row: QuestionOutcome = { ...outcome, result, ...(composerOffline ? { composerOffline: true } : {}) };
                    const results = previous < 0 ? [...state.results, row]
                        : state.results.map((entry, index) => index === previous ? row : entry);
                    publish({ results });
                } else if (previous >= 0) {
                    publish({ results: state.results.filter(entry => entry.id !== id) });
                }
                return outcome;
            }));
            // Its answers held their move while the rest were in flight. A question left to answer or an answer
            // to fix keeps the person here.
            const answered = sendingNow.filter((_, index) => results[index]?.result === 'sent' || results[index]?.result === 'waiting');
            settle(answered.map(({ id }) => id), answered[0]?.moveOn);
            publishQuestions();
            return results;
        } finally {
            publish({ sendingCount: 0 });
        }
    }
    return {
        readState: () => state,
        async send() { await sendAnswers(state.ready); },
        readComposerReplyId: () => readComposerQuestion()?.id ?? null,
        clearComposerReplyFailure,
        async sendComposerReply(id: string, text: string, isCurrentDraft = () => true) {
            if (state.sendingCount > 0) return 'waiting';
            clearComposerReplyFailure(id);
            const question = readComposerQuestion();
            const reply = question?.replyFromComposer;
            // The caller presents a missing request because no card can publish that outcome.
            if (!question || !reply || question.id !== id) return null;
            const [answer] = await sendAnswers([{ ...question, send: () => reply(text) }], isCurrentDraft);
            return answer?.result ?? 'replaced';
        },
        settle,
        showFootNote(footNote: React.ReactNode) { publish({ footNote }); },
        dispose() {
            for (const unsubscribe of detached.values()) unsubscribe();
            detached.clear();
            questions.clear();
        },
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        register(question: GroupedQuestion, ready: boolean) {
            const { id, watchWithdrawal, sendDetached } = question;
            detached.get(id)?.();
            detached.delete(id);
            const entry = { question, ready };
            questions.set(id, entry);
            publishQuestions();
            return () => {
                if (questions.get(id) !== entry) return;
                if (watchWithdrawal && sendDetached && !settledIds.has(id)) {
                    // Retain only the occurrence and its draft sender after the editor leaves.
                    questions.set(id, { question: { id, label: question.label, asker: question.asker, send: sendDetached, moveOn: question.moveOn }, ready });
                    const unsubscribe = watchWithdrawal(() => {
                        questions.delete(id);
                        detached.get(id)?.();
                        detached.delete(id);
                        publishQuestions();
                    });
                    if (questions.has(id)) detached.set(id, unsubscribe);
                    else unsubscribe();
                } else {
                    questions.delete(id);
                }
                publishQuestions();
            };
        },
        registerWaiting(key: object) {
            waiting.add(key);
            publish({ waiting: waiting.size });
            return () => {
                waiting.delete(key);
                publish({ waiting: waiting.size });
            };
        },
    };
}

type ReadyQuestionGroup = ReturnType<typeof createReadyQuestionGroup>;
export type ComposerQuestionReply = Pick<ReadyQuestionGroup, 'readComposerReplyId' | 'sendComposerReply' | 'clearComposerReplyFailure' | 'subscribe'>;

const QuestionGroup = React.createContext<Readonly<{ group: ReadyQuestionGroup; single: boolean; composer?: ComposerOwnAnswer }> | null>(null);
export const QuestionGroupAsker = React.createContext<string | null>(null);

/** The message field as the place where the one question's own words are written. */
export type ComposerOwnAnswer = Readonly<{
    /** What stands in the message field answers this question. */
    typed: boolean;
    write(): void;
    send(): void;
}>;

export function useQuestionSendGroup() {
    return React.useContext(QuestionGroup);
}

export function ReadyQuestionEntry({ question, ready }: Readonly<{ question: ReadyQuestion; ready: boolean }>) {
    const group = useQuestionSendGroup()?.group;
    const asker = React.useContext(QuestionGroupAsker);
    const ref = React.useRef(question);
    ref.current = question;
    const { id, label, dismissAction, sendLabel } = question;
    const hasComposerReply = question.replyFromComposer !== undefined;
    const remember = question.remember;
    const rememberKind = remember?.destination.kind;
    const rememberRef = remember?.destination.kind === 'attached' ? remember.destination.ref : null;
    const rememberArtifactId = rememberRef?.artifactId;
    const rememberHome = rememberRef?.serverId;
    React.useLayoutEffect(() => {
        if (!group) return;
        return group.register({ id, label, asker, dismissAction, sendLabel,
            watchWithdrawal: question.watchWithdrawal,
            sendDetached: () => ref.current.id === id
                ? ref.current.sendDetached?.() ?? Promise.resolve('replaced')
                : Promise.resolve('replaced'),
            send: () => ref.current.id === id ? ref.current.send() : Promise.resolve('replaced'),
            ...(rememberKind && (rememberKind === 'new' || rememberArtifactId) ? {
                remember: {
                    destination: rememberKind === 'attached' && rememberArtifactId
                        ? { kind: 'attached', ref: { kind: 'doc', artifactId: rememberArtifactId, serverId: rememberHome } }
                        : { kind: 'new' },
                    send: (decision, onSettled) => ref.current.id === id
                        ? ref.current.remember?.send(decision, onSettled) ?? Promise.resolve('replaced')
                        : Promise.resolve('replaced'),
                },
            } : {}),
            ...(hasComposerReply ? {
                replyFromComposer: (text: string) => ref.current.id === id
                    ? ref.current.replyFromComposer?.(text) ?? Promise.resolve('replaced')
                    : Promise.resolve('replaced'),
            } : {}),
            moveOn: () => ref.current.moveOn?.() }, ready);
    }, [asker, group, id, label, ready, dismissAction, sendLabel, hasComposerReply, rememberKind, rememberArtifactId, rememberHome, question.watchWithdrawal]);
    return null;
}

/** Hands the tray's only question's note field to the foot; null leaves the foot to the buttons. */
export function useQuestionFootNote(note: React.ReactNode) {
    const group = useQuestionSendGroup()?.group;
    const shown = note !== null;
    React.useLayoutEffect(() => { if (shown) group?.showFootNote(note); }, [group, note, shown]);
    React.useLayoutEffect(() => shown ? () => group?.showFootNote(null) : undefined, [group, shown]);
}

/** Takes the place of its `ReadyQuestionEntry` while the Home keeps the question's answer. */
export function WaitingQuestionEntry() {
    const group = useQuestionSendGroup()?.group;
    React.useLayoutEffect(() => group?.registerWaiting({}), [group]);
    return null;
}

/**
 * `card` (Work › Needs you): the Send and its outcomes are cards on the worker cards' edges. `inline` (the composer
 * tray): they are the set's foot inside the host's own chrome, one hairline above, like the tray's inline cards.
 */
export type QuestionSendGroupChrome = 'card' | 'inline';

/** One question of a group that stands on its own: it goes out with its own Submit, not with the group's Send. */
export function UngroupedQuestion({ alone, children }: React.PropsWithChildren<Readonly<{ alone: boolean }>>) {
    const group = React.useContext(QuestionGroup);
    return <QuestionGroup.Provider value={alone ? null : group}>{children}</QuestionGroup.Provider>;
}

export function QuestionSendGroup({ children }: React.PropsWithChildren) {
    const [group] = React.useState(createReadyQuestionGroup);
    React.useEffect(() => () => group.dispose(), [group]);
    const value = React.useMemo(() => ({ group, single: false }), [group]);
    return (
        <QuestionGroup.Provider value={value}>
            {children}
            <QuestionSendBar group={group} chrome="card" />
            <QuestionSendResults group={group} chrome="card" />
        </QuestionGroup.Provider>
    );
}

/** The composer tray's set: its questions and their outcomes scroll, its Send stands in the tray's fixed foot. Null while no set shows. */
export function useInlineQuestionSendGroup(shown: boolean): ReadyQuestionGroup | null {
    // State, not a memo: React may drop a memo, and the group holds the set's choices and outcomes.
    const [group, setGroup] = React.useState(() => shown ? createReadyQuestionGroup() : null);
    React.useEffect(() => () => group?.dispose(), [group]);
    if (shown === (group !== null)) return group;
    const next = shown ? createReadyQuestionGroup() : null;
    setGroup(next);
    return next;
}

const subscribeToNoGroup = () => () => {};

/** Whether the set's Send still runs, so its host keeps the set together until every outcome is in. */
export function useQuestionGroupSending(group: ReadyQuestionGroup | null): boolean {
    return React.useSyncExternalStore(group?.subscribe ?? subscribeToNoGroup, () => (group?.readState().sendingCount ?? 0) > 0, () => false);
}

export function InlineQuestionSet(props: React.PropsWithChildren<Readonly<{
    group: ReadyQuestionGroup;
    single: boolean;
    composer?: ComposerOwnAnswer;
    /** The outcomes land at the end of the set, which the host may have scrolled away from its foot's Send. */
    onResults: (allSent: boolean) => void;
}>>) {
    const { group, single, composer } = props;
    const value = React.useMemo(() => ({ group, single, composer: single ? composer : undefined }), [composer, group, single]);
    return (
        <QuestionGroup.Provider value={value}>
            {props.children}
            <QuestionSendResults group={props.group} chrome="inline" onResults={props.onResults} />
        </QuestionGroup.Provider>
    );
}

function QuestionSendFrame({ chrome, testID, onLayout, children }: React.PropsWithChildren<Readonly<{ chrome: QuestionSendGroupChrome; testID?: string; onLayout?: () => void }>>) {
    if (chrome === 'inline') return <View testID={testID} onLayout={onLayout} style={styles.inlineFrame}>{children}</View>;
    return (
        <View testID={testID} style={styles.frame}>
            <SurfaceCard tone="muted" padding="none">{children}</SurfaceCard>
        </View>
    );
}

/**
 * One Send for every ready answer, at the foot of the asks it sends (lab session-orchestration W1/W3): how many of the
 * group's questions are answered, then the one primary. In Work it arrives with the first answer; the tray's foot stands
 * from the start, so answering never moves the questions.
 */
export function QuestionSendBar({ group, chrome, questionCount = 0, single = false, composer }: Readonly<{
    group: ReadyQuestionGroup;
    chrome: QuestionSendGroupChrome;
    /** How many questions the host shows: their forms load after the foot, so the group alone would first count none. */
    questionCount?: number;
    single?: boolean;
    composer?: ComposerOwnAnswer;
}>) {
    const { theme } = useUnistyles();
    const presentationTheme = usePluginUiTheme(theme);
    const { ready, total: grouped, waiting, sendingCount, dismissAction, sendLabel, footNote } = React.useSyncExternalStore(group.subscribe, group.readState, group.readState);
    const answered = sendingCount || ready.length;
    const total = Math.max(grouped, answered, questionCount - waiting);
    const label = t('sessionWork.needsYou.answered', { answered, total });
    // One dash per question, answered ones in the accent (lab W1 `.uws-send` meter).
    const segments = React.useMemo(() => Array.from({ length: total }, (_, index) => ({
        value: 1 / total,
        color: index < answered ? theme.colors.accent.blue : theme.colors.border.default,
    })), [answered, total, theme.colors.accent.blue, theme.colors.border.default]);
    if (answered === 0 && (chrome === 'card' || waiting > 0 && total === 0)) return null;
    const sending = sendingCount > 0;
    // Without a picked answer the words in the message field are the answer.
    const sendsComposer = single && answered === 0 && composer?.typed === true;
    return (
        <QuestionSendFrame chrome={chrome}>
            <View style={[styles.sendBar, chrome === 'inline' ? styles.sendBarInline : null]}>
                {single && footNote ? footNote : null}
                {single ? <View style={[styles.singleAction, footNote ? styles.singleActionBesideNote : null]}>{dismissAction}</View> : (
                    <>
                        <HappierProgress label={label} theme={presentationTheme} semantics="image" segments={segments}
                            segmentGap={theme.space.s2} trackColor="transparent" height={theme.space.s4} style={styles.meter} />
                        <Text testID="question-group-progress" numberOfLines={1} style={styles.progress}>{label}</Text>
                    </>
                )}
                <RoundButton testID={single ? 'ask-user-question.submit' : 'question-group-send'} size="small" display="default" loading={sending}
                    title={single ? sendLabel ?? t('tools.askUserQuestion.submit') : t('sessionWork.questions.send', { count: answered })}
                    disabled={sending || (answered === 0 && !sendsComposer)} onPress={() => { if (sendsComposer) composer.send(); else void group.send(); }} />
            </View>
        </QuestionSendFrame>
    );
}

/** What one Send did: a heading that says how many landed, then each answer's outcome (lab W3 sent/stale). */
function QuestionSendResults({ group, chrome, onResults }: Readonly<{ group: ReadyQuestionGroup; chrome: QuestionSendGroupChrome; onResults?: (allSent: boolean) => void }>) {
    const { theme } = useUnistyles();
    const { results, sendingCount } = React.useSyncExternalStore(group.subscribe, group.readState, group.readState);
    const allSent = results.every(({ result }) => result === 'sent');
    // Told once the whole Send ended. On a phone the outcomes, and the forms above them, get their place only after this
    // update, so that layout tells it again.
    const settled = results.length > 0 && sendingCount === 0;
    const revealOnLayout = React.useRef(false);
    React.useLayoutEffect(() => {
        revealOnLayout.current = settled;
        if (settled) onResults?.(allSent);
    }, [allSent, onResults, results, settled]);
    if (results.length === 0) return null;
    const sent = results.filter(({ result }) => result === 'sent').length;
    return (
        <QuestionSendFrame chrome={chrome} testID="question-group-results" onLayout={() => {
            // Later layouts leave the person's own scroll alone.
            if (revealOnLayout.current) onResults?.(allSent);
            revealOnLayout.current = false;
        }}>
            {sent > 0 || chrome === 'card' ? (
                <View style={styles.resultsHead}>
                    <Icon name="paper-plane-tilt" size={14} color={theme.colors.text.secondary} />
                    <Text testID="question-group-summary" numberOfLines={1} style={styles.summary}>
                        {sent === results.length
                            ? t('sessionWork.questions.sentAll', { count: sent })
                            : t('sessionWork.questions.sentSome', { sent, total: results.length })}
                    </Text>
                </View>
            ) : null}
            {results.map((outcome, index) => <QuestionSendResult key={outcome.id} outcome={outcome} first={index === 0} />)}
        </QuestionSendFrame>
    );
}

/** One answer's outcome: sent, refused because its question changed (the draft stays held), or unconfirmed. */
function QuestionSendResult(props: Readonly<{ outcome: QuestionOutcome; first: boolean }>) {
    const { theme } = useUnistyles();
    const { id, label, asker, result, composerOffline } = props.outcome;
    const sent = result === 'sent';
    const statusColor = sent || result === 'unconfirmed' ? theme.colors.text.secondary
        : result === 'replaced' ? theme.colors.state.attention.textForeground : theme.colors.state.danger.textForeground;
    return (
        <View testID={`question-group-result:${id}`} style={[styles.result, props.first ? null : { borderTopColor: theme.colors.border.subtle, borderTopWidth: StyleSheet.hairlineWidth }]}>
            <Icon name={sent ? 'check' : 'warning-circle'} size={14} color={statusColor} />
            <View style={styles.resultText}>
                <Text numberOfLines={2} style={styles.resultTitle}>{label}</Text>
                {asker ? <Text numberOfLines={1} style={styles.resultMeta}>{asker}</Text> : null}
                {sent ? null : (
                    <Text style={[styles.resultMeta, { color: statusColor }]}>
                        {composerOffline ? t('tools.askUserQuestion.composerOfflineRetry')
                            : typeof result === 'string' ? t(`sessionWork.questions.${result}`) : result.failure}
                    </Text>
                )}
            </View>
            {sent ? <Text numberOfLines={1} style={styles.resultMeta}>{t('sessionWork.questions.sent')}</Text> : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    // On the worker cards' edges (WorkNeedsYouCard's frame), with the section's gap after the last one.
    frame: {
        marginTop: theme.space.s4,
        marginBottom: theme.space.s16,
        marginHorizontal: HAPPIER_WORK_PANE_METRICS.rowInsetPx,
    },
    // In the tray the set's foot shares the cards' inset and parts from the last card by one hairline.
    inlineFrame: {
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.subtle,
    },
    sendBar: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s12,
        paddingVertical: theme.space.s8,
        paddingLeft: HAPPIER_PAGE_METRICS.cardPaddingPx,
        paddingRight: theme.space.s8,
    },
    sendBarInline: {
        paddingLeft: theme.space.s12,
        paddingRight: theme.space.s12,
    },
    singleAction: {
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: theme.space.s12,
    },
    // Lab `.fo6`: the note takes the line, the buttons keep their own width beside it.
    singleActionBesideNote: {
        flexGrow: 0,
        flexShrink: 0,
        flexBasis: 'auto',
    },
    meter: {
        width: theme.space.s40,
    },
    progress: {
        ...workTextStyle('cardMeta'),
        flex: 1,
        minWidth: 0,
        color: theme.colors.text.secondary,
    },
    resultsHead: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        paddingHorizontal: HAPPIER_PAGE_METRICS.cardPaddingPx,
        paddingTop: HAPPIER_PAGE_METRICS.cardPaddingPx,
        paddingBottom: theme.space.s4,
    },
    summary: {
        ...workTextStyle('cardTitle'),
        flex: 1,
        minWidth: 0,
        color: theme.colors.text.primary,
    },
    result: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s8,
        marginHorizontal: HAPPIER_PAGE_METRICS.cardPaddingPx,
        paddingVertical: theme.space.s12,
    },
    resultText: {
        flex: 1,
        minWidth: 0,
        gap: theme.space.s2,
    },
    resultTitle: {
        ...workTextStyle('rowTitle'),
        color: theme.colors.text.primary,
    },
    resultMeta: {
        ...workTextStyle('cardMeta'),
        color: theme.colors.text.secondary,
    },
}));
