import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import Animated, {
    runOnJS,
    useAnimatedReaction,
    useAnimatedStyle,
    useDerivedValue,
    useSharedValue,
    withSequence,
    withSpring,
    withTiming,
    type SharedValue,
} from 'react-native-reanimated';

import { t } from '@/text';
import { resolveTokenUsageToneColor } from '@/components/sessions/usage/tokenUsageTone';
import { usePressFeedback } from '@/components/ui/interactions/usePressFeedback';

import { INSTRUMENT_DURATIONS, INSTRUMENT_SPRINGS } from '../motion/motionTokens';
import { instrumentThresholdImpact } from '../motion/haptics';
import { useMotionPreferences } from '../motion/useMotionPreferences';
import { GaugeRing } from './GaugeRing';
import { LiquidFill, isLiquidFillSupported } from './LiquidFill';
import {
    clampUsedPct,
    crossedHapticThreshold,
    resolveUsageTone,
    usageToneToTokenUsageTone,
    type UsageTone,
} from './gaugeMath';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import type { HappierHitReach } from '@happier-dev/plugin-ui/environment';

/**
 * The in-session context gauge. Public instrument-kit primitive consumed by the
 * session instrument strip (L5).
 *
 * - Tier 1 (`full` effects, native, Skia): liquid vessel via `LiquidFill`.
 * - Tier 2 (everything else): animated stroke-sweep ring via `GaugeRing`.
 * - Fill changes spring-animate (`standard`); crossing 75% / 90% fires one
 *   haptic tick and one scale pulse.
 * - `stale` (model switch): track + dot, no fill, explanatory a11y label.
 *
 * Motion caps come exclusively from `useMotionPreferences` — this component
 * never reads raw settings.
 */

export type ContextGaugeSize = 16 | 20 | 28;

export type ContextGaugeProps = Readonly<{
    /** Used percentage 0–100; a number or a live shared value (keep the kind stable across renders). */
    usedPct: SharedValue<number> | number;
    /** Optional tone override; by default derived from `usedPct` via `resolveUsageTone`. */
    tone?: UsageTone;
    size?: ContextGaugeSize;
    isStreaming?: boolean;
    /** Context usage unknown after a model switch. */
    stale?: boolean;
    onPress?: () => void;
    /** The free space the host leaves around the gauge (half its neighbour gaps), which its hit area may take. */
    hitReach?: HappierHitReach;
    testID?: string;
}>;

function roundToLabelBucket(pct: number): number {
    'worklet';
    return pct === 100 ? 100 : Math.min(95, Math.round(pct / 5) * 5);
}

const GaugeRingWithTone = React.memo(function GaugeRingWithTone(props: Readonly<{
    fillPct: SharedValue<number>;
    size: ContextGaugeSize;
    toneOverride: UsageTone | null;
    okColor: string;
    warnColor: string;
    dangerColor: string;
    trackColor: string;
    stale: boolean;
    staleDotColor: string;
    testID?: string;
}>) {
    const { fillPct, toneOverride, okColor, warnColor, dangerColor } = props;
    const strokeColor = useDerivedValue(() => {
        const tone = toneOverride ?? resolveUsageTone(fillPct.value);
        return resolveTokenUsageToneColor({
            tone: usageToneToTokenUsageTone(tone),
            neutralColor: okColor,
            warningColor: warnColor,
            criticalColor: dangerColor,
        });
    }, [dangerColor, fillPct, okColor, toneOverride, warnColor]);

    return (
        <GaugeRing
            fillPct={fillPct}
            strokeColor={strokeColor}
            size={props.size}
            trackColor={props.trackColor}
            stale={props.stale}
            staleDotColor={props.staleDotColor}
            testID={props.testID}
        />
    );
});

