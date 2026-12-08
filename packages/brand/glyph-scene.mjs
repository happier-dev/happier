import { PLANET_BREATH_SECONDS, PLANET_PALETTES, PLANET_SAMPLER, PLANET_SCENE_RENDERER, planetBreathAt, shadePlanetDot } from './planet.mjs';
import { orderedFade, rippleRingGeometry } from './atmosphere.mjs';
import { createGlyphFieldSampler, glyphDotRadii } from './glyph-field.mjs';
export { fieldDotLayer, glyphFieldDurationS, glyphDotRadii, glyphFieldPhase, glyphFieldTrailCell, glyphFieldTrailLifeS, glyphFieldRippleLifeS } from './glyph-field.mjs';
import { markCoverageMask, markSdfAt, markTraceExtent } from './glyph-mark.mjs';

const { gradient, lightForReveal, REST_SPIN, BAYER } = PLANET_SAMPLER;
const { sceneHash: cellHash, digitAtStep: digitOf } = PLANET_SCENE_RENDERER;
const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const mix = (a, b, progress) => a + (b - a) * progress;
const smooth = (value) => { const k = clamp(value); return k * k * (3 - 2 * k); };
const fadeBetween = (value, from, to) => smooth((value - from) / (to - from));
/** A radial assembly's front, in planet radii, at assembly progress 0..1 (eased out, a little past the limb). */
const assemblyFront = (progress) => 1.2 * (1 - (1 - clamp(progress)) ** 2);
const intensityLook = { quiet: [0.42, 0.7], calm: [0.66, 0.8], full: [1, 0.95] };
const homeFieldLook = { quiet: 0.5, calm: 0.7, full: 1 };

/** Home's dot field strength: quieter with the planet's intensity, and quieter again on a phone. */
export function homeFieldStrength(intensity, { phone = false } = {}) {
    return homeFieldLook[intensity] * (phone ? 0.5 : 0.6);
}
const restLight = lightForReveal(1);
const glyphPitch = [8, 16];
export const glyphDigitStepS = 2;

export const planetGlyphLayer = (options) => ({ kind: 'planet', ...options, intensity: options.intensity ?? 'full' });
export const travellerGlyphLayer = (options) => ({ kind: 'traveller', ...options });
export const frontGlyphLayer = (options) => ({ kind: 'front', ...options });
export const placedGlyphLayer = (cells) => ({ kind: 'placed', cells });

export const loadingMarkSize = 320;
/** The Loading mark's resting radius in its box: the mark's half-width, where the disc's radius was (the posters share it). */
export const loadingMarkRadius = 77;
const loadingMarkCentre = loadingMarkSize / 2;
const loadingMarkOrigin = { cx: loadingMarkCentre, cy: loadingMarkCentre, R: loadingMarkRadius };
const loadingMarkHalo = { top: 1, right: 1, bottom: 1, left: 1 };
// Lit more from the front than Home's resting planet, so the whole mark reads at this small size; the hand-off
// to Home turns the light to Home's own.
const loadingMarkLight = (([x, y, z]) => { const n = Math.hypot(x, y, z); return [x / n, y / n, z / n]; })([0.3, -0.3, 1]);
/** How long the mark takes to decode in behind the front when nothing was on screen before it. */
export const loadingMarkDecodeS = 0.8;
/**
 * The Loading mark's breath: twice the brand's calm cycle, so it reads as breathing within the two or three seconds
 * most loads last, and deep enough to read in glyphs: at the top of the breath the mark stands two cells larger each
 * way than at rest, whatever its size.
 */
export const loadingMarkBreathS = PLANET_BREATH_SECONDS / 2;
export const loadingMarkBreathCells = 2;
// The mark spans 2R each way, so a radius gain of ΔR adds 2ΔR / pitch cells on each axis. On the tall glyph pitch a
// column is half a row, so the two are taken together (their geometric mean): about 2.8 columns and 1.4 rows.
const loadingMarkBreathRadius = loadingMarkBreathCells * Math.sqrt(glyphPitch[0] * glyphPitch[1]) / 2;
/** How many digits gather into the Loading mark, each on its own cycle. */
export const loadingGatheringDigits = 22;
const gatheringPeriodS = 3.2;
/** The share of a planet traveller's flight spent travelling; it settles on its cell for the rest. */
const planetTravellerLanding = 0.8;

/**
 * One gathering digit's flight on its `cycle`: it leaves `from` at `emitS` on the scene clock, reaches `into` at
 * `landS`, just inside the mark's edge as the mark stands then (it breathes), and settles there until `emitS +
 * durationS`. `seed` picks its sunrise tone. Cycle 0 starts after the first moment, so the Still frame carries no digit.
 */
export function loadingGatheringFlight(index, cycle, origin = loadingMarkOrigin) {
    const seed = cellHash(index, 32);
    const period = gatheringPeriodS * (0.85 + 0.3 * seed);
    const offset = period * ((index + seed) / loadingGatheringDigits);
    const emitS = offset + cycle * period, durationS = period * 0.8;
    const landS = emitS + durationS * planetTravellerLanding;
    const R = loadingMarkRadiusAt(origin, landS);
    const angle = Math.PI * 2 * (index * 0.618 + cycle * 0.382 + seed * 0.1);
    const from = origin.R * (1.5 + 0.3 * cellHash(index, cycle + 7));
    const into = angle + 0.35 + 0.25 * seed;
    // Along its bearing, the first point inside the mark: in its smile and between its ears a digit lands deeper. It
    // lands on the cell holding that point, so it keeps half a cell's diagonal clear of the outline.
    const clear = 0.05 + Math.hypot(...glyphPitch) / 2 / R;
    let reach = 0.9;
    while (reach > 0.2 && outlineDepth(Math.cos(into) * reach, Math.sin(into) * reach, 1) < clear) reach -= 0.05;
    return {
        from: { x: origin.cx + Math.cos(angle) * from, y: origin.cy + Math.sin(angle) * from },
        into: { x: origin.cx + Math.cos(into) * R * reach, y: origin.cy + Math.sin(into) * R * reach },
        offsetS: offset, periodS: period, emitS, landS, durationS, seed,
    };
}

/** The Loading mark's radius `since` its clock started: its resting radius, grown by the breath. */
export function loadingMarkRadiusAt(origin, since) {
    return origin.R + loadingMarkBreathRadius * planetBreathAt(since * PLANET_BREATH_SECONDS / loadingMarkBreathS);
}

/**
 * The Loading mark: the Happier mark drawn as the glyph planet (its light ramp on the dot lattice, its sunrise ink and
 * shading, its halo), breathing (`loadingMarkBreathS`, in step with the brand cycle) while digits drift in from around
 * it and gather into its edge, one after another, for as long as loading lasts. `seconds` is the surface's own
 * clock. Its first moment is the Still frame (the launch poster, reduced motion): the whole mark at rest, no
 * digit in flight. A mark that was not on screen before passes `decodeFromS`, the clock time at which it
 * decodes in through the shared front over `loadingMarkDecodeS`. `tone` greys it in the theme's ink while loading
 * and carries the brand's colour into it on ready; without one it is the colour mark. `pose` lets a moment that carries
 * the mark on (the first-open opening) turn it and look at it cell by cell (`PlanetGlyphOptions.turn` and `.cells`).
 * With a `rhythm` (the small loader's pass, from its owner) a soft crest sweeps the mark from its foot to its top-right
 * corner once per loop; `readyS` (the clock time the app became ready) lets the pass in flight settle and starts no other.
 */
