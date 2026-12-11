import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';

import {
    blendTone,
    createGlyphFrameSampler,
    createLoadingMarkScene,
    loadingMarkApproachAt,
    loadingMarkDecodeS,
    loadingMarkRadius,
} from './glyph-scene.mjs';
import { loadingMarkGreyTone } from './glyph-palette.mjs';

const slowWave = { loopS: (804 / 0.75 + 200) / 1000, crossingS: 0.44 / 0.75 };
const INKS = {
    dark: loadingMarkGreyTone('dark').ink,
    light: loadingMarkGreyTone('light').ink,
};

function hashFrame(frame) {
    const h = crypto.createHash('sha256');
    h.update(Buffer.from(new Uint32Array([
        frame.width, frame.height,
        frame.grid.cell[0], frame.grid.cell[1], frame.grid.cols, frame.grid.rows,
        frame.sprites.glyph.length,
    ]).buffer));
    h.update(Buffer.from(frame.sprites.at.buffer, frame.sprites.at.byteOffset, frame.sprites.at.byteLength));
    h.update(Buffer.from(frame.sprites.glyph.buffer, frame.sprites.glyph.byteOffset, frame.sprites.glyph.byteLength));
    h.update(Buffer.from(frame.sprites.rgba.buffer, frame.sprites.rgba.byteOffset, frame.sprites.rgba.byteLength));
    if (frame.body) {
        h.update('B');
        h.update(Buffer.from(new Uint32Array([frame.body.cols, frame.body.rows]).buffer));
        h.update(Buffer.from(new Float64Array([frame.body.disc.cx, frame.body.disc.cy, frame.body.disc.R]).buffer));
        h.update(Buffer.from(frame.body.rgba.buffer, frame.body.rgba.byteOffset, frame.body.rgba.byteLength));
        if (frame.body.clip) {
            h.update('C');
            h.update(Buffer.from(new Float64Array([
                frame.body.clip.rect.x, frame.body.clip.rect.y,
                frame.body.clip.rect.width, frame.body.clip.rect.height,
            ]).buffer));
        }
    }
    return h.digest('hex');
}

// Reference Björn Ottosson sRGB <-> OKLab blend (exact FO-D45 formula).
function refBlendTone(grey, colour, k) {
    if (!(k > 0)) return [grey[0], grey[1], grey[2]];
    if (k >= 1) return [colour[0], colour[1], colour[2]];
    const toLin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    const toSrgb = (c) => Math.round(255 * Math.min(1, Math.max(0, c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)));
    const lab = (rgb) => {
        const r = toLin(rgb[0]), g = toLin(rgb[1]), b = toLin(rgb[2]);
        const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
        const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
        const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
        return [
            0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
            1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
            0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
        ];
    };
    const [Lg, ag, bg] = lab(grey);
    const [Lc, ac, bc] = lab(colour);
    const kL = 1 - (1 - k) ** 4;
    const L = Lg + (Lc - Lg) * kL;
    const A = ag + (ac - ag) * k;
    const B = bg + (bc - bg) * k;
    const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
    const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
    const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
    return [
        toSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
        toSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
        toSrgb(-0.0041960017 * l - 0.7034186807 * m + 1.707614701 * s),
    ];
}

test('W87 cost contract: colour window skips unlit limb dots and dead outer-limb blends (Math.cbrt < 15,000 vs 25,470)', () => {
    const view = { w: 1440, h: 900 };
    const markBase = Math.min(1440, 900) * 0.2 / 1.05 / 1.1 - 4.3;
    const toO = { cx: 720, cy: 900 * 0.46, R: markBase };
    const scene = createLoadingMarkScene(slowWave, { passAtS: 1.4, decodeS: loadingMarkDecodeS * 1.4 / 0.98 });
    const sample = createGlyphFrameSampler();
    const pose = { turn: 0.3, cells: (_fx, _fy, cl) => { cl.colour = 0.5; cl.presence = 1; cl.wash = 0.5; } };

    let cbrtCount = 0;
    const origCbrt = Math.cbrt;
    Math.cbrt = (x) => { cbrtCount += 1; return origCbrt(x); };
    try {
        const layers = scene(2.11, toO, 0.5, 0, { ink: INKS.light, colour: 0 }, pose, 0);
        const frame = sample({ view, dpr: 2, theme: 'light', layers, cell: [8, 16] }, { time: 2.11 });
        assert.ok(frame.sprites.glyph.length > 4000, 'expected full colour-window frame');
    } finally {
        Math.cbrt = origCbrt;
    }
    assert.ok(
        cbrtCount < 15_000,
        `expected colour-window Math.cbrt < 15,000 after limb skip + lazy blendTone, observed ${cbrtCount}`,
    );
});

