import * as React from 'react';
import { View } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { SessionAnswerConsentOutcomeV1, SessionAnswerConsentProposalV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';
import { HAPPIER_PAPER, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useSessionAnswerConsent, type SessionAnswerConsentChoice } from '@/hooks/approvals/useSessionAnswerConsent';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';

import { useLeaving } from './useLeaving';

type ProposalProps = Readonly<{
    /** The sentence, and all that Allow covers: the sending account with its owner, and the people in this conversation. */
    proposal: Pick<SessionAnswerConsentProposalV1, 'sentence' | 'accountName' | 'ownerName' | 'people'>;
    request: Readonly<{ id: string; createdAt: number }>;
    /** Only the Session's owner may allow it. */
    owned: boolean;
    disabled: boolean;
    onAnswered: (outcome: SessionAnswerConsentOutcomeV1) => void;
}>;

/** What the agent would send by itself, that it then doesn't ask, and that it decides which answers qualify. */
export function AnswerConsentProposal({ target, ...props }: ProposalProps & Readonly<{ target: SessionAddress }>) {
    return <AnswerConsentCard {...props} {...useSessionAnswerConsent(target)} />;
}

/** The proposal, apart from where the permission is kept. */
export function AnswerConsentCard({ ready, press, ...props }: ProposalProps & ReturnType<typeof useSessionAnswerConsent>) {
    const [busy, setBusy] = React.useState<SessionAnswerConsentChoice['mode'] | null>(null);
    const [failed, setFailed] = React.useState<string | null>(null);
    const { sentence, accountName, ownerName, people } = props.proposal;
    const answer = async (mode: SessionAnswerConsentChoice['mode']) => {
        setBusy(mode);
        setFailed(null);
        try {
            const result = await press({ mode, requestId: props.request.id, requestCreatedAt: props.request.createdAt });
            if (result.ok) props.onAnswered(mode === 'allowed' ? 'allowed' : 'keep_asking');
            else setFailed(describeFailure(mode, result.stage));
        } finally {
            setBusy(null);
        }
    };
    const off = props.disabled || busy !== null || !ready;
    return (
        <View testID="answer-consent">
            <LeavingLetters since={props.request.createdAt} />
            <Text testID="answer-consent.sentence" variant="label" emphasis="semiBold" style={styles.sentence}>{sentence}</Text>
            <Text variant="body" style={[styles.why, styles.whyBelow]}>{t('channelAnswer.why')}</Text>
            <Text testID="answer-consent.reach" variant="body" emphasis="medium" style={styles.reach}>
                {t('channelAnswer.reach', { account: joinHappierFacts(accountName, ownerName) || t('channelAnswer.thisAccount'),
                    people: people ?? t('channelAnswer.thisConversation') })}
            </Text>
            {failed ? <Text testID="answer-consent.failed" variant="body" accessibilityRole="alert" style={styles.failed}>{failed}</Text> : null}
            {props.owned ? (
                <View style={styles.actions}>
                    <RoundButton testID="answer-consent.keep-asking" size="small" display="secondary" title={t('channelAnswer.keepAsking')}
                        loading={busy === 'ask_first'} disabled={off} onPress={() => { void answer('ask_first'); }} />
                    <RoundButton testID="answer-consent.allow" size="small" title={t('channelAnswer.allow')}
                        loading={busy === 'allowed'} disabled={off} onPress={() => { void answer('allowed'); }} />
                </View>
            ) : <Text testID="answer-consent.owner-only" variant="body" style={styles.ownerOnly}>{t('channelAnswer.ownerOnly')}</Text>}
        </View>
    );
}

/** What didn't work, and what of it is saved already; the same press tries again. */
function describeFailure(mode: SessionAnswerConsentChoice['mode'], stage: 'consent' | 'instructions' | 'answer'): string {
    if (stage === 'answer') return t('channelAnswer.questionOpen');
    if (stage === 'consent') return t('channelAnswer.failed');
    return t(mode === 'allowed' ? 'channelAnswer.sentenceMissing' : 'channelAnswer.sentenceStays');
}

/** What the person answered. An old record may no longer hold the sentence. */
export function AnswerConsentSettled(props: Readonly<{ allowed: boolean; sentence: string | null }>) {
    const { theme } = useUnistyles();
    return (
        <View testID={props.allowed ? 'answer-consent.allowed' : 'answer-consent.kept'} style={styles.settled}>
            <Icon name={props.allowed ? 'check-circle' : 'minus-circle'} size={16} color={theme.colors.text.secondary} />
            <Text variant="body" style={[styles.why, styles.settledWords]}>
                {t(!props.allowed ? 'channelAnswer.keptAsking' : props.sentence ? 'channelAnswer.allowed' : 'channelAnswer.summaryExcept')}
                {props.allowed && props.sentence ? <Text variant="body" emphasis="medium" style={styles.settledSentence}>{` ${props.sentence}`}</Text> : null}
            </Text>
        </View>
    );
}

/** One letter leaves by itself; the others wait for the person. */
function LeavingLetters(props: Readonly<{ since: number }>) {
    const { theme } = useUnistyles();
    const leaving = useLeaving(true, props.since);
    const first = useAnimatedStyle(() => ({
        transform: [{ translateX: 2 * leaving.value }, { translateY: -13 * leaving.value }, { rotate: `${-7 * leaving.value}deg` }],
    }));
    const arrow = useAnimatedStyle(() => ({ opacity: leaving.value }));
    return (
        <View style={styles.letters} aria-hidden importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
            <View style={styles.first}>
                <Animated.View style={[styles.letter, styles.firstLetter, first]}>
                    <Flap color={HAPPIER_PAPER.ink} />
                </Animated.View>
                <Animated.View style={[styles.arrow, arrow]}><Icon name="arrow-up" size={14} color={theme.colors.text.primary} /></Animated.View>
            </View>
            {[0, 1, 2].map(index => (
                <View key={index} style={[styles.letter, styles.waiting]}><Flap color={theme.colors.text.tertiary} /></View>
            ))}
        </View>
    );
}

function Flap(props: Readonly<{ color: string }>) {
    return <View style={styles.flap}><Svg width={22} height={10} viewBox="0 0 22 10"><Path d="M1 1L11 7.4L21 1" stroke={props.color} strokeWidth={1.4} strokeLinecap="round" fill="none" /></Svg></View>;
}

const styles = StyleSheet.create((theme) => ({
    letters: {
        flexDirection: 'row',
        alignItems: 'flex-end',
        gap: 7,
        height: 46,
        marginBottom: 14,
    },
    first: { width: 32, marginRight: 12 },
    letter: { width: 32, height: 23, borderRadius: 4, borderWidth: 1.25, overflow: 'hidden', alignItems: 'center' },
    firstLetter: {
        backgroundColor: HAPPIER_PAPER.letter,
        borderColor: HAPPIER_PAPER.edge,
        boxShadow: HAPPIER_PAPER.shadow,
    },
    waiting: { backgroundColor: theme.colors.surface.inset, borderColor: theme.colors.text.tertiary },
    flap: { marginTop: 4 },
    arrow: { position: 'absolute', left: 36, bottom: 24 },
    sentence: { color: theme.colors.text.primary },
    why: { color: theme.colors.text.secondary },
    whyBelow: { marginTop: theme.space.s4 },
    reach: { color: theme.colors.text.primary, marginTop: theme.space.s8 },
    failed: { color: theme.colors.state.danger.foreground, marginTop: theme.space.s8 },
    ownerOnly: { color: theme.colors.text.secondary, marginTop: theme.space.s12 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: theme.space.s8, marginTop: theme.space.s12 },
    settled: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8 },
    settledWords: { flex: 1, minWidth: 0 },
    settledSentence: { color: theme.colors.text.primary },
}));