export function createLoadingMarkScene(rhythm) {
    const particles = new Float32Array(loadingGatheringDigits * 8);
    const gathering = travellerGlyphLayer({ particles, ink: 'sunrise', planet: true, alpha: 0.9, fade: true });
    return (seconds, origin = loadingMarkOrigin, digitOpacity = 1, decodeFromS, tone, pose, readyS) => {
        const start = decodeFromS ?? 0;
        const since = Math.max(0, seconds - start);
        const breath = planetBreathAt(since * PLANET_BREATH_SECONDS / loadingMarkBreathS);
        const R = loadingMarkRadiusAt(origin, since);
        for (let index = 0; index < loadingGatheringDigits; index++) {
            const at = index * 8;
            const { offsetS, periodS } = loadingGatheringFlight(index, 0, origin);
            const flight = loadingGatheringFlight(index, Math.max(0, Math.floor((since - offsetS) / periodS)), origin);
            particles[at] = flight.from.x;
            particles[at + 1] = flight.from.y;
            particles[at + 2] = flight.into.x;
            particles[at + 3] = flight.into.y;
            particles[at + 4] = flight.emitS;
            particles[at + 5] = flight.durationS;
            particles[at + 6] = 0;
            particles[at + 7] = flight.seed;
        }
        const geometry = { ...origin, R, rotate: -1.5, halo: loadingMarkHalo, light: loadingMarkLight, glow: 1 + 0.25 * breath };
        const decoding = decodeFromS !== undefined && since < loadingMarkDecodeS;
        const toned = tone ? { tone } : {};
        const sweep = rhythm && loadingMarkSweepAt(rhythm, since, readyS === undefined ? undefined : readyS - start, origin.R);
        const planet = planetGlyphLayer({ geometry, mark: 1, digits: false, retypeTimeS: since, ...toned,
            ...pose?.turn ? { turn: pose.turn } : {}, ...pose?.cells ? { cells: pose.cells } : {}, ...sweep ? { sweep } : {},
            ...decoding ? { assemble: { startS: start, durationS: loadingMarkDecodeS, from: 'centre' } } : {} });
        const digits = { ...gathering, ...toned, presentationTimeS: since, alpha: gathering.alpha * digitOpacity };
        if (!decoding) return [planet, digits];
        const progress = since / loadingMarkDecodeS;
        const reach = R * 1.25;
        const front = frontGlyphLayer({ shape: 'circle', origin: { x: origin.cx, y: origin.cy },
            rect: { x: origin.cx - reach, y: origin.cy - reach, width: reach * 2, height: reach * 2 },
            front: R * assemblyFront(progress), band: R * 0.16, ragged: R * 0.12,
            alpha: 0.5 * (1 - smooth((progress - 0.55) / 0.45)), ink: 'sunrise', mode: 'decode', ...toned });
        return [planet, front, digits];
    };
}

// The Loading mark's sweep (owner, 2026-12-08: the soft crest, soft halo, Slow rhythm, starting behind the decode):
// one crest along the mark's diagonal, foot to top-right, that raises the body's density, retypes it and lifts the halo
// together. Its pace is the small loader's own: the app passes that loader's pass (`rhythm`); the crest's centre
// crosses the mark as fast as the loader's light crosses its dots, once per loader loop.
/** The crest's half-width along the diagonal (0 the foot, 1 the top-right); its gaussian tails fade out by 1.6 ×. */
const sweepHalf = 0.19;
const sweepReach = sweepHalf * 1.6;
/** How often a cell under the crest picks a new neighbouring density, in ms of the loop. */
const sweepRetypeMs = 70;
/** How much the crest lifts the halo's dots past the outline (soft; 1 would flash on the halo's corner). */
const sweepHalo = 0.25;
/** The first crest's centre reaches the foot this long into the decode, crossing the half-built mark. */
export const loadingMarkSweepFootS = 0.35;
/** On ready the pass in flight settles out over this, inside the colour bloom. */
export const loadingMarkSweepSettleS = 0.35;

/**
 * The crest `since` the mark's clock started, or none: before its first pass, and after ready once the pass in flight
 * has settled (a pass that would start after ready never does). `R` is the mark's resting radius, which sets the
 * diagonal the crest crosses.
 */
function loadingMarkSweepAt(rhythm, since, readySince, R) {
    const into = since - (loadingMarkSweepFootS - sweepReach * rhythm.crossingS);
    if (into < 0) return undefined;
    const inLoopMs = (into * 1000) % (rhythm.loopS * 1000);
    let amp = 1;
    if (readySince !== undefined) {
        if (since - inLoopMs / 1000 > readySince) return undefined;
        amp = 1 - smooth((since - readySince) / loadingMarkSweepSettleS);
        if (amp <= 0.001) return undefined;
    }
    return { centre: -sweepReach + inLoopMs / 1000 / rhythm.crossingS, amp, step: Math.floor(inLoopMs / sweepRetypeMs), R };
}
/** The crest's strength `d` along the diagonal from its centre: a gaussian (σ = half / 2), eased to zero by its reach. */
function sweepProfile(d) {
    const x = Math.abs(d) / sweepHalf;
    if (x >= 1.6) return 0;
    return Math.exp(-2 * x * x) * (1 - smooth((x - 1.1) / 0.5));
}
const sweepHash = (a, b, c) => { const s = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453; return s - Math.floor(s); };
/**
 * The crest on one sprite of the mark (`at` in `out`, device px): a ramp glyph steps up to +3 denser (dithered per cell, so a
 * partial step lands on some cells only) and retypes with the crest's own probability; a lattice dot inside the mark
 * brightens a little, one in the halo by more the further past the outline it stands, so the crest dissolves across
 * the edge instead of drawing a rim.
 */
function sweepSprite(out, at, sweep, cx, cy, toward) {
    const ax = out.at[at * 2], ay = out.at[at * 2 + 1];
    const x = ax / out.dpr - cx, y = ay / out.dpr - cy;
    const u = (x - y) / (2 * 1.45 * sweep.R * Math.SQRT2) + 0.5;
    const pr = sweepProfile(u - sweep.centre) * sweep.amp;
    if (pr <= 0.002) return;
    const glyph = out.glyph[at];
    let alpha = out.rgba[at * 4 + 3], push = 0;
    if (glyph >= glyphRampFirstTile && glyph < glyphRampFirstTile + rampLevels) {
        let step = Math.floor(3 * pr + sweepHash(ax, ay, 0.37));
        if (sweepHash(ax, ay, sweep.step + 11) < pr) step += Math.floor(sweepHash(ax, ay, sweep.step) * 4) - 1;
        out.glyph[at] = glyphRampFirstTile + Math.min(rampLevels - 1, Math.max(0, glyph - glyphRampFirstTile + step));
        push = 0.15 * pr;
    } else if (glyph === glyphLatticeTile) {
        const depth = outlineDepth(x / sweep.R, y / sweep.R, 1);
        if (depth > 0) alpha *= 1 + 0.5 * pr;
        else {
            const past = smooth(-depth / 0.14);
            alpha *= 1 + 2.2 * sweepHalo * pr * past;
            push = 0.45 * sweepHalo * pr * past;
        }
    } else return;
    if (push > 0) for (let c = 0; c < 3; c++) out.rgba[at * 4 + c] = Math.round(out.rgba[at * 4 + c] + (toward - out.rgba[at * 4 + c]) * Math.min(1, push));
    out.rgba[at * 4 + 3] = Math.max(0, Math.min(255, Math.round(alpha)));
}

/** The body's retyping cycle: each retyping cell holds a neighbouring density once per cycle, up and down in turn. */
export const planetRetypeCycleS = 4;
const retypeHoldS = 1.1;
const retypeShare = 0.2;
const rampLevels = 10;

/**
 * A body cell's ramp level (1..10) at `seconds` on the scene clock: a share of the cells, each on its own phase, hold
 * the next density up or down for a moment and come back, so the planet reads alive and never as noise. Periodic over
 * two cycles, and at rest at 0 (the Still frame).
 */
