import { PLANET_SAMPLER, PLANET_SCENE_RENDERER } from './planet.mjs';

const { gradient, lightForReveal } = PLANET_SAMPLER;
const { sceneHash: hash } = PLANET_SCENE_RENDERER;
const pitch = 6;
const fieldStep = 2;
const rippleLifeS = 2.6;
const rippleSpeed = 550;
const rippleBand = 30;
const trailTau = 1.1;
export const glyphFieldTrailCell = 16;
const trailRadius = glyphFieldTrailCell * 2.6;
const trailFloor = 0.015;
export const glyphFieldTrailLifeS = trailTau * Math.log(0.3 / trailFloor);
export const glyphFieldRippleLifeS = rippleLifeS;
export const glyphFieldDurationS = 5;
export const glyphDotRadii = [0.62, 0.78, 0.92, 1.08];
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

export function fieldDotLayer(options) {
    return { kind: 'field', ...options };
}

const clamp = (value) => (value < 0 ? 0 : value > 1 ? 1 : value);
const mix = (a, b, k) => a + (b - a) * k;
const smooth = (value) => { const k = value < 0 ? 0 : value > 1 ? 1 : value; return k * k * (3 - 2 * k); };
const empty = Object.freeze([]);
const planetLight = lightForReveal(1);

export function glyphFieldPhase(seconds) {
    const progress = clamp(seconds / glyphFieldDurationS);
    return 0.5 * glyphFieldDurationS * (progress - progress ** 3 + 0.5 * progress ** 4);
}

// The light theme's deep ink: each pastel keeps its hue and is pulled down to a saturated ink.
function deepInk([r, g, b]) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2;
    const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
    let h = 0;
    if (d) { h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4; h *= 60; if (h < 0) h += 360; }
    if (h > 28 && h < 62) h -= (h - 28) * 0.35;
    const S = Math.min(0.96, s * 1.15 + 0.3), L = 0.15 + 0.17 * l;
    const c = (1 - Math.abs(2 * L - 1)) * S, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = L - c / 2;
    const [R, G, B] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return [Math.round((R + m) * 255), Math.round((G + m) * 255), Math.round((B + m) * 255)];
}

// The website's quiet material: neutral ink, with the planet's hues drifting in by position in slow, wide bands.
const fieldInk = { light: [52, 44, 38], dark: [236, 230, 220] };
const fieldHueTint = 0.3;

// Grow-only column scratch for createField (eliminates rows * cols redundant x/round recomputation).
let fieldColCap = 0;
let fieldColXA = new Float64Array(0);
let fieldColXB = new Float64Array(0);
let fieldColPxRound = new Int32Array(0);

