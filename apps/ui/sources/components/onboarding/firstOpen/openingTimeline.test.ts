import { createLoadingMarkScene, glyphFrame, glyphRampFirstTile, loadingMarkDecodeS, loadingMarkRadius, planetGlyphLayer, type GlyphLayer, type LoadingMarkInk, type PlanetGlyphLayer } from '@happier-dev/brand/glyph-scene';
import { welcomePlanetPose } from '@happier-dev/brand/planet-placement';
import { describe, expect, it } from 'vitest';
import { visualAt } from '@/components/ui/motion/stepMotion/stepMotionChoreography';
import { stepMotionTiming } from '@/components/ui/motion/stepMotion/stepMotionTiming';
import { createOpeningPlanet, createOpeningTimeline, openingClimbSeconds, openingSceneSeconds } from './openingTimeline';
import { loadingMarkRhythm } from '@/components/atmosphere/moments/planetMomentTimeline';

const ink: LoadingMarkInk = { primary: [239, 239, 239], secondary: [166, 163, 159], tertiary: [142, 138, 134], canvas: [20, 18, 18] };
/** The Loading mark's own layers in an opening frame: its body, its decode front and its gathering glyphs. */
const markLayers = (layers: readonly GlyphLayer[]) => layers.filter(layer => layer.kind === 'planet' && layer.mark === 1
    || layer.kind === 'front' || layer.kind === 'traveller' && layer.planet === true);
const draw = (layers: readonly GlyphLayer[], time: number, view = { w: 1440, h: 900 }) =>
    glyphFrame({ view, dpr: 1, cell: [8, 16], theme: 'dark', layers }, { time });
const bodyOf = (layers: readonly GlyphLayer[]) => layers.find((layer): layer is PlanetGlyphLayer => layer.kind === 'planet' && layer.mark === 1);

