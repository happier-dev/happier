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

/** A round of answers (Fresh opinions, a Debate round) as its producer stores it; anything else is `null`. */
export function readWorkflowRoundAnswers(value: JsonValue): readonly RoundAnswer[] | null {
    const parsed = WorkflowDiscussionRoundProjectResultV1Schema.safeParse(value);
    return parsed.success && parsed.data.outcomeReferences.length > 0 ? parsed.data.outcomeReferences : null;
}

/** The answers themselves, each under the name of who gave it. */
export function WorkflowRoundAnswers(props: Readonly<{ answers: readonly RoundAnswer[]; testIDPrefix: string }>): React.ReactElement {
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
