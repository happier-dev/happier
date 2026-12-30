import type { GlyphPlanetGeometry } from './planet-placement.mjs';
import type { PlanetRgb } from './planet.mjs';

export type GlyphInk = readonly [number, number, number, number?];
export type GlyphRect = Readonly<{ x: number; y: number; width: number; height: number }>;
export type GlyphPoint = Readonly<{ x: number; y: number }>;
export type GlyphGrid = Readonly<{ cell: readonly [number, number]; cols: number; rows: number; origin: readonly [number, number] }>;
export type GlyphInkMap = Readonly<{ rgba: Uint8Array; cols: number; rows: number }>;
export type PlanetIntensity = 'quiet' | 'calm' | 'full';
/** The theme's ink roles the grey Loading mark is drawn from (the app passes them in). */
export type LoadingMarkInk = Readonly<{ primary: PlanetRgb; secondary: PlanetRgb; tertiary: PlanetRgb; canvas: PlanetRgb }>;
/** A layer's colour: grey in `ink` at 0, the brand's colour at 1 (as without a tone), and between, colour flowing in from its lit side. */
export type GlyphTone = Readonly<{ ink: LoadingMarkInk; colour: number }>;
type Timing = Readonly<{ startS?: number; durationS: number }>;
/** `from: 'centre'` resolves the cells behind a front leaving the centre instead of in scattered order. */
type AssembleTiming = Timing & Readonly<{ from?: 'centre' }>;
export type PlanetGlyphOptions = Readonly<{
    geometry: GlyphPlanetGeometry;
    /** Full-colour lab ink by default. Preference-backed surfaces can supply their selected intensity. */
    intensity?: PlanetIntensity;
    digits: boolean;
    /** Visible digit cadence. Defaults to the scene clock for callers that choreograph their own digits. */
    digitTimeS?: number;
    /** Scene time at which a share of the body's cells retype to a neighbouring density (`planetRetypeLevel`); none when absent. */
    retypeTimeS?: number;
    fade?: Readonly<{ from: number; to: number }>;
    assemble?: AssembleTiming;
    fall?: Timing & Readonly<{ from: Pick<GlyphPlanetGeometry, 'cx' | 'cy' | 'R'> }>;
    settle?: Timing;
    gain?: number;
    ring?: Readonly<{ progress: number }>;
    /** Phone: a sparse share of cells, each nudged and dimmed (the lab's soft planet). */
    soft?: boolean;
    /** How much of the Happier mark the body's outline is: 1 the mark (the Loading mark), 0 or absent the disc. */
    mark?: number;
    tone?: GlyphTone;
    /** The body turning away, 0..1: it narrows about its centre as a coin turns (the first-open opening's turn). */
    turn?: number;
    /** The body looked at cell by cell (re-shaded every frame while set); see `GlyphCellLook`. */
    cells?: GlyphCellLook;
    /** The Loading mark's sweep this frame (set by `createLoadingMarkScene`); see `LoadingMarkSweep`. */
    sweep?: LoadingMarkSweep;
}>;
/**
 * The Loading mark's crest this frame: its `centre` along the mark's diagonal (0 the foot, 1 the top-right), its
 * strength `amp` (1 while loading, settling to 0 after ready), the retype `step` it is on, and the mark's resting `R`.
 */
export type LoadingMarkSweep = Readonly<{ centre: number; amp: number; step: number; R: number }>;
/**
 * The small loader's pass, from its owner (`@happier-dev/plugin-ui` spinner styles): how long one loop lasts and how
 * long its light takes to cross from the foot to the top-right corner, in seconds.
 */
export type LoadingMarkRhythm = Readonly<{ loopS: number; crossingS: number }>;
/** The first sweep's centre reaches the mark's foot this long into its decode. */
export const loadingMarkSweepFootS: number;
/** On ready the sweep in flight settles out over this; no new pass starts. */
export const loadingMarkSweepSettleS: number;
/**
 * One body cell's look, called for every cell within the body's reach with its offset from the body's centre in radii
 * (before any turn). It may set `colour` (0 the layer's tone, 1 the brand's colour; a layer without a tone is already
 * colour), `presence` (0 the cell has left: no wash, dots or glyph) and `wash` (the body's fill alone, 0..1). Fields it
 * leaves alone keep the layer's own. The frame's `body` is its last planet layer's: a body that gives way to another
 * fades its `wash` out first.
 */
