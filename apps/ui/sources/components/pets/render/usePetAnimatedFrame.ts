import * as React from 'react';

import type { PetAnimationStateV1 } from '@happier-dev/protocol';

import {
    PET_ANIMATION_TICK_MS,
} from '@/components/pets/animation/petAnimationPlaybackConfig';
import {
    resolvePetAnimationTimeline,
    type ResolvedPetAnimationFrame,
} from '@/components/pets/animation/resolvePetAnimationTimeline';
import { resolvePetCompanionAnimationSpeed } from '@/sync/domains/pets/companionAnimationSpeeds';

function readNowMs(): number {
    return Date.now();
}

export function usePetAnimatedFrame(params: {
    state: PetAnimationStateV1;
    reducedMotion: boolean;
    active?: boolean;
    animationSpeeds?: Readonly<Record<string, unknown>>;
}): ResolvedPetAnimationFrame {
    const active = params.active !== false;
    const stateSpeed = resolvePetCompanionAnimationSpeed(params.animationSpeeds, params.state);
    const resolvedSpeeds = React.useMemo(
        () => ({ [params.state]: stateSpeed }),
        [params.state, stateSpeed],
    );
    const stateStartedAtMsRef = React.useRef(readNowMs());
    const [nowMs, setNowMs] = React.useState(() => stateStartedAtMsRef.current);

    React.useEffect(() => {
        const now = readNowMs();
        stateStartedAtMsRef.current = now;
        setNowMs(now);
    }, [active, resolvedSpeeds, params.state, params.reducedMotion]);

    React.useEffect(() => {
        if (!active || params.reducedMotion) return undefined;

        const interval = setInterval(() => {
            setNowMs(readNowMs());
        }, PET_ANIMATION_TICK_MS);

        return () => clearInterval(interval);
    }, [active, resolvedSpeeds, params.reducedMotion, params.state]);

    return React.useMemo(() => resolvePetAnimationTimeline({
        state: params.state,
        elapsedMs: nowMs - stateStartedAtMsRef.current,
        reducedMotion: params.reducedMotion,
        animationSpeeds: resolvedSpeeds,
    }), [nowMs, params.reducedMotion, params.state, resolvedSpeeds]);
}