export function planetRetypeLevel(i, j, level, seconds) {
    if (cellHash(i + 41, j + 17) >= retypeShare) return level;
    const since = seconds - 0.1 - (planetRetypeCycleS - retypeHoldS - 0.1) * cellHash(i + 5, j + 23);
    const cycle = Math.floor(since / planetRetypeCycleS);
    if (since - cycle * planetRetypeCycleS >= retypeHoldS) return level;
    const up = ((cycle % 2) + 2 + (cellHash(i + 2, j + 3) < 0.5 ? 0 : 1)) % 2 === 0;
    const next = level + (up ? 1 : -1);
    return next < 1 || next > rampLevels ? level + (up ? -1 : 1) : next;
}

function frontEdge(shape, dx, dy, front, ragged, i, j) {
    const distance = shape === 'superellipse' ? Math.sqrt(Math.hypot(dx * dx, dy * dy)) : shape === 'circle' ? Math.hypot(dx, dy) : Math.max(dx, dy);
    return distance - front + (cellHash(i, j) - 0.5) * ragged;
}

function writeSprite(out, x, y, glyph, color, alpha) {
    if (x < 0 || y < 0 || x >= out.width || y >= out.height || alpha <= 0) return;
    const at = out.count++;
    out.at[at * 2] = Math.round(x);
    out.at[at * 2 + 1] = Math.round(y);
    out.glyph[at] = glyph;
    out.rgba[at * 4] = color[0];
    out.rgba[at * 4 + 1] = color[1];
    out.rgba[at * 4 + 2] = color[2];
    out.rgba[at * 4 + 3] = Math.round(clamp(alpha) * 255);
}

function planetPresentation(layer, time) {
    const { geometry, settle, fall, intensity } = layer;
    const progress = settle ? smooth((time - (settle.startS ?? 0)) / settle.durationS) : 1;
    const [dim, glow] = intensityLook[intensity];
    const from = fall?.from;
    const k = from ? smooth((time - (fall.startS ?? 0)) / fall.durationS) : 1;
    return {
        cx: from ? mix(from.cx, geometry.cx, k) : geometry.cx,
        cy: from ? mix(from.cy, geometry.cy, k) : geometry.cy,
        R: from ? mix(from.R, geometry.R, k) : geometry.R,
        spin: geometry.spin ?? REST_SPIN,
        rotate: geometry.rotate,
        light: geometry.light ?? (geometry.reveal === undefined ? restLight : lightForReveal(geometry.reveal)),
        reveal: geometry.reveal ?? 1,
        dim: mix(1, dim, progress) * (geometry.dim ?? 1),
        glow: mix(0.95, glow, progress) * (geometry.glow ?? 1),
        halo: geometry.halo,
        gain: layer.gain ?? 1,
        ring: layer.ring,
        assembly: layer.assemble ? clamp((time - (layer.assemble.startS ?? 0)) / layer.assemble.durationS) : 1,
        radial: layer.assemble?.from === 'centre',
        mark: clamp(layer.mark ?? 0),
        // The turn narrows the body about its centre, as a coin turning away (the first-open opening's turn).
        squeeze: Math.cos(clamp(layer.turn ?? 0) * 0.9),
        cells: layer.cells,
    };
}

// A body in the Happier mark's outline (`mark` 1; between 0 and 1 the outline morphs from the disc): each cell is
// shaded where the planet's sphere holds it, the mark squeezed inside the sphere so its corners stay off the limb, and
// the halo glows by its distance from the outline, outside the mark's silhouette only (its smile and the gap between
// its ears stay open). The mark spans the disc's width.
const markFit = 1.1;
const markSqueeze = 0.72;
const markReach = 1.07;
const markHollow = 12;
/** The mark's corners stand this far from its centre, in the disc's radii (where a decoding front reaches its limb). */
const markCorner = 1.3;
/** How far inside the body's outline a point is, in radii (negative outside); `1 - r` for the disc. */
function outlineDepth(fx, fy, mark) {
    const disc = 1 - Math.hypot(fx, fy);
    if (mark === 0) return disc;
    const mx = fx / markFit, my = fy / markFit;
    const bx = clamp(mx, -markReach, markReach), by = clamp(my, -markReach, markReach);
    const depth = (markSdfAt(bx, by) - Math.hypot(mx - bx, my - by)) * markFit;
    return mark === 1 ? depth : mix(disc, depth, mark);
}
/** The mark's silhouette as the body's clip: its coverage mask, placed over the trace's square at this centre and radius. */
function markClip(cx, cy, R, squeeze = 1) {
    const half = markTraceExtent * markFit * R;
    return { mask: markCoverageMask(), rect: { x: cx - half * squeeze, y: cy - half, width: half * 2 * squeeze, height: half * 2 } };
}
/** How far inside the Loading mark's outline a point is (its offset from the mark's centre in the disc's radii), in radii. */
export const markOutlineDepth = (fx, fy) => outlineDepth(fx, fy, 1);
/** Inside the mark's silhouette, its cutouts included: a rounded square about its outer edge. */
const withinMarkSilhouette = (fx, fy) => (fx / markFit / 0.93) ** 4 + (fy / markFit / 0.93) ** 4 < 1;
/**
 * Where the planet's sphere holds a body point (into `out`): inside, squeezed toward the centre; outside, at its
 * distance from the outline, much further in the mark's cutouts so no halo fills them.
 */
function spherePoint(fx, fy, depth, mark, out) {
    const r = Math.hypot(fx, fy);
    let k = 1;
    if (mark > 0 && r > 0) {
        const away = withinMarkSilhouette(fx, fy) ? -depth * mix(1, markHollow, mark) : -depth;
        k = depth > 0 ? Math.min(mix(1, markSqueeze, mark), 0.995 / r) : (1 + away) / r;
    }
    out[0] = fx * k;
    out[1] = fy * k;
    return out;
}

// The glyph planet (first-open lab, Home's Horizon): each cell takes a glyph from the light ramp by how much light
// it holds, in the planet's own ink, over a faint wash of its body colour. The halo uses the dot lattice alone.
// The intensity's `dim` is the whole planet's opacity. A phone keeps a sparse share of cells, each nudged and dimmed.
export const glyphRampChars = '.\u00b7:-=+*%#@';
export const glyphRampFirstTile = 21 + glyphDotRadii.length;
export const glyphSmallDigitHeight = 0.625;
/** The planet's dot lattice under its glyphs: one dot tile after the ramp, radius in css px. */
export const glyphLatticeTile = glyphRampFirstTile + glyphRampChars.length;
export const glyphLatticeRadius = 1.44;
const latticePitch = 4;
const glyphWash = 0.16;
// The mark's own body reads a step above the halo around it: its wash and lattice dots more present than the halo's
// dots, and in dark a touch whiter, so the shape stands out from the glow while its glyphs stay on top.
const markBodyWash = 0.19;
const markBodyDots = 1.4;
const markBodyLift = { dark: 0.2, light: 0 };
const markWashLift = { dark: 0.08, light: 0 };
const haloReach = 1.8;
const glyphFieldInk = { light: [140, 135, 143], dark: [107, 105, 120] };

