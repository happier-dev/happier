import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import type { InvestigationRow, InvestigationSource } from './investigation';
import { investigationRefusalLabel } from './investigationRefusalLabel';

export type InvestigationReplyActions = Readonly<{
    /** Absent where nothing can be sent or changed: an older finding, or somebody else's look at this Session. */
    edit?: (position: number, words: string) => void;
    takeOut?: (position: number) => void;
    putBack?: (position: number) => void;
    send?: (position: number) => void;
    retry?: (position: number) => void;
    checkAgain?: (position: number) => void;
    open: (route: string) => void;
    /** The picture of the thing a question is about, from its own Home. */
    picture?: (source: InvestigationSource) => React.ReactNode;
    /** What a kept answer to a question waits for, as its own Home says it. */
    waiting?: (source: InvestigationSource) => React.ReactNode;
}>;

/**
 * One reply, to one recipient: what it answers, its words, and what became of it. Nothing leaves before **Send**. The
 * head opens the source in its own words, so the reply can be compared with what it answers.
 */
export const InvestigationReplyCard = React.memo(function InvestigationReplyCard({ row, audience, actions }: Readonly<{
    row: InvestigationRow;
    audience?: string;
    actions: InvestigationReplyActions;
}>) {
    const { theme } = useUnistyles();
    const { source, position, status } = row;
    const [editing, setEditing] = React.useState(false);
    const [comparing, setComparing] = React.useState(false);
    const testID = `investigation.reply.${position}`;
    const changes = editing && (status === 'ready' || status === 'noDraft' || status === 'refused');
    const words = row.draft ?? '';
    const canChange = actions.edit !== undefined;
    const quiet = status === 'takenOut';
    const about = source.evidence.split('\n', 1)[0] ?? '';
    // Until its own Home has said who asks, the card says what was asked instead of an identifier.
    const name = [('sessionId' in source ? source.sessionId : ''), ('discussionId' in source ? source.discussionId : '')].includes(source.name) ? null : source.name;
    const changedWords = row.edited && words && words !== row.answer;
    const body = () => {
        if (status === 'alreadyAnswered') return (
            <>
                {/* Opened again, nobody knows whether this answer is the reply that went out from here. */}
                <Text testID={`${testID}.answered`} variant="body" emphasis="semiBold">{t(row.unsent ? 'investigation.alreadyAnswered' : 'investigation.answeredAt',
                    { time: row.at === undefined ? null : formatAsOfTime(row.at) })}</Text>
                {row.answer ? <Text variant="body" numberOfLines={6}>{`“${row.answer}”`}</Text> : null}
                {row.unsent ? <Text variant="body" style={styles.quiet}>
                    {[t('investigation.notSent'), words ? t('investigation.wordsKept') : ''].filter(Boolean).join(' ')}
                </Text> : changedWords ? <Text variant="body" style={styles.quiet}>{t('investigation.wordsKept')}</Text> : null}
                {changedWords ? <Text variant="body" selectable style={styles.words}>{words}</Text> : null}
            </>
        );
        // Taken out or not, nobody waits for it: it never becomes the person's own to answer.
        if (status === 'gone' || row.statusBeforeTakeOut === 'gone') return (
            <>
                <Text testID={`${testID}.gone`} variant="body" emphasis="semiBold">{t('tools.askUserQuestion.withdrawn')}</Text>
                <Text variant="body" style={styles.quiet}>
                    {[t(row.cause === 'withdrawn' ? 'investigation.goneWithdrawn' : row.cause === 'released' ? 'investigation.goneReleased' : 'investigation.goneReplaced'),
                        row.edited && words ? t('investigation.wordsKept') : ''].filter(Boolean).join(' ')}
                </Text>
                {row.edited && words ? <Text variant="body" selectable style={styles.words}>{words}</Text> : null}
            </>
        );
        if (status === 'takenOut') return (
            <>
                <Text variant="body" emphasis="semiBold">{t('investigation.yours', { name: source.name })}</Text>
                <Text variant="body" style={styles.quiet}>{t(source.kind === 'question' ? 'investigation.questionStays' : 'investigation.itStays')}</Text>
            </>
        );
        if (changes) return (
            <FieldTextInput testID={`${testID}.words`} accessibilityLabel={t('investigation.replyTo', { name: source.name })}
                value={words} onChangeText={(next) => actions.edit?.(position, next)} multiline growWithText autoFocus />
        );
        if (status === 'evidence' || status === 'notice') return (
            <>
                {row.proposal ? <Text variant="body" selectable>{row.proposal}</Text> : null}
                <Text variant="body" style={styles.quiet}>{t('investigation.noReply')}</Text>
            </>
        );
        if (!words) return <Text variant="body" style={styles.quiet}>{t('investigation.noProposal')}</Text>;
        return <Text testID={`${testID}.text`} variant="body" selectable style={styles.words}>{words}</Text>;
    };
    const line = (icon: React.ReactNode, label: React.ReactNode, done = false) => (
        <View accessibilityLiveRegion="polite" style={styles.line}>
            {icon}
            <Text testID={`${testID}.state`} variant="body" style={done ? styles.done : styles.quiet}>{label}</Text>
        </View>
    );
    const foot = () => {
        if (status === 'sending') return line(<ActivitySpinner size="small" color={theme.colors.text.secondary} />, t('answerTogether.sending'));
        if (status === 'checking') return line(<ActivitySpinner size="small" color={theme.colors.text.secondary} />, t('common.loading'));
        if (status === 'sent') return line(<Icon name="check-circle" size={ICON_SIZE.md} color={theme.colors.state.success.foreground} />,
            row.at === undefined ? t('inbox.work.question.sent') : t('investigation.sentAt', { time: formatAsOfTime(row.at) }), true);
        if (status === 'waiting' || status === 'unconfirmed') return (
            <>
                {line(null, status === 'waiting' ? actions.waiting?.(source) ?? t('answerTogether.waiting') : t('answerTogether.notConfirmed'))}
                {actions.checkAgain ? <RoundButton testID={`${testID}.check`} size="small" display="secondary" title={t('inbox.work.question.check')}
                    onPress={() => actions.checkAgain?.(position)} /> : null}
            </>
        );
        if (status === 'evidence' || status === 'notice') return (
            <RoundButton testID={`${testID}.open`} size="small" display="secondary" title={t('investigation.openSource')} onPress={() => actions.open(source.route)} />
        );
        if (status === 'takenOut') return actions.putBack ? (
            <RoundButton testID={`${testID}.put-back`} size="small" display="secondary" title={t('investigation.putBack')} onPress={() => actions.putBack?.(position)} />
        ) : null;
        if (status === 'alreadyAnswered' || !canChange) return null;
        if (status === 'gone') return actions.takeOut ? (
            <TextLinkButton testID={`${testID}.take-out`} label={t('investigation.takeOut')} onPress={() => actions.takeOut?.(position)} />
        ) : null;
        if (changes) return (
            <>
                <View style={styles.grow} />
                <RoundButton testID={`${testID}.done`} size="small" display="secondary" title={t('common.done')} onPress={() => setEditing(false)} />
            </>
        );
        return (
            <>
                <View style={styles.links}>
                    <TextLinkButton testID={`${testID}.change`} onPress={() => setEditing(true)}
                        label={t(words ? 'common.change' : 'investigation.write')} />
                    {actions.takeOut ? <TextLinkButton testID={`${testID}.take-out`} label={t('investigation.takeOut')}
                        onPress={() => actions.takeOut?.(position)} /> : null}
                </View>
                <View style={styles.grow} />
                {status === 'refused' && actions.retry ? (
                    <RoundButton testID={`${testID}.retry`} size="small" display="secondary" title={t('answerTogether.sendAgain')} onPress={() => actions.retry?.(position)} />
                ) : status === 'ready' && actions.send ? (
                    <RoundButton testID={`${testID}.send`} size="small" display="secondary" title={t('common.send')} onPress={() => actions.send?.(position)} />
                ) : null}
            </>
        );
    };
    const footer = foot();
    return (
        <SurfaceCard testID={testID} padding="none" fill>
            <View style={[styles.card, quiet && styles.cardQuiet]}>
                <View style={styles.top}>
                {actions.picture && source.picture ? actions.picture(source) : null}
                <HappierPressable testID={`${testID}.source`} accessibilityRole="button" expanded={comparing} hitReach={{ top: 0, bottom: 0 }}
                    accessibilityLabel={t('investigation.showSource', { name: source.name })} onPress={() => setComparing(open => !open)} style={styles.head}>
                    <Text variant="label" emphasis="semiBold" numberOfLines={1}>{name ?? about}</Text>
                    {comparing || !name ? null : <Text variant="body" numberOfLines={1} style={styles.quiet}>{about}</Text>}
                </HappierPressable>
                </View>
                {comparing ? (
                    <View testID={`${testID}.evidence`} style={styles.evidence}>
                        <Text variant="body" selectable style={styles.quiet}>{source.evidence}</Text>
                        <TextLinkButton label={t('investigation.openSource')} onPress={() => actions.open(source.route)} />
                    </View>
                ) : null}
                <View style={styles.body}>
                    {body()}
                    {status === 'refused' && !changes ? (
                        <Text testID={`${testID}.refused`} variant="meta" accessibilityLiveRegion="polite" style={styles.refused}>{investigationRefusalLabel(row.cause)}</Text>
                    ) : null}
                    {source.kind === 'discussion' && status !== 'sent' && status !== 'alreadyAnswered' && status !== 'gone' && !quiet ? (
                        <Text testID={`${testID}.audience`} variant="meta" style={styles.quiet}>{audience ?? t('common.loading')}</Text>
                    ) : null}
                </View>
                {footer ? <View style={styles.foot}>{footer}</View> : null}
            </View>
        </SurfaceCard>
    );
});

