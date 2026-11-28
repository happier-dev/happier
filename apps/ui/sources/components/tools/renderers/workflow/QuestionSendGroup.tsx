import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

export type GroupedQuestionResult = 'sent' | 'replaced' | 'unconfirmed' | Readonly<{ failure: string }>;

type ReadyQuestion = Readonly<{
    id: string;
    label: string;
    send: () => Promise<GroupedQuestionResult>;
}>;

type QuestionGroupState = Readonly<{ ready: readonly ReadyQuestion[]; total: number }>;

/** Every question in the group, answered or not, so its one Send can say how many are ready (lab W1 "3 of 3 answered"). */
function createReadyQuestionGroup() {
    const questions = new Map<object, Readonly<{ question: ReadyQuestion; ready: boolean }>>();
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
        register(key: object, question: ReadyQuestion, ready: boolean) {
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
        return group.register(ref, { id, label: asker ? `${asker} · ${label}` : label,
            send: () => ref.current.id === id ? ref.current.send() : Promise.resolve('replaced') }, ready);
    }, [asker, group, id, label, ready]);
    return null;
}

export function QuestionSendGroup({ children }: React.PropsWithChildren) {
    const [group] = React.useState(createReadyQuestionGroup);
    return <QuestionGroup.Provider value={group}>{children}<QuestionSendGroupControls group={group} /></QuestionGroup.Provider>;
}

function QuestionSendGroupControls({ group }: Readonly<{ group: ReturnType<typeof createReadyQuestionGroup> }>) {
    const { ready, total } = React.useSyncExternalStore(group.subscribe, group.readState, group.readState);
    const { theme } = useUnistyles();
    const sending = React.useRef(false);
    const [sendingCount, setSendingCount] = React.useState(0);
    const [results, setResults] = React.useState<readonly Readonly<{
        id: string; label: string; result: GroupedQuestionResult;
    }>[]>([]);
    const send = async () => {
        const sendingNow = group.read();
        if (sending.current || sendingNow.length === 0) return;
        sending.current = true;
        setSendingCount(sendingNow.length);
        try {
            setResults(await Promise.all(sendingNow.map(async ({ id, label, send }) => ({ id, label, result: await send() }))));
        } finally {
            sending.current = false;
            setSendingCount(0);
        }
    };
    const count = sendingCount || ready.length;
    return <>
        {/* One Send for every ready answer, at the foot of the asks it sends (lab session-orchestration W1/W3): how many
            of the group's questions are answered, then the one primary. */}
        {count > 0 ? (
            <View style={[styles.sendBar, { borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.elevated }]}>
                <Text testID="question-group-progress" variant="meta" numberOfLines={1} style={[styles.progress, { color: theme.colors.text.secondary }]}>
                    {t('sessionWork.needsYou.answered', { answered: count, total: Math.max(total, count) })}
                </Text>
                <RoundButton testID="question-group-send" size="small" display="default"
                    title={t('sessionWork.questions.send', { count })} disabled={sendingCount > 0} onPress={() => { void send(); }} />
            </View>
        ) : null}
        {results.length > 0 ? (
            <View testID="question-group-results" style={styles.results}>
                {results.map(({ id, label, result }) => <QuestionSendResult key={id} id={id} label={label} result={result} />)}
            </View>
        ) : null}
    </>;
}

/** One answer's outcome: sent, refused because its question changed (the draft stays held), or unconfirmed. */
function QuestionSendResult(props: Readonly<{ id: string; label: string; result: GroupedQuestionResult }>) {
    const { theme } = useUnistyles();
    const { result } = props;
    const sent = result === 'sent';
    const statusColor = sent || result === 'unconfirmed' ? theme.colors.text.secondary
        : result === 'replaced' ? theme.colors.state.attention.textForeground : theme.colors.state.danger.textForeground;
    return (
        <View testID={`question-group-result:${props.id}`} style={styles.result}>
            <Icon name={sent ? 'check' : 'warning-circle'} size={14} color={sent ? theme.colors.text.secondary : statusColor} />
            <View style={styles.resultText}>
                <Text variant="body" numberOfLines={2}>{props.label}</Text>
                <Text variant="meta" style={{ color: statusColor }}>{typeof result === 'string' ? t(`sessionWork.questions.${result}`) : result.failure}</Text>
            </View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    sendBar: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s12,
        marginTop: theme.space.s12,
        paddingVertical: theme.space.s8,
        paddingLeft: theme.space.s16,
        paddingRight: theme.space.s8,
        borderRadius: theme.borderRadius.lg,
        borderWidth: StyleSheet.hairlineWidth,
    },
    progress: {
        flex: 1,
        minWidth: 0,
    },
    results: {
        gap: theme.space.s8,
        paddingTop: theme.space.s12,
    },
    result: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s8,
    },
    resultText: {
        flex: 1,
        minWidth: 0,
        gap: theme.space.s2,
    },
}));
