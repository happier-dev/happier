import type { FontSource } from 'expo-font';
import { INTER_VARIABLE_FONT } from './interVariableFont';

/**
 * The weight each emphasis renders at where a variable font is drawn (web and desktop). Each face name
 * is declared at its weight, and the `@font-face` descriptor clamps the used weight, so a face renders
 * at that weight whatever `fontWeight` a style also carries. Native draws the static faces (400/500/600).
 */
export const WEB_VARIABLE_FACE_WEIGHTS = Object.freeze({ regular: 450, italic: 450, medium: 500, semiBold: 600, bold: 600 } as const);
type WebVariableFaceWeight = keyof typeof WEB_VARIABLE_FACE_WEIGHTS;

/** The text faces registered at app boot on native and web. Asset loading stays lazy for Metro. */
export const BUNDLED_FONTS = {
    inter: {
        label: 'Inter',
        faces: {
            regular: { family: 'Inter-Regular', asset: () => require('@/assets/fonts/Inter-Regular.ttf') as FontSource, variable: 'regular' },
            italic: { family: 'Inter-Italic', asset: () => require('@/assets/fonts/Inter-Italic.ttf') as FontSource },
            medium: { family: 'Inter-Medium', asset: () => require('@/assets/fonts/Inter-Medium.ttf') as FontSource, variable: 'medium' },
            semiBold: { family: 'Inter-SemiBold', asset: () => require('@/assets/fonts/Inter-SemiBold.ttf') as FontSource, variable: 'semiBold' },
        },
    },
    plexMono: {
        label: 'IBM Plex Mono',
        faces: {
            regular: { family: 'IBMPlexMono-Regular', asset: () => require('@/assets/fonts/IBMPlexMono-Regular.ttf') as FontSource },
            italic: { family: 'IBMPlexMono-Italic', asset: () => require('@/assets/fonts/IBMPlexMono-Italic.ttf') as FontSource },
            semiBold: { family: 'IBMPlexMono-SemiBold', asset: () => require('@/assets/fonts/IBMPlexMono-SemiBold.ttf') as FontSource },
        },
    },
    bricolage: {
        label: 'Bricolage Grotesque',
        faces: { bold: { family: 'BricolageGrotesque-Bold', asset: () => require('@/assets/fonts/BricolageGrotesque-Bold.ttf') as FontSource } },
    },
    spaceMono: {
        label: 'Space Mono',
        faces: { regular: { family: 'SpaceMono', asset: () => require('@/assets/fonts/SpaceMono-Regular.ttf') as FontSource } },
    },
} as const;

type BundledFont = typeof BUNDLED_FONTS[keyof typeof BUNDLED_FONTS];
type FontFace<T> = T extends { faces: infer Faces } ? Faces[keyof Faces] : never;
type FontFaceWeight<T> = T extends { faces: infer Faces } ? keyof Faces : never;
export type BundledFontFamily = FontFace<BundledFont>['family'];
export type BundledTypefaceWeight = FontFaceWeight<BundledFont>;
export type BundledTypefaceChoice = Readonly<{ id: BundledFontFamily; label: string }>;

function findBundledFont(family: string) {
    return Object.values(BUNDLED_FONTS).find(candidate =>
        Object.values(candidate.faces).some(face => face.family === family));
}

/** Narrow authored font names against the same catalog used to load their assets. */
export function isBundledFontFamily(family: string): family is BundledFontFamily {
    return findBundledFont(family) !== undefined;
}

/** A selected family uses its loaded face for the requested emphasis, then its default face. */
export function resolveBundledTypefaceFace(family: string, weight: BundledTypefaceWeight): BundledFontFamily | null {
    const font = findBundledFont(family);
    if (!font) return null;
    const faces: Readonly<Partial<Record<BundledTypefaceWeight, Readonly<{ family: BundledFontFamily }>>>> = font.faces;
    const requested = weight === 'bold' && faces.semiBold ? 'semiBold' : weight;
    return faces[requested]?.family ?? Object.values(font.faces)[0]!.family;
}

/** Each family's first face is its default choice (the logo family has only its bold face). */
export const BUNDLED_THEME_TYPEFACES: readonly BundledTypefaceChoice[] = Object.freeze(
    Object.values(BUNDLED_FONTS).map(font => Object.freeze({ id: Object.values(font.faces)[0]!.family, label: font.label })),
);

type BundledFontFaceSource = Readonly<{ asset: () => FontSource; weight?: number }>;

/**
 * The file each face loads on this platform: where Inter's variable file exists (web and desktop) the
 * upright faces draw from it at their declared weight, replacing the static files; elsewhere each face
 * keeps its own file.
 */
export function resolveBundledFontFaces(variable: (() => FontSource) | null = INTER_VARIABLE_FONT): Readonly<Record<string, BundledFontFaceSource>> {
    return Object.fromEntries(Object.values(BUNDLED_FONTS).flatMap(font =>
        Object.values(font.faces).map((face): [string, BundledFontFaceSource] => {
            const variableWeight: WebVariableFaceWeight | undefined = 'variable' in face ? face.variable : undefined;
            return [face.family, variable && variableWeight
                ? { asset: variable, weight: WEB_VARIABLE_FACE_WEIGHTS[variableWeight] }
                : { asset: face.asset }];
        })));
}

/** The weight descriptor of each face drawn from a variable file (empty on native). */
export function readBundledWebFontFaceWeights(): Readonly<Record<string, number>> {
    return Object.fromEntries(Object.entries(resolveBundledFontFaces())
        .flatMap(([family, face]) => face.weight === undefined ? [] : [[family, face.weight]]));
}

/** Boot and the typeface picker derive their names from this same asset owner. */
export function loadBundledFontAssets(): Record<string, FontSource> {
    return Object.fromEntries(Object.entries(resolveBundledFontFaces()).map(([family, face]) => [family, face.asset()]));
}