const styles = StyleSheet.create((theme) => ({
    card: { flexGrow: 1 },
    cardQuiet: { opacity: 0.55 },
    top: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, paddingHorizontal: theme.space.s12, paddingTop: theme.space.s12 },
    head: { flex: 1, minWidth: 0 },
    evidence: { marginHorizontal: theme.space.s12, marginTop: theme.space.s8, paddingLeft: theme.space.s10, gap: theme.space.s4, alignItems: 'flex-start',
        borderLeftWidth: 2, borderLeftColor: theme.colors.border.default },
    body: { flexGrow: 1, paddingHorizontal: theme.space.s12, paddingTop: theme.space.s12, paddingBottom: theme.space.s10, gap: theme.space.s6 },
    foot: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s12, minHeight: 40, paddingHorizontal: theme.space.s12, paddingBottom: theme.space.s10 },
    line: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, flexGrow: 1, flexShrink: 1, minWidth: 0 },
    grow: { flexGrow: 1 },
    links: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    quiet: { color: theme.colors.text.secondary },
    // Lab `.i6-tx`.
    words: { fontSize: { xs: 15, md: 14 }, lineHeight: { xs: 22, md: 20 } },
    done: { color: theme.colors.text.primary },
    refused: { color: theme.colors.state.danger.foreground },
}));
