import { createLoadingMarkScene, glyphFrame, glyphRampFirstTile, type GlyphLayer, type LoadingMarkInk } from '@happier-dev/brand/glyph-scene';
import { welcomePlanetPose } from '@happier-dev/brand/planet-placement';
import { describe, expect, it } from 'vitest';
import { visualAt } from '@/components/ui/motion/stepMotion/stepMotionChoreography';
import { stepMotionTiming } from '@/components/ui/motion/stepMotion/stepMotionTiming';
import { createOpeningPlanet, createOpeningTimeline, openingClimbSeconds, openingContinueSeconds, openingSceneSeconds } from './openingTimeline';
import { loadingMarkRhythm } from '@/components/atmosphere/moments/planetMomentTimeline';

const ink: LoadingMarkInk = { primary: [239, 239, 239], secondary: [166, 163, 159], tertiary: [142, 138, 134], canvas: [20, 18, 18] };
/** The Loading mark's own layers in an opening frame: its body, its decode front and its gathering glyphs. */
const markLayers = (layers: readonly GlyphLayer[]) => layers.filter(layer => layer.kind === 'planet' && layer.mark === 1
    || layer.kind === 'front' || layer.kind === 'traveller' && layer.planet === true);
const draw = (layers: readonly GlyphLayer[], time: number, view = { w: 1440, h: 900 }) =>
    glyphFrame({ view, dpr: 1, cell: [8, 16], theme: 'dark', layers }, { time });
const bodyOf = (layers: readonly GlyphLayer[]) => layers.find(layer => layer.kind === 'planet' && layer.mark === 1);

