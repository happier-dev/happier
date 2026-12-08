import * as React from 'react';
import { ActivityIndicator, Pressable, View, useWindowDimensions } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withDelay, withSequence, withTiming } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { resolveMotionPresentation } from '@/components/ui/motion';
import { reanimatedMotionTokens as motionTokens } from '@/components/ui/motion/reanimatedMotionTokens';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { shadowLevelStyle } from '@/shadowElevation';
import { t } from '@/text';

export type StarAskPresentation =
    | { kind: 'supporter_prompt' }
    | { kind: 'star'; count: number | null; login?: string };

/** How long the thanks stays on the card before it fades away. */
const THANKS_HOLD_MS = 2_600;
const THANKS_FADE_MS = 240;
/** The star's acknowledgement: a quick lift and settle, with no overshoot. */
const STAR_POP_SCALE = 1.32;
const STAR_POP_UP_MS = 110;
const STAR_POP_DOWN_MS = 220;
/** The count rolls over once the star is confirmed, just after the star lands. */
const COUNT_ROLL_DELAY_MS = 90;
const COUNT_ROLL_PX = 10;
/** Below this window width the actions drop under the text, right-aligned. */
const STACK_BELOW_PX = 480;

/**
 * The in-session ask: one quiet card above the composer. Text on the left, the actions on the right
 * beside it; on a narrow window the actions drop under the text, right-aligned.
 *
 * The star ask uses GitHub's own button shape (star, word, hairline, count) so it reads as the
 * thing it does. When the star is confirmed the button becomes "★ 2,305 · Thank you" in place, the
 * count rolling over, and the card fades a moment later.
 */
