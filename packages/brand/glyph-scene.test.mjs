import assert from 'node:assert/strict';
import test from 'node:test';

import { glyphFrame, markOutlineDepth, glyphLatticeTile, glyphRampChars, glyphRampFirstTile, planetGlyphLayer, travellerGlyphLayer, frontGlyphLayer } from './glyph-scene.mjs';
import { horizonPlanetGeometry, welcomePlanetPose } from './planet-placement.mjs';

const view = { w: 390, h: 844 };
const render = (layers, time = 0) => glyphFrame({ view, dpr: 1.5, theme: 'dark', layers }, { time });

test('Horizon follows the composer and stops at the visual foot', () => {
    for (const height of [640, 844, 1100]) {
        const composerTop = height / 3;
        const geometry = horizonPlanetGeometry({ width: 390, height }, { phone: true, composerTop });
        assert.equal(geometry.limb, composerTop + 10);
        assert.ok(Math.abs(geometry.cy - geometry.R - geometry.limb) < 1e-9);
        const layer = planetGlyphLayer({ geometry, intensity: 'quiet', digits: true, fade: { from: 525, to: 615 } });
        const frame = render([layer]);
        assert.deepEqual(frame, render([layer]));
        assert.ok(frame.sprites.glyph.length > 0);
        for (let i = 1; i < frame.sprites.at.length; i += 2) assert.ok(frame.sprites.at[i] < 615 * 1.5);
        assert.deepEqual(frame.body.fade, { from: 525 * 1.5, to: 615 * 1.5 });
    }
});

test('a settled planet is byte equal to the static frame at its selected intensity', () => {
    const geometry = horizonPlanetGeometry({ width: 390, height: 844 }, { phone: true, composerTop: 290 });
    const planet = { geometry, intensity: 'calm', digits: false };
    assert.notDeepEqual(render([planetGlyphLayer(planet)]), render([planetGlyphLayer({ ...planet, settle: { durationS: 2 } })], 0));
    assert.deepEqual(render([planetGlyphLayer(planet)]), render([planetGlyphLayer({ ...planet, settle: { durationS: 2 } })], 2));
});

test('the default planet ink is full-colour across signed-out poses', () => {
    const pane = { width: view.w, height: view.h };
    for (const pose of ['welcome', 'deep', 'night', 'place', 'team', 'welcomeDim']) {
        const geometry = welcomePlanetPose(pose, pane, { phone: true });
        const options = { geometry, digits: true, soft: true };
        const full = render([planetGlyphLayer({ ...options, intensity: 'full' })]);
        const quiet = render([planetGlyphLayer({ ...options, intensity: 'quiet' })]);
        assert.notDeepEqual(full, quiet, `${pose} distinguishes Full from Quiet`);
        const firstOpen = render([planetGlyphLayer(options)]);
        assert.deepEqual(firstOpen, full, `${pose} keeps the lab pose in full-colour ink`);
    }
});

test('the phone body texture carries surface ink through the circle clip', () => {
    const geometry = welcomePlanetPose('welcome', { width: view.w, height: view.h }, { phone: true });
    const layers = [planetGlyphLayer({ geometry, soft: true })];
    for (const dpr of [2, 3]) {
        for (const theme of ['light', 'dark']) {
            const { body, grid } = glyphFrame({ view, dpr, theme, layers });
            const column = Math.floor(body.disc.cx / grid.cell[0]);
            const outerRow = Math.floor((body.disc.cy - body.disc.R) / grid.cell[1] - 0.5);
            const inner = ((outerRow + 1) * grid.cols + column) * 4;
            const outer = inner - grid.cols * 4;
            assert.equal(body.rgba[outer + 3], body.rgba[inner + 3], 'only the circle clips the wash');
            const channelJump = Math.max(...[0, 1, 2].map(channel => Math.abs(body.rgba[outer + channel] - body.rgba[inner + channel])));
            assert.ok(channelJump < 45, `${theme} at ${dpr}×: the body must not interpolate into halo ink (${channelJump})`);
        }
    }
});

test('phone lattice dots just outside the limb retain the sparse halo density', () => {
    const geometry = welcomePlanetPose('welcome', { width: view.w, height: view.h }, { phone: true });
    const { sprites } = glyphFrame({
        view, dpr: 2, theme: 'dark', layers: [planetGlyphLayer({ geometry, soft: true })],
    });
    let haloDots = 0;
    let surfaceDots = 0;
    for (let i = 0; i < sprites.glyph.length; i++) {
        if (sprites.glyph[i] !== glyphLatticeTile) continue;
        const radius = Math.hypot(sprites.at[i * 2] / 2 - geometry.cx, sprites.at[i * 2 + 1] / 2 - geometry.cy);
        const depth = geometry.R - radius;
        if (depth >= -4 && depth < 0) haloDots++;
        if (depth >= 0 && depth < 4) surfaceDots++;
    }
    assert.ok(haloDots < surfaceDots / 2, `dense surface dots leaked outside the limb: ${haloDots} vs ${surfaceDots}`);
});

// The Loading mark's own grid, as the launch surface and the poster draw it.
const loadingView = (size) => ({ w: size, h: size });
/** A Loading mark frame, knowing where its gathering glyphs start: they are sampled last, after the body and its front. */
const loadingDraw = (layers, size, time, theme = 'light') => {
    const frame = glyphFrame({ view: loadingView(size), dpr: 1, theme, layers }, { time });
    const gatheringFrom = glyphFrame({ view: loadingView(size), dpr: 1, theme, layers: layers.filter((layer) => layer.kind !== 'traveller') }, { time }).sprites.glyph.length;
    return Object.assign(frame, { gatheringFrom });
};
const isRamp = (tile) => tile >= glyphRampFirstTile && tile < glyphRampFirstTile + glyphRampChars.length;
const isRampInk = (tile, index, frame) => isRamp(tile) && index < (frame.gatheringFrom ?? Infinity);
/** The gathering glyphs are the body's own characters, set at its glyph size (the body draws none at rest). */
const isGatheringDigit = (tile, index, frame) => index >= (frame.gatheringFrom ?? Infinity) && isRamp(tile);
const spritesOf = (frame, keep) => [...frame.sprites.glyph].flatMap((tile, index) => keep(tile, index, frame)
    ? [{ x: frame.sprites.at[index * 2], y: frame.sprites.at[index * 2 + 1], tile, alpha: frame.sprites.rgba[index * 4 + 3],
        rgb: [...frame.sprites.rgba.subarray(index * 4, index * 4 + 3)] }] : []);
/** How far inside the Loading mark's outline a point is, in radii (negative outside), for a mark of radius `origin.R`. */
const markDepth = (origin, x, y) => markOutlineDepth((x - origin.cx) / origin.R, (y - origin.cy) / origin.R);
/** Share of the grid cells well inside the mark that carry visible ramp ink. */
function markCoverage(frame, origin) {
    const [cw, ch] = frame.grid.cell;
    const inked = new Set(spritesOf(frame, isRampInk).filter(({ alpha }) => alpha > 24)
        .map(({ x, y }) => `${Math.floor(x / cw)}:${Math.floor(y / ch)}`));
    let cells = 0, covered = 0;
    for (let j = 0; j < frame.grid.rows; j++) for (let i = 0; i < frame.grid.cols; i++) {
        if (markDepth(origin, (i + 0.5) * cw, (j + 0.5) * ch) < 0.12) continue;
        cells++;
        if (inked.has(`${i}:${j}`)) covered++;
    }
    return covered / cells;
}

