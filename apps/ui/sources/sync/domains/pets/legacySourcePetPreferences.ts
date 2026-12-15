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

export const LEGACY_S0_WINDOW_SIZE_PX = Object.freeze({ width: 300, height: 340 });
const HAPPIER_OVERLAY_PADDING_PX = 12;
const OFFSET_LIMIT_PX = 4096;

export type LegacyOverlayWorkArea = Readonly<{ x: number; y: number; width: number; height: number }>;

/**
 * Convert a SourcePet saved window origin into a deterministic Happier
 * bottom-right anchor offset relative to the nearest work area. The original
 * window geometry is 300x340; the incoming Happier window size keeps the
 * migrated pet's top-left corner as close as the available bounds allow.
 */
export function mapLegacyOverlayPosition(input: Readonly<{
    x: unknown;
    y: unknown;
    workArea: LegacyOverlayWorkArea;
    windowSize?: Readonly<{ width: number; height: number }>;
}>): Readonly<{ anchor: 'bottomRight'; offset: { x: number; y: number } }> | null {
    const x = typeof input.x === 'number' && Number.isFinite(input.x) ? input.x : null;
    const y = typeof input.y === 'number' && Number.isFinite(input.y) ? input.y : null;
    if (x === null || y === null) return null;
    const area = input.workArea;
    if (![area.x, area.y, area.width, area.height].every((value) => typeof value === 'number' && Number.isFinite(value))
        || area.width <= 0 || area.height <= 0) {
        return null;
    }
    const windowWidth = input.windowSize && Number.isFinite(input.windowSize.width) && input.windowSize.width > 0
        ? input.windowSize.width
        : LEGACY_S0_WINDOW_SIZE_PX.width;
    const windowHeight = input.windowSize && Number.isFinite(input.windowSize.height) && input.windowSize.height > 0
        ? input.windowSize.height
        : LEGACY_S0_WINDOW_SIZE_PX.height;
    const baseX = area.x + area.width - windowWidth - HAPPIER_OVERLAY_PADDING_PX;
    const baseY = area.y + area.height - windowHeight - HAPPIER_OVERLAY_PADDING_PX;
    const clampOffset = (value: number): number => Math.round(Math.max(-OFFSET_LIMIT_PX, Math.min(OFFSET_LIMIT_PX, value)));
    return {
        anchor: 'bottomRight',
        offset: {
            x: clampOffset(x - baseX),
            y: clampOffset(y - baseY),
        },
    };
}

export type LegacySourcePetLocalSettingsPatch = Readonly<{
    petsCompanionSizeScale?: number;
    desktopPetOverlayCapsuleOpacity?: number;
    petsAnimationSpeeds?: PetCompanionAnimationSpeeds;
    themePreference?: 'light' | 'dark' | 'adaptive';
    desktopPetOverlayAnchor?: 'bottomRight';
    desktopPetOverlayOffset?: { x: number; y: number };
}>;

/**
 * Translate SourcePet preference fields into Happier device-local settings.
 * Missing or malformed fields are omitted so Happier defaults stay in charge.
 */
export function buildLegacySourcePetLocalSettingsPatch(
    input: unknown,
    options?: Readonly<{ workArea?: LegacyOverlayWorkArea; windowSize?: Readonly<{ width: number; height: number }> }>,
): LegacySourcePetLocalSettingsPatch {
    const source = input && typeof input === 'object' && !Array.isArray(input)
        ? input as Record<string, unknown>
        : {};
    const patch: {
        petsCompanionSizeScale?: number;
        desktopPetOverlayCapsuleOpacity?: number;
        petsAnimationSpeeds?: PetCompanionAnimationSpeeds;
        themePreference?: 'light' | 'dark' | 'adaptive';
        desktopPetOverlayAnchor?: 'bottomRight';
        desktopPetOverlayOffset?: { x: number; y: number };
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
    if (options?.workArea) {
        const position = mapLegacyOverlayPosition({
            x: source.x,
            y: source.y,
            workArea: options.workArea,
            ...(options.windowSize ? { windowSize: options.windowSize } : {}),
        });
        if (position) {
            patch.desktopPetOverlayAnchor = position.anchor;
            patch.desktopPetOverlayOffset = position.offset;
        }
    }
    return patch;
}

export const LEGACY_PET_COMPANION_SCALE_LIMITS = Object.freeze({
    min: PET_COMPANION_SIZE_SCALE_MIN,
    max: PET_COMPANION_SIZE_SCALE_MAX,
    capsuleOpacityDefault: PET_COMPANION_CAPSULE_OPACITY_DEFAULT,
    animationStates: PET_ANIMATION_STATES_V1,
});
