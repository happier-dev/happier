import {
    blendToneGreyWeight, createLoadingMarkScene, fieldDotLayer, glyphFrame, glyphRampChars, glyphRampFirstTile, loadingMarkApproachAt,
    loadingMarkDecodeS, loadingMarkRadius, loadingMarkRadiusAt, planetGlyphLayer, travellerGlyphLayer, type GlyphCellLook, type GlyphLayer,
    type GlyphPoint, type GlyphRect, type LoadingMarkInk,
} from '@happier-dev/brand/glyph-scene';
import { welcomePlanetPose, type WelcomePlanetState } from '@happier-dev/brand/planet-placement';

import { loadingMarkRhythm } from '@/components/atmosphere/moments/planetMomentTimeline';
import { unauthShellLayoutFor } from '@/components/onboarding/unauthShell/useUnauthShellLayout';

// The calmer gather (owner 12-11, FO-D44): the gather that ended at 0.98 s ends at 1.4 s. Flights, arrivals, the loose
// characters' birth and settle and a fast boot's decode stretch by this, each keeping its own easing.
const gatherStretch = 1.4 / 0.98;
// The descent waits 0.25 s after the gather for the one pass's light to cross, and moves with the longer gather; the
// seam, turn and fall keep their durations.
const descentDelayS = 0.25 + (1.4 - 0.98);
export const openingSceneSeconds = 3.17 + descentDelayS;
export const openingClimbSeconds = 1.85 + descentDelayS;
const turnStart = 1.22 + descentDelayS;
const turnEnd = 1.82 + descentDelayS;
const fallStart = 1.25 + descentDelayS;
const contact = 2.65 + descentDelayS;
const fallEnd = 2.8 + descentDelayS;
/** The planet assembles from here, its live characters arriving by `planetEndS`. */
const planetStartS = 1.55 + descentDelayS;
const planetEndS = 2.38 + descentDelayS;
const cell = [8, 16] as const;
const particleStride = 8;
const greyFloatInk = [126, 120, 134, 125] as const;
/** The mark's cells have all left by here (the last departs `turnStart + 0.7`). */
const markGoneS = turnStart + 0.7;
/** The earliest cell arrival (on the unstretched clock). */
const firstLandingS = 0.5;
/** The whole mark takes its colours together as it starts to fall: one row down, 0.1 s into the turn, over 0.25 s. */
const markColourFromS = turnStart + 0.1;
const markColourS = 0.25;
/** The Loading mark's body stands `markFit` of its radius each way (the kernel's mark fit). */
const markFit = 1.1;
/** Which ink a loose character is drawn in: the brand's colour, the grey float ink, or the Loading mark's own grey. */
const sunriseInk = 0, floatInk = 1, markGreyInk = 2;
type LooseInk = typeof sunriseInk | typeof floatInk | typeof markGreyInk;

/** `minLimb`: the highest place for the planet's upper edge where it lands, inside `windowRect` or the frame. */
type OpeningFrame = Readonly<{ width: number; height: number; windowRect?: GlyphRect; minLimb?: number }>;
/**
 * A slow boot's launch curtain already shows the Loading mark: the opening carries that very mark on. `sinceS` is how
 * long the curtain's mark has been on its clock at the opening's 0 s, `decodesIn` whether it decoded in from that clock's
 * start (else it continued the HTML shell's poster, already whole), `origin` where it stands.
 */
export type OpeningContinuation = Readonly<{ sinceS: number; decodesIn: boolean; origin: Readonly<{ cx: number; cy: number; R: number }> }>;

type OpeningGeometry = OpeningFrame & Readonly<{
    theme: 'dark' | 'light';
    /** The theme's ink the Loading mark stands grey in until the flyers colour it (`loadingMarkInk`); colour without. */
    ink?: LoadingMarkInk;
    continueFrom?: OpeningContinuation;
    cursor?: GlyphPoint;
    destinationPose?: WelcomePlanetState;
    /** In-app, the Welcome's own surface draws the planet under its text (`createOpeningPlanet`). */
    planet?: boolean;
}>;

function progress(time: number, from: number, to: number): number {
    return Math.max(0, Math.min(1, (time - from) / (to - from)));
}

