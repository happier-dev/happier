import { PLANET_BREATH_SECONDS, PLANET_PALETTES, PLANET_SAMPLER, PLANET_SCENE_RENDERER, planetBreathAt, shadePlanetDot, shadePlanetDotDual } from './planet.mjs';
import { orderedFade, rippleRingGeometry } from './atmosphere.mjs';
import { createGlyphFieldSampler, glyphDotRadii } from './glyph-field.mjs';
export { fieldDotLayer, glyphFieldDurationS, glyphDotRadii, glyphFieldPhase, glyphFieldTrailCell, glyphFieldTrailLifeS, glyphFieldRippleLifeS } from './glyph-field.mjs';
import { markCoverageMask, markSdfField, markTraceExtent, markTraceSize } from './glyph-mark.mjs';

const { gradient, lightForReveal, REST_SPIN, BAYER } = PLANET_SAMPLER;
const { sceneHash: cellHash, digitAtStep: digitOf } = PLANET_SCENE_RENDERER;
const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const mix = (a, b, progress) => a + (b - a) * progress;
const smooth = (value) => { const k = clamp(value); return k * k * (3 - 2 * k); };
const fadeBetween = (value, from, to) => smooth((value - from) / (to - from));
/** A radial assembly's front, in planet radii, at assembly progress 0..1 (eased out, a little past the limb). */
const assemblyFront = (progress) => { const om = 1 - clamp(progress); return 1.2 * (1 - om * om); };
const intensityLook = { quiet: [0.42, 0.7], calm: [0.66, 0.8], full: [1, 0.95] };
const homeFieldLook = { quiet: 0.5, calm: 0.7, full: 1 };

/** Home's dot field strength: quieter with the planet's intensity, and quieter again on a phone. */
export function homeFieldStrength(intensity, { phone = false } = {}) {
    return homeFieldLook[intensity] * (phone ? 0.5 : 0.6);
}
const restLight = lightForReveal(1);
export const glyphPitch = [8, 16];
const HALF_PITCH_DIAG = Math.hypot(glyphPitch[0], glyphPitch[1]) / 2;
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

const gatheringOffsets = new Float64Array(loadingGatheringDigits);
const gatheringPeriods = new Float64Array(loadingGatheringDigits);
for (let index = 0; index < loadingGatheringDigits; index++) {
    const seed = cellHash(index, 32);
    const period = gatheringPeriodS * (0.85 + 0.3 * seed);
    gatheringPeriods[index] = period;
    gatheringOffsets[index] = period * ((index + seed) / loadingGatheringDigits);
}

/**
 * One gathering digit's flight on its `cycle`: it leaves `from` at `emitS` on the scene clock, reaches `into` at
 * `landS`, just inside the mark's edge as the mark stands then (it breathes), and settles there until `emitS +
 * durationS`. `seed` picks its sunrise tone. Cycle 0 starts after the first moment, so the Still frame carries no digit.
 */
export function loadingGatheringFlight(index, cycle, origin = loadingMarkOrigin) {
    const seed = cellHash(index, 32);
    const period = index >= 0 && index < loadingGatheringDigits ? gatheringPeriods[index] : gatheringPeriodS * (0.85 + 0.3 * seed);
    const offset = index >= 0 && index < loadingGatheringDigits ? gatheringOffsets[index] : period * ((index + seed) / loadingGatheringDigits);
    const emitS = offset + cycle * period, durationS = period * 0.8;
    const landS = emitS + durationS * planetTravellerLanding;
    const R = loadingMarkRadiusAt(origin, landS);
    const angle = Math.PI * 2 * (index * 0.618 + cycle * 0.382 + seed * 0.1);
    const from = origin.R * (1.5 + 0.3 * cellHash(index, cycle + 7));
    const into = angle + 0.35 + 0.25 * seed;
    // Along its bearing, the first point inside the mark: in its smile and between its ears a digit lands deeper. It
    // lands on the cell holding that point, so it keeps half a cell's diagonal clear of the outline.
    const clear = 0.05 + HALF_PITCH_DIAG / R;
    const cosInto = Math.cos(into), sinInto = Math.sin(into);
    let reach = 0.9;
    while (reach > 0.2 && outlineDepthMark1(cosInto * reach, sinInto * reach) < clear) reach -= 0.05;
    return {
        from: { x: origin.cx + Math.cos(angle) * from, y: origin.cy + Math.sin(angle) * from },
        into: { x: origin.cx + cosInto * R * reach, y: origin.cy + sinInto * R * reach },
        offsetS: offset, periodS: period, emitS, landS, durationS, seed,
    };
}

function writeGatheringFlight(particles, at, index, cycle, origin) {
    const seed = cellHash(index, 32);
    const period = gatheringPeriods[index];
    const offset = gatheringOffsets[index];
    const emitS = offset + cycle * period;
    const durationS = period * 0.8;
    const landS = emitS + durationS * planetTravellerLanding;
    const R = loadingMarkRadiusAt(origin, landS);
    const angle = Math.PI * 2 * (index * 0.618 + cycle * 0.382 + seed * 0.1);
    const from = origin.R * (1.5 + 0.3 * cellHash(index, cycle + 7));
    const into = angle + 0.35 + 0.25 * seed;
    const clear = 0.05 + HALF_PITCH_DIAG / R;
    const cosInto = Math.cos(into), sinInto = Math.sin(into);
    let reach = 0.9;
    while (reach > 0.2 && outlineDepthMark1(cosInto * reach, sinInto * reach) < clear) reach -= 0.05;
    particles[at] = origin.cx + Math.cos(angle) * from;
    particles[at + 1] = origin.cy + Math.sin(angle) * from;
    particles[at + 2] = origin.cx + cosInto * R * reach;
    particles[at + 3] = origin.cy + sinInto * R * reach;
    particles[at + 4] = emitS;
    particles[at + 5] = durationS;
    particles[at + 6] = 0;
    particles[at + 7] = seed;
}

/** The Loading mark's radius `since` its clock started: its resting radius, grown by the breath. */
export function loadingMarkRadiusAt(origin, since) {
    return origin.R + loadingMarkBreathRadius * planetBreathAt(since * PLANET_BREATH_SECONDS / loadingMarkBreathS);
}

/**
 * A mark coming closer (owner 12-11): its origin `k` (0..1) of the way from where it stands (`from`) to its place
 * (`to`), decelerating to a stop (quadratic out). The kernel draws it at that origin, so its radius grows on the same
 * glyph grid rather than its raster scaling.
 */