test('the Loading mark rests whole: the Happier mark drawn as the glyph planet, with no disc and no loose digits', async () => {
    const { createLoadingMarkScene, loadingMarkSize, loadingMarkRadius } = await import('./glyph-scene.mjs');
    const origin = { cx: loadingMarkSize / 2, cy: loadingMarkSize / 2, R: loadingMarkRadius };
    for (const theme of ['light', 'dark']) {
        const still = loadingDraw(createLoadingMarkScene()(0), loadingMarkSize, 0, theme);
        // The wash follows the mark, not a disc: it covers the cells inside the outline, reaching across it by at most
        // a cell, and leaves the smile open.
        const [cw, ch] = still.grid.cell;
        const cellRadii = Math.hypot(cw, ch) / origin.R;
        let washedOutside = 0, washedInside = 0, inside = 0;
        for (let j = 0; j < still.body.rows; j++) for (let i = 0; i < still.body.cols; i++) {
            const depth = markDepth(origin, (i + 0.5) * cw, (j + 0.5) * ch), alpha = still.body.rgba[(j * still.body.cols + i) * 4 + 3];
            if (depth < -cellRadii && alpha > 0) washedOutside++;
            if (depth > 0.1) { inside++; if (alpha > 0) washedInside++; }
        }
        assert.equal(washedOutside, 0, 'no wash outside the mark');
        assert.equal(washedInside, inside, 'a wash under every cell of the mark');
        // The painters clip that wash to the mark's own silhouette, as the disc's limb clips the planet's: a crisp
        // body, filled to its outline and empty in its smile and between its ears.
        const { clip } = still.body;
        assert.ok(clip, 'the body is clipped to the mark');
        const coverage = (x, y) => {
            const u = (x - clip.rect.x) / clip.rect.width, v = (y - clip.rect.y) / clip.rect.height;
            if (u < 0 || u >= 1 || v < 0 || v >= 1) return 0;
            return clip.mask.rgba[(Math.floor(v * clip.mask.height) * clip.mask.width + Math.floor(u * clip.mask.width)) * 4 + 3] / 255;
        };
        let misplaced = 0, edge = 0;
        for (let y = 0.5; y < loadingMarkSize; y += 1) for (let x = 0.5; x < loadingMarkSize; x += 1) {
            const depth = markDepth(origin, x, y), alpha = coverage(x, y);
            if ((depth > 0.03 && alpha < 0.95) || (depth < -0.03 && alpha > 0.05)) misplaced++;
            if (alpha > 0.05 && alpha < 0.95) edge++;
        }
        assert.equal(misplaced, 0, 'the clip is the mark');
        // Anti-aliased, about a pixel wide around the outline: no soft band.
        assert.ok(edge > 0 && edge < 1600, `edge pixels ${edge}`);
        assert.ok(markCoverage(still, origin) > 0.9, `coverage ${markCoverage(still, origin)}`);
        assert.equal(spritesOf(still, isGatheringDigit).length, 0);
        const ramp = spritesOf(still, isRampInk);
        // The smile and the gap between the ears stay open, and the outline stays the body's: every body glyph stands
        // inside the mark.
        assert.deepEqual(ramp.filter(({ x, y }) => markDepth(origin, x, y) <= 0), []);
        // Shaded as the planet: several densities, sunrise on one side and blue on the other.
        assert.ok(new Set(ramp.map(({ tile }) => tile)).size >= 6, 'the light ramp spans the mark');
        const warmth = (cells) => cells.reduce((sum, { rgb }) => sum + rgb[0] - rgb[2], 0) / cells.length;
        const left = ramp.filter(({ x }) => x < origin.cx - origin.R * 0.4), right = ramp.filter(({ x }) => x > origin.cx + origin.R * 0.4);
        assert.ok(warmth(left) > warmth(right) + 40, `warm ${warmth(left)} → cool ${warmth(right)}`);
        // The halo follows the mark: lattice dots outside it stay within the halo's reach of its outline (plus a cell).
        const halo = spritesOf(still, (tile) => tile === glyphLatticeTile).filter(({ x, y }) => markDepth(origin, x, y) < 0);
        assert.ok(halo.length > 0 && halo.every(({ x, y }) => markDepth(origin, x, y) > -1.05), 'halo dots near the outline');
    }
    assert.deepEqual(loadingDraw(createLoadingMarkScene()(0), loadingMarkSize, 0), loadingDraw(createLoadingMarkScene()(0), loadingMarkSize, 0), 'the Still frame has no history');
});

test('the Loading mark decodes in once, then stays whole while digits keep gathering into it', async () => {
    const { createLoadingMarkScene, loadingMarkDecodeS } = await import('./glyph-scene.mjs');
    const size = 900, origin = { cx: 450, cy: 405, R: 150 };
    const scene = createLoadingMarkScene();
    const at = (t) => loadingDraw(scene(t, origin, 1, 0), size, t);
    const whole = markCoverage(loadingDraw(createLoadingMarkScene()(0, origin), size, 0), origin);
    const early = at(loadingMarkDecodeS * 0.3);
    assert.ok(markCoverage(early, origin) < whole * 0.5, 'the mark is still decoding behind its front');
    // The band past the body shows the ramp's light end (regular tiles, characters `:-=`), never a digit.
    const band = spritesOf(early, (tile) => tile < 20);
    assert.ok(band.length > 0 && band.every(({ tile }) => tile < 10), 'the front draws regular ramp characters');
    // Over a cell the body has drawn it shows that cell's own character; past the body, the light end.
    const drawn = new Map(spritesOf(early, isRampInk).map(({ x, y, tile }) => [`${Math.floor(x / 8)}:${Math.floor(y / 16)}`, tile - glyphRampFirstTile]));
    for (const { x, y, tile } of band) {
        const own = drawn.get(`${Math.floor(x / 8)}:${Math.floor(y / 16)}`);
        assert.ok(own === undefined ? tile >= 2 && tile <= 4 : tile === own, `band glyph ${tile} at ${x}, ${y} (cell ${own})`);
    }
    let near = 0, far = 0;
    for (let t = loadingMarkDecodeS; t < 60; t += 0.37) {
        const frame = at(t);
        assert.ok(markCoverage(frame, origin) >= whole * 0.98, `whole at ${t.toFixed(2)} s`);
        const digits = spritesOf(frame, isGatheringDigit);
        if (t > 1.5) assert.ok(digits.length > 0, `digits gathering at ${t.toFixed(2)} s`);
        for (const { x, y } of digits) {
            const distance = Math.hypot(x - origin.cx, y - origin.cy) / origin.R;
            if (distance < 1.05) near++;
            if (distance > 1.3) far++;
        }
    }
    assert.ok(near > 20 && far > 20, `digits travel from outside into the mark (${far} far, ${near} near)`);
});

test('gathering digits land inside the mark, never in its smile or between its ears', async () => {
    const { createLoadingMarkScene, loadingGatheringFlight, loadingGatheringDigits } = await import('./glyph-scene.mjs');
    const origin = { cx: 160, cy: 160, R: 77 };
    const scene = createLoadingMarkScene();
    for (let index = 0; index < loadingGatheringDigits; index++) for (let cycle = 0; cycle < 12; cycle++) {
        const { into, landS } = loadingGatheringFlight(index, cycle, origin);
        // The mark as it is when the digit lands (it breathes).
        assert.ok(markDepth({ ...origin, R: scene(landS, origin)[0].geometry.R }, into.x, into.y) > 0, `digit ${index} cycle ${cycle} lands at ${into.x.toFixed(1)}, ${into.y.toFixed(1)}`);
    }
});

test('gathering digits are the mark\'s own characters: its glyph size, quieter in flight, landing on one of its cells', async () => {
    const { createLoadingMarkScene, loadingGatheringFlight, loadingGatheringDigits, loadingMarkSize, loadingMarkRadius } = await import('./glyph-scene.mjs');
    const origin = { cx: loadingMarkSize / 2, cy: loadingMarkSize / 2, R: loadingMarkRadius };
    const scene = createLoadingMarkScene();
    const draw = (t) => loadingDraw(scene(t, origin), loadingMarkSize, t, 'dark');
    const nearest = (frame, point) => spritesOf(frame, isGatheringDigit)
        .map((sprite) => ({ ...sprite, distance: Math.hypot(sprite.x - point.x, sprite.y - point.y) }))
        .sort((a, b) => a.distance - b.distance)[0];
    let checked = 0;
    for (let index = 0; index < loadingGatheringDigits; index++) for (let cycle = 1; cycle < 4; cycle++) {
        const flight = loadingGatheringFlight(index, cycle, origin);
        const [cw, ch] = draw(flight.landS).grid.cell;
        // Landed: on the centre of the mark's cell holding its endpoint, inside the mark as it is at that moment, in the
        // same tiles as the body's glyphs.
        const cell = { x: (Math.floor(flight.into.x / cw) + 0.5) * cw, y: (Math.floor(flight.into.y / ch) + 0.5) * ch };
        const landing = draw(flight.landS + 0.01);
        const landed = nearest(landing, cell);
        assert.ok(landed && landed.distance === 0, `digit ${index} cycle ${cycle} sits on its cell`);
        // The body's glyph in that cell gives way: one character holds the cell.
        const shared = spritesOf(landing, isRampInk).filter(({ x, y, alpha }) => x === cell.x && y === cell.y && alpha > 12);
        assert.deepEqual(shared, [], `digit ${index} cycle ${cycle} shares its cell with a body glyph`);
        // Landed, it is the cell's own character while it settles (another glyph may arrive in the same cell meanwhile):
        // one character, so nothing swaps when the body's glyph returns.
        const settleFrame = draw((flight.landS + flight.emitS + flight.durationS) / 2);
        const settling = spritesOf(settleFrame, isGatheringDigit).filter(({ x, y }) => x === cell.x && y === cell.y);
        const body = spritesOf(settleFrame, isRampInk).find(({ x, y }) => x === cell.x && y === cell.y);
        assert.ok(body && settling.some(({ tile }) => tile === body.tile), `digit ${index} cycle ${cycle} is its cell's character`);
        assert.equal(landed.tile, spritesOf(landing, isRampInk).find(({ x, y }) => x === cell.x && y === cell.y)?.tile, `digit ${index} cycle ${cycle} lands as its cell's character`);
        // In the body's glyph ink: dark lifts each colour to full value.
        assert.ok(Math.max(...landed.rgb) > 240, `digit ${index} cycle ${cycle} ink ${landed.rgb}`);
        const R = scene(flight.landS, origin)[0].geometry.R;
        assert.ok(markOutlineDepth((landed.x - origin.cx) / R, (landed.y - origin.cy) / R) > 0, `digit ${index} cycle ${cycle} lands inside the mark`);
        // In flight it is quieter than when it lands. Halfway in time it is halfway there (its easing is symmetric), within
        // half a cell of the straight midpoint since it lands on a cell.
        const midS = (flight.emitS + flight.landS) / 2;
        const mid = nearest(draw(midS), { x: (flight.from.x + flight.into.x) / 2, y: (flight.from.y + flight.into.y) / 2 });
        if (mid && mid.distance < 6) { assert.ok(mid.alpha < landed.alpha * 0.8, `quieter in flight (${mid.alpha} vs ${landed.alpha})`); checked++; }
    }
    assert.ok(checked > 30, `${checked} flights compared`);
});