export type GlyphCellLook = (fx: number, fy: number, look: { colour: number; presence: number; wash: number }) => void;
/** What a moment carrying the Loading mark on may do to it: turn it and look at it cell by cell. */
export type LoadingMarkPose = Readonly<{ turn?: number; cells?: GlyphCellLook }>;
export type TravellerGlyphOptions = Readonly<{
    particles: Float32Array; ink: 'sunrise' | GlyphInk; small?: boolean;
    /** The planet's own digits at its glyph size: quieter in flight, each settles on the planet's cell holding its endpoint. */
    planet?: boolean;
    /** Opacity of every particle in the layer (default 1). */
    alpha?: number;
    /** Presentation time from the same measured epoch when an in-flight layer is carried across a step. */
    presentationTimeS?: number;
    /** Step morph progress supplies the envelope around the particles' individual flight times. */
    stepMorphProgress?: number;
    /** Each particle fades in as it leaves and out as it arrives. */
    fade?: boolean;
    tone?: GlyphTone;
}>;
export type FrontGlyphOptions = Readonly<{
    shape: 'superellipse' | 'circle' | 'roundRect' | 'horizontal';
    origin?: GlyphPoint;
    rect?: GlyphRect;
    front: number;
    band: number;
    ragged: number;
    alpha: number;
    ink: 'sunrise' | GlyphInk;
    mode: 'eat' | 'decode';
    inkMap?: GlyphInkMap;
    /** Lift the sampled leaving ink after the climbing front passes it. */
    climbProgress?: number;
    cover?: GlyphInk;
    /** The opening climb's band: a sparse share of cells behind the front, thinning away, across the same height. */
    sparse?: boolean;
    tone?: GlyphTone;
}>;
export type PlanetGlyphLayer = PlanetGlyphOptions & Readonly<{ kind: 'planet'; intensity: PlanetIntensity }>;
export type TravellerGlyphLayer = TravellerGlyphOptions & { kind: 'traveller' };
export type FrontGlyphLayer = FrontGlyphOptions & { kind: 'front' };
export type GlyphFieldMode = 'animated' | 'still' | 'off';
type FieldInput = GlyphPoint & { at: number };
export type FieldDotOptions = Readonly<{
    mode: GlyphFieldMode;
    quiet?: readonly (GlyphRect & { level?: number; feather?: number })[];
    seed?: number;
    strength?: number;
    phaseS?: number;
    elapsedS?: number;
    stampTimeS?: number;
    stirs?: readonly FieldInput[];
    ripples?: readonly FieldInput[];
    /** The planet the field gives way around (css px). */
    planet?: Readonly<{ cx: number; cy: number; R: number }>;
}>;
export type FieldDotLayer = FieldDotOptions & { kind: 'field' };
export type PlacedGlyphLayer = Readonly<{ kind: 'placed'; cells: Float32Array }>;
export type GlyphLayer = PlanetGlyphLayer | TravellerGlyphLayer | FrontGlyphLayer | FieldDotLayer | PlacedGlyphLayer;
type GlyphSprites = Readonly<{ at: Uint16Array; glyph: Uint8Array; rgba: Uint8Array }>;
export type GlyphScene = Readonly<{
    view: Readonly<{ w: number; h: number }>;
    dpr: number;
    theme: 'dark' | 'light';
    layers: readonly GlyphLayer[];
    cell?: readonly [number, number];
}>;
export type GlyphFrame = Readonly<{
    width: number;
    height: number;
    grid: GlyphGrid;
    sprites: GlyphSprites;
    field: Readonly<{
        sprites: GlyphSprites;
        mask: Readonly<{ rgba: Uint8Array; width: number; height: number }>;
        maskExtent: readonly [number, number];
        revision: number;
    }> | null;
    body: Readonly<{
        rgba: Uint8Array;
        cols: number;
        rows: number;
        disc: Readonly<{ cx: number; cy: number; R: number }>;
        fade?: Readonly<{ from: number; to: number }>;
        fadeMask: Readonly<{ rgba: Uint8ClampedArray; width: number; height: number }> | null;
        /**
         * The body's own silhouette when it is not a disc (the Loading mark): a coverage mask (alpha) drawn over
         * `rect` (device px), which the wash is clipped to as well as to `disc`. One mask object for every frame.
         */
        clip?: Readonly<{
            mask: Readonly<{ rgba: Uint8ClampedArray; width: number; height: number }>;
            rect: Readonly<{ x: number; y: number; width: number; height: number }>;
        }> | null;
    }> | null;
}>;
export function planetGlyphLayer(options: PlanetGlyphOptions): PlanetGlyphLayer;
export function travellerGlyphLayer(options: TravellerGlyphOptions): TravellerGlyphLayer;
export const loadingMarkSize: number;
/** The Loading mark's resting radius in its box (the disc's radius it spans). */
export const loadingMarkRadius: number;
/** How far inside the Loading mark's outline a point is, in radii, for its offset from the mark's centre in radii. */
export function markOutlineDepth(fx: number, fy: number): number;
/** The body's retyping cycle; the retyping repeats every two cycles. */
export const planetRetypeCycleS: number;
/** A body cell's ramp level (1..10) at `seconds`: a share of cells hold a neighbouring density for a moment, in turn. */
export function planetRetypeLevel(i: number, j: number, level: number, seconds: number): number;
/** How long the Loading mark decodes in when nothing was on screen before it. */
export const loadingMarkDecodeS: number;
/** The Loading mark's breath period and depth. */
export const loadingMarkBreathS: number;
export const loadingMarkBreathCells: number;
/** The Loading mark's radius `since` its clock started: `origin.R` grown by the breath. */
export function loadingMarkRadiusAt(origin: Pick<GlyphPlanetGeometry, 'R'>, since: number): number;
type LoadingMarkOrigin = Readonly<{ cx: number; cy: number; R: number }>;
/** A mark coming closer: its origin `k` (0..1) of the way from `from` to `to`, decelerating (quadratic out). */
export function loadingMarkApproachAt(from: LoadingMarkOrigin, to: LoadingMarkOrigin, k: number): { cx: number; cy: number; R: number };
/** The Loading mark's one grey → colour blend (OKLab, lightness leading), `k` 0..1, written into `into` as integer sRGB. */
export function blendTone<T extends number[] | Uint8ClampedArray>(grey: ArrayLike<number>, colour: ArrayLike<number>, k: number, into: T): T;
/** A glyph cross-fading grey → colour by `k`: its grey copy's weight (in light it leaves first, in dark linearly). */
export function blendToneGreyWeight(theme: 'dark' | 'light', k: number): number;
export type LoadingMarkSceneOptions = Readonly<{
    /** After ready, exactly one pass: its crest's centre at the foot at this time on the mark's clock. */
    passAtS?: number;
    /** How long the decode takes; default `loadingMarkDecodeS`. */
    decodeS?: number;
}>;
/** How many digits gather into the Loading mark. */
export const loadingGatheringDigits: number;
export type LoadingGatheringFlight = Readonly<{
    from: Readonly<{ x: number; y: number }>; into: Readonly<{ x: number; y: number }>;
    offsetS: number; periodS: number; emitS: number; landS: number; durationS: number; seed: number;
}>;
/** One gathering digit's flight on its cycle, landing at `landS` just inside the mark's edge as the mark breathes then. */
export function loadingGatheringFlight(index: number, cycle: number, origin?: Pick<GlyphPlanetGeometry, 'cx' | 'cy' | 'R'>): LoadingGatheringFlight;
/**
 * The Loading mark on its surface's clock: the Happier mark drawn as the glyph planet, breathing while digits gather
 * into it. The first moment is the Still frame (whole mark, no digit in flight); a mark that was not on screen passes
 * `decodeFromS`, the clock time from which it decodes in over `loadingMarkDecodeS`. `tone` greys it in the theme's
 * ink while loading and carries the brand's colour into it on ready; without one it is the colour mark. With a
 * `rhythm` a soft crest sweeps it foot to top-right once per loop; `readyS` (clock time of ready) settles the pass in
 * flight and starts no other; `options.passAtS` then draws exactly one more pass, `options.decodeS` sets the decode's length.
 */
