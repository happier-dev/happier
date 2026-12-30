import * as React from 'react';
import type { LayoutChangeEvent } from 'react-native';
import { Gesture } from 'react-native-gesture-handler';
import { runOnJS, useAnimatedStyle, useSharedValue, withSpring, withTiming, type SharedValue } from 'react-native-reanimated';

import { reanimatedMotionTokens as motionTokens } from '@/components/ui/motion/reanimatedMotionTokens';
import { DRAG_DISMISS_FRACTION, DRAG_VELOCITY_THRESHOLD } from './StorySheetFrame';

/**
 * The front card of a pile: it follows the finger on the UI thread, springs home when it is let go early, and hands a
 * swipe that went far or fast enough to its owner with where the finger left it.
 */
export function useSwipedCard(props: Readonly<{
    enabled?: boolean;
    reducedMotion: boolean;
    /** How far the card leans once it is a full width away. */
    tiltDegrees: number;
    onSwipe: (direction: 'left' | 'right', fromX: number) => void;
}>) {
    const { enabled = true, reducedMotion, tiltDegrees } = props;
    const offset = useSharedValue(0);
    const width = useSharedValue(1);
    const arrive = useSharedValue(reducedMotion ? 1 : 0.96);
    const onSwipeRef = React.useRef(props.onSwipe);
    onSwipeRef.current = props.onSwipe;
    const triggerSwipe = React.useCallback((direction: 'left' | 'right', fromX: number) => {
        onSwipeRef.current(direction, fromX);
    }, []);

    React.useEffect(() => {
        arrive.value = withTiming(1, { duration: motionTokens.durationMs.base, easing: motionTokens.easing.standard });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        width.value = Math.max(1, event.nativeEvent.layout.width);
    }, [width]);

    const gesture = React.useMemo(() => Gesture.Pan()
        .enabled(enabled)
        .activeOffsetX([-10, 10])
        .failOffsetY([-12, 12])
        .onUpdate((event) => {
            'worklet';
            offset.value = event.translationX;
        })
        .onEnd((event) => {
            'worklet';
            const fast = Math.abs(event.velocityX) > DRAG_VELOCITY_THRESHOLD;
            const far = Math.abs(event.translationX) > width.value * DRAG_DISMISS_FRACTION;
            if (fast || far) {
                const right = fast ? event.velocityX > 0 : event.translationX > 0;
                runOnJS(triggerSwipe)(right ? 'right' : 'left', event.translationX);
                return;
            }
            // Let go short of the threshold, the card springs home carrying the finger's speed.
            offset.value = reducedMotion
                ? withTiming(0, { duration: motionTokens.durationMs.fast })
                : withSpring(0, { ...motionTokens.spring.travel, velocity: event.velocityX });
        }), [enabled, offset, reducedMotion, triggerSwipe, width]);

    const style = useAnimatedStyle(() => ({
        transform: [
            { translateX: offset.value },
            { rotate: `${reducedMotion ? 0 : (offset.value / width.value) * tiltDegrees}deg` },
            { scale: arrive.value },
        ],
    }), [arrive, offset, reducedMotion, tiltDegrees, width]);

    return { gesture, style, onLayout, offset, width };
}

/** Where a decided card goes: pixels from its place, how far it leans on the way, and how small it gets. */
export type CardExit = Readonly<{ x: number; y: number; tiltDegrees: number; scale?: number }>;

/** A decided card moving away from where the finger left it; under reduced motion it only fades. */
export function useCardExit(props: Readonly<{ exit: CardExit | null; from: SharedValue<number> | number; reducedMotion: boolean; onGone?: () => void }>) {
    const { exit, from, reducedMotion } = props;
    const start = typeof from === 'number' ? from : 0;
    const x = useSharedValue(start);
    const y = useSharedValue(0);
    const tilt = useSharedValue(0);
    const scale = useSharedValue(1);
    const opacity = useSharedValue(1);
    const onGoneRef = React.useRef(props.onGone);
    onGoneRef.current = props.onGone;
    const gone = React.useCallback(() => onGoneRef.current?.(), []);

    React.useEffect(() => {
        if (!exit) return;
        const timing = { duration: motionTokens.durationMs.slow, easing: motionTokens.easing.standard };
        const settled = (finished?: boolean) => {
            'worklet';
            if (finished) runOnJS(gone)();
        };
        opacity.value = withTiming(0, reducedMotion ? { duration: motionTokens.durationMs.fast } : timing, settled);
        if (reducedMotion) return;
        x.value = typeof from === 'number' ? from : from.value;
        x.value = withTiming(exit.x, timing);
        y.value = withTiming(exit.y, timing);
        tilt.value = withTiming(exit.tiltDegrees, timing);
        if (exit.scale !== undefined) scale.value = withTiming(exit.scale, timing);
        // One exit per card: a card that leaves does not come back.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [exit]);

    return useAnimatedStyle(() => ({
        opacity: opacity.value,
        transform: [{ translateX: x.value }, { translateY: y.value }, { rotate: `${tilt.value}deg` }, { scale: scale.value }],
    }), [opacity, scale, tilt, x, y]);
}
