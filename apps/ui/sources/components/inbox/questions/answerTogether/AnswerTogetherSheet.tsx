import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { WizardStepDots } from '@/components/onboarding/ui/WizardStepDots';
import type { QuestionSet, QuestionSetEntry, QuestionSetState } from '@/components/tools/renderers/workflow/questionSet';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { OneByOne, OneByOneArrivals } from '@/components/ui/oneByOne/OneByOne';
import { Text } from '@/components/ui/text/Text';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';

import { AnswerAsker } from './AnswerAsker';
import { CheckAnswers } from './CheckAnswers';
import { SayInOneGo } from './SayInOneGo';

export type AnswerTogetherView = 'one' | 'check';

type SheetProps = CustomModalInjectedProps & Readonly<{
    set: QuestionSetState & Pick<QuestionSet, 'includeArrivals' | 'go' | 'next' | 'previous' | 'skip' | 'include' | 'send' | 'checkAgain'>;
    initialView: AnswerTogetherView;
    /** The real question with its choices, pictures and help. */
    renderQuestion: (entry: QuestionSetEntry) => React.ReactNode;
    /** Leaves for the chat that asked; the answers stay as they are. */
    onOpenAsker: (entry: QuestionSetEntry) => void;
    /** Offered while several questions wait for an answer: the person answers them all in their own words. */
    onSay?: (words: string) => void;
    /** What somebody who was asked prepares; its line stands above the answers, a question shows its own. */
    renderHelp?: (view: AnswerTogetherView) => React.ReactNode;
}>;

const settled = (entry: QuestionSetEntry) => entry.outcome === 'sent' || entry.outcome === 'waiting' || entry.outcome === 'replaced' || entry.outcome === 'unconfirmed';

