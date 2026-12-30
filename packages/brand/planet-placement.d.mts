import type { PlanetSides } from './planet.mjs';

export type HomePane = Readonly<{ width: number; height: number }>;
/** The pane height where Home's hero stops growing. */
export const HOME_HERO_FULL_PANE_HEIGHT: number;

export type GlyphPlanetGeometry = Readonly<{
  R: number; cx: number; cy: number; rotate: number; halo: Required<PlanetSides>;
  limb?: number; spin?: number; reveal?: number; light?: readonly [number, number, number]; dim?: number; glow?: number;
}>;
export type WelcomePlanetState = 'welcome' | 'welcomeDim' | 'deep' | 'deeper' | 'night' | 'place' | 'team';
export type WelcomePlanetGeometry = GlyphPlanetGeometry & Readonly<{ limb: number; spin: number }>;
export function horizonPlanetGeometry(pane: HomePane, options?: Readonly<{ phone?: boolean; composerTop?: number; limb?: number; radius?: number }>): GlyphPlanetGeometry & { limb: number };
export function projectPlanetGeometry(pane: HomePane, options?: Readonly<{ phone?: boolean }>): GlyphPlanetGeometry;
/** The planet rising at the foot of a question's sheet (you, Home and the other end above it), in the sheet's own size. */
export function sheetPlanetGeometry(sheet: HomePane, options?: Readonly<{ phone?: boolean }>): GlyphPlanetGeometry & { limb: number };
/** `minLimb` is the highest place, in the pane, where the planet's upper edge may stand: below the content over it. */
export function welcomePlanetPose(state: WelcomePlanetState, pane: HomePane, options?: Readonly<{ phone?: boolean; minLimb?: number }>): WelcomePlanetGeometry;
/** The two poses share one coordinate space. Progress is eased by the caller's timeline. */
export function interpolatePlanetPose<Pose extends GlyphPlanetGeometry>(from: GlyphPlanetGeometry, to: Pose, progress: number): Pose;
