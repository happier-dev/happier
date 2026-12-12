import * as React from 'react';
import { Animated, Easing, Platform } from 'react-native';

/** Fades a part of Welcome out while Home arrives. `null` is fully there; the same clock drives web and native. */
export function useArrivalFade(fade: Readonly<{ delayMs: number; durationMs: number }> | null): Animated.Value {
    const [opacity] = React.useState(() => new Animated.Value(1));
    const delayMs = fade?.delayMs;
    const durationMs = fade?.durationMs;
    React.useLayoutEffect(() => {
        if (delayMs === undefined || durationMs === undefined) return;
        const animation = Animated.timing(opacity, {
            toValue: 0, delay: delayMs, duration: durationMs, easing: Easing.inOut(Easing.quad), useNativeDriver: Platform.OS !== 'web',
        });
        animation.start();
        return () => {
            animation.stop();
            opacity.setValue(1);
        };
    }, [delayMs, durationMs, opacity]);
    return opacity;
}
