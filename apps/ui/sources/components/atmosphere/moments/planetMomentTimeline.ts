import {
  PLANET_MOMENT_TIMINGS,
  PLANET_SAMPLER,
  planetMomentFrame,
} from '@happier-dev/brand/planet';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { themeHorizonInk } from '@/components/settings/appearance/themeHorizonInk';
import type { Theme } from '@/theme';
import {
  loadingMarkDecodeS,
  planetGlyphLayer,
  type createLoadingMarkScene,
  type GlyphLayer,
  type LoadingMarkInk,
  type LoadingMarkRhythm,
  type PlanetGlyphLayer,
} from '@happier-dev/brand/glyph-scene';
import { dotSpinnerPass } from '@happier-dev/plugin-ui/presentation';
import type { HomePane } from '../homePlanetPlacement';

/**
 * When the Loading moment draws what (plan R-11). The frame maths are the brand
 * choreography's (`planetMomentFrame`); this module only decides, for a moment's clock, which of them
 * is on screen, where the Loading mark stands while it travels into Home's planet, and when the moment has landed.
 */
const { L4 } = PLANET_MOMENT_TIMINGS;
/** The cross-fade that ends Loading under reduced motion, or centred when Home shows no planet. */
const CROSSFADE_S = motionTokens.atmosphere.reducedCrossFadeMs / 1000;

/** Where Loading waits in Home: the lab's centred pose, sized from the short side. */
export type PlanetMomentOrigin = Readonly<{
  cx: number;
  cy: number;
  R: number;
}>;
export function loadingMarkOrigin(pane: HomePane): PlanetMomentOrigin {
  return {
    cx: Math.round(pane.width / 2),
    cy: Math.round(pane.height * 0.45),
    R: Math.min(pane.width, pane.height) * 0.17,
  };
}

/**
 * The Loading mark is grey while the app loads, drawn from the theme's ink roles, and takes the brand's colour when
 * the app is ready. One ink per theme object.
 */
const inks = new WeakMap<Theme, LoadingMarkInk | undefined>();
/** The theme's ink roles for the grey mark; none (the colour mark) when a role is not a colour the mark can draw. */
export function loadingMarkInk(theme: Theme): LoadingMarkInk | undefined {
  if (inks.has(theme)) return inks.get(theme);
  const { text, background } = theme.colors;
  const [primary, secondary, tertiary, canvas] = [text.primary, text.secondary, text.tertiary, background.canvas].map(themeHorizonInk);
  const ink = primary && secondary && tertiary && canvas ? { primary, secondary, tertiary, canvas } : undefined;
  inks.set(theme, ink);
  return ink;
}

/**
 * How much of the brand's colour the Loading mark carries `sinceReadyS` after the app is ready: it flows in across
 * the hand-off's existing window (the resolve, or the launch curtain's leave), adding no time.
 */
export function loadingMarkColour(sinceReadyS: number, windowS: number = L4.RESOLVE): number {
  return Math.min(1, Math.max(0, sinceReadyS / windowS));
}

/**
 * The Loading mark's sweep keeps the small loader's pace: its default Wave at Slow with the Short pause (owner,
 * 2026-12-08: "we should have the slow rhythm"; Normal reads stressful on a mark this size). Fixed, not the person's
 * loader speed setting, whose default is Normal.
 */
const slowWave = dotSpinnerPass('wave', { speed: 'slow', pause: 'short' });
export const loadingMarkRhythm: LoadingMarkRhythm = { loopS: slowWave.loopMs / 1000, crossingS: slowWave.crossingMs / 1000 };

/** What Home shows when Loading resolves: its resting planet or no planet. */
export type PlanetMomentTarget =
  | Readonly<{ kind: 'planet'; layer: PlanetGlyphLayer; pane: HomePane }>
  | Readonly<{ kind: 'none' }>;

/**
 * The cold-start front reaches Home's exact layer once its travel finishes. With `ink` the centred mark is grey in it
 * until its colour flows in; the travel opens Home's own colour layer.
 */
