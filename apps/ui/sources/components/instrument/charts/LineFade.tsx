import * as React from 'react';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { Path, Svg } from 'react-native-svg';

import { INSTRUMENT_DURATIONS } from '../motion/motionTokens';

/**
 * Shared non-Skia fallback for `DrawnLinePath`: the same stroked SVG path with
 * a single opacity fade-in on mount (crossfade duration at `minimal`, entrance
 * duration otherwise). Used verbatim on web and as the native tier-2 branch.
 */

export type LineFadeProps = Readonly<{
    path: string;
    width: number;
    height: number;
    color: string;
    strokeWidth?: number;
    /** False = instant appearance (minimal level with animation fully off). */
    animateEntrance: boolean;
    /** Entrance duration; defaults to the kit entrance. */
    durationMs?: number;
    testID?: string;
}>;

const STATIC_VISIBLE_STYLE = Object.freeze({ opacity: 1 });

const ChartInkFadeAnimated = React.memo(function ChartInkFadeAnimated(props: Readonly<{
    children: React.ReactNode; durationMs?: number; testID?: string;
}>) {
    const opacity = useSharedValue(0);

    React.useEffect(() => {
        opacity.value = withTiming(1, {
            duration: props.durationMs ?? INSTRUMENT_DURATIONS.entrance,
        });
        // Entrance plays ONCE per mount by design.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const style = useAnimatedStyle(() => ({ opacity: opacity.value }), [opacity]);

    return (
        <Animated.View testID={props.testID} style={style}>
            {props.children}
        </Animated.View>
    );
});

/** The incumbent single opacity engine, also used around filled chart ink. */
export const ChartInkFade = React.memo(function ChartInkFade(props: Readonly<{
    children: React.ReactNode; animateEntrance: boolean; durationMs?: number; testID?: string;
}>) {
    if (!props.animateEntrance) {
        return (
            <Animated.View testID={props.testID} style={STATIC_VISIBLE_STYLE}>
                {props.children}
            </Animated.View>
        );
    }
    return (
        <ChartInkFadeAnimated durationMs={props.durationMs} testID={props.testID}>
            {props.children}
        </ChartInkFadeAnimated>
    );
});

export const LineFade = React.memo(function LineFade(props: LineFadeProps) {
    return (
        <ChartInkFade animateEntrance={props.animateEntrance} durationMs={props.durationMs} testID={props.testID}>
            <Svg width={props.width} height={props.height} viewBox={`0 0 ${props.width} ${props.height}`}>
                <Path
                    d={props.path}
                    stroke={props.color}
                    strokeWidth={props.strokeWidth ?? 1.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    fill="none"
                />
            </Svg>
        </ChartInkFade>
    );
});
