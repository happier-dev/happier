import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import type { QuestionSetEntry } from '@/components/tools/renderers/workflow/questionSet';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { setClipboardStringSafe } from '@/utils/ui/clipboard';

import { AnswerAsker } from './AnswerAsker';

type Outcome = Readonly<{ line: string; icon: IconName; tone: 'quiet' | 'attention' | 'danger' }>;

function readOutcome(entry: QuestionSetEntry): Outcome | null {
    const { outcome } = entry;
    if (outcome === null) return null;
    if (typeof outcome === 'object') return { line: outcome.failure || t('answerTogether.failed'), icon: 'warning-circle', tone: 'danger' };
    switch (outcome) {
        case 'sent': return { line: t('sessionWork.questions.sent'), icon: 'check', tone: 'quiet' };
        case 'waiting': return { line: t('answerTogether.waiting'), icon: 'clock', tone: 'quiet' };
        case 'replaced': return { line: t('answerTogether.replaced'), icon: 'warning-circle', tone: 'attention' };
        case 'unconfirmed': return { line: t('answerTogether.notConfirmed'), icon: 'warning-circle', tone: 'attention' };
    }
}

export type CheckAnswersProps = Readonly<{
    entries: readonly QuestionSetEntry[];
    onChange: (key: string) => void;
    onTryAgain: (key: string) => void;
    onCheckAgain: (key: string) => void;
}>;

/** Every answer once more, with who gets it; after Send the same rows say what became of each. */
export function CheckAnswers(props: CheckAnswersProps) {
    return <View testID="answer-together.check">
        {props.entries.map((entry, index) => <CheckRow key={entry.key} {...props} entry={entry} first={index === 0} />)}
    </View>;
}

function CheckRow(props: Omit<CheckAnswersProps, 'entries'> & Readonly<{ entry: QuestionSetEntry; first: boolean }>) {
    const { theme } = useUnistyles();
    const { entry } = props;
    const { key, member } = entry;
    const [hovered, setHovered] = React.useState(false);
    const questions = React.useMemo(() => normalizeAskUserQuestionInput(member.request.arguments)?.questions ?? [], [member.request.arguments]);
    const outcome = readOutcome(entry);
    // An answer that is on its way, or whose question is gone, can no longer be changed.
    const editable = !entry.sending && (outcome === null || typeof entry.outcome === 'object');
    const included = !entry.skipped && entry.answered === entry.total;
    const quiet = editable && !included;
    const color = outcome?.tone === 'danger' ? theme.colors.state.danger.textForeground
        : outcome?.tone === 'attention' ? theme.colors.state.attention.textForeground : theme.colors.text.secondary;
    const heldText = entry.heldText.join('\n');
    return (
        <View testID={`answer-together.row:${key}`} style={[styles.row, props.first ? null : styles.ruled]}>
            <Pressable disabled={!editable} onPress={() => props.onChange(key)} onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
                accessibilityRole={editable ? 'button' : undefined} accessibilityLabel={editable ? t('answerTogether.change', { name: member.sessionTitle }) : undefined}
                style={styles.main}>
                <View style={styles.words}>
                    <AnswerAsker member={member} />
                    {questions.map((question, index) => {
                        const words = entry.skipped ? '' : entry.words[index] ?? '';
                        return <View key={`${question.answerKey}:${index}`} style={styles.pair}>
                            <Text variant="meta" numberOfLines={2} style={styles.secondary}>{question.question}</Text>
                            {words && !heldText ? <Text variant="body" numberOfLines={3} style={[styles.answer, entry.outcome === 'replaced' ? styles.struck : null]}>{words}</Text> : null}
                        </View>;
                    })}
                    {quiet ? <Text variant="meta" style={styles.secondary}>{t(entry.skipped ? 'answerTogether.skipped' : 'answerTogether.notAnswered')}</Text> : null}
                </View>
                {entry.sending ? <ActivitySpinner size="small" />
                    : outcome && entry.outcome === 'sent' ? <View style={styles.settled}>
                        <Icon name={outcome.icon} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                        <Text variant="meta" style={styles.secondary}>{outcome.line}</Text>
                    </View>
                    : quiet ? <Text variant="meta" style={[styles.include, hovered ? styles.underlined : null]}>{t('answerTogether.include')}</Text>
                    : editable && !outcome ? <Icon name="pencil-simple" size={ICON_SIZE.sm} color={hovered ? theme.colors.text.primary : theme.colors.text.secondary} /> : null}
            </Pressable>
            {outcome && entry.outcome !== 'sent' ? (
                <View style={styles.trouble}>
                    <Icon name={outcome.icon} size={ICON_SIZE.sm} color={color} />
                    <Text variant="meta" style={[styles.grow, { color }]}>{outcome.line}</Text>
                    {typeof entry.outcome === 'object' ? <TextLinkButton testID={`answer-together.try-again:${key}`} size="meta" tone="strong" label={t('common.retry')}
                        disabled={entry.sending} onPress={() => props.onTryAgain(key)} /> : null}
                    {entry.outcome === 'unconfirmed' ? <TextLinkButton testID={`answer-together.check-again:${key}`} size="meta" tone="strong"
                        label={t('surfaceState.checkAgain')} disabled={entry.sending} onPress={() => props.onCheckAgain(key)} /> : null}
                </View>
            ) : null}
            {heldText ? (
                <View testID={`answer-together.kept:${key}`} style={styles.kept}>
                    <View style={styles.keptHead}>
                        <Text variant="meta" style={[styles.grow, styles.secondary]}>{t('answerTogether.kept')}</Text>
                        <TextLinkButton size="meta" tone="strong" label={t('common.copy')} onPress={() => setClipboardStringSafe(heldText)} />
                    </View>
                    <Text variant="body" selectable>{heldText}</Text>
                </View>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    row: { gap: theme.space.s8, paddingVertical: theme.space.s16 },
    ruled: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    main: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16 },
    words: { flex: 1, minWidth: 0, gap: theme.space.s6 },
    pair: { gap: theme.space.s2 },
    secondary: { color: theme.colors.text.secondary },
    answer: { color: theme.colors.text.primary, ...Typography.default('semiBold') },
    struck: { textDecorationLine: 'line-through', color: theme.colors.text.secondary },
    include: { color: theme.colors.text.primary, ...Typography.default('semiBold') },
    underlined: { textDecorationLine: 'underline' },
    settled: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, flexShrink: 0 },
    trouble: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    grow: { flex: 1, minWidth: 0 },
    kept: { gap: theme.space.s4, padding: theme.space.s12, borderRadius: theme.borderRadius.md, backgroundColor: theme.colors.surface.inset },
    keptHead: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
}));