// Every glyph that flies or floats is one of the brand's ramp characters (owner, 2026-12-08), never a digit: the regular
// and small tiles 0–9 and 10–19 hold the ramp, as the planet's ramp tiles do at its size. A glyph over a body cell takes
// that cell's own character, so it lands as the very character there; in open space it retypes through the ramp's
// dense half, as the digits it replaces retyped; a decoding band keeps to the ramp's light end.
/** A loose glyph's ramp level (0 '.' … 9 '@') from its retyping digit: the dense half `=+*%#@`. */
const looseLevel = (digit) => 4 + (digit % 6);
/** A decoding band's ramp level past the body: the light end `:-=`. */
const bandLevel = (digit) => 2 + (digit % 3);
/** Home's in-body glyph: a step around the cell's own density, so it still reads as the body retyping. */
const bodyLevel = (amount, digit) => Math.max(3, Math.min(9, Math.round(amount * 9) + (digit % 3) - 1));
/** The ramp level the body drew this frame in the cell under (x, y) device px, or -1. */
function cellLevel(out, grid, x, y) {
    if (!out.rampCell) return -1;
    const i = Math.floor(x / grid.cell[0]), j = Math.floor(y / grid.cell[1]);
    if (i < 0 || j < 0 || i >= grid.cols || j >= grid.rows) return -1;
    const at = out.rampCell[j * grid.cols + i];
    if (at < 0) return -1;
    const level = out.glyph[at] - glyphRampFirstTile;
    return level >= 0 && level < rampLevels ? level : -1;
}

// While the app loads, the Loading mark is grey: the Happier mark as the logo prints, drawn from the theme's ink roles
// (the app passes them in; this package does not know the theme). When the app is ready the brand's colour flows into
// it (`GlyphTone.colour` 0..1). In light the grey body is the primary ink deepened toward black and washed a step more
// than the colour mark's, the mirror of dark's lift toward white (`markBodyLift`), so it stands off the paper as far
// as dark's stands off the night (the owner's light depth, 2026-12-05: body 1.95:1 on the page, glyphs 9.3:1 on it).
const markGreyLight = { deepen: 0.65, wash: 0.24 };
/** How far ahead of the far side the lit side takes colour, along the body's run (warm first, blue last). */
const colourSweep = 0.7;
const mixRgb = (a, b, k) => [Math.round(mix(a[0], b[0], k)), Math.round(mix(a[1], b[1], k)), Math.round(mix(a[2], b[2], k))];
const greyPalettes = new WeakMap();
const tonedPalettes = new WeakMap();
/** The grey mark's palette: body from primary ink on its lit side; halo, shading rose and rim in ink too. */
function greyPalette(theme, ink) {
    let known = greyPalettes.get(ink);
    if (!known) greyPalettes.set(ink, known = {});
    if (known[theme]) return known[theme];
    const { primary, secondary, tertiary, canvas } = ink;
    const light = theme === 'light';
    const deep = mixRgb(primary, [0, 0, 0], markGreyLight.deepen);
    known[theme] = {
        ...PLANET_PALETTES[theme],
        background: canvas,
        body: light ? [[0, deep], [1, deep]] : [[0, primary], [0.45, secondary], [1, mixRgb(tertiary, canvas, 0.35)]],
        halo: light ? [[0, primary], [0.5, secondary], [1, tertiary]] : [[0, secondary], [0.5, tertiary], [1, mixRgb(tertiary, canvas, 0.45)]],
        rose: light ? secondary : tertiary,
        rim: primary,
        markWash: light ? markGreyLight.wash : markBodyWash,
    };
    return known[theme];
}
/** A layer's palette for its tone: grey at 0, the brand's own palette at 1, and between, colour flowing in from the lit side. */
function tonedPalette(theme, tone) {
    const progress = tone.colour;
    if (!(progress < 1)) return PLANET_PALETTES[theme];
    const grey = greyPalette(theme, tone.ink);
    if (progress <= 0) return grey;
    const last = tonedPalettes.get(tone.ink);
    if (last?.theme === theme && last.progress === progress) return last.palette;
    const colour = PLANET_PALETTES[theme];
    const at = (position) => smooth(progress * (1 + colourSweep) - position * colourSweep);
    const resample = (from, to) => Array.from({ length: 25 }, (_, n) => [n / 24, mixRgb(gradient(from, n / 24), gradient(to, n / 24), at(n / 24))]);
    const palette = {
        ...colour,
        background: mixRgb(grey.background, colour.background, smooth(progress)),
        body: resample(grey.body, colour.body),
        halo: resample(grey.halo, colour.halo),
        rose: mixRgb(grey.rose, colour.rose, at(0.5)),
        rim: mixRgb(grey.rim, colour.rim, at(0)),
        markWash: mix(grey.markWash, markBodyWash, smooth(progress)),
    };
    tonedPalettes.set(tone.ink, { theme, progress, palette });
    return palette;
}

/** A cell's glyph ink: dark lifts each colour to full value, light deepens it (the brand's light dot ink). */
function glyphInk(rgb, theme, background, into) {
    const peak = Math.max(rgb[0], rgb[1], rgb[2]);
    const base = glyphFieldInk[theme] ?? glyphFieldInk.dark;
    if (theme === 'light') {
        const k = fadeBetween(Math.hypot(rgb[0] - background[0], rgb[1] - background[1], rgb[2] - background[2]) / 255, 0.02, 0.25);
        for (let c = 0; c < 3; c++) into[c] = Math.round(mix(base[c], clamp(peak - (peak - rgb[c]) * 1.7, 0, 255) * 0.82, k));
    } else {
        const k = fadeBetween(peak / 255, 0.08, 0.4);
        for (let c = 0; c < 3; c++) into[c] = Math.round(mix(base[c], peak > 0 ? rgb[c] * 255 / peak : 0, k));
    }
    return into;
}

// The intensity's `dim` and a moment's `gain` are the planet's opacity: applied when cells are written, so a
// settle or a ripple never re-shades the planet.
function planetBody(out, grid, planet, fade, palette, previous, theme, soft) {
    const shaded = shadePlanetCells(out, grid, planet, fade, palette, previous, theme, soft);
    const opacity = clamp(planet.dim * planet.gain);
    if (shaded.opacity === opacity) return shaded;
    const { rgba } = shaded.body, { wash } = shaded.cells;
    for (let n = 0; n < wash.length; n++) rgba[n * 4 + 3] = Math.round(255 * wash[n] * opacity);
    return { ...shaded, opacity, body: { ...shaded.body } };
}

/** One body cell's look from a layer's `cells`: reset before each call, so an unset field keeps the layer's own. */
const cellLook = { colour: 0, presence: 1, wash: 1 };
const reach = (mark) => mark > 0 ? 2.4 : haloReach + 0.1;

