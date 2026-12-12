import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import {
    beginHomeArrival, cancelHomeArrival, failHomeArrival, finishHomeArrival, homeArrivalPlanetPose, isHomeArrivalSettled,
    presentReadyHome, readHomeArrival, registerWelcomePlanet, retargetHomeArrival, whenHomeArrivalEnds,
} from './homeArrival';

const planet = (cx: number, cy: number, R: number) => ({
    cx, cy, R, rotate: -1.5, light: [0, 0, 1] as const, spin: 0, halo: { top: 1, right: 1, bottom: 1, left: 1 },
}) as never;

describe('the arrival from Welcome', () => {
    const withdraw: Array<() => void> = [];
    beforeEach(() => setReducedMotionPreferenceOverride(false));
    afterEach(() => {
        withdraw.splice(0).forEach(end => end());
        cancelHomeArrival();
        finishHomeArrival();
        setReducedMotionPreferenceOverride(null);
    });

    it('moves once when Home is ready, from the planet on screen to its place, and only then is settled', async () => {
        withdraw.push(registerWelcomePlanet(() => planet(100, 500, 300)));
        beginHomeArrival({ onButton: true });
        const ended = vi.fn();
        void whenHomeArrivalEnds().then(ended);
        withdraw.push(presentReadyHome({ geometry: planet(400, 860, 600), x: 300, y: 40 }));
        const moving = readHomeArrival();
        if (moving.phase !== 'moving' || !moving.planet) throw new Error('Expected the move');
        expect(homeArrivalPlanetPose(moving.planet, 0)).toMatchObject({ cx: 100, cy: 500, R: 300 });
        expect(homeArrivalPlanetPose(moving.planet, 0.72)).toMatchObject({ cx: 700, cy: 900, R: 600 });
        expect(isHomeArrivalSettled()).toBe(false);
        // Home's hero can settle a moment later: the same move ends where it stands now.
        retargetHomeArrival({ geometry: planet(400, 820, 600), x: 300, y: 40 });
        const retargeted = readHomeArrival();
        if (retargeted.phase !== 'moving' || !retargeted.planet) throw new Error('Expected the move');
        expect(homeArrivalPlanetPose(retargeted.planet, 0)).toMatchObject({ cx: 100, cy: 500, R: 300 });
        expect(homeArrivalPlanetPose(retargeted.planet, 0.72)).toMatchObject({ cx: 700, cy: 860, R: 600 });
        // A second report of the same Home starts nothing new.
        withdraw.push(presentReadyHome({ geometry: planet(0, 0, 1), x: 0, y: 0 }));
        expect(readHomeArrival()).toBe(retargeted);
        finishHomeArrival();
        expect(isHomeArrivalSettled()).toBe(true);
        await Promise.resolve();
        expect(ended).toHaveBeenCalledTimes(1);
    });

    it('crosses over without a glide under reduced motion', () => {
        setReducedMotionPreferenceOverride(true);
        withdraw.push(registerWelcomePlanet(() => planet(100, 500, 300)));
        beginHomeArrival({ onButton: true });
        withdraw.push(presentReadyHome({ geometry: planet(400, 860, 600), x: 300, y: 40 }));
        expect(readHomeArrival()).toMatchObject({ phase: 'moving', reduced: true, planet: null });
    });

    it('holds a failure until the person tries again or leaves it', async () => {
        beginHomeArrival({ onButton: true });
        const again = failHomeArrival('Closed');
        const failed = readHomeArrival();
        if (failed.phase !== 'failed') throw new Error('Expected the failure');
        expect(failed.message).toBe('Closed');
        failed.retry();
        expect(await again).toBe(true);
        expect(readHomeArrival()).toMatchObject({ phase: 'waiting', retried: true });
        const left = failHomeArrival(null);
        cancelHomeArrival();
        expect(await left).toBe(false);
        expect(readHomeArrival().phase).toBe('none');
    });
});