test('W87 cost contract: curtain->Home OKLab tonedPalette bloom caches static stop OKLab (0 Math.cbrt on frames 2..15)', () => {
    const scene = createLoadingMarkScene(slowWave);
    const sample = createGlyphFrameSampler();
    const origin = { cx: 720, cy: 450, R: loadingMarkRadius };
    const ink = INKS.light;
    // Warm frame 1 (populates static OKLab stop cache for (light, ink))
    sample({ view: { w: 1440, h: 900 }, dpr: 2, theme: 'light', layers: scene(1.0, origin, 1, 0.25, { ink, colour: 0.05 }, undefined, 1.0), cell: [8, 16] }, { time: 1.0 });

    let cbrtCount = 0;
    const origCbrt = Math.cbrt;
    Math.cbrt = (x) => { cbrtCount += 1; return origCbrt(x); };
    try {
        for (let i = 1; i < 15; i++) {
            const t = 1.0 + i * 0.025;
            sample({
                view: { w: 1440, h: 900 }, dpr: 2, theme: 'light',
                layers: scene(t, origin, 1, 0.25, { ink, colour: 0.05 + i * 0.06 }, undefined, 1.0),
                cell: [8, 16],
            }, { time: t });
        }
    } finally {
        Math.cbrt = origCbrt;
    }
    assert.equal(cbrtCount, 0, `expected 0 Math.cbrt calls across curtain-bloom frames 2..15, observed ${cbrtCount}`);
});

test('W87 cost contract: approach createLoadingMarkScene avoids per-flight Math.hypot spread (0 calls vs 220)', () => {
    const scene = createLoadingMarkScene(slowWave, { passAtS: 1.4, decodeS: loadingMarkDecodeS * 1.4 / 0.98 });
    const fromO = { cx: 720, cy: 450, R: loadingMarkRadius };
    const toO = { cx: 720, cy: 414, R: 151.5 };
    let hypotCount = 0;
    const origHypot = Math.hypot;
    Math.hypot = (...args) => { hypotCount += 1; return origHypot(...args); };
    try {
        for (let i = 1; i <= 10; i++) {
            const t = i * 0.1;
            scene(t, loadingMarkApproachAt(fromO, toO, t / 1.4), 1, 0, { ink: INKS.light, colour: 0 }, undefined, 0);
        }
    } finally {
        Math.hypot = origHypot;
    }
    assert.equal(hypotCount, 0, `expected 0 Math.hypot calls across 10 approach frames, observed ${hypotCount}`);
});

test('W87 cost contract: circular decode sampleFront skips out-of-band cells before Math.hypot (< 260 vs 722)', () => {
    const scene = createLoadingMarkScene(slowWave, { passAtS: 1.4, decodeS: loadingMarkDecodeS * 1.4 / 0.98 });
    const sample = createGlyphFrameSampler();
    const layers = scene(0.4, { cx: 720, cy: 430, R: 120 }, 1, 0, { ink: INKS.light, colour: 0 }, undefined, 0);
    const frontOnly = layers.filter((l) => l.kind === 'front');

    let hypotCount = 0;
    const origHypot = Math.hypot;
    Math.hypot = (...args) => { hypotCount += 1; return origHypot(...args); };
    try {
        sample({ view: { w: 1440, h: 900 }, dpr: 2, theme: 'light', layers: frontOnly, cell: [8, 16] }, { time: 0.4 });
    } finally {
        Math.hypot = origHypot;
    }
    assert.ok(hypotCount < 260, `expected circular decode Math.hypot < 260, observed ${hypotCount}`);
});

test('W87 bit-exact parity: blendTone matches reference OKLab to 0-byte across integer and float sRGB inputs', () => {
    const greys = [[0, 0, 0], [12, 12, 12], [34, 34, 34], [88.4, 87.9, 92.6], [166, 163, 159], [239, 239, 239], [255, 255, 255]];
    const colours = [[255, 238, 150], [254, 150, 52], [204, 64, 88], [124.25, 42.75, 112.5], [30, 86, 196], [8, 30, 110], [255, 204, 104]];
    const out = [0, 0, 0];
    for (const g of greys) {
        for (const c of colours) {
            for (let step = 0; step <= 20; step++) {
                const k = step / 20;
                blendTone(g, c, k, out);
                const expected = refBlendTone(g, c, k);
                assert.deepEqual(out, expected, `mismatch for ${g}->${c} at k=${k}`);
            }
        }
    }
});

