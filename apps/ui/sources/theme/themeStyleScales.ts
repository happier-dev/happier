import { deriveHappierRadiusScale, HAPPIER_RADIUS_BASE_PX, HAPPIER_SPACE_STEPS } from '@happier-dev/plugin-ui/environment';
import { Platform } from 'react-native';

/**
 * The style scales every theme carries: radii, spacing, per-part finish, transcript rhythm and font
 * families. Device finish settings and the embed's `EmbedStyleV1` enter this one resolver through
 * `applyThemeRuntimeSelection`'s `style`; absent part choices inherit the global finish.
 */

import type { ThemeRadiusScaleName } from '@happier-dev/protocol/account/settings/themeProfiles';
export type { ThemeRadiusScaleName } from '@happier-dev/protocol/account/settings/themeProfiles';
export type ThemeDensityName = 'compact' | 'comfortable';
export type ThemeRadiusStep = 'sm' | 'md' | 'lg' | 'xl' | 'xxl' | 'modalCard';
export type ThemeSurfaceFinish = 'flat' | 'soft';
export type ThemePartName = 'userBubble' | 'composer' | 'toolCard' | 'approvalCard' | 'codeBlock' | 'card' | 'floating' | 'primaryButton' | 'secondaryButton';
export const THEME_SURFACE_FINISH_ROLES = ['card', 'floating', 'composer', 'primaryButton', 'secondaryButton'] as const satisfies readonly ThemePartName[];
export type ThemeSurfaceFinishRole = typeof THEME_SURFACE_FINISH_ROLES[number];
export type ThemeSurfaceFinishOverrides = Readonly<Partial<Record<ThemeSurfaceFinishRole, ThemeSurfaceFinish>>>;

type RadiusScale = Readonly<Record<ThemeRadiusStep, number>>;
export const DEFAULT_THEME_RADIUS_SCALE_NAME: ThemeRadiusScaleName = 'soft';

/**
 * Every scale is one base with the shared derived steps (`@happier-dev/plugin-ui/environment` → `radius.ts`;
 * DESIGN.md → "Radii derive from one base"): sm small marks · md controls and rows · lg menus · xl cards
 * and sheets · xxl dialogs. A modal card is a dialog.
 */
function radiusScaleFromBase(basePx: number): RadiusScale {
    const steps = deriveHappierRadiusScale(basePx);
    return { ...steps, modalCard: steps.xxl };
}

const RADIUS_SCALES: Readonly<Record<ThemeRadiusScaleName, RadiusScale>> = {
    sharp: radiusScaleFromBase(5),
    // Happier's own base: sm 6 · md 8 · lg 10 · xl 14 · xxl 18.
    soft: radiusScaleFromBase(HAPPIER_RADIUS_BASE_PX),
    round: radiusScaleFromBase(14),
};

/** The step each part takes from the active radius scale unless the style picks another. */
const PART_RADIUS_STEPS: Readonly<Record<ThemePartName, ThemeRadiusStep>> = {
    userBubble: 'xl',
    composer: 'xl',
    toolCard: 'md',
    approvalCard: 'xl',
    codeBlock: 'lg',
    card: 'xl',
    floating: 'lg',
    primaryButton: 'md',
    secondaryButton: 'md',
};

/** Android draws the composer stack 4 px rounder than its step. */
const ANDROID_COMPOSER_RADIUS_EXTRA = Platform.OS === 'android' ? 4 : 0;


export { HAPPIER_SPACE_STEPS } from '@happier-dev/plugin-ui/environment';
export type ThemeSpaceStep = keyof typeof HAPPIER_SPACE_STEPS;
type Space = Readonly<Record<ThemeSpaceStep, number>>;

// Preserve the existing compact six steps. Added steps interpolate their existing neighbors, rounded
// down to whole pixels; beyond s24 the existing 4px reduction continues. U1 does not tune density.
const COMPACT_SPACE: Space = Object.freeze({ s2: 1, s4: 3, s6: 4, s8: 6, s10: 8, s12: 10, s14: 11, s16: 12, s20: 16, s24: 20, s32: 28, s40: 36, s48: 44 });
const DENSITY_SCALES: Readonly<Record<ThemeDensityName, Readonly<{ space: Space; transcript: Readonly<{ messageGap: number }> }>>> = {
    // Today's spacing and the transcript's 22 px between messages.
    comfortable: { space: HAPPIER_SPACE_STEPS, transcript: { messageGap: 22 } },
    compact: { space: COMPACT_SPACE, transcript: { messageGap: 14 } },
};

