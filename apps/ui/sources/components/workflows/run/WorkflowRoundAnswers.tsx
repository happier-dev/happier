import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { WorkflowDiscussionRoundProjectResultV1Schema } from '@happier-dev/protocol/workflows/workflowDiscussionRoundV1';
import type { WorkflowProgressEnvelopeV1, WorkflowRunInvocationIndexV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { useExecutableParticipantLabels } from '@/components/sessions/authoring/useExecutableParticipantLabel';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { supportsWorkflowAnotherRoundV1 } from '@happier-dev/protocol/workflows';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { compareInvocationOrder } from '@/sync/store/domains/workflowRuns';
import { t } from '@/text';
import type { WorkflowFlowProjection } from '@/components/workflows/flow/workflowFlowProjection';
import { formatWorkflowOccurrenceLabel, type WorkflowInvocationStructureEntry } from './workflowInvocationStructure';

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
    const showRoundNumber = props.rounds.length > 1;
    return <>{props.rounds.map((round, index) => {
        const prefix = showRoundNumber ? `${props.testIDPrefix}-round-${index}` : props.testIDPrefix;
        return <React.Fragment key={index}>
            {showRoundNumber || round.summary ? (
                <SectionContentRow>
                    <View style={styles.answer} testID={prefix}>
                        {showRoundNumber ? <Text style={styles.name}>{t('workflows.run.occurrenceRound', { number: String(index + 1) })}</Text> : null}
                        {round.summary ? <MarkdownView markdown={round.summary} /> : null}
                    </View>
                </SectionContentRow>
            ) : null}
            <RoundAnswers answers={round.answers} testIDPrefix={prefix} />
        </React.Fragment>;
    })}</>;
}

/** The answers themselves, each under the name of who gave it. */
function RoundAnswers(props: Readonly<{ answers: readonly RoundAnswer[]; testIDPrefix: string }>): React.ReactElement {
    const participants = React.useMemo(() => props.answers.map(answer => answer.participant), [props.answers]);
    const labels = useExecutableParticipantLabels(participants, null);
    return <>{props.answers.map((answer, index) => (
        <AnswerRow key={answer.invocationRecordId} testID={`${props.testIDPrefix}-answer-${index}`} name={labels[index]}>
            {answer.kind === 'answer' && typeof answer.result === 'string'
                ? <MarkdownView markdown={answer.result} />
                : <Text style={styles.none}>{t(answer.kind === 'pass' ? 'session.collaboration.discussion.reply.passed'
                    : 'session.collaboration.discussion.workflowRound.failedReply')}</Text>}
        </AnswerRow>
    ))}</>;
}

function AnswerRow(props: Readonly<{ testID: string; name: string | null | undefined; children: React.ReactNode }>): React.ReactElement {
    return (
        <SectionContentRow>
            <View style={styles.answer} testID={props.testID}>
                {props.name ? <Text style={styles.name} numberOfLines={2}>{props.name}</Text> : null}
                {props.children}
            </View>
        </SectionContentRow>
    );
}

export type WorkflowRunAnswer = Readonly<{ id: string; name: string | null; text: string }>;

/**
 * The answers a Run's participants gave before it ended without a result, in the order they came, each named as
 * the Map names it. Only a round (Debate, Fresh opinions) asks for answers; elsewhere a step's text is its work.
 */
export function readWorkflowRunAnswers(input: Readonly<{
    definition: WorkflowDefinitionV1 | null;
    invocations: readonly WorkflowRunInvocationIndexV1[];
    progressById: ReadonlyMap<string, WorkflowProgressEnvelopeV1> | undefined;
    structure: ReadonlyMap<string, WorkflowInvocationStructureEntry>;
    projection: WorkflowFlowProjection | null;
}>): readonly WorkflowRunAnswer[] {
    if (input.definition === null || !supportsWorkflowAnotherRoundV1(input.definition)) return [];
    return input.invocations.filter(row => row.lifecycle === 'completed').sort(compareInvocationOrder).flatMap((row) => {
        const progress = input.progressById?.get(row.id);
        const text = progress?.replyOutcome?.kind === 'answer' && typeof progress.result === 'string' ? progress.result.trim() : '';
        if (!text) return [];
        const entry = input.structure.get(row.id);
        return [{ id: row.id, text, name: (entry && formatWorkflowOccurrenceLabel(entry.occurrence, input.projection, 'repetition'))
            ?? (entry?.nodeId ? input.projection?.nodesById.get(entry.nodeId)?.label : null) ?? null }];
    });
}

/** What a Run that ended without a result still heard, where a finished Run shows its Report. */
export function WorkflowRunAnswersCard(props: Readonly<{
    answers: readonly WorkflowRunAnswer[]; testIDPrefix: string; phone: boolean; style?: StyleProp<ViewStyle>;
}>): React.ReactElement {
    return (
        <View testID={props.testIDPrefix} style={props.style}>
            <ListPresentationProvider value="page" pageInsets={props.phone ? 'standard' : 'contained'}>
                <ItemGroup title={t('workflows.run.report.answers')} constrainToContentWidth={false}>
                    {props.answers.map((answer, index) => (
                        <AnswerRow key={answer.id} testID={`${props.testIDPrefix}-answer-${index}`} name={answer.name}>
                            <MarkdownView markdown={answer.text} />
                        </AnswerRow>
                    ))}
                </ItemGroup>
            </ListPresentationProvider>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    answer: { gap: theme.space.s4 },
    name: { ...Typography.variant('body', 'semiBold'), color: theme.colors.text.primary },
    none: { ...Typography.variant('body', 'regular'), color: theme.colors.text.secondary },
}));
