import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { WorkflowDiscussionRoundProjectResultV1Schema } from '@happier-dev/protocol/workflows/workflowDiscussionRoundV1';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { useExecutableParticipantLabels } from '@/components/sessions/authoring/useExecutableParticipantLabel';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

type RoundAnswer = ReturnType<typeof WorkflowDiscussionRoundProjectResultV1Schema.parse>['outcomeReferences'][number];

type AnswerRound = Readonly<{ answers: readonly RoundAnswer[]; summary: string | null }>;

function readAnswers(value: unknown): readonly RoundAnswer[] | null {
    const parsed = WorkflowDiscussionRoundProjectResultV1Schema.safeParse(value);
    return parsed.success && parsed.data.outcomeReferences.length > 0 ? parsed.data.outcomeReferences : null;
}

/** The summary is the one text inside the branch that wrote it. */
function readSummary(value: JsonValue | undefined): string | null {
    if (typeof value === 'string') return value.trim() || null;
    if (value === null || typeof value !== 'object') return null;
    for (const entry of Object.values(value)) {
        const text = readSummary(entry);
        if (text) return text;
    }
    return null;
}

/** The answers of Fresh opinions (one round) or of a Debate (its rounds) as their producer stores them; anything else is `null`. */
export function readWorkflowAnswerRounds(value: JsonValue): readonly AnswerRound[] | null {
    const single = readAnswers(value);
    if (single) return [{ answers: single, summary: null }];
    if (!Array.isArray(value) || value.length === 0) return null;
    const rounds: AnswerRound[] = [];
    for (const entry of value) {
        const round: Readonly<Record<string, JsonValue | undefined>> | null = entry !== null && typeof entry === 'object' && !Array.isArray(entry) ? entry : null;
        const answers = readAnswers(round?.outcomes);
        if (!answers) return null;
        rounds.push({ answers, summary: readSummary(round?.digest) });
    }
    return rounds;
}

/** Each round's summary and answers; a single round needs no number. */
export function WorkflowAnswerRounds(props: Readonly<{ rounds: readonly AnswerRound[]; testIDPrefix: string }>): React.ReactElement {
    return <>{props.rounds.map((round, index) => {
        const prefix = props.rounds.length === 1 ? props.testIDPrefix : `${props.testIDPrefix}-round-${index}`;
        return <React.Fragment key={index}>
            {props.rounds.length === 1 ? null : (
                <SectionContentRow>
                    <View style={styles.answer} testID={prefix}>
                        <Text style={styles.name}>{t('workflows.run.occurrenceRound', { number: String(index + 1) })}</Text>
                        {round.summary ? <MarkdownView markdown={round.summary} /> : null}
                    </View>
                </SectionContentRow>
            )}
            <RoundAnswers answers={round.answers} testIDPrefix={prefix} />
        </React.Fragment>;
    })}</>;
}

/** The answers themselves, each under the name of who gave it. */
function RoundAnswers(props: Readonly<{ answers: readonly RoundAnswer[]; testIDPrefix: string }>): React.ReactElement {
    const participants = React.useMemo(() => props.answers.map(answer => answer.participant), [props.answers]);
    const labels = useExecutableParticipantLabels(participants, null);
    return <>{props.answers.map((answer, index) => (
        <SectionContentRow key={answer.invocationRecordId}>
            <View style={styles.answer} testID={`${props.testIDPrefix}-answer-${index}`}>
                <Text style={styles.name} numberOfLines={2}>{labels[index]}</Text>
                {answer.kind === 'answer' && typeof answer.result === 'string'
                    ? <MarkdownView markdown={answer.result} />
                    : <Text style={styles.none}>{t(answer.kind === 'pass' ? 'session.collaboration.discussion.reply.passed'
                        : 'session.collaboration.discussion.workflowRound.failedReply')}</Text>}
            </View>
        </SectionContentRow>
    ))}</>;
}

const styles = StyleSheet.create((theme) => ({
    answer: { gap: theme.space.s4 },
    name: { ...Typography.variant('body', 'semiBold'), color: theme.colors.text.primary },
    none: { ...Typography.variant('body', 'regular'), color: theme.colors.text.secondary },
}));
