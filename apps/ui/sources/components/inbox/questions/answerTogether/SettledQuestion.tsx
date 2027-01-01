import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import type { QuestionSetEntry } from '@/components/tools/renderers/workflow/questionSet';
import { KeptAnswerWait } from '@/components/tools/shell/permissions/KeptAnswerWait';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { setClipboardStringSafe } from '@/utils/ui/clipboard';

export type SettledQuestionActions = Readonly<{
    /** Opens the question again, with the answer that is still there. */
    onChange?: (key: string) => void;
    onSendAgain: (key: string) => void;
    onLook: (key: string) => void;
}>;

type Outcome = Readonly<{ line: React.ReactNode; icon: IconName; tone?: 'attention' | 'danger'; detail?: string }>;

/** An answer that is on its way or has its result; everything else is still a question. */
export const isSettledQuestion = (entry: QuestionSetEntry) => entry.sending || entry.outcome !== null;

function readOutcome({ outcome, member }: QuestionSetEntry): Outcome | null {
    if (outcome === null) return null;
    if (typeof outcome === 'object') return { line: t('answerTogether.failed'), icon: 'warning-circle', tone: 'danger',
        detail: [outcome.failure, t('answerTogether.stillHere')].filter(Boolean).join('\n') };
    switch (outcome) {
        case 'sent': return { line: t('answerTogether.youAnswered'), icon: 'check-circle' };
        case 'waiting': return { line: <KeptAnswerWait address={member.address} />, icon: 'clock' };
        case 'replaced': return { line: t('answerTogether.replaced'), icon: 'warning-circle', tone: 'attention' };
        case 'unconfirmed': return { line: t('answerTogether.notConfirmed'), icon: 'warning-circle', tone: 'attention',
            detail: t('answerTogether.lookFirst', { name: member.sessionTitle }) };
    }
}

/** One answer after Send, in the place its question had: on its way, out, not out, or not clear; its answer always stays readable. */
export function SettledQuestion({ entry, underQuestion, onChange, onSendAgain, onLook }: SettledQuestionActions & Readonly<{
    entry: QuestionSetEntry;
    /** The question itself stands above, answer and all: only what became of it is said here. */
    underQuestion?: boolean;
}>) {
    const { theme } = useUnistyles();
    const { key, member, sending } = entry;
    const questions = React.useMemo(() => normalizeAskUserQuestionInput(member.request.arguments)?.questions ?? [], [member.request.arguments]);
    const outcome = sending ? null : readOutcome(entry);
    const failed = !sending && typeof entry.outcome === 'object' && entry.outcome !== null;
    const unclear = !sending && entry.outcome === 'unconfirmed';
    const color = outcome?.tone === 'danger' ? theme.colors.state.danger.textForeground
        : outcome?.tone === 'attention' ? theme.colors.state.attention.textForeground : theme.colors.text.secondary;
    const heldText = entry.heldText.join('\n');
    return (
        <View testID={`answer-together.settled:${key}`} accessibilityLiveRegion="polite" style={styles.row}>
            <View style={styles.mark}>
                {outcome ? <Icon name={outcome.icon} size={ICON_SIZE.md} color={color} /> : <ActivitySpinner size="small" color={theme.colors.text.secondary} />}
            </View>
            <View style={styles.words}>
                {underQuestion ? null : questions.map((question, index) => <View key={`${question.answerKey}:${index}`}>
                    {entry.words[index] && !heldText ? <Text numberOfLines={3} style={[styles.answer, entry.outcome === 'replaced' ? styles.struck : null]}>{entry.words[index]}</Text> : null}
                    <Text variant="body" numberOfLines={2} style={styles.quiet}>{question.question}</Text>
                </View>)}
                <Text variant="body" emphasis={outcome?.detail ? 'semiBold' : undefined} style={!outcome?.detail ? styles.quiet : underQuestion ? styles.line : styles.trouble}>
                    {outcome?.line ?? t('answerTogether.sending')}
                </Text>
                {outcome?.detail ? <Text variant="body" style={styles.quiet}>{outcome.detail}</Text> : null}
                {heldText ? <View testID={`answer-together.kept:${key}`} style={styles.kept}>
                    <View style={styles.keptHead}>
                        <Text variant="meta" style={[styles.words, styles.quiet]}>{t('answerTogether.kept')}</Text>
                        <TextLinkButton size="meta" tone="strong" label={t('common.copy')} onPress={() => setClipboardStringSafe(heldText)} />
                    </View>
                    <Text variant="body" selectable>{heldText}</Text>
                </View> : null}
                {failed || unclear ? <View style={styles.actions}>
                    {failed && onChange ? <RoundButton testID={`answer-together.change:${key}`} size="small" display="ghost" title={t('answerTogether.changeAnswer')} onPress={() => onChange(key)} /> : null}
                    {failed ? <RoundButton testID={`answer-together.try-again:${key}`} size="small" title={t('answerTogether.sendAgain')} onPress={() => onSendAgain(key)} />
                        : <RoundButton testID={`answer-together.look:${key}`} size="small" title={t('answerTogether.look')} onPress={() => onLook(key)} />}
                </View> : null}
            </View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    // The mark and the words stand where an Inbox row has them.
    row: { flexDirection: 'row', alignItems: 'flex-start', gap: HAPPIER_PAGE_METRICS.rowLeadingGapPx },
    mark: { width: HAPPIER_PAGE_METRICS.rowLeadingColumnPx, height: 20, alignItems: 'center', justifyContent: 'center' },
    words: { flex: 1, minWidth: 0 },
    answer: { color: theme.colors.text.primary, fontSize: 15, lineHeight: 21, ...Typography.default('medium') },
    struck: { textDecorationLine: 'line-through', color: theme.colors.text.secondary },
    quiet: { color: theme.colors.text.secondary },
    line: { color: theme.colors.text.primary },
    trouble: { color: theme.colors.text.primary, marginTop: theme.space.s6 },
    actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: theme.space.s8, marginTop: theme.space.s10 },
    kept: { gap: theme.space.s4, marginTop: theme.space.s8, padding: theme.space.s12, borderRadius: theme.borderRadius.md, backgroundColor: theme.colors.surface.inset },
    keptHead: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
}));