function shadePlanetCells(out, grid, planet, fade, palette, previous, theme, soft) {
    const { cx, cy, R, spin, rotate, light, reveal, glow, assembly, radial, halo, mark, squeeze, cells: look, colourPalette } = planet;
    const { dpr } = out;
    const { cols, rows, cell } = grid;
    const key = [cols, rows, ...cell, cx, cy, R, spin, rotate, ...light, reveal, glow, assembly, radial, mark, squeeze, palette, fade?.from, fade?.to, dpr, out.height, theme, soft];
    // A body looked at cell by cell changes with its moment on every frame: it is shaded afresh.
    if (previous && !look && key.every((value, index) => previous.key[index] === value)) return previous;
    const size = cols * rows;
    const reuse = previous?.body.rgba.length === size * 4;
    const rgba = reuse ? previous.body.rgba : new Uint8Array(size * 4);
    const perCell = 1 + Math.ceil(cell[0] / dpr / latticePitch) * Math.ceil(cell[1] / dpr / latticePitch);
    const reuseCells = reuse && previous.cells.rampGlyph.length === size * perCell;
    const cells = reuseCells ? previous.cells : { light: new Float32Array(size), ink: new Uint8Array(size * 3), base: new Float32Array(size), wash: new Float32Array(size),
        rampAt: new Uint16Array(size * perCell * 2), rampGlyph: new Uint8Array(size * perCell), rampRgba: new Uint8Array(size * perCell * 4), ramp: 0 };
    rgba.fill(0);
    cells.light.fill(0);
    cells.wash.fill(0);
    cells.ramp = 0;
    const sine = Math.sin(-rotate), cosine = Math.cos(-rotate);
    const sample = { palette, light, reveal, spin, glow, breath: 0, reach: 7, bandStrength: 0.35, detail: 1.4 };
    const coloured = look ? { ...sample, palette: colourPalette } : null;
    const edge = Math.hypot(...cell) / (R * dpr);
    // A cell's colour (`cells`): 0 the layer's own palette, 1 the brand's colour, between the two mixed.
    let colour = 0;
    const mixedShade = { rgb: [0, 0, 0], light: 0 };
    const shadeAt = (x, y, i, j) => {
        const rx = x * cosine - y * sine, ry = x * sine + y * cosine;
        if (colour <= 0) return shadePlanetDot(rx, ry, i, j, sample);
        if (colour >= 1) return shadePlanetDot(rx, ry, i, j, coloured);
        const grey = shadePlanetDot(rx, ry, i, j, sample), full = shadePlanetDot(rx, ry, i, j, coloured);
        for (let c = 0; c < 3; c++) mixedShade.rgb[c] = Math.round(mix(grey.rgb[c], full.rgb[c], colour));
        mixedShade.light = grey.light;
        return mixedShade;
    };
    const greyWash = palette.markWash ?? markBodyWash;
    const background = [0, 0, 0];
    const sideLight = (x, y, distance) => distance < 1 ? 1
        : ((x < 0 ? halo.left : halo.right) * x * x + (y < 0 ? halo.top : halo.bottom) * y * y) / (distance * distance);
    const latticeInk = (rgb) => {
        const peak = Math.max(rgb[0], rgb[1], rgb[2]);
        for (let c = 0; c < 3; c++) dot[c] = theme === 'light' ? Math.round(clamp(peak - (peak - rgb[c]) * 1.4, 0, 255)) : rgb[c];
    };
    const ink = [0, 0, 0], dot = [0, 0, 0], bodyDot = [0, 0, 0], at = [0, 0];
    const bodyLift = (markBodyLift[theme] ?? markBodyLift.dark) * mark, washLift = (markWashLift[theme] ?? markWashLift.dark) * mark;
    const liftedDot = () => {
        for (let c = 0; c < 3; c++) bodyDot[c] = Math.round(mix(dot[c], 255, bodyLift));
        return bodyDot;
    };
    const faint = soft ? 0.85 : 0.3;
    const add = (x, y, glyph, colour, alpha) => {
        const r = cells.ramp++;
        cells.rampAt[r * 2] = Math.round(x);
        cells.rampAt[r * 2 + 1] = Math.round(y);
        cells.rampGlyph[r] = glyph;
        cells.rampRgba.set(colour, r * 4);
        cells.rampRgba[r * 4 + 3] = alpha;
    };
    // Only the cells within the halo's reach of the body are shaded (`haloReach` past the disc, the mark's halo past its
    // outline); the rest of the grid stays empty, so a body in a large surface costs what it does in its own box.
    const span = reach(mark) * R;
    const pitchX = cell[0] / dpr, pitchY = cell[1] / dpr;
    const lower = Math.min(rows, Math.ceil((fade?.to ?? out.height / dpr) * dpr / cell[1]), Math.ceil((cy + span) / pitchY) + 1);
    const firstCol = Math.max(0, Math.floor((cx - span) / pitchX) - 1), endCol = Math.min(cols, Math.ceil((cx + span) / pitchX) + 1);
    for (let j = Math.max(0, Math.floor((cy - span) / pitchY) - 1); j < lower; j++) {
        const y = (j + 0.5) * cell[1] / dpr;
        const fy = (y - cy) / R;
        const foot = fade ? 1 - fadeBetween(y, fade.from, fade.to) : 1;
        for (let i = firstCol; i < endCol; i++) {
            const x = (i + 0.5) * cell[0] / dpr;
            const fx = (x - cx) / (R * squeeze);
            const depth = outlineDepth(fx, fy, mark);
            const [sx, sy] = spherePoint(fx, fy, depth, mark, at);
            const distance = Math.hypot(sx, sy);
            if (distance > haloReach) continue;
            let presence = 1;
            if (look) {
                cellLook.colour = palette === colourPalette ? 1 : 0;
                cellLook.presence = 1;
                cellLook.wash = 1;
                look(fx, fy, cellLook);
                colour = clamp(cellLook.colour);
                presence = clamp(cellLook.presence);
                if (presence <= 0) continue;
            }
            const shade = shadeAt(sx, sy, i, j);
            const appearance = assembly === 1 ? 1 : radial
                // Behind a front leaving the centre: a cell resolves as the front passes it, the halo with the limb.
                ? fadeBetween(assemblyFront(assembly) - Math.min(mark > 0 ? Math.hypot((x - cx) / R, fy) / mix(1, markCorner, mark) : distance, 1)
                    - (cellHash(i, j) - 0.5) * 0.12, 0, 0.12)
                : fadeBetween(assembly, cellHash(i, j) * 0.8, cellHash(i, j) * 0.8 + 0.2) * fadeBetween(assembly, 0, 0.12);
            const n = j * cols + i;
            const inside = depth > 0;
            // The wash texture covers the cells inside or straddling the body's outline, its painter clip trimming the
            // limb (the disc, or the mark's own silhouette); while the outline morphs between them there is no exact
            // clip, so the wash covers only cells well inside it, the texture's filtering reaching to its outline.
            if (depth >= (mark > 0 && mark < 1 ? edge / 3 : -edge)) {
                // Extend the phone's surface ink into the texture samples straddling the limb.
                // The painter clips the circle after filtering. Halo ink here would bleed back into the body.
                let bodyRgb = shade.rgb;
                if (soft && !inside && mark === 0) {
                    const limbSample = (1 - 0.5 / (R * dpr)) / distance;
                    bodyRgb = shadeAt(sx * limbSample, sy * limbSample, i, j).rgb;
                }
                if (washLift > 0) bodyRgb = bodyRgb.map((channel) => Math.round(mix(channel, 255, washLift)));
                rgba.set(bodyRgb, n * 4);
                cells.wash[n] = mix(glyphWash, mix(greyWash, markBodyWash, colour), mark) * appearance * presence * (look ? clamp(cellLook.wash) : 1);
            }
            const amount = shade.light * sideLight(sx, sy, distance);
            // A phone cell crossing the circle, or any cell crossing the mark's outline, contains surface and halo
            // dots. Sample them at their own positions so the density transition follows the outline at the lattice pitch.
            const crossesLimb = (soft || mark > 0) && Math.abs(depth) <= edge / 2;
            if (amount < 0.04 && !crossesLimb) continue;
            const base = appearance * foot * presence;
            latticeInk(shade.rgb);
            const left = i * cell[0] / dpr, top = j * cell[1] / dpr;
            const dotAlpha = Math.round(255 * clamp(base * faint));
            const bodyDotAlpha = Math.round(255 * clamp(base * faint * mix(1, markBodyDots, mark)));
            if (dotAlpha > 0) {
                for (let dy = Math.ceil(top / latticePitch - 0.5); (dy + 0.5) * latticePitch < top + cell[1] / dpr; dy++) {
                    for (let dx = Math.ceil(left / latticePitch - 0.5); (dx + 0.5) * latticePitch < left + cell[0] / dpr; dx++) {
                        const dotX = (dx + 0.5) * latticePitch, dotY = (dy + 0.5) * latticePitch;
                        const threshold = BAYER[(dy & 3) * 4 + (dx & 3)] + 0.02;
                        let within = inside;
                        if (crossesLimb) {
                            const dotFx = (dotX - cx) / (R * squeeze), dotFy = (dotY - cy) / R;
                            const dotDepth = outlineDepth(dotFx, dotFy, mark);
                            const [x, y] = spherePoint(dotFx, dotFy, dotDepth, mark, at);
                            const sample = shadeAt(x, y, dx, dy);
                            const dotLight = sample.light * sideLight(x, y, Math.hypot(x, y));
                            if (dotLight < 0.04 || dotLight <= threshold) continue;
                            latticeInk(sample.rgb);
                            within = dotDepth > 0;
                        } else if (amount <= threshold) continue;
                        if (mark > 0 && within) add(dotX * dpr, dotY * dpr, glyphLatticeTile, liftedDot(), bodyDotAlpha);
                        else add(dotX * dpr, dotY * dpr, glyphLatticeTile, dot, dotAlpha);
                    }
                }
            }
            // A mark's glyphs stand clear of its outline, so its clipped body draws the edge; the disc's sit on its limb.
            if (depth <= mark * edge / 8 || amount < 0.04) continue;
            for (let c = 0; c < 3; c++) background[c] = colour > 0 ? Math.round(mix(palette.background[c], colourPalette.background[c], colour)) : palette.background[c];
            glyphInk(shade.rgb, theme, background, ink);
            cells.light[n] = amount;
            cells.base[n] = base;
            cells.ink.set(ink, n * 3);
            const level = Math.floor(amount ** 1.6 * 10.999);
            if (level < 1) continue;
            let px = (i + 0.5) * cell[0], py = (j + 0.5) * cell[1], keep = 1;
            if (soft) {
                if (cellHash(i + 13, j + 29) >= 0.3) continue;
                px += (cellHash(i + 3, j + 7) - 0.5) * 0.22 * cell[0];
                py += (cellHash(i + 11, j + 5) - 0.5) * 0.22 * cell[1];
                keep = 0.45 + 0.55 * cellHash(i + 19, j + 2);
            }
            const alpha = Math.round(255 * clamp(base * keep));
            if (alpha > 0) add(px, py, glyphRampFirstTile + level - 1, ink, alpha);
        }
    }
    const former = previous?.body;
    const fadeMask = fade ? former?.fadeMask?.height === out.height && former.fade?.from === fade.from * dpr && former.fade.to === fade.to * dpr
        ? former.fadeMask : makeFadeMask(out, fade) : null;
    return {
        key,
        cells,
        opacity: NaN,
        // A mark's clip circle holds the whole mark; the mark clips its body to its own silhouette, as crisp as the disc.
        body: { rgba, cols, rows, disc: { cx: cx * dpr, cy: cy * dpr, R: R * mix(1, markCorner + 0.2, mark) * dpr }, fade: fade && { from: fade.from * dpr, to: fade.to * dpr }, fadeMask,
            clip: mark === 1 ? markClip(cx * dpr, cy * dpr, R * dpr, squeeze) : null },
    };
}

