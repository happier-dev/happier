import { z } from 'zod';

export const PET_COMPANION_CAPSULE_OPACITY_DEFAULT = 0.65;
export const PET_COMPANION_CAPSULE_OPACITY_MIN = 0;
export const PET_COMPANION_CAPSULE_OPACITY_MAX = 1;
export const PET_COMPANION_CAPSULE_OPACITY_STEP = 0.05;

export const PetCompanionCapsuleOpacitySchema = z.number()
    .finite()
    .min(PET_COMPANION_CAPSULE_OPACITY_MIN)
    .max(PET_COMPANION_CAPSULE_OPACITY_MAX)
    .catch(PET_COMPANION_CAPSULE_OPACITY_DEFAULT);

export function normalizePetCompanionCapsuleOpacity(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return PET_COMPANION_CAPSULE_OPACITY_DEFAULT;
    }
    const clamped = Math.min(
        PET_COMPANION_CAPSULE_OPACITY_MAX,
        Math.max(PET_COMPANION_CAPSULE_OPACITY_MIN, value),
    );
    return Number(clamped.toFixed(2));
}

export function petCompanionCapsuleOpacityToPercent(value: unknown): number {
    return Math.round(normalizePetCompanionCapsuleOpacity(value) * 100);
}

export function resolvePetCompanionCapsuleOpacityFromTrackPosition(params: Readonly<{
    locationX: number;
    trackWidth: number;
}>): number {
    const trackWidth = Number.isFinite(params.trackWidth) && params.trackWidth > 0
        ? params.trackWidth
        : 1;
    const progress = Math.min(1, Math.max(0, params.locationX / trackWidth));
    const snapped = Math.round(progress / PET_COMPANION_CAPSULE_OPACITY_STEP)
        * PET_COMPANION_CAPSULE_OPACITY_STEP;
    const clamped = Math.min(
        PET_COMPANION_CAPSULE_OPACITY_MAX,
        Math.max(PET_COMPANION_CAPSULE_OPACITY_MIN, snapped),
    );
    return Number(clamped.toFixed(2));
}

type ParsedColor = Readonly<{
    red: number;
    green: number;
    blue: number;
    alpha: number;
}>;

function clampChannel(value: number): number {
    return Math.min(255, Math.max(0, Math.round(value)));
}

function parseChannel(raw: string): number | null {
    const trimmed = raw.trim();
    const isPercent = trimmed.endsWith('%');
    const value = Number.parseFloat(isPercent ? trimmed.slice(0, -1) : trimmed);
    if (!Number.isFinite(value)) return null;
    return clampChannel(isPercent ? (value / 100) * 255 : value);
}

function parseAlpha(raw: string | undefined): number | null {
    if (raw == null) return 1;
    const trimmed = raw.trim();
    const isPercent = trimmed.endsWith('%');
    const value = Number.parseFloat(isPercent ? trimmed.slice(0, -1) : trimmed);
    if (!Number.isFinite(value)) return null;
    return Math.min(1, Math.max(0, isPercent ? value / 100 : value));
}

function parseColor(color: string): ParsedColor | null {
    const value = color.trim();
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value);
    if (hex) {
        const digits = hex[1] ?? '';
        const expanded = digits.length <= 4
            ? digits.split('').map((digit) => `${digit}${digit}`).join('')
            : digits;
        const red = Number.parseInt(expanded.slice(0, 2), 16);
        const green = Number.parseInt(expanded.slice(2, 4), 16);
        const blue = Number.parseInt(expanded.slice(4, 6), 16);
        const alpha = expanded.length === 8
            ? Number.parseInt(expanded.slice(6, 8), 16) / 255
            : 1;
        return { red, green, blue, alpha };
    }

    const functional = /^rgba?\((.+)\)$/i.exec(value);
    if (!functional) return null;
    const parts = (functional[1] ?? '').split(/[,\s/]+/).filter((part) => part.length > 0);
    if (parts.length < 3 || parts.length > 4) return null;
    const red = parseChannel(parts[0] ?? '');
    const green = parseChannel(parts[1] ?? '');
    const blue = parseChannel(parts[2] ?? '');
    const alpha = parseAlpha(parts[3]);
    if (red == null || green == null || blue == null || alpha == null) return null;
    return { red, green, blue, alpha };
}

/**
 * Applies the user's capsule opacity to a background color while preserving the color's own
 * translucency. Text and icon colors must never be passed through this helper.
 */
export function applyPetCompanionCapsuleOpacityToColor(color: string, opacity: unknown): string {
    const parsed = parseColor(color);
    if (!parsed) return color;
    const normalizedOpacity = normalizePetCompanionCapsuleOpacity(opacity);
    const alpha = Number((parsed.alpha * normalizedOpacity).toFixed(3));
    return `rgba(${parsed.red}, ${parsed.green}, ${parsed.blue}, ${alpha})`;
}