const FO_D45_BRAND_GOLDENS = {
    '1440@2:light:gather': '788abebafb17ca57415a703dca7dffb262abf14d8bdcb5b6a3ac8a1edb6c44b9',
    '1440@2:light:pass': '402653107a16af6413000471c8510536488bf2718347bc3611cba73628e9f118',
    '1440@2:light:colour': 'f766c8a0b9680fd5950ad22938504c857b8ce441d5284388745fff730428ecb0',
    '1440@2:light:bloom': '75e45f1e756c17cf080f71ae6e141b84ab07c77166d0a8beb2d18e12e888f487',
    '1440@2:dark:gather': 'b42fcd9c46bcdaf9ccfb4aa0c15a9d6199544e69bb1dd6fd456a1e153e1916af',
    '1440@2:dark:pass': 'ef1a07dd0a5ff1a7477e2f6b9ef15065bc228c16b079fb5a2b89fa0c3c234006',
    '1440@2:dark:colour': '21bb01137f4f70374d7b2dadef2bed41f0cb6095c8a9b3d4fbf21bd86852fc01',
    '1440@2:dark:bloom': '0c39532b1f837bfb907338cd650f4329d7ed4bda2dcb9c77b9777d7e10f04af6',
    '390@2:light:gather': 'dbc8f43e768f5aea9e474640716bd4ce760cc597ab3827d7542a27c5f5a5f0d1',
    '390@2:light:pass': 'a33149ccef64dd015db1e886ca3ff828f4b2e00c112eb2afd7e773b81ee0f1b0',
    '390@2:light:colour': '394746e41e7086df868c20e06472a977ff1ca693760479826a47adaf5c7e49dc',
    '390@2:light:bloom': 'b4156d64d1e25d2ede57b92bdb9263590b85e60630cdbe94f0e14b1f723e634f',
    '390@2:dark:gather': '814cf5924e72873ee46fe422c672e8da9c85554362a4168f9bb217a8b1cd2779',
    '390@2:dark:pass': '54c73c28f2e32a2acfe111f03cd958d3487f4667fb4d1fa4a64ab6116a7ba75b',
    '390@2:dark:colour': '79450506d04ba07c2fdb13af5507f49ddb23f6b435481ac1c8e8616d77f099be',
    '390@2:dark:bloom': '9755cd54c770dd638fd16bee226a919e1621a2822ef373f69de9f45c83ee7b25',
};

test('W87 bit-exact parity: 16 FO-D45 gather/pass/colour/bloom sequences match HEAD SHA-256 bit-for-bit', () => {
    for (const [vpName, view] of [['1440@2', { w: 1440, h: 900 }], ['390@2', { w: 390, h: 844 }]]) {
        const radius = vpName.startsWith('390') ? view.w * 0.26 : Math.min(view.w, view.h) * 0.2;
        const centre = { x: view.w / 2, y: view.h * (vpName.startsWith('390') ? 0.42 : 0.46) };
        const markBase = radius / 1.05 / 1.1 - 4.3;
        const fromO = { cx: view.w / 2, cy: view.h / 2, R: loadingMarkRadius };
        const toO = { cx: centre.x, cy: centre.y, R: markBase };
        for (const theme of ['light', 'dark']) {
            const ink = INKS[theme];
            const tone0 = { ink, colour: 0 };
            const scene = createLoadingMarkScene(slowWave, { passAtS: 1.4, decodeS: loadingMarkDecodeS * 1.4 / 0.98 });
            for (const [phase, times, makeLayers] of [
                ['gather', [0, 0.25, 0.5, 0.85, 1.15, 1.38], (t) => scene(t, loadingMarkApproachAt(fromO, toO, t / 1.4), 1, 0, tone0, undefined, 0)],
                ['pass', [1.4, 1.55, 1.7, 1.85], (t) => scene(t, toO, 1, 0, tone0, undefined, 0)],
                ['colour', [2.0, 2.06, 2.115, 2.18, 2.23], (t) => {
                    const u = Math.max(0, Math.min(1, (t - 1.99) / 0.25));
                    const k = u * u * (3 - 2 * u);
                    const w = 1 - Math.max(0, Math.min(1, (t - 1.89) / 0.33));
                    const turn = (1 - Math.cos(Math.PI * Math.min(1, (t - 1.89) / 0.6))) / 2;
                    return scene(t, toO, 0.5, 0, tone0, { turn, cells: (_fx, _fy, cl) => { cl.colour = k; cl.presence = 1; cl.wash = w; } }, 0);
                }],
                ['bloom', [1.05, 1.15, 1.25, 1.35], (t) => createLoadingMarkScene(slowWave)(t, fromO, 1, 0.25, { ink, colour: (t - 1.0) / 0.45 }, undefined, 1.0)],
            ]) {
                const sample = createGlyphFrameSampler();
                const h = crypto.createHash('sha256');
                for (const t of times) {
                    h.update(hashFrame(sample({ view, dpr: 2, theme, layers: makeLayers(t), cell: [8, 16] }, { time: t })));
                }
                const key = `${vpName}:${theme}:${phase}`;
                assert.equal(h.digest('hex'), FO_D45_BRAND_GOLDENS[key], `bit-exact mismatch on ${key}`);
            }
        }
    }
});
