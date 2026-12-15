import { describe, expect, it } from 'vitest';
import { PET_ANIMATION_STATES_V1 } from '@happier-dev/protocol';

import {
    PET_COMPANION_ANIMATION_SPEEDS_DEFAULT,
    PetCompanionAnimationSpeedsSchema,
    formatPetCompanionAnimationSpeed,
    normalizePetCompanionAnimationSpeed,
    resolvePetCompanionAnimationSpeed,
    resolvePetCompanionAnimationSpeedFromTrackPosition,
} from './companionAnimationSpeeds';

describe('companionAnimationSpeeds', () => {
    it('defaults every atlas animation state to 1x', () => {
        expect(Object.keys(PET_COMPANION_ANIMATION_SPEEDS_DEFAULT)).toEqual([...PET_ANIMATION_STATES_V1]);
        for (const state of PET_ANIMATION_STATES_V1) {
            expect(PET_COMPANION_ANIMATION_SPEEDS_DEFAULT[state]).toBe(1);
        }
    });

    it('fills omitted states and recovers malformed values without discarding valid states', () => {
        const parsed = PetCompanionAnimationSpeedsSchema.parse({
            idle: 0.25,
            jumping: 3,
            running: Number.NaN,
            waiting: 9,
        });

        expect(parsed.idle).toBe(0.25);
        expect(parsed.jumping).toBe(3);
        expect(parsed.running).toBe(1);
        expect(parsed.waiting).toBe(1);
        expect(parsed.waving).toBe(1);
    });

    it('ignores invalid values when resolving a state speed', () => {
        expect(resolvePetCompanionAnimationSpeed({ jumping: 2.5 }, 'jumping')).toBe(2.5);
        expect(resolvePetCompanionAnimationSpeed({ jumping: 2.5 }, 'idle')).toBe(1);
        expect(resolvePetCompanionAnimationSpeed({ jumping: 0.1 }, 'jumping')).toBe(1);
        expect(resolvePetCompanionAnimationSpeed({ jumping: Infinity }, 'jumping')).toBe(1);
        expect(resolvePetCompanionAnimationSpeed({ jumping: '2' }, 'jumping')).toBe(1);
    });

    it('maps slider track positions to snapped 0.25–3x speeds', () => {
        expect(resolvePetCompanionAnimationSpeedFromTrackPosition({ locationX: 0, trackWidth: 200 })).toBe(0.25);
        expect(resolvePetCompanionAnimationSpeedFromTrackPosition({ locationX: 200, trackWidth: 200 })).toBe(3);
        expect(resolvePetCompanionAnimationSpeedFromTrackPosition({ locationX: 100, trackWidth: 0 })).toBe(3);
        expect(resolvePetCompanionAnimationSpeedFromTrackPosition({ locationX: 100, trackWidth: 200 })).toBe(1.65);
    });

    it('formats and normalizes finite speeds', () => {
        expect(normalizePetCompanionAnimationSpeed(1.234)).toBe(1.23);
        expect(normalizePetCompanionAnimationSpeed(Number.NaN)).toBe(1);
        expect(formatPetCompanionAnimationSpeed(2)).toBe('2.00x');
        expect(formatPetCompanionAnimationSpeed(0.25)).toBe('0.25x');
    });
});
