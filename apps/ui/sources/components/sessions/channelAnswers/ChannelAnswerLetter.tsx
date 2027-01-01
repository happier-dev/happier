import * as React from 'react';
import { View } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAPER } from '@happier-dev/plugin-ui/presentation';

import { formatTranscriptNavigationClockTime } from '@/components/sessions/transcript/navigation/transcriptNavigationTimeFormat';
import { Icon } from '@/components/ui/icons/Icon';
import { Text, TextInput } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { useViewportClass } from '@/utils/platform/useViewportClass';

import { ChannelMark } from './ChannelMark';
import { useLeaving } from './useLeaving';

/** The channel it goes through, the customer and what they asked, then the account that sends it. */
export type ChannelAnswerHead = Readonly<{ title: string; question?: string | null; detail: string | null; channel?: string | null }>;

/** An answer to somebody outside, as the letter it is (lab agents-at-work-1227, story 5). Whoever hosts it says what may be done with it. */
export const ChannelAnswerLetter = React.memo(function ChannelAnswerLetter(props: Readonly<{
    testID: string;
    /** Who gets it; left out where the host's own head says it. */
    head?: ChannelAnswerHead;
    text: string;
    /** The person is changing the words. */
    onChangeText?: (text: string) => void;
    /** It went out: the letter leaves its place and carries the time. `at` is null when nobody recorded it. */
    sent?: Readonly<{ at: number | null }>;
    /** What became of it, below; left out where the host places it. */
    foot?: React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    const phone = useViewportClass() === 'compact';
    const leaving = useLeaving(props.sent !== undefined, props.sent?.at ?? null);
    const paper = useAnimatedStyle(() => ({
        opacity: 1 - 0.06 * leaving.value,
        transform: [{ translateX: 6 * leaving.value }, { translateY: -4 * leaving.value }, { rotate: `${1.4 * leaving.value}deg` }],
    }));
    const stamp = useAnimatedStyle(() => ({ opacity: leaving.value, transform: [{ scale: 1.25 - 0.25 * leaving.value }] }));
    // Opening the letter keeps its height; more words make it longer.
    const [wordsHeight, setWordsHeight] = React.useState(0);
    return (
        <View testID={props.testID} style={styles.letter}>
            {props.head ? (
                <View style={styles.head}>
                    <ChannelMark channel={props.head.channel ?? null} />
                    <View style={styles.headWords}>
                        <Text testID={`${props.testID}.to`} variant="body" emphasis="medium" style={styles.headTitle} numberOfLines={1}>
                            {props.head.title}
                            {props.head.question ? <Text variant="body" style={styles.headDetail}>{`  ${props.head.question}`}</Text> : null}
                        </Text>
                        {props.head.detail ? <Text testID={`${props.testID}.from`} variant="meta" style={styles.headDetail} numberOfLines={1}>{props.head.detail}</Text> : null}
                    </View>
                </View>
            ) : null}
            <View>
                {props.sent ? <View style={styles.place} /> : null}
                <Animated.View style={[styles.paper, phone ? null : styles.paperWide, props.onChangeText ? styles.paperOpen : null, paper]}>
                    {props.sent ? (
                        <Animated.View style={[styles.stamp, hasGreeting(props.text) ? styles.stampBeside : null, stamp]}>
                            <Icon name="arrow-up" size={12} color={HAPPIER_PAPER.letter} />
                            <Text variant="meta" emphasis="semiBold" style={styles.stampWords}>{props.sent.at === null
                                ? t('channelAnswer.sent') : t('channelAnswer.sentAt', { time: formatTranscriptNavigationClockTime(props.sent.at) })}</Text>
                        </Animated.View>
                    ) : null}
                    {props.onChangeText ? (
                        <TextInput testID={`${props.testID}.text`} variant="reading" style={[styles.input, { minHeight: wordsHeight }]} multiline autoFocus
                            onContentSizeChange={({ nativeEvent }) => setWordsHeight(height => Math.max(height, nativeEvent.contentSize.height))}
                            accessibilityLabel={t('channelAnswer.text')} value={props.text} onChangeText={props.onChangeText} />
                    ) : <Text testID={`${props.testID}.text`} variant="reading" selectable style={styles.words}
                        onLayout={({ nativeEvent }) => setWordsHeight(nativeEvent.layout.height)}>{props.text}</Text>}
                </Animated.View>
            </View>
            {props.foot ? <View style={styles.footPlace}>{props.foot}</View> : null}
        </View>
    );
});

/** What became of the letter, and what the person can do with it, right below. */
export function ChannelAnswerFoot(props: Readonly<{ testID: string; state: string; reason: string;
    /** It waits for the person. */
    waits?: boolean;
    children?: React.ReactNode }>) {
    return (
        <View style={styles.foot}>
            <View style={styles.footWords} accessibilityLiveRegion="polite">
                <Text variant="body" emphasis="semiBold" style={props.waits ? styles.waits : styles.state}>{props.state}</Text>
                <Text testID={`${props.testID}.reason`} variant="body" style={styles.reason}>{props.reason}</Text>
            </View>
            {props.children ? <View style={styles.footActions}>{props.children}</View> : null}
        </View>
    );
}

/** A short first line leaves room for the time beside it; otherwise the time has a line of its own, so it never lies on the words. */
function hasGreeting(text: string): boolean {
    return text.split('\n', 1)[0].length <= 24;
}

const styles = StyleSheet.create((theme) => ({
    letter: {
        width: '100%',
        maxWidth: 440,
        paddingBottom: theme.space.s4,
    },
    head: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        minHeight: 28,
        // A sent letter tilts up to here and stays off the words.
        marginBottom: theme.space.s12,
    },
    headWords: { flex: 1, minWidth: 0 },
    headTitle: { color: theme.colors.text.primary },
    headDetail: { color: theme.colors.text.secondary },
    // The place it lay in, once it left.
    place: {
        position: 'absolute',
        left: 14,
        right: 14,
        top: 12,
        bottom: -12,
        borderRadius: 6,
        borderWidth: 1.5,
        borderStyle: 'dashed',
        borderColor: theme.colors.border.default,
    },
    paper: {
        borderRadius: 6,
        paddingHorizontal: 18,
        paddingTop: 18,
        paddingBottom: 22,
        backgroundColor: HAPPIER_PAPER.letter,
        borderWidth: 1,
        borderColor: HAPPIER_PAPER.edge,
        boxShadow: HAPPIER_PAPER.shadow,
    },
    // Short and long answers lie beside each other as letters of one size.
    paperWide: { minHeight: 176 },
    paperOpen: { borderColor: HAPPIER_PAPER.ink },
    words: { color: HAPPIER_PAPER.ink },
    input: {
        ...Typography.variant('reading'),
        color: HAPPIER_PAPER.ink,
        padding: 0,
        borderWidth: 0,
        backgroundColor: 'transparent',
        textAlignVertical: 'top',
        // The paper's own edge shows that it is open.
        outlineWidth: 0,
    },
    stamp: {
        alignSelf: 'flex-end',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        height: 22,
        marginTop: -4,
        marginRight: -6,
        marginBottom: theme.space.s4,
        paddingLeft: 7,
        paddingRight: 9,
        borderRadius: 11,
        backgroundColor: HAPPIER_PAPER.ink,
    },
    // On the greeting's line; the words begin where they began before it was sent.
    stampBeside: { position: 'absolute', top: 14, right: 12, marginTop: 0, marginRight: 0, marginBottom: 0 },
    stampWords: { color: HAPPIER_PAPER.letter },
    footPlace: { marginTop: theme.space.s16 },
    foot: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'flex-end',
        gap: theme.space.s8,
        width: '100%',
        maxWidth: 440,
    },
    // Room for its words, then the actions beside them; below them where both don't fit.
    footWords: { flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0 },
    footActions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, marginLeft: 'auto' },
    state: { color: theme.colors.text.primary },
    waits: { color: theme.colors.state.attention.foreground },
    reason: { color: theme.colors.text.secondary },
}));