test('the Loading mark breathes visibly within a short load, in step with the brand cycle', async () => {
    const { createLoadingMarkScene, loadingMarkBreathS } = await import('./glyph-scene.mjs');
    const { PLANET_BREATH_SECONDS } = await import('./planet.mjs');
    const scene = createLoadingMarkScene();
    const radius = (t) => scene(t)[0].geometry.R;
    // Most loads last two or three seconds: the mark must already have grown noticeably by then.
    assert.ok(radius(1.2) > radius(0) * 1.025, `grown ${(radius(1.2) / radius(0) - 1) * 100}% at 1.2 s`);
    assert.ok(Math.abs(radius(loadingMarkBreathS) - radius(0)) < 1e-9);
    assert.equal(PLANET_BREATH_SECONDS % loadingMarkBreathS, 0);
});

test('the Loading mark breathes by two glyph cells each way, at any size', async () => {
    const { createLoadingMarkScene, loadingMarkBreathS, loadingMarkSize, loadingMarkRadius } = await import('./glyph-scene.mjs');
    const pitch = [8, 16];
    for (const R of [loadingMarkRadius, 150]) {
        const origin = { cx: loadingMarkSize / 2, cy: loadingMarkSize / 2, R };
        const scene = createLoadingMarkScene();
        const radius = (t) => scene(t, origin)[0].geometry.R;
        assert.equal(radius(0), R, 'the Still frame is the breath at rest');
        // The mark spans 2R each way: between rest and the top of the breath it gains columns and rows on the pitch.
        const gain = 2 * (radius(loadingMarkBreathS / 2) - radius(0));
        const columns = gain / pitch[0], rows = gain / pitch[1];
        assert.ok(Math.abs(Math.sqrt(columns * rows) - 2) < 0.01, `R ${R}: ${columns.toFixed(2)} columns, ${rows.toFixed(2)} rows`);
        // Smooth: no step between nearby frames larger than a fraction of a pixel.
        for (let t = 0; t < loadingMarkBreathS; t += 1 / 60) assert.ok(Math.abs(radius(t + 1 / 60) - radius(t)) < 0.25);
    }
});

test('the Loading mark\'s own lattice reads above its halo: more present, and a touch whiter in dark', async () => {
    const { createLoadingMarkScene, loadingMarkSize, loadingMarkRadius } = await import('./glyph-scene.mjs');
    const origin = { cx: loadingMarkSize / 2, cy: loadingMarkSize / 2, R: loadingMarkRadius };
    const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
    for (const theme of ['light', 'dark']) {
        const still = loadingDraw(createLoadingMarkScene()(0), loadingMarkSize, 0, theme);
        const dots = spritesOf(still, (tile) => tile === glyphLatticeTile);
        const body = dots.filter(({ x, y }) => markDepth(origin, x, y) > 0.08);
        const halo = dots.filter(({ x, y }) => { const depth = markDepth(origin, x, y); return depth < -0.02 && depth > -0.4; });
        assert.ok(body.length > 50 && halo.length > 50, `${theme}: ${body.length} body dots, ${halo.length} halo dots`);
        const bodyAlpha = mean(body.map(({ alpha }) => alpha)), haloAlpha = mean(halo.map(({ alpha }) => alpha));
        assert.ok(bodyAlpha > haloAlpha * 1.3, `${theme}: body dots ${bodyAlpha.toFixed(0)} vs halo ${haloAlpha.toFixed(0)}`);
        if (theme === 'dark') {
            // Whiter: the least channel of a body dot lifts toward white, the halo keeps its colour.
            const floor = (list) => mean(list.map(({ rgb }) => Math.min(...rgb)));
            assert.ok(floor(body) > floor(halo) + 25, `dark: body floor ${floor(body).toFixed(0)} vs halo ${floor(halo).toFixed(0)}`);
        }
    }
});

test('a body without a mark is the disc: `mark: 0` draws the default planet byte for byte', async () => {
    const { createLoadingMarkScene, loadingMarkSize } = await import('./glyph-scene.mjs');
    const [layer] = createLoadingMarkScene()(1.3);
    const disc = { ...layer, mark: undefined };
    assert.deepEqual(loadingDraw([{ ...layer, mark: 0 }], loadingMarkSize, 1.3), loadingDraw([disc], loadingMarkSize, 1.3));
    // Halfway, the outline is between the mark and the disc: it fills the smile partly.
    const half = loadingDraw([{ ...layer, mark: 0.5 }], loadingMarkSize, 1.3);
    assert.ok(spritesOf(half, isRampInk).length > spritesOf(loadingDraw([layer], loadingMarkSize, 1.3), isRampInk).length);
});

test('the Loading mark\'s body retypes calmly: a few cells at a time, each to a neighbouring density in its own ink', async () => {
    const { createLoadingMarkScene, loadingMarkSize, planetRetypeCycleS } = await import('./glyph-scene.mjs');
    const scene = createLoadingMarkScene();
    assert.equal(scene(3.7)[0].retypeTimeS, 3.7, 'the scene retypes on its own clock');
    // Fixed geometry, so the breath does not change the cells under the comparison.
    const { geometry, mark } = scene(0)[0];
    const still = loadingDraw([planetGlyphLayer({ geometry, mark, digits: false })], loadingMarkSize, 0);
    const cells = (frame) => {
        const out = new Map();
        for (let n = 0; n < frame.sprites.glyph.length; n++) {
            const tile = frame.sprites.glyph[n];
            if (!isRamp(tile) || tile >= glyphRampFirstTile + 10) continue;
            out.set(`${frame.sprites.at[n * 2]}:${frame.sprites.at[n * 2 + 1]}`, { tile, rgba: [...frame.sprites.rgba.subarray(n * 4, n * 4 + 4)] });
        }
        return out;
    };
    const base = cells(still);
    const retyped = (t) => cells(loadingDraw([planetGlyphLayer({ geometry, mark, digits: false, retypeTimeS: t })], loadingMarkSize, t));
    assert.deepEqual(retyped(0), base, 'the Still frame does not retype');
    const loop = planetRetypeCycleS * 2;
    const moved = new Set();
    let quiet = 0, samples = 0;
    for (let t = 0.05; t < loop * 2; t += 0.1) {
        const frame = retyped(t);
        assert.equal(frame.size, base.size, 'retyping never adds or drops a cell');
        let changed = 0;
        for (const [key, cell] of frame) {
            const before = base.get(key);
            assert.ok(before, `cell ${key} exists at rest`);
            assert.deepEqual(cell.rgba, before.rgba, 'a retyped cell keeps its shading and ink');
            if (cell.tile === before.tile) continue;
            changed++;
            moved.add(key);
            assert.equal(Math.abs(cell.tile - before.tile), 1, 'a cell moves to a neighbouring density');
        }
        samples++;
        if (changed === 0) quiet++;
        assert.ok(changed <= base.size * 0.08, `${changed} of ${base.size} cells retyped at ${t.toFixed(2)} s`);
        assert.deepEqual(frame, retyped(t + loop), 'the retyping repeats on its loop');
    }
    assert.ok(quiet / samples < 0.2, `the body is alive most of the time (${quiet} of ${samples} samples quiet)`);
    assert.ok(moved.size >= 10, `many cells take turns (${moved.size})`);
});

test('travellers land at the specified endpoint and fronts sample deterministically', () => {
    const particle = travellerGlyphLayer({ particles: new Float32Array([4, 8, 84, 120, 0.5, 1, 16, 0]), ink: [200, 100, 50, 255] });
    const front = frontGlyphLayer({ shape: 'roundRect', rect: { x: 0, y: 0, width: 80, height: 90 }, front: 48, band: 16, ragged: 8, alpha: 1, ink: [200, 100, 50, 255], mode: 'eat' });
    assert.deepEqual(Array.from(render([particle], 1.5).sprites.at), [126, 180]);
    assert.deepEqual(render([front], 0.12), render([front], 0.12));
});

