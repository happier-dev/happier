import { PET_ANIMATION_STATES_V1, type PetAnimationStateV1 } from '@happier-dev/protocol';

import { PET_COMPANION_OVERLAY_SPRITE_WIDTH } from '@/components/pets/render/petCompanionDisplayMetrics';

import {
    normalizePetCompanionSizeScale,
    PET_COMPANION_SIZE_SCALE_MAX,
    PET_COMPANION_SIZE_SCALE_MIN,
} from './companionSizeScale';
import {
    normalizePetCompanionAnimationSpeed,
    PET_COMPANION_ANIMATION_SPEED_MAX,
    PET_COMPANION_ANIMATION_SPEED_MIN,
    PET_COMPANION_ANIMATION_SPEEDS_DEFAULT,
    type PetCompanionAnimationSpeeds,
} from './companionAnimationSpeeds';
import {
    normalizePetCompanionCapsuleOpacity,
    PET_COMPANION_CAPSULE_OPACITY_DEFAULT,
} from './companionCapsuleOpacity';

export const LEGACY_S0_PET_WIDTH_MIN_PX = 80;
export const LEGACY_S0_PET_WIDTH_MAX_PX = 224;
export const LEGACY_S0_PET_WIDTH_DEFAULT_PX = 112;
export const LEGACY_S0_PET_WIDTH_BASE_PX = PET_COMPANION_OVERLAY_SPRITE_WIDTH;

/** Convert a SourcePet pixel width into the nearest 5% Happier companion size scale. */
export function resolveLegacyPetWidthPxToCompanionSizeScale(widthPx: unknown): number {
    if (typeof widthPx !== 'number' || !Number.isFinite(widthPx)) {
        return normalizePetCompanionSizeScale(LEGACY_S0_PET_WIDTH_DEFAULT_PX / LEGACY_S0_PET_WIDTH_BASE_PX);
    }
    const clamped = Math.min(LEGACY_S0_PET_WIDTH_MAX_PX, Math.max(LEGACY_S0_PET_WIDTH_MIN_PX, widthPx));
    return normalizePetCompanionSizeScale(clamped / LEGACY_S0_PET_WIDTH_BASE_PX);
}

export function resolveLegacyPetWidthPxToCompanionSizeScalePercent(widthPx: unknown): number {
    return Math.round(resolveLegacyPetWidthPxToCompanionSizeScale(widthPx) * 100);
}

const LEGACY_ANIMATION_KEY_TO_STATE: Readonly<Record<string, PetAnimationStateV1>> = {
    idle: 'idle',
    'running-right': 'running-right',
    'running-left': 'running-left',
    waving: 'waving',
    jumping: 'jumping',
    failed: 'failed',
    waiting: 'waiting',
    running: 'running',
    completed: 'review',
    review: 'review',
};

export function mapLegacyAnimationSpeeds(input: unknown): PetCompanionAnimationSpeeds {
    const raw = input && typeof input === 'object' && !Array.isArray(input)
        ? input as Record<string, unknown>
        : {};
    const result: Record<PetAnimationStateV1, number> = { ...PET_COMPANION_ANIMATION_SPEEDS_DEFAULT };
    for (const [key, value] of Object.entries(raw)) {
        const state = LEGACY_ANIMATION_KEY_TO_STATE[key];
        if (!state || typeof value !== 'number' || !Number.isFinite(value)) continue;
        if (value < PET_COMPANION_ANIMATION_SPEED_MIN || value > PET_COMPANION_ANIMATION_SPEED_MAX) continue;
        result[state] = normalizePetCompanionAnimationSpeed(value);
    }
    return result;
}

export type LegacyCompatTheme = 'light' | 'dark' | 'system';

export function mapLegacyThemePreference(input: unknown): 'light' | 'dark' | 'adaptive' | null {
    if (input === 'light') return 'light';
    if (input === 'dark') return 'dark';
    if (input === 'system') return 'adaptive';
    return null;
}

export type LegacySourcePetLocalSettingsPatch = Readonly<{
    petsCompanionSizeScale?: number;
    desktopPetOverlayCapsuleOpacity?: number;
    petsAnimationSpeeds?: PetCompanionAnimationSpeeds;
    themePreference?: 'light' | 'dark' | 'adaptive';
}>;

/**
 * Translate SourcePet preference fields into Happier device-local settings.
 * Missing or malformed fields are omitted so Happier defaults stay in charge.
 */
export function buildLegacySourcePetLocalSettingsPatch(input: unknown): LegacySourcePetLocalSettingsPatch {
    const source = input && typeof input === 'object' && !Array.isArray(input)
        ? input as Record<string, unknown>
        : {};
    const patch: {
        petsCompanionSizeScale?: number;
        desktopPetOverlayCapsuleOpacity?: number;
        petsAnimationSpeeds?: PetCompanionAnimationSpeeds;
        themePreference?: 'light' | 'dark' | 'adaptive';
    } = {};
    if (typeof source.width === 'number' && Number.isFinite(source.width)) {
        patch.petsCompanionSizeScale = resolveLegacyPetWidthPxToCompanionSizeScale(source.width);
    }
    if (typeof source.capsuleOpacity === 'number' && Number.isFinite(source.capsuleOpacity)) {
        if (source.capsuleOpacity >= 0 && source.capsuleOpacity <= 1) {
            patch.desktopPetOverlayCapsuleOpacity = normalizePetCompanionCapsuleOpacity(source.capsuleOpacity);
        }
    }
    if (source.animationSpeeds && typeof source.animationSpeeds === 'object' && !Array.isArray(source.animationSpeeds)) {
        patch.petsAnimationSpeeds = mapLegacyAnimationSpeeds(source.animationSpeeds);
    }
    const themePreference = mapLegacyThemePreference(source.theme);
    if (themePreference) patch.themePreference = themePreference;
    return patch;
}

export const LEGACY_PET_COMPANION_SCALE_LIMITS = Object.freeze({
    min: PET_COMPANION_SIZE_SCALE_MIN,
    max: PET_COMPANION_SIZE_SCALE_MAX,
    capsuleOpacityDefault: PET_COMPANION_CAPSULE_OPACITY_DEFAULT,
    animationStates: PET_ANIMATION_STATES_V1,
});