export function loadingMarkLayers(
  loading: ReturnType<typeof createLoadingMarkScene>,
  phase: LoadingMarkPhase,
  origin: PlanetMomentOrigin,
  target: Extract<PlanetMomentTarget, { kind: 'planet' }> | null,
  ink?: LoadingMarkInk,
): readonly GlyphLayer[] {
  if (phase.kind === 'none') return [];
  if (phase.kind === 'landed') return !phase.fast && target ? [target.layer] : [];
  if (phase.kind === 'assembly')
    return loading(phase.seconds, origin, phase.orbitOpacity, phase.decode ? L4.GRACE : undefined,
      ink ? { ink, colour: phase.colour } : undefined, undefined, phase.readyS);
  if (!target) return [];
  const [departing] = loading(phase.seconds, origin, 0, L4.GRACE);
  const from = departing.geometry;
  const { cx, cy, R, rotate, halo, glow = 1 } = target.layer.geometry;
  const mix = (start: number, finish: number) => start + (finish - start) * phase.k;
  const lightOf = (geometry: typeof from) => geometry.light ?? PLANET_SAMPLER.lightForReveal(geometry.reveal ?? 1);
  const [fromLight, toLight] = [lightOf(from), lightOf(target.layer.geometry)];
  const light = fromLight.map((value, axis) => mix(value, toLight[axis]!));
  const length = Math.hypot(...light);
  return [planetGlyphLayer({
    ...target.layer,
    geometry: {
      ...target.layer.geometry,
      cx: mix(from.cx, cx), cy: mix(from.cy, cy), R: mix(from.R, R), rotate: mix(from.rotate, rotate),
      glow: mix(from.glow ?? 1, glow),
      light: [light[0]! / length, light[1]! / length, light[2]! / length],
      halo: { top: mix(from.halo.top, halo.top), right: mix(from.halo.right, halo.right),
        bottom: mix(from.halo.bottom, halo.bottom), left: mix(from.halo.left, halo.left) },
    },
    settle: { startS: phase.startS, durationS: L4.TRAVEL },
    // The mark opens into Home's disc as it travels.
    mark: 1 - phase.k,
  })];
}

export type LoadingMarkPhase =
  /** The grace: nothing is drawn yet. */
  | Readonly<{ kind: 'none' }>
  /**
   * The centred mark on the moment's clock: decoding in from the grace (`decode`), then breathing while digits gather
   * into it; grey while loading, its `colour` (0..1) flowing in on ready.
   */
  | Readonly<{
      kind: 'assembly';
      seconds: number;
      decode: boolean;
      colour: number;
      orbitOpacity: number;
      opacity: number;
      cover: number;
      /** When the app was ready on this clock (the colour's own start); the sweep settles from it. */
      readyS?: number;
    }>
  /** The mark travelling, scaling and opening into Home's planet at its placement; `k` is the spring's progress 0..1. */
  | Readonly<{ kind: 'travel'; k: number; cover: number; seconds: number; startS: number }>
  /** Over. `fast` when Home was ready inside the grace and no loader was ever shown. */
  | Readonly<{ kind: 'landed'; fast: boolean }>;

/**
 * Loading at `t` seconds of the moment's clock, with Home ready at `ready` (null while it is not).
 * The centred mark keeps breathing for as long as loading is real. Home's readiness lifts the cover at once;
 * the mark first finishes decoding in, so it never leaves half-built.
 */
export function loadingMarkPhase(
  t: number,
  ready: number | null,
  options: Readonly<{ reducedMotion: boolean; toPlanet: boolean }>,
): LoadingMarkPhase {
  const { cover = 1, fast } = planetMomentFrame('loading', t, ready);
  if (fast) return { kind: 'landed', fast: true };
  if (t < L4.GRACE) return { kind: 'none' };
  if (options.reducedMotion) {
    const after = ready === null ? -1 : t - ready;
    if (after >= CROSSFADE_S) return { kind: 'landed', fast: false };
    const opacity = after < 0 ? 1 : 1 - after / CROSSFADE_S;
    // Reduced motion: the grey Still frame, then the cross-fade to Home's colour; no bloom.
    return { kind: 'assembly', seconds: 0, decode: false, colour: 0, orbitOpacity: 1, opacity, cover: opacity };
  }
  const seconds = t;
  const settled = ready === null ? null : Math.max(ready, L4.GRACE + loadingMarkDecodeS - L4.RESOLVE);
  const frame = planetMomentFrame('loading', t, settled);
  const after = settled === null ? -1 : t - settled;
  if (frame.assembly)
    return {
      kind: 'assembly',
      seconds,
      decode: true,
      colour: loadingMarkColour(after),
      orbitOpacity: options.toPlanet && after > 0 ? 1 - Math.min(1, after / L4.RESOLVE) : 1,
      opacity: 1,
      cover,
      ...settled === null ? {} : { readyS: settled },
    };
  if (settled === null) return { kind: 'none' };
  if (!options.toPlanet) {
    // Home shows no planet: the whole mark stays centred and cross-fades away.
    const fade = after - L4.RESOLVE;
    if (fade >= CROSSFADE_S) return { kind: 'landed', fast: false };
    return { kind: 'assembly', seconds, decode: true, colour: loadingMarkColour(after), orbitOpacity: 1, opacity: 1 - fade / CROSSFADE_S, cover: 0, readyS: settled };
  }
  if (frame.rest) return { kind: 'landed', fast: false };
  const startS = settled + L4.RESOLVE;
  return { kind: 'travel', k: frame.travel ?? 0, cover, seconds: startS, startS };
}
