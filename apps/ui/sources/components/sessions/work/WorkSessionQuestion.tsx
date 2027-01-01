import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { summarizeQuestion } from '@/activity/presentation/questionSummary';
import { QuestionQuickAnswer } from '@/components/inbox/questions/QuestionQuickAnswer';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { useSessionPendingPrompts } from '@/components/voice/presence/VoiceNeedsYouPrompts';
import { useQuickQuestionAnswer } from '@/hooks/inbox/useQuickQuestionAnswer';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { useWorkReportContentDemand } from './useWorkReportContentDemand';
import type { WorkItem } from './workProjection';

/**
 * A Session of a folder that waits for the person, at the head of everything: its name, what it asks, and the answers.
 * A question that takes more than one short choice is answered in its chat, which the name opens too.
 */
export const WorkSessionQuestion = React.memo(function WorkSessionQuestion({ item, serverId, onOpenItem }: Readonly<{
    item: WorkItem; serverId: string | null; onOpenItem: (item: WorkItem) => void;
}>) {
    const sessionId = item.open.kind === 'session' ? item.open.sessionId : '';
    useWorkReportContentDemand(React.useMemo(() => [item], [item]), serverId, true, true);
    const address = React.useMemo(() => ({ serverId: serverId ?? '', sessionId }), [serverId, sessionId]);
    const { session, prompts } = useSessionPendingPrompts(address);
    // One request can be answered here; several are read in the chat.
    const request = prompts?.permissions.length === 0 && prompts.userActions.length === 1 ? prompts.userActions[0]! : null;
    const summary = React.useMemo(() => request ? summarizeQuestion(request) : null, [request]);
    const { answer, answersHeld, phase, retry, check, waitsForResume } = useQuickQuestionAnswer({ serverId, sessionId, session, request: summary?.quickChoices ? request : null });
    const phone = useDeviceType() === 'phone';
    const open = () => onOpenItem(item);
    return (
        <View testID={`session-work-question:${item.key}`} style={styles.card}>
            <HappierPressable accessibilityRole="button" accessibilityLabel={t('sessionWork.row.a11y', { title: item.title, status: item.status.word })} onPress={open}>
                <Text variant="label" emphasis="semiBold" accessibilityRole="header" style={styles.ink}>{item.title}</Text>
            </HappierPressable>
            {summary?.quickChoices ? (
                <QuestionQuickAnswer inWork testID={`session-work-answer:${item.key}`} summary={summary} phase={phase} disabled={answersHeld} waitsForResume={waitsForResume}
                    onAnswer={index => { void answer(index); }} onRetry={() => { void retry(); }} onCheck={() => { void check(); }} />
            ) : <>
                <Text variant="body" numberOfLines={4} style={styles.ink}>{summary?.prompt || (item.asks ?? item.status.word)}</Text>
                <View style={styles.open}>
                    <RoundButton testID={`session-work-question-open:${item.key}`} size={phone ? 'sheet' : 'small'} title={t('stepIn.flow.open')} onPress={open} />
                </View>
            </>}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    card: { padding: 14, gap: 4, borderRadius: 13, borderCurve: 'continuous', backgroundColor: theme.colors.state.attention.background },
    ink: { color: theme.colors.text.primary },
    open: { flexDirection: 'row', marginTop: 8 },
}));
