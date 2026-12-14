import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { botFaceHeroPose } from './botFaceGeometry';
import { botFaceMotionChannels } from './botFaceMotionTokens';
import { drawBotFaceRaster, type BotFaceRasterInput } from './botFaceRaster';

const CUSTOM_SHAPE = {
    v: 1 as const,
    fill: ['M5 5 L85 5 L85 85 L5 85 Z'],
    mouth: [45, 48, 0.8] as [number, number, number],
    origin: 'custom' as const,
};

type ParityCase = Readonly<{
    name: string;
    input: BotFaceRasterInput;
    expectedSha256: string;
}>;

// Golden RGBA SHA-256 digests captured verbatim from pristine HEAD botFaceRaster.ts (0/255 channel delta).
const PARITY_CASES: readonly ParityCase[] = [
    // Solid: list / hero / moment / done-spin (wall + back face) / light & dark / monochrome / custom shape
    {
        name: 'solid/list/24/light/quiet',
        input: { style: 'solid', identity: { body: 'bag', colour: 'orchid', seed: 1 }, size: 24, dpr: 2, theme: 'light', mood: 'quiet' },
        expectedSha256: '54a6156bb334b45ed86507c11ac51cf70f1b9fdb466e7a1333a3db62720cf28f',
    },
    {
        name: 'solid/list/32/dark/working+mutter1',
        input: { style: 'solid', identity: { body: 'crab', colour: 'indigo', seed: 7 }, size: 32, dpr: 2, theme: 'dark', mood: 'working', mutter: 1 },
        expectedSha256: '89be22e7b4b17386f1bebda79f1394da334c8228054e0606f7b6099caee9f28e',
    },
    {
        name: 'solid/list/18/light/needsYou',
        input: { style: 'solid', identity: { body: 'squid', colour: 'daybreak', seed: 3 }, size: 18, dpr: 2, theme: 'light', mood: 'needsYou' },
        expectedSha256: '5c7de5cc980d9126da23561ece77065e139a7a67408f59bab369b67982d49968',
    },
    {
        name: 'solid/moment/24/dark/hop+turn',
        input: {
            style: 'solid',
            identity: { body: 'ghost', colour: 'orchid', seed: 5 },
            size: 24,
            dpr: 2,
            theme: 'dark',
            mood: 'working',
            moment: {
                channels: botFaceMotionChannels('working', 230),
                from: 'quiet',
                to: 'working',
                u: 0.6,
                pad: 6,
                turn: { yaw: 0.12, pitch: -0.05, roll: 0.04 },
            },
        },
        expectedSha256: 'ddfd5a315e3d153cccd9d228821d445ea7acb3e9f6c91e15898ee207995a65dc',
    },
    {
        name: 'solid/hero/128/light/rest-quiet',
        input: {
            style: 'solid',
            identity: { body: 'bag', colour: 'orchid', seed: 1 },
            size: 128,
            dpr: 2,
            theme: 'light',
            mood: 'quiet',
            hero: { pose: botFaceHeroPose('quiet', 0, 1, true), t: 0, rest: true },
        },
        expectedSha256: 'a50178a2a79aa20fd1cc9a585de8577408c3b0737fc4db233619fc09daf7c437',
    },
    {
        name: 'solid/hero/96/dark/done-spin-wall',
        input: {
            style: 'solid',
            identity: { body: 'crab', colour: 'indigo', seed: 2 },
            size: 96,
            dpr: 2,
            theme: 'dark',
            mood: 'done',
            hero: { pose: botFaceHeroPose('done', 360, 2, false), t: 360, rest: false },
        },
        expectedSha256: '8c235685dc24fc126bc1314aabf162f6b5c662543dcd5f0d3a561e916720a262',
    },
    {
        name: 'solid/hero/96/light/done-spin-back',
        input: {
            style: 'solid',
            identity: { body: 'crab', colour: 'indigo', seed: 2 },
            size: 96,
            dpr: 2,
            theme: 'light',
            mood: 'done',
            hero: { pose: botFaceHeroPose('done', 520, 2, false), t: 520, rest: false },
        },
        expectedSha256: '2418dc89f5bdab88a67576f05344b3269e9035a0cfe09d162d98f5168ef6b04a',
    },
    {
        name: 'solid/list/24/dark/failed+monochrome',
        input: { style: 'solid', identity: { body: 'bag', colour: 'ink', seed: 9 }, size: 24, dpr: 2, theme: 'dark', mood: 'failed', monochrome: true },
        expectedSha256: '8ecf60095860aaf3f9cd6d1b65aa31cbd477d5b582e1a46f43e2da55f8284c4d',
    },
    {
        name: 'solid/list/24/light/custom-shape',
        input: { style: 'solid', identity: { body: 'crab', colour: 'orchid', seed: 4, shape: CUSTOM_SHAPE }, size: 24, dpr: 2, theme: 'light', mood: 'quiet' },
        expectedSha256: '9886cc601dc8e6df79066f1f235197b533e4b5b2770268f65c13abfa3fefc6c2',
    },

    // Dither: list (normal, dots+mutter, ink light) / moment / hero (rest + done-spin)
    {
        name: 'dither/list/24/light/ink-quiet',
        input: { style: 'dither', identity: { body: 'bag', colour: 'ink', seed: 1 }, size: 24, dpr: 2, theme: 'light', mood: 'quiet' },
        expectedSha256: '7dbeedc01e99502bb6e3ace99ce44fb7e83a72ee6a71f4f6cca410508765256a',
    },
    {
        name: 'dither/list/32/dark/working+mutter2',
        input: { style: 'dither', identity: { body: 'squid', colour: 'indigo', seed: 11 }, size: 32, dpr: 2, theme: 'dark', mood: 'working', mutter: 2 },
        expectedSha256: 'd27cff889f8073f0645fd0bda0903cec592edf3cee1d441a28b6f735fd799d31',
    },
    {
        name: 'dither/list/18/light/needsYou',
        input: { style: 'dither', identity: { body: 'crab', colour: 'daybreak', seed: 6 }, size: 18, dpr: 2, theme: 'light', mood: 'needsYou' },
        expectedSha256: 'cb261f28caa188b9cf8f907269fd2f1948ab115b2270d73ad49c7a75024517d6',
    },
    {
        name: 'dither/moment/24/light/hop',
        input: {
            style: 'dither',
            identity: { body: 'bag', colour: 'orchid', seed: 1 },
            size: 24,
            dpr: 2,
            theme: 'light',
            mood: 'working',
            moment: { channels: botFaceMotionChannels('working', 230), from: 'quiet', to: 'working', u: 0.4, pad: 6 },
        },
        expectedSha256: '51aa1fae94edb973f47f17da0aac5c9df025f50e35239888fc9012ed7d7d20f2',
    },
    {
        name: 'dither/hero/128/dark/working',
        input: {
            style: 'dither',
            identity: { body: 'bag', colour: 'orchid', seed: 1 },
            size: 128,
            dpr: 2,
            theme: 'dark',
            mood: 'working',
            hero: { pose: botFaceHeroPose('working', 420, 1, false), t: 420, rest: false },
        },
        expectedSha256: '3bac382fe7f4626cb7b0ded99bbbdeb914730166c0985b5e739c27d6ad80770e',
    },
    {
        name: 'dither/hero/96/light/done-spin-wall',
        input: {
            style: 'dither',
            identity: { body: 'ghost', colour: 'indigo', seed: 3 },
            size: 96,
            dpr: 2,
            theme: 'light',
            mood: 'done',
            hero: { pose: botFaceHeroPose('done', 360, 3, false), t: 360, rest: false },
        },
        expectedSha256: 'a844d7725fddd31839737261cc5ee1b7c820ceea28c5da7080d2585265dce033',
    },
    {
        name: 'dither/hero/96/dark/done-spin-back',
        input: {
            style: 'dither',
            identity: { body: 'ghost', colour: 'indigo', seed: 3 },
            size: 96,
            dpr: 2,
            theme: 'dark',
            mood: 'done',
            hero: { pose: botFaceHeroPose('done', 520, 3, false), t: 520, rest: false },
        },
        expectedSha256: '1dabef5e4685be693a4f58375f9a670f550e01db321ea3db47aa694e3b790334',
    },

    // Pixel: micro (18/24) + 12-grid (32) + look (-1/0/1) + hero done sparks + custom shape
    {
        name: 'pixel/list/24/light/look-right',
        input: { style: 'pixel', identity: { body: 'bag', colour: 'orchid', seed: 1 }, size: 24, dpr: 2, theme: 'light', mood: 'quiet', look: 1 },
        expectedSha256: '422e2eebd6b8de01e4c1f4d430fb8762f0df02ea764f7fc05fc276cf184700ac',
    },
    {
        name: 'pixel/list/32/dark/look-left+working',
        input: { style: 'pixel', identity: { body: 'crab', colour: 'indigo', seed: 2 }, size: 32, dpr: 2, theme: 'dark', mood: 'working', mutter: 0, look: -1 },
        expectedSha256: '148a9481e0c53a0fa1508d42495a05a1cc4c77baeca14afd7bd45664d2b2b25e',
    },
    {
        name: 'pixel/hero/96/light/done-sparks',
        input: {
            style: 'pixel',
            identity: { body: 'squid', colour: 'daybreak', seed: 4 },
            size: 96,
            dpr: 2,
            theme: 'light',
            mood: 'done',
            hero: { pose: botFaceHeroPose('done', 250, 4, false), t: 250, rest: false },
        },
        expectedSha256: '298eb4313d5e0021a7375be06bf6885669b20e1f099e759d04f76e98e9617ff3',
    },
    {
        name: 'pixel/hero/96/dark/needsYou-hop',
        input: {
            style: 'pixel',
            identity: { body: 'ghost', colour: 'orchid', seed: 5 },
            size: 96,
            dpr: 2,
            theme: 'dark',
            mood: 'needsYou',
            hero: { pose: botFaceHeroPose('needsYou', 220, 5, false), t: 220, rest: false },
        },
        expectedSha256: 'ba3d4ddfe060782b721045a912821ec9e848c00afbfa55755074836dd19e63c0',
    },
    {
        name: 'pixel/list/24/dark/custom-shape+mono',
        input: { style: 'pixel', identity: { body: 'bag', colour: 'orchid', seed: 1, shape: CUSTOM_SHAPE }, size: 24, dpr: 2, theme: 'dark', mood: 'quiet', monochrome: true },
        expectedSha256: '8516e74d22b9cbae568156dd4012af4389c1afde0d882bb85b023727a0572a97',
    },
];