describe('first-open scene timing', () => {
    it('finishes building the real window on the lab swap beat', () => {
        const end = openingClimbSeconds + stepMotionTiming.openingS;
        expect(end).toBeCloseTo(openingSceneSeconds, 4);
        const climb = (seconds: number) => visualAt('opening', seconds / stepMotionTiming.openingS).arriveFront;
        expect(climb(0.15)).toBeLessThan(climb(0.3) / 2);
        expect(climb(stepMotionTiming.openingS)).toBe(1);
    });

    it('decodes the Loading mark in exactly as the loader does: its first frames are the loader\'s', () => {
        for (const [width, height] of [[1440, 900], [390, 844]]) {
            const sample = createOpeningTimeline({ width, height, theme: 'dark', ink, planet: false });
            const origin = bodyOf(sample(0))!;
            if (origin.kind !== 'planet') throw new Error('no mark');
            const loader = createLoadingMarkScene();
            const view = { w: width, h: height };
            for (let time = 0; time <= 0.8; time += 0.05) {
                const opening = draw(markLayers(sample(time)), time, view);
                const reference = draw(loader(time, origin.geometry, 1, 0, { ink, colour: 0 }), time, view);
                if (time < 0.5) {
                    // Before the first flyer lands, pixel for pixel: the same body, front, gathering glyphs and grey.
                    expect(opening.sprites).toEqual(reference.sprites);
                    expect(opening.body?.rgba).toEqual(reference.body?.rgba);
                } else {
                    // Then the same glyphs where the loader draws them, colour spreading from each landing.
                    expect(opening.sprites.at).toEqual(reference.sprites.at);
                    expect(opening.sprites.glyph).toEqual(reference.sprites.glyph);
                }
            }
            expect(sample(0.3).some(layer => layer.kind === 'front')).toBe(true);
        }
    });

    it('continues the launch curtain\'s very mark on a slow boot, growing it into place without a second decode', () => {
        const curtain = { cx: 720, cy: 450, R: 77 };
        const sinceS = 2.4;
        const sample = createOpeningTimeline({ width: 1440, height: 900, theme: 'dark', ink, planet: false, continueFrom: { sinceS, origin: curtain } });
        const loader = createLoadingMarkScene(loadingMarkRhythm);
        // Its first frame is the curtain's own frame: same place, size, clock, grey and sweep, on the same window grid.
        expect(draw(markLayers(sample(0)), sinceS).sprites).toEqual(draw(loader(sinceS, curtain, 1, 0, { ink, colour: 0 }), sinceS).sprites);
        expect(sample(0.1).some(layer => layer.kind === 'front')).toBe(false);
        // It grows into the place a fast boot's mark stands, and both boots then draw the same mark.
        const fast = createOpeningTimeline({ width: 1440, height: 900, theme: 'dark', ink, planet: false });
        const grown = bodyOf(sample(openingContinueSeconds)), fresh = bodyOf(fast(openingContinueSeconds));
        if (grown?.kind !== 'planet' || fresh?.kind !== 'planet') throw new Error('no mark');
        expect(grown.geometry.cx).toBeCloseTo(fresh.geometry.cx, 6);
        expect(grown.geometry.cy).toBeCloseTo(fresh.geometry.cy, 6);
        // Each breathes on its own clock, and both stand at the opening mark's size as the flyers land.
        const landedR = (layers: readonly GlyphLayer[]) => { const body = bodyOf(layers); return body?.kind === 'planet' ? body.geometry.R : NaN; };
        expect(landedR(sample(0.75))).toBeCloseTo(landedR(fast(0.75)), 6);
    });

    it('colours the grey mark where the flyers land, then turns and dissolves it cell by cell as the planet descends', () => {
        const sample = createOpeningTimeline({ width: 1440, height: 900, theme: 'dark', ink });
        const loader = createLoadingMarkScene();
        const body = bodyOf(sample(0));
        if (body?.kind !== 'planet') throw new Error('no mark');
        const greyAt = (time: number) => draw(loader(time, body.geometry, 1, 0, { ink, colour: 0 }).slice(0, 1), time);
        const rampInk = (frame: ReturnType<typeof draw>) => new Map(Array.from(frame.sprites.glyph, (glyph, n) =>
            [`${frame.sprites.at[2 * n]}:${frame.sprites.at[2 * n + 1]}`, glyph >= glyphRampFirstTile && glyph < glyphRampFirstTile + 10
                ? Array.from(frame.sprites.rgba.subarray(4 * n, 4 * n + 3)).join() : null] as const).filter(([, rgb]) => rgb));
        const colouredShare = (time: number) => {
            const grey = rampInk(greyAt(time)), now = rampInk(draw(sample(time).slice(0, 1), time));
            let differing = 0;
            for (const [key, rgb] of now) if (grey.get(key) !== rgb) differing++;
            return differing / now.size;
        };
        expect(colouredShare(0.45)).toBe(0);
        const spreading = colouredShare(0.7);
        expect(spreading).toBeGreaterThan(0.05);
        expect(spreading).toBeLessThan(0.9);
        expect(colouredShare(1.15)).toBeGreaterThan(spreading);
        // Then it turns about its centre and leaves cell by cell, gone when the last cell departs.
        const cells = (time: number) => draw(sample(time).filter(layer => layer.kind === 'planet' && layer.mark === 1), time).sprites.glyph
            .filter(glyph => glyph >= glyphRampFirstTile && glyph < glyphRampFirstTile + 10).length;
        // (It also widens as it falls, so count against the cells it would hold whole at its size then.)
        const whole = cells(1.15);
        expect(cells(1.7)).toBeLessThan(whole * 0.7);
        expect(cells(1.85)).toBeGreaterThan(0);
        expect(bodyOf(sample(1.5))?.kind === 'planet' && bodyOf(sample(1.5))?.turn).toBeGreaterThan(0);
        expect(bodyOf(sample(1.93))).toBeUndefined();
        // It rides the falling planet's frame.
        const falling = sample(1.6).find(layer => layer.kind === 'planet' && layer.mark !== 1);
        const riding = bodyOf(sample(1.6));
        if (falling?.kind !== 'planet' || riding?.kind !== 'planet') throw new Error('no planet');
        expect(riding.geometry.cx).toBeCloseTo(falling.geometry.cx, 6);
        expect(riding.geometry.cy).toBeCloseTo(falling.geometry.cy, 6);
    });

    it('lands at the welcome pose calculated inside the real window rectangle', () => {
        const windowRect = { x: 70, y: 60, width: 1300, height: 760 };
        const sample = createOpeningTimeline({ width: 1440, height: 900, theme: 'light', windowRect });
        const pose = welcomePlanetPose('welcome', windowRect, { phone: false });
        expect(sample(3.17).find(layer => layer.kind === 'planet' && layer.mark !== 1)?.geometry).toMatchObject({
            cx: pose.cx + windowRect.x,
            cy: pose.cy + windowRect.y,
            R: pose.R,
        });
    });

    it('lands an in-app phone opening on the pose and look the compact Welcome draws', () => {
        const pane = { width: 390, height: 844 };
        const sample = createOpeningTimeline({ ...pane, theme: 'light' });
        const pose = welcomePlanetPose('welcome', pane, { phone: true });
        const planet = sample(openingSceneSeconds).find(layer => layer.kind === 'planet' && layer.mark !== 1);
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
            expect(planet(seconds) ?? undefined).toEqual(withPlanet(seconds).find(layer => layer.kind === 'planet' && layer.mark !== 1));
        }
    });

    it.each([[1440, 900], [390, 844]])('lands the link shell opening in its resting pose at %ipx', (width, height) => {
        const pane = { width, height };
        const rest = welcomePlanetPose('deep', pane, { phone: width === 390 });
        const viewPlanet = createOpeningPlanet(pane, 'deep')(openingSceneSeconds);
        const scenePlanet = createOpeningTimeline({ ...pane, theme: 'dark', destinationPose: 'deep' })(openingSceneSeconds)
            .find(layer => layer.kind === 'planet' && layer.mark !== 1);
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
        const planet = sample(2.0).find(layer => layer.kind === 'planet' && layer.mark !== 1)!;
        const { cx, cy, R } = planet.geometry;
        const haloAt = (time: number) => loose(time).filter(layer => Array.isArray(layer.ink)).reduce((sum, layer) => {
            let around = 0;
            for (let i = 0; i < layer.particles.length; i += 8) {
                if (Math.hypot(layer.particles[i] - cx, layer.particles[i + 1] - cy) > R * 1.04) around++;
            }
            return sum + around;
        }, 0);
        expect(haloAt(2.0)).toBeGreaterThan(50);
        expect(haloAt(openingClimbSeconds + 0.7)).toBe(0);
    });
});