function makeFadeMask(out, fade) {
    const width = 8 * Math.max(1, Math.round(2 * out.dpr));
    const height = out.height;
    const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
    orderedFade(rgba, width, height, fade.from, fade.to, out.dpr);
    return { rgba, width, height };
}

function samplePlanet(out, grid, layer, time, theme, palette, previous) {
    const planet = planetPresentation(layer, time);
    if (planet.cells) planet.colourPalette = PLANET_PALETTES[theme];
    const body = planetBody(out, grid, planet, layer.fade, palette, previous, theme, layer.soft === true);
    const { cells, opacity } = body;
    const retypeS = layer.retypeTimeS;
    const [cellW, cellH] = grid.cell;
    for (let r = 0; r < cells.ramp; r++) {
        const alpha = Math.round(cells.rampRgba[r * 4 + 3] * opacity);
        if (alpha <= 0 || out.count >= out.glyph.length) continue;
        const at = out.count++;
        const x = cells.rampAt[r * 2], y = cells.rampAt[r * 2 + 1];
        let glyph = cells.rampGlyph[r];
        if (retypeS !== undefined && glyph >= glyphRampFirstTile && glyph < glyphRampFirstTile + rampLevels) {
            glyph = glyphRampFirstTile - 1 + planetRetypeLevel(Math.floor(x / cellW), Math.floor(y / cellH), glyph - glyphRampFirstTile + 1, retypeS);
        }
        out.at[at * 2] = x;
        out.at[at * 2 + 1] = y;
        out.glyph[at] = glyph;
        if (out.rampCell) out.rampCell[Math.floor(y / cellH) * grid.cols + Math.floor(x / cellW)] = at;
        out.rgba[at * 4] = cells.rampRgba[r * 4];
        out.rgba[at * 4 + 1] = cells.rampRgba[r * 4 + 1];
        out.rgba[at * 4 + 2] = cells.rampRgba[r * 4 + 2];
        out.rgba[at * 4 + 3] = alpha;
    }
    if (planet.ring) samplePlanetRing(out, grid, planet, palette, layer.fade);
    if (!layer.digits) return body;
    // Home's digits: a sparse share of the lit cells in the planet's ink, a share of them retyping each step.
    const { cell, cols } = grid;
    const step = Math.floor((layer.digitTimeS ?? time) / glyphDigitStepS);
    const ink = out.ink;
    for (let n = 0; n < cells.light.length; n++) {
        const amount = cells.light[n];
        if (amount === 0) continue;
        const i = n % cols, j = (n - i) / cols;
        if (cellHash(i + 31, j + 7) >= 0.42) continue;
        const local = cellHash(i + 9, j + 2) < 0.35 ? step : 0;
        const digit = Math.floor(cellHash(i + local * 7 + 3, j - local * 13) * 10);
        const alpha = fadeBetween(amount, 0.05, 0.35) * 0.55 * cells.base[n] * opacity;
        ink[0] = cells.ink[n * 3]; ink[1] = cells.ink[n * 3 + 1]; ink[2] = cells.ink[n * 3 + 2];
        if (alpha >= 0.012) writeSprite(out, (i + 0.5) * cell[0], (j + 0.5) * cell[1], glyphRampFirstTile + bodyLevel(amount, digit), ink, alpha);
    }
    return body;
}

function samplePlanetRing(out, grid, planet, palette, foot) {
    const x0 = planet.cx * out.dpr, y0 = planet.cy * out.dpr;
    const reach = Math.hypot(Math.max(Math.abs(x0), Math.abs(out.width - x0)), Math.max(Math.abs(y0), Math.abs(out.height - y0))) * 0.9;
    const [cellW, cellH] = grid.cell;
    const progress = planet.ring.progress;
    const { radius, band, fade } = rippleRingGeometry(progress, reach, cellH, out.dpr);
    const rowEnd = Math.min(grid.rows, Math.ceil((foot?.to ?? out.height / out.dpr) * out.dpr / cellH));
    const step = Math.floor(progress * 4);
    for (let j = 0; j < rowEnd; j++) {
        const y = (j + 0.5) * cellH;
        const footFade = foot ? 1 - fadeBetween(y / out.dpr, foot.from, foot.to) : 1;
        for (let i = 0; i < grid.cols; i += 2) {
            const x = (i + 0.5) * cellW;
            const depth = radius - Math.hypot(x - x0, y - y0);
            if (depth <= 0 || depth >= band || cellHash(i + 93, j) > 0.78) continue;
            const profile = Math.sin(Math.PI * Math.pow(1 - depth / band, 0.7));
            const ink = gradient(palette.body, 0.55 + 0.3 * cellHash(i + 95, j), out.ink);
            writeSprite(out, x, y, looseLevel(digitOf(i, j, step)), ink, profile * fade * 0.95 * footFade);
        }
    }
}

