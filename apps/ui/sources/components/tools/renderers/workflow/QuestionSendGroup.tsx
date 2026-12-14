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
import { t } from '@/text';

export type GroupedQuestionResult = 'sent' | 'replaced' | 'unconfirmed' | Readonly<{ failure: string }>;

type ReadyQuestion = Readonly<{
    id: string;
    label: string;
    send: () => Promise<GroupedQuestionResult>;
}>;

/** A question as the group holds it: who asked it travels beside the question, never inside its words. */
type GroupedQuestion = ReadyQuestion & Readonly<{ asker: string | null }>;

type QuestionGroupState = Readonly<{ ready: readonly GroupedQuestion[]; total: number }>;

/** Every question in the group, answered or not, so its one Send can say how many are ready (lab W1 "3 of 3 answered"). */
function createReadyQuestionGroup() {
    const questions = new Map<object, Readonly<{ question: GroupedQuestion; ready: boolean }>>();
    const listeners = new Set<() => void>();
    let state: QuestionGroupState = { ready: [], total: 0 };
    function publish() {
        const entries = [...questions.values()];
        state = { ready: entries.filter(entry => entry.ready).map(entry => entry.question), total: entries.length };
        listeners.forEach(listener => listener());
    }
    return {
        read: () => state.ready,
        readState: () => state,
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        register(key: object, question: GroupedQuestion, ready: boolean) {
            questions.set(key, { question, ready });
            publish();
            return () => {
                questions.delete(key);
                publish();
            };
        },
    };
}

const QuestionGroup = React.createContext<ReturnType<typeof createReadyQuestionGroup> | null>(null);
export const QuestionGroupAsker = React.createContext<string | null>(null);

export function useGroupedQuestion(): boolean {
    return React.useContext(QuestionGroup) !== null;
}

export function ReadyQuestionEntry({ question, ready }: Readonly<{ question: ReadyQuestion; ready: boolean }>) {
    const group = React.useContext(QuestionGroup);
    const asker = React.useContext(QuestionGroupAsker);
    const ref = React.useRef(question);
    ref.current = question;
    const { id, label } = question;
    React.useLayoutEffect(() => {
        if (!group) return;
        return group.register(ref, { id, label, asker,
            send: () => ref.current.id === id ? ref.current.send() : Promise.resolve('replaced') }, ready);
    }, [asker, group, id, label, ready]);
    return null;
}

/**
 * `card` (Work › Needs you): the Send and its outcomes are cards on the worker cards' edges. `inline` (the composer
 * tray): they are the set's foot inside the host's own chrome, one hairline above, like the tray's inline cards.
 */
export type QuestionSendGroupChrome = 'card' | 'inline';

export function QuestionSendGroup({ children, chrome = 'card' }: React.PropsWithChildren<Readonly<{ chrome?: QuestionSendGroupChrome }>>) {
    const [group] = React.useState(createReadyQuestionGroup);
    return <QuestionGroup.Provider value={group}>{children}<QuestionSendGroupControls group={group} chrome={chrome} /></QuestionGroup.Provider>;
}

function QuestionSendFrame({ chrome, testID, children }: React.PropsWithChildren<Readonly<{ chrome: QuestionSendGroupChrome; testID?: string }>>) {
    if (chrome === 'inline') return <View testID={testID} style={styles.inlineFrame}>{children}</View>;
    return (
        <View testID={testID} style={styles.frame}>
            <SurfaceCard tone="muted" padding="none">{children}</SurfaceCard>
        </View>
    );
}

type QuestionOutcome = Readonly<{ id: string; label: string; asker: string | null; result: GroupedQuestionResult }>;