test('the two step fronts draw digits only in sampled ink cells', () => {
    const rgba = new Uint8Array(5 * 5 * 4);
    rgba[(1 * 5 + 2) * 4 + 3] = 255;
    const inkMap = { cols: 5, rows: 5, rgba };
    for (const mode of ['eat', 'decode']) {
        const front = frontGlyphLayer({ mode, shape: 'horizontal', rect: { x: 0, y: 0, width: 40, height: 80 },
            front: 28, band: 32, ragged: 0, alpha: 1, ink: [200, 100, 50, 255], inkMap });
        const frame = glyphFrame({ view, dpr: 1, theme: 'dark', layers: [front] });
        assert.deepEqual(Array.from(frame.sprites.at), [20, 24], mode);
    }
    rgba[(4 * 5 + 2) * 4 + 3] = 255;
    const climb = frontGlyphLayer({ mode: 'eat', shape: 'horizontal', rect: { x: 0, y: 0, width: 40, height: 80 },
        front: 70, band: 16, ragged: 0, alpha: 1, ink: [200, 100, 50, 255], inkMap, climbProgress: 0 });
    const frame = glyphFrame({ view, dpr: 1, theme: 'dark', layers: [climb] });
    assert.deepEqual(Array.from(frame.sprites.at), [20, 72]);
});

test('the opening band is a sparse row behind its front that thins away, across the same height', () => {
    const rect = { x: 0, y: 0, width: 240, height: 480 };
    const options = { mode: 'decode', shape: 'horizontal', rect, front: 240, band: 150, ragged: 0, alpha: 0.4, ink: [200, 100, 50, 255] };
    const draw = (layer) => glyphFrame({ view: { w: 240, h: 480 }, dpr: 1, theme: 'dark', layers: [layer] }).sprites;
    const solid = draw(frontGlyphLayer(options));
    const sparse = draw(frontGlyphLayer({ ...options, sparse: true }));
    const cells = Array.from(sparse.glyph, (_, n) => ({ y: sparse.at[2 * n + 1], alpha: sparse.rgba[4 * n + 3] }));
    assert.ok(cells.length > 0);
    assert.ok(cells.length < solid.glyph.length * 0.5, `${cells.length} of ${solid.glyph.length}`);
    // The band keeps its height (front ± band); the leading rows sit above the front as it climbs.
    assert.ok(cells.every(({ y }) => y > 240 - 150 && y < 240 + 150));
    const meanAlpha = (from, to) => {
        const share = cells.filter(({ y }) => y >= from && y < to);
        return share.reduce((sum, { alpha }) => sum + alpha, 0) / share.length;
    };
    assert.ok(meanAlpha(290, 390) < meanAlpha(190, 290), 'it thins away behind the front');
});

test('the dot field keeps its stipple as its mask calms, and keeps copy clear', async () => {
    const { fieldDotLayer, glyphFieldDurationS } = await import('./glyph-scene.mjs');
    const options = { mode: 'animated', quiet: [{ x: 0, y: 0, width: 390, height: 200, level: 0.1, feather: 30 }], seed: 23 };
    const layer = fieldDotLayer(options);
    const active = render([layer], 1).field;
    const settled = render([layer], glyphFieldDurationS).field;
    assert.deepEqual(active.sprites, settled.sprites);
    assert.notDeepEqual(active.mask.rgba, settled.mask.rgba);
    assert.deepEqual(settled, render([layer], 20).field);
    assert.ok(settled.mask.rgba[3] < 26);
    assert.equal(render([fieldDotLayer({ ...options, mode: 'off' })]).field, null);
});

test('expired pointer and click ink leave the settled mask and its texture alone', async () => {
    const { createGlyphFrameSampler, fieldDotLayer } = await import('./glyph-scene.mjs');
    const sample = createGlyphFrameSampler();
    const stamps = { stirs: [{ x: 42, y: 42, at: 0 }], ripples: [{ x: 42, y: 42, at: 0 }] };
    const fieldAt = (time, options) => sample({ view, dpr: 1, theme: 'dark',
        layers: [fieldDotLayer({ mode: 'animated', ...options })] }, { time }).field;
    const stirred = fieldAt(0.08, stamps).mask.rgba.slice();
    assert.notDeepEqual(stirred, fieldAt(0.08, {}).mask.rgba);
    const settled = fieldAt(5, stamps);
    assert.strictEqual(settled, fieldAt(10, stamps));
    assert.deepEqual(settled, fieldAt(10, {}));
});

test('the Home planet is the glyph planet: light-ramp cells over a faint wash, sparse ink glyphs, intensity as opacity', async () => {
    const { glyphRampFirstTile, glyphRampChars } = await import('./glyph-scene.mjs');
    const { PLANET_PALETTES } = await import('./planet.mjs');
    const pane = { width: 1056, height: 852 };
    const geometry = horizonPlanetGeometry(pane, { composerTop: 386 });
    const frameAt = (intensity, digits = true) => glyphFrame({ view: { w: pane.width, h: pane.height }, dpr: 1, theme: 'light',
        layers: [planetGlyphLayer({ geometry, intensity, digits, fade: { from: 600, to: 720 } })] });
    const isRamp = (g) => g >= glyphRampFirstTile && g < glyphRampFirstTile + glyphRampChars.length;
    const full = frameAt('full');
    const glyphs = [...full.sprites.glyph];
    // Its in-body glyphs follow the body's own sprites: ramp characters a step around their cell's density, never digits.
    const bodyCount = frameAt('full', false).sprites.glyph.length;
    const isDigit = (_g, i) => i >= bodyCount;
    const ramp = glyphs.slice(0, bodyCount).filter(isRamp).length, digits = glyphs.length - bodyCount;
    assert.ok(glyphs.slice(bodyCount).every((g) => isRamp(g) && g - glyphRampFirstTile >= 3), 'in-body glyphs are dense ramp characters');
    let disc = 0;
    for (let y = 8; y < 600; y += 16) for (let x = 4; x < pane.width; x += 8) if (Math.hypot(x - geometry.cx, y - geometry.cy) < geometry.R) disc++;
    assert.ok(ramp > 0.4 * disc, `ramp cells ${ramp} of ${disc} disc cells`);
    assert.ok(digits > 0.2 * ramp && digits < 0.6 * ramp, `digits ${digits} for ${ramp} ramp cells`);
    const background = PLANET_PALETTES.light.background;
    for (let i = 0; i < full.sprites.glyph.length; i++) {
        if (!isDigit(full.sprites.glyph[i], i)) continue;
        const rgb = [...full.sprites.rgba.subarray(i * 4, i * 4 + 3)];
        assert.notDeepEqual(rgb, [...background], 'Home digits are ink, not cut-outs');
    }
    let wash = 0;
    for (let i = 3; i < full.body.rgba.length; i += 4) wash = Math.max(wash, full.body.rgba[i]);
    assert.ok(wash > 0 && wash <= Math.round(255 * 0.16) + 1, `body wash ${wash}`);
    // Quiet is the same planet at 0.42 opacity (its halo also glows less, so compare the cells both draw).
    const quiet = frameAt('quiet');
    const alphas = (frame) => new Map(Array.from(frame.sprites.glyph, (g, i) => [`${frame.sprites.at[i * 2]}/${frame.sprites.at[i * 2 + 1]}/${g}`, frame.sprites.rgba[i * 4 + 3]]));
    const quietAlpha = alphas(quiet);
    let q = 0, f = 0;
    for (const [key, alpha] of alphas(full)) if (quietAlpha.has(key)) { q += quietAlpha.get(key); f += alpha; }
    assert.ok(f > 0 && Math.abs(q / f - 0.42) < 0.03, `Quiet/Full opacity ${q / f}`);
    assert.ok([...frameAt('full', false).sprites.glyph].every((g) => isRamp(g) || g === glyphLatticeTile));
});

test('a travelling field or ripple uses its own elapsed time while the planet digits hold their step', async () => {
    const { fieldDotLayer } = await import('./glyph-scene.mjs');
    const pane = { width: 880, height: 690 };
    const geometry = horizonPlanetGeometry(pane, { composerTop: 350 });
    const sample = (time, digitTimeS) => glyphFrame({ view: { w: pane.width, h: pane.height }, dpr: 1, theme: 'dark', layers: [
        fieldDotLayer({ mode: 'animated' }),
        planetGlyphLayer({ geometry, intensity: 'quiet', digits: true, ring: { progress: 0.2 }, digitTimeS }),
    ] }, { time });
    // The in-body glyphs are written after the body's own sprites and before the ring's.
    const bodyOnly = glyphFrame({ view: { w: pane.width, h: pane.height }, dpr: 1, theme: 'dark', layers: [
        planetGlyphLayer({ geometry, intensity: 'quiet', digits: false })] }).sprites.glyph.length;
    const isRingTile = (glyph) => glyph < 20;
    const digits = ({ sprites }) => Array.from(sprites.glyph, (glyph, i) => [sprites.at[i * 2], sprites.at[i * 2 + 1], glyph, i])
        .filter(([, , glyph, i]) => i >= bodyOnly && !isRingTile(glyph)).map(([x, y, glyph]) => [x, y, glyph]);
    const held = sample(0, 6);
    const moved = sample(3, 6);
    assert.notDeepEqual(held.field.mask.rgba, moved.field.mask.rgba);
    assert.ok(digits(held).length > 0);
    assert.deepEqual(digits(held), digits(moved));
    assert.notDeepEqual(digits(moved), digits(sample(3, 8)));
});