// A planet traveller is one of the planet's own characters, set at its glyph size in its glyph ink: quieter while it
// travels, it reaches the planet's cell holding its endpoint at `planetTravellerLanding` of its flight and settles
// there into the body as that cell's own character. The body's glyph in that cell gives way as it arrives and returns
// as it settles, so one character holds the cell at a time.
function sampleTravellers(out, grid, layer, time, theme, palette) {
    if (layer.stepMorphProgress !== undefined) {
        sampleStepTravellers(out, layer, time, palette);
        return;
    }
    const { particles, ink, small, planet, alpha = 1, fade } = layer;
    const [cellW, cellH] = grid.cell;
    const tileBase = planet ? glyphRampFirstTile : small ? 10 : 0;
    for (let i = 0; i < particles.length; i += 8) {
        const emit = particles[i + 4], duration = particles[i + 5];
        if (time < emit || time > emit + duration) continue;
        const p = duration === 0 ? 1 : clamp((time - emit) / duration);
        const envelope = !fade ? 1 : planet
            ? smooth(p / 0.25) * mix(0.45, 1, smooth(p / planetTravellerLanding)) * (1 - smooth((p - planetTravellerLanding) / (1 - planetTravellerLanding)))
            : smooth(p / 0.25) * (1 - smooth((p - 0.6) / 0.4));
        if (envelope <= 0) continue;
        let toX = particles[i + 2], toY = particles[i + 3];
        if (planet) {
            toX = (Math.floor(toX * out.dpr / cellW) + 0.5) * cellW / out.dpr;
            toY = (Math.floor(toY * out.dpr / cellH) + 0.5) * cellH / out.dpr;
        }
        const flown = planet ? Math.min(1, p / planetTravellerLanding) : p;
        const travel = smooth(flown);
        const x = mix(particles[i], toX, travel);
        const y = mix(particles[i + 1], toY, travel) - Math.sin(Math.PI * flown) * particles[i + 6];
        const tone = particles[i + 7];
        const color = ink === 'sunrise' ? gradient(palette.body, tone, out.ink) : ink;
        const opacity = alpha * envelope * (color[3] ?? 255) / 255;
        // It retypes as it travels and holds its character once it lands: a planet traveller its landing cell's, any
        // other the character of the body cell it is over.
        const typed = planet && flown >= 1 ? emit + duration * planetTravellerLanding : time;
        const own = planet ? cellLevel(out, grid, toX * out.dpr, toY * out.dpr) : cellLevel(out, grid, x * out.dpr, y * out.dpr);
        writeSprite(out, x * out.dpr, y * out.dpr, (own >= 0 ? own : looseLevel(digitOf(i, 0, Math.floor(typed * 6)))) + tileBase,
            planet ? glyphInk(color, theme, palette.background, out.ink) : color, opacity);
        const held = planet && out.rampCell && toX * out.dpr < out.width && toY * out.dpr < out.height
            ? out.rampCell[Math.floor(toY * out.dpr / cellH) * grid.cols + Math.floor(toX * out.dpr / cellW)] : -1;
        if (held >= 0) {
            const yields = smooth((flown - 0.8) / 0.2) * (1 - smooth((p - planetTravellerLanding) / (1 - planetTravellerLanding)));
            out.rgba[held * 4 + 3] = Math.round(out.rgba[held * 4 + 3] * (1 - yields));
        }
    }
}

const criticalDamping = (p) => 1 - (1 + 6.6 * p) * Math.exp(-6.6 * p);
const criticalEnd = criticalDamping(1);

function writeStepTraveller(out, p, glyph, color, alpha, left, top, dx, dy, bow, lift) {
    const arc = Math.sin(Math.PI * p);
    const x = left + dx * p - dy * bow * arc;
    const y = top + dy * p + (dx * bow - lift) * arc;
    writeSprite(out, x * out.dpr, y * out.dpr, glyph, color, alpha);
}

function sampleStepTravellers(out, layer, time, palette) {
    const { particles, ink, small, stepMorphProgress: progress } = layer;
    const envelope = clamp(progress / 0.05) * (1 - clamp((progress - 0.82) / 0.15));
    const tick = Math.floor(time * 6);
    for (let i = 0; i < particles.length; i += 8) {
        const start = particles[i + 4], duration = particles[i + 5];
        const p = criticalDamping(clamp((time - start) / duration)) / criticalEnd;
        const seed = particles[i + 7];
        const color = ink === 'sunrise' ? gradient(palette.body, seed, out.ink) : ink;
        const alpha = (small ? mix(0.95, 0.45, p) : 0.45) * envelope * (0.75 + 0.25 * seed) * (color[3] ?? 255) / 255;
        if (alpha < 0.01) continue;
        const left = particles[i], top = particles[i + 1];
        const dx = particles[i + 2] - left, dy = particles[i + 3] - top;
        const length = Math.hypot(dx, dy) || 1;
        const bow = (seed - 0.5) * Math.min(80, length * 0.25) / length;
        const lift = particles[i + 6];
        const glyph = looseLevel(digitOf(Math.round(left), Math.round(top), tick)) + 10;
        if (small && p > 0.04 && p < 0.96) {
            writeStepTraveller(out, Math.max(0, p - 0.07), glyph, color, alpha * 0.45, left, top, dx, dy, bow, lift);
            writeStepTraveller(out, Math.max(0, p - 0.14), glyph, color, alpha * 0.2, left, top, dx, dy, bow, lift);
        }
        writeStepTraveller(out, p, glyph, color, alpha, left, top, dx, dy, bow, lift);
    }
}

function sampleFront(out, grid, layer, time, palette) {
    const { rect, origin, shape, front, band, ragged, alpha, ink, mode, inkMap, cover, climbProgress, sparse } = layer;
    const area = rect ?? { x: 0, y: 0, width: out.width / out.dpr, height: out.height / out.dpr };
    const ox = origin?.x ?? area.x + area.width / 2, oy = origin?.y ?? area.y + area.height / 2;
    const [dw, dh] = grid.cell;
    const step = Math.floor(time * 6);
    for (let j = 0; j < grid.rows; j++) {
        const y = (j + 0.5) * dh / out.dpr;
        if (y < area.y || y >= area.y + area.height) continue;
        for (let i = 0; i < grid.cols; i++) {
            const x = (i + 0.5) * dw / out.dpr;
            if (x < area.x || x >= area.x + area.width) continue;
            const mapped = inkMap && j < inkMap.rows && i < inkMap.cols ? inkMap.rgba[(j * inkMap.cols + i) * 4 + 3] / 255 : 0;
            const inkWeight = inkMap ? mapped : 1;
            if (inkWeight === 0 && !cover) continue;
            const edge = shape === 'horizontal' ? front - y + (cellHash(i, j) - 0.5) * ragged
                : frontEdge(shape, Math.abs(x - ox), Math.abs(y - oy), front, ragged, i, j);
            if (mode === 'decode' && cover && edge >= 0) writeSprite(out, x * out.dpr, y * out.dpr, 20, cover, (cover[3] ?? 255) / 255);
            if (inkWeight === 0) continue;
            if (climbProgress !== undefined && inkWeight > 0 && cellHash(i, j) < 0.42) {
                const seed = cellHash(i, j + 7);
                const encounter = 0.55 * (1 - (y + 90) / (area.y + area.height + 310));
                const travel = (climbProgress - encounter) / 0.45;
                if (travel > 0 && travel < 1) {
                    const rise = (y + 80) * (0.55 + 0.45 * seed) * travel ** 1.4;
                    const color = ink === 'sunrise' ? gradient(palette.body, y / (out.height / out.dpr), out.ink) : ink;
                    writeSprite(out, (x + (seed - 0.5) * 6 * travel) * out.dpr, (y - rise) * out.dpr,
                        looseLevel(digitOf(i, j, step)), color, 0.32 * Math.sin(Math.PI * travel) * (0.6 + 0.4 * seed) * inkWeight);
                }
            }
            if (sparse) {
                // The opening climb: nothing ahead of the leading rows, then a sparse share of cells that thins away
                // behind the front, so the page shows through just behind it. `into` runs 0 → 2.4 across the band.
                const into = (1 - edge / band) * 1.2;
                if (into <= 0 || into >= 2.4 || cellHash(i + 5, j + 9) >= 0.45 || cellHash(i + 77, j + 13) >= clamp(into) ** 0.7) continue;
                const color = ink === 'sunrise' ? gradient(palette.body, y / (out.height / out.dpr), out.ink) : ink;
                const fade = smooth(into / 0.6) * (1 - smooth((into - 1.2) / 1.2)) * mix(1, 0.65, smooth(into - 0.35));
                writeSprite(out, x * out.dpr, y * out.dpr, looseLevel(digitOf(i, j, step)), color,
                    alpha * fade * mix(0.72, 1.3, cellHash(i + 7, j + 29)) * inkWeight);
                continue;
            }
            const frontAmount = Math.max(0, 1 - Math.abs(edge) / band);
            if (frontAmount <= 0) continue;
            const color = ink === 'sunrise' ? gradient(palette.body, y / (out.height / out.dpr), out.ink) : ink;
            const amount = alpha * (climbProgress === undefined ? frontAmount : frontAmount ** 2 * (3 - 2 * frontAmount)) * inkWeight;
            // A decoding band over a body cell shows the character it is resolving; past the body, the ramp's light end.
            const own = mode === 'decode' ? cellLevel(out, grid, x * out.dpr, y * out.dpr) : -1;
            writeSprite(out, x * out.dpr, y * out.dpr, own >= 0 ? own : mode === 'decode' ? bandLevel(digitOf(i, j, step)) : looseLevel(digitOf(i, j, step)), color, amount);
        }
    }
}