describe('first-open scene timing', () => {
    it('finishes building the real window on the lab swap beat', () => {
        const end = openingClimbSeconds + stepMotionTiming.openingS;
        expect(end).toBeCloseTo(openingSceneSeconds, 4);
        const climb = (seconds: number) => visualAt('opening', seconds / stepMotionTiming.openingS).arriveFront;
        expect(climb(0.15)).toBeLessThan(climb(0.3) / 2);
        expect(climb(stepMotionTiming.openingS)).toBe(1);
    });

    // FO-D44 (owner 12-11): the mark forms grey and comes closer from where the launch curtain shows it while grey
    // characters fly in, reaches full size as the last one lands (1.4 s), the one pass crosses it, then it goes down and
    // the whole mark takes its colours together as it starts to fall.
    const lastLandingS = 1.4;
    const turnS = 1.89;
    const colourFromS = turnS + 0.1;
    const geometryOf = (layers: readonly GlyphLayer[]) => { const body = bodyOf(layers); return body?.kind === 'planet' ? body.geometry : undefined; };

    it('comes closer from the launch curtain\'s size and place: its first frame is the curtain\'s mark, full size as the last flyer lands', () => {
        for (const [width, height] of [[1440, 900], [390, 844]]) {
            const sample = createOpeningTimeline({ width, height, theme: 'dark', ink, planet: false });
            const view = { w: width, h: height };
            const curtain = { cx: width / 2, cy: height / 2, R: loadingMarkRadius };
            const loader = createLoadingMarkScene(loadingMarkRhythm, { decodeS: loadingMarkDecodeS * 1.4 / 0.98 });
            expect(draw(markLayers(sample(0)), 0, view).sprites).toEqual(draw(loader(0, curtain, 1, 0, { ink, colour: 0 }, undefined, 0), 0, view).sprites);
            expect(sample(0.3).some(layer => layer.kind === 'front')).toBe(true);
            const rs = [0, 0.35, 0.7, 1.05, lastLandingS - 0.01].map(time => geometryOf(sample(time))!.R);
            rs.forEach((r, n) => { if (n > 0) expect(r).toBeGreaterThan(rs[n - 1]); });
            const landed = geometryOf(sample(lastLandingS))!, later = geometryOf(sample(1.7))!;
            expect(landed.cy).toBeCloseTo(later.cy, 6);
            expect(landed.cy).not.toBeCloseTo(curtain.cy, 0);
            // The decode takes the calmer gather's length (0.8 s stretched to 1.14 s).
            expect(sample(1.1).some(layer => layer.kind === 'front')).toBe(true);
            expect(sample(1.2).some(layer => layer.kind === 'front')).toBe(false);
        }
    });

    it('carries the curtain\'s very mark on a slow boot by the same approach, and both boots then draw the same pass', () => {
        const curtain = { cx: 720, cy: 450, R: 77 };
        const sinceS = 2.4;
        const sample = createOpeningTimeline({ width: 1440, height: 900, theme: 'dark', ink, planet: false, continueFrom: { sinceS, origin: curtain, decodesIn: true } });
        const loader = createLoadingMarkScene(loadingMarkRhythm);
        // Its first frame is the curtain's own frame: same place, size, clock, grey and sweep, on the same window grid.
        expect(draw(markLayers(sample(0)), sinceS).sprites).toEqual(draw(loader(sinceS, curtain, 1, 0, { ink, colour: 0 }), sinceS).sprites);
        expect(sample(0.1).some(layer => layer.kind === 'front')).toBe(false);
        const fast = createOpeningTimeline({ width: 1440, height: 900, theme: 'dark', ink, planet: false });
        for (const time of [lastLandingS, 1.6, 1.8]) {
            expect(geometryOf(sample(time))!.cx).toBeCloseTo(geometryOf(fast(time))!.cx, 6);
            expect(geometryOf(sample(time))!.cy).toBeCloseTo(geometryOf(fast(time))!.cy, 6);
        }
        // From the curtain's pass settling on, the slow boot's crest is the fast boot's crest, frame for frame.
        for (let time = 0.4; time < 2.6; time += 0.02) {
            const a = (bodyOf(sample(time)) as { sweep?: { centre: number; amp: number } } | undefined)?.sweep;
            const b = (bodyOf(fast(time)) as { sweep?: { centre: number; amp: number } } | undefined)?.sweep;
            expect(!!a, `${time.toFixed(2)} s`).toBe(!!b);
            if (a && b) { expect(a.centre).toBeCloseTo(b.centre, 9); expect(a.amp).toBe(b.amp); }
        }
    });

    it('carries on a curtain mark that continued the shell\'s poster whole: no decode front over it', () => {
        const curtain = { cx: 720, cy: 448, R: 77 };
        const sinceS = 0.3;
        const sample = createOpeningTimeline({ width: 1440, height: 900, theme: 'dark', ink, planet: false, continueFrom: { sinceS, origin: curtain, decodesIn: false } });
        const loader = createLoadingMarkScene(loadingMarkRhythm);
        expect(draw(markLayers(sample(0)), sinceS).sprites).toEqual(draw(loader(sinceS, curtain, 1, undefined, { ink, colour: 0 }), sinceS).sprites);
        for (const time of [0, 0.1, 0.3]) expect(sample(time).some(layer => layer.kind === 'front')).toBe(false);
    });

    it('lets the light cross the full-size mark exactly once, its crest\'s centre at the foot as the last flyer lands', () => {
        const sample = createOpeningTimeline({ width: 1440, height: 900, theme: 'dark', ink, planet: false });
        const crestAt = (time: number) => (bodyOf(sample(time)) as { sweep?: { centre: number; amp: number } } | undefined)?.sweep;
        // (The last flyer lands within a millisecond of 1.4 s; the crest crosses a diagonal in 0.587 s.)
        expect(Math.abs(crestAt(lastLandingS)!.centre)).toBeLessThan(0.002);
        let passes = 0, was = false;
        for (let time = 0; time < openingSceneSeconds; time += 0.01) {
            const crest = crestAt(time);
            if (crest && !was) passes++;
            was = !!crest;
        }
        expect(passes).toBe(1);
    });

    it('gathers grey: every flyer and loose character before the descent is in the mark\'s own grey', () => {
        for (const theme of ['dark', 'light'] as const) {
            const sample = createOpeningTimeline({ width: 1440, height: 900, theme, ink, planet: false });
            for (const time of [0.2, 0.6, 1.0, 1.4, 1.8]) {
                const loose = sample(time).filter(layer => layer.kind === 'traveller' && !layer.planet);
                expect(loose.length).toBeGreaterThan(0);
                for (const layer of loose) {
                    if (layer.kind !== 'traveller') continue;
                    expect(layer.tone, `${theme} ${time} s`).toEqual({ ink, colour: 0 });
                }
            }
        }
    });

    it('keeps the mark grey through the pass and the turn, then colours every cell together as it starts to fall', () => {
        const sample = createOpeningTimeline({ width: 1440, height: 900, theme: 'dark', ink });
        const colourAt = (time: number) => {
            const body = bodyOf(sample(time));
            if (body?.kind !== 'planet') throw new Error('no mark');
            expect(body.tone).toEqual({ ink, colour: 0 });
            if (!body.cells) return 0;
            const samples = [[-0.6, -0.4], [0, 0], [0.5, 0.6]].map(([fx, fy]) => {
                const look = { colour: 0, presence: 1, wash: 1 };
                body.cells!(fx, fy, look);
                return look.colour;
            });
            expect(new Set(samples).size, 'every cell at the same progress').toBe(1);
            return samples[0];
        };
        for (const time of [0.5, lastLandingS, 1.7, turnS, colourFromS]) expect(colourAt(time)).toBe(0);
        const mid = colourAt(colourFromS + 0.125);
        expect(mid).toBeGreaterThan(0.3);
        expect(mid).toBeLessThan(0.7);
        expect(colourAt(colourFromS + 0.25)).toBe(1);
        // Then it turns about its centre and leaves cell by cell, gone when the last cell departs.
        const cells = (time: number) => draw(sample(time).filter(layer => layer.kind === 'planet' && layer.mark === 1), time).sprites.glyph
            .filter(glyph => glyph >= glyphRampFirstTile && glyph < glyphRampFirstTile + 10).length;
        // (It also widens as it falls, so count against the cells it would hold whole at its size then.)
        const whole = cells(turnS - 0.07);
        expect(cells(turnS + 0.48)).toBeLessThan(whole * 0.7);
        expect(cells(turnS + 0.63)).toBeGreaterThan(0);
        expect(bodyOf(sample(turnS + 0.28))?.turn).toBeGreaterThan(0);
        expect(bodyOf(sample(turnS + 0.71))).toBeUndefined();
        // It rides the falling planet's frame.
        const falling = sample(turnS + 0.38).find((layer): layer is PlanetGlyphLayer => layer.kind === 'planet' && layer.mark !== 1);
        const riding = bodyOf(sample(turnS + 0.38));
        if (falling?.kind !== 'planet' || riding?.kind !== 'planet') throw new Error('no planet');
        expect(riding.geometry.cx).toBeCloseTo(falling.geometry.cx, 6);
        expect(riding.geometry.cy).toBeCloseTo(falling.geometry.cy, 6);
    });

    it('lands at the welcome pose calculated inside the real window rectangle', () => {
        const windowRect = { x: 70, y: 60, width: 1300, height: 760 };
        const sample = createOpeningTimeline({ width: 1440, height: 900, theme: 'light', windowRect });
        const pose = welcomePlanetPose('welcome', windowRect, { phone: false });
        expect(sample(openingSceneSeconds).find((layer): layer is PlanetGlyphLayer => layer.kind === 'planet' && layer.mark !== 1)?.geometry).toMatchObject({
            cx: pose.cx + windowRect.x,
            cy: pose.cy + windowRect.y,
            R: pose.R,
        });
    });

    it('lands an in-app phone opening on the pose and look the compact Welcome draws', () => {
        const pane = { width: 390, height: 844 };
        const sample = createOpeningTimeline({ ...pane, theme: 'light' });
        const pose = welcomePlanetPose('welcome', pane, { phone: true });
        const planet = sample(openingSceneSeconds).find((layer): layer is PlanetGlyphLayer => layer.kind === 'planet' && layer.mark !== 1);
        expect(planet?.soft).toBe(true);
        expect(planet?.geometry.cx).toBeCloseTo(pose.cx, 6);
        expect(planet?.geometry.cy).toBeCloseTo(pose.cy, 6);
        expect(planet?.geometry.R).toBeCloseTo(pose.R, 6);
    });

    it('hands the in-app planet to the surface beneath the Welcome text, on the same clock and pose', () => {
        const frame = { width: 390, height: 844 };
        const withPlanet = createOpeningTimeline({ ...frame, theme: 'dark' });
        const withoutPlanet = createOpeningTimeline({ ...frame, theme: 'dark', planet: false });
        const planet = createOpeningPlanet(frame);
        for (const seconds of [1.0, 1.6, 2.2, 2.7, openingSceneSeconds]) {
            expect(withoutPlanet(seconds).some(layer => layer.kind === 'planet' && layer.mark !== 1)).toBe(false);
            expect(planet(seconds) ?? undefined).toEqual(withPlanet(seconds).find((layer): layer is PlanetGlyphLayer => layer.kind === 'planet' && layer.mark !== 1));
        }
    });

    it.each(['in-app', 'overlay'] as const)('keeps the Welcome planet digits through the %s handoff', host => {
        const phone = host === 'in-app';
        const view = phone ? { w: 390, h: 844 } : { w: 1440, h: 900 };
        const window = phone
            ? { x: 0, y: 0, width: view.w, height: view.h }
            : { x: 72, y: 64, width: 1300, height: 760 };
        const frame = { width: view.w, height: view.h };
        const openingPlanet = phone
            ? createOpeningPlanet(frame)(openingSceneSeconds)
            : createOpeningTimeline({ ...frame, windowRect: window, theme: 'dark' })(openingSceneSeconds)
                .find(layer => layer.kind === 'planet' && layer.mark !== 1);
        if (openingPlanet?.kind !== 'planet') throw new Error('The opening has no planet at handoff');

        const pose = welcomePlanetPose('welcome', window, { phone });
        const settledPlanet = planetGlyphLayer({
            geometry: { ...pose, cx: pose.cx + window.x, cy: pose.cy + window.y },
            digits: true, soft: phone,
        });
        const digits = (layer: PlanetGlyphLayer, time: number) => {
            const body = draw([{ ...layer, digits: false }], time, view).sprites;
            const frame = draw([layer], time, view).sprites;
            return frame.glyph.slice(body.glyph.length);
        };
        const first = digits(settledPlanet, 0);
        expect(first.length).toBeGreaterThan(0);
        const last = digits(openingPlanet, openingSceneSeconds);
        expect(last.length).toBe(first.length);
        expect(last.every((glyph, index) => glyph === first[index])).toBe(true);
    });

    it.each([
        ['in the App', undefined],
        ['in a desktop window', { x: 70, y: 60, width: 1280, height: 577 }],
    ] as const)('lands below the measured Welcome column of a low window %s', (_where, windowRect) => {
        const low = { width: 1280, height: 577 };
        const frame = windowRect ? { width: 1440, height: 900, windowRect, minLimb: 460 } : { ...low, minLimb: 460 };
        const rest = welcomePlanetPose('welcome', low, { minLimb: 460 });
        const scenePlanet = createOpeningTimeline({ ...frame, theme: 'dark' })(openingSceneSeconds)
            .find((layer): layer is PlanetGlyphLayer => layer.kind === 'planet' && layer.mark !== 1);
        for (const planet of [createOpeningPlanet(frame)(openingSceneSeconds), scenePlanet]) {
            if (planet?.kind !== 'planet') throw new Error('The opening has no planet at handoff');
            expect(planet.geometry.cy - planet.geometry.R).toBeCloseTo(460 + (windowRect?.y ?? 0), 6);
            expect(planet.geometry.cx).toBeCloseTo(rest.cx + (windowRect?.x ?? 0), 6);
            expect(planet.geometry.R).toBeCloseTo(rest.R, 6);
        }
    });

    it.each([[1440, 900], [390, 844]])('lands the link shell opening in its resting pose at %ipx', (width, height) => {
        const pane = { width, height };
        const rest = welcomePlanetPose('deep', pane, { phone: width === 390 });
        const viewPlanet = createOpeningPlanet(pane, 'deep')(openingSceneSeconds);
        const scenePlanet = createOpeningTimeline({ ...pane, theme: 'dark', destinationPose: 'deep' })(openingSceneSeconds)
            .find((layer): layer is PlanetGlyphLayer => layer.kind === 'planet' && layer.mark !== 1);
        for (const planet of [viewPlanet, scenePlanet]) {
            expect(planet?.kind).toBe('planet');
            if (planet?.kind !== 'planet') throw new Error('The opening has no planet at handoff');
            expect(planet.geometry.cx).toBeCloseTo(rest.cx, 6);
            expect(planet.geometry.cy).toBeCloseTo(rest.cy, 6);
            expect(planet.geometry.R).toBeCloseTo(rest.R, 6);
        }
    });

    it('keeps loose glyphs quieter than the mark and gives the formed planet a lifting halo of grey glyphs', () => {
        const sample = createOpeningTimeline({ width: 1440, height: 900, theme: 'light' });
        const loose = (time: number) => sample(time).flatMap(layer => layer.kind === 'traveller' && !layer.planet ? [layer] : []);
        const reading = loose(1.0);
        expect(reading.filter(layer => (layer.alpha ?? 1) < 1).reduce((sum, layer) => sum + layer.particles.length / 8, 0))
            .toBeGreaterThan(100);
        const planet = sample(2.67).find((layer): layer is PlanetGlyphLayer => layer.kind === 'planet' && layer.mark !== 1)!;
        const { cx, cy, R } = planet.geometry;
        const haloAt = (time: number) => loose(time).filter(layer => Array.isArray(layer.ink)).reduce((sum, layer) => {
            let around = 0;
            for (let i = 0; i < layer.particles.length; i += 8) {
                if (Math.hypot(layer.particles[i] - cx, layer.particles[i + 1] - cy) > R * 1.04) around++;
            }
            return sum + around;
        }, 0);
        expect(haloAt(2.67)).toBeGreaterThan(50);
        expect(haloAt(openingClimbSeconds + 0.7)).toBe(0);
    });
});
