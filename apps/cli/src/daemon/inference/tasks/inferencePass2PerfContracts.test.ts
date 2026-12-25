import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { BIREFNET_LITE_MODEL_PACK_ID, getModelPackCatalogEntry, isPublishedModelPackCatalogEntry } from '@happier-dev/protocol';
import { describe, expect, it, vi } from 'vitest';

import { createBackgroundRemovalModel } from './backgroundRemoval';
import { createBackgroundRemovalRuntime } from './backgroundRemovalRuntime';
import { tensorToVectors } from '../../memory/deepIndex/embeddings/tensorToVectors';

vi.mock('@/packagedRuntime/installables/optionalRuntimes', () => ({
    resolveInstalledOptionalRuntime: vi.fn(async () => '/mock/transformers.mjs'),
}));

const mockLoadTransformersRuntime = vi.fn();
vi.mock('./loadTransformersRuntime', () => ({
    loadTransformersRuntime: (...args: unknown[]) => mockLoadTransformersRuntime(...args),
}));

describe('W28-F Local Inference & Vision Pass 2 cost contracts', () => {
    it('backgroundRemoval skips Uint8Array.from byte copy and early-exits RGB foreground scan', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-bg-perf-'));
        const inputPath = join(dir, 'input.jpg');
        const outputPath = join(dir, 'output.png');
        await writeFile(inputPath, Buffer.alloc(4096, 7));

        const width = 256;
        const height = 256;
        const pixelCount = width * height;
        const rawCutout = new Uint8ClampedArray(pixelCount * 4);
        rawCutout[3] = 255; // First pixel already has visible foreground.

        let alphaReads = 0;
        const trackedCutout = new Proxy(rawCutout, {
            get(target, prop) {
                if (typeof prop === 'string' && /^\d+$/u.test(prop)) alphaReads++;
                return Reflect.get(target, prop, target);
            },
        });

        const uint8FromSpy = vi.spyOn(Uint8Array, 'from');
        const save = vi.fn(async () => {});
        const model = await createBackgroundRemovalModel({
            env: { allowRemoteModels: true },
            RawImage: {
                fromBlob: async () => ({
                    data: new Uint8ClampedArray(pixelCount * 3),
                    width,
                    height,
                    channels: 3,
                }),
            },
            pipeline: async () => Object.assign(
                async () => ({ data: trackedCutout, width, height, channels: 4, save }),
                { dispose: async () => {} },
            ),
        }, dir);

        try {
            await model.run(inputPath, outputPath, new AbortController().signal);
            expect(uint8FromSpy).toHaveBeenCalledTimes(0);
            // Early-exit on pixel 0 instead of scanning all 65,536 pixels.
            expect(alphaReads).toBeLessThanOrEqual(4);
            expect(save).toHaveBeenCalledWith(outputPath);
        } finally {
            uint8FromSpy.mockRestore();
            await model.release();
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('backgroundRemoval skips Math.round on opaque/transparent RGBA pixels while matching exact compositing parity', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-bg-rgba-'));
        const inputPath = join(dir, 'input.png');
        const outputPath = join(dir, 'output.png');
        await writeFile(inputPath, Buffer.from([137, 80, 78, 71]));

        const width = 64;
        const height = 64;
        const pixelCount = width * height;
        const sourceRgba = new Uint8ClampedArray(pixelCount * 4);
        const cutoutData = new Uint8ClampedArray(pixelCount * 4);
        for (let i = 0; i < pixelCount; i++) {
            sourceRgba[i * 4 + 3] = 255; // Opaque source
            cutoutData[i * 4 + 3] = i % 2 === 0 ? 0 : 255; // Background or foreground
        }
        // Put 2 semi-transparent pixels to verify exact compositing parity.
        sourceRgba[4 * 4 + 3] = 128;
        cutoutData[4 * 4 + 3] = 128;
        sourceRgba[5 * 4 + 3] = 200;
        cutoutData[5 * 4 + 3] = 100;

        const roundSpy = vi.spyOn(Math, 'round');
        const save = vi.fn(async () => {});
        const model = await createBackgroundRemovalModel({
            env: { allowRemoteModels: true },
            RawImage: {
                fromBlob: async () => ({
                    data: sourceRgba,
                    width,
                    height,
                    channels: 4,
                }),
            },
            pipeline: async () => Object.assign(
                async () => ({ data: cutoutData, width, height, channels: 4, save }),
                { dispose: async () => {} },
            ),
        }, dir);

        try {
            await model.run(inputPath, outputPath, new AbortController().signal);
            // Only the 2 semi-transparent pixels need rounding (vs 4,096).
            expect(roundSpy.mock.calls.length).toBeLessThanOrEqual(2);
            expect(cutoutData[4 * 4 + 3]).toBe(Math.round((128 * 128) / 255));
            expect(cutoutData[5 * 4 + 3]).toBe(Math.round((100 * 200) / 255));
            expect(cutoutData[0 * 4 + 3]).toBe(0);
            expect(cutoutData[1 * 4 + 3]).toBe(255);
        } finally {
            roundSpy.mockRestore();
            await model.release();
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('createBackgroundRemovalRuntime deduplicates concurrent warmModel calls and disposes on mid-warm abort', async () => {
        let resolvePipeline!: () => void;
        const dispose = vi.fn(async () => {});
        const pipeline = vi.fn(async () => {
            await new Promise<void>((resolve) => { resolvePipeline = resolve; });
            return Object.assign(async () => [], { dispose });
        });
        mockLoadTransformersRuntime.mockResolvedValue({
            env: { allowRemoteModels: true },
            RawImage: { fromBlob: async () => ({ data: new Uint8Array(), width: 1, height: 1, channels: 4 }) },
            pipeline,
        });

        const runtime = createBackgroundRemovalRuntime();
        if (!runtime.warmModel || !runtime.releaseModel) throw new Error('Expected model lifecycle hooks');
        const pack = getModelPackCatalogEntry(BIREFNET_LITE_MODEL_PACK_ID);
        if (!pack || !isPublishedModelPackCatalogEntry(pack)) throw new Error('Expected a published background removal pack');
        const modelInput = { packId: pack.packId, packDir: '/pack',
            manifest: { packId: pack.packId, kind: pack.kind, model: 'birefnet-lite', version: '1', files: [] } };
        const first = runtime.warmModel(modelInput);
        const second = runtime.warmModel(modelInput);

        await vi.waitFor(() => expect(pipeline).toHaveBeenCalledTimes(1));
        resolvePipeline();
        await Promise.all([first, second]);

        // Only one ONNX session loaded for two concurrent warmModel calls.
        expect(pipeline).toHaveBeenCalledTimes(1);
        expect(dispose).toHaveBeenCalledTimes(0);

        await runtime.releaseModel(modelInput);
        expect(dispose).toHaveBeenCalledTimes(1);

        // Mid-warm abort disposes the freshly loaded ONNX session instead of leaking it in resident memory.
        const controller = new AbortController();
        let resolveAbortPipeline!: () => void;
        const abortDispose = vi.fn(async () => {});
        pipeline.mockImplementationOnce(async () => {
            await new Promise<void>((resolve) => { resolveAbortPipeline = resolve; });
            return Object.assign(async () => [], { dispose: abortDispose });
        });
        const abortedWarm = runtime.warmModel({ ...modelInput, signal: controller.signal });
        await vi.waitFor(() => expect(pipeline).toHaveBeenCalledTimes(2));
        controller.abort();
        resolveAbortPipeline();
        await expect(abortedWarm).rejects.toThrow();
        await vi.waitFor(() => expect(abortDispose).toHaveBeenCalledTimes(1));
    });

    it('tensorToVectors reads Float32Array tensors directly without calling tolist()', async () => {
        const batch = 64;
        const width = 384;
        const flat = new Float32Array(batch * width);
        for (let i = 0; i < flat.length; i++) flat[i] = (i % 97) / 97;
        flat[5] = Number.NaN;

        const tolist = vi.fn(() => {
            const rows: number[][] = [];
            for (let b = 0; b < batch; b++) {
                rows.push(Array.from(flat.subarray(b * width, (b + 1) * width)));
            }
            return rows;
        });

        const vectors = await tensorToVectors({ data: flat, dims: [batch, width], tolist }, batch);
        expect(tolist).toHaveBeenCalledTimes(0);
        expect(vectors).toHaveLength(batch);
        expect(vectors[0]).toBeInstanceOf(Float32Array);
        expect(vectors[0]!.length).toBe(width);
        expect(vectors[0]![0]).toBeCloseTo(0);
        expect(vectors[0]![1]).toBeCloseTo(1 / 97);
        expect(vectors[0]![5]).toBe(0);

        // Real fallback control: plain JS array + bound tolist() still works.
        const fallback = await tensorToVectors({
            data: [0.5, 0.25],
            dims: [1, 2],
            tolist() { return [this.data]; },
        }, 1);
        expect(fallback).toEqual([new Float32Array([0.5, 0.25])]);
    });
});
