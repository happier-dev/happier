import { createContext, useContext, useLayoutEffect, useRef } from 'react';
import type { LayoutChangeEvent } from 'react-native';

import type { GlyphLayer } from '@happier-dev/brand/glyph-scene';
import type { WelcomePlanetState } from '@happier-dev/brand/planet-placement';

import type { GlyphSurfaceReadiness } from '@/components/atmosphere/glyph/glyphSurfaceTypes';

import type { WelcomeEntryViewModel } from '@/components/onboarding/preAuth/WelcomeEntryView';

/**
 * The first layout of the destination workflow, whose child has already committed its model, with the pose its planet
 * takes there and the highest place for that planet's upper edge.
 */
export const FirstOpenContentLayout = createContext<((event: LayoutChangeEvent, destinationPose?: WelcomePlanetState, minLimb?: number) => void) | null>(null);

export function useFirstOpenContentLayout() {
    return useContext(FirstOpenContentLayout);
}

/** The opening host supplies this channel only while it has a replica to update. */
export const FirstOpenWelcomeModelContext = createContext<((model: WelcomeEntryViewModel) => void) | null>(null);

/** Shared phase for the real Welcome and the replica during the native hand-off. */
export const FirstOpenWelcomeEpoch = createContext<number | null>(null);

/**
 * Present while the opening paints this window. The desktop replica draws no planet of its own. In-app, the Welcome's
 * surface draws the opening's planet beneath its text on the opening's clock and reports its first paint, so the
 * scene above (mark, digits, band) hands off only to a painted planet.
 */
export type FirstOpenWelcomePaint = Readonly<{
    onPainted?: (status: GlyphSurfaceReadiness) => void;
    /** A planet that will report its paint is on screen; returns its release. The opening waits for no other destination. */
    mountPlanet?: () => () => void;
    planet?: Readonly<{
        create: (frame: Readonly<{ width: number; height: number; minLimb?: number }>, destinationPose: WelcomePlanetState) => (seconds: number) => GlyphLayer | null;
        durationS: number;
    }>;
}>;
export const FirstOpenOwnsWelcomePaint = createContext<FirstOpenWelcomePaint | null>(null);

/** For a Welcome page behind a question: the question's sheet draws the one planet, so the page draws none. */
export const WELCOME_WITHOUT_PLANET: FirstOpenWelcomePaint = {};

/** The opening's paint channel for the surface that draws the Welcome planet, which the opening waits for while mounted. */
export function useFirstOpenWelcomePlanet(): FirstOpenWelcomePaint | null {
    const paint = useContext(FirstOpenOwnsWelcomePaint);
    const mountPlanet = paint?.mountPlanet;
    useLayoutEffect(() => mountPlanet?.(), [mountPlanet]);
    return paint;
}

export function usePublishFirstOpenWelcomeModel(model: WelcomeEntryViewModel | null): void {
    const publish = useContext(FirstOpenWelcomeModelContext);
    const previous = useRef<{ publish: typeof publish; serialized: string } | null>(null);

    useLayoutEffect(() => {
        if (!publish || !model) {
            previous.current = null;
            return;
        }
        const serialized = JSON.stringify(model);
        if (previous.current?.publish === publish && previous.current.serialized === serialized) return;
        previous.current = { publish, serialized };
        publish(model);
    }, [model, publish]);
}