const mix = (a: number, b: number, k: number): number => a + (b - a) * k;
const sine = (k: number): number => (1 - Math.cos(Math.PI * k)) / 2;
const cubicOut = (k: number): number => 1 - (1 - k) ** 3;
const smooth = (k: number): number => { const c = Math.max(0, Math.min(1, k)); return c * c * (3 - 2 * c); };
const dampedDenom = 1 - 7 * Math.exp(-6);
const damped = (k: number): number => (1 - (1 + 6 * k) * Math.exp(-6 * k)) / dampedDenom;

function variation(index: number, salt: number): number {
    let bits = Math.imul((index + 1) * 2654435761 ^ (salt + 7) * 40503, 1597334677);
    bits = Math.imul(bits ^ (bits >>> 15), 2246822519);
    return ((bits ^ (bits >>> 13)) >>> 0) / 4294967296;
}

function edgeOrigin(width: number, height: number, x: number, y: number, index: number): GlyphPoint {
    const angle = Math.atan2(y, x) + (variation(index, 15) - 0.5) * 1.1;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const distance = Math.min((width / 2 + 12) / Math.abs(cos), (height / 2 + 12) / Math.abs(sin));
    return { x: width / 2 + cos * distance, y: height / 2 + sin * distance };
}

type GatherTravel = {
    originX: number;
    originY: number;
    targetX: number;
    targetY: number;
    dx: number;
    dy: number;
    spreadOverLen: number;
    destinationX: number;
    destinationY: number;
    emit: number;
    arrival: number;
    arc: number;
    spread: number;
    tone: number;
    alpha: number;
};

type LiveTravel = Readonly<{
    originX: number;
    originY: number;
    targetX: number;
    targetY: number;
    emit: number;
    arrival: number;
    arc: number;
    tone: number;
    alpha: number;
}>;

/** Where the mark stands and how the planet falls to the pose and look the Welcome draws in this window. */
function openingPlacement({ width, height, windowRect, minLimb }: OpeningFrame, destinationPose: WelcomePlanetState) {
    const target = windowRect ?? { x: 0, y: 0, width, height };
    // The in-app compact window is a phone.
    const compact = unauthShellLayoutFor(target.width) === 'compact';
    const phone = compact && !windowRect;
    const centre = { x: width / 2, y: height * (phone ? 0.42 : 0.46) };
    const radius = phone ? width * 0.26 : Math.min(width, height) * 0.2;
    const rest = welcomePlanetPose(destinationPose, target, { phone: compact, minLimb });
    const end = { x: rest.cx + target.x, y: rest.cy + target.y };
    const fallAt = (time: number) => {
        const k = cubicOut(progress(time, fallStart, fallEnd) ** 1.5);
        return { cx: mix(centre.x, end.x, k), cy: mix(centre.y, end.y, k), R: mix(radius, rest.R, k) };
    };
    const planetAt = (seconds: number) => {
        if (seconds < planetStartS) return null;
        const { cx, cy, R } = fallAt(seconds);
        const impactSeconds = seconds - contact;
        const dy = impactSeconds >= 0 && impactSeconds < 0.24 ? 1.5 * Math.sin(Math.PI * impactSeconds / 0.24) : 0;
        const glow = impactSeconds >= 0 ? 0.5 * Math.exp(-impactSeconds / 0.12) : 0;
        return planetGlyphLayer({
            geometry: { ...rest, cx, cy: cy + dy, R, glow: (rest.glow ?? 1) + glow },
            digits: true, digitTimeS: 0, soft: compact, assemble: { startS: planetStartS, durationS: 2.38 - 1.55 },
        });
    };
    return { phone, centre, radius, end, fallAt, planetAt };
}

/** The opening's planet alone, on the scene's clock, for the surface that draws it beneath the Welcome's text. */
export function createOpeningPlanet(frame: OpeningFrame, destinationPose: WelcomePlanetState = 'welcome'): (seconds: number) => GlyphLayer | null {
    return openingPlacement(frame, destinationPose).planetAt;
}

/** Where along the brand's run a mark point is, for the flyer that lands on it (warm top-left to blue bottom-right). */
function runTone(centre: GlyphPoint, half: number, x: number, y: number): number {
    return Math.min(1, Math.max(0, 0.08 + ((y - centre.y) / half + 1) * 0.42 - (x - centre.x) / half * 0.1));
}