export function StarAskCard(props: Readonly<{
    presentation: StarAskPresentation;
    state: 'ready' | 'pending' | 'web' | 'done';
    primary: () => void;
    dismiss: () => void;
    onThanksFinished: () => void;
}>) {
    const { theme } = useUnistyles();
    const reducedMotion = useReducedMotionPreference();
    const animate = resolveMotionPresentation('starAcknowledge', reducedMotion) === 'animate';
    const supporter = props.presentation.kind === 'supporter_prompt';
    const who = props.presentation.kind === 'star' && props.state !== 'web' ? props.presentation.login : undefined;
    const count = props.presentation.kind === 'star' ? props.presentation.count : null;
    const done = props.state === 'done';
    const stacked = useWindowDimensions().width < STACK_BELOW_PX;

    // The card leaves on its own once the thanks has been read.
    const { onThanksFinished } = props;
    const fade = useSharedValue(1);
    React.useEffect(() => {
        if (!done) return undefined;
        const hold = setTimeout(() => {
            if (animate) fade.value = withTiming(0, { duration: THANKS_FADE_MS, easing: motionTokens.easing.standard });
        }, THANKS_HOLD_MS);
        const finish = setTimeout(onThanksFinished, THANKS_HOLD_MS + (animate ? THANKS_FADE_MS : 0));
        return () => {
            clearTimeout(hold);
            clearTimeout(finish);
        };
    }, [animate, done, fade, onThanksFinished]);
    const fadeStyle = useAnimatedStyle(() => ({
        opacity: fade.value,
        transform: [{ translateY: (1 - fade.value) * 4 }],
    }));

    // The star pops when pressed (acknowledging the press) and again when the star is confirmed.
    const popKey = props.state === 'pending' || done ? props.state : 'idle';

    // The way out: a quiet × in its own slim top-right slot, so the ask beside it stays centred.
    // Gone once the star is confirmed; the card leaves by itself then.
    const close = done ? null : (
        <Pressable
            testID="session-supporter-ask-close"
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
            hitSlop={10}
            style={({ pressed }) => [styles.close, pressed ? styles.closePressed : null]}
            onPress={props.dismiss}
        >
            <Icon name="x" size={15} color={theme.colors.text.secondary} />
        </Pressable>
    );

    return (
        <Animated.View style={[styles.card, stacked ? styles.cardStacked : null, fadeStyle]} testID="session-supporter-ask" role="status" accessibilityLiveRegion="polite">
            <View style={[styles.top, stacked ? null : styles.topWide]}>
                <View style={styles.words}>
                    <View style={styles.titleRow}>
                        <View style={styles.titleMark}>
                            <Icon name={supporter ? 'heart' : 'star'} weight="fill" size={16} color={theme.colors.supporter.accent} />
                        </View>
                        <Text style={styles.title}>
                            {t(supporter ? 'supporterAsk.supportTitle' : 'supporterAsk.starTitle')}
                        </Text>
                    </View>
                    <Text style={styles.body}>
                        {t(supporter ? 'supporterAsk.supportBody' : 'supporterAsk.starBody')}
                    </Text>
                    {who && !done ? <Text style={styles.meta} numberOfLines={1}>{t('supporterAsk.starringAs', { login: who })}</Text> : null}
                </View>
                {stacked ? close : null}
            </View>
            <View style={stacked ? styles.actionsStacked : [styles.side, done ? styles.sideCentred : null]}>
                {stacked ? null : close}
                {done ? (
                    <View style={styles.thanksChip} testID="session-supporter-ask-thanks">
                        <PoppingStar popKey={popKey} animate={animate} filled />
                        {count === null ? null : <RollingCount from={count} to={count + 1} animate={animate} />}
                        <Text style={styles.chipText}>{count === null ? t('supporterAsk.thankYou') : `· ${t('supporterAsk.thankYou')}`}</Text>
                    </View>
                ) : (
                    <>
                        {supporter ? (
                            <RoundButton
                                size="small"
                                display="contrast"
                                style={styles.button}
                                title={t('supporterAsk.supportAction')}
                                leading={<Icon name="heart" weight="fill" size={16} color={theme.colors.supporter.accent} />}
                                onPress={props.primary}
                            />
                        ) : (
                            <RoundButton
                                size="small"
                                display="outline"
                                style={styles.button}
                                testID="session-supporter-ask-star"
                                accessibilityLabel={count === null ? undefined : t('supporterAsk.starWithCount', { count: count.toLocaleString() })}
                                title={props.state === 'pending' ? t('supporterAsk.starring')
                                    : props.state === 'web' || !who ? t('supporterAsk.openGithub')
                                    : t('supporterAsk.star')}
                                leading={props.state === 'pending' && !animate
                                    ? <ActivityIndicator size="small" color={theme.colors.text.secondary} />
                                    : <PoppingStar popKey={popKey} animate={animate} filled={props.state === 'pending'} />}
                                trailing={count === null ? undefined : (
                                    <View style={styles.countSegment}>
                                        <View style={styles.countRule} />
                                        <Text style={styles.countText}>{count.toLocaleString()}</Text>
                                    </View>
                                )}
                                onPress={props.primary}
                                disabled={props.state === 'pending'}
                            />
                        )}
                    </>
                )}
            </View>
        </Animated.View>
    );
}

/** The star mark. Each new `popKey` lifts it and settles it back; reduced motion keeps it still. */
function PoppingStar(props: Readonly<{ popKey: string; animate: boolean; filled: boolean }>) {
    const { theme } = useUnistyles();
    const scale = useSharedValue(1);
    const first = React.useRef(true);
    React.useEffect(() => {
        if (first.current && props.popKey === 'idle') {
            first.current = false;
            return;
        }
        first.current = false;
        if (!props.animate) return;
        scale.value = withSequence(
            withTiming(STAR_POP_SCALE, { duration: STAR_POP_UP_MS, easing: motionTokens.easing.standard }),
            withTiming(1, { duration: STAR_POP_DOWN_MS, easing: motionTokens.easing.standard }),
        );
    }, [props.animate, props.popKey, scale]);
    const style = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
    return (
        <Animated.View style={style}>
            <Icon
                name="star"
                weight={props.filled ? 'fill' : 'regular'}
                size={14}
                color={props.filled ? theme.colors.supporter.accent : theme.colors.text.secondary}
            />
        </Animated.View>
    );
}