test('Welcome and Approve keep body digits inside the limb and draw the halo only with dots', () => {
    const pane = { width: 1224, height: 765 };
    for (const state of ['welcome', 'deep']) {
        const geometry = welcomePlanetPose(state, pane);
        for (const time of [0, 2]) {
            const draw = (digits) => glyphFrame({ view: { w: pane.width, h: pane.height }, dpr: 2, theme: 'dark',
                layers: [planetGlyphLayer({ geometry, intensity: 'quiet', digits })] }, { time }).sprites;
            const sprites = draw(true), bodyOnly = draw(false).glyph.length;
            const haloTiles = new Set();
            let digits = 0;
            for (const [index, glyph] of sprites.glyph.entries()) {
                const x = sprites.at[index * 2] / 2;
                const y = sprites.at[index * 2 + 1] / 2;
                if (Math.hypot(x - geometry.cx, y - geometry.cy) >= geometry.R) haloTiles.add(glyph);
                else if (index >= bodyOnly) digits++;
            }
            assert.ok(digits > 0, `${state} keeps digits in the planet body`);
            assert.deepEqual([...haloTiles].sort((a, b) => a - b), [glyphLatticeTile], `${state} halo tiles at ${time}s`);
        }
    }
});

test('the Home field is patchy, gives way around the planet and follows the intensity strength', async () => {
    const { fieldDotLayer, glyphFieldDurationS } = await import('./glyph-scene.mjs');
    const pane = { width: 1056, height: 852 };
    const geometry = horizonPlanetGeometry(pane, { composerTop: 386 });
    const planet = { cx: geometry.cx, cy: geometry.cy, R: geometry.R };
    const maskAt = (strength) => glyphFrame({ view: { w: pane.width, h: pane.height }, dpr: 1, theme: 'dark',
        layers: [fieldDotLayer({ mode: 'still', seed: 7, strength, planet })] }, { time: glyphFieldDurationS }).field.mask;
    const mask = maskAt(1);
    const cell = 12;
    let empty = 0, near = 0, lit = 0;
    for (let j = 0; j < mask.height; j++) for (let i = 0; i < mask.width; i++) {
        const a = mask.rgba[(j * mask.width + i) * 4 + 3];
        const r = Math.hypot((i + 0.5) * cell - planet.cx, (j + 0.5) * cell - planet.cy) / planet.R;
        if (a < 0.05 * 255) empty++;
        if (a > 0) lit++;
        if (r < 1.02) near = Math.max(near, a);
    }
    assert.ok(empty > 0.3 * mask.width * mask.height, `patchy: ${empty} near-empty samples`);
    assert.ok(lit > 0, 'the field still shows away from the planet');
    assert.equal(near, 0, 'the field gives way to the planet');
    const weak = maskAt(0.3);
    let strong = 0, faint = 0;
    for (let k = 3; k < mask.rgba.length; k += 4) { strong += mask.rgba[k]; faint += weak.rgba[k]; }
    assert.ok(Math.abs(faint / strong - 0.3) < 0.03, `strength ratio ${faint / strong}`);
});

// The theme's ink roles as the app passes them in (primary, secondary and tertiary ink, the launch canvas).
const loadingInk = {
    dark: { primary: [239, 239, 239], secondary: [166, 163, 159], tertiary: [142, 138, 134], canvas: [20, 19, 18] },
    light: { primary: [34, 34, 34], secondary: [88, 88, 93], tertiary: [108, 108, 112], canvas: [245, 245, 245] },
};
const chroma = (rgb) => Math.max(...rgb) - Math.min(...rgb);
// In light the grey mark is the logo's graphite plate (#3B3843 → #18171C): its own faint tint is the most it carries.
const plateTint = 11;
const meanOf = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

test('the Loading mark loads grey in the theme\'s ink, and colour 1 is the brand\'s colour mark byte for byte', async () => {
    const { createLoadingMarkScene, loadingMarkSize, loadingMarkRadius } = await import('./glyph-scene.mjs');
    const origin = { cx: loadingMarkSize / 2, cy: loadingMarkSize / 2, R: loadingMarkRadius };
    for (const theme of ['light', 'dark']) {
        const ink = loadingInk[theme];
        for (const seconds of [0, 1.7]) {
            const scene = createLoadingMarkScene();
            const grey = loadingDraw(scene(seconds, undefined, 1, undefined, { ink, colour: 0 }), loadingMarkSize, seconds, theme);
            const sprites = spritesOf(grey, () => true).filter(({ alpha }) => alpha > 0);
            assert.ok(sprites.length > 200, `${theme}: ${sprites.length} sprites`);
            // Ink, not colour: glyphs, lattice dots, halo and gathering digits carry no hue beyond the faint-glyph base
            // (in light, beyond the logo plate's own tint).
            assert.ok(meanOf(sprites.map(({ rgb }) => chroma(rgb))) < (theme === 'light' ? plateTint : 6), `${theme} ${seconds}s: mean chroma ${meanOf(sprites.map(({ rgb }) => chroma(rgb)))}`);
            const body = [];
            for (let n = 0; n < grey.body.rgba.length; n += 4) if (grey.body.rgba[n + 3] > 0) body.push(chroma(grey.body.rgba.subarray(n, n + 3)));
            assert.ok(Math.max(...body) <= (theme === 'light' ? plateTint : 8), `${theme}: body wash chroma ${Math.max(...body)}`);
            const colour = loadingDraw(createLoadingMarkScene()(seconds, undefined, 1, undefined, { ink, colour: 1 }), loadingMarkSize, seconds, theme);
            assert.deepEqual(colour, loadingDraw(createLoadingMarkScene()(seconds), loadingMarkSize, seconds, theme), `${theme}: colour 1 is the colour mark`);
        }
        // On ready the colour flows in from the mark's lit side (warm first): partway, its warm side has more colour than its far side.
        // (In light the logo plate clears first and the colour starts at 15% of the window, so look a step later.)
        const partway = loadingDraw(createLoadingMarkScene()(0, undefined, 1, undefined, { ink, colour: theme === 'light' ? 0.45 : 0.3 }), loadingMarkSize, 0, theme);
        const ramp = spritesOf(partway, isRampInk);
        const lit = ramp.filter(({ x }) => x < origin.cx - origin.R * 0.4), far = ramp.filter(({ x }) => x > origin.cx + origin.R * 0.4);
        const litChroma = meanOf(lit.map(({ rgb }) => chroma(rgb))), farChroma = meanOf(far.map(({ rgb }) => chroma(rgb)));
        assert.ok(litChroma > farChroma + 15, `${theme}: lit side ${litChroma.toFixed(0)} vs far side ${farChroma.toFixed(0)}`);
    }
});

test('in light the grey mark is the logo: its solid graphite plate with the page\'s colour for its glyphs, clearing before colour comes', async () => {
    const { createLoadingMarkScene, loadingMarkSize, loadingMarkRadius } = await import('./glyph-scene.mjs');
    const origin = { cx: loadingMarkSize / 2, cy: loadingMarkSize / 2, R: loadingMarkRadius };
    const washInside = (frame) => {
        const [cw, ch] = frame.grid.cell, cells = [];
        for (let j = 0; j < frame.body.rows; j++) for (let i = 0; i < frame.body.cols; i++) {
            if (markDepth(origin, (i + 0.5) * cw, (j + 0.5) * ch) < 0.2) continue;
            const at = (j * frame.body.cols + i) * 4;
            cells.push({ rgb: [...frame.body.rgba.subarray(at, at + 3)], alpha: frame.body.rgba[at + 3] });
        }
        return cells;
    };
    const draw = (theme, colour) => washInside(loadingDraw(createLoadingMarkScene()(0, undefined, 1, undefined, colour === undefined ? undefined : { ink: loadingInk[theme], colour }), loadingMarkSize, 0, theme));
    const light = draw('light', 0);
    // Grey means greyscale, the logo before colour (owner, 2026-12-27): in light the body is the logo's plate, solid.
    assert.ok(light.every(({ alpha }) => alpha === 255), `light grey wash ${[...new Set(light.map(({ alpha }) => alpha))]}`);
    // From the plate's lit corner (#3B3843) to its deep one (#18171C), shaded toward that deep end and never toward the page.
    const channels = light.flatMap(({ rgb }) => rgb);
    assert.ok(Math.min(...channels) >= 0x17 && Math.min(...channels) <= 0x20, `the plate's deep end: ${Math.min(...channels)}`);
    assert.ok(Math.max(...channels) <= 0x48, `a graphite plate, not a grey one: ${Math.max(...channels)}`);
    assert.ok(light.every(({ rgb }) => chroma(rgb) <= plateTint), 'the plate\'s own tint, no colour');
    // The glyphs on it take the page's colour, as the logo's smile does.
    const greyFrame = loadingDraw(createLoadingMarkScene()(0, undefined, 1, undefined, { ink: loadingInk.light, colour: 0 }), loadingMarkSize, 0, 'light');
    const onBody = spritesOf(greyFrame, isRampInk).filter(({ x, y }) => markDepth(origin, x, y) > 0.2);
    assert.ok(onBody.length > 20, `${onBody.length} glyphs on the body`);
    assert.ok(onBody.every(({ rgb }) => rgb.join() === loadingInk.light.canvas.join()), `glyph ink ${[...new Set(onBody.map(({ rgb }) => rgb.join()))].slice(0, 4)}`);
    assert.ok(draw('light', undefined).every(({ alpha }) => alpha === Math.round(255 * 0.19)), 'the colour mark keeps its wash');
    assert.ok(draw('dark', 0).every(({ alpha }) => alpha === Math.round(255 * 0.19)), 'dark keeps its wash');
    // The plate clears first: partway into its clear it is lighter and still uncoloured; by 35% of the window it is at
    // the colour mark's wash, so the middle is a light neutral grey rather than the dark plate mixed with the colours.
    const clearing = draw('light', 0.1);
    const partway = meanOf(clearing.map(({ alpha }) => alpha));
    assert.ok(partway < 255 && partway > Math.round(255 * 0.19), `the wash eases back as the plate clears: ${partway}`);
    assert.ok(clearing.every(({ rgb }) => chroma(rgb) <= plateTint), 'no colour while the plate clears');
    assert.ok(draw('light', 0.35).every(({ alpha }) => alpha === Math.round(255 * 0.19)), 'cleared by 35% of the window');
});

