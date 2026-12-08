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
            const source = await runtime.RawImage.fromBlob(new Blob([Uint8Array.from(await readFile(inputPath))]));
            // RGB preprocessing replaces the RawImage pixel buffer. Keep the decoded RGBA buffer.
            const sourceRgba = source.channels === 4 ? source.data : undefined;
            const [cutout] = await segment(source);
            signal.throwIfAborted();
            if (!cutout || cutout.width !== source.width || cutout.height !== source.height || cutout.channels !== 4) {
                throw Object.assign(new Error('The model returned an invalid cutout.'), { code: 'local_inference_failed' });
            }
            let hasForeground = false;
            for (let offset = 3; offset < cutout.data.length; offset += 4) {
                if (sourceRgba) {
                    cutout.data[offset] = Math.round(cutout.data[offset] * sourceRgba[offset] / 255);
                }
                hasForeground ||= cutout.data[offset] > 0;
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