export type ThemeStyleSelection = Readonly<{
    radius?: ThemeRadiusScaleName;
    density?: ThemeDensityName;
    finish?: ThemeSurfaceFinish;
    parts?: Readonly<Partial<Record<ThemePartName, Readonly<{ radius?: ThemeRadiusStep; finish?: ThemeSurfaceFinish }>>>>;
    /** A font family name; `null`/absent keeps the Happier family. */
    fontFamily?: string | null;
    monoFontFamily?: string | null;
}>;

export type ThemeStyleScales = Readonly<{
    borderRadius: RadiusScale;
    space: Space;
    finish: ThemeSurfaceFinish;
    parts: Readonly<Record<ThemePartName, Readonly<{ radius: number; finish: ThemeSurfaceFinish }>>>;
    transcript: Readonly<{ messageGap: number }>;
    typography: Readonly<{ fontFamily: string | null; monoFontFamily: string | null }>;
}>;

const PART_NAMES = Object.keys(PART_RADIUS_STEPS) as ThemePartName[];

function normalizeFamily(value: string | null | undefined): string | null {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    return trimmed.length > 0 ? trimmed : null;
}

export function resolveThemeStyleScales(selection: ThemeStyleSelection | null = null): ThemeStyleScales {
    const borderRadius = RADIUS_SCALES[selection?.radius ?? DEFAULT_THEME_RADIUS_SCALE_NAME];
    const density = DENSITY_SCALES[selection?.density ?? 'comfortable'];
    const finish = selection?.finish ?? 'soft';
    const parts = Object.fromEntries(PART_NAMES.map((part) => {
        const step = selection?.parts?.[part]?.radius ?? PART_RADIUS_STEPS[part];
        const extra = part === 'composer' ? ANDROID_COMPOSER_RADIUS_EXTRA : 0;
        return [part, { radius: borderRadius[step] + extra, finish: selection?.parts?.[part]?.finish ?? finish }];
    })) as Record<ThemePartName, { radius: number; finish: ThemeSurfaceFinish }>;

    return {
        borderRadius,
        space: density.space,
        finish,
        parts,
        transcript: density.transcript,
        typography: {
            fontFamily: normalizeFamily(selection?.fontFamily),
            monoFontFamily: normalizeFamily(selection?.monoFontFamily),
        },
    };
}

export const DEFAULT_THEME_STYLE_SCALES = resolveThemeStyleScales();

/** Device selection enters the same part resolver as embed styles; absent role values inherit. */
export function themeStyleSelectionFromSurfaceFinish(settings: Readonly<{
    uiSurfaceFinish?: ThemeSurfaceFinish;
    uiSurfaceFinishOverrides?: ThemeSurfaceFinishOverrides;
}>): ThemeStyleSelection {
    return {
        finish: settings.uiSurfaceFinish ?? 'soft',
        parts: Object.fromEntries(THEME_SURFACE_FINISH_ROLES.flatMap(role => {
            const finish = settings.uiSurfaceFinishOverrides?.[role];
            return finish ? [[role, { finish }]] : [];
        })),
    };
}

function readScales(theme: ThemeStyleScales): ThemeStyleScales {
    return {
        borderRadius: theme.borderRadius,
        space: theme.space,
        finish: theme.finish,
        parts: theme.parts,
        transcript: theme.transcript,
        typography: theme.typography,
    };
}

const appliedStyleScales = new WeakMap<object, Readonly<{ key: string; theme: ThemeStyleScales }>>();

/**
 * Returns the theme with these scales; colours and every other field are kept by reference. A theme
 * that already carries equal scales is returned as is, so the full app's themes keep their identity.
 */
export function applyThemeStyleScales<T extends ThemeStyleScales>(theme: T, scales: ThemeStyleScales): T {
    const key = JSON.stringify(readScales(scales));
    if (JSON.stringify(readScales(theme)) === key) return theme;
    const previous = appliedStyleScales.get(theme);
    if (previous?.key === key) return previous.theme as T;
    const applied = {
        ...theme,
        borderRadius: scales.borderRadius,
        space: scales.space,
        finish: scales.finish,
        parts: scales.parts,
        transcript: scales.transcript,
        typography: scales.typography,
    };
    appliedStyleScales.set(theme, { key, theme: applied });
    return applied;
}
