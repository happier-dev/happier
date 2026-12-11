import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createGlyphFrameSampler } from '@happier-dev/brand/glyph-scene';
import { loadingMarkGreyTone } from '@happier-dev/brand/glyph-palette';

import { createOpeningTimeline } from './openingTimeline';

function hashFrame(frame: ReturnType<ReturnType<typeof createGlyphFrameSampler>>) {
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
    }
    return h.digest('hex');
}

const seq = (t0: number, n: number) => Array.from({ length: n }, (_, i) => +(t0 + i / 60).toFixed(6));

const OPENING_GOLDENS: Record<string, string> = {
    '1440@2:light:gather': '4c80ed9a1357',
    '1440@2:light:pass': '83faf5a33ebc',
    '1440@2:light:colour': '1b018c5dbc1b',
    '1440@2:light:fall': 'fe4f105b2e32',
    '1440@2:dark:gather': 'f7d816a11bcd',
    '1440@2:dark:pass': 'b7fe578dadad',
    '1440@2:dark:colour': '57d73275ac4e',
    '1440@2:dark:fall': '3680e950ac79',
    '390@2:light:gather': 'eeecb2ae8d93',
    '390@2:light:pass': 'ff12748394ed',
    '390@2:light:colour': 'aa8e25759a3f',
    '390@2:light:fall': '367cf595e1e5',
    '390@2:dark:gather': 'e12004a04ffc',
    '390@2:dark:pass': 'd3d94a3161c8',
    '390@2:dark:colour': '728bb1073505',
    '390@2:dark:fall': '7c9750762915',
};

describe('W87 FO-D45 openingTimeline cost contracts and bit-exact parity', () => {
    it('hoists constant Math.exp(-6) out of damped() and precomputes static gather flight lengths (0 per-frame Math.hypot in gather & halo)', () => {
        const ink = loadingMarkGreyTone('light').ink;
        const timeline = createOpeningTimeline({ width: 1440, height: 900, theme: 'light', ink });

        let expMinus6Calls = 0;
        const origExp = Math.exp;
        const expSpy = vi.spyOn(Math, 'exp').mockImplementation((x) => {
            if (x === -6) expMinus6Calls += 1;
            return origExp(x);
        });
        const hypotSpy = vi.spyOn(Math, 'hypot');
        try {
            // Gather frame: 0 Math.exp(-6) calls and 0 Math.hypot calls (static gather lengths precomputed).
            timeline(0.7);
            expect(expMinus6Calls).toBe(0);
            expect(hypotSpy).toHaveBeenCalledTimes(0);

            // Pass frame: 0 travel iterations -> 0 Math.exp(-6) and 0 Math.hypot calls.
            hypotSpy.mockClear();
            timeline(1.65);
            expect(expMinus6Calls).toBe(0);
            expect(hypotSpy).toHaveBeenCalledTimes(0);

            // Halo frame (after live travels finish at 3.05s, halo still circling at 3.1s): 0 Math.hypot calls.
            hypotSpy.mockClear();
            timeline(3.1);
            expect(hypotSpy).toHaveBeenCalledTimes(0);
        } finally {
            expSpy.mockRestore();
            hypotSpy.mockRestore();
        }
    });

    it('preserves bit-exact SHA-256 frame parity across all 16 FO-D45 viewport/theme/phase timelines', () => {
        for (const [vpName, width, height] of [['1440@2', 1440, 900], ['390@2', 390, 844]] as const) {
            for (const theme of ['light', 'dark'] as const) {
                const ink = loadingMarkGreyTone(theme).ink;
                const timeline = createOpeningTimeline({ width, height, theme, ink });
                const sample = createGlyphFrameSampler();
                for (const [phase, t0, n] of [
                    ['gather', 0, 84],
                    ['pass', 1.4, 29],
                    ['colour', 1.99, 15],
                    ['fall', 2.24, 45],
                ] as const) {
                    const times = seq(t0, n);
                    const h = crypto.createHash('sha256');
                    for (let i = 0; i < times.length; i++) {
                        const t = times[i]!;
                        const layers = timeline(t);
                        const frame = sample({ view: { w: width, h: height }, dpr: 2, theme, layers, cell: [8, 16] }, { time: t });
                        h.update(hashFrame(frame));
                    }
                    const key = `${vpName}:${theme}:${phase}`;
                    expect(h.digest('hex').slice(0, 12), key).toBe(OPENING_GOLDENS[key]);
                }
            }
        }
    });
});
