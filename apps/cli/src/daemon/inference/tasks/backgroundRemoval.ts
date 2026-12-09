import { readFile } from 'node:fs/promises';

type RawImage = Readonly<{
    data: Uint8Array | Uint8ClampedArray;
    width: number;
    height: number;
    channels: number;
}>;

type Segmenter = ((image: RawImage) => Promise<readonly (RawImage & {
    save(path: string): Promise<unknown>;
})[]>) & { dispose(): Promise<void> };

export type BackgroundRemovalRuntime = Readonly<{
    env: { allowRemoteModels: boolean };
    RawImage: { fromBlob(blob: Blob): Promise<RawImage> };
    pipeline(task: 'background-removal', packDir: string, options: {
        device: 'cpu';
        dtype: 'fp16';
        local_files_only: true;
        session_options: {
            intraOpNumThreads: number;
            interOpNumThreads: number;
            enableCpuMemArena: boolean;
            enableMemPattern: boolean;
        };
    }): Promise<Segmenter>;
}>;

function toBlobBytes(buffer: Buffer): Uint8Array<ArrayBuffer> {
    if (buffer.buffer instanceof ArrayBuffer) {
        return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    }
    return Uint8Array.from(buffer);
}

export async function createBackgroundRemovalModel(runtime: BackgroundRemovalRuntime, packDir: string) {
    // This runtime module lives in the dedicated vision worker.
    runtime.env.allowRemoteModels = false;
    const segment = await runtime.pipeline('background-removal', packDir, {
        device: 'cpu',
        dtype: 'fp16',
        local_files_only: true,
        session_options: {
            intraOpNumThreads: 4,
            interOpNumThreads: 1,
            enableCpuMemArena: false,
            enableMemPattern: false,
        },
    });
    return {
        async run(inputPath: string, outputPath: string, signal: AbortSignal): Promise<void> {
            signal.throwIfAborted();
            const inputBytes = await readFile(inputPath);
            const source = await runtime.RawImage.fromBlob(new Blob([toBlobBytes(inputBytes)]));
            // RGB preprocessing replaces the RawImage pixel buffer. Keep the decoded RGBA buffer.
            const sourceRgba = source.channels === 4 ? source.data : undefined;
            const [cutout] = await segment(source);
            signal.throwIfAborted();
            if (!cutout || cutout.width !== source.width || cutout.height !== source.height || cutout.channels !== 4) {
                throw Object.assign(new Error('The model returned an invalid cutout.'), { code: 'local_inference_failed' });
            }
            const cutoutData = cutout.data;
            const len = cutoutData.length;
            let hasForeground = false;
            if (sourceRgba) {
                for (let offset = 3; offset < len; offset += 4) {
                    const cutAlpha = cutoutData[offset]!;
                    if (cutAlpha === 0) continue;
                    const srcAlpha = sourceRgba[offset]!;
                    if (srcAlpha === 255) {
                        hasForeground = true;
                        continue;
                    }
                    const blended = srcAlpha === 0 ? 0 : Math.round((cutAlpha * srcAlpha) / 255);
                    cutoutData[offset] = blended;
                    if (blended > 0) hasForeground = true;
                }
            } else {
                for (let offset = 3; offset < len; offset += 4) {
                    if (cutoutData[offset]! > 0) {
                        hasForeground = true;
                        break;
                    }
                }
            }
            if (!hasForeground) {
                throw Object.assign(new Error('The model found no visible foreground.'), { code: 'local_inference_failed' });
            }
            // Transformers.js RawImage.save uses the component's Sharp encoder.
            await cutout.save(outputPath);
        },
        release: () => segment.dispose(),
    };
}