const greyInk = { primary: [239, 239, 239], secondary: [166, 163, 159], tertiary: [142, 138, 134], canvas: [20, 18, 18] };
const cellKey = ({ x, y }) => `${x}:${y}`;

test('a Loading mark looked at cell by cell takes colour where its cells say so and stays grey elsewhere', async () => {
    const { createLoadingMarkScene, loadingMarkSize } = await import('./glyph-scene.mjs');
    const t = 1.3;
    const draw = (colour, pose) => loadingDraw(createLoadingMarkScene()(t, undefined, 1, undefined, { ink: greyInk, colour }, pose).slice(0, 1), loadingMarkSize, t, 'dark');
    const grey = draw(0), colour = draw(1);
    const half = draw(0, { cells: (fx, _fy, look) => { look.colour = fx < 0 ? 1 : 0; } });
    const inkAt = (frame) => new Map(spritesOf(frame, isRampInk).map((sprite) => [cellKey(sprite), sprite.rgb.join()]));
    const greyInkAt = inkAt(grey), colourInkAt = inkAt(colour);
    let left = 0, right = 0;
    for (const sprite of spritesOf(half, isRampInk)) {
        const fx = sprite.x - loadingMarkSize / 2;
        if (Math.abs(fx) < 12) continue;
        if (fx < 0) { assert.equal(sprite.rgb.join(), colourInkAt.get(cellKey(sprite)), `coloured at ${cellKey(sprite)}`); left++; }
        else { assert.equal(sprite.rgb.join(), greyInkAt.get(cellKey(sprite)), `grey at ${cellKey(sprite)}`); right++; }
    }
    assert.ok(left > 40 && right > 40, `${left} coloured, ${right} grey`);
    // Unlooked, nothing changes: the hook is the only difference.
    assert.deepEqual(draw(0, { cells: () => {} }).sprites.rgba, grey.sprites.rgba);
});

test('a Loading mark dissolves from its own cells: a cell that has left draws no wash, dot or glyph', async () => {
    const { createLoadingMarkScene, loadingMarkSize } = await import('./glyph-scene.mjs');
    const centre = loadingMarkSize / 2;
    const frame = loadingDraw(createLoadingMarkScene()(1.3, undefined, 1, undefined, undefined,
        { cells: (fx, _fy, look) => { look.presence = fx > 0 ? 0 : 1; } }).slice(0, 1), loadingMarkSize, 1.3, 'dark');
    const [cw] = frame.grid.cell;
    assert.ok(spritesOf(frame, () => true).every(({ x }) => x < centre + cw), 'nothing right of the centre');
    assert.ok(spritesOf(frame, isRampInk).length > 40, 'the left half stays');
    for (let j = 0; j < frame.body.rows; j++) for (let i = 0; i < frame.body.cols; i++) {
        if ((i + 0.5) * cw > centre + cw) assert.equal(frame.body.rgba[(j * frame.body.cols + i) * 4 + 3], 0, `wash at ${i}, ${j}`);
    }
});

test('a turning Loading mark narrows about its centre, its silhouette with it', async () => {
    const { createLoadingMarkScene, loadingMarkSize } = await import('./glyph-scene.mjs');
    const draw = (turn) => loadingDraw(createLoadingMarkScene()(1.3, undefined, 1, undefined, undefined, { turn }).slice(0, 1), loadingMarkSize, 1.3, 'dark');
    const width = (frame) => { const xs = spritesOf(frame, isRampInk).map(({ x }) => x); return Math.max(...xs) - Math.min(...xs); };
    const flat = draw(0), turned = draw(1);
    const ratio = width(turned) / width(flat);
    assert.ok(Math.abs(ratio - Math.cos(0.9)) < 0.08, `narrowed to ${ratio.toFixed(2)}`);
    assert.ok(Math.abs(turned.body.clip.rect.width / flat.body.clip.rect.width - Math.cos(0.9)) < 1e-9);
    assert.equal(turned.body.clip.rect.x + turned.body.clip.rect.width / 2, flat.body.clip.rect.x + flat.body.clip.rect.width / 2);
    assert.equal(turned.body.clip.rect.height, flat.body.clip.rect.height);
});

test('flying and floating glyphs are ramp characters: dense in open space, the body cell\'s own over the body', async () => {
    const { createLoadingMarkScene, loadingMarkSize } = await import('./glyph-scene.mjs');
    // In open space a loose glyph retypes through the ramp's dense half `=+*%#@` (regular tiles 4–9, small 14–19).
    const loose = [];
    for (let n = 0; n < 40; n++) loose.push(n * 9, 8, n * 9, 8, 0, 2, 0, 0.5);
    const free = glyphFrame({ view: { w: 400, h: 40 }, dpr: 1, theme: 'dark', layers: [
        travellerGlyphLayer({ particles: new Float32Array(loose), ink: [200, 100, 50, 255] }),
    ] }, { time: 1 });
    assert.ok([...free.sprites.glyph].every((tile) => tile >= 4 && tile <= 9), [...free.sprites.glyph].join());
    const step = glyphFrame({ view: { w: 400, h: 40 }, dpr: 1, theme: 'dark', layers: [
        travellerGlyphLayer({ particles: new Float32Array(loose), ink: [200, 100, 50, 255], small: true, stepMorphProgress: 0.5 }),
    ] }, { time: 1 });
    assert.ok(step.sprites.glyph.length > 0 && [...step.sprites.glyph].every((tile) => tile >= 14 && tile <= 19));
    // Over the body, a flying glyph is the character the body drew in that cell.
    const t = 1.3;
    const [body] = createLoadingMarkScene()(t);
    const cells = spritesOf(loadingDraw([body], loadingMarkSize, t, 'dark'), isRampInk).filter((_, n) => n % 7 === 0);
    const over = new Float32Array(cells.flatMap(({ x, y }) => [x, y, x, y, 0, 3, 0, 0.5]));
    const frame = loadingDraw([body, travellerGlyphLayer({ particles: over, ink: [200, 100, 50, 255] })], loadingMarkSize, t, 'dark');
    const flying = spritesOf(frame, (_tile, index) => index >= frame.gatheringFrom);
    assert.equal(flying.length, cells.length);
    flying.forEach((sprite, n) => assert.equal(sprite.tile, cells[n].tile - glyphRampFirstTile, `glyph ${n}`));
});

// The Loading mark's sweep (owner, 2026-12-08): one soft crest from the foot to the top-right corner, on the small
// loader's rhythm, which the app passes in (the loader's Wave at Slow with its Short pause: a 1.272 s loop whose light
// crosses its grid in 440 ms / 0.75).
const slowWave = { loopS: 1.272, crossingS: 0.44 / 0.75 };
const sweepOf = (layers) => layers[0].sweep;
const unswept = (layer) => ({ ...layer, sweep: undefined });

test('the Loading mark sweeps on the rhythm it is given: first crest right behind the decode front, then one per loop', async () => {
    const { createLoadingMarkScene, loadingMarkSweepFootS } = await import('./glyph-scene.mjs');
    const decodeFrom = 0.25;
    const plain = createLoadingMarkScene();
    for (let t = 0; t < 6; t += 0.05) assert.equal(sweepOf(plain(t, undefined, 1, decodeFrom)), undefined, 'no rhythm, no sweep');
    const scene = createLoadingMarkScene(slowWave);
    // The first crest's centre reaches the foot `loadingMarkSweepFootS` into the decode, while the front is half way.
    const atFoot = sweepOf(scene(decodeFrom + loadingMarkSweepFootS, undefined, 1, decodeFrom));
    assert.ok(Math.abs(atFoot.centre) < 1e-9, `centre ${atFoot.centre} at the foot`);
    assert.ok(loadingMarkSweepFootS < 0.8 / 2 + 0.01, 'the first crest crosses the half-built mark');
    assert.equal(sweepOf(scene(decodeFrom, undefined, 1, decodeFrom)), undefined, 'nothing before the mark has begun to decode');
    // The centre moves one diagonal per crossing, whatever the rhythm says the crossing is.
    for (const rhythm of [slowWave, { loopS: 1.0, crossingS: 0.44 }]) {
        const s = createLoadingMarkScene(rhythm);
        const a = sweepOf(s(decodeFrom + loadingMarkSweepFootS, undefined, 1, decodeFrom)).centre;
        const b = sweepOf(s(decodeFrom + loadingMarkSweepFootS + 0.2, undefined, 1, decodeFrom)).centre;
        assert.ok(Math.abs((b - a) - 0.2 / rhythm.crossingS) < 1e-9, `${rhythm.crossingS}: crosses at the loader's speed`);
    }
    // One pass per loop, the same crest each time.
    for (let t = 0.7; t < 2.5; t += 0.1) {
        const now = sweepOf(scene(t, undefined, 1, decodeFrom));
        const later = sweepOf(scene(t + 2 * slowWave.loopS, undefined, 1, decodeFrom));
        assert.deepEqual({ ...later, centre: 0 }, { ...now, centre: 0 }, `periodic at ${t.toFixed(2)} s`);
        assert.ok(Math.abs(later.centre - now.centre) < 1e-9);
    }
});