function createField(width, height, step, palette, seed, theme, dpr) {
    const cols = Math.ceil(width / step), rows = Math.ceil(height / step);
    const count = cols * rows;
    const glyph = new Uint8Array(count), at = new Uint16Array(count * 2), rgba = new Uint8Array(count * 4);
    const at32 = IS_LITTLE_ENDIAN ? new Uint32Array(at.buffer) : null;
    const rgba32 = IS_LITTLE_ENDIAN ? new Uint32Array(rgba.buffer) : null;
    const dark = theme !== 'light';
    const ink = fieldInk[dark ? 'dark' : 'light'];
    const ink0 = ink[0], ink1 = ink[1], ink2 = ink[2];
    const hues = Array.from({ length: 65 }, (_, k) => {
        const c = gradient(palette.body, 0.04 + (k / 64) * 0.82);
        return dark ? c.map((v) => v + (255 - v) * 0.34) : deepInk(c);
    });
    if (cols > fieldColCap) {
        fieldColCap = cols;
        fieldColXA = new Float64Array(cols);
        fieldColXB = new Float64Array(cols);
        fieldColPxRound = new Int32Array(cols);
    }
    for (let i = 0; i < cols; i++) {
        const x = (i + 0.5) * step / dpr;
        fieldColXA[i] = x * 0.0021;
        fieldColXB[i] = x * 0.0009;
        fieldColPxRound[i] = Math.round((i + 0.5) * step);
    }
    const seedTerm = Math.imul(seed, 1274126177);
    const dotRadiiLen = glyphDotRadii.length;
    const tintScale = 0.72 * fieldHueTint;
    for (let j = 0; j < rows; j++) {
        const y = (j + 0.5) * step / dpr;
        const yA = y * 0.0013;
        const yB = y * 0.0017;
        const pyRound = Math.round((j + 0.5) * step);
        const pyShift = (pyRound & 0xffff) << 16;
        const rowOff = j * cols;
        const yHashSeed = (Math.imul(j, 668265263) + seedTerm) | 0;
        for (let i = 0; i < cols; i++) {
            const index = rowOff + i;
            const drift = Math.sin(fieldColXA[i] + yA) + Math.sin(yB - fieldColXB[i] + 1.7);
            const absDrift = drift < 0 ? -drift : drift;
            const tkRaw = (absDrift - 0.1) / 1.05;
            const tk = tkRaw < 0 ? 0 : tkRaw > 1 ? 1 : tkRaw;
            const tint = tk * tk * (3 - 2 * tk) * tintScale;
            let along = (0.5 + 0.3 * drift) % 1;
            if (along < 0) along += 1;
            const hue = hues[Math.round((along < 0.5 ? along * 2 : 2 - along * 2) * 64)];
            let h = (Math.imul(i, 374761393) + yHashSeed) | 0;
            h = Math.imul(h ^ (h >>> 13), 1274126177);
            const hv = ((h ^ (h >>> 16)) >>> 0) / 4294967296;
            glyph[index] = 21 + Math.floor(hv * dotRadiiLen);
            const r = Math.round(ink0 + (hue[0] - ink0) * tint);
            const g = Math.round(ink1 + (hue[1] - ink1) * tint);
            const b = Math.round(ink2 + (hue[2] - ink2) * tint);
            if (IS_LITTLE_ENDIAN) {
                at32[index] = ((fieldColPxRound[i] & 0xffff) | pyShift) >>> 0;
                rgba32[index] = ((r & 255) | ((g & 255) << 8) | ((b & 255) << 16) | (255 << 24)) >>> 0;
            } else {
                at[index * 2] = fieldColPxRound[i];
                at[index * 2 + 1] = pyRound;
                const index4 = index * 4;
                rgba[index4] = r;
                rgba[index4 + 1] = g;
                rgba[index4 + 2] = b;
                rgba[index4 + 3] = 255;
            }
        }
    }
    const maskCols = Math.ceil(cols / fieldStep), maskRows = Math.ceil(rows / fieldStep);
    const mask = { width: maskCols, height: maskRows, rgba: new Uint8Array(maskCols * maskRows * 4).fill(255) };
    const frame = { sprites: { glyph, at, rgba }, mask, maskExtent: [mask.width * step * fieldStep, mask.height * step * fieldStep], revision: 0 };
    return { width, height, step, palette, seed, theme, frame, phase: NaN, quiet: null, strength: NaN, planet: '', active: false };
}

function sameQuietZones(left, right) {
    if (left === right) return true;
    if (!left || !right || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) {
        const a = left[i], b = right[i];
        if (a === b) continue;
        if (
            a.x !== b.x || a.y !== b.y || a.width !== b.width || a.height !== b.height
            || a.level !== b.level || a.feather !== b.feather
        ) return false;
    }
    return true;
}

// Grow-only scratch buffers for sampleField mask computation (bit-exact IEEE-754 parity).
let maskColCap = 0;
let maskColX = new Float64Array(0);
let maskColX08 = new Float64Array(0);
let maskColU1 = new Float64Array(0);
let maskColU2 = new Float64Array(0);
let maskColB1Idx = new Int32Array(0);
let maskColB2Idx = new Int32Array(0);
let band1UniqueI = new Int32Array(0);
let band2UniqueI = new Int32Array(0);
let band1Hashes = new Float64Array(0);
let band2Hashes = new Float64Array(0);
let quietScratchCap = 0;
let quietX0 = new Float64Array(0);
let quietX1 = new Float64Array(0);
let quietY0 = new Float64Array(0);
let quietY1 = new Float64Array(0);
let quietLevel = new Float64Array(0);
let quietInvFeather = new Float64Array(0);
let quietRowDy = new Float64Array(0);

