import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { ToolFindText } from '../core/ToolFindText';
import { describeAnswersWithQuestions, describeRecordedAnswers, type Question } from './askUserQuestionContent';
import type { BotQuestionMemoryChange, SavedBotQuestionMemory } from './botQuestionMemory';
import { QuestionCard, QuestionLine, QuestionLineLead } from './QuestionCard';
import { answerFitsFoot, QuestionFields, QuestionOwnAnswerField } from './QuestionFields';
import { areAllQuestionsAnswered, buildQuestionFormAnswers, readQuestionFormAnswers } from './questionFormAnswers';
import type { QuestionFormState } from './useQuestionForm';

type RecordedAnswer = Readonly<{ answers?: unknown; answerDetails?: unknown }>;

/** What was kept since, where the person or the Bot worded it anew; the answer alone when it still follows the question. */
function readKeptSince(questions: readonly Question[], recorded: RecordedAnswer | null, kept: SavedBotQuestionMemory | null) {
    if (!kept || !recorded || kept.text === describeAnswersWithQuestions(questions, describeRecordedAnswers(questions, recorded))) return null;
    const [question] = questions;
    const lead = `${question?.question ?? ''} `;
    return question && questions.length === 1 && kept.text.startsWith(lead)
        ? { sentence: kept.text, question, answer: kept.text.slice(lead.length) } : { sentence: kept.text };
}

/**
 * An answered question in the conversation (lab agents-at-work-1227, story 5): one line with the answer. Where the
 * answer is kept, Change opens the same card again.
 */
export function AnsweredQuestion(props: Readonly<{
    rows: readonly Readonly<{ key: string; qIndex: number; header?: string; question: string; value: string }>[];
    questions: readonly Question[];
    recorded: RecordedAnswer | null;
    messageId?: string;
    /** Who answered, when it wasn't the person who reads. */
    byline: string | null;
    kept: SavedBotQuestionMemory | null;
    onChange?: (draft: ReturnType<typeof buildQuestionFormAnswers>, sentence: string) => Promise<BotQuestionMemoryChange>;
    onRemember?: () => void;
    rememberRef: React.Ref<View>;
    renderPicture: React.ComponentProps<typeof QuestionFields>['renderPicture'];
}>) {
    const { questions, recorded, onChange } = props;
    const isPhone = useDeviceType() === 'phone';
    const [draft, setDraft] = React.useState<QuestionFormState | null>(null);
    const [sending, setSending] = React.useState(false);
    const [failure, setFailure] = React.useState<string | null>(null);
    const since = readKeptSince(questions, recorded, props.kept);

    const open = () => {
        const answers = since?.question
            ? { answers: { [since.question.answerKey]: since.question.options.find(option => option.label === since.answer)?.answerValue ?? since.answer } }
            : recorded;
        setFailure(null);
        setDraft(readQuestionFormAnswers(questions, answers));
    };
    const canSend = draft !== null && !sending && areAllQuestionsAnswered(questions, draft);
    const send = () => {
        if (!canSend || !onChange) return false;
        const answers = buildQuestionFormAnswers(questions, draft);
        setSending(true);
        setFailure(null);
        void onChange(answers, describeAnswersWithQuestions(questions, describeRecordedAnswers(questions, answers))).then((result) => {
            if (result.kind === 'refused') setFailure(t(`inbox.work.history.refusal.${result.reason}`));
            else if (result.kind === 'memory_unsettled') setFailure(t('inbox.work.history.didNotGetThrough'));
            else setDraft(null);
        }, () => setFailure(t('inbox.work.history.didNotGetThrough'))).finally(() => setSending(false));
        return true;
    };

    if (draft && onChange) {
        const edit = (produce: (current: QuestionFormState) => QuestionFormState) => setDraft(current => current && produce(current));
        const [question] = questions;
        const inFoot = !isPhone && question !== undefined && questions.length === 1 && question.options.length > 0 && answerFitsFoot(question);
        return (
            <QuestionCard>
                <View testID="ask-user-question.change-card" style={styles.card}>
                    <QuestionFields questions={questions} form={draft} canInteract={!sending} messageId={props.messageId}
                        ownAnswer={inFoot ? { place: 'foot' } : undefined} renderPicture={props.renderPicture} onChange={edit} onSubmitKey={send} />
                    {failure ? <Text accessibilityLiveRegion="polite" style={styles.quiet}>{failure}</Text> : null}
                    <View style={styles.foot}>
                        <RoundButton testID="ask-user-question.change-cancel" size="normal" display="ghost" title={t('common.cancel')} disabled={sending} onPress={() => setDraft(null)} />
                        {inFoot ? <QuestionOwnAnswerField form={draft} question={question} placeholder={t('tools.askUserQuestion.replyInOwnWords')}
                            canInteract={!sending} onChange={edit} onSubmitKey={send} /> : <View style={styles.grow} />}
                        <RoundButton testID="ask-user-question.change-send" size="normal" title={t('tools.askUserQuestion.rememberThis')} disabled={!canSend} loading={sending} busyKeepsTitle onPress={send} />
                    </View>
                </View>
            </QuestionCard>
        );
    }

    const action = onChange ? { testID: 'ask-user-question.change', label: t('common.change'), onPress: open }
        : props.onRemember ? { testID: 'ask-user-question.remember', label: t('tools.askUserQuestion.rememberThis'), onPress: props.onRemember } : undefined;
    return since && !since.question ? (
        <QuestionLine testID="ask-user-question.answer-line" icon="check-circle" action={action} actionRef={props.rememberRef}>{since.sentence}</QuestionLine>
    ) : <>
        {props.rows.map((row, index) => {
            const last = index === props.rows.length - 1;
            const value = since?.answer ?? (row.value || t('tools.askUserQuestion.answered'));
            return (
                <QuestionLine key={row.key} testID="ask-user-question.answer-line" icon="check-circle" action={last ? action : undefined} actionRef={last ? props.rememberRef : undefined}>
                    <ToolFindText messageId={props.messageId} blockId={`tool-question-${row.qIndex}-answer-label`} text={row.header ?? row.question} />{row.header ? ': ' : ' '}
                    <QuestionLineLead>
                        {since || !row.value ? value : <ToolFindText messageId={props.messageId} blockId={`tool-question-${row.qIndex}-answer`} text={value} />}
                    </QuestionLineLead>
                    {last && props.byline ? ` · ${props.byline}` : null}
                </QuestionLine>
            );
        })}
    </>;
}

const styles = StyleSheet.create((theme) => ({
    card: {
        paddingBottom: theme.space.s12,
    },
    quiet: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
        marginTop: theme.space.s12,
    },
    // The first button's words stand on the card's text edge.
    foot: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        marginTop: theme.space.s14,
        marginLeft: -theme.space.s8,
    },
    grow: {
        flex: 1,
    },
}));
