import { describe, expect, it } from 'vitest';

import {
    PET_COMPANION_CAPSULE_OPACITY_DEFAULT,
    PetCompanionCapsuleOpacitySchema,
    applyPetCompanionCapsuleOpacityToColor,
    normalizePetCompanionCapsuleOpacity,
    petCompanionCapsuleOpacityToPercent,
    resolvePetCompanionCapsuleOpacityFromTrackPosition,
} from './companionCapsuleOpacity';

describe('companionCapsuleOpacity', () => {
    it('defaults to 65% and validates the closed 0–1 range', () => {
        expect(PET_COMPANION_CAPSULE_OPACITY_DEFAULT).toBe(0.65);
        expect(PetCompanionCapsuleOpacitySchema.parse(0)).toBe(0);
        expect(PetCompanionCapsuleOpacitySchema.parse(0.65)).toBe(0.65);
        expect(PetCompanionCapsuleOpacitySchema.parse(1)).toBe(1);
        expect(PetCompanionCapsuleOpacitySchema.parse(-0.1)).toBe(0.65);
        expect(PetCompanionCapsuleOpacitySchema.parse(1.1)).toBe(0.65);
        expect(PetCompanionCapsuleOpacitySchema.parse(Number.NaN)).toBe(0.65);
    });

    it('normalizes values and maps the slider position to 5% steps', () => {
        expect(normalizePetCompanionCapsuleOpacity(0.333)).toBe(0.33);
        expect(normalizePetCompanionCapsuleOpacity(Number.POSITIVE_INFINITY)).toBe(0.65);
        expect(petCompanionCapsuleOpacityToPercent(0.65)).toBe(65);
        expect(resolvePetCompanionCapsuleOpacityFromTrackPosition({ locationX: 0, trackWidth: 200 })).toBe(0);
        expect(resolvePetCompanionCapsuleOpacityFromTrackPosition({ locationX: 200, trackWidth: 200 })).toBe(1);
        expect(resolvePetCompanionCapsuleOpacityFromTrackPosition({ locationX: 100, trackWidth: 200 })).toBe(0.5);
        expect(resolvePetCompanionCapsuleOpacityFromTrackPosition({ locationX: 100, trackWidth: 0 })).toBe(1);
    });

    it('applies opacity to hex, rgb and rgba backgrounds while multiplying existing alpha', () => {
        expect(applyPetCompanionCapsuleOpacityToColor('#FFFFFF', 0.65)).toBe('rgba(255, 255, 255, 0.65)');
        expect(applyPetCompanionCapsuleOpacityToColor('#221C1C', 0)).toBe('rgba(34, 28, 28, 0)');
        expect(applyPetCompanionCapsuleOpacityToColor('rgb(12, 34, 56)', 0.5)).toBe('rgba(12, 34, 56, 0.5)');
        expect(applyPetCompanionCapsuleOpacityToColor('rgba(255, 255, 255, 0.96)', 0.5)).toBe('rgba(255, 255, 255, 0.48)');
        expect(applyPetCompanionCapsuleOpacityToColor('not-a-color', 0.5)).toBe('not-a-color');
    });
});