test('on ready the pass in flight fades out within the settle and no new pass starts', async () => {
    const { createLoadingMarkScene, loadingMarkSweepFootS, loadingMarkSweepSettleS, loadingMarkSize } = await import('./glyph-scene.mjs');
    const scene = createLoadingMarkScene(slowWave);
    const firstPass = loadingMarkSweepFootS - 0.19 * 1.6 * slowWave.crossingS;
    const readyS = firstPass + 3 * slowWave.loopS + 0.3;
    const at = (t) => sweepOf(scene(t, undefined, 1, 0, undefined, undefined, readyS));
    assert.equal(at(readyS - 0.01).amp, 1, 'in full until ready');
    const mid = at(readyS + loadingMarkSweepSettleS / 2);
    assert.ok(mid.amp > 0 && mid.amp < 1, `settling (${mid.amp})`);
    for (let t = readyS + loadingMarkSweepSettleS; t < readyS + 3 * slowWave.loopS; t += 0.02) assert.equal(at(t), undefined, `nothing at ${t.toFixed(2)} s`);
    // Ready just before a pass would start: that pass never enters.
    const nextPass = firstPass + 4 * slowWave.loopS;
    const late = (t) => sweepOf(scene(t, undefined, 1, 0, undefined, undefined, nextPass - 0.01));
    for (let t = nextPass; t < nextPass + slowWave.loopS; t += 0.02) assert.equal(late(t), undefined, `no new pass at ${t.toFixed(2)} s`);
    // Once settled the frame is the mark's own.
    const t = readyS + 0.5;
    const settled = scene(t, undefined, 1, 0, undefined, undefined, readyS);
    assert.deepEqual(loadingDraw(settled, loadingMarkSize, t, 'dark'), loadingDraw(createLoadingMarkScene()(t, undefined, 1, 0), loadingMarkSize, t, 'dark'));
});

test('reduce motion keeps the Still frame: no sweep at the first moment', async () => {
    const { createLoadingMarkScene, loadingMarkSize } = await import('./glyph-scene.mjs');
    for (const theme of ['dark', 'light']) {
        const swept = createLoadingMarkScene(slowWave)(0);
        assert.equal(sweepOf(swept), undefined);
        assert.deepEqual(loadingDraw(swept, loadingMarkSize, 0, theme), loadingDraw(createLoadingMarkScene()(0), loadingMarkSize, 0, theme));
    }
});

test('the crest is dense and retyping at its centre, thins to nothing at its edge, and lifts the halo only softly', async () => {
    const { createLoadingMarkScene, loadingMarkSweepFootS, loadingMarkSize, loadingMarkRadius } = await import('./glyph-scene.mjs');
    const origin = { cx: loadingMarkSize / 2, cy: loadingMarkSize / 2, R: loadingMarkRadius };
    const scene = createLoadingMarkScene(slowWave);
    const span = 1.45 * origin.R * Math.SQRT2;
    const uOf = ({ x, y }) => ((x - origin.cx) - (y - origin.cy)) / (2 * span) + 0.5;
    let centreCells = 0, centreChanged = 0, centreStep = 0, edgeCells = 0, haloLift = 0, haloSeen = 0;
    for (const theme of ['dark', 'light']) for (const k of [0.4, 0.5, 0.6]) {
        const t = loadingMarkSweepFootS + (0.19 * 1.6 + k) * slowWave.crossingS + 1;
        const [planet] = scene(t, origin, 1, 0);
        const centre = planet.sweep.centre;
        const all = (tile) => isRamp(tile) || tile === glyphLatticeTile;
        const lit = spritesOf(loadingDraw([planet], loadingMarkSize, t, theme), all);
        const rest = spritesOf(loadingDraw([unswept(planet)], loadingMarkSize, t, theme), all);
        assert.equal(lit.length, rest.length, 'the crest adds and drops no cell');
        lit.forEach((cell, n) => {
            const before = rest[n];
            const d = Math.abs(uOf(cell) - centre);
            if (d > 0.19 * 1.6) {
                edgeCells++;
                assert.deepEqual(cell, before, `untouched past the crest's edge (d ${d.toFixed(2)})`);
                return;
            }
            if (cell.tile === glyphLatticeTile) {
                if (markDepth(origin, cell.x, cell.y) < -0.2 && d < 0.05) {
                    haloSeen++;
                    haloLift = Math.max(haloLift, cell.alpha / Math.max(1, before.alpha));
                }
                return;
            }
            if (d < 0.04) {
                centreCells++;
                if (cell.tile !== before.tile) centreChanged++;
                centreStep += cell.tile - before.tile;
            }
        });
    }
    assert.ok(edgeCells > 100, `${edgeCells} cells past the edge`);
    assert.ok(centreCells > 20 && centreChanged / centreCells > 0.7, `${centreChanged} of ${centreCells} centre cells changed`);
    assert.ok(centreStep / centreCells > 1.5, `centre cells denser by ${(centreStep / centreCells).toFixed(2)} steps`);
    assert.ok(haloSeen > 0 && haloLift > 1.05 && haloLift <= 1 + 2.2 * 0.25 + 0.05, `halo lift ×${haloLift.toFixed(2)}`);
});

test('reused sampler dirty-rect clearing and flight caching match fresh frames across moves, dprs, and time jumps', async () => {
    const { createGlyphFrameSampler, createLoadingMarkScene, loadingMarkRadius } = await import('./glyph-scene.mjs');
    const sample = createGlyphFrameSampler();
    const scene = createLoadingMarkScene(slowWave);
    const steps = [
        { view: { w: 1440, h: 900 }, dpr: 2, theme: 'dark', t: 0.45, origin: { cx: 260, cy: 240, R: loadingMarkRadius }, decodeFromS: 0, readyS: undefined },
        { view: { w: 1440, h: 900 }, dpr: 2, theme: 'dark', t: 1.45, origin: { cx: 1120, cy: 620, R: loadingMarkRadius }, decodeFromS: 0, readyS: undefined },
        { view: { w: 1440, h: 900 }, dpr: 1.5, theme: 'light', t: 1.65, origin: { cx: 720.5, cy: 450.5, R: 110 }, decodeFromS: 0, readyS: 1.5 },
        { view: { w: 900, h: 1440 }, dpr: 1, theme: 'dark', t: 2.35, origin: { cx: 450, cy: 500, R: loadingMarkRadius }, decodeFromS: 0, readyS: undefined },
        { view: { w: 1440, h: 900 }, dpr: 2, theme: 'dark', t: 0.0, origin: { cx: 720, cy: 450, R: loadingMarkRadius }, decodeFromS: undefined, readyS: undefined },
        { view: { w: 1440, h: 900 }, dpr: 2, theme: 'dark', t: 5.2, origin: { cx: 720, cy: 450, R: loadingMarkRadius }, decodeFromS: 0, readyS: undefined },
    ];
    for (const step of steps) {
        const layers = scene(step.t, step.origin, 1, step.decodeFromS, { ink: loadingInk[step.theme], colour: 0 }, undefined, step.readyS);
        const reused = sample({ view: step.view, dpr: step.dpr, theme: step.theme, layers }, { time: step.t });
        const freshLayers = createLoadingMarkScene(slowWave)(step.t, step.origin, 1, step.decodeFromS, { ink: loadingInk[step.theme], colour: 0 }, undefined, step.readyS);
        const fresh = glyphFrame({ view: step.view, dpr: step.dpr, theme: step.theme, layers: freshLayers }, { time: step.t });
        assert.deepEqual(reused.sprites.at, fresh.sprites.at, `at at t=${step.t} dpr=${step.dpr}`);
        assert.deepEqual(reused.sprites.glyph, fresh.sprites.glyph, `glyph at t=${step.t} dpr=${step.dpr}`);
        assert.deepEqual(reused.sprites.rgba, fresh.sprites.rgba, `rgba at t=${step.t} dpr=${step.dpr}`);
        assert.deepEqual(reused.body.rgba, fresh.body.rgba, `body wash at t=${step.t} dpr=${step.dpr}`);
    }
});

