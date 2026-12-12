import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { createBackgroundRemovalModel } from './backgroundRemoval';

describe('background removal task', () => {
    it.each([
        { source: [0, 128, 255], mask: [255, 128, 255], expected: [0, 64, 255] },
        { source: [255, 255, 255], mask: [0, 0, 0], expected: null },
        { source: [0, 255, 0], mask: [255, 0, 255], expected: null },
    ])('encodes a single Transformers cutout and refuses empty foreground ($mask)', async ({ source, mask, expected }) => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-cutout-'));
        const rgba = (alpha: number[]) => Uint8Array.from(alpha.flatMap(value => [200, 150, 100, value]));
        const png = (bytes: Uint8Array) => sharp(bytes, { raw: { width: 3, height: 1, channels: 4 } }).png();
        const input = join(directory, 'input.png');
        const output = join(directory, 'output.png');
        await png(rgba(source)).toFile(input);
        // The native pipeline converts its input to RGB during preprocessing.
        const segment = Object.assign(async (image: { channels: number; data: Uint8Array | Uint8ClampedArray }) => {
            image.channels = 3;
            image.data = new Uint8ClampedArray(9);
            const data = rgba(mask);
            return { data, channels: 4, width: 3, height: 1, save: (path: string) => png(data).toFile(path) };
        }, { dispose: async () => {} });
        const model = await createBackgroundRemovalModel({
            env: { allowRemoteModels: true },
            pipeline: async () => segment,
            RawImage: { fromBlob: async (blob: Blob) => {
                const { data, info } = await sharp(Buffer.from(await blob.arrayBuffer())).raw().toBuffer({ resolveWithObject: true });
                return { data, channels: info.channels, width: info.width, height: info.height };
            } },
        }, directory);
        try {
            if (expected) {
                await model.run(input, output, new AbortController().signal);
                const bytes = await sharp(await readFile(output)).raw().toBuffer();
                expect([...bytes]).toEqual([...rgba(expected)]);
            } else {
                await expect(model.run(input, output, new AbortController().signal)).rejects.toMatchObject({
                    code: 'local_inference_failed',
                });
                await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' });
            }
        } finally {
            await model.release();
            await rm(directory, { recursive: true, force: true });
        }
    });
});
