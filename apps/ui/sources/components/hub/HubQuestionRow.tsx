import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { happierPageRowDividerWidth, joinHappierFacts, useHappierPageSection } from '@happier-dev/plugin-ui/presentation';

import { InboxRelativeTime } from '@/components/inbox/InboxRelativeTime';
import { QuestionQuickAnswer } from '@/components/inbox/questions/QuestionQuickAnswer';
import { WayToHelpNotice } from '@/components/sessions/ways/WayToHelpNotice';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { useItemGroupRowPosition } from '@/components/ui/lists/ItemGroupRowPosition';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { HomeAttention } from '@/hooks/inbox/useHomeAttention';
import { useHelperQuestionAskers } from '@/components/tools/shell/userActions/useHelperQuestionAskers';
import { t } from '@/text';

/** Home's first question: answered here when one short choice does, else its words and Answer open it. */
export function HubQuestionRow({ question }: Readonly<{ question: NonNullable<HomeAttention['question']> }>) {
    const { theme } = useUnistyles();
    const { summary } = question;
    const ruled = useItemGroupRowPosition()?.ruled === true;
    const dividerColor = useHappierPageSection()?.rowDividerColor;
    const helperAskers = useHelperQuestionAskers({ ...question.address, requests: React.useMemo(() => [question.request], [question.request]) });
    const more = summary.questionCount > 1 ? t('tools.askUserQuestion.multipleQuestions', { count: summary.questionCount }) : null;
    return (
        <View>
        <View style={styles.row}>
            <View style={styles.mark}>
                <Icon name="chat-circle-dots" size={18} color={summary.state.kind === 'continuing'
                    ? theme.colors.text.secondary : theme.colors.state.attention.foreground} />
            </View>
            <View style={styles.body}>
                <QuestionQuickAnswer
                    testID="hub.question"
                    summary={summary}
                    helperName={helperAskers.get(question.request.id)}
                    phase={question.phase}
                    disabled={question.answersHeld}
                    answeredElsewhere={question.answeredElsewhere}
                    waitsForResume={question.waitsForResume}
                    onOpen={question.open}
                    onAnswer={question.answer}
                    onRetry={question.retry}
                    onCheck={question.check}
                    byline={(
                        <View style={styles.byline}>
                            <Text style={styles.bylineText} numberOfLines={1}>
                                {joinHappierFacts(question.sessionTitle, question.leadTitle, more)}
                            </Text>
                            {summary.createdAt === null ? null : <Text style={styles.age}>{'· '}<InboxRelativeTime timestamp={summary.createdAt} /></Text>}
                        </View>
                    )}
                    action={summary.quickChoices || question.phase !== 'idle' || question.answeredElsewhere ? null : (
                        <RoundButton testID="hub.question.answer" size="small" display="secondary"
                            title={t('inbox.work.question.answer')} onPress={question.open} />
                    )}
                />
            </View>
        </View>
        {ruled ? <View style={[styles.divider, { height: happierPageRowDividerWidth(), backgroundColor: dividerColor }]} /> : null}
        </View>
    );
}

/** A way to help, while no question waits: the same row, with its own answers. */
export function HubWayRow({ way }: Readonly<{ way: NonNullable<HomeAttention['way']> }>) {
    const { theme } = useUnistyles();
    return <View style={styles.row}>
        <View style={styles.mark}><Icon name="eye" size={18} color={theme.colors.state.attention.foreground} /></View>
        <View style={styles.body}><WayToHelpNotice testID="hub.way" entry={way.entry} serverId={way.serverId} /></View>
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    row: {
        flexDirection: 'row',
        gap: theme.space.s12,
        paddingHorizontal: theme.space.s16,
        paddingVertical: theme.space.s12,
    },
    // The rows' own leading column; the mark stands on the first line of the words, whatever stands under it.
    mark: { width: 24, alignItems: 'center', height: Typography.variant('meta').lineHeight, justifyContent: 'center' },
    body: { flex: 1, minWidth: 0 },
    divider: { marginLeft: theme.space.s16 + 24 + theme.space.s12, marginRight: theme.space.s16 },
    byline: { flexDirection: 'row', alignItems: 'baseline', gap: theme.space.s4 },
    bylineText: { ...Typography.variant('meta'), color: theme.colors.text.secondary, flexShrink: 1 },
    age: { ...Typography.variant('meta'), color: theme.colors.text.tertiary, fontVariant: ['tabular-nums'] },
}));