export function loadingMarkApproachAt(from, to, k) {
    const om = 1 - clamp(k);
    const e = 1 - om * om;
    if (e >= 1) return { cx: to.cx, cy: to.cy, R: to.R };
    return { cx: mix(from.cx, to.cx, e), cy: mix(from.cy, to.cy, e), R: mix(from.R, to.R, e) };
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
 * `options.passAtS` (owner 12-11, the first-open opening and the website intro): after ready the mark draws exactly one
 * more pass, its crest's centre at the foot at `passAtS` on the mark's clock. `options.decodeS` sets how long its decode
 * takes (the opening's calmer gather); default `loadingMarkDecodeS`.
 */
export function createLoadingMarkScene(rhythm, options) {
    const passAtS = options?.passAtS;
    const decodeS = options?.decodeS ?? loadingMarkDecodeS;
    const particles = new Float32Array(loadingGatheringDigits * 8);
    const cachedCycles = new Int32Array(loadingGatheringDigits).fill(-1);
    let cachedCx = NaN, cachedCy = NaN, cachedR = NaN;
    const gathering = travellerGlyphLayer({ particles, ink: 'sunrise', planet: true, alpha: 0.9, fade: true });
    return (seconds, origin = loadingMarkOrigin, digitOpacity = 1, decodeFromS, tone, pose, readyS) => {
        const start = decodeFromS ?? 0;
        const since = Math.max(0, seconds - start);
        const breath = planetBreathAt(since * PLANET_BREATH_SECONDS / loadingMarkBreathS);
        const R = loadingMarkRadiusAt(origin, since);
        if (origin.cx !== cachedCx || origin.cy !== cachedCy || origin.R !== cachedR) {
            cachedCx = origin.cx;
            cachedCy = origin.cy;
            cachedR = origin.R;
            cachedCycles.fill(-1);
        }
        for (let index = 0; index < loadingGatheringDigits; index++) {
            const cycle = Math.max(0, Math.floor((since - gatheringOffsets[index]) / gatheringPeriods[index]));
            if (cycle === cachedCycles[index]) continue;
            cachedCycles[index] = cycle;
            writeGatheringFlight(particles, index * 8, index, cycle, origin);
        }
        const geometry = { ...origin, R, rotate: -1.5, halo: loadingMarkHalo, light: loadingMarkLight, glow: 1 + 0.25 * breath };
        const decoding = decodeFromS !== undefined && since < decodeS;
        const sweep = rhythm && loadingMarkSweepAt(rhythm, since, readyS === undefined ? undefined : readyS - start, origin.R, passAtS === undefined ? undefined : passAtS - start);
        const planet = { kind: 'planet', geometry, mark: 1, digits: false, retypeTimeS: since, intensity: 'full' };
        if (tone) planet.tone = tone;
        if (pose?.turn) planet.turn = pose.turn;
        if (pose?.cells) planet.cells = pose.cells;
        if (sweep) planet.sweep = sweep;
        if (decoding) planet.assemble = { startS: start, durationS: decodeS, from: 'centre' };
        const digits = { kind: 'traveller', particles, ink: 'sunrise', planet: true, alpha: gathering.alpha * digitOpacity, fade: true, presentationTimeS: since };
        if (tone) digits.tone = tone;
        if (!decoding) return [planet, digits];
        const progress = since / decodeS;
        const reach = R * 1.25;
        const front = {
            kind: 'front', shape: 'circle', origin: { x: origin.cx, y: origin.cy },
            rect: { x: origin.cx - reach, y: origin.cy - reach, width: reach * 2, height: reach * 2 },
            front: R * assemblyFront(progress), band: R * 0.16, ragged: R * 0.12,
            alpha: 0.5 * (1 - smooth((progress - 0.55) / 0.45)), ink: 'sunrise', mode: 'decode',
        };
        if (tone) front.tone = tone;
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
 * diagonal the crest crosses. With `passSince`, after ready the one pass whose centre reaches the foot then crosses at
 * full strength (it wins over a pass still settling).
 */
function loadingMarkSweepAt(rhythm, since, readySince, R, passSince) {
    if (passSince !== undefined && readySince !== undefined) {
        const intoPass = since - (passSince - sweepReach * rhythm.crossingS);
        if (intoPass >= 0 && intoPass < (1 + 2 * sweepReach) * rhythm.crossingS)
            return { centre: -sweepReach + intoPass / rhythm.crossingS, amp: 1, step: Math.floor(intoPass * 1000 / sweepRetypeMs), R };
    }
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
/**
 * The crest across all sprites drawn from the swept body on (`sweptFrom`..`out.count`, device px): hoists loop-invariant
 * diagonal bounds, skips sprites outside the crest's reach before touching profile, hashes or SDF, and shares the
 * coordinate terms across the three per-cell hashes.
 */
let sweepPrStamp = new Int32Array(0);
let sweepPrVal = new Float64Array(0);
let sweepStampId = 0;
let sweepColStamp = new Int32Array(0);
let sweepColIdx = new Int32Array(0);
let sweepColDx2 = new Float64Array(0);
let sweepColStampId = 0;

function applySweepPass(out, sweptFrom, sweep, cx, cy, toward) {
    const count = out.count;
    if (sweptFrom >= count) return;
    const amp = sweep.amp;
    if (amp <= 0.002) return;
    const sweepR = sweep.R;
    const dpr = out.dpr;
    const denom = 2 * 1.45 * sweepR * Math.SQRT2;
    const centre = sweep.centre;
    // Exact upper bound on `|d|` where `exp(-2*(|d|/sweepHalf)^2) * amp > 0.002` and `|d|/sweepHalf < 1.6`.
    const maxX = Math.min(1.6, Math.sqrt(-0.5 * Math.log(0.002 / amp)));
    const activeReach = maxX * sweepHalf + 1e-6;
    const diagHalf = activeReach * denom * dpr;
    const diagCentre = ((centre - 0.5) * denom + (cx - cy)) * dpr;
    const diagLo = diagCentre - diagHalf;
    const diagHi = diagCentre + diagHalf;
    if (diagLo >= out.width || diagHi <= -out.height) return;
    const outAt = out.at;
    const outGlyph = out.glyph;
    const outRgba = out.rgba;
    const step = sweep.step;
    const cDither = 0.37 * 74.7;
    const cRetypeGate = (step + 11) * 74.7;
    const cRetypeDelta = step * 74.7;
    const rampEnd = glyphRampFirstTile + rampLevels;
    // When dpr is 1 or 2 and (cx, cy) are integers, (ax/dpr - cx) - (ay/dpr - cy) is bit-identical to
    // (ax - ay)/dpr - (cx - cy), so every sprite on the same integer diagonal `ax - ay` shares one `pr`.
    const diffBase = Math.floor(diagLo);
    const diffSpan = Math.ceil(diagHi) - diffBase + 1;
    const useDiagCache = (dpr === 1 || dpr === 2) && Number.isInteger(cx) && Number.isInteger(cy) && diffSpan > 0 && diffSpan <= 8192;
    let stampId = 0;
    if (useDiagCache) {
        if (sweepPrStamp.length < diffSpan) {
            sweepPrStamp = new Int32Array(diffSpan);
            sweepPrVal = new Float64Array(diffSpan);
            sweepStampId = 0;
        }
        stampId = ++sweepStampId;
        if (stampId === 0x7fffffff) {
            sweepPrStamp.fill(0);
            stampId = sweepStampId = 1;
        }
    }
    const cxMinusCy = cx - cy;
    const sdf = markSdfField();
    const outW = out.width;
    let colStampId = 0;
    if (outW > 0 && outW <= 8192) {
        if (sweepColStamp.length < outW) {
            sweepColStamp = new Int32Array(outW);
            sweepColIdx = new Int32Array(outW);
            sweepColDx2 = new Float64Array(outW);
            sweepColStampId = 0;
        }
        colStampId = ++sweepColStampId;
        if (colStampId === 0x7fffffff) {
            sweepColStamp.fill(0);
            colStampId = sweepColStampId = 1;
        }
    }
    let prevAy = -1;
    let prevRowOff = 0;
    let prevDy2 = 0;
    for (let at = sweptFrom; at < count; at++) {
        const at2 = at * 2;
        const ax = outAt[at2], ay = outAt[at2 + 1];
        const diff = ax - ay;
        if (diff <= diagLo || diff >= diagHi) continue;
        let pr;
        if (useDiagCache) {
            const slot = diff - diffBase;
            if (sweepPrStamp[slot] === stampId) {
                pr = sweepPrVal[slot];
            } else {
                const u = ((dpr === 1 ? diff : diff * 0.5) - cxMinusCy) / denom + 0.5;
                const d = u - centre;
                const sx = (d < 0 ? -d : d) / sweepHalf;
                if (sx >= 1.6) {
                    pr = 0;
                } else {
                    let tail = 1;
                    if (sx > 1.1) {
                        const tk = (sx - 1.1) / 0.5;
                        tail = 1 - tk * tk * (3 - 2 * tk);
                    }
                    pr = Math.exp(-2 * sx * sx) * tail * amp;
                }
                sweepPrStamp[slot] = stampId;
                sweepPrVal[slot] = pr;
            }
        } else {
            const x0 = ax / dpr - cx, y0 = ay / dpr - cy;
            const u = (x0 - y0) / denom + 0.5;
            const d = u - centre;
            const sx = (d < 0 ? -d : d) / sweepHalf;
            if (sx >= 1.6) continue;
            let tail = 1;
            if (sx > 1.1) {
                const tk = (sx - 1.1) / 0.5;
                tail = 1 - tk * tk * (3 - 2 * tk);
            }
            pr = Math.exp(-2 * sx * sx) * tail * amp;
        }
        if (pr <= 0.002) continue;
        const glyph = outGlyph[at];
        const at4 = at * 4;
        let alpha = outRgba[at4 + 3], push = 0;
        if (glyph >= glyphRampFirstTile && glyph < rampEnd) {
            const ab = ax * 127.1 + ay * 311.7;
            const s1 = Math.sin(ab + cDither) * 43758.5453;
            let delta = Math.floor(3 * pr + (s1 - Math.floor(s1)));
            const s2 = Math.sin(ab + cRetypeGate) * 43758.5453;
            if (s2 - Math.floor(s2) < pr) {
                const s3 = Math.sin(ab + cRetypeDelta) * 43758.5453;
                delta += Math.floor((s3 - Math.floor(s3)) * 4) - 1;
            }
            const next = glyph - glyphRampFirstTile + delta;
            outGlyph[at] = glyphRampFirstTile + (next < 0 ? 0 : next >= rampLevels ? rampLevels - 1 : next);
            push = 0.15 * pr;
        } else if (glyph === glyphLatticeTile) {
            if (ay !== prevAy) {
                prevAy = ay;
                const y = (dpr === 1 ? ay : dpr === 2 ? ay * 0.5 : ay / dpr) - cy;
                const my = y / sweepR / markFit;
                const by = my < -markReach ? -markReach : my > markReach ? markReach : my;
                const dy = my - by;
                prevDy2 = dy * dy;
                prevRowOff = Math.round((by + markTraceExtent) / markSdfSpan * markSdfMax) * markTraceSize;
            }
            let depth;
            if (colStampId > 0 && ax < outW) {
                let colIdx, dx2;
                if (sweepColStamp[ax] === colStampId) {
                    colIdx = sweepColIdx[ax];
                    dx2 = sweepColDx2[ax];
                } else {
                    const x = (dpr === 1 ? ax : dpr === 2 ? ax * 0.5 : ax / dpr) - cx;
                    const mx = x / sweepR / markFit;
                    const bx = mx < -markReach ? -markReach : mx > markReach ? markReach : mx;
                    const dx = mx - bx;
                    dx2 = dx * dx;
                    colIdx = Math.round((bx + markTraceExtent) / markSdfSpan * markSdfMax);
                    sweepColStamp[ax] = colStampId;
                    sweepColIdx[ax] = colIdx;
                    sweepColDx2[ax] = dx2;
                }
                const val = sdf[prevRowOff + colIdx];
                depth = (dx2 === 0 && prevDy2 === 0 ? val : val - Math.sqrt(dx2 + prevDy2)) * markFit;
            } else {
                const x = ax / dpr - cx;
                depth = outlineDepthMark1Row(x / sweepR, prevRowOff, prevDy2, sdf);
            }
            if (depth > 0) alpha *= 1 + 0.5 * pr;
            else {
                const pk = -depth / 0.14;
                const past = pk >= 1 ? 1 : pk <= 0 ? 0 : pk * pk * (3 - 2 * pk);
                alpha *= 1 + 2.2 * sweepHalo * pr * past;
                push = 0.45 * sweepHalo * pr * past;
            }
        } else continue;
        if (push > 0) {
            const k = push < 1 ? push : 1;
            outRgba[at4] = Math.round(outRgba[at4] + (toward - outRgba[at4]) * k);
            outRgba[at4 + 1] = Math.round(outRgba[at4 + 1] + (toward - outRgba[at4 + 1]) * k);
            outRgba[at4 + 2] = Math.round(outRgba[at4 + 2] + (toward - outRgba[at4 + 2]) * k);
        }
        const rounded = Math.round(alpha);
        outRgba[at4 + 3] = rounded < 0 ? 0 : rounded > 255 ? 255 : rounded;
    }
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
    const at4 = at * 4;
    out.rgba[at4] = color[0];
    out.rgba[at4 + 1] = color[1];
    out.rgba[at4 + 2] = color[2];
    out.rgba[at4 + 3] = Math.round(clamp(alpha) * 255);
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
const markSqueezeSafeR2 = 1.9097; // < (0.995 / markSqueeze)^2 = 1.9097704...
const markSdfSpan = 2 * markTraceExtent;
const markSdfMax = markTraceSize - 1;
/** The mark's corners stand this far from its centre, in the disc's radii (where a decoding front reaches its limb). */
const markCorner = 1.3;
function outlineDepthMark1(fx, fy) {
    const my = fy / markFit;
    const by = my < -markReach ? -markReach : my > markReach ? markReach : my;
    const dy = my - by;
    const rowOff = Math.round((by + markTraceExtent) / markSdfSpan * markSdfMax) * markTraceSize;
    return outlineDepthMark1Row(fx, rowOff, dy * dy, markSdfField());
}
function outlineDepthMark1Row(fx, rowOff, dy2, sdf) {
    const mx = fx / markFit;
    if (mx >= -markReach && mx <= markReach) {
        const col = Math.round((mx + markTraceExtent) / markSdfSpan * markSdfMax);
        const val = sdf[rowOff + col];
        return (dy2 === 0 ? val : val - Math.sqrt(dy2)) * markFit;
    }
    const bx = mx < -markReach ? -markReach : markReach;
    const dx = mx - bx;
    const col = Math.round((bx + markTraceExtent) / markSdfSpan * markSdfMax);
    return (sdf[rowOff + col] - Math.sqrt(dx * dx + dy2)) * markFit;
}
/** How far inside the body's outline a point is, in radii (negative outside); `1 - r` for the disc. */
function outlineDepth(fx, fy, mark) {
    if (mark === 0) return 1 - Math.sqrt(fx * fx + fy * fy);
    const depth = outlineDepthMark1(fx, fy);
    return mark === 1 ? depth : mix(1 - Math.sqrt(fx * fx + fy * fy), depth, mark);
}
/** The mark's silhouette as the body's clip: its coverage mask, placed over the trace's square at this centre and radius. */
function markClip(cx, cy, R, squeeze = 1) {
    const half = markTraceExtent * markFit * R;
    return { mask: markCoverageMask(), rect: { x: cx - half * squeeze, y: cy - half, width: half * 2 * squeeze, height: half * 2 } };
}
/** How far inside the Loading mark's outline a point is (its offset from the mark's centre in the disc's radii), in radii. */
export const markOutlineDepth = (fx, fy) => outlineDepthMark1(fx, fy);
/** Inside the mark's silhouette, its cutouts included: a rounded square about its outer edge. */
function withinMarkSilhouette(fx, fy) {
    const ax = fx / markFit / 0.93;
    if (ax <= -1 || ax >= 1) return false;
    const ay = fy / markFit / 0.93;
    if (ay <= -1 || ay >= 1) return false;
    const ax2 = ax * ax, ay2 = ay * ay;
    return ax2 * ax2 + ay2 * ay2 < 1;
}
/**
 * Where the planet's sphere holds a body point (into `out`), returning its sphere distance: inside, squeezed toward the
 * centre; outside, at its distance from the outline, much further in the mark's cutouts so no halo fills them.
 */
function spherePointDistance(fx, fy, depth, mark, out, maxDist) {
    if (mark === 0) {
        const r = Math.sqrt(fx * fx + fy * fy);
        out[0] = fx;
        out[1] = fy;
        return r;
    }
    if (depth <= 0) {
        if (fx === 0 && fy === 0) {
            out[0] = 0;
            out[1] = 0;
            return 0;
        }
        if (1 - depth > maxDist) return 1 - depth;
        const away = withinMarkSilhouette(fx, fy) ? -depth * (mark === 1 ? markHollow : mix(1, markHollow, mark)) : -depth;
        const d = 1 + away;
        if (d > maxDist) return d;
        const r = Math.sqrt(fx * fx + fy * fy);
        const k = d / r;
        out[0] = fx * k;
        out[1] = fy * k;
        return d;
    }
    const r = Math.sqrt(fx * fx + fy * fy);
    if (r === 0) {
        out[0] = 0;
        out[1] = 0;
        return 0;
    }
    const squeezeMark = mark === 1 ? markSqueeze : mix(1, markSqueeze, mark);
    const limit = 0.995 / r;
    const k = squeezeMark < limit ? squeezeMark : limit;
    out[0] = fx * k;
    out[1] = fy * k;
    return r * k;
}
/**
 * Specialized `mark === 1` sphere projection using precomputed silhouette test and skipping `Math.sqrt`
 * for interior points where `r² < (0.995 / markSqueeze)²` (callers only need `distance < 1` for interior `mark === 1`).
 */
function spherePointDistanceMark1(fx, fy, depth, out, maxDist, inSil) {
    if (depth <= 0) {
        if (fx === 0 && fy === 0) {
            out[0] = 0;
            out[1] = 0;
            return 0;
        }
        if (1 - depth > maxDist) return 1 - depth;
        const d = 1 + (inSil ? -depth * markHollow : -depth);
        if (d > maxDist) return d;
        const r = Math.sqrt(fx * fx + fy * fy);
        const k = d / r;
        out[0] = fx * k;
        out[1] = fy * k;
        return d;
    }
    const r2 = fx * fx + fy * fy;
    if (r2 === 0) {
        out[0] = 0;
        out[1] = 0;
        return 0;
    }
    if (r2 < markSqueezeSafeR2) {
        out[0] = fx * markSqueeze;
        out[1] = fy * markSqueeze;
        return 0.5;
    }
    const r = Math.sqrt(r2);
    const limit = 0.995 / r;
    const k = markSqueeze < limit ? markSqueeze : limit;
    out[0] = fx * k;
    out[1] = fy * k;
    return r * k;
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
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const bayerThreshold = Float64Array.from(BAYER, (v) => v + 0.02);
const minBayerThreshold = 0.5 / 16 + 0.02;
const maxBayerThreshold = 15.5 / 16 + 0.02;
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
// it (`GlyphTone.colour` 0..1). Grey means greyscale, the logo before colour (owner, 2026-12-27, lab
// loading-mark-logo-1227 C + H2): in light the body is the logo's own plate, solid, from its lit corner to its deep one
// and shaded toward that deep end rather than the page; the glyphs over it take the page's colour, as the logo's do.
// Halo dots around it stay ink on the paper. When colour comes, the plate clears first (`logoPlateHandoff`): the wash
// and the glyphs reach the colour mark's in the first part of the window, and the colour follows, so no dull mix of
// the dark plate and the colours shows.
const logoPlate = { lit: [0x3b, 0x38, 0x43], deep: [0x18, 0x17, 0x1c] };
const logoPlateHandoff = { clearEnd: 0.35, colourFrom: 0.15 };
/** The plate's clear (wash, shade end) for a colour progress. */
const plateClear = (progress) => smooth(progress / logoPlateHandoff.clearEnd);
/** How far the plate's glyphs have turned from the page's colour to their ink. */
const plateGlyph = (progress) => Math.min(1, progress / logoPlateHandoff.clearEnd);
/** The colour's own progress once the plate has started clearing. */
const plateColour = (progress) => clamp((progress - logoPlateHandoff.colourFrom) / (1 - logoPlateHandoff.colourFrom));
/** How far ahead of the far side the lit side takes colour, along the body's run (warm first, blue last). */
const colourSweep = 0.7;
const mixRgb = (a, b, k) => [Math.round(mix(a[0], b[0], k)), Math.round(mix(a[1], b[1], k)), Math.round(mix(a[2], b[2], k))];
/** Moves `into` toward `to` by `k` in place (sRGB): a glyph ink easing to the grey mark's own, with no OKLab on frames. */
const mixInto = (into, to, k) => {
    if (!(k > 0)) return;
    into[0] = Math.round(mix(into[0], to[0], k)); into[1] = Math.round(mix(into[1], to[1], k)); into[2] = Math.round(mix(into[2], to[2], k));
};
// Grey → colour (owner 12-11): blended in OKLab with the lightness leading and the chroma rising on the target's own hue,
// so the middle is a pale version of the colour arriving, never the dark, brown or khaki middle an sRGB mix passes.
/** How strongly the lightness leads: it has moved `1 − (1 − k)^lead` of the way while the hue has moved `k`. */
const blendLightLead = 4;
const blendFrom = [0, 0, 0], blendTo = [0, 0, 0];
const SRGB_INT_TO_LINEAR = Float64Array.from({ length: 256 }, (_, i) => {
    const c = i / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
const srgbToLinear = (c) => {
    const ci = c | 0;
    if (ci === c && ci >= 0 && ci <= 255) return SRGB_INT_TO_LINEAR[ci];
    c /= 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const exactLinearToSrgb = (c) => Math.round(255 * clamp(c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
const LINEAR_TO_SRGB_BUCKETS = 8192;
const LINEAR_TO_SRGB_LUT = new Int16Array(LINEAR_TO_SRGB_BUCKETS);
for (let i = 0; i < LINEAR_TO_SRGB_BUCKETS; i++) {
    const lo = exactLinearToSrgb(i / LINEAR_TO_SRGB_BUCKETS);
    const hi = exactLinearToSrgb((i + 1) / LINEAR_TO_SRGB_BUCKETS);
    LINEAR_TO_SRGB_LUT[i] = lo === hi ? lo : -1;
}
const linearToSrgb = (c) => {
    if (!(c > 0)) return 0;
    if (c >= 1) return 255;
    const mapped = LINEAR_TO_SRGB_LUT[(c * LINEAR_TO_SRGB_BUCKETS) | 0];
    if (mapped >= 0) return mapped;
    return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
};
const oklabIntKeys = new Int32Array(256).fill(-1);
const oklabIntLab = new Float64Array(256 * 3);
function toOklab(rgb, out) {
    const r0 = rgb[0], g0 = rgb[1], b0 = rgb[2];
    const ri = r0 | 0, gi = g0 | 0, bi = b0 | 0;
    if (ri === r0 && gi === g0 && bi === b0 && (ri | gi | bi) >= 0 && ri <= 255 && gi <= 255 && bi <= 255) {
        const key = (ri << 16) | (gi << 8) | bi;
        const slot = (Math.imul(key, 2654435761) >>> 24) & 255;
        const o = slot * 3;
        if (oklabIntKeys[slot] === key) {
            out[0] = oklabIntLab[o];
            out[1] = oklabIntLab[o + 1];
            out[2] = oklabIntLab[o + 2];
            return out;
        }
        const r = SRGB_INT_TO_LINEAR[ri], g = SRGB_INT_TO_LINEAR[gi], b = SRGB_INT_TO_LINEAR[bi];
        let l, m, s;
        if (ri === gi && gi === bi) {
            l = m = s = Math.cbrt(r);
        } else {
            l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
            m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
            s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
        }
        out[0] = oklabIntLab[o] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
        out[1] = oklabIntLab[o + 1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
        out[2] = oklabIntLab[o + 2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
        oklabIntKeys[slot] = key;
        return out;
    }
    const r = srgbToLinear(r0);
    let l, m, s;
    if (r0 === g0 && g0 === b0) {
        l = m = s = Math.cbrt(r);
    } else {
        const g = srgbToLinear(g0), b = srgbToLinear(b0);
        l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
        m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
        s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    }
    out[0] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
    out[1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    out[2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    return out;
}
function blendOklabValues(Lg, Ag, Bg, Lc, Ac, Bc, k, into) {
    const kL = 1 - (1 - k) ** blendLightLead;
    const L = Lg + (Lc - Lg) * kL;
    const A = Ag + (Ac - Ag) * k;
    const B = Bg + (Bc - Bg) * k;
    const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
    const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
    const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
    into[0] = linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s);
    into[1] = linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s);
    into[2] = linearToSrgb(-0.0041960017 * l - 0.7034186807 * m + 1.707614701 * s);
    return into;
}
let lastGreyR = NaN, lastGreyG = NaN, lastGreyB = NaN;
let lastColR = NaN, lastColG = NaN, lastColB = NaN;
/** Blends `grey` toward `colour` by `k` (0..1) into `into` (integer sRGB): the one grey → colour path of the Loading mark. */
export function blendTone(grey, colour, k, into) {
    if (!(k > 0)) { into[0] = grey[0]; into[1] = grey[1]; into[2] = grey[2]; return into; }
    if (k >= 1) { into[0] = colour[0]; into[1] = colour[1]; into[2] = colour[2]; return into; }
    const gr = grey[0], gg = grey[1], gb = grey[2];
    if (gr !== lastGreyR || gg !== lastGreyG || gb !== lastGreyB) {
        lastGreyR = gr; lastGreyG = gg; lastGreyB = gb;
        toOklab(grey, blendFrom);
    }
    const cr = colour[0], cg = colour[1], cb = colour[2];
    if (cr !== lastColR || cg !== lastColG || cb !== lastColB) {
        lastColR = cr; lastColG = cg; lastColB = cb;
        toOklab(colour, blendTo);
    }
    return blendOklabValues(blendFrom[0], blendFrom[1], blendFrom[2], blendTo[0], blendTo[1], blendTo[2], k, into);
}
/**
 * A glyph drawn twice while it changes ink (its grey copy fading as its colour copy rises by `k`): the grey copy's
 * weight. In light the grey ink is the deep one, so it leaves first by the blend's lightness lead; in dark it is already
 * light and the cross-fade stays linear.
 */
export function blendToneGreyWeight(theme, k) {
    const rest = 1 - clamp(k);
    return theme === 'light' ? rest ** blendLightLead : rest;
}
const blendRgb = (a, b, k) => blendTone(a, b, k, [0, 0, 0]);
const greyPalettes = new WeakMap();
const tonedPalettes = new WeakMap();
const tonedStopCaches = new WeakMap();
const TONED_STOP_COUNT = 25;
function precomputeStopPairs(fromStops, toStops) {
    const greyRgb = new Array(TONED_STOP_COUNT);
    const colRgb = new Array(TONED_STOP_COUNT);
    const greyLab = new Float64Array(TONED_STOP_COUNT * 3);
    const colLab = new Float64Array(TONED_STOP_COUNT * 3);
    const tmpLab = [0, 0, 0];
    for (let n = 0; n < TONED_STOP_COUNT; n++) {
        const pos = n / 24;
        const g = gradient(fromStops, pos);
        const c = gradient(toStops, pos);
        greyRgb[n] = [g[0], g[1], g[2]];
        colRgb[n] = [c[0], c[1], c[2]];
        toOklab(g, tmpLab);
        greyLab[n * 3] = tmpLab[0]; greyLab[n * 3 + 1] = tmpLab[1]; greyLab[n * 3 + 2] = tmpLab[2];
        toOklab(c, tmpLab);
        colLab[n * 3] = tmpLab[0]; colLab[n * 3 + 1] = tmpLab[1]; colLab[n * 3 + 2] = tmpLab[2];
    }
    return { greyRgb, colRgb, greyLab, colLab };
}
function getTonedStopCache(theme, ink, grey, colour) {
    let byTheme = tonedStopCaches.get(ink);
    if (!byTheme) tonedStopCaches.set(ink, byTheme = {});
    if (byTheme[theme]) return byTheme[theme];
    const labPair = (g, c) => ({
        gRgb: [g[0], g[1], g[2]],
        cRgb: [c[0], c[1], c[2]],
        gLab: toOklab(g, [0, 0, 0]),
        cLab: toOklab(c, [0, 0, 0]),
    });
    const cached = {
        body: precomputeStopPairs(grey.body, colour.body),
        halo: precomputeStopPairs(grey.halo, colour.halo),
        background: labPair(grey.background, colour.background),
        rose: labPair(grey.rose, colour.rose),
        rim: labPair(grey.rim, colour.rim),
    };
    byTheme[theme] = cached;
    return cached;
}
function blendCachedLabPair(pair, k) {
    if (!(k > 0)) return pair.gRgb;
    if (k >= 1) return pair.cRgb;
    return blendOklabValues(pair.gLab[0], pair.gLab[1], pair.gLab[2], pair.cLab[0], pair.cLab[1], pair.cLab[2], k, [0, 0, 0]);
}
function resampleCachedStops(stops, progress) {
    const out = new Array(TONED_STOP_COUNT);
    const { greyRgb, colRgb, greyLab, colLab } = stops;
    const base = progress * (1 + colourSweep);
    for (let n = 0; n < TONED_STOP_COUNT; n++) {
        const pos = n / 24;
        const k = smooth(base - pos * colourSweep);
        let rgb;
        if (!(k > 0)) {
            rgb = greyRgb[n];
        } else if (k >= 1) {
            rgb = colRgb[n];
        } else {
            const o = n * 3;
            rgb = blendOklabValues(greyLab[o], greyLab[o + 1], greyLab[o + 2], colLab[o], colLab[o + 1], colLab[o + 2], k, [0, 0, 0]);
        }
        out[n] = [pos, rgb];
    }
    return out;
}
/** The grey mark's palette: body from primary ink on its lit side; halo, shading rose and rim in ink too. */
function greyPalette(theme, ink) {
    let known = greyPalettes.get(ink);
    if (!known) greyPalettes.set(ink, known = {});
    if (known[theme]) return known[theme];
    // Clone potentially frozen RGB tuples into plain arrays so V8 keeps planet.mjs gradient/shadePlanetDot ICs monomorphic.
    const primary = [ink.primary[0], ink.primary[1], ink.primary[2]];
    const secondary = [ink.secondary[0], ink.secondary[1], ink.secondary[2]];
    const tertiary = [ink.tertiary[0], ink.tertiary[1], ink.tertiary[2]];
    const canvas = [ink.canvas[0], ink.canvas[1], ink.canvas[2]];
    const light = theme === 'light';
    known[theme] = {
        ...PLANET_PALETTES[theme],
        background: canvas,
        body: light ? [[0, [...logoPlate.lit]], [1, [...logoPlate.deep]]] : [[0, primary], [0.45, secondary], [1, mixRgb(tertiary, canvas, 0.35)]],
        halo: light ? [[0, primary], [0.5, secondary], [1, tertiary]] : [[0, secondary], [0.5, tertiary], [1, mixRgb(tertiary, canvas, 0.45)]],
        rose: light ? [...logoPlate.lit] : tertiary,
        rim: primary,
        markWash: light ? 1 : markBodyWash,
        markGlyph: light ? canvas : undefined,
        plateShade: light ? [...logoPlate.deep] : undefined,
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
    const cached = getTonedStopCache(theme, tone.ink, grey, colour);
    const pSmooth = smooth(progress);
    // A logo plate clears first and the colour follows; a sphere takes colour and wash on one clock.
    const plate = grey.plateShade;
    const p = plate ? plateColour(progress) : progress;
    const clear = plate ? plateClear(progress) : pSmooth;
    const base = p * (1 + colourSweep);
    const palette = {
        ...colour,
        background: blendCachedLabPair(cached.background, pSmooth),
        body: resampleCachedStops(cached.body, p),
        halo: resampleCachedStops(cached.halo, p),
        rose: blendCachedLabPair(cached.rose, smooth(base - 0.5 * colourSweep)),
        rim: blendCachedLabPair(cached.rim, smooth(base)),
        markWash: mix(grey.markWash, markBodyWash, clear),
        markGlyph: grey.markGlyph,
        markGlyphProgress: plate ? plateGlyph(progress) : progress,
        plateShade: plate ? mixRgb(plate, colour.background, clear) : undefined,
    };
    tonedPalettes.set(tone.ink, { theme, progress, palette });
    return palette;
}

/** A cell's glyph ink: dark lifts each colour to full value, light deepens it (the brand's light dot ink). */
function glyphInk(rgb, theme, background, into) {
    const r0 = rgb[0], r1 = rgb[1], r2 = rgb[2];
    const peak = r0 > r1 ? (r0 > r2 ? r0 : r2) : (r1 > r2 ? r1 : r2);
    const base = glyphFieldInk[theme] ?? glyphFieldInk.dark;
    if (theme === 'light') {
        const dr = r0 - background[0], dg = r1 - background[1], db = r2 - background[2];
        const k = fadeBetween(Math.sqrt(dr * dr + dg * dg + db * db) / 255, 0.02, 0.25);
        into[0] = Math.round(mix(base[0], clamp(peak - (peak - r0) * 1.7, 0, 255) * 0.82, k));
        into[1] = Math.round(mix(base[1], clamp(peak - (peak - r1) * 1.7, 0, 255) * 0.82, k));
        into[2] = Math.round(mix(base[2], clamp(peak - (peak - r2) * 1.7, 0, 255) * 0.82, k));
    } else {
        const k = fadeBetween(peak / 255, 0.08, 0.4);
        const scale = peak > 0 ? 255 / peak : 0;
        into[0] = Math.round(mix(base[0], r0 * scale, k));
        into[1] = Math.round(mix(base[1], r1 * scale, k));
        into[2] = Math.round(mix(base[2], r2 * scale, k));
    }
    return into;
}

// The intensity's `dim` and a moment's `gain` are the planet's opacity: applied when cells are written, so a
// settle or a ripple never re-shades the planet.
function planetBody(out, grid, planet, fade, palette, previous, theme, soft) {
    const opacity = clamp(planet.dim * planet.gain);
    const shaded = shadePlanetCells(out, grid, planet, fade, palette, previous, theme, soft, opacity);
    if (shaded.opacity === opacity) return shaded;
    const { rgba, cols } = shaded.body;
    const { wash, row0, row1, col0, col1 } = shaded.cells;
    for (let j = row0; j < row1; j++) {
        const rowOff = j * cols;
        for (let i = col0; i < col1; i++) {
            const n = rowOff + i;
            rgba[n * 4 + 3] = Math.round(255 * wash[n] * opacity);
        }
    }
    return { ...shaded, opacity, body: { ...shaded.body } };
}

/** One body cell's look from a layer's `cells`: reset before each call, so an unset field keeps the layer's own. */
const cellLook = { colour: 0, presence: 1, wash: 1 };
const reach = (mark) => mark > 0 ? 2.4 : haloReach + 0.1;
/** A cell between grey and colour: its blended shade, and the two ends it came from (for its glyph's ink). */
const shadeMixed = { rgb: [0, 0, 0], light: 0, grey: [0, 0, 0], full: [0, 0, 0] };
const shadeInkGrey = [0, 0, 0], shadeInkFull = [0, 0, 0];
const cellInkGrey = [0, 0, 0], cellInkFull = [0, 0, 0];
const shadeOut = { rgb: [0, 0, 0], lit: false, light: 0 };
const shadeOutFull = { rgb: [0, 0, 0], lit: false, light: 0 };
const shadeLimbOut = { rgb: [0, 0, 0], lit: false, light: 0 };
const shadeAuxOut = { rgb: [0, 0, 0], lit: false, light: 0 };
const shadeInk = [0, 0, 0];
const shadeDot = [0, 0, 0];
const shadeAtPt = [0, 0];
// Reusable per-frame column and per-row lattice dot geometry caches for `mark === 1`.
const maxHaloDistByBayer = new Float64Array(16);
let cellColCap = 64;
let cellColFx = new Float64Array(cellColCap);
let cellColSdf = new Int32Array(cellColCap);
let cellColDx2 = new Float64Array(cellColCap);
let cellColInSilX = new Uint8Array(cellColCap);
let cellColAx4 = new Float64Array(cellColCap);
let cellColDxStart = new Int32Array(cellColCap);
let cellColDxEnd = new Int32Array(cellColCap);
let dotRowCap = 8;
let dotRowPyShift = new Int32Array(dotRowCap);
let dotRowPyRound = new Int32Array(dotRowCap);
let dotRowBayer = new Int32Array(dotRowCap);
let dotColCap = 128;
let dotColFx = new Float64Array(dotColCap);
let dotColSdf = new Int32Array(dotColCap);
let dotColDx2 = new Float64Array(dotColCap);
let dotColInSilX = new Uint8Array(dotColCap);
let dotColAx4 = new Float64Array(dotColCap);
let dotColPxRound = new Int32Array(dotColCap);
let limbRowCap = 8;
let limbDotFy = new Float64Array(limbRowCap);
let limbDotSdfOff = new Int32Array(limbRowCap);
let limbDotDy2 = new Float64Array(limbRowCap);
let limbDotInSilY = new Uint8Array(limbRowCap);
let limbDotAy4 = new Float64Array(limbRowCap);
let limbDotBayerRow = new Int32Array(limbRowCap);
let limbDotPyRound = new Int32Array(limbRowCap);
// Exact monotonic thresholds for `Math.floor(amount ** 1.6 * 10.999)` (levels 1..10).
const rampThresholds = Float64Array.from({ length: 10 }, (_, k) => ((k + 1) / 10.999) ** (1 / 1.6));
function rampLevelForAmount(amount) {
    let lo = 0, hi = 10;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (amount < rampThresholds[mid]) hi = mid;
        else lo = mid + 1;
    }
    if ((lo > 0 && amount - rampThresholds[lo - 1] < 1e-12) || (lo < 10 && rampThresholds[lo] - amount < 1e-12)) {
        return Math.floor(amount ** 1.6 * 10.999);
    }
    return lo;
}

function sameShadeKey(prev, cols, rows, cw, ch, cx, cy, R, spin, rotate, l0, l1, l2, reveal, glow, assembly, radial, mark, squeeze, palette, fadeFrom, fadeTo, dpr, height, theme, soft) {
    return prev.cols === cols && prev.rows === rows && prev.cw === cw && prev.ch === ch
        && prev.cx === cx && prev.cy === cy && prev.R === R && prev.spin === spin && prev.rotate === rotate
        && prev.l0 === l0 && prev.l1 === l1 && prev.l2 === l2 && prev.reveal === reveal && prev.glow === glow
        && prev.assembly === assembly && prev.radial === radial && prev.mark === mark && prev.squeeze === squeeze
        && prev.palette === palette && prev.fadeFrom === fadeFrom && prev.fadeTo === fadeTo
        && prev.dpr === dpr && prev.height === height && prev.theme === theme && prev.soft === soft;
}

function shadePlanetCells(out, grid, planet, fade, palette, previous, theme, soft, initialOpacity) {
    const { cx, cy, R, spin, rotate, light, reveal, glow, assembly, radial, halo, mark, squeeze, cells: look, colourPalette } = planet;
    const { dpr } = out;
    const { cols, rows, cell } = grid;
    const cw = cell[0], ch = cell[1];
    const l0 = light[0], l1 = light[1], l2 = light[2];
    const fadeFrom = fade?.from, fadeTo = fade?.to;
    // A body looked at cell by cell changes with its moment on every frame: it is shaded afresh.
    if (previous && !look && sameShadeKey(previous.key, cols, rows, cw, ch, cx, cy, R, spin, rotate, l0, l1, l2, reveal, glow, assembly, radial, mark, squeeze, palette, fadeFrom, fadeTo, dpr, out.height, theme, soft)) {
        return previous;
    }
    const key = previous?.key ?? {};
    key.cols = cols; key.rows = rows; key.cw = cw; key.ch = ch;
    key.cx = cx; key.cy = cy; key.R = R; key.spin = spin; key.rotate = rotate;
    key.l0 = l0; key.l1 = l1; key.l2 = l2; key.reveal = reveal; key.glow = glow;
    key.assembly = assembly; key.radial = radial; key.mark = mark; key.squeeze = squeeze;
    key.palette = palette; key.fadeFrom = fadeFrom; key.fadeTo = fadeTo;
    key.dpr = dpr; key.height = out.height; key.theme = theme; key.soft = soft;

    let ramp = 0;
    const sine = Math.sin(-rotate), cosine = Math.cos(-rotate);
    const sample = { palette, light, reveal, spin, glow, breath: 0, reach: 7, bandStrength: 0.35, detail: 1.4 };
    const coloured = look ? { ...sample, palette: colourPalette } : null;
    const edge = Math.hypot(cw, ch) / (R * dpr);
    const halfEdge = edge / 2;
    const washMinDepth = mark > 0 && mark < 1 ? edge / 3 : -edge;
    const glyphMinDepth = mark * edge / 8;
    let colour = 0;
    // First open takes colour per cell (`look`): a logo plate's cell clears first and its colour follows.
    const cellPlate = look && palette.plateShade !== undefined;
    let cellClear = 0, cellGlyph = 0;
    const shadeMixedAt = (rx, ry, i, j, targetOut, minLight) => {
        if (colour <= 0) return shadePlanetDot(rx, ry, i, j, sample, targetOut, minLight);
        if (colour >= 1) return shadePlanetDot(rx, ry, i, j, coloured, targetOut, minLight);
        const grey = shadePlanetDotDual(rx, ry, i, j, sample, colourPalette, targetOut, shadeOutFull, minLight);
        if (!grey) return null;
        const ends = shadeMixed;
        ends.grey[0] = grey.rgb[0]; ends.grey[1] = grey.rgb[1]; ends.grey[2] = grey.rgb[2];
        ends.full[0] = shadeOutFull.rgb[0]; ends.full[1] = shadeOutFull.rgb[1]; ends.full[2] = shadeOutFull.rgb[2];
        blendTone(ends.grey, ends.full, colour, shadeMixed.rgb);
        shadeMixed.light = grey.light;
        return shadeMixed;
    };
    const greyWash = palette.markWash ?? markBodyWash;
    const haloLeft = halo.left, haloRight = halo.right, haloTop = halo.top, haloBottom = halo.bottom;
    const haloUniform = haloLeft === 1 && haloRight === 1 && haloTop === 1 && haloBottom === 1;
    const maxHaloSide = Math.max(haloLeft, haloRight, haloTop, haloBottom);
    const reveal14 = clamp(reveal * 1.4);
    const haloDensityCoeff = glow * 0.9 * reveal14;
    const maxHaloProduct = haloDensityCoeff * maxHaloSide;
    const maxHaloActiveDist = maxHaloProduct > minBayerThreshold
        ? 1 + Math.log(maxHaloProduct / (minBayerThreshold - 1e-6)) / 7
        : 1;
    for (let b = 0; b < 16; b++) {
        const th = bayerThreshold[b];
        maxHaloDistByBayer[b] = maxHaloProduct > th
            ? 1 + Math.log(maxHaloProduct / (th - 1e-6)) / 7
            : 1;
    }
    const isLight = theme === 'light';
    const bodyLift = (markBodyLift[theme] ?? markBodyLift.dark) * mark;
    const washLift = (markWashLift[theme] ?? markWashLift.dark) * mark;
    const faint = soft ? 0.85 : 0.3;
    const bodyDotGain = mix(1, markBodyDots, mark);
    const markCornerMix = mark > 0 ? mix(1, markCorner, mark) : 1;
    const assemblyFrontVal = assembly === 1 ? 1 : assemblyFront(assembly);
    const palBg = palette.background;
    const colBg = colourPalette?.background;
    // The grey mark's own glyph ink (light: the page's colour on the logo's plate), only as far as the body is the mark.
    const markGlyph = mark > 0 ? palette.markGlyph : undefined;
    const markIsOne = mark === 1;
    const markIsZero = mark === 0;
    const sdf = markIsOne ? markSdfField() : null;

    // Only the cells within the halo's active reach of the body are shaded (`haloReach` past the disc, the mark's
    // active halo past its outline); the rest of the grid stays empty, so a body in a large surface costs what it does
    // in its own box. `look` only modifies colour, presence (<= 1), and wash (<= 1), never geometry or light.
    const maxMarkExtent = markIsOne
        ? Math.min(2.4, markTraceExtent * markFit + Math.max(edge, maxHaloActiveDist - 1) + 0.05)
        : markIsZero
            ? Math.min(reach(0), Math.max(1 + edge, maxHaloActiveDist) + 0.05)
            : reach(mark);
    const haloReach2 = haloReach * haloReach;
    const outerDiscSkipR2 = markIsZero
        ? Math.max((1 + edge) * (1 + edge), maxHaloActiveDist * maxHaloActiveDist)
        : Infinity;
    const rLimit2 = haloReach2 < outerDiscSkipR2 ? haloReach2 : outerDiscSkipR2;
    const span = maxMarkExtent * R;
    const pitchX = cw / dpr, pitchY = ch / dpr;
    const firstRow = Math.max(0, Math.floor((cy - span) / pitchY) - 1);
    const lower = Math.min(rows, Math.ceil((fade?.to ?? out.height / dpr) * dpr / ch), Math.ceil((cy + span) / pitchY) + 1);
    const firstCol = Math.max(0, Math.floor((cx - span) / pitchX) - 1);
    const endCol = Math.min(cols, Math.ceil((cx + span) / pitchX) + 1);
    const rSqueeze = R * squeeze;
    const colCount = Math.max(0, endCol - firstCol);
    const rowCount = Math.max(0, lower - firstRow);
    const boxCells = Math.max(1, colCount * rowCount);

    const size = cols * rows;
    const reuse = previous?.body.rgba.length === size * 4;
    const rgba = reuse ? previous.body.rgba : new Uint8Array(size * 4);
    const perCell = 1 + Math.ceil(cw / dpr / latticePitch) * Math.ceil(ch / dpr / latticePitch);
    const neededRamp = boxCells * perCell;
    const reuseCells = reuse
        && previous.cells.light.length === size
        && previous.cells.rampGlyph.length >= neededRamp
        && previous.cells.glyphPos.length >= boxCells;
    let cells;
    if (reuseCells) {
        cells = previous.cells;
    } else {
        const rampAtBuf = new Uint16Array(neededRamp * 2);
        const rampRgbaBuf = new Uint8Array(neededRamp * 4);
        cells = {
            light: new Float32Array(size), ink: new Uint8Array(size * 3), base: new Float32Array(size), wash: new Float32Array(size),
            rampAt: rampAtBuf, rampAt32: new Uint32Array(rampAtBuf.buffer),
            rampGlyph: new Uint8Array(neededRamp),
            rampRgba: rampRgbaBuf, rampRgba32: new Uint32Array(rampRgbaBuf.buffer),
            glyphPos: new Int32Array(boxCells), glyphCi: new Int16Array(boxCells), glyphCj: new Int16Array(boxCells),
            cellEndIdx: new Int32Array(boxCells), cellEndRamp: new Int32Array(boxCells),
            ramp: 0, glyphCount: 0, activeCells: 0, exactCellMap: false,
            row0: 0, row1: 0, col0: 0, col1: 0,
        };
    }
    const lightArr = cells.light, washArr = cells.wash, baseArr = cells.base, inkArr = cells.ink;
    const rampAt = cells.rampAt, rampAt32 = cells.rampAt32, rampGlyph = cells.rampGlyph, rampRgba = cells.rampRgba, rampRgba32 = cells.rampRgba32;
    // Clear only the previous frame's active bounding box when reusing buffers (newly allocated typed arrays are already 0).
    if (reuse) {
        if (previous.body.cols !== cols) {
            rgba.fill(0);
            if (reuseCells) {
                lightArr.fill(0);
                washArr.fill(0);
            }
        } else {
            const pRow0 = previous.cells.row0, pRow1 = previous.cells.row1;
            const pCol0 = previous.cells.col0, pCol1 = previous.cells.col1;
            if (reuseCells) {
                for (let j = pRow0; j < pRow1; j++) {
                    const rowOff = j * cols;
                    const s = rowOff + pCol0, e = rowOff + pCol1;
                    rgba.fill(0, s * 4, e * 4);
                    lightArr.fill(0, s, e);
                    washArr.fill(0, s, e);
                }
            } else {
                for (let j = pRow0; j < pRow1; j++) {
                    const rowOff = j * cols;
                    rgba.fill(0, (rowOff + pCol0) * 4, (rowOff + pCol1) * 4);
                }
            }
        }
    }
    const at = shadeAtPt, ink = shadeInk, dot = shadeDot;
    const glyphPos = cells.glyphPos, glyphCi = cells.glyphCi, glyphCj = cells.glyphCj;
    const cellEndIdx = cells.cellEndIdx, cellEndRamp = cells.cellEndRamp;
    let glyphCount = 0;
    let activeCells = 0;
    const exactCellMap = !soft && Number.isInteger(dpr) && cw === pitchX * dpr && ch === pitchY * dpr
        && pitchX >= latticePitch && pitchY >= latticePitch
        && pitchX % latticePitch === 0 && pitchY % latticePitch === 0;

    // Precompute column-constant coordinates, lattice X bounds, and mark SDF terms once per frame.
    if (colCount > 0) {
        if (colCount > cellColCap) {
            cellColCap = colCount;
            cellColFx = new Float64Array(cellColCap);
            cellColSdf = new Int32Array(cellColCap);
            cellColDx2 = new Float64Array(cellColCap);
            cellColInSilX = new Uint8Array(cellColCap);
            cellColAx4 = new Float64Array(cellColCap);
            cellColDxStart = new Int32Array(cellColCap);
            cellColDxEnd = new Int32Array(cellColCap);
        }
        for (let c = 0; c < colCount; c++) {
            const colIdx = firstCol + c;
            const left = colIdx * pitchX;
            cellColDxStart[c] = Math.ceil(left / latticePitch - 0.5);
            cellColDxEnd[c] = Math.ceil((left + pitchX) / latticePitch - 0.5);
            const fx = ((colIdx + 0.5) * pitchX - cx) / rSqueeze;
            cellColFx[c] = fx;
            if (markIsOne) {
                const mx = fx / markFit;
                const bx = mx < -markReach ? -markReach : mx > markReach ? markReach : mx;
                const dx = mx - bx;
                cellColDx2[c] = dx * dx;
                cellColSdf[c] = Math.round((bx + markTraceExtent) / markSdfSpan * markSdfMax);
                const ax = fx / markFit / 0.93;
                if (ax > -1 && ax < 1) {
                    cellColInSilX[c] = 1;
                    const ax2 = ax * ax;
                    cellColAx4[c] = ax2 * ax2;
                } else {
                    cellColInSilX[c] = 0;
                    cellColAx4[c] = 1;
                }
            }
        }
    }
    let dotColsReady = false;
    const dotColBase = Math.ceil((firstCol * pitchX) / latticePitch - 0.5);
    const dotColEnd = Math.ceil((endCol * pitchX) / latticePitch - 0.5);
    const dotColCount = dotColEnd - dotColBase;
    if (dotColCount > 0) {
        if (dotColCount > dotColCap) {
            dotColCap = dotColCount;
            dotColFx = new Float64Array(dotColCap);
            dotColSdf = new Int32Array(dotColCap);
            dotColDx2 = new Float64Array(dotColCap);
            dotColInSilX = new Uint8Array(dotColCap);
            dotColAx4 = new Float64Array(dotColCap);
            dotColPxRound = new Int32Array(dotColCap);
        }
        for (let d = 0; d < dotColCount; d++) {
            dotColPxRound[d] = Math.round((dotColBase + d + 0.5) * latticePitch * dpr) & 0xffff;
        }
    }

    for (let j = firstRow; j < lower; j++) {
        const y = (j + 0.5) * pitchY;
        const fy = (y - cy) / R;
        const fy2 = fy * fy;
        const foot = fade ? 1 - fadeBetween(y, fade.from, fade.to) : 1;
        const top = j * pitchY;
        const dyStart = Math.ceil(top / latticePitch - 0.5);
        const dyEnd = Math.ceil((top + pitchY) / latticePitch - 0.5);
        const rowOff = j * cols;
        // Hoist row-constant mark SDF Y offset and silhouette Y terms when mark === 1.
        let rowSdfOff = 0, rowDy2 = 0, rowInSilY = false, rowAy4 = 1;
        if (markIsOne) {
            const my = fy / markFit;
            const rowBy = my < -markReach ? -markReach : my > markReach ? markReach : my;
            const dy = my - rowBy;
            rowDy2 = dy * dy;
            rowSdfOff = Math.round((rowBy + markTraceExtent) / markSdfSpan * markSdfMax) * markTraceSize;
            const rowAy = fy / markFit / 0.93;
            if (rowAy > -1 && rowAy < 1) {
                rowInSilY = true;
                const ay2 = rowAy * rowAy;
                rowAy4 = ay2 * ay2;
            }
        }
        let rowFirstCol = firstCol;
        let rowEndCol = endCol;
        if (markIsZero) {
            const maxFx2 = rLimit2 - fy2;
            if (maxFx2 < 0) continue;
            const maxXSpan = Math.sqrt(maxFx2) * rSqueeze;
            const minI = Math.floor((cx - maxXSpan) / pitchX) - 1;
            const maxI = Math.ceil((cx + maxXSpan) / pitchX) + 1;
            if (minI > rowFirstCol) rowFirstCol = minI;
            if (maxI < rowEndCol) rowEndCol = maxI;
            if (rowFirstCol >= rowEndCol) continue;
        }
        let limbRowReady = false;
        const limbDyCount = dyEnd - dyStart;
        if (limbDyCount > dotRowCap) {
            dotRowCap = limbDyCount;
            dotRowPyShift = new Int32Array(dotRowCap);
            dotRowPyRound = new Int32Array(dotRowCap);
            dotRowBayer = new Int32Array(dotRowCap);
        }
        for (let k = 0; k < limbDyCount; k++) {
            const dy = dyStart + k;
            const pyRound = Math.round((dy + 0.5) * latticePitch * dpr);
            dotRowPyRound[k] = pyRound;
            dotRowPyShift[k] = (pyRound & 0xffff) << 16;
            dotRowBayer[k] = (dy & 3) * 4;
        }
        for (let i = rowFirstCol; i < rowEndCol; i++) {
            const ci = i - firstCol;
            const x = (i + 0.5) * pitchX;
            const fx = cellColFx[ci];
            let depth, distance;
            if (markIsZero) {
                const r2 = fx * fx + fy2;
                if (r2 > haloReach2 || r2 > outerDiscSkipR2) continue;
                distance = Math.sqrt(r2);
                depth = 1 - distance;
                at[0] = fx;
                at[1] = fy;
            } else if (markIsOne) {
                const colDx2 = cellColDx2[ci];
                const sdfVal = sdf[rowSdfOff + cellColSdf[ci]];
                depth = (colDx2 === 0 && rowDy2 === 0 ? sdfVal : sdfVal - Math.sqrt(colDx2 + rowDy2)) * markFit;
                if (depth < -0.8) continue;
                distance = spherePointDistanceMark1(fx, fy, depth, at, haloReach, rowInSilY && cellColInSilX[ci] === 1 && cellColAx4[ci] + rowAy4 < 1);
                if (distance > haloReach) continue;
            } else {
                depth = outlineDepth(fx, fy, mark);
                distance = spherePointDistance(fx, fy, depth, mark, at, haloReach);
                if (distance > haloReach) continue;
            }
            const sx = at[0], sy = at[1];
            const crossesLimb = (soft || mark > 0) && Math.abs(depth) <= halfEdge;
            const outerHaloOnly = !crossesLimb && depth < washMinDepth && depth <= glyphMinDepth && distance >= 1;
            if (outerHaloOnly && distance > maxHaloActiveDist) continue;
            let presence = 1;
            if (look) {
                cellLook.colour = palette === colourPalette ? 1 : 0;
                cellLook.presence = 1;
                cellLook.wash = 1;
                look(fx, fy, cellLook);
                colour = clamp(cellLook.colour);
                if (cellPlate) {
                    cellClear = plateClear(colour);
                    cellGlyph = plateGlyph(colour);
                    colour = plateColour(colour);
                }
                presence = clamp(cellLook.presence);
                if (presence <= 0) continue;
            }
            const side = haloUniform || distance < 1 ? 1
                : ((sx < 0 ? haloLeft : haloRight) * sx * sx + (sy < 0 ? haloTop : haloBottom) * sy * sy) / (distance * distance);
            let cellMinLight = -2;
            if (outerHaloOnly) {
                if (side <= 0) continue;
                cellMinLight = side === 1 ? minBayerThreshold : minBayerThreshold / side - 1e-12;
            }
            const rx = sx * cosine - sy * sine, ry = sx * sine + sy * cosine;
            const skipCenterShade = crossesLimb && depth < washMinDepth && depth <= glyphMinDepth;
            let shade = null;
            let amount = 0;
            let shadeBlended = false;
            if (!skipCenterShade) {
                if (look && colour > 0 && colour < 1) {
                    const dual = shadePlanetDotDual(rx, ry, i, j, sample, colourPalette, shadeOut, shadeOutFull, cellMinLight);
                    if (!dual) continue;
                    cellInkGrey[0] = shadeOut.rgb[0]; cellInkGrey[1] = shadeOut.rgb[1]; cellInkGrey[2] = shadeOut.rgb[2];
                    cellInkFull[0] = shadeOutFull.rgb[0]; cellInkFull[1] = shadeOutFull.rgb[1]; cellInkFull[2] = shadeOutFull.rgb[2];
                    shadeMixed.light = shadeOut.light;
                    shade = shadeMixed;
                    amount = shadeOut.light * side;
                } else {
                    shade = look
                        ? shadePlanetDot(rx, ry, i, j, colour >= 1 ? coloured : sample, shadeOut, cellMinLight)
                        : shadePlanetDot(rx, ry, i, j, sample, shadeOut, cellMinLight);
                    if (!shade) continue;
                    amount = shade.light * side;
                }
            }
            const appearance = assembly === 1 ? 1 : radial
                // Behind a front leaving the centre: a cell resolves as the front passes it, the halo with the limb.
                ? fadeBetween(assemblyFrontVal - Math.min(mark > 0 ? Math.hypot((x - cx) / R, fy) / markCornerMix : distance, 1)
                    - (cellHash(i, j) - 0.5) * 0.12, 0, 0.12)
                : fadeBetween(assembly, cellHash(i, j) * 0.8, cellHash(i, j) * 0.8 + 0.2) * fadeBetween(assembly, 0, 0.12);
            const n = rowOff + i;
            const inside = depth > 0;
            // The wash texture covers the cells inside or straddling the body's outline, its painter clip trimming the
            // limb (the disc, or the mark's own silhouette); while the outline morphs between them there is no exact
            // clip, so the wash covers only cells well inside it, the texture's filtering reaching to its outline.
            if (depth >= washMinDepth) {
                // Extend the phone's surface ink into the texture samples straddling the limb.
                // The painter clips the circle after filtering. Halo ink here would bleed back into the body.
                let bodyRgb;
                if (soft && !inside && mark === 0) {
                    const limbSample = (1 - 0.5 / (R * dpr)) / distance;
                    const lrx = rx * limbSample, lry = ry * limbSample;
                    bodyRgb = (look
                        ? shadeMixedAt(lrx, lry, i, j, shadeAuxOut, -2)
                        : shadePlanetDot(lrx, lry, i, j, sample, shadeAuxOut, -2)).rgb;
                } else {
                    if (shade === shadeMixed && !shadeBlended) {
                        blendTone(cellInkGrey, cellInkFull, colour, shadeMixed.rgb);
                        shadeBlended = true;
                    }
                    bodyRgb = shade.rgb;
                }
                const n4 = n * 4;
                if (washLift > 0) {
                    rgba[n4] = Math.round(mix(bodyRgb[0], 255, washLift));
                    rgba[n4 + 1] = Math.round(mix(bodyRgb[1], 255, washLift));
                    rgba[n4 + 2] = Math.round(mix(bodyRgb[2], 255, washLift));
                } else {
                    rgba[n4] = bodyRgb[0];
                    rgba[n4 + 1] = bodyRgb[1];
                    rgba[n4 + 2] = bodyRgb[2];
                }
                const washVal = mix(glyphWash, mix(greyWash, markBodyWash, cellPlate ? cellClear : colour), mark) * appearance * presence * (look ? clamp(cellLook.wash) : 1);
                washArr[n] = washVal;
                rgba[n4 + 3] = Math.round(255 * washVal * initialOpacity);
            }
            // A phone cell crossing the circle, or any cell crossing the mark's outline, contains surface and halo
            // dots. Sample them at their own positions so the density transition follows the outline at the lattice pitch.
            if (amount < 0.04 && !crossesLimb) continue;
            const cellStartRamp = ramp;
            const base = appearance * foot * presence;
            const dotAlpha = Math.round(255 * clamp(base * faint));
            const bodyDotAlpha = Math.round(255 * clamp(base * faint * bodyDotGain));
            if (dotAlpha > 0) {
                const dxStart = cellColDxStart[ci];
                const dxEnd = cellColDxEnd[ci];
                if (!crossesLimb) {
                    if (amount > minBayerThreshold) {
                        if (shade === shadeMixed && !shadeBlended) {
                            blendTone(cellInkGrey, cellInkFull, colour, shadeMixed.rgb);
                            shadeBlended = true;
                        }
                        const sRgb = shade.rgb;
                        let d0, d1, d2;
                        if (isLight) {
                            const p0 = sRgb[0], p1 = sRgb[1], p2 = sRgb[2];
                            const peak = p0 > p1 ? (p0 > p2 ? p0 : p2) : (p1 > p2 ? p1 : p2);
                            d0 = Math.round(clamp(peak - (peak - p0) * 1.4, 0, 255));
                            d1 = Math.round(clamp(peak - (peak - p1) * 1.4, 0, 255));
                            d2 = Math.round(clamp(peak - (peak - p2) * 1.4, 0, 255));
                        } else {
                            d0 = sRgb[0]; d1 = sRgb[1]; d2 = sRgb[2];
                        }
                        const useBody = mark > 0 && inside;
                        let dAlpha = dotAlpha;
                        if (useBody) {
                            if (bodyLift > 0) {
                                d0 = Math.round(mix(d0, 255, bodyLift));
                                d1 = Math.round(mix(d1, 255, bodyLift));
                                d2 = Math.round(mix(d2, 255, bodyLift));
                            }
                            dAlpha = bodyDotAlpha;
                        }
                        if (IS_LITTLE_ENDIAN) {
                            const packedRgba = ((d0 & 255) | ((d1 & 255) << 8) | ((d2 & 255) << 16) | ((dAlpha & 255) << 24)) >>> 0;
                            const dStart = dxStart - dotColBase;
                            const dEnd = dxEnd - dotColBase;
                            if (amount > maxBayerThreshold) {
                                for (let k = 0; k < limbDyCount; k++) {
                                    const pyShift = dotRowPyShift[k];
                                    for (let d = dStart; d < dEnd; d++) {
                                        const rIdx = ramp++;
                                        rampAt32[rIdx] = (dotColPxRound[d] | pyShift) >>> 0;
                                        rampGlyph[rIdx] = glyphLatticeTile;
                                        rampRgba32[rIdx] = packedRgba;
                                    }
                                }
                            } else {
                                for (let k = 0; k < limbDyCount; k++) {
                                    const bayerRow = dotRowBayer[k];
                                    const pyShift = dotRowPyShift[k];
                                    for (let d = dStart; d < dEnd; d++) {
                                        if (amount <= bayerThreshold[bayerRow + ((dotColBase + d) & 3)]) continue;
                                        const rIdx = ramp++;
                                        rampAt32[rIdx] = (dotColPxRound[d] | pyShift) >>> 0;
                                        rampGlyph[rIdx] = glyphLatticeTile;
                                        rampRgba32[rIdx] = packedRgba;
                                    }
                                }
                            }
                        } else {
                            for (let k = 0; k < limbDyCount; k++) {
                                const bayerRow = dotRowBayer[k];
                                const pyRound = dotRowPyRound[k];
                                for (let dx = dxStart; dx < dxEnd; dx++) {
                                    if (amount <= bayerThreshold[bayerRow + (dx & 3)]) continue;
                                    const rIdx = ramp++;
                                    rampAt[rIdx * 2] = dotColPxRound[dx - dotColBase];
                                    rampAt[rIdx * 2 + 1] = pyRound;
                                    rampGlyph[rIdx] = glyphLatticeTile;
                                    const r4 = rIdx * 4;
                                    rampRgba[r4] = d0;
                                    rampRgba[r4 + 1] = d1;
                                    rampRgba[r4 + 2] = d2;
                                    rampRgba[r4 + 3] = dAlpha;
                                }
                            }
                        }
                    }
                } else {
                    if (!dotColsReady && markIsOne && dotColCount > 0) {
                        for (let d = 0; d < dotColCount; d++) {
                            const dotX = (dotColBase + d + 0.5) * latticePitch;
                            const dfx = (dotX - cx) / rSqueeze;
                            dotColFx[d] = dfx;
                            const dmx = dfx / markFit;
                            const dbx = dmx < -markReach ? -markReach : dmx > markReach ? markReach : dmx;
                            const ddx = dmx - dbx;
                            dotColDx2[d] = ddx * ddx;
                            dotColSdf[d] = Math.round((dbx + markTraceExtent) / markSdfSpan * markSdfMax);
                            const dax = dfx / markFit / 0.93;
                            if (dax > -1 && dax < 1) {
                                dotColInSilX[d] = 1;
                                const dax2 = dax * dax;
                                dotColAx4[d] = dax2 * dax2;
                            } else {
                                dotColInSilX[d] = 0;
                                dotColAx4[d] = 1;
                            }
                        }
                        dotColsReady = true;
                    }
                    if (!limbRowReady && limbDyCount > 0) {
                        if (limbDyCount > limbRowCap) {
                            limbRowCap = limbDyCount;
                            limbDotFy = new Float64Array(limbRowCap);
                            limbDotSdfOff = new Int32Array(limbRowCap);
                            limbDotDy2 = new Float64Array(limbRowCap);
                            limbDotInSilY = new Uint8Array(limbRowCap);
                            limbDotAy4 = new Float64Array(limbRowCap);
                            limbDotBayerRow = new Int32Array(limbRowCap);
                            limbDotPyRound = new Int32Array(limbRowCap);
                        }
                        for (let k = 0; k < limbDyCount; k++) {
                            const dy = dyStart + k;
                            const dotY = (dy + 0.5) * latticePitch;
                            const dotFy = (dotY - cy) / R;
                            limbDotFy[k] = dotFy;
                            limbDotBayerRow[k] = (dy & 3) * 4;
                            limbDotPyRound[k] = Math.round(dotY * dpr);
                            if (markIsOne) {
                                const dmy = dotFy / markFit;
                                const dotRowBy = dmy < -markReach ? -markReach : dmy > markReach ? markReach : dmy;
                                const ddy = dmy - dotRowBy;
                                limbDotDy2[k] = ddy * ddy;
                                limbDotSdfOff[k] = Math.round((dotRowBy + markTraceExtent) / markSdfSpan * markSdfMax) * markTraceSize;
                                const dAy = dotFy / markFit / 0.93;
                                if (dAy > -1 && dAy < 1) {
                                    limbDotInSilY[k] = 1;
                                    const dAy2 = dAy * dAy;
                                    limbDotAy4[k] = dAy2 * dAy2;
                                } else {
                                    limbDotInSilY[k] = 0;
                                    limbDotAy4[k] = 1;
                                }
                            }
                        }
                        limbRowReady = true;
                    }
                    const limbBlend = look && colour > 0 && colour < 1;
                    const limbSample = look && colour >= 1 ? coloured : sample;
                    for (let k = 0; k < limbDyCount; k++) {
                        const dy = dyStart + k;
                        const dotFy = limbDotFy[k];
                        const bayerRow = limbDotBayerRow[k];
                        const pyRound = limbDotPyRound[k];
                        const dotRowSdfOff = limbDotSdfOff[k];
                        const dotRowDy2 = limbDotDy2[k];
                        const dotInSilY = limbDotInSilY[k] === 1;
                        const dotAy4 = limbDotAy4[k];
                        for (let dx = dxStart; dx < dxEnd; dx++) {
                            const bIdx = bayerRow + (dx & 3);
                            const threshold = bayerThreshold[bIdx];
                            const maxDotDist = maxHaloDistByBayer[bIdx];
                            let dotFx, dotDepth, dotDist, pxRound;
                            if (markIsOne) {
                                const di = dx - dotColBase;
                                dotFx = dotColFx[di];
                                const dDx2 = dotColDx2[di];
                                const dSdf = sdf[dotRowSdfOff + dotColSdf[di]];
                                dotDepth = (dDx2 === 0 && dotRowDy2 === 0 ? dSdf : dSdf - Math.sqrt(dDx2 + dotRowDy2)) * markFit;
                                dotDist = spherePointDistanceMark1(dotFx, dotFy, dotDepth, at, maxDotDist, dotInSilY && dotColInSilX[di] === 1 && dotColAx4[di] + dotAy4 < 1);
                                pxRound = dotColPxRound[di];
                            } else {
                                const dotX = (dx + 0.5) * latticePitch;
                                dotFx = (dotX - cx) / rSqueeze;
                                dotDepth = outlineDepth(dotFx, dotFy, mark);
                                dotDist = spherePointDistance(dotFx, dotFy, dotDepth, mark, at, maxDotDist);
                                pxRound = Math.round(dotX * dpr);
                            }
                            if (dotDist > maxDotDist) continue;
                            const sxDot = at[0], syDot = at[1];
                            const dotSide = haloUniform || dotDist < 1 ? 1
                                : ((sxDot < 0 ? haloLeft : haloRight) * sxDot * sxDot + (syDot < 0 ? haloTop : haloBottom) * syDot * syDot) / (dotDist * dotDist);
                            if (dotSide <= 0) continue;
                            const dotMinLight = dotSide === 1 ? threshold : threshold / dotSide - 1e-12;
                            const drx = sxDot * cosine - syDot * sine, dry = sxDot * sine + syDot * cosine;
                            let dRgb;
                            if (limbBlend) {
                                const dual = shadePlanetDotDual(drx, dry, dx, dy, sample, colourPalette, shadeLimbOut, shadeOutFull, dotMinLight);
                                if (!dual) continue;
                                const dotLight = dual.light * dotSide;
                                if (dotLight < 0.04 || dotLight <= threshold) continue;
                                dRgb = blendTone(shadeLimbOut.rgb, shadeOutFull.rgb, colour, shadeMixed.rgb);
                            } else {
                                const dotSample = shadePlanetDot(drx, dry, dx, dy, limbSample, shadeLimbOut, dotMinLight);
                                if (!dotSample) continue;
                                const dotLight = dotSample.light * dotSide;
                                if (dotLight < 0.04 || dotLight <= threshold) continue;
                                dRgb = dotSample.rgb;
                            }
                            let d0, d1, d2;
                            if (isLight) {
                                const p0 = dRgb[0], p1 = dRgb[1], p2 = dRgb[2];
                                const peak = p0 > p1 ? (p0 > p2 ? p0 : p2) : (p1 > p2 ? p1 : p2);
                                d0 = Math.round(clamp(peak - (peak - p0) * 1.4, 0, 255));
                                d1 = Math.round(clamp(peak - (peak - p1) * 1.4, 0, 255));
                                d2 = Math.round(clamp(peak - (peak - p2) * 1.4, 0, 255));
                            } else {
                                d0 = dRgb[0]; d1 = dRgb[1]; d2 = dRgb[2];
                            }
                            const rIdx = ramp++;
                            rampAt[rIdx * 2] = pxRound;
                            rampAt[rIdx * 2 + 1] = pyRound;
                            rampGlyph[rIdx] = glyphLatticeTile;
                            const r4 = rIdx * 4;
                            if (mark > 0 && dotDepth > 0) {
                                if (bodyLift > 0) {
                                    rampRgba[r4] = Math.round(mix(d0, 255, bodyLift));
                                    rampRgba[r4 + 1] = Math.round(mix(d1, 255, bodyLift));
                                    rampRgba[r4 + 2] = Math.round(mix(d2, 255, bodyLift));
                                } else {
                                    rampRgba[r4] = d0;
                                    rampRgba[r4 + 1] = d1;
                                    rampRgba[r4 + 2] = d2;
                                }
                                rampRgba[r4 + 3] = bodyDotAlpha;
                            } else {
                                rampRgba[r4] = d0;
                                rampRgba[r4 + 1] = d1;
                                rampRgba[r4 + 2] = d2;
                                rampRgba[r4 + 3] = dotAlpha;
                            }
                        }
                    }
                }
            }
            // A mark's glyphs stand clear of its outline, so its clipped body draws the edge; the disc's sit on its limb.
            if (depth > glyphMinDepth && amount >= 0.04) {
                // The plate's glyphs (the page's colour) turn to their ink as the plate clears: along the body's run,
                // lit side first.
                const glyphProgress = markGlyph ? (cellPlate ? cellGlyph : palette.markGlyphProgress ?? 0) : 0;
                const onPlate = markGlyph ? mark * (1 - (glyphProgress > 0 ? smooth(glyphProgress * (1 + colourSweep) - clamp(0.44 + ry * 0.6 - rx * 0.12) * colourSweep) : 0)) : 0;
                if (colour > 0 && colour < 1) {
                    // Between grey and colour the glyph takes each end's own ink, blended: an ink derived from the
                    // blended body would turn a dull middle into a dark glyph on paper.
                    glyphInk(cellInkGrey, theme, palBg, shadeInkGrey);
                    mixInto(shadeInkGrey, markGlyph, onPlate);
                    glyphInk(cellInkFull, theme, colBg, shadeInkFull);
                    blendTone(shadeInkGrey, shadeInkFull, colour, ink);
                } else {
                    glyphInk(shade.rgb, theme, colour >= 1 ? colBg : palBg, ink);
                    if (colour <= 0) mixInto(ink, markGlyph, onPlate);
                }
                lightArr[n] = amount;
                baseArr[n] = base;
                const n3 = n * 3;
                inkArr[n3] = ink[0];
                inkArr[n3 + 1] = ink[1];
                inkArr[n3 + 2] = ink[2];
                const level = rampLevelForAmount(amount);
                if (level >= 1) {
                    let px = (i + 0.5) * cw, py = (j + 0.5) * ch, keep = 1;
                    let emit = true;
                    if (soft) {
                        if (cellHash(i + 13, j + 29) >= 0.3) emit = false;
                        else {
                            px += (cellHash(i + 3, j + 7) - 0.5) * 0.22 * cw;
                            py += (cellHash(i + 11, j + 5) - 0.5) * 0.22 * ch;
                            keep = 0.45 + 0.55 * cellHash(i + 19, j + 2);
                        }
                    }
                    if (emit) {
                        const alpha = Math.round(255 * clamp(base * keep));
                        if (alpha > 0) {
                            const rIdx = ramp++;
                            if (IS_LITTLE_ENDIAN) {
                                rampAt32[rIdx] = ((Math.round(px) & 0xffff) | ((Math.round(py) & 0xffff) << 16)) >>> 0;
                                rampRgba32[rIdx] = ((ink[0] & 255) | ((ink[1] & 255) << 8) | ((ink[2] & 255) << 16) | ((alpha & 255) << 24)) >>> 0;
                            } else {
                                rampAt[rIdx * 2] = Math.round(px);
                                rampAt[rIdx * 2 + 1] = Math.round(py);
                                const r4 = rIdx * 4;
                                rampRgba[r4] = ink[0];
                                rampRgba[r4 + 1] = ink[1];
                                rampRgba[r4 + 2] = ink[2];
                                rampRgba[r4 + 3] = alpha;
                            }
                            rampGlyph[rIdx] = glyphRampFirstTile + level - 1;
                            glyphPos[glyphCount] = rIdx;
                            glyphCi[glyphCount] = i;
                            glyphCj[glyphCount] = j;
                            glyphCount++;
                        }
                    }
                }
            }
            if (exactCellMap && ramp > cellStartRamp) {
                cellEndIdx[activeCells] = n;
                cellEndRamp[activeCells] = ramp - 1;
                activeCells++;
            }
        }
    }
    cells.ramp = ramp;
    cells.glyphCount = glyphCount;
    cells.activeCells = activeCells;
    cells.exactCellMap = exactCellMap;
    cells.row0 = firstRow;
    cells.row1 = lower;
    cells.col0 = firstCol;
    cells.col1 = endCol;
    const former = previous?.body;
    const fadeMask = fade ? former?.fadeMask?.height === out.height && former.fade?.from === fade.from * dpr && former.fade.to === fade.to * dpr
        ? former.fadeMask : makeFadeMask(out, fade) : null;
    return {
        key,
        cells,
        opacity: initialOpacity,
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

function pow2Shift(value) {
    if (value <= 0 || (value & (value - 1)) !== 0) return -1;
    return 31 - Math.clz32(value);
}

function samplePlanet(out, grid, layer, time, theme, palette, previous) {
    const planet = planetPresentation(layer, time);
    if (planet.cells) planet.colourPalette = PLANET_PALETTES[theme];
    const body = planetBody(out, grid, planet, layer.fade, palette, previous, theme, layer.soft === true);
    const { cells, opacity } = body;
    const retypeS = layer.retypeTimeS;
    const cellW = grid.cell[0], cellH = grid.cell[1];
    const shiftW = pow2Shift(cellW), shiftH = pow2Shift(cellH);
    const pow2 = shiftW >= 0 && shiftH >= 0;
    const cols = grid.cols;
    const rampCount = cells.ramp;
    const rampAt = cells.rampAt, rampAt32 = cells.rampAt32, rampGlyph = cells.rampGlyph, rampRgba = cells.rampRgba, rampRgba32 = cells.rampRgba32;
    const outAt32 = out.at32, outGlyph = out.glyph, outRgba = out.rgba, outRgba32 = out.rgba32;
    const maxCount = outGlyph.length;
    const rampCell = out.rampCell;
    const rampCellDirty = out.rampCellDirty;
    let dirtyCount = out.rampCellDirtyCount;
    let count = out.count;
    const unitOpacity = opacity === 1;
    const rampEnd = glyphRampFirstTile + rampLevels;
    if (unitOpacity && count + rampCount <= maxCount) {
        if (rampCount > 0) {
            outAt32.set(rampAt32.subarray(0, rampCount), count);
            outRgba32.set(rampRgba32.subarray(0, rampCount), count);
            outGlyph.set(rampGlyph.subarray(0, rampCount), count);
            if (retypeS !== undefined) {
                const glyphCount = cells.glyphCount;
                const glyphPos = cells.glyphPos;
                if (cells.exactCellMap) {
                    const glyphCi = cells.glyphCi, glyphCj = cells.glyphCj;
                    for (let g = 0; g < glyphCount; g++) {
                        const r = glyphPos[g];
                        outGlyph[count + r] = glyphRampFirstTile - 1 + planetRetypeLevel(glyphCi[g], glyphCj[g], rampGlyph[r] - glyphRampFirstTile + 1, retypeS);
                    }
                } else {
                    for (let g = 0; g < glyphCount; g++) {
                        const r = glyphPos[g];
                        const x = rampAt[r * 2], y = rampAt[r * 2 + 1];
                        const ci = pow2 ? x >>> shiftW : (x / cellW) | 0;
                        const cj = pow2 ? y >>> shiftH : (y / cellH) | 0;
                        outGlyph[count + r] = glyphRampFirstTile - 1 + planetRetypeLevel(ci, cj, rampGlyph[r] - glyphRampFirstTile + 1, retypeS);
                    }
                }
            }
            if (rampCell) {
                if (cells.exactCellMap) {
                    const activeCells = cells.activeCells;
                    const cellEndIdx = cells.cellEndIdx, cellEndRamp = cells.cellEndRamp;
                    for (let c = 0; c < activeCells; c++) {
                        const cellIdx = cellEndIdx[c];
                        if (rampCell[cellIdx] < 0) rampCellDirty[dirtyCount++] = cellIdx;
                        rampCell[cellIdx] = count + cellEndRamp[c];
                    }
                } else {
                    let lastCellIdx = -1;
                    for (let r = 0; r < rampCount; r++) {
                        const r2 = r * 2;
                        const x = rampAt[r2], y = rampAt[r2 + 1];
                        const ci = pow2 ? x >>> shiftW : (x / cellW) | 0;
                        const cj = pow2 ? y >>> shiftH : (y / cellH) | 0;
                        const cellIdx = cj * cols + ci;
                        if (cellIdx !== lastCellIdx) {
                            if (rampCell[cellIdx] < 0) rampCellDirty[dirtyCount++] = cellIdx;
                            lastCellIdx = cellIdx;
                        }
                        rampCell[cellIdx] = count + r;
                    }
                }
            }
            count += rampCount;
        }
    } else {
        let lastCellIdx = -1;
        for (let r = 0; r < rampCount; r++) {
            const r4 = r * 4;
            const rawAlpha = rampRgba[r4 + 3];
            const alpha = unitOpacity ? rawAlpha : Math.round(rawAlpha * opacity);
            if (alpha <= 0 || count >= maxCount) continue;
            const at = count++;
            const r2 = r * 2;
            const x = rampAt[r2], y = rampAt[r2 + 1];
            let glyph = rampGlyph[r];
            let ci = -1, cj = -1;
            if (retypeS !== undefined && glyph >= glyphRampFirstTile && glyph < rampEnd) {
                ci = pow2 ? x >>> shiftW : (x / cellW) | 0;
                cj = pow2 ? y >>> shiftH : (y / cellH) | 0;
                glyph = glyphRampFirstTile - 1 + planetRetypeLevel(ci, cj, glyph - glyphRampFirstTile + 1, retypeS);
            }
            outAt32[at] = rampAt32[r];
            outGlyph[at] = glyph;
            if (rampCell) {
                if (ci < 0) {
                    ci = pow2 ? x >>> shiftW : (x / cellW) | 0;
                    cj = pow2 ? y >>> shiftH : (y / cellH) | 0;
                }
                const cellIdx = cj * cols + ci;
                if (cellIdx !== lastCellIdx) {
                    if (rampCell[cellIdx] < 0) rampCellDirty[dirtyCount++] = cellIdx;
                    lastCellIdx = cellIdx;
                }
                rampCell[cellIdx] = at;
            }
            if (unitOpacity) {
                outRgba32[at] = rampRgba32[r];
            } else {
                const at4 = at * 4;
                outRgba[at4] = rampRgba[r4];
                outRgba[at4 + 1] = rampRgba[r4 + 1];
                outRgba[at4 + 2] = rampRgba[r4 + 2];
                outRgba[at4 + 3] = alpha;
            }
        }
    }
    out.count = count;
    out.rampCellDirtyCount = dirtyCount;
    if (planet.ring) samplePlanetRing(out, grid, planet, palette, layer.fade);
    if (!layer.digits) return body;
    // Home's digits: a sparse share of the lit cells in the planet's ink, a share of them retyping each step.
    const step = Math.floor((layer.digitTimeS ?? time) / glyphDigitStepS);
    const ink = out.ink;
    const { light, base, ink: cellInk, row0, row1, col0, col1 } = cells;
    for (let j = row0; j < row1; j++) {
        const rowOff = j * cols;
        const py = (j + 0.5) * cellH;
        for (let i = col0; i < col1; i++) {
            const n = rowOff + i;
            const amount = light[n];
            if (amount === 0) continue;
            if (cellHash(i + 31, j + 7) >= 0.42) continue;
            const local = cellHash(i + 9, j + 2) < 0.35 ? step : 0;
            const digit = Math.floor(cellHash(i + local * 7 + 3, j - local * 13) * 10);
            const alpha = fadeBetween(amount, 0.05, 0.35) * 0.55 * base[n] * opacity;
            ink[0] = cellInk[n * 3]; ink[1] = cellInk[n * 3 + 1]; ink[2] = cellInk[n * 3 + 2];
            if (alpha >= 0.012) writeSprite(out, (i + 0.5) * cellW, py, glyphRampFirstTile + bodyLevel(amount, digit), ink, alpha);
        }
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

/** Whether the front paints a cover sprite in the cell containing this point. */
export function frontGlyphCoversPoint(layer, cell, dpr, point) {
    const { shape, rect, origin, mode, cover } = layer;
    if (mode !== 'decode' || !cover || !rect) return false;
    const cw = Math.max(1, Math.round(cell[0] * dpr)), ch = Math.max(1, Math.round(cell[1] * dpr));
    const i = Math.floor(point.x * dpr / cw), j = Math.floor(point.y * dpr / ch);
    const x = (i + 0.5) * cw / dpr, y = (j + 0.5) * ch / dpr;
    if (x < rect.x || x >= rect.x + rect.width || y < rect.y || y >= rect.y + rect.height) return false;
    const ox = origin?.x ?? rect.x + rect.width / 2, oy = origin?.y ?? rect.y + rect.height / 2;
    return frontCellEdge(shape, x, y, ox, Math.abs(y - oy), layer.front, layer.ragged, i, j) >= 0;
}

function frontCellEdge(shape, x, y, ox, absDy, front, ragged, i, j) {
    return shape === 'horizontal' ? front - y + (cellHash(i, j) - 0.5) * ragged
        : frontEdge(shape, Math.abs(x - ox), absDy, front, ragged, i, j);
}

function sampleFront(out, grid, layer, time, palette) {
    const { rect, origin, shape, front, band, ragged, alpha, ink, mode, inkMap, cover, climbProgress, sparse } = layer;
    const area = rect ?? { x: 0, y: 0, width: out.width / out.dpr, height: out.height / out.dpr };
    const ox = origin?.x ?? area.x + area.width / 2, oy = origin?.y ?? area.y + area.height / 2;
    const [dw, dh] = grid.cell;
    const step = Math.floor(time * 6);
    const firstRow = Math.max(0, Math.floor(area.y * out.dpr / dh - 0.5));
    const endRow = Math.min(grid.rows, Math.ceil((area.y + area.height) * out.dpr / dh + 0.5));
    const firstCol = Math.max(0, Math.floor(area.x * out.dpr / dw - 0.5));
    const endCol = Math.min(grid.cols, Math.ceil((area.x + area.width) * out.dpr / dw + 0.5));
    const circleRing = shape === 'circle' && !cover && climbProgress === undefined && !sparse;
    const ringMargin = band + 0.5 * ragged + 1e-9;
    const ringOuter = front + ringMargin;
    const ringOuter2 = ringOuter > 0 ? ringOuter * ringOuter : -1;
    const ringInner = front - ringMargin;
    const ringInner2 = ringInner > 0 ? ringInner * ringInner : -1;
    const areaRight = area.x + area.width;
    const areaBottom = area.y + area.height;
    for (let j = firstRow; j < endRow; j++) {
        const y = (j + 0.5) * dh / out.dpr;
        if (y < area.y || y >= areaBottom) continue;
        const absDy = Math.abs(y - oy);
        if (circleRing && absDy >= ringOuter) continue;
        const dy2 = absDy * absDy;
        for (let i = firstCol; i < endCol; i++) {
            const x = (i + 0.5) * dw / out.dpr;
            if (x < area.x || x >= areaRight) continue;
            if (circleRing) {
                const absDx = Math.abs(x - ox);
                const d2 = absDx * absDx + dy2;
                if (d2 >= ringOuter2 || (ringInner2 > 0 && d2 <= ringInner2)) continue;
            }
            const mapped = inkMap && j < inkMap.rows && i < inkMap.cols ? inkMap.rgba[(j * inkMap.cols + i) * 4 + 3] / 255 : 0;
            const inkWeight = inkMap ? mapped : 1;
            if (inkWeight === 0 && !cover) continue;
            const edge = frontCellEdge(shape, x, y, ox, absDy, front, ragged, i, j);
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
    let storage = { at: new Uint16Array(0), at32: new Uint32Array(0), glyph: new Uint8Array(0), rgba: new Uint8Array(0), rgba32: new Uint32Array(0) };
    // The planet's ramp sprite in each cell this frame, so a landing traveller can take its cell over.
    let rampCell = new Int32Array(0);
    let rampCellDirty = new Int32Array(0);
    const ink = [0, 0, 0];
    const out = { at: storage.at, at32: storage.at32, glyph: storage.glyph, rgba: storage.rgba, rgba32: storage.rgba32, ink, dpr: 1, width: 0, height: 0, count: 0, rampCell: null, rampCellDirty, rampCellDirtyCount: 0 };
    // Each planet layer of a frame (a dissolving mark over the planet it falls into) keeps its own shading between frames.
    const previousBodies = [];
    const sampleField = createGlyphFieldSampler();
    return function sample(scene, { time = 0 } = {}) {
        const { dpr, theme, view, layers } = scene;
        const width = Math.round(view.w * dpr), height = Math.round(view.h * dpr);
        const pitch = scene.cell ?? glyphPitch;
        const cw = Math.max(1, Math.round(pitch[0] * dpr));
        const ch = Math.max(1, Math.round(pitch[1] * dpr));
        const cell = [cw, ch];
        const cols = Math.ceil(width / cw), rows = Math.ceil(height / ch);
        const grid = { cell, cols, rows, origin: [0, 0] };
        let capacity = 0;
        let needsRampCell = false;
        const gridSize = cols * rows;
        const latticePerCell = Math.ceil(cw / dpr / latticePitch) * Math.ceil(ch / dpr / latticePitch);
        for (let i = 0; i < layers.length; i++) {
            const layer = layers[i];
            const kind = layer.kind;
            if (kind === 'field') continue;
            if (kind === 'placed') capacity += layer.cells.length / 7;
            else if (kind === 'traveller') {
                needsRampCell = true;
                capacity += layer.particles.length / 8 * (layer.small && layer.stepMorphProgress !== undefined ? 3 : 1);
            } else if (kind === 'planet') {
                if (layer.ring) {
                    capacity += gridSize * (3 + latticePerCell);
                } else {
                    const g = layer.geometry;
                    const from = layer.fall?.from;
                    const k = from ? smooth((time - (layer.fall.startS ?? 0)) / layer.fall.durationS) : 1;
                    const pcx = from ? mix(from.cx, g.cx, k) : g.cx;
                    const pcy = from ? mix(from.cy, g.cy, k) : g.cy;
                    const pR = from ? mix(from.R, g.R, k) : g.R;
                    const pMark = clamp(layer.mark ?? 0);
                    const pSpan = reach(pMark) * pR;
                    const px = cw / dpr, py = ch / dpr;
                    const r0 = Math.max(0, Math.floor((pcy - pSpan) / py) - 1);
                    const r1 = Math.min(rows, Math.ceil((layer.fade?.to ?? height / dpr) * dpr / ch), Math.ceil((pcy + pSpan) / py) + 1);
                    const c0 = Math.max(0, Math.floor((pcx - pSpan) / px) - 1);
                    const c1 = Math.min(cols, Math.ceil((pcx + pSpan) / px) + 1);
                    const pBox = Math.max(0, r1 - r0) * Math.max(0, c1 - c0);
                    capacity += pBox * ((layer.digits ? 2 : 1) + latticePerCell);
                }
            } else {
                if (kind === 'front' && layer.mode === 'decode') needsRampCell = true;
                capacity += gridSize * (kind === 'front' && (layer.cover || layer.climbProgress !== undefined) ? 2 : 1);
            }
        }
        if (capacity > storage.glyph.length) {
            const atBuf = new Uint16Array(capacity * 2);
            const rgbaBuf = new Uint8Array(capacity * 4);
            storage = { at: atBuf, at32: new Uint32Array(atBuf.buffer), glyph: new Uint8Array(capacity), rgba: rgbaBuf, rgba32: new Uint32Array(rgbaBuf.buffer) };
        }
        out.at = storage.at;
        out.at32 = storage.at32;
        out.glyph = storage.glyph;
        out.rgba = storage.rgba;
        out.rgba32 = storage.rgba32;
        out.dpr = dpr;
        out.width = width;
        out.height = height;
        out.count = 0;
        out.rampCell = null;
        const palette = PLANET_PALETTES[theme];
        let body;
        let field;
        let planets = 0;
        // The Loading mark's sweep runs over everything drawn from its body on: body, decode band and gathering glyphs.
        let swept = null, sweptFrom = 0;
        for (let i = 0; i < layers.length; i++) {
            const layer = layers[i];
            const kind = layer.kind;
            if (kind === 'field') { field = layer; continue; }
            if (kind === 'placed') {
                const { cells } = layer;
                for (let p = 0; p < cells.length; p += 7) {
                    ink[0] = cells[p + 3]; ink[1] = cells[p + 4]; ink[2] = cells[p + 5];
                    writeSprite(out, cells[p] * dpr, cells[p + 1] * dpr, cells[p + 2], ink, cells[p + 6]);
                }
                continue;
            }
            const layerPalette = layer.tone ? tonedPalette(theme, layer.tone) : palette;
            if (kind === 'planet') {
                // Glyphs flying over or decoding into a body take its cells' characters (`cellLevel`).
                if (needsRampCell) {
                    if (rampCell.length < gridSize) {
                        rampCell = new Int32Array(gridSize).fill(-1);
                        rampCellDirty = new Int32Array(gridSize);
                        out.rampCellDirty = rampCellDirty;
                        out.rampCellDirtyCount = 0;
                    } else if (out.rampCellDirtyCount > 0) {
                        for (let d = 0; d < out.rampCellDirtyCount; d++) rampCell[rampCellDirty[d]] = -1;
                        out.rampCellDirtyCount = 0;
                    }
                    out.rampCell = rampCell;
                }
                if (layer.sweep) { swept = layer; sweptFrom = out.count; }
                body = previousBodies[planets] = samplePlanet(out, grid, layer, time, theme, layerPalette, previousBodies[planets]);
                planets++;
                continue;
            }
            if (kind === 'traveller') { sampleTravellers(out, grid, layer, layer.presentationTimeS ?? time, theme, layerPalette); continue; }
            if (kind === 'front') sampleFront(out, grid, layer, time, layerPalette);
        }
        previousBodies.length = planets;
        if (swept) {
            applySweepPass(out, sweptFrom, swept.sweep, swept.geometry.cx, swept.geometry.cy, theme === 'dark' ? 255 : 0);
        }
        const count = out.count;
        return {
            width, height, grid,
            sprites: { at: out.at.subarray(0, count * 2), rgba: out.rgba.subarray(0, count * 4), glyph: out.glyph.subarray(0, count) },
            body: body?.body ?? null,
            field: sampleField(field, time, width, height, dpr, theme, palette),
        };
    };
}

/** Static consumers own their single frame. */
export function glyphFrame(scene, motion) {
    return createGlyphFrameSampler()(scene, motion);
}