function QuestionSendGroupControls({ group, chrome }: Readonly<{ group: ReturnType<typeof createReadyQuestionGroup>; chrome: QuestionSendGroupChrome }>) {
    const { ready, total } = React.useSyncExternalStore(group.subscribe, group.readState, group.readState);
    const sending = React.useRef(false);
    const [sendingCount, setSendingCount] = React.useState(0);
    const [results, setResults] = React.useState<readonly QuestionOutcome[]>([]);
    const send = async () => {
        const sendingNow = group.read();
        if (sending.current || sendingNow.length === 0) return;
        sending.current = true;
        setSendingCount(sendingNow.length);
        try {
            setResults(await Promise.all(sendingNow.map(async ({ id, label, asker, send }) => ({ id, label, asker, result: await send() }))));
        } finally {
            sending.current = false;
            setSendingCount(0);
        }
    };
    const count = sendingCount || ready.length;
    return <>
        {/* One Send for every ready answer, a card at the foot of the asks it sends (lab session-orchestration W1/W3):
            how many of the group's questions are answered, then the one primary. */}
        {count > 0 ? (
            <QuestionSendBar chrome={chrome} answered={count} total={Math.max(total, count)} sending={sendingCount > 0} onSend={() => { void send(); }} />
        ) : null}
        {results.length > 0 ? <QuestionSendResults chrome={chrome} results={results} /> : null}
    </>;
}

function QuestionSendBar(props: Readonly<{ chrome: QuestionSendGroupChrome; answered: number; total: number; sending: boolean; onSend: () => void }>) {
    const { theme } = useUnistyles();
    const presentationTheme = usePluginUiTheme(theme);
    const { answered, total } = props;
    const label = t('sessionWork.needsYou.answered', { answered, total });
    // One dash per question, answered ones in the accent (lab W1 `.uws-send` meter).
    const segments = React.useMemo(() => Array.from({ length: total }, (_, index) => ({
        value: 1 / total,
        color: index < answered ? theme.colors.accent.blue : theme.colors.border.default,
    })), [answered, total, theme.colors.accent.blue, theme.colors.border.default]);
    return (
        <QuestionSendFrame chrome={props.chrome}>
            <View style={[styles.sendBar, props.chrome === 'inline' ? styles.sendBarInline : null]}>
                <HappierProgress label={label} theme={presentationTheme} semantics="image" segments={segments}
                    segmentGap={theme.space.s2} trackColor="transparent" height={theme.space.s4} style={styles.meter} />
                <Text testID="question-group-progress" numberOfLines={1} style={styles.progress}>{label}</Text>
                <RoundButton testID="question-group-send" size="small" display="default" loading={props.sending}
                    title={t('sessionWork.questions.send', { count: answered })} disabled={props.sending} onPress={props.onSend} />
            </View>
        </QuestionSendFrame>
    );
}

/** What one Send did: a heading that says how many landed, then each answer's outcome (lab W3 sent/stale). */
function QuestionSendResults({ chrome, results }: Readonly<{ chrome: QuestionSendGroupChrome; results: readonly QuestionOutcome[] }>) {
    const { theme } = useUnistyles();
    const sent = results.filter(({ result }) => result === 'sent').length;
    return (
        <QuestionSendFrame chrome={chrome} testID="question-group-results">
                <View style={styles.resultsHead}>
                    <Icon name="paper-plane-tilt" size={14} color={theme.colors.text.secondary} />
                    <Text testID="question-group-summary" numberOfLines={1} style={styles.summary}>
                        {sent === results.length
                            ? t('sessionWork.questions.sentAll', { count: sent })
                            : t('sessionWork.questions.sentSome', { sent, total: results.length })}
                    </Text>
                </View>
                {results.map((outcome, index) => <QuestionSendResult key={outcome.id} outcome={outcome} first={index === 0} />)}
        </QuestionSendFrame>
    );
}

/** One answer's outcome: sent, refused because its question changed (the draft stays held), or unconfirmed. */
function QuestionSendResult(props: Readonly<{ outcome: QuestionOutcome; first: boolean }>) {
    const { theme } = useUnistyles();
    const { id, label, asker, result } = props.outcome;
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
                        {typeof result === 'string' ? t(`sessionWork.questions.${result}`) : result.failure}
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
