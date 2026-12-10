import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';

import {
    createLoadingMarkScene,
    fieldDotLayer,
    glyphFrame,
    loadingMarkRadius,
    loadingMarkSize,
    planetGlyphLayer,
} from './glyph-scene.mjs';
import { horizonPlanetGeometry, welcomePlanetPose } from './planet-placement.mjs';

function hashFrame(frame) {
    const h = crypto.createHash('sha256');
    const u32 = new Uint32Array([
        frame.width, frame.height,
        frame.grid.cell[0], frame.grid.cell[1], frame.grid.cols, frame.grid.rows,
        frame.sprites.glyph.length,
    ]);
    h.update(Buffer.from(u32.buffer));
    h.update(Buffer.from(frame.sprites.at.buffer, frame.sprites.at.byteOffset, frame.sprites.at.byteLength));
    h.update(Buffer.from(frame.sprites.glyph.buffer, frame.sprites.glyph.byteOffset, frame.sprites.glyph.byteLength));
    h.update(Buffer.from(frame.sprites.rgba.buffer, frame.sprites.rgba.byteOffset, frame.sprites.rgba.byteLength));
    if (frame.body) {
        h.update('B');
        const bu32 = new Uint32Array([frame.body.cols, frame.body.rows]);
        const bf64 = new Float64Array([frame.body.disc.cx, frame.body.disc.cy, frame.body.disc.R]);
        h.update(Buffer.from(bu32.buffer));
        h.update(Buffer.from(bf64.buffer));
        h.update(Buffer.from(frame.body.rgba.buffer, frame.body.rgba.byteOffset, frame.body.rgba.byteLength));
        if (frame.body.fadeMask) {
            h.update('F');
            h.update(Buffer.from(frame.body.fadeMask.rgba.buffer, frame.body.fadeMask.rgba.byteOffset, frame.body.fadeMask.rgba.byteLength));
        }
        if (frame.body.clip) {
            h.update('C');
            const cf64 = new Float64Array([frame.body.clip.rect.x, frame.body.clip.rect.y, frame.body.clip.rect.width, frame.body.clip.rect.height]);
            h.update(Buffer.from(cf64.buffer));
            h.update(Buffer.from(frame.body.clip.mask.rgba.buffer, frame.body.clip.mask.rgba.byteOffset, frame.body.clip.mask.rgba.byteLength));
        }
    }
    if (frame.field) {
        h.update('D');
        h.update(Buffer.from(frame.field.sprites.at.buffer, frame.field.sprites.at.byteOffset, frame.field.sprites.at.byteLength));
        h.update(Buffer.from(frame.field.sprites.glyph.buffer, frame.field.sprites.glyph.byteOffset, frame.field.sprites.glyph.byteLength));
        h.update(Buffer.from(frame.field.sprites.rgba.buffer, frame.field.sprites.rgba.byteOffset, frame.field.sprites.rgba.byteLength));
        h.update(Buffer.from(frame.field.mask.rgba.buffer, frame.field.mask.rgba.byteOffset, frame.field.mask.rgba.byteLength));
    }
    return h.digest('hex');
}

const homeGeo = horizonPlanetGeometry({ width: 1440, height: 960 }, { phone: false, composerTop: 310 });
const phoneGeo = welcomePlanetPose('welcome', { width: 390, height: 844 }, { phone: true });
const loadingScene = createLoadingMarkScene({ crossingS: 0.72, loopS: 2.4 });
const loadingOrigin = { cx: loadingMarkSize / 2, cy: loadingMarkSize / 2, R: loadingMarkRadius };
const quietZones = [{ x: 380, y: 180, width: 680, height: 420, feather: 150, level: 0.28 }];