export const ContextGauge = React.memo(function ContextGauge(props: ContextGaugeProps) {
    const { theme } = useUnistyles();
    const motion = useMotionPreferences();
    const size = props.size ?? 20;
    const stale = props.stale === true;
    const isStreaming = props.isStreaming === true;
    const animateFill = motion.level !== 'minimal';

    // Normalize the number | SharedValue input into one target shared value without an extra derived worklet.
    const isSharedInput = typeof props.usedPct === 'object';
    const numericTarget = typeof props.usedPct === 'number' ? clampUsedPct(props.usedPct) : 0;
    const numericTargetSV = useSharedValue(numericTarget);
    React.useEffect(() => {
        if (!isSharedInput) {
            numericTargetSV.value = numericTarget;
        }
    }, [isSharedInput, numericTarget, numericTargetSV]);
    const externalSV = isSharedInput ? (props.usedPct as SharedValue<number>) : null;

    // Spring-smoothed fill + one-shot threshold effects.
    const initialClamped = clampUsedPct(
        typeof props.usedPct === 'number' ? props.usedPct : props.usedPct.value,
    );
    const fillPct = useSharedValue(initialClamped);
    const pulseScale = useSharedValue(1);
    const hapticsEnabled = motion.hapticsEnabled;

    const fireThresholdFeedback = React.useCallback(() => {
        instrumentThresholdImpact(hapticsEnabled);
    }, [hapticsEnabled]);

    // A11y label follows the live value in coarse 5% buckets: SharedValue-driven
    // updates refresh the announced percentage without a per-frame re-render.
    const [labelPct, setLabelPct] = React.useState(() => roundToLabelBucket(initialClamped));
    const labelPctRef = React.useRef(labelPct);
    const updateLabelBucket = React.useCallback((bucket: number) => {
        if (labelPctRef.current === bucket) return;
        labelPctRef.current = bucket;
        setLabelPct(bucket);
    }, []);

    useAnimatedReaction(
        () => clampUsedPct(externalSV ? externalSV.value : numericTargetSV.value),
        (current, previous) => {
            if (externalSV) {
                const nextBucket = roundToLabelBucket(current);
                if (previous == null || nextBucket !== roundToLabelBucket(previous)) {
                    runOnJS(updateLabelBucket)(nextBucket);
                }
            }
            if (previous == null) {
                fillPct.value = current;
                return;
            }
            if (current === previous) return;
            fillPct.value = animateFill
                ? withSpring(current, INSTRUMENT_SPRINGS.standard)
                : current;
            if (crossedHapticThreshold(previous, current) !== null) {
                runOnJS(fireThresholdFeedback)();
                if (animateFill) {
                    pulseScale.value = withSequence(
                        withTiming(1.06, { duration: INSTRUMENT_DURATIONS.pulse / 2 }),
                        withSpring(1, INSTRUMENT_SPRINGS.snappy),
                    );
                }
            }
        },
        [animateFill, externalSV, fireThresholdFeedback, numericTargetSV, updateLabelBucket],
    );

    // Tone → theme color, resolved on the UI thread inside GaugeRingWithTone when ring tier renders.
    const okColor = theme.colors.text.link;
    const warnColor = theme.colors.state.warning.foreground;
    const dangerColor = theme.colors.state.danger.foreground;
    const toneOverride = props.tone ?? null;

    const pulseStyle = useAnimatedStyle(() => ({
        transform: [{ scale: pulseScale.value }],
    }), [pulseScale]);

    // Tier selection: liquid only at `full` level, non-stale, and where Skia runs.
    const useLiquid = motion.effectsEnabled && !stale && isLiquidFillSupported();

    const accessibilityLabel = stale
        ? t('instrument.contextGauge.staleLabel')
        : t('instrument.contextGauge.usedLabel', { percent: isSharedInput ? labelPct : numericTarget });

    const body = (
        <Animated.View style={pulseStyle}>
            {useLiquid ? (
                <LiquidFill
                    fillPct={fillPct}
                    size={size}
                    isStreaming={isStreaming}
                    okColor={okColor}
                    warnColor={warnColor}
                    dangerColor={dangerColor}
                    trackColor={theme.colors.border.default}
                    testID={props.testID ? `${props.testID}-liquid` : undefined}
                />
            ) : (
                <GaugeRingWithTone
                    fillPct={fillPct}
                    toneOverride={toneOverride}
                    okColor={okColor}
                    warnColor={warnColor}
                    dangerColor={dangerColor}
                    size={size}
                    trackColor={theme.colors.border.default}
                    stale={stale}
                    staleDotColor={theme.colors.text.tertiary}
                    testID={props.testID ? `${props.testID}-ring` : undefined}
                />
            )}
        </Animated.View>
    );

    if (!props.onPress) {
        return (
            <View
                testID={props.testID}
                accessible
                accessibilityRole="image"
                accessibilityLabel={accessibilityLabel}
                style={styles.root}
            >
                {body}
            </View>
        );
    }

    return (
        <GaugePressable
            testID={props.testID}
            accessibilityLabel={accessibilityLabel}
            onPress={props.onPress}
            reducedMotion={!animateFill}
            hitReach={props.hitReach}
        >
            {body}
        </GaugePressable>
    );
});

type GaugePressableProps = Readonly<{
    children: React.ReactNode;
    onPress: () => void;
    accessibilityLabel: string;
    /** The instrument motion cap (`minimal`): opacity-only acknowledgement. */
    reducedMotion: boolean;
    hitReach?: HappierHitReach;
    testID?: string;
}>;

/**
 * The gauge's press response is the shared `usePressFeedback` owner (glyph-sized mark); a 16-20px ring
 * reaches a finger's target through the shared pressable's hit area.
 */
function GaugePressable(props: GaugePressableProps) {
    const feedback = usePressFeedback({ glyph: true, reduced: props.reducedMotion });

    return (
        <HappierPressable
            testID={props.testID}
            accessibilityRole="button"
            accessibilityLabel={props.accessibilityLabel}
            onPress={props.onPress}
            onPressIn={feedback.onPressIn}
            onPressOut={feedback.onPressOut}
            hitReach={props.hitReach}
            style={styles.root}
        >
            <Animated.View style={feedback.animatedStyle}>{props.children}</Animated.View>
        </HappierPressable>
    );
}

const styles = StyleSheet.create(() => ({
    root: {
        alignItems: 'center',
        justifyContent: 'center',
    },
}));