// FO-D43/D44 (owner 12-11): an opening draws exactly one pass, and a mark that comes closer grows its radius.
test('a single pass: after ready exactly one crest, its centre at the foot at `passAtS`, never another', async () => {
    const { createLoadingMarkScene } = await import('./glyph-scene.mjs');
    const passAtS = 0.52;
    const scene = createLoadingMarkScene(slowWave, { passAtS });
    const at = (t) => sweepOf(scene(t, undefined, 1, 0, undefined, undefined, 0));
    assert.ok(Math.abs(at(passAtS).centre) < 1e-9, 'the crest\'s centre is at the foot at passAtS');
    assert.equal(at(passAtS).amp, 1, 'at full strength');
    const visible = [];
    for (let t = 0; t < 8; t += 0.01) { const s = at(t); if (s) visible.push(t); }
    const window = (1 + 2 * 0.19 * 1.6) * slowWave.crossingS;
    assert.ok(visible.length > 0 && visible.at(-1) - visible[0] < window + 0.011, `one window (${visible[0]}..${visible.at(-1)})`);
    assert.ok(visible[0] > passAtS - window / 2 - 0.02 && visible[0] < passAtS, 'it enters just before the foot');
    // Without ready the option changes nothing: the loader still passes once per loop.
    const plain = createLoadingMarkScene(slowWave);
    for (let t = 0; t < 4; t += 0.05) assert.deepEqual(sweepOf(scene(t, undefined, 1, 0)), sweepOf(plain(t, undefined, 1, 0)));
});

test('a single pass after a curtain pass in flight: that pass settles as today, then the one pass crosses', async () => {
    const { createLoadingMarkScene, loadingMarkSweepFootS, loadingMarkSweepSettleS } = await import('./glyph-scene.mjs');
    const firstPass = loadingMarkSweepFootS - 0.19 * 1.6 * slowWave.crossingS;
    const readyS = firstPass + 2 * slowWave.loopS + 0.3;
    const passAtS = readyS + 1.4;
    const scene = createLoadingMarkScene(slowWave, { passAtS });
    const today = createLoadingMarkScene(slowWave);
    const at = (s, t) => sweepOf(s(t, undefined, 1, 0, undefined, undefined, readyS));
    for (let t = readyS; t < readyS + loadingMarkSweepSettleS; t += 0.02) assert.deepEqual(at(scene, t), at(today, t), `settles as today at ${t.toFixed(2)}`);
    let crests = 0, was = false;
    for (let t = readyS + loadingMarkSweepSettleS; t < readyS + 6; t += 0.01) {
        const s = at(scene, t);
        if (s && !was) crests++;
        was = !!s;
        if (s) assert.equal(s.amp, 1);
    }
    assert.equal(crests, 1, 'exactly one pass after the settle');
});

test('the decode can be given its own length, and the default is the loader\'s', async () => {
    const { createLoadingMarkScene, loadingMarkDecodeS } = await import('./glyph-scene.mjs');
    const decoding = (scene, t) => scene(t, undefined, 1, 0).some((layer) => layer.kind === 'front');
    const slow = createLoadingMarkScene(undefined, { decodeS: 1.2 }), plain = createLoadingMarkScene();
    assert.equal(decoding(plain, loadingMarkDecodeS + 0.01), false);
    assert.equal(decoding(slow, loadingMarkDecodeS + 0.1), true);
    assert.equal(decoding(slow, 1.21), false);
    assert.equal(slow(0.6, undefined, 1, 0)[0].assemble.durationS, 1.2);
});

test('the approach: the mark comes from where it stands to its place, decelerating, and never overshoots', async () => {
    const { loadingMarkApproachAt } = await import('./glyph-scene.mjs');
    const from = { cx: 720, cy: 450, R: 77 }, to = { cx: 720, cy: 414, R: 160 };
    assert.deepEqual(loadingMarkApproachAt(from, to, 0), from);
    assert.deepEqual(loadingMarkApproachAt(from, to, 1), to);
    assert.deepEqual(loadingMarkApproachAt(from, to, 1.5), to);
    let last = from.R, lastStep = Infinity;
    for (let k = 0.05; k <= 1.0001; k += 0.05) {
        const { R } = loadingMarkApproachAt(from, to, k);
        assert.ok(R >= last && R <= to.R, `grows without overshoot at ${k.toFixed(2)}`);
        assert.ok(R - last <= lastStep + 1e-9, 'decelerating');
        lastStep = R - last; last = R;
    }
});

// sRGB → OKLab, the reference the blend is judged by (Björn Ottosson's matrices).
const oklabOf = (rgb) => {
    const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    const [r, g, b] = rgb.map(lin);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
};
test('grey to colour never passes through a darker or browner middle than its ends', async () => {
    const { blendTone } = await import('./glyph-scene.mjs');
    // The grey mark's body and glyph ink against the brand's colours, in both themes (deep light ink, pale dark ink).
    const greys = [[12, 12, 12], [34, 34, 34], [166, 163, 159], [239, 239, 239]];
    const colours = [[255, 148, 92], [242, 200, 120], [190, 120, 220], [92, 160, 255], [232, 96, 120]];
    for (const grey of greys) for (const colour of colours) {
        const [Lg] = oklabOf(grey), [Lc, ac, bc] = oklabOf(colour), hue = Math.atan2(bc, ac);
        assert.deepEqual(blendTone(grey, colour, 0, [0, 0, 0]), grey);
        assert.deepEqual(blendTone(grey, colour, 1, [0, 0, 0]), colour);
        for (let k = 0.05; k < 1; k += 0.05) {
            const [L, a, b] = oklabOf(blendTone(grey, colour, k, [0, 0, 0]));
            assert.ok(L >= Math.min(Lg, Lc) - 0.005, `${grey}→${colour} at ${k.toFixed(2)}: lightness ${L.toFixed(3)} below both ends`);
            assert.ok(L <= Math.max(Lg, Lc) + 0.005, `${grey}→${colour} at ${k.toFixed(2)}: lightness overshoots`);
            if (Math.hypot(a, b) > 0.02) {
                const off = Math.abs(Math.atan2(Math.sin(Math.atan2(b, a) - hue), Math.cos(Math.atan2(b, a) - hue)));
                assert.ok(off < 0.35, `${grey}→${colour} at ${k.toFixed(2)}: hue ${off.toFixed(2)} rad off the target's`);
            }
        }
        // Lightness leads: a quarter of the way in, the lightness has made most of its move.
        const [Lq] = oklabOf(blendTone(grey, colour, 0.25, [0, 0, 0]));
        if (Math.abs(Lc - Lg) > 0.1) assert.ok(Math.abs(Lq - Lg) > 0.55 * Math.abs(Lc - Lg), `${grey}→${colour}: lightness leads`);
    }
});

test('a leaving character\'s grey copy fades by the same lightness lead in light, linearly in dark', async () => {
    const { blendToneGreyWeight } = await import('./glyph-scene.mjs');
    for (const theme of ['dark', 'light']) { assert.equal(blendToneGreyWeight(theme, 0), 1); assert.equal(blendToneGreyWeight(theme, 1), 0); }
    for (let k = 0.1; k < 1; k += 0.1) {
        assert.ok(Math.abs(blendToneGreyWeight('dark', k) - (1 - k)) < 1e-12);
        assert.ok(blendToneGreyWeight('light', k) < blendToneGreyWeight('dark', k), 'in light the grey ink leaves first');
    }
});

test('a light mark\'s cells colouring together go from the page\'s colour through neutral ink to colour, never back', async () => {
    const { createLoadingMarkScene, loadingMarkSize } = await import('./glyph-scene.mjs');
    const t = 1.3, ink = loadingInk.light;
    const draw = (k) => loadingDraw(createLoadingMarkScene()(t, undefined, 1, undefined, { ink, colour: 0 }, { cells: (_fx, _fy, look) => { look.colour = k; } }).slice(0, 1), loadingMarkSize, t, 'light');
    const inkAt = (frame) => new Map(spritesOf(frame, isRampInk).map((sprite) => [cellKey(sprite), sprite.rgb]));
    const steps = [0, 0.05, 0.1, 0.2, 0.35, 0.5, 0.75, 1].map((k) => ({ k, inks: inkAt(draw(k)) }));
    const cells = [...steps[0].inks.keys()].filter((key) => steps.every(({ inks }) => inks.has(key)));
    assert.ok(cells.length > 100, `${cells.length} glyphs`);
    for (const key of cells) {
        // While the plate clears, a glyph leaves the page's colour for its neutral ink: no colour yet.
        for (const { k, inks } of steps) if (k <= 0.1) assert.ok(chroma(inks.get(key)) <= plateTint, `${key} at ${k}: ${inks.get(key)}`);
        // Then colour only grows: a cell never flickers back toward the page or the plate's grey.
        for (let n = 1; n < steps.length; n++) {
            const before = chroma(steps[n - 1].inks.get(key)), now = chroma(steps[n].inks.get(key));
            assert.ok(now >= before - 2, `${key} ${steps[n - 1].k}→${steps[n].k}: chroma ${before}→${now}`);
        }
    }
});
