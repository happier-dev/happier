import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import type { DecisionHistoryRow as Decision, SessionDecisionHistoryRow, WorkflowDecisionHistoryRow } from '@/activity/history/decisionHistoryTypes';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { useQuestionArtifactImage } from '@/components/tools/renderers/workflow/useQuestionArtifactImage';
import { Icon } from '@/components/ui/icons/Icon';
import { SafeExpoImage } from '@/components/ui/media/SafeExpoImage';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useAnsweredByLabel } from '@/components/workflows/run/workflowAnsweredBy';
import { useLatestQuestionCorrection } from '@/sync/ops/questionCorrection/questionCorrection';
import { t } from '@/text';
import { useAutomationAnswererName, type LeadTrigger } from './automationAnswerer';
import { describeAnswerer, describeDecisionAnswer, describeDecisionSubject, describeReplacingAnswer, readDecisionPicture, useDecisionAnswerer } from './decisionPresentation';

type DecisionRowProps = Readonly<{
    row: Decision;
    selected: boolean;
    onOpen: (key: string) => void;
    leadTrigger: LeadTrigger;
    /** Among the answers given for the person each row also says why it was answered so. */
    showReason?: boolean;
}>;

/** One decision: what was asked, what was answered (the correction beside the first answer), and who gave it. */
export const DecisionHistoryRow = React.memo(function DecisionHistoryRow(props: DecisionRowProps) {
    const { row } = props;
    return row.workflowReview ? <WorkflowDecisionRow {...props} row={row} /> : <SessionDecisionRow {...props} row={row} />;
});

function SessionDecisionRow(props: DecisionRowProps & { row: SessionDecisionHistoryRow }) {
    const { row } = props;
    const latest = useLatestQuestionCorrection(row);
    const corrected = describeReplacingAnswer(row, latest);
    const answerer = useDecisionAnswerer(row, useAutomationAnswererName(row, props.leadTrigger));
    const byline = joinHappierFacts(describeAnswerer(answerer), corrected ? t('inbox.work.history.corrected') : null);
    return <DecisionRowContent {...props} byline={byline} corrected={corrected} picture={readDecisionPicture(row, latest) ?? undefined} />;
}

function WorkflowDecisionRow(props: DecisionRowProps & { row: WorkflowDecisionHistoryRow }) {
    const { review, lifetime } = props.row.workflowReview;
    const label = useAnsweredByLabel(review.resultSource, lifetime);
    const yours = review.resultSource.kind === 'human' && review.resultSource.accountId === lifetime.scope.accountId;
    return <DecisionRowContent {...props} byline={yours ? describeAnswerer({ kind: 'you' }) : label} corrected={null} picture={readDecisionPicture(props.row) ?? undefined} />;
}

function DecisionRowContent(props: DecisionRowProps & { byline: string | null; corrected: string | null; picture?: NonNullable<ReturnType<typeof readDecisionPicture>> }) {
    const { row, byline, corrected } = props;
    const { theme } = useUnistyles();
    const subject = describeDecisionSubject(row);
    const answer = describeDecisionAnswer(row);
    const picture = props.picture;
    const image = useQuestionArtifactImage(row.source.scope.serverId, picture);
    const pictured = picture !== undefined && image.phase !== 'unavailable';
    const quiet = row.status === 'canceled' || (row.kind === 'question' && row.status === 'denied') || (row.kind === 'question' && !row.answer);
    return (
        <HappierPressable
            testID={`decision-history.row:${row.key}`}
            accessibilityRole="button"
            accessibilityLabel={joinHappierFacts(subject, corrected ?? answer, byline, row.sessionTitle)}
            selected={props.selected}
            onPress={() => props.onOpen(row.key)}
            style={(state) => [styles.card, (props.selected || state.hovered || state.pressed) && styles.cardLit, props.selected && styles.cardOpen]}
        >
            <View style={styles.tile}>
                {pictured ? (image.uri ? <SafeExpoImage testID="decision-history.picture" source={{ uri: image.uri }} contentFit="cover" alt={picture.description} style={styles.picture} /> : null)
                    : row.agentId ? <AgentIcon agentId={row.agentId} size={28} />
                    : <Icon name={row.workflowReview ? 'tree-structure' : row.kind === 'approval' ? 'shield-check' : 'question'} size={row.workflowReview ? 28 : 24} color={theme.colors.text.secondary} />}
            </View>
            <View style={styles.words}>
                <Text numberOfLines={2} style={styles.quiet}>{subject}</Text>
                <Text numberOfLines={2} style={[styles.answer, quiet && styles.answerQuiet]}>
                    {corrected ? <><Text style={styles.first}>{answer}</Text>{` ${corrected}`}</> : answer}
                </Text>
                {byline ? <Text numberOfLines={1} style={styles.quiet}>{byline}</Text> : null}
                {props.showReason && row.reason ? <Text numberOfLines={2} style={styles.quiet}>{row.reason}</Text> : null}
            </View>
            {pictured && row.agentId ? <AgentIcon agentId={row.agentId} size={18} /> : null}
            {pictured && row.workflowReview ? <Icon name="tree-structure" size={18} color={theme.colors.text.secondary} /> : null}
            <Icon name="caret-right" size={15} color={theme.colors.text.tertiary} />
        </HappierPressable>
    );
}

// Lab `.hr6`: each decision is its own card, led by what it was about.
const styles = StyleSheet.create((theme) => ({
    card: { flexDirection: 'row', alignItems: 'center', gap: { xs: 11, md: 14 }, paddingVertical: 10, paddingLeft: 10, paddingRight: 14, borderRadius: 14,
        boxShadow: `inset 0 0 0 1px ${theme.colors.border.default}`, backgroundColor: theme.colors.edge.cardFill },
    cardLit: { backgroundColor: theme.colors.surface.hover },
    cardOpen: { boxShadow: `inset 0 0 0 1.5px ${theme.colors.text.primary}` },
    tile: { width: { xs: 68, md: 86 }, height: { xs: 52, md: 64 }, borderRadius: 8, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', backgroundColor: theme.colors.surface.inset },
    picture: { width: '100%', height: '100%' },
    words: { flex: 1, minWidth: 0 },
    quiet: { ...Typography.variant('body'), color: theme.colors.text.secondary },
    answer: { ...Typography.default('semiBold'), fontSize: { xs: 16, md: 17 }, lineHeight: { xs: 22, md: 24 }, letterSpacing: -0.25, color: theme.colors.text.primary },
    answerQuiet: { ...Typography.default('regular'), color: theme.colors.text.secondary },
    first: { ...Typography.default('regular'), color: theme.colors.text.secondary, textDecorationLine: 'line-through' },
}));
