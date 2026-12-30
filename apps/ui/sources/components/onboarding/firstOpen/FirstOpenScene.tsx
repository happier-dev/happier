import { useMemo } from 'react';
import { StyleSheet, useWindowDimensions } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { GlyphRect } from '@happier-dev/brand/glyph-scene';
import type { WelcomePlanetState } from '@happier-dev/brand/planet-placement';

import { GlyphSurface, type GlyphSurfaceReadiness } from '@/components/atmosphere/glyph/GlyphSurface';
import { loadingMarkInk } from '@/components/atmosphere/moments/planetMomentTimeline';
import type { GlyphSurfaceWarmup } from '@/components/atmosphere/glyph/glyphSurfaceTypes';
import { FIRST_RUN_WORKFLOW_LAYER } from '@/components/ui/motion/stepMotion/StepMotionLayer';
import { playBuild, skipStepMotion, useOpeningBuildGlyphs } from '@/components/ui/motion/stepMotion/StepMotionStage';

import { createOpeningPlanet, createOpeningTimeline, openingClimbSeconds, openingSceneSeconds, type OpeningContinuation } from './openingTimeline';

const heldFrame = { kind: 'elapsed', durationS: 0, paused: true } as const;

export type FirstOpenPlacement = Readonly<{
    overlayFrame: GlyphRect;
    windowRect: GlyphRect;
    cursor: readonly [number, number] | null;
}>;

export function FirstOpenScene(props: Readonly<{
    epoch: number | null;
    holding?: boolean;
    warmup?: GlyphSurfaceWarmup;
    placement?: FirstOpenPlacement;
    destinationPose?: WelcomePlanetState;
    /** The destination's highest place for the planet's upper edge, inside its window. */
    minLimb?: number;
    /** A slow boot's launch curtain mark, which the opening carries on (`takeLaunchCurtainMark`). */
    continueFrom?: OpeningContinuation;
    onReady: (status: GlyphSurfaceReadiness) => void;
}>) {
    const viewport = useWindowDimensions();
    const { width, height } = props.placement?.overlayFrame ?? viewport;
    const { theme } = useUnistyles();
    const appearance = theme.dark ? 'dark' : 'light';
    const ink = loadingMarkInk(theme);
    const { continueFrom } = props;
    const opening = useMemo(() => createOpeningTimeline({
        width, height, theme: appearance, ink, continueFrom,
        windowRect: props.placement?.windowRect,
        minLimb: props.minLimb,
        cursor: props.placement?.cursor ? { x: props.placement.cursor[0], y: props.placement.cursor[1] } : undefined,
        // In-app, the Welcome draws the planet beneath its own text (`createOpeningPlanet`).
        planet: props.placement !== undefined,
        destinationPose: props.destinationPose,
    }), [width, height, appearance, ink, continueFrom, props.placement, props.destinationPose, props.minLimb]);
    const build = useOpeningBuildGlyphs();
    const { epoch, holding } = props;
    const buildStartS = build && epoch !== null ? (build.animation.epoch - epoch) / 1000 : 0;
    const scene = useMemo(() => {
        if (!build) return opening;
        return (seconds: number, readiness?: GlyphSurfaceReadiness) => {
            const sky = opening(seconds);
            if (seconds < buildStartS) return sky;
            const reveal = typeof build.scene === 'function' ? build.scene(seconds - buildStartS, readiness) : build.scene;
            return [...sky, ...reveal];
        };
    }, [build, buildStartS, opening]);
    const motion = useMemo(() => holding ? heldFrame : epoch === null ? null : ({
        kind: 'transition' as const, epoch,
        durationS: build ? buildStartS + build.duration : openingSceneSeconds,
        onSettled: build?.finish,
    }), [build, buildStartS, epoch, holding]);
    return <GlyphSurface width={width} height={height} scene={scene} motion={motion} onReady={props.onReady}
        warmWhenHidden warmup={props.warmup} style={StyleSheet.absoluteFill} testID="first-open.scene" />;
}

export function buildFirstOpenDestination(epoch: number, options?: Readonly<{ interactive: boolean }>) {
    return playBuild({
        layer: FIRST_RUN_WORKFLOW_LAYER, choreography: 'opening', epoch,
        leadSeconds: openingClimbSeconds, interactive: options?.interactive,
    });
}

export function skipFirstOpenDestination(options?: Readonly<{ focusDestination: boolean }>): void {
    skipStepMotion(options?.focusDestination ? FIRST_RUN_WORKFLOW_LAYER : undefined);
}

export { createOpeningPlanet, openingSceneSeconds };