function digestRgba(data: Uint8ClampedArray): string {
    return createHash('sha256').update(data).digest('hex');
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('W100C-2 botFaceRaster zero-allocation shading & exact pixel parity', () => {
    it('preserves exact byte-for-byte RGBA parity and determinism across solid, dither, and pixel matrices', () => {
        for (const testCase of PARITY_CASES) {
            const first = drawBotFaceRaster(testCase.input);
            const second = drawBotFaceRaster(testCase.input);
            expect(first.width, `${testCase.name} width`).toBeGreaterThan(0);
            expect(first.height, `${testCase.name} height`).toBeGreaterThan(0);
            expect(first.data.length, `${testCase.name} RGBA length`).toBe(first.width * first.height * 4);
            expect(Buffer.compare(Buffer.from(first.data), Buffer.from(second.data)), `${testCase.name} determinism`).toBe(0);
            expect(digestRgba(first.data), `${testCase.name} golden sha256 (0/255 channel delta)`).toBe(testCase.expectedSha256);
        }
    });

    it('eliminates per-pixel/per-cell Array.prototype.map, Array.prototype.forEach, and regex allocations in drawBotFaceRaster', () => {
        const hotInputs: ReadonlyArray<Readonly<{ label: string; input: BotFaceRasterInput }>> = [
            {
                label: 'solid-list-32@2x',
                input: { style: 'solid', identity: { body: 'bag', colour: 'orchid', seed: 1 }, size: 32, dpr: 2, theme: 'light', mood: 'quiet' },
            },
            {
                label: 'solid-hero-128@2x',
                input: {
                    style: 'solid',
                    identity: { body: 'bag', colour: 'orchid', seed: 1 },
                    size: 128,
                    dpr: 2,
                    theme: 'dark',
                    mood: 'quiet',
                    hero: { pose: botFaceHeroPose('quiet', 0, 1, true), t: 0, rest: true },
                },
            },
            {
                label: 'solid-hero-done-spin',
                input: {
                    style: 'solid',
                    identity: { body: 'crab', colour: 'indigo', seed: 2 },
                    size: 96,
                    dpr: 2,
                    theme: 'dark',
                    mood: 'done',
                    hero: { pose: botFaceHeroPose('done', 360, 2, false), t: 360, rest: false },
                },
            },
            {
                label: 'solid-moment-24@2x',
                input: {
                    style: 'solid',
                    identity: { body: 'ghost', colour: 'orchid', seed: 5 },
                    size: 24,
                    dpr: 2,
                    theme: 'dark',
                    mood: 'working',
                    moment: { channels: botFaceMotionChannels('working', 230), from: 'quiet', to: 'working', u: 0.6, pad: 6 },
                },
            },
            {
                label: 'dither-hero-128@2x',
                input: {
                    style: 'dither',
                    identity: { body: 'bag', colour: 'orchid', seed: 1 },
                    size: 128,
                    dpr: 2,
                    theme: 'dark',
                    mood: 'working',
                    hero: { pose: botFaceHeroPose('working', 420, 1, false), t: 420, rest: false },
                },
            },
            {
                label: 'dither-list-32@2x-dots',
                input: { style: 'dither', identity: { body: 'squid', colour: 'indigo', seed: 11 }, size: 32, dpr: 2, theme: 'dark', mood: 'working' },
            },
            {
                label: 'dither-moment-24@2x',
                input: {
                    style: 'dither',
                    identity: { body: 'bag', colour: 'orchid', seed: 1 },
                    size: 24,
                    dpr: 2,
                    theme: 'light',
                    mood: 'working',
                    moment: { channels: botFaceMotionChannels('working', 230), from: 'quiet', to: 'working', u: 0.4, pad: 6 },
                },
            },
            {
                label: 'pixel-list-24@2x-look',
                input: { style: 'pixel', identity: { body: 'bag', colour: 'orchid', seed: 1 }, size: 24, dpr: 2, theme: 'light', mood: 'quiet', look: 1 },
            },
            {
                label: 'pixel-hero-96@2x-done',
                input: {
                    style: 'pixel',
                    identity: { body: 'squid', colour: 'daybreak', seed: 4 },
                    size: 96,
                    dpr: 2,
                    theme: 'light',
                    mood: 'done',
                    hero: { pose: botFaceHeroPose('done', 250, 4, false), t: 250, rest: false },
                },
            },
        ];

        // Warm geometry WeakMap caches before measuring per-render shading allocations.
        for (const item of hotInputs) {
            drawBotFaceRaster(item.input);
        }

        const origMap = Array.prototype.map;
        const origForEach = Array.prototype.forEach;
        const origReplace = String.prototype.replace;
        let mapCalls = 0;
        let forEachCalls = 0;
        let replaceCalls = 0;

        vi.spyOn(Array.prototype, 'map').mockImplementation(function (this: unknown[], ...args: Parameters<typeof origMap>) {
            mapCalls++;
            return origMap.apply(this, args);
        });
        vi.spyOn(Array.prototype, 'forEach').mockImplementation(function (this: unknown[], ...args: Parameters<typeof origForEach>) {
            forEachCalls++;
            return origForEach.apply(this, args);
        });
        vi.spyOn(String.prototype, 'replace').mockImplementation(function (this: string, ...args: Parameters<typeof origReplace>) {
            replaceCalls++;
            return origReplace.apply(this, args);
        });

        const perCaseCounts: Record<string, { map: number; forEach: number; replace: number }> = {};
        for (const item of hotInputs) {
            const m0 = mapCalls, f0 = forEachCalls, r0 = replaceCalls;
            const img = drawBotFaceRaster(item.input);
            expect(img.data.length).toBeGreaterThan(0);
            perCaseCounts[item.label] = {
                map: mapCalls - m0,
                forEach: forEachCalls - f0,
                replace: replaceCalls - r0,
            };
        }

        vi.restoreAllMocks();

        // Measure steady-state render latency & heap delta across 30 iterations per core workload (without spies).
        const benchCases: ReadonlyArray<Readonly<{ label: string; input: BotFaceRasterInput; iters: number }>> = [
            { label: 'solid-hero-128@2x', input: hotInputs[1].input, iters: 30 },
            { label: 'solid-list-32@2x', input: hotInputs[0].input, iters: 30 },
            { label: 'solid-done-spin', input: hotInputs[2].input, iters: 30 },
            { label: 'dither-hero-128@2x', input: hotInputs[4].input, iters: 30 },
            { label: 'dither-list-32@2x', input: hotInputs[5].input, iters: 30 },
            { label: 'pixel-list-24@2x', input: hotInputs[7].input, iters: 30 },
        ];
        const benchResults: Record<string, { msPerRender: number; totalMs: number; heapDeltaBytes: number; outputBytes: number }> = {};
        for (const b of benchCases) {
            // Short warmup for JIT
            for (let i = 0; i < 3; i++) drawBotFaceRaster(b.input);
            const heapBefore = process.memoryUsage().heapUsed;
            const t0 = performance.now();
            let lastBytes = 0;
            for (let i = 0; i < b.iters; i++) {
                lastBytes = drawBotFaceRaster(b.input).data.byteLength;
            }
            const totalMs = performance.now() - t0;
            const heapAfter = process.memoryUsage().heapUsed;
            benchResults[b.label] = {
                msPerRender: Number((totalMs / b.iters).toFixed(3)),
                totalMs: Number(totalMs.toFixed(2)),
                heapDeltaBytes: heapAfter - heapBefore,
                outputBytes: lastBytes,
            };
        }

        console.info('[W100C-2] alloc-spy:', JSON.stringify({ total: { mapCalls, forEachCalls, replaceCalls }, perCase: perCaseCounts }));
        console.info('[W100C-2] bench:', JSON.stringify(benchResults));

        expect(mapCalls, 'zero Array.prototype.map calls inside drawBotFaceRaster hot loops').toBe(0);
        expect(forEachCalls, 'zero Array.prototype.forEach calls inside drawBotFaceRaster hot loops').toBe(0);
        expect(replaceCalls, 'zero String.prototype.replace calls inside pixel look hot loops').toBe(0);
    });
});