/** Several questions in one go: one at a time, then every answer once more, one Send, and what became of each. */
export function AnswerTogetherSheet(props: SheetProps) {
    const { set, setChrome, onClose } = props;
    const { entries, arrivals, currentKey, sending } = set;
    const gutter = useFlowSheetGutterPx();
    const [view, setView] = React.useState<AnswerTogetherView>(props.initialView);
    const [sentOnce, setSentOnce] = React.useState(() => entries.some(entry => entry.outcome !== null && entry.outcome !== 'replaced'));
    const at = Math.max(0, entries.findIndex(entry => entry.key === currentKey));
    const entry = entries[at];
    const last = at === entries.length - 1;
    const answered = entry !== undefined && entry.answered === entry.total;
    // What Send takes along: a refused answer goes again only by its own Retry.
    const ready = React.useMemo(() => entries.filter(row => row.ready && !row.skipped && row.outcome === null), [entries]);
    const left = entries.filter(row => row.outcome === null && !ready.includes(row)).length;
    // A question that closes before Send is no result yet: the rest can still be sent.
    const outcomes = sentOnce || entries.every(settled);

    const commands = React.useRef(set);
    commands.current = set;
    const goOn = React.useCallback(() => {
        if (last) setView('check');
        else commands.current.next();
    }, [last]);
    const leaveOut = React.useCallback(() => {
        if (entry) commands.current.skip(entry.key);
        goOn();
    }, [entry, goOn]);
    const send = React.useCallback(() => {
        setSentOnce(true);
        void commands.current.send(ready.map(row => row.key));
    }, [ready]);
    const change = React.useCallback((key: string) => {
        commands.current.include(key);
        commands.current.go(key);
        setView('one');
    }, []);
    const previous = React.useMemo(() => at > 0 ? () => commands.current.previous() : undefined, [at]);

    React.useEffect(() => {
        if (view === 'one') {
            const total = entries.length;
            setChrome?.({ kind: 'card', header: 'question', screenKey: 'one', headerTop: total > 1 ? <WizardStepDots kind="flow" currentStepIndex={at} stepCount={total} /> : null,
                title: t('answerTogether.title', { count: total }), subtitle: t('answerTogether.subtitle'),
                back: previous ? { onPress: previous, testID: 'answer-together.previous' } : undefined,
                footer: <ModalCardFooterActions note={null}
                    noteAction={!last ? { label: t('answerTogether.check'), onPress: () => setView('check'), testID: 'answer-together.to-check' } : undefined}>
                    {!entry || settled(entry) ? null : <RoundButton testID="answer-together.skip" display="ghost" title={t('answerTogether.skip')} onPress={leaveOut} />}
                    <RoundButton testID="answer-together.next" title={t(last ? 'answerTogether.check' : 'answerTogether.next')} disabled={!answered && !(entry && settled(entry))} onPress={goOn} />
                </ModalCardFooterActions> });
            return;
        }
        const waiting = entries.filter(row => row.outcome === 'waiting').length;
        const sent = entries.filter(row => row.outcome === 'sent').length;
        const trouble = entries.filter(row => row.outcome !== null && row.outcome !== 'sent' && row.outcome !== 'waiting').length;
        const tried = sent + waiting + trouble;
        const rest = t('answerTogether.doneSubtitle', { waiting, left: trouble });
        // Nothing failed when every answer waits: the head says what they wait for, not "0 sent".
        const allWait = waiting > 0 && waiting === tried;
        const done = outcomes && !sending && tried > 0;
        setChrome?.({ kind: 'card', header: 'question', screenKey: 'check', headerTop: null,
            title: !done ? t('answerTogether.check') : allWait ? rest : t('answerTogether.doneTitle', { sent, total: tried }),
            subtitle: done ? allWait ? undefined : rest || undefined : t('answerTogether.subtitle'),
            back: done || sending ? undefined : { onPress: () => setView('one'), testID: 'answer-together.back' },
            footer: <ModalCardFooterActions note={left > 0 ? t('answerTogether.staysOpen', { count: left }) : null}>
                {done && ready.length > 0 ? <RoundButton testID="answer-together.done" display="ghost" title={t('common.done')} onPress={onClose} /> : null}
                {done && ready.length === 0 ? <RoundButton testID="answer-together.done" title={t('common.done')} onPress={onClose} />
                    : <RoundButton testID="answer-together.send" title={t('sessionWork.questions.send', { count: sending ? entries.filter(row => row.sending).length : ready.length })}
                        loading={sending} disabled={sending || ready.length === 0} onPress={send} />}
            </ModalCardFooterActions> });
    }, [answered, at, entries, entry, goOn, last, leaveOut, left, onClose, outcomes, previous, ready, send, sending, setChrome, view]);

    const arrived = arrivals.length > 0 ? { line: t('answerTogether.arrived', { count: arrivals.length }), action: t('answerTogether.addArrived'),
        onAdd: () => commands.current.includeArrivals() } : undefined;
    return (
        <View style={[styles.body, { paddingHorizontal: gutter }]}>
            {props.renderHelp?.(view)}
            {view === 'one' && at === 0 && props.onSay ? <SayInOneGo onSay={props.onSay} /> : null}
            {view === 'one' && entry ? (
                <OneByOne itemKey={entry.key} position={at} onNext={answered || settled(entry) ? goOn : noop} onPrevious={previous} arrived={arrived}>
                    <View style={styles.question}>
                        <View style={styles.head}>
                            <Pressable testID="answer-together.asker" accessibilityRole="link" accessibilityLabel={t('answerTogether.openAsker', { name: entry.member.sessionTitle })}
                                onPress={() => props.onOpenAsker(entry)} style={styles.asker}>
                                <AnswerAsker member={entry.member} />
                            </Pressable>
                            <Text variant="meta" style={styles.position}>{t('answerTogether.position', { current: at + 1, total: entries.length })}</Text>
                        </View>
                        {settled(entry) ? <CheckAnswers entries={[entry]} onChange={change} onTryAgain={noop} onCheckAgain={key => { void commands.current.checkAgain(key); }} />
                            : props.renderQuestion(entry)}
                    </View>
                </OneByOne>
            ) : <>
                {arrived ? <OneByOneArrivals {...arrived} /> : null}
                <CheckAnswers entries={entries} onChange={change} onTryAgain={key => { void commands.current.send([key]); }}
                    onCheckAgain={key => { void commands.current.checkAgain(key); }} />
            </>}
        </View>
    );
}

const noop = () => {};

const styles = StyleSheet.create((theme) => ({
    body: { paddingBottom: theme.space.s8 },
    question: { gap: theme.space.s10 },
    head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.space.s12 },
    asker: { flexShrink: 1, minWidth: 0 },
    position: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
}));