export function createGlyphFieldSampler() {
    let field;
    return (layer, time, width, height, dpr, theme, palette) => {
        if (!layer || layer.mode === 'off' || !width || !height) return null;
        const { quiet = empty, seed = 0, strength = 1, stirs = empty, ripples = empty, phaseS = 0, planet } = layer;
        const step = Math.max(1, Math.round(pitch * dpr));
        if (!field || field.width !== width || field.height !== height || field.step !== step || field.seed !== seed || field.palette !== palette || field.theme !== theme) {
            field = createField(width, height, step, palette, seed, theme, dpr);
        }
        const planetKey = planet ? `${planet.cx}/${planet.cy}/${planet.R}` : '';
        const stampTime = time = layer.mode === 'still' ? glyphFieldDurationS : layer.stampTimeS ?? time;
        const { mask } = field.frame;
        const phase = phaseS + glyphFieldPhase(layer.mode === 'still' ? time : layer.elapsedS ?? time);
        const active = layer.mode === 'animated' && (
            stirs.some(stamp => time >= stamp.at && time - stamp.at < glyphFieldTrailLifeS)
            || ripples.some(ripple => time >= ripple.at && time - ripple.at < rippleLifeS));
        if (!active && !field.active && phase === field.phase && sameQuietZones(quiet, field.quiet) && strength === field.strength && planetKey === field.planet) return field.frame;
        field.active = active;
        field.phase = phase;
        field.quiet = quiet;
        field.strength = strength;
        field.planet = planetKey;
        field.frame.revision++;
        const cell = step * fieldStep / dpr;
        const maxAlpha = theme === 'dark' ? 0.56 : 0.42;
        const light0 = planetLight[0], light1 = planetLight[1];
        const maskW = mask.width, maskH = mask.height, maskRgba = mask.rgba;
        // Hoist frame-constant noise3 Z terms.
        const z1 = phase * 0.18 + seed;
        const k1 = Math.floor(z1), w1 = smooth(z1 - k1);
        const z2 = phase * 0.35 + seed + 17;
        const k2 = Math.floor(z2), w2 = smooth(z2 - k2);
        const phaseX1 = phase * 0.1;
        const phaseX2 = phase * 0.08;
        const phaseY1 = phase * 0.06;
        const phaseBand = phase * 1.3;
        const hasPlanet = Boolean(planet);
        const pcx = hasPlanet ? planet.cx : 0;
        const pcy = hasPlanet ? planet.cy : 0;
        const pR = hasPlanet ? planet.R : 1;
        const quietLen = quiet.length;
        if (quietLen > quietScratchCap) {
            quietScratchCap = quietLen;
            quietX0 = new Float64Array(quietLen);
            quietX1 = new Float64Array(quietLen);
            quietY0 = new Float64Array(quietLen);
            quietY1 = new Float64Array(quietLen);
            quietLevel = new Float64Array(quietLen);
            quietInvFeather = new Float64Array(quietLen);
            quietRowDy = new Float64Array(quietLen);
        }
        for (let q = 0; q < quietLen; q++) {
            const zone = quiet[q];
            quietX0[q] = zone.x;
            quietX1[q] = zone.x + zone.width;
            quietY0[q] = zone.y;
            quietY1[q] = zone.y + zone.height;
            quietLevel[q] = zone.level ?? 0.28;
            quietInvFeather[q] = zone.feather ?? 150;
        }
        // Precompute per-column X coordinates, noise cube indices, and smooth weights once per frame.
        if (maskW > maskColCap) {
            maskColCap = maskW;
            maskColX = new Float64Array(maskW);
            maskColX08 = new Float64Array(maskW);
            maskColU1 = new Float64Array(maskW);
            maskColU2 = new Float64Array(maskW);
            maskColB1Idx = new Int32Array(maskW);
            maskColB2Idx = new Int32Array(maskW);
            band1UniqueI = new Int32Array(maskW);
            band2UniqueI = new Int32Array(maskW);
            band1Hashes = new Float64Array(maskW * 8);
            band2Hashes = new Float64Array(maskW * 8);
        }
        let b1Count = 0;
        let b2Count = 0;
        let prevInitI1 = NaN;
        let prevInitI2 = NaN;
        for (let i = 0; i < maskW; i++) {
            const x = (i + 0.5) * cell;
            maskColX[i] = x;
            maskColX08[i] = x * 0.8;
            const x1 = x / 190 + phaseX1;
            const i1 = Math.floor(x1);
            maskColU1[i] = smooth(x1 - i1);
            if (i1 !== prevInitI1) {
                prevInitI1 = i1;
                band1UniqueI[b1Count++] = i1;
            }
            maskColB1Idx[i] = (b1Count - 1) << 3;
            const x2 = x / 70 - phaseX2;
            const i2 = Math.floor(x2);
            maskColU2[i] = smooth(x2 - i2);
            if (i2 !== prevInitI2) {
                prevInitI2 = i2;
                band2UniqueI[b2Count++] = i2;
            }
            maskColB2Idx[i] = (b2Count - 1) << 3;
        }
        // Hoist active stir/ripple decay constants once per frame when active.
        let activeStirs = null;
        let activeRipples = null;
        if (active) {
            if (stirs.length > 0) {
                for (let s = 0; s < stirs.length; s++) {
                    const stamp = stirs[s];
                    const age = stampTime - stamp.at;
                    const decay = 0.3 * Math.exp(-age / trailTau);
                    if (age < 0 || decay < trailFloor) continue;
                    (activeStirs ??= []).push(stamp.x, stamp.y, decay);
                }
            }
            if (ripples.length > 0) {
                for (let r = 0; r < ripples.length; r++) {
                    const ripple = ripples[r];
                    const age = stampTime - ripple.at;
                    if (age < 0 || age >= rippleLifeS) continue;
                    const fadeSq = (1 - age / rippleLifeS) ** 2;
                    (activeRipples ??= []).push(ripple.x, ripple.y, rippleSpeed * age, fadeSq);
                }
            }
        }
        // Consecutive mask rows (~12 rows for scale 150, ~4 rows for scale 52) share the exact same
        // integer j1/j2 noise cube band; caching the band's 8-corner hashes cuts hash() calls ~10x
        // while keeping 100% bit-exact IEEE-754 arithmetic.
        let cachedJ1 = NaN;
        let cachedJ2 = NaN;
        for (let j = 0; j < maskH; j++) {
            const y = (j + 0.5) * cell;
            const y1 = y / 150 - phaseY1;
            const j1 = Math.floor(y1), v1 = smooth(y1 - j1);
            if (j1 !== cachedJ1) {
                cachedJ1 = j1;
                for (let b = 0; b < b1Count; b++) {
                    const i1 = band1UniqueI[b];
                    const off = b << 3;
                    band1Hashes[off] = hash(i1, j1, k1);
                    band1Hashes[off + 1] = hash(i1 + 1, j1, k1);
                    band1Hashes[off + 2] = hash(i1, j1 + 1, k1);
                    band1Hashes[off + 3] = hash(i1 + 1, j1 + 1, k1);
                    band1Hashes[off + 4] = hash(i1, j1, k1 + 1);
                    band1Hashes[off + 5] = hash(i1 + 1, j1, k1 + 1);
                    band1Hashes[off + 6] = hash(i1, j1 + 1, k1 + 1);
                    band1Hashes[off + 7] = hash(i1 + 1, j1 + 1, k1 + 1);
                }
            }
            const y2 = y / 52;
            const j2 = Math.floor(y2), v2 = smooth(y2 - j2);
            if (j2 !== cachedJ2) {
                cachedJ2 = j2;
                for (let b = 0; b < b2Count; b++) {
                    const i2 = band2UniqueI[b];
                    const off = b << 3;
                    band2Hashes[off] = hash(i2, j2, k2);
                    band2Hashes[off + 1] = hash(i2 + 1, j2, k2);
                    band2Hashes[off + 2] = hash(i2, j2 + 1, k2);
                    band2Hashes[off + 3] = hash(i2 + 1, j2 + 1, k2);
                    band2Hashes[off + 4] = hash(i2, j2, k2 + 1);
                    band2Hashes[off + 5] = hash(i2 + 1, j2, k2 + 1);
                    band2Hashes[off + 6] = hash(i2, j2 + 1, k2 + 1);
                    band2Hashes[off + 7] = hash(i2 + 1, j2 + 1, k2 + 1);
                }
            }
            const y06 = y * 0.6;
            const pdy = hasPlanet ? y - pcy : 0;
            const pdy2 = pdy * pdy;
            const rowOff = j * maskW;
            for (let q = 0; q < quietLen; q++) {
                const dy0 = quietY0[q] - y;
                const dy1 = y - quietY1[q];
                quietRowDy[q] = dy0 > 0 ? dy0 : dy1 > 0 ? dy1 : 0;
            }
            for (let i = 0; i < maskW; i++) {
                const x = maskColX[i];
                const u1 = maskColU1[i];
                const o1 = maskColB1Idx[i];
                const n1 = mix(
                    mix(mix(band1Hashes[o1], band1Hashes[o1 + 1], u1), mix(band1Hashes[o1 + 2], band1Hashes[o1 + 3], u1), v1),
                    mix(mix(band1Hashes[o1 + 4], band1Hashes[o1 + 5], u1), mix(band1Hashes[o1 + 6], band1Hashes[o1 + 7], u1), v1),
                    w1,
                );
                const u2 = maskColU2[i];
                const o2 = maskColB2Idx[i];
                const n2 = mix(
                    mix(mix(band2Hashes[o2], band2Hashes[o2 + 1], u2), mix(band2Hashes[o2 + 2], band2Hashes[o2 + 3], u2), v2),
                    mix(mix(band2Hashes[o2 + 4], band2Hashes[o2 + 5], u2), mix(band2Hashes[o2 + 6], band2Hashes[o2 + 7], u2), v2),
                    w2,
                );
                const noise = 0.68 * n1 + 0.32 * n2;
                const band = 0.5 + 0.5 * Math.sin((maskColX08[i] + y06) / 70 - phaseBand + noise * 5);
                const patch = smooth((noise + 0.1 * (band - 0.5) - 0.36) / 0.36);
                // The planet's halo is already dots on its own lattice: the field gives way, so the two grids never beat.
                let near = 0, beside = 1;
                if (hasPlanet) {
                    const dx = x - pcx, d = Math.sqrt(dx * dx + pdy2) || 1, q = d / pR;
                    beside = smooth((q - 0.97) / 0.19);
                    if (q < 5) {
                        const altitude = q > 1 ? q - 1 : 0;
                        const facing = clamp(((dx * light0 + pdy * light1) / d) * 0.8 + 0.5);
                        near = (0.62 * Math.exp(-altitude * 3.4) + 0.38 * Math.exp(-altitude * 1.05)) * (0.42 + 0.58 * facing);
                    }
                }
                let alpha = maxAlpha * patch * patch * (0.3 + 0.7 * (band + (1 - band) * near * 0.45)) * (1 - clamp(near * 2.4));
                if (active) {
                    let trail = 0, ring = 0;
                    if (activeStirs !== null) {
                        for (let s = 0; s < activeStirs.length; s += 3) {
                            const sdx = x - activeStirs[s], sdy = y - activeStirs[s + 1];
                            trail += (1 - smooth(Math.sqrt(sdx * sdx + sdy * sdy) / trailRadius)) * activeStirs[s + 2];
                        }
                    }
                    if (activeRipples !== null) {
                        for (let r = 0; r < activeRipples.length; r += 4) {
                            const rdx = x - activeRipples[r], rdy = y - activeRipples[r + 1];
                            const distance = Math.abs(Math.sqrt(rdx * rdx + rdy * rdy) - activeRipples[r + 2]);
                            ring += (1 - smooth(distance / rippleBand)) * activeRipples[r + 3];
                        }
                    }
                    alpha += maxAlpha * (trail < 0.6 ? trail : 0.6) * (0.8 + 1.2 * patch) * 0.85 + (ring < 1 ? ring : 1) * (0.5 + 0.5 * patch);
                }
                let dip = 1;
                if (quietLen > 0) {
                    for (let q = 0; q < quietLen; q++) {
                        const dx0 = quietX0[q] - x;
                        const dx1 = x - quietX1[q];
                        const dx = dx0 > 0 ? dx0 : dx1 > 0 ? dx1 : 0;
                        const dy = quietRowDy[q];
                        const dist = dx === 0 ? dy : dy === 0 ? dx : Math.sqrt(dx * dx + dy * dy);
                        const nextDip = mix(quietLevel[q], 1, smooth(dist / quietInvFeather[q]));
                        if (nextDip < dip) dip = nextDip;
                    }
                }
                maskRgba[(rowOff + i) * 4 + 3] = Math.round(255 * clamp(alpha * beside * strength * dip));
            }
        }
        return field.frame;
    };
}
