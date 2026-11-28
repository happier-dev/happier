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

function createReadyQuestionGroup() {
    const questions = new Map<object, ReadyQuestion>();
    const listeners = new Set<() => void>();
    let ready: readonly ReadyQuestion[] = [];
    function publish() {
        ready = [...questions.values()];
        listeners.forEach(listener => listener());
    }
    return {
        read: () => ready,
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        register(key: object, question: ReadyQuestion) {
            questions.set(key, question);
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
        if (!group || !ready) return;
        return group.register(ref, { id, label: asker ? `${asker} · ${label}` : label,
            send: () => ref.current.id === id ? ref.current.send() : Promise.resolve('replaced') });
    }, [asker, group, id, label, ready]);
    return null;
}

export function QuestionSendGroup({ children }: React.PropsWithChildren) {
    const [group] = React.useState(createReadyQuestionGroup);
    return <QuestionGroup.Provider value={group}>{children}<QuestionSendGroupControls group={group} /></QuestionGroup.Provider>;
}

function QuestionSendGroupControls({ group }: Readonly<{ group: ReturnType<typeof createReadyQuestionGroup> }>) {
    const ready = React.useSyncExternalStore(group.subscribe, group.read, group.read);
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
        {/* One Send for every ready answer, at the foot of the asks it sends (lab session-orchestration W3). */}
        {count > 0 ? (
            <View style={styles.sendBar}>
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
        justifyContent: 'flex-end',
        paddingTop: theme.space.s12,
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