/** The count rolling over by one: the old value lifts out as the new one rises into its place. */
function RollingCount(props: Readonly<{ from: number; to: number; animate: boolean }>) {
    const roll = useSharedValue(props.animate ? 0 : 1);
    React.useEffect(() => {
        if (!props.animate) return;
        roll.value = withDelay(COUNT_ROLL_DELAY_MS, withTiming(1, { duration: motionTokens.durationMs.base, easing: motionTokens.easing.standard }));
    }, [props.animate, roll]);
    const outgoing = useAnimatedStyle(() => ({ opacity: 1 - roll.value, transform: [{ translateY: -roll.value * COUNT_ROLL_PX }] }));
    const incoming = useAnimatedStyle(() => ({ opacity: roll.value, transform: [{ translateY: (1 - roll.value) * COUNT_ROLL_PX }] }));
    const next = props.to.toLocaleString();
    return (
        <View style={styles.roll}>
            {/* Sized by the new value; both layers sit over it. */}
            <Text style={[styles.countText, styles.chipText, styles.rollSizer]}>{next}</Text>
            <Animated.Text style={[styles.countText, styles.chipText, styles.rollLayer, outgoing]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                {props.from.toLocaleString()}
            </Animated.Text>
            <Animated.Text style={[styles.countText, styles.chipText, styles.rollLayer, incoming]}>{next}</Animated.Text>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    // A floating card: hairline edge and a soft lift, so it reads as above the page, not part of it.
    // Two columns: the words take the room, the actions keep their size on the right.
    card: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 18,
        paddingHorizontal: 16,
        paddingVertical: 14,
        borderRadius: 14,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.base,
        ...shadowLevelStyle(theme.colors.shadowLevels[2]),
    },
    cardStacked: { flexDirection: 'column', alignItems: 'stretch', gap: 12 },
    words: { flex: 1, minWidth: 0 },
    // The mark sits on the title line only; everything under it starts flush at the card's edge. It
    // aligns to the first line (lineHeight 20, mark 16 → 2 down), so a wrapped title keeps it on line 1.
    titleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
    titleMark: { marginTop: 2 },
    title: { ...Typography.default('semiBold'), fontSize: 15, lineHeight: 20, fontWeight: '600', color: theme.colors.text.primary, flexShrink: 1 },
    // Never truncated: longer locales wrap instead.
    body: { ...Typography.default(), fontSize: 13, lineHeight: 18, marginTop: 4, color: theme.colors.text.secondary },
    meta: { ...Typography.default(), fontSize: 12, lineHeight: 16, marginTop: 4, color: theme.colors.text.tertiary },
    // The words and, on a narrow card, the × beside the title.
    top: { minWidth: 0, flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
    // The copy takes the row's room.
    topWide: { flex: 1 },
    // Wide: one slim right column, the × at the top (level with the title) and the ask at the bottom,
    // both flush to the card's right edge. With the × gone (Thank you), the ask centres on the row.
    side: {
        flexDirection: 'column',
        alignItems: 'flex-end',
        justifyContent: 'space-between',
        alignSelf: 'stretch',
        flexShrink: 0,
        gap: 8,
    },
    sideCentred: { justifyContent: 'center' },
    // Narrow: the ask sits under the copy, right-aligned; the × stays beside the title.
    actionsStacked: { alignSelf: 'flex-end' },
    // Every primary on the card shares one height, so the Star and Support buttons read as siblings.
    button: { minHeight: 34, justifyContent: 'center' },
    close: { marginTop: -2, marginRight: -2, padding: 2, borderRadius: 6, opacity: 0.75 },
    closePressed: { opacity: 0.45 },
    // GitHub's count segment: a hairline, then the count in tabular figures so it never shifts.
    countSegment: { flexDirection: 'row', alignItems: 'center', gap: 8, marginLeft: 3 },
    countRule: { width: StyleSheet.hairlineWidth, alignSelf: 'stretch', minHeight: 14, backgroundColor: theme.colors.border.strong },
    countText: { ...Typography.default('semiBold'), color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    // The confirmed state in the button's own footprint, so nothing around it moves.
    thanksChip: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        minHeight: 34,
        paddingHorizontal: 14,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.supporter.tint,
        backgroundColor: theme.colors.supporter.tint,
    },
    chipText: { ...Typography.default('semiBold'), color: theme.colors.supporter.onTint },
    roll: { overflow: 'hidden' },
    rollSizer: { opacity: 0 },
    rollLayer: { position: 'absolute', left: 0, top: 0 },
}));
