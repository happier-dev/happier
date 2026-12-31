import * as React from 'react';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import Animated, { Easing, runOnJS, useAnimatedStyle, useSharedValue, withSequence, withTiming } from 'react-native-reanimated';

import type { FlightRect } from '@/components/ui/motion/rectFlight';

/** Lab `unfold`: a fifth of the way it lifts off the screen, the rest it travels to its place. */
const LIFT_MS = 144;
const TRAVEL_MS = 576;
const LIFT = { x: -6, y: -10, scale: 1.04 } as const;
const RADIUS = 9;

/**
 * The part of the app that was just found, on its way from the live screen into its group. It is drawn where it lands and
 * only moved, so nothing on the page is laid out again; its shadow stands still under it and comes and goes.
 */
export function AppMapLift(props: Readonly<{ from: FlightRect; to: FlightRect; onLanded: () => void; children: React.ReactNode }>) {
    const { from, onLanded, to } = props;
    const { theme } = useUnistyles();
    const clock = useSharedValue(0);
    const landed = React.useRef(onLanded);
    React.useEffect(() => { landed.current = onLanded; });
    const land = React.useCallback(() => landed.current(), []);
    React.useEffect(() => {
        clock.value = withSequence(withTiming(1, { duration: LIFT_MS, easing: Easing.out(Easing.quad) }),
            withTiming(2, { duration: TRAVEL_MS, easing: Easing.bezier(0.4, 0.1, 0.15, 1) }, finished => {
                'worklet';
                if (finished) runOnJS(land)();
            }));
    }, [clock, land]);
    const dx = from.x - to.x;
    const dy = from.y - to.y;
    const scale = from.w / to.w;
    const part = useAnimatedStyle(() => {
        const lift = Math.min(1, clock.value);
        const way = Math.max(0, clock.value - 1);
        const lifted = scale * (1 + (LIFT.scale - 1) * lift);
        return { transform: [
            { translateX: (dx + LIFT.x * lift) * (1 - way) },
            { translateY: (dy + LIFT.y * lift) * (1 - way) },
            { scale: lifted + (1 - lifted) * way },
        ] };
    }, [clock, dx, dy, scale]);
    const shadow = useAnimatedStyle(() => ({ opacity: clock.value <= 1 ? clock.value : 2 - clock.value }), [clock]);
    return <Animated.View testID="app-map:lift" aria-hidden style={[{ position: 'absolute', left: to.x, top: to.y, width: to.w, height: to.h,
        transformOrigin: 'left top', zIndex: 9, pointerEvents: 'none' }, part]}>
        <Animated.View style={[StyleSheet.absoluteFill, { borderRadius: RADIUS, boxShadow: theme.colors.shadowLevels[4].boxShadow }, shadow]} />
        {props.children}
    </Animated.View>;
}
