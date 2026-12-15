import {
    PET_ANIMATION_STATES_V1,
    type PetAnimationStateV1,
} from '@happier-dev/protocol';
import { z } from 'zod';

export const PET_COMPANION_ANIMATION_SPEED_MIN = 0.25;
export const PET_COMPANION_ANIMATION_SPEED_MAX = 3;
export const PET_COMPANION_ANIMATION_SPEED_DEFAULT = 1;
export const PET_COMPANION_ANIMATION_SPEED_STEP = 0.05;

export type PetCompanionAnimationSpeeds = Readonly<Record<PetAnimationStateV1, number>>;

export const PET_COMPANION_ANIMATION_SPEEDS_DEFAULT: PetCompanionAnimationSpeeds = Object.freeze(
    Object.fromEntries(
        PET_ANIMATION_STATES_V1.map((state) => [state, PET_COMPANION_ANIMATION_SPEED_DEFAULT]),
    ) as Record<PetAnimationStateV1, number>,
);

function isValidAnimationSpeed(value: unknown): value is number {
    return typeof value === 'number'
        && Number.isFinite(value)
        && value >= PET_COMPANION_ANIMATION_SPEED_MIN
        && value <= PET_COMPANION_ANIMATION_SPEED_MAX;
}

export function normalizePetCompanionAnimationSpeed(value: unknown): number {
    if (!isValidAnimationSpeed(value)) return PET_COMPANION_ANIMATION_SPEED_DEFAULT;
    return Number(value.toFixed(2));
}

const PetCompanionAnimationSpeedSchema = z.number()
    .finite()
    .min(PET_COMPANION_ANIMATION_SPEED_MIN)
    .max(PET_COMPANION_ANIMATION_SPEED_MAX)
    .catch(PET_COMPANION_ANIMATION_SPEED_DEFAULT)
    .default(PET_COMPANION_ANIMATION_SPEED_DEFAULT);

export const PetCompanionAnimationSpeedsSchema = z.object({
    idle: PetCompanionAnimationSpeedSchema,
    'running-right': PetCompanionAnimationSpeedSchema,
    'running-left': PetCompanionAnimationSpeedSchema,
    waving: PetCompanionAnimationSpeedSchema,
    jumping: PetCompanionAnimationSpeedSchema,
    failed: PetCompanionAnimationSpeedSchema,
    waiting: PetCompanionAnimationSpeedSchema,
    running: PetCompanionAnimationSpeedSchema,
    review: PetCompanionAnimationSpeedSchema,
}).catch(PET_COMPANION_ANIMATION_SPEEDS_DEFAULT);

export function resolvePetCompanionAnimationSpeed(
    speeds: Partial<Record<string, unknown>> | null | undefined,
    state: PetAnimationStateV1,
): number {
    const value = speeds && Object.hasOwn(speeds, state) ? speeds[state] : undefined;
    return isValidAnimationSpeed(value)
        ? value
        : PET_COMPANION_ANIMATION_SPEED_DEFAULT;
}

export function resolvePetCompanionAnimationSpeedFromTrackPosition(params: Readonly<{
    locationX: number;
    trackWidth: number;
}>): number {
    const trackWidth = Number.isFinite(params.trackWidth) && params.trackWidth > 0
        ? params.trackWidth
        : 1;
    const progress = Math.min(1, Math.max(0, params.locationX / trackWidth));
    const raw = PET_COMPANION_ANIMATION_SPEED_MIN
        + progress * (PET_COMPANION_ANIMATION_SPEED_MAX - PET_COMPANION_ANIMATION_SPEED_MIN);
    const snapped = PET_COMPANION_ANIMATION_SPEED_MIN
        + Math.round((raw - PET_COMPANION_ANIMATION_SPEED_MIN) / PET_COMPANION_ANIMATION_SPEED_STEP)
        * PET_COMPANION_ANIMATION_SPEED_STEP;
    const clamped = Math.min(
        PET_COMPANION_ANIMATION_SPEED_MAX,
        Math.max(PET_COMPANION_ANIMATION_SPEED_MIN, snapped),
    );
    return Number(clamped.toFixed(2));
}

export function formatPetCompanionAnimationSpeed(speed: number): string {
    return `${normalizePetCompanionAnimationSpeed(speed).toFixed(2)}x`;
}
