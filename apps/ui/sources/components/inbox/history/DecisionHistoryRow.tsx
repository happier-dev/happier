import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import type { DecisionHistoryRow as Decision } from '@/activity/history/decisionHistoryTypes';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useLatestQuestionCorrection } from '@/sync/ops/questionCorrection/questionCorrection';
import { t } from '@/text';
import { useAutomationAnswererName, type LeadTrigger } from './automationAnswerer';
import { describeAnswerer, describeDecisionAnswer, describeDecisionSubject, describeReplacingAnswer, useDecisionAnswerer } from './decisionPresentation';

/** One decision: what was asked, what was answered (the correction beside the first answer), and who gave it. */
export const DecisionHistoryRow = React.memo(function DecisionHistoryRow(props: Readonly<{
    row: Decision;
    selected: boolean;
    onOpen: (key: string) => void;
    leadTrigger: LeadTrigger;
    /** Among the answers given for the person each row also says why it was answered so. */
    showReason?: boolean;
}>) {
    const { row } = props;
    const { theme } = useUnistyles();
    const latest = useLatestQuestionCorrection(row);
    const corrected = describeReplacingAnswer(row, latest);
    const answerer = useDecisionAnswerer(row, useAutomationAnswererName(row, props.leadTrigger));
    const subject = describeDecisionSubject(row);
    const answer = describeDecisionAnswer(row);
    const byline = joinHappierFacts(describeAnswerer(answerer), corrected ? t('inbox.work.history.corrected') : null);
    const quiet = row.status === 'canceled' || (row.kind === 'question' && row.status === 'denied') || (row.kind === 'question' && !row.answer);
    return (
        <HappierPressable
            testID={`decision-history.row:${row.key}`}
            accessibilityRole="button"
            accessibilityLabel={joinHappierFacts(subject, corrected ?? answer, byline, row.sessionTitle)}
            accessibilityState={{ selected: props.selected }}
            onPress={() => props.onOpen(row.key)}
            style={(state) => [styles.card, (props.selected || state.hovered || state.pressed) && styles.cardLit, props.selected && styles.cardOpen]}
        >
            <View style={styles.tile}>
                {row.agentId ? <AgentIcon agentId={row.agentId} size={28} />
                    : <Icon name={row.kind === 'approval' ? 'shield-check' : 'question'} size={24} color={theme.colors.text.secondary} />}
            </View>
            <View style={styles.words}>
                <Text numberOfLines={2} style={styles.quiet}>{subject}</Text>
                <Text numberOfLines={2} style={[styles.answer, quiet && styles.answerQuiet]}>
                    {corrected ? <><Text style={styles.first}>{answer}</Text>{` ${corrected}`}</> : answer}
                </Text>
                {byline ? <Text numberOfLines={1} style={styles.quiet}>{byline}</Text> : null}
                {props.showReason && row.reason ? <Text numberOfLines={2} style={styles.quiet}>{row.reason}</Text> : null}
            </View>
            <Icon name="caret-right" size={15} color={theme.colors.text.tertiary} />
        </HappierPressable>
    );
});

// Lab `.hr6`: each decision is its own card, led by what it was about.
const styles = StyleSheet.create((theme) => ({
    card: { flexDirection: 'row', alignItems: 'center', gap: { xs: 11, md: 14 }, paddingVertical: 10, paddingLeft: 10, paddingRight: 14, borderRadius: 14,
        boxShadow: `inset 0 0 0 1px ${theme.colors.border.default}`, backgroundColor: theme.colors.edge.cardFill },
    cardLit: { backgroundColor: theme.colors.surface.hover },
    cardOpen: { boxShadow: `inset 0 0 0 1.5px ${theme.colors.text.primary}` },
    tile: { width: { xs: 68, md: 86 }, height: { xs: 52, md: 64 }, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.surface.inset },
    words: { flex: 1, minWidth: 0 },
    quiet: { ...Typography.variant('body'), color: theme.colors.text.secondary },
    answer: { ...Typography.default('semiBold'), fontSize: { xs: 16, md: 17 }, lineHeight: { xs: 22, md: 24 }, letterSpacing: -0.25, color: theme.colors.text.primary },
    answerQuiet: { ...Typography.default('regular'), color: theme.colors.text.secondary },
    first: { ...Typography.default('regular'), color: theme.colors.text.secondary, textDecorationLine: 'line-through' },
}));
