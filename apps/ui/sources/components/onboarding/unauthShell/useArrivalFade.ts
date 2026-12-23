import * as React from 'react';
import { Animated, Easing, Platform } from 'react-native';

import { HOME_ARRIVAL_WORDS_LEAVE, registerWelcomeWordsFade, type HomeArrival } from '@/components/hub/homeArrival';
import { useOpeningBuildGlyphs } from '@/components/ui/motion/stepMotion/StepMotionStage';

const ease = Easing.inOut(Easing.quad);
// The two quadratic halves of the native easing, using Béziers with a linear time axis.
const webKeyframes: Keyframe[] = [
    { opacity: 1, easing: 'cubic-bezier(0.333333, 0, 0.666667, 0.333333)' },
    { opacity: 0.5, easing: 'cubic-bezier(0.333333, 0.666667, 0.666667, 1)' },
    { opacity: 0 },
];

type Fade = Readonly<{ delayMs: number; durationMs: number; holdMs?: number }>;

function startWebArrivalFade(element: unknown, { delayMs, durationMs, holdMs = 0 }: Fade): Animation | undefined {
    if (typeof HTMLElement === 'undefined' || !(element instanceof HTMLElement) || !element.animate) return;
    return element.animate(webKeyframes, { delay: delayMs, duration: durationMs, endDelay: holdMs, fill: 'both' });
}

export const WelcomeArrivalFadeContext = React.createContext(false);

export function useArrivalWordsFade(
    target: React.RefObject<unknown>,
    moving: Extract<HomeArrival, { phase: 'moving' }> | null,
): Animated.Value | number {
    const inWelcomeHost = React.useContext(WelcomeArrivalFadeContext);
    const prepareOnWeb = Platform.OS === 'web' && inWelcomeHost;
    React.useLayoutEffect(() => {
        if (prepareOnWeb) return registerWelcomeWordsFade(() => startWebArrivalFade(target.current, HOME_ARRIVAL_WORDS_LEAVE));
    }, [prepareOnWeb, target]);
    return useArrivalFade(target, !prepareOnWeb && moving && !moving.reduced ? HOME_ARRIVAL_WORDS_LEAVE : null, moving?.epoch);
}

/**
 * A phone's Welcome during the first opening: out of sight while the opening draws its mark, then fading in as the climb
 * starts, the column still under the climb's cover. The web hides each word itself until the climb passes it. `null`
 * without an opening.
 */
export function useOpeningWordsFade(): Animated.Value | null {
    const opening = useOpeningBuildGlyphs();
    const opacity = React.useMemo(() => opening && Platform.OS !== 'web' ? new Animated.Value(0) : null, [opening]);
    React.useLayoutEffect(() => {
        if (!opening || !opacity) return;
        const animation = Animated.timing(opacity, {
            toValue: 1,
            delay: Math.max(0, opening.animation.epoch - performance.now()),
            duration: opening.duration * 500,
            easing: ease,
            useNativeDriver: true,
        });
        animation.start();
        return () => animation.stop();
    }, [opacity, opening]);
    return opacity;
}

/** Fades a part of Welcome out while Home arrives. `null` leaves it visible. */
export function useArrivalFade(
    target: React.RefObject<unknown>,
    fade: Fade | null,
    epoch?: number | null,
    onFinished?: () => void,
): Animated.Value | number {
    const [opacity] = React.useState(() => Platform.OS === 'web' ? null : new Animated.Value(1));
    const delayMs = fade?.delayMs;
    const durationMs = fade?.durationMs;
    const holdMs = fade?.holdMs ?? 0;
    // WAAPI takes its start time from the first rendered frame. Native waits for the move's epoch.
    const ready = opacity === null || epoch !== null;
    React.useLayoutEffect(() => {
        if (!ready || delayMs === undefined || durationMs === undefined) return;
        if (opacity === null) {
            const animation = startWebArrivalFade(target.current, { delayMs, durationMs, holdMs });
            if (!animation) {
                onFinished?.();
                return;
            }
            animation.onfinish = onFinished ?? null;
            return () => {
                animation.onfinish = null;
                animation.cancel();
            };
        }

        const duration = durationMs + holdMs;
        const animation = Animated.timing(opacity, {
            toValue: 0,
            delay: delayMs,
            duration,
            easing: holdMs === 0 ? ease : (progress) => ease(Math.min(1, progress * duration / durationMs)),
            useNativeDriver: true,
        });
        animation.start(({ finished }) => { if (finished) onFinished?.(); });
        return () => {
            animation.stop();
            opacity.setValue(1);
        };
    }, [delayMs, durationMs, holdMs, onFinished, opacity, ready, target]);
    return opacity ?? 1;
}