/**
 * Builds the start tables once. Every sample uses the same clock for the mark, travellers and planet.
 *
 * The opening's mark IS the Loading mark (owner, 2026-12-08): `createLoadingMarkScene`, the launch curtain's own scene,
 * decoding in (or, on a slow boot, the curtain's very mark carried on), grey in the theme's ink. It comes closer from
 * where the curtain shows it, its radius growing to full size as the last grey flyer lands on one of its cells; the one
 * pass of light crosses it, then it turns, takes its colours together and dissolves cell by cell as the planet falls
 * (owner 12-11, FO-D44).
 */
export function createOpeningTimeline({ width, height, theme, ink, continueFrom, windowRect, minLimb, cursor, planet = true, destinationPose = 'welcome' }: OpeningGeometry):
    (seconds: number) => readonly GlyphLayer[] {
    const { phone, centre, radius, end, fallAt, planetAt } = openingPlacement({ width, height, windowRect, minLimb }, destinationPose);
    // The mark stands as wide as the opening's mark always has (`radius / 1.05` each way) when the flyers land.
    const markRadius = radius / 1.05 / markFit;
    const sinceAtZero = continueFrom ? continueFrom.sinceS : 0;
    const landingSince = sinceAtZero + (firstLandingS + 0.25);
    const breathAt = (since: number) => loadingMarkRadiusAt({ R: 0 }, since);
    const markBase = markRadius - breathAt(landingSince);
    const markTone = ink && { ink, colour: 0 };
    // Source cells come from the Loading mark itself, as it stands when the flyers land, so the opening never traces a
    // second mark: one source per body cell, with that cell's character.
    const landing = glyphFrame({ view: { w: width, h: height }, cell, dpr: 1, theme,
        layers: [createLoadingMarkScene(loadingMarkRhythm)(landingSince, { cx: centre.x, cy: centre.y, R: markBase }, 1, undefined, undefined, undefined, sinceAtZero)[0]] }, { time: landingSince });
    const markCells: number[] = [];
    landing.sprites.glyph.forEach((glyph, index) => {
        if (glyph >= glyphRampFirstTile && glyph < glyphRampFirstTile + glyphRampChars.length) markCells.push(index);
    });
    const occupied = new Set<number>();
    const columns = landing.grid.cols;
    const cellIndex = (x: number, y: number) => Math.floor(y / cell[1]) * columns + Math.floor(x / cell[0]);
    for (const sprite of markCells) {
        occupied.add(cellIndex(landing.sprites.at[2 * sprite], landing.sprites.at[2 * sprite + 1]));
    }
    // Every cell of the mark leaves at its own time over the turn, the halo's cells too.
    const departureOf = (position: number) => turnStart + 0.7 * variation(position, 31);
    let lastArrival = firstLandingS;
    const sources: Array<Readonly<{ point: GlyphPoint; tone: number; departure: number }>> = [];
    const gatherTravels: GatherTravel[] = [];
    const liveTravels: LiveTravel[] = [];
    let gatherMinEmit = Infinity, gatherMaxArrival = -Infinity;
    let liveMinEmit = Infinity, liveMaxArrival = -Infinity;
    const launch = cursor ?? (phone ? { x: width / 2, y: height + 12 } : undefined);
    // The traveller layer accepts the brand's packed start/end/emit/duration/arc/tone tuples.
    for (let index = 0; index < markCells.length; index++) {
        const sprite = markCells[index];
        const point = { x: landing.sprites.at[2 * sprite], y: landing.sprites.at[2 * sprite + 1] };
        const nx = (point.x - centre.x) / radius;
        const ny = (point.y - centre.y) / radius;
        const position = cellIndex(point.x, point.y);
        const outline = [position - 1, position + 1, position - columns, position + columns]
            .some(neighbour => !occupied.has(neighbour));
        const tone = runTone(centre, radius / 1.05, point.x, point.y);
        const departure = departureOf(position);
        const lock = variation(position, 11);
        const arrival = gatherStretch * (outline ? firstLandingS + 0.25 * lock : 0.65 + 0.33 * lock ** 0.9);
        if (arrival > lastArrival) lastArrival = arrival;
        sources.push({ point, tone, departure });
        const stream = variation(position, 13) < 0.25;
        for (let copy = 0; copy < 2; copy++) {
            const at = arrival - copy * 0.06 * variation(index, 41);
            const fromLaunch = stream && copy === 0 ? launch : undefined;
            const origin = fromLaunch
                ? { x: fromLaunch.x + 14 * (variation(index, 15) - 0.5), y: fromLaunch.y + 14 * (variation(index, 16) - 0.5) }
                : edgeOrigin(width, height, copy === 0 ? nx : -nx, ny, index + copy * 9000);
            const flight = gatherStretch * (copy === 1 ? 0.75 + 0.3 * variation(index, 42)
                : fromLaunch ? 0.55 + 0.15 * variation(index, 14) : 0.7 + 0.25 * variation(index, 14));
            const emitAt = Math.max(0.02, at - flight);
            if (emitAt < gatherMinEmit) gatherMinEmit = emitAt;
            if (at > gatherMaxArrival) gatherMaxArrival = at;
            gatherTravels.push({
                originX: origin.x, originY: origin.y,
                targetX: point.x, targetY: point.y,
                dx: 0, dy: 0, spreadOverLen: 0,
                destinationX: point.x, destinationY: point.y,
                emit: emitAt, arrival: at,
                arc: fromLaunch ? 0.3 + 0.1 * variation(index, 17) : (variation(index, 17) - 0.5) * 0.35,
                spread: fromLaunch ? (variation(index, 18) - 0.5) * 90 : 0, tone,
                // The second copy is quieter, as the lab's gather.
                alpha: copy === 1 ? 0.55 + 0.3 * variation(index, 45) : fromLaunch ? 0.95 : 0.65 + 0.3 * variation(index, 19),
            });
        }
    }
    let totalTravels = gatherTravels.length;
    for (let y = -radius + cell[1] / 2; y < radius && sources.length > 0; y += cell[1]) {
        for (let x = -radius + cell[0] / 2; x < radius; x += cell[0]) {
            if (Math.hypot(x, y) >= radius) continue;
            const index = totalTravels;
            const arrival = planetStartS + (2.38 - 1.55) * variation(index, 35) ** 0.9;
            for (let copy = 0; copy < 2; copy++) {
                const source = sources[Math.floor(variation(index, 33 + copy) * sources.length)];
                const at = Math.max(planetStartS, arrival - copy * 0.08 * variation(index, 37));
                const emitAt = source.departure <= at - 0.3
                    ? source.departure : Math.max(turnStart, at - 0.3 - 0.25 * variation(index, 36 + copy));
                // It leaves its mark cell where the falling, turning mark held it at that moment.
                const leaves = Math.min(emitAt, source.departure);
                const flip = Math.cos(sine(progress(leaves, turnStart, turnEnd)) * 0.9);
                const from = fallAt(leaves);
                if (emitAt < liveMinEmit) liveMinEmit = emitAt;
                if (at > liveMaxArrival) liveMaxArrival = at;
                liveTravels.push({
                    originX: from.cx + (source.point.x - centre.x) * flip * from.R / radius,
                    originY: from.cy + (source.point.y - centre.y) * from.R / radius,
                    targetX: x / radius, targetY: y / radius,
                    emit: emitAt, arrival: at,
                    arc: (variation(index, 17) - 0.5) * 0.5, tone: source.tone,
                    alpha: 0.92 + 0.08 * variation(index, 19),
                });
                totalTravels++;
            }
        }
    }
    const floaters = Array.from({ length: 260 }, (_, j) => {
        const index = 20000 + j;
        const join = turnStart + 0.65 * variation(index, 5);
        const direction = variation(index, 7) * Math.PI * 2;
        const reach = Math.sqrt(variation(index, 8)) * 0.95;
        return {
            kind: j < 110 ? 'hover' : j < 236 ? 'drift' : 'settle',
            born: gatherStretch * (0.5 + 0.45 * variation(index, 9)), join,
            end: Math.min(planetEndS, join + 0.38 + 0.3 * variation(index, 6)),
            settle: gatherStretch * (0.95 + 0.25 * variation(index, 21)),
            radius: 1.32 + 1.1 * variation(index, 10) ** 1.3,
            angle: variation(index, 11) * Math.PI * 2,
            speed: (0.1 + 0.16 * variation(index, 12)) * (variation(index, 13) < 0.5 ? -1 : 1),
            x: variation(index, 14) * width, y: 30 + variation(index, 15) * (height - 60),
            vx: (variation(index, 16) - 0.5) * 70, vy: (variation(index, 17) - 0.5) * 50,
            targetX: Math.cos(direction) * reach, targetY: Math.sin(direction) * reach,
            bendX: (variation(index, 19) - 0.5) * 1.5, bendY: (variation(index, 20) - 0.5) * 1.5,
            tone: variation(index, 3), grey: variation(index, 2) >= 0.72,
            alpha: j < 110 ? 0.55 + 0.3 * variation(index, 18) : j < 236 ? 0.32 + 0.3 * variation(index, 18) : 0.8,
        };
    });
    // The planet's halo: loose grey digits circling it once it has formed, lifted away by the climb.
    const halo = Array.from({ length: 150 }, (_, j) => {
        const index = 3000 + j;
        const u = variation(index, 1);
        return {
            r: 1.08 + 1.55 * u ** 1.7, angle: variation(index, 2) * Math.PI * 2,
            speed: (0.12 + 0.18 * variation(index, 3)) * (variation(index, 4) < 0.5 ? -1 : 1),
            alpha: 0.34 - 0.24 * u, lift: 0.6 + 0.4 * variation(index, 5), tone: variation(index, 22),
        };
    });
    // Every loose digit carries its own opacity, drawn in ten opacity steps per ink.
    const alphaSteps = 10;
    const buckets = Array.from({ length: 3 * alphaSteps }, () => ({ particles: new Float32Array(64 * particleStride), offset: 0 }));
    const emit = (x: number, y: number, tone: number, looseInk: LooseInk, alpha: number) => {
        const step = Math.round(Math.min(1, alpha) * alphaSteps);
        if (step < 1) return;
        const bucket = buckets[looseInk * alphaSteps + step - 1];
        if (bucket.offset + particleStride > bucket.particles.length) {
            // Grows during the first frames only; later frames reuse the same storage.
            const grown = new Float32Array(bucket.particles.length * 2);
            grown.set(bucket.particles);
            bucket.particles = grown;
        }
        const out = bucket.particles;
        let at = bucket.offset;
        out[at++] = x;
        out[at++] = y;
        out[at++] = x;
        out[at++] = y;
        out[at++] = 0;
        out[at++] = openingSceneSeconds;
        out[at++] = 0;
        out[at++] = tone;
        bucket.offset = at;
    };
    const keepOut = (x: number, y: number) => 1 - progress(Math.max(Math.abs(x - centre.x), Math.abs(y - centre.y)) / radius, 1.02, 1.22);
    const impact = [{ ...end, at: contact }];
    // The mark approaches from where the curtain shows it (a slow boot's very mark, a fast boot's at the curtain's size and
    // place) to its place, arriving with the last flyer; both boots make the same gesture.
    const approachFrom = continueFrom?.origin ?? { cx: width / 2, cy: height / 2, R: loadingMarkRadius };
    const approachTo = { cx: centre.x, cy: centre.y, R: markBase };
    const approachAt = (seconds: number) => loadingMarkApproachAt(approachFrom, approachTo, seconds / lastArrival);
    // A flyer lands on the cell where the growing mark holds its point when it arrives.
    for (let n = 0; n < gatherTravels.length; n++) {
        const travel = gatherTravels[n];
        if (travel.arrival < lastArrival) {
            const at = approachAt(travel.arrival), scale = at.R / markBase;
            travel.targetX = at.cx + (travel.destinationX - centre.x) * scale;
            travel.targetY = at.cy + (travel.destinationY - centre.y) * scale;
        }
        travel.dx = travel.targetX - travel.originX;
        travel.dy = travel.targetY - travel.originY;
        travel.spreadOverLen = travel.spread === 0 ? 0 : travel.spread / (Math.hypot(travel.dx, travel.dy) || 1);
    }
    // The one pass reaches the mark's foot as the last flyer lands; whatever the curtain had in flight settles first.
    const loadingMark = createLoadingMarkScene(loadingMarkRhythm, {
        passAtS: sinceAtZero + lastArrival, decodeS: continueFrom ? undefined : loadingMarkDecodeS * gatherStretch,
    });
    const markColourAt = (seconds: number) => smooth((seconds - markColourFromS) / markColourS);
    let lookAt = 0;
    let lookColour = 0;
    let lookWash = 1;
    const look: GlyphCellLook = (fx, fy, cellLook) => {
        // The body point in the mark's landing frame, whatever the breath, growth or fall has done to it since.
        const x = centre.x + fx * markRadius, y = centre.y + fy * markRadius;
        // Every cell at the same progress, each toward its own place on the brand's run.
        if (ink) cellLook.colour = lookColour;
        cellLook.presence = lookAt < departureOf(cellIndex(x, y)) ? 1 : 0;
        // The fill fades over the turn's first part, before the planet it falls into takes the frame's body.
        cellLook.wash = lookWash;
    };
    return (seconds) => {
        const layers: GlyphLayer[] = [];
        if (windowRect && seconds > 0 && seconds < openingSceneSeconds) {
            const fadeIn = 1 - (1 - progress(seconds, 0, 0.45)) ** 2;
            const fadeOut = 1 - sine(progress(seconds, openingClimbSeconds + 0.15, openingSceneSeconds));
            layers.push(fieldDotLayer({ mode: 'animated', strength: 0.85 * fadeIn * fadeOut, ripples: impact }));
        }
        const { cx, cy, R } = fallAt(seconds);
        const markColour = markColourAt(seconds);
        if (seconds >= 0 && seconds < markGoneS) {
            // The Loading mark rides the falling planet's frame, so it falls and widens with it.
            const scale = R / radius;
            const origin = seconds < lastArrival ? approachAt(seconds) : { cx, cy, R: markBase * scale };
            const gathering = 1 - smooth(progress(seconds, turnStart, turnEnd - 0.2));
            lookAt = seconds;
            lookColour = markColour;
            lookWash = 1 - smooth(progress(seconds, turnStart, planetStartS));
            const pose = seconds >= turnStart ? { turn: sine(progress(seconds, turnStart, turnEnd)), cells: look } : undefined;
            layers.push(...loadingMark(sinceAtZero + seconds, origin, gathering, continueFrom?.decodesIn === false ? undefined : 0, markTone, pose, sinceAtZero));
        }
        const planetLayer = planet ? planetAt(seconds) : null;
        if (planetLayer) layers.push(planetLayer);
        for (let b = 0; b < buckets.length; b++) buckets[b].offset = 0;
        if (seconds >= gatherMinEmit && seconds < gatherMaxArrival) {
            for (let n = 0; n < gatherTravels.length; n++) {
                const travel = gatherTravels[n];
                if (seconds < travel.emit || seconds >= travel.arrival) continue;
                const u = progress(seconds, travel.emit, travel.arrival);
                const p = damped(u ** 1.4);
                const bend = travel.spreadOverLen === 0
                    ? 2 * (1 - p) * p * travel.arc
                    : 2 * (1 - p) * p * travel.arc + travel.spreadOverLen * Math.sin(Math.PI * p);
                const atX = mix(travel.originX, travel.targetX, p) - travel.dy * bend;
                const atY = mix(travel.originY, travel.targetY, p) + travel.dx * bend;
                const snap = progress(u, 0.8, 1);
                const x = mix(atX, (Math.floor(atX / cell[0]) + 0.5) * cell[0], snap);
                const y = mix(atY, (Math.floor(atY / cell[1]) + 0.5) * cell[1], snap);
                const alpha = travel.alpha * (1 - progress(u, 0.93, 1));
                emit(x, y, travel.tone, markGreyInk, alpha);
            }
        }
        if (seconds >= liveMinEmit && seconds < liveMaxArrival) {
            const greyWeight = markColour < 1 ? blendToneGreyWeight(theme, markColour) : 0;
            for (let n = 0; n < liveTravels.length; n++) {
                const travel = liveTravels[n];
                if (seconds < travel.emit || seconds >= travel.arrival) continue;
                const targetX = cx + travel.targetX * R;
                const targetY = cy + travel.targetY * R;
                const u = progress(seconds, travel.emit, travel.arrival);
                const p = sine(u);
                const dx = targetX - travel.originX, dy = targetY - travel.originY;
                const bend = 2 * (1 - p) * p * travel.arc;
                const atX = mix(travel.originX, targetX, p) - dy * bend;
                const atY = mix(travel.originY, targetY, p) + dx * bend;
                const snap = progress(u, 0.8, 1);
                const x = mix(atX, (Math.floor(atX / cell[0]) + 0.5) * cell[0], snap);
                const y = mix(atY, (Math.floor(atY / cell[1]) + 0.5) * cell[1], snap);
                const alpha = travel.alpha * (1 - progress(u, 0.93, 1));
                // A character leaving for the planet takes its colour with the mark.
                if (markColour < 1) emit(x, y, travel.tone, markGreyInk, alpha * greyWeight);
                if (markColour > 0) emit(x, y, travel.tone, sunriseInk, alpha * markColour);
            }
        }
        const gathered = progress(seconds, turnEnd - 0.2, turnEnd + 0.3);
        const climbed = seconds - openingClimbSeconds;
        if (gathered > 0 && climbed < 0.7) {
            const haloFade = gathered * (1 - progress(climbed, 0.05, 0.6));
            const minHaloR2 = (R * 1.04) * (R * 1.04);
            const liftScale = climbed > 0 ? 1100 * climbed * climbed : 0;
            for (let n = 0; n < halo.length; n++) {
                const digit = halo[n];
                const angle = digit.angle + digit.speed * seconds;
                const lift = liftScale * digit.lift;
                const x = cx + Math.cos(angle) * digit.r * R;
                const y = cy + Math.sin(angle) * digit.r * R * 0.92 - lift;
                const hx = x - cx, hy = y - cy;
                if (hx * hx + hy * hy < minHaloR2) continue;
                emit(x, y, digit.tone, floatInk, digit.alpha * haloFade);
            }
        }
        for (let n = 0; n < floaters.length; n++) {
            const digit = floaters[n];
            if (seconds < digit.born || seconds >= digit.end) continue;
            const looseTime = Math.min(seconds, digit.join);
            const angle = digit.angle + digit.speed * looseTime;
            let alpha = digit.alpha * progress(seconds, digit.born, digit.born + 0.35);
            let x: number;
            let y: number;
            if (digit.kind === 'hover') {
                x = centre.x + Math.cos(angle) * digit.radius * radius;
                y = centre.y + Math.sin(angle) * digit.radius * radius * 0.9 + Math.sin(looseTime * 1.3 + digit.angle) * 6;
            } else if (digit.kind === 'drift') {
                x = digit.x + digit.vx * looseTime + Math.sin(looseTime * 0.9 + digit.angle) * 10;
                y = digit.y + digit.vy * looseTime + Math.cos(looseTime * 0.7 + digit.angle) * 8;
            } else {
                if (seconds >= digit.settle) continue;
                const k = sine(progress(seconds, digit.born, digit.settle));
                x = mix(digit.x, centre.x + digit.bendX * radius * 0.55, k);
                y = mix(digit.y, centre.y + digit.bendY * radius * 0.55, k);
                alpha *= 1 - progress(k, 0.9, 1);
            }
            if (digit.kind !== 'settle') {
                if (seconds < digit.join) {
                    // Loose digits stay clear of the mark's square while it reads.
                    const clear = keepOut(x, y);
                    alpha *= clear * 0.6 + 0.4 * (digit.kind === 'hover' ? 1 : clear);
                } else {
                    const u = progress(seconds, digit.join, digit.end);
                    const k = sine(u);
                    x = mix(x, cx + digit.targetX * R, k) + Math.sin(Math.PI * k) * digit.bendX * 40;
                    y = mix(y, cy + digit.targetY * R, k);
                    alpha = Math.max(alpha, 0.85) * (1 - progress(u, 0.93, 1));
                }
            }
            // Grey while it circles or settles into the mark; joining the planet it takes the planet's colour on the way.
            const k = (digit.kind === 'settle' || seconds < digit.join ? 0 : smooth(progress(seconds, digit.join, digit.join + 0.6 * (digit.end - digit.join))))
                * markColour;
            if (k < 1) emit(x, y, digit.tone, markGreyInk, alpha * blendToneGreyWeight(theme, k));
            if (k > 0) emit(x, y, digit.tone, digit.grey ? floatInk : sunriseInk, alpha * k);
        }
        for (let n = 0; n < buckets.length; n++) {
            const bucket = buckets[n];
            if (bucket.offset === 0) continue;
            const looseInk = Math.floor(n / alphaSteps);
            const particles = bucket.particles.subarray(0, bucket.offset);
            const inkChoice = looseInk === floatInk ? greyFloatInk : 'sunrise';
            const alpha = ((n % alphaSteps) + 1) / alphaSteps;
            layers.push(looseInk === markGreyInk && markTone
                ? travellerGlyphLayer({ particles, ink: inkChoice, alpha, tone: markTone })
                : travellerGlyphLayer({ particles, ink: inkChoice, alpha }));
        }
        return layers;
    };
}
