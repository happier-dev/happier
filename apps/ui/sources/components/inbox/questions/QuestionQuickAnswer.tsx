import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierPressable, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import type { QuestionSummary } from '@/activity/presentation/questionSummary';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { QuickQuestionAnswerPhase } from '@/hooks/inbox/useQuickQuestionAnswer';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

/** Whether the asker stands still or goes on, and with what. Null when the question's source doesn't say. A helper is named. */
export function describeQuestionState(state: QuestionSummary['state'], helperName?: string | null): string | null {
    if (state.kind === 'continuing') return joinHappierFacts(helperName, t('inbox.work.question.continuing', { assumption: state.assumption }));
    if (helperName) return t('tools.askUserQuestion.trayAsks', { name: helperName });
    return state.kind === 'waiting' ? t('tools.askUserQuestion.trayWaits') : null;
}

const OUTCOMES = {
    sent: 'sent', waiting_for_computer: 'waitingForComputer', replaced: 'replaced', not_confirmed: 'notConfirmed', failed: 'failed',
} as const satisfies Partial<Record<QuickQuestionAnswerPhase, string>>;

/**
 * A question that needs one short choice, answered where it is shown (an Inbox row, Home): what the asker does
 * meanwhile, the question, and each choice with what it leads to. Pressing a choice sends it.
 */