export function inkMapFromBoxes(boxes, grid) {
    const rgba = new Uint8Array(grid.cols * grid.rows * 4);
    const [w, h] = grid.cell;
    for (const box of boxes) {
        const left = Math.max(0, Math.floor(box.x / w));
        const top = Math.max(0, Math.floor(box.y / h));
        const right = Math.min(grid.cols, Math.ceil((box.x + box.width) / w));
        const bottom = Math.min(grid.rows, Math.ceil((box.y + box.height) / h));
        for (let y = top; y < bottom; y++) {
            for (let x = left; x < right; x++) {
                const at = (y * grid.cols + x) * 4;
                rgba[at] = box.ink[0];
                rgba[at + 1] = box.ink[1];
                rgba[at + 2] = box.ink[2];
                rgba[at + 3] = box.ink[3] ?? 255;
            }
        }
    }
    return { rgba, cols: grid.cols, rows: grid.rows };
}

export function inkMapFromImage(pixels, grid) {
    const rgba = new Uint8Array(grid.cols * grid.rows * 4);
    for (let j = 0; j < grid.rows; j++) {
        const y = Math.min(pixels.height - 1, Math.floor((j + 0.5) * pixels.height / grid.rows));
        for (let i = 0; i < grid.cols; i++) {
            const x = Math.min(pixels.width - 1, Math.floor((i + 0.5) * pixels.width / grid.cols));
            const at = (j * grid.cols + i) * 4;
            const source = (y * pixels.width + x) * 4;
            rgba.set(pixels.data.subarray(source, source + 4), at);
        }
    }
    return { rgba, cols: grid.cols, rows: grid.rows };
}

/** One sampler per surface owns reusable sprite storage. Its frames live until the next sample. */
export function createGlyphFrameSampler() {
    let storage = { at: new Uint16Array(0), glyph: new Uint8Array(0), rgba: new Uint8Array(0) };
    // The planet's ramp sprite in each cell this frame, so a landing traveller can take its cell over.
    let rampCell = new Int32Array(0);
    const ink = [0, 0, 0];
    // Each planet layer of a frame (a dissolving mark over the planet it falls into) keeps its own shading between frames.
    const previousBodies = [];
    const sampleField = createGlyphFieldSampler();
    return function sample(scene, { time = 0 } = {}) {
        const { dpr, theme, view, layers } = scene;
        const width = Math.round(view.w * dpr), height = Math.round(view.h * dpr);
        const cell = (scene.cell ?? glyphPitch).map((pitch) => Math.max(1, Math.round(pitch * dpr)));
        const cols = Math.ceil(width / cell[0]), rows = Math.ceil(height / cell[1]);
        const grid = { cell, cols, rows, origin: [0, 0] };
        const capacity = layers.reduce((sum, layer) => {
            if (layer.kind === 'field') return sum;
            if (layer.kind === 'placed') return sum + layer.cells.length / 7;
            if (layer.kind === 'traveller') return sum + layer.particles.length / 8 * (layer.small && layer.stepMorphProgress !== undefined ? 3 : 1);
            if (layer.kind === 'planet') return sum + cols * rows * ((layer.ring ? 3 : 2) + Math.ceil(cell[0] / dpr / latticePitch) * Math.ceil(cell[1] / dpr / latticePitch));
            return sum + cols * rows * (layer.kind === 'front' && (layer.cover || layer.climbProgress !== undefined) ? 2 : 1);
        }, 0);
        if (capacity > storage.glyph.length) storage = { at: new Uint16Array(capacity * 2), glyph: new Uint8Array(capacity), rgba: new Uint8Array(capacity * 4) };
        const out = { ...storage, ink, dpr, width, height, count: 0, rampCell: null };
        const palette = PLANET_PALETTES[theme];
        const paletteOf = (layer) => layer.tone ? tonedPalette(theme, layer.tone) : palette;
        let body;
        let field;
        let planets = 0;
        // The Loading mark's sweep runs over everything drawn from its body on: body, decode band and gathering glyphs.
        let swept = null, sweptFrom = 0;
        for (const layer of layers) {
            if (layer.kind === 'field') field = layer;
            if (layer.kind === 'placed') {
                const { cells } = layer;
                for (let p = 0; p < cells.length; p += 7) {
                    ink[0] = cells[p + 3]; ink[1] = cells[p + 4]; ink[2] = cells[p + 5];
                    writeSprite(out, cells[p] * dpr, cells[p + 1] * dpr, cells[p + 2], ink, cells[p + 6]);
                }
            }
            if (layer.kind === 'planet') {
                // Glyphs flying over or decoding into a body take its cells' characters (`cellLevel`).
                if (layers.some((other) => other.kind === 'traveller' || (other.kind === 'front' && other.mode === 'decode'))) {
                    if (rampCell.length < cols * rows) rampCell = new Int32Array(cols * rows);
                    out.rampCell = rampCell.fill(-1, 0, cols * rows);
                }
                if (layer.sweep) { swept = layer; sweptFrom = out.count; }
                body = previousBodies[planets] = samplePlanet(out, grid, layer, time, theme, paletteOf(layer), previousBodies[planets]);
                planets++;
            }
            if (layer.kind === 'traveller') sampleTravellers(out, grid, layer, layer.presentationTimeS ?? time, theme, paletteOf(layer));
            if (layer.kind === 'front') sampleFront(out, grid, layer, time, paletteOf(layer));
        }
        previousBodies.length = planets;
        if (swept) {
            const toward = theme === 'dark' ? 255 : 0;
            for (let n = sweptFrom; n < out.count; n++) sweepSprite(out, n, swept.sweep, swept.geometry.cx, swept.geometry.cy, toward);
        }
        const { count, at, rgba, glyph } = out;
        return { width, height, grid, sprites: { at: at.subarray(0, count * 2), rgba: rgba.subarray(0, count * 4), glyph: glyph.subarray(0, count) }, body: body?.body ?? null, field: sampleField(field, time, width, height, dpr, theme, palette) };
    };
}

/** Static consumers own their single frame. */
export function glyphFrame(scene, motion) {
    return createGlyphFrameSampler()(scene, motion);
}