const GOLDEN_SCENES = [
    {
        name: 'home_dark_1440x960_dpr2',
        hash: 'bd80807706c9c8154e6051aaea4d3591100acfc4e4417371c20afbd1a8b61f49',
        scene: {
            view: { w: 1440, h: 960 }, dpr: 2, theme: 'dark',
            layers: [
                fieldDotLayer({ mode: 'still', strength: 0.6, planet: homeGeo, quiet: quietZones, phaseS: 0 }),
                planetGlyphLayer({ geometry: homeGeo, intensity: 'quiet', digits: true, digitTimeS: 0, fade: { from: 525, to: 680 } }),
            ],
        },
        time: 0,
    },
    {
        name: 'home_light_1440x960_dpr2',
        hash: '95c26b44a995f48bfb6d1159ff4cd4b6c00658c6f1571282d8dd48cae1a1577f',
        scene: {
            view: { w: 1440, h: 960 }, dpr: 2, theme: 'light',
            layers: [
                fieldDotLayer({ mode: 'still', strength: 0.6, planet: homeGeo, quiet: quietZones, phaseS: 0 }),
                planetGlyphLayer({ geometry: homeGeo, intensity: 'full', digits: true, digitTimeS: 4, fade: { from: 525, to: 680 } }),
            ],
        },
        time: 0,
    },
    {
        name: 'home_animated_field_stirs_ripples',
        hash: '85115b33b77d29f70de7f54c0fde042035a2153778096e98f4e0c8d4cc6aa2cd',
        scene: {
            view: { w: 1440, h: 960 }, dpr: 2, theme: 'dark',
            layers: [
                fieldDotLayer({
                    mode: 'animated', strength: 0.7, planet: homeGeo, quiet: quietZones,
                    phaseS: 0.4, elapsedS: 1.2, stampTimeS: 2.0,
                    stirs: [{ x: 400, y: 300, at: 1.5 }, { x: 420, y: 310, at: 1.8 }],
                    ripples: [{ x: 700, y: 400, at: 1.4 }],
                }),
                planetGlyphLayer({ geometry: homeGeo, intensity: 'calm', digits: true, digitTimeS: 2 }),
            ],
        },
        time: 2.0,
    },
    {
        name: 'phone_dark_390x844_dpr2_soft',
        hash: '547dac8b64934da0dc14fd15d9da03e9e368b26d3165bcf17c066f13cb1a2376',
        scene: {
            view: { w: 390, h: 844 }, dpr: 2, theme: 'dark',
            layers: [planetGlyphLayer({ geometry: phoneGeo, intensity: 'full', digits: true, soft: true })],
        },
        time: 0,
    },
    {
        name: 'phone_light_390x844_dpr2_soft',
        hash: 'a3c6c4f19255c359e79397af18b14dfaf2b919e62fe9f8465e19c3d58709ea26',
        scene: {
            view: { w: 390, h: 844 }, dpr: 2, theme: 'light',
            layers: [planetGlyphLayer({ geometry: phoneGeo, intensity: 'calm', digits: true, soft: true })],
        },
        time: 0,
    },
    {
        name: 'loading_mark_dark_320x320_dpr2_still',
        hash: '12c5676ac69505543ff4dcf6dd1569b4ecbfd80c4d920f8679eb5e29737d4cdf',
        scene: { view: { w: 320, h: 320 }, dpr: 2, theme: 'dark', layers: loadingScene(0, loadingOrigin) },
        time: 0,
    },
    {
        name: 'loading_mark_light_320x320_dpr2_sweep',
        hash: 'e181795c86d6ff6dc6c7ae5cad77c79d1fb2a2d3f81ac08b045b3926dcec09f6',
        scene: { view: { w: 320, h: 320 }, dpr: 2, theme: 'light', layers: loadingScene(0.85, loadingOrigin, 1, 0) },
        time: 0.85,
    },
    {
        name: 'loading_mark_dark_retype',
        hash: 'bb8ca5068a516f7c1ae5862c72fef14ddf13a3be5d5e619c4c50d131103dbdde',
        scene: { view: { w: 320, h: 320 }, dpr: 2, theme: 'dark', layers: loadingScene(2.35, loadingOrigin, 1, 0) },
        time: 2.35,
    },
    {
        name: 'morph_mark_0_5_dark',
        hash: '9d8b656666d2fc1455eea7ae5cd6e2c040382e1bd6f580e22920258928dabbe8',
        scene: {
            view: { w: 400, h: 400 }, dpr: 2, theme: 'dark',
            layers: [planetGlyphLayer({ geometry: { cx: 200, cy: 200, R: 90, rotate: -0.6, halo: { top: 1, right: 1, bottom: 1, left: 1 } }, mark: 0.5, intensity: 'full', digits: true })],
        },
        time: 0,
    },
    {
        name: 'small_planet_in_large_canvas',
        hash: '03b1bcf69bc7e4ea83e5607ca37e0eb024ae0d3e5531308f2db20151bb69da86',
        scene: {
            view: { w: 1440, h: 960 }, dpr: 2, theme: 'dark',
            layers: [planetGlyphLayer({ geometry: { cx: 720, cy: 480, R: 77, rotate: -1.5, halo: { top: 1, right: 1, bottom: 1, left: 1 } }, mark: 1, intensity: 'full', digits: false })],
        },
        time: 0,
    },
];

test('W69 bit-exact pixel/frame SHA-256 parity across 10 reference scenes', () => {
    for (const entry of GOLDEN_SCENES) {
        const frame = glyphFrame(entry.scene, { time: entry.time });
        assert.equal(hashFrame(frame), entry.hash, `bit-exact mismatch on ${entry.name}`);
    }
});

test('W69 cold sprite buffer allocation is bounded by planet active box instead of full viewport grid', () => {
    const small = GOLDEN_SCENES.find((entry) => entry.name === 'small_planet_in_large_canvas');
    const frame = glyphFrame(small.scene, { time: small.time });
    assert.equal(frame.sprites.glyph.length, 840);
    assert.ok(
        frame.sprites.glyph.buffer.byteLength < 25_000,
        `expected bounded sprite buffer (< 25,000 bytes), got ${frame.sprites.glyph.buffer.byteLength}`,
    );
});