export function QuestionQuickAnswer(props: Readonly<{
    testID: string;
    summary: QuestionSummary;
    /** The helper that asks, where the place around it names only its Session. */
    helperName?: string | null;
    /** Why it stands here and wasn't answered for the person. */
    leftToYou?: string | null;
    phase: QuickQuestionAnswerPhase;
    /** Answered on another device while it stood here. */
    answeredElsewhere?: boolean;
    /** Its process was lost: a kept answer waits for a resume, not for the computer. */
    waitsForResume?: boolean;
    disabled?: boolean;
    /** On a card of Work: the question and its answers as the card's buttons. What a choice leads to stays its spoken name. */
    inWork?: boolean;
    /** `inWork` only: the page has its one strong button already, so the first answer is a quiet one. */
    besidePrimary?: boolean;
    /** Who asks and for how long, where the place around it doesn't say so (Home). */
    byline?: React.ReactNode;
    /** The question's own words open it (Home); in an Inbox row the row above does. */
    onOpen?: () => void;
    /** What stands beside the words when no short choice does (Home's way to the full form). */
    action?: React.ReactNode;
    onAnswer: (optionIndex: number) => void;
    onRetry: () => void;
    onCheck: () => void;
}>) {
    const { inWork = false, summary, phase } = props;
    const phone = useDeviceType() === 'phone';
    const [chosen, setChosen] = React.useState<number | null>(null);
    const state = describeQuestionState(summary.state, props.helperName);
    const answering = phase === 'sending' || phase === 'sent' || phase === 'waiting_for_computer';
    const closed = answering || phase === 'replaced' || phase === 'not_confirmed' || props.answeredElsewhere === true;
    const outcome = props.answeredElsewhere ? `${t('tools.askUserQuestion.answered')} ${t('tools.askUserQuestion.answeredElsewhere')}`
        : phase === 'waiting_for_computer' && props.waitsForResume ? t('session.pendingMessages.answerWaitsForResume')
        : phase in OUTCOMES ? t(`inbox.work.question.${OUTCOMES[phase as keyof typeof OUTCOMES]}`) : null;
    const words = (
        <>
            {state ? (
                <Text testID={`${props.testID}.state`} style={[styles.state, summary.state.kind === 'waiting' && styles.stateWaiting]}>
                    {state}
                </Text>
            ) : null}
            <Text style={styles.prompt}>{summary.prompt}</Text>
            {props.leftToYou ? <Text testID={`${props.testID}.left-to-you`} style={styles.reason}>{props.leftToYou}</Text> : null}
            {summary.reason ? <Text style={styles.reason}>{summary.reason}</Text> : null}
            {summary.recommendation?.kind === 'note' ? (
                <Text style={styles.reason}>
                    <Text style={styles.suggested}>{t('tools.askUserQuestion.suggested')}</Text>
                    {` · ${summary.recommendation.text}`}
                </Text>
            ) : null}
            {props.byline}
        </>
    );
    const choose = (optionIndex: number) => { setChosen(optionIndex); props.onAnswer(optionIndex); };
    const nameOf = (choice: NonNullable<QuestionSummary['quickChoices']>[number]) => [t('inbox.work.question.answerWith', { label: choice.label }),
        choice.recommended ? t('tools.askUserQuestion.suggested') : '', choice.effect].filter(Boolean).join(', ');
    const strong = summary.recommendation?.kind === 'choice' ? summary.recommendation.optionIndex : 0;
    return (
        <View testID={props.testID} style={styles.container}>
            {inWork ? <Text variant="body" style={styles.inWorkPrompt}>{summary.prompt}</Text> : <View style={styles.head}>
                {props.onOpen ? (
                    <HappierPressable testID={`${props.testID}.open`} accessibilityRole="button" hitReach={{ top: 0, bottom: 0 }}
                        accessibilityLabel={[state, summary.prompt].filter(Boolean).join(', ')} onPress={props.onOpen} style={styles.words}>
                        {words}
                    </HappierPressable>
                ) : <View style={styles.words}>{words}</View>}
                {props.action}
            </View>}
            {summary.quickChoices && inWork ? (
                <View role="group" accessibilityLabel={summary.prompt} style={styles.inWorkChoices}>
                    {summary.quickChoices.map(choice => <RoundButton key={choice.optionIndex} testID={`${props.testID}.choice:${choice.optionIndex}`} size={phone ? 'sheet' : 'small'}
                        display={choice.optionIndex !== strong ? 'ghost' : props.besidePrimary ? 'secondary' : 'default'} title={choice.label} accessibilityLabel={nameOf(choice)} disabled={closed || props.disabled}
                        loading={phase === 'sending' && chosen === choice.optionIndex} onPress={() => choose(choice.optionIndex)} />)}
                </View>
            ) : summary.quickChoices ? (
                <View role="group" accessibilityLabel={summary.prompt} style={styles.choices}>
                    {summary.quickChoices.map(choice => (
                        <HappierPressable
                            key={choice.optionIndex}
                            testID={`${props.testID}.choice:${choice.optionIndex}`}
                            accessibilityRole="button"
                            accessibilityLabel={nameOf(choice)}
                            disabled={closed || props.disabled}
                            hitReach={{ top: 0, bottom: 0 }}
                            onPress={() => choose(choice.optionIndex)}
                            style={({ pressed, hovered }) => [
                                styles.choice,
                                hovered && !closed && styles.choiceHovered,
                                pressed && !closed && styles.choicePressed,
                                closed && chosen === choice.optionIndex && styles.choiceChosen,
                                closed && chosen !== choice.optionIndex && styles.choiceQuiet,
                            ]}
                        >
                            <View style={styles.choiceLabelRow}>
                                <Text style={styles.choiceLabel}>{choice.label}</Text>
                                {choice.recommended ? <Text style={styles.recommended}>{t('tools.askUserQuestion.suggested')}</Text> : null}
                                {phase === 'sending' && chosen === choice.optionIndex ? <ActivitySpinner size="small" /> : null}
                            </View>
                            <Text style={styles.effect}>{choice.effect}</Text>
                        </HappierPressable>
                    ))}
                </View>
            ) : null}
            {outcome ? (
                <View style={styles.outcomeRow}>
                    <Text testID={`${props.testID}.outcome`} accessibilityLiveRegion="polite"
                        style={[styles.outcome, phase === 'failed' && styles.outcomeFailed]}>{outcome}</Text>
                    {phase === 'failed' ? (
                        <RoundButton testID={`${props.testID}.retry`} size="small" display="secondary" title={t('common.retry')} onPress={props.onRetry} />
                    ) : phase === 'not_confirmed' ? (
                        <RoundButton testID={`${props.testID}.check`} size="small" display="secondary" title={t('inbox.work.question.check')} onPress={props.onCheck} />
                    ) : null}
                </View>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    container: { gap: theme.space.s12 },
    inWorkPrompt: { color: theme.colors.text.primary },
    inWorkChoices: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s6 },
    head: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s12 },
    words: { flex: 1, minWidth: 0, gap: theme.space.s4 },
    state: { ...Typography.variant('meta', 'semiBold'), color: theme.colors.text.secondary },
    stateWaiting: { color: theme.colors.state.attention.foreground },
    prompt: { ...Typography.variant('heading'), color: theme.colors.text.primary },
    reason: { ...Typography.variant('body'), color: theme.colors.text.secondary },
    suggested: { ...Typography.variant('body', 'semiBold'), color: theme.colors.text.secondary },
    // Two short choices stand side by side while each keeps its words on a readable measure, else one above the other.
    choices: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
    choice: {
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 200,
        minHeight: 44,
        paddingVertical: theme.space.s10,
        paddingHorizontal: theme.space.s12,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
    },
    choiceHovered: { backgroundColor: theme.colors.surface.inset },
    choicePressed: { opacity: 0.7 },
    choiceChosen: { borderColor: theme.colors.radio.active, backgroundColor: theme.colors.surface.inset },
    choiceQuiet: { opacity: 0.6 },
    choiceLabelRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: theme.space.s6 },
    choiceLabel: { ...Typography.variant('label'), color: theme.colors.text.primary },
    recommended: { ...Typography.variant('micro'), color: theme.colors.text.tertiary },
    effect: { ...Typography.variant('body'), color: theme.colors.text.secondary, marginTop: theme.space.s2 },
    outcomeRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10 },
    outcome: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
    outcomeFailed: { color: theme.colors.status.error },
}));
