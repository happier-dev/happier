import * as React from 'react';
import { Canvas, Path as SkiaPath, Skia, type SkPath } from '@shopify/react-native-skia';
import { cancelAnimation, useSharedValue, withTiming, Easing } from 'react-native-reanimated';

import { INSTRUMENT_DURATIONS } from '../motion/motionTokens';
import { useMotionPreferences } from '../motion/useMotionPreferences';
import { LineFade } from './LineFade';

/**
 * Draw-in line for L6 charts (native build). Tier 1 (`full` effects): Skia
 * path-trim — the stroke draws itself in once on mount. Tier 2 (subtle /
 * minimal / unsupported): opacity fade via `LineFade`. Web builds resolve
 * `DrawnLinePath.web.tsx` (fade only; no Skia in the web bundle).
 */

export type DrawnLinePathProps = Readonly<{
    /** SVG path string (e.g. from an existing chart's path builder). */
    path: string;
    width: number;
    height: number;
    color: string;
    strokeWidth?: number;
    /**
     * False → render the finished stroke immediately (no draw-in). Additive,
     * default `true`; consumers with an entrance-once contract pass their
     * played-state guard here so a revisit remount does not replay.
     */
    animateOnMount?: boolean;
    testID?: string;
}>;

const SkiaDrawnLinePath = React.memo(function SkiaDrawnLinePath(props: Readonly<{
    skPath: SkPath;
    width: number;
    height: number;
    color: string;
    strokeWidth: number;
    animateOnMount: boolean;
    testID?: string;
}>) {
    const end = useSharedValue(props.animateOnMount ? 0 : 1);
    React.useEffect(() => {
        if (!props.animateOnMount) return;
        end.value = withTiming(1, {
            duration: INSTRUMENT_DURATIONS.entranceEmphasis,
            easing: Easing.bezier(0.2, 0, 0, 1),
        });
        return () => {
            cancelAnimation(end);
        };
        // Entrance plays at most ONCE per mount by design.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const canvasStyle = React.useMemo(
        () => ({ width: props.width, height: props.height }),
        [props.height, props.width],
    );
    return (
        <Canvas testID={props.testID} style={canvasStyle}>
            <SkiaPath
                path={props.skPath}
                style="stroke"
                strokeWidth={props.strokeWidth}
                strokeCap="round"
                strokeJoin="round"
                color={props.color}
                start={0}
                end={end}
            />
        </Canvas>
    );
});

export const DrawnLinePath = React.memo(function DrawnLinePath(props: DrawnLinePathProps) {
    const motion = useMotionPreferences();
    const animateOnMount = props.animateOnMount ?? true;

    const skPath = React.useMemo(
        () => (motion.effectsEnabled ? Skia?.Path?.MakeFromSVGString?.(props.path) ?? null : null),
        [motion.effectsEnabled, props.path],
    );
    React.useEffect(() => () => { skPath?.dispose?.(); }, [skPath]);

    if (skPath === null) {
        return (
            <LineFade
                path={props.path}
                width={props.width}
                height={props.height}
                color={props.color}
                strokeWidth={props.strokeWidth}
                animateEntrance={motion.level !== 'minimal' && animateOnMount}
                durationMs={motion.entrance.durationMs}
                testID={props.testID}
            />
        );
    }

    return (
        <SkiaDrawnLinePath
            skPath={skPath}
            width={props.width}
            height={props.height}
            color={props.color}
            strokeWidth={props.strokeWidth ?? 1.5}
            animateOnMount={animateOnMount}
            testID={props.testID}
        />
    );
});
