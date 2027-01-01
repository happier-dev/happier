import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { WizardStepDots } from '@/components/onboarding/ui/WizardStepDots';
import { normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { QuestionTitleAbove } from '@/components/tools/renderers/workflow/QuestionFields';
import type { QuestionSet, QuestionSetEntry, QuestionSetState } from '@/components/tools/renderers/workflow/questionSet';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { OneByOne, OneByOneArrivals } from '@/components/ui/oneByOne/OneByOne';
import { Text } from '@/components/ui/text/Text';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { AnswerAsker } from './AnswerAsker';
import { SettledQuestion } from './SettledQuestion';

export type AnswerTogetherView = 'one' | 'check';

type SheetProps = CustomModalInjectedProps & Readonly<{
    set: QuestionSetState & Pick<QuestionSet, 'includeArrivals' | 'go' | 'next' | 'previous' | 'skip' | 'include' | 'send' | 'checkAgain'>;
    initialView: AnswerTogetherView;
    /** The list behind the window shows what became of each answer, so Send closes it. */
    closeOnSend?: boolean;
    /** The rows these questions were picked from are let go. */
    onSent?: () => void;
    /** The real question with its choices, pictures and help. */
    renderQuestion: (entry: QuestionSetEntry) => React.ReactNode;
    /** Leaves for the chat that asked; the answers stay as they are. */
    onOpenAsker: (entry: QuestionSetEntry) => void;
    /** The line for all of the questions, above them. */
    renderSay?: () => React.ReactNode;
}>;

const isFailed = (entry: QuestionSetEntry) => typeof entry.outcome === 'object' && entry.outcome !== null;
/** Its question can't be answered any more; a refused answer still can. */
const settled = (entry: QuestionSetEntry) => entry.outcome !== null && !isFailed(entry);

/** Several questions in one go: one at a time, or all of them in one list, with one Send that says how many go where. */
export function AnswerTogetherSheet(props: SheetProps) {
    const { set, setChrome, onClose, closeOnSend, onSent } = props;
    const { entries, arrivals, currentKey, sending } = set;
    const { theme } = useUnistyles();
    const gutter = useFlowSheetGutterPx();
    const phone = useDeviceType() === 'phone';
    const [view, setView] = React.useState<AnswerTogetherView>(props.initialView);
    const total = entries.length;
    const at = Math.max(0, entries.findIndex(entry => entry.key === currentKey));
    const entry = entries[at];
    const last = at === total - 1;
    const answered = entry !== undefined && entry.answered === entry.total;
    // What Send takes along: a refused answer goes again only by its own button.
    const ready = React.useMemo(() => entries.filter(row => row.ready && !row.skipped && row.outcome === null), [entries]);
    // A refused answer leaves its question open too.
    const left = entries.filter(row => !settled(row) && !row.sending && !ready.includes(row)).length;
    const done = !sending && ready.length === 0 && entries.some(row => row.outcome !== null && row.outcome !== 'replaced');

    const commands = React.useRef(set);
    commands.current = set;
    const toList = React.useCallback(() => {
        // Skipped means "not now" in the walk; in the list, where it stands with the others, it is simply still open.
        for (const row of commands.current.entries) if (row.skipped && row.answered === 0) commands.current.include(row.key);
        setView('check');
    }, []);
    const goOn = React.useCallback(() => {
        if (last) toList();
        else commands.current.next();
    }, [last, toList]);
    const leaveOut = React.useCallback(() => {
        if (entry) commands.current.skip(entry.key);
        goOn();
    }, [entry, goOn]);
    const send = React.useCallback(() => {
        void commands.current.send(ready.map(row => row.key));
        onSent?.();
        if (closeOnSend) onClose();
    }, [closeOnSend, onClose, onSent, ready]);
    const previous = React.useMemo(() => at > 0 ? () => commands.current.previous() : undefined, [at]);
    // One question alone is the window's own title.
    const only = total === 1 && entry ? normalizeAskUserQuestionInput(entry.member.request.arguments)?.questions : undefined;
    const titled = only?.length === 1;
    const title = titled ? only[0]!.question : t('answerTogether.title', { count: total });

    React.useEffect(() => {
        if (view === 'one') {
            setChrome?.({ kind: 'card', header: 'question', screenKey: 'one', headerTop: total > 1 ? <WizardStepDots kind="flow" currentStepIndex={at} stepCount={total} /> : null,
                title: t('answerTogether.title', { count: total }), subtitle: t('answerTogether.subtitle'),
                back: previous ? { onPress: previous, testID: 'answer-together.previous' } : undefined,
                footer: <ModalCardFooterActions note={null}
                    noteAction={!last ? { label: t('answerTogether.check'), onPress: toList, testID: 'answer-together.to-check' } : undefined}>
                    {!entry || settled(entry) ? null : <RoundButton testID="answer-together.skip" display="ghost" title={t('answerTogether.skip')} onPress={leaveOut} />}
                    <RoundButton testID="answer-together.next" title={t(last ? 'answerTogether.check' : 'answerTogether.next')} disabled={!answered && !(entry && settled(entry))} onPress={goOn} />
                </ModalCardFooterActions> });
            return;
        }
        const chats = [...new Map(ready.map(row => [row.member.address.sessionId, row.member.sessionTitle]))];
        const note = done && left === 0 ? null : ready.length > 0 && left === 0
            ? { icon: 'check' as const, words: t('answerTogether.goesTo', { count: ready.length, chats: chats.length, chat: chats[0]?.[1] ?? '' }) }
            : { icon: 'circle' as const, words: ready.length > 0 || done ? t('answerTogether.staysOpen', { count: left }) : t('answerTogether.leaveOut') };
        const primary = done ? <RoundButton testID="answer-together.done" title={t('common.done')} onPress={onClose} />
            : <RoundButton testID="answer-together.send" title={t('answerTogether.send', { count: sending ? entries.filter(row => row.sending).length : ready.length })}
                loading={sending} disabled={sending || ready.length === 0} onPress={send} />;
        const cancel = { testID: 'answer-together.cancel', onPress: onClose };
        setChrome?.({ kind: 'card', header: 'question', screenKey: 'check', headerTop: null, title,
            subtitle: total > 1 ? t('answerTogether.subtitle') : undefined, back: undefined,
            footer: <ModalCardFooterActions cancel={done || phone ? undefined : cancel}
                lead={note && total > 1 ? <View style={styles.note}>
                    <Icon name={note.icon} size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
                    <Text testID="answer-together.note" variant="body" style={styles.quiet}>{note.words}</Text>
                </View> : undefined}>
                {phone && !done ? <View style={styles.pair}>
                    <View style={styles.half}><RoundButton {...cancel} display="ghost" title={t('common.cancel')} /></View>
                    <View style={styles.half}>{primary}</View>
                </View> : primary}
            </ModalCardFooterActions> });
    }, [answered, at, done, entries, entry, goOn, last, leaveOut, left, onClose, phone, previous, ready, send, sending, setChrome, theme.colors.text.secondary, title, toList, total, view]);

    const arrived = arrivals.length > 0 ? { line: t('answerTogether.arrived', { count: arrivals.length }), action: t('answerTogether.addArrived'),
        onAdd: () => commands.current.includeArrivals() } : undefined;
    const settledRow = (row: QuestionSetEntry, underQuestion = false) => <SettledQuestion entry={row} underQuestion={underQuestion} onSendAgain={sendAgain} onLook={look} />;
    const sendAgain = (key: string) => { void commands.current.send([key]); };
    const look = (key: string) => { void commands.current.checkAgain(key); };
    const asker = (row: QuestionSetEntry) => <Pressable testID={`answer-together.asker:${row.key}`} accessibilityRole="link"
        accessibilityLabel={t('answerTogether.openAsker', { name: row.member.sessionTitle })} onPress={() => props.onOpenAsker(row)} style={styles.asker}>
        <AnswerAsker member={row.member} />
    </Pressable>;
    return (
        <View style={[styles.body, { paddingHorizontal: gutter }]}>
            {total > 1 && (view === 'check' || at === 0) && entries.some(row => !row.sending && !settled(row)) ? props.renderSay?.() : null}
            {view === 'one' && entry ? (
                <OneByOne itemKey={entry.key} position={at} onNext={answered || settled(entry) ? goOn : noop} onPrevious={previous} arrived={arrived}>
                    <View style={styles.question}>
                        <View style={styles.head}>
                            {asker(entry)}
                            <Text variant="meta" style={styles.position}>{t('answerTogether.position', { current: at + 1, total })}</Text>
                        </View>
                        {settled(entry) ? settledRow(entry) : props.renderQuestion(entry)}
                    </View>
                </OneByOne>
            ) : <View testID="answer-together.check">
                {arrived ? <OneByOneArrivals {...arrived} /> : null}
                {entries.map((row, index) => <View key={row.key} testID={`answer-together.row:${row.key}`} style={index > 0 ? styles.ruled : null}>
                    {row.sending || settled(row) ? settledRow(row) : <>
                        {total > 1 ? asker(row) : null}
                        {row.skipped ? <SkippedQuestion entry={row} onInclude={() => commands.current.include(row.key)} /> : <QuestionTitleAbove.Provider value={titled}>{props.renderQuestion(row)}</QuestionTitleAbove.Provider>}
                        {isFailed(row) ? <View style={styles.refused}>{settledRow(row, true)}</View> : null}
                    </>}
                </View>)}
            </View>}
        </View>
    );
}

/** A question the person skipped after answering it: it stays out until they take it back in. */
function SkippedQuestion({ entry, onInclude }: Readonly<{ entry: QuestionSetEntry; onInclude: () => void }>) {
    const questions = normalizeAskUserQuestionInput(entry.member.request.arguments)?.questions ?? [];
    return <View style={styles.skipped}>
        {questions.map((question, index) => <Text key={`${question.answerKey}:${index}`} emphasis="semiBold" style={styles.words}>{question.question}</Text>)}
        <View style={styles.head}>
            <Text variant="body" style={styles.quiet}>{t('answerTogether.skipped')}</Text>
            <TextLinkButton testID={`answer-together.include:${entry.key}`} size="meta" tone="strong" label={t('answerTogether.include')} onPress={onInclude} />
        </View>
    </View>;
}

const noop = () => {};

const styles = StyleSheet.create((theme) => ({
    body: { paddingBottom: theme.space.s8 },
    question: { gap: theme.space.s10 },
    head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.space.s12 },
    asker: { flexShrink: 1, minWidth: 0, alignSelf: 'flex-start', marginBottom: 3 },
    position: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    ruled: { marginTop: theme.space.s20, paddingTop: 18, borderTopWidth: 1, borderTopColor: theme.colors.border.default },
    refused: { marginTop: theme.space.s10 },
    skipped: { gap: theme.space.s4 },
    words: { color: theme.colors.text.primary, fontSize: 15, lineHeight: 21 },
    quiet: { color: theme.colors.text.secondary, flexShrink: 1 },
    note: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    pair: { flexDirection: 'row', gap: theme.space.s8 },
    half: { flex: 1 },
}));
