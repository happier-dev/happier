import { describe, expect, it } from 'vitest';
import { PET_ANIMATION_STATES_V1 } from '@happier-dev/protocol';

import { normalizePetCompanionSizeScale } from './companionSizeScale';
import {
    LEGACY_S0_PET_WIDTH_DEFAULT_PX,
    LEGACY_S0_PET_WIDTH_MAX_PX,
    LEGACY_S0_PET_WIDTH_MIN_PX,
    buildLegacySourcePetLocalSettingsPatch,
    mapLegacyAnimationSpeeds,
    mapLegacyThemePreference,
    resolveLegacyPetWidthPxToCompanionSizeScale,
    resolveLegacyPetWidthPxToCompanionSizeScalePercent,
} from './legacySourcePetPreferences';

describe('legacySourcePetPreferences', () => {
    it('converts SourcePet pixel widths to snapped Happier companion scales without sudden extreme jumps', () => {
        expect(resolveLegacyPetWidthPxToCompanionSizeScale(92)).toBe(1);
        expect(resolveLegacyPetWidthPxToCompanionSizeScale(LEGACY_S0_PET_WIDTH_DEFAULT_PX)).toBe(1.2);
        expect(resolveLegacyPetWidthPxToCompanionSizeScalePercent(LEGACY_S0_PET_WIDTH_DEFAULT_PX)).toBe(120);
        expect(resolveLegacyPetWidthPxToCompanionSizeScale(LEGACY_S0_PET_WIDTH_MIN_PX)).toBe(0.85);
        expect(resolveLegacyPetWidthPxToCompanionSizeScale(LEGACY_S0_PET_WIDTH_MAX_PX)).toBe(1.5);
        expect(resolveLegacyPetWidthPxToCompanionSizeScale(9999)).toBe(1.5);
        expect(resolveLegacyPetWidthPxToCompanionSizeScale(-5)).toBe(0.85);
        expect(resolveLegacyPetWidthPxToCompanionSizeScale('112')).toBe(
            normalizePetCompanionSizeScale(LEGACY_S0_PET_WIDTH_DEFAULT_PX / 92),
        );
        expect(resolveLegacyPetWidthPxToCompanionSizeScale(Number.NaN)).toBe(1.2);
    });

    it('maps all SourcePet animation speed keys including completed to Happier review', () => {
        const mapped = mapLegacyAnimationSpeeds({
            idle: 0.5,
            'running-right': 2,
            'running-left': 0.75,
            waving: 1.25,
            jumping: 3,
            failed: 0.25,
            waiting: 1.5,
            running: 2.5,
            completed: 0.4,
            unknown: 9,
        });
        expect(Object.keys(mapped)).toEqual([...PET_ANIMATION_STATES_V1]);
        expect(mapped).toEqual({
            idle: 0.5,
            'running-right': 2,
            'running-left': 0.75,
            waving: 1.25,
            jumping: 3,
            failed: 0.25,
            waiting: 1.5,
            running: 2.5,
            review: 0.4,
        });
        expect(mapLegacyAnimationSpeeds({ completed: '2', idle: 9, jumping: 2 })).toMatchObject({
            idle: 1,
            jumping: 2,
            review: 1,
        });
    });

    it('maps legacy theme names into Happier theme preferences', () => {
        expect(mapLegacyThemePreference('light')).toBe('light');
        expect(mapLegacyThemePreference('dark')).toBe('dark');
        expect(mapLegacyThemePreference('system')).toBe('adaptive');
        expect(mapLegacyThemePreference('other')).toBeNull();
    });

    it('builds an opt-in local settings patch only for valid legacy preference fields', () => {
        expect(buildLegacySourcePetLocalSettingsPatch({
            width: 140,
            capsuleOpacity: 0.4,
            theme: 'dark',
            animationSpeeds: { idle: 2, completed: 0.5 },
            petDirectory: '/legacy/pet',
        })).toEqual({
            petsCompanionSizeScale: 1.5,
            desktopPetOverlayCapsuleOpacity: 0.4,
            themePreference: 'dark',
            petsAnimationSpeeds: expect.objectContaining({
                idle: 2,
                review: 0.5,
                running: 1,
            }),
        });
        expect(buildLegacySourcePetLocalSettingsPatch({
            width: 'bad',
            capsuleOpacity: 2,
            theme: 'neon',
            animationSpeeds: [],
        })).toEqual({});
        expect(buildLegacySourcePetLocalSettingsPatch(null)).toEqual({});
    });
});
