import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierWorkRowShell, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import type { DecisionHistoryRow as Decision } from '@/activity/history/decisionHistoryTypes';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { WORK_HOST, useWorkTheme } from '@/components/work/workTheme';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useLatestQuestionCorrection } from '@/sync/ops/questionCorrection/questionCorrection';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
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
    showDivider?: boolean;
}>) {
    const { row } = props;
    const workTheme = useWorkTheme();
    const { theme } = useUnistyles();
    const latest = useLatestQuestionCorrection(row);
    const corrected = describeReplacingAnswer(row, latest);
    const answerer = useDecisionAnswerer(row, useAutomationAnswererName(row, props.leadTrigger));
    const subject = describeDecisionSubject(row);
    const answer = describeDecisionAnswer(row);
    const byline = joinHappierFacts(describeAnswerer(answerer), corrected ? t('inbox.work.history.corrected') : null, row.sessionTitle);
    const time = row.completedAt === undefined ? null : formatAsOfTime(row.completedAt, row.completedAt);
    const quiet = row.status === 'canceled' || (row.kind === 'question' && row.status === 'denied') || (row.kind === 'question' && !row.answer);
    return (
        <HappierWorkRowShell
            testID={`decision-history.row:${row.key}`}
            accessibilityLabel={joinHappierFacts(subject, corrected ?? answer, byline)}
            selected={props.selected}
            onPress={() => props.onOpen(row.key)}
            trailingMeta={time}
            density="page"
            multiline
            showDivider={props.showDivider}
            theme={workTheme}
            host={WORK_HOST}
        >
            <View style={styles.row}>
                <View style={styles.mark}>
                    {row.agentId ? <AgentIcon agentId={row.agentId} size={20} />
                        : <Icon name={row.kind === 'approval' ? 'shield-check' : 'question'} size={18} color={theme.colors.text.secondary} />}
                </View>
                <View style={styles.words}>
                    <Text numberOfLines={2} style={styles.subject}>{subject}</Text>
                    <Text numberOfLines={2} style={[styles.answer, quiet && styles.answerQuiet]}>
                        {corrected ? <><Text style={[styles.answer, styles.first]}>{answer}</Text>{`  ${corrected}`}</> : answer}
                    </Text>
                    {props.showReason && row.reason ? <Text numberOfLines={2} style={styles.reason}>{row.reason}</Text> : null}
                    {byline ? <Text numberOfLines={1} style={styles.byline}>{byline}</Text> : null}
                </View>
            </View>
        </HappierWorkRowShell>
    );
});

const styles = StyleSheet.create((theme) => ({
    row: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s12, minWidth: 0, flex: 1 },
    mark: { width: 24, alignItems: 'center', paddingTop: theme.space.s2 },
    words: { flex: 1, minWidth: 0, gap: theme.space.s2 },
    subject: { ...Typography.variant('body'), color: theme.colors.text.secondary },
    answer: { ...Typography.variant('label', 'semiBold'), color: theme.colors.text.primary },
    answerQuiet: { ...Typography.variant('label'), color: theme.colors.text.secondary },
    first: { ...Typography.variant('label'), color: theme.colors.text.tertiary, textDecorationLine: 'line-through' },
    reason: { ...Typography.variant('body'), color: theme.colors.text.secondary },
    byline: { ...Typography.variant('meta'), color: theme.colors.text.tertiary },
}));