export function createLoadingMarkScene(rhythm?: LoadingMarkRhythm, options?: LoadingMarkSceneOptions): (
    seconds: number, origin?: Pick<GlyphPlanetGeometry, 'cx' | 'cy' | 'R'>, digitOpacity?: number, decodeFromS?: number,
    tone?: GlyphTone, pose?: LoadingMarkPose, readyS?: number,
) => readonly [PlanetGlyphLayer, ...GlyphLayer[]];
export function frontGlyphLayer(options: FrontGlyphOptions): FrontGlyphLayer;
export function frontGlyphCoversPoint(layer: FrontGlyphLayer, cell: readonly [number, number], dpr: number, point: GlyphPoint): boolean;
/** Pre-positioned cells packed as CSS x, CSS y, atlas index, R, G, B, and opacity. */
export function placedGlyphLayer(cells: Float32Array): PlacedGlyphLayer;
export function inkMapFromBoxes(boxes: readonly (GlyphRect & { ink: GlyphInk })[], grid: GlyphGrid): GlyphInkMap;
export function inkMapFromImage(pixels: Readonly<{ width: number; height: number; data: Uint8Array | Uint8ClampedArray }>, grid: GlyphGrid): GlyphInkMap;
export function createGlyphFrameSampler(): (scene: GlyphScene, motion?: Readonly<{ time?: number }>) => GlyphFrame;
export function glyphFrame(scene: GlyphScene, motion?: Readonly<{ time?: number }>): GlyphFrame;

export const glyphFieldDurationS: number;
/** A glyph cell in px, unless a scene brings its own. */
export const glyphPitch: readonly [number, number];
export const glyphDigitStepS: number;
export const glyphFieldTrailCell: number;
export const glyphFieldTrailLifeS: number;
export const glyphFieldRippleLifeS: number;
export function glyphFieldPhase(seconds: number): number;
export const glyphDotRadii: readonly number[];
/** Height of the small traveller digit relative to a regular digit's cell. */
export const glyphSmallDigitHeight: number;
/**
 * The light ramp's glyphs, dimmest first; atlas tiles from `glyphRampFirstTile` at the planet's size. Every glyph that
 * flies or floats is drawn from it too: the regular tiles 0–9 and small tiles 10–19 hold the same ramp.
 */
export const glyphRampChars: string;
export const glyphRampFirstTile: number;
/** The planet's lattice dot tile and its radius in css px. */
export const glyphLatticeTile: number;
export const glyphLatticeRadius: number;
export function homeFieldStrength(intensity: PlanetIntensity, options?: Readonly<{ phone?: boolean }>): number;
export function fieldDotLayer(options: FieldDotOptions): FieldDotLayer;
