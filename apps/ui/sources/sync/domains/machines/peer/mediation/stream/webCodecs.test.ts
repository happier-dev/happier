import { describe, expect, it, vi } from 'vitest';

import { createBrowserLiveStreamWebCodecsAdapter } from './webCodecs';

describe('browser WebCodecs stream adapter', () => {
    it('rejects decode before configuration and after close instead of claiming an output', async () => {
        class VideoDecoder {
            configure(): void {}
            decode(): void {}
            close(): void {}
        }
        class EncodedVideoChunk {}
        const adapter = createBrowserLiveStreamWebCodecsAdapter({ scope: { VideoDecoder, EncodedVideoChunk } });
        const chunk = { type: 'keyframe' as const, payload: new Uint8Array([0x65]) };
        await expect(adapter.decode(chunk)).rejects.toThrow('webcodecs_decoder_not_configured');
        await adapter.configure({ description: new Uint8Array([1, 0x64, 0, 0x28]) });
        adapter.close();
        await expect(adapter.decode(chunk)).rejects.toThrow('webcodecs_decoder_not_configured');
    });
    it('keeps the active decoder for identical descriptions and replaces it when the description changes', async () => {
        const configure = vi.fn();
        const close = vi.fn();
        class VideoDecoder {
            configure = configure;
            close = close;
        }
        class EncodedVideoChunk {}
        const adapter = createBrowserLiveStreamWebCodecsAdapter({ scope: { VideoDecoder, EncodedVideoChunk } });
        const description = new Uint8Array([1, 0x64, 0, 0x28]);
        await adapter.configure({ description });
        await adapter.configure({ description: description.slice() });
        expect(configure).toHaveBeenCalledTimes(1);
        expect(close).not.toHaveBeenCalled();

        await adapter.configure({ description: new Uint8Array([1, 0x64, 0, 0x2a]) });
        expect(configure).toHaveBeenCalledTimes(2);
        expect(close).toHaveBeenCalledTimes(1);
    });

    it('resolves decode only after an output frame is delivered', async () => {
        let output: ((frame: { close?: () => void }) => void) | null = null;
        const getOutput = (): (frame: { close?: () => void }) => void => {
            if (!output) throw new Error('expected decoder output callback');
            return output;
        };
        const closeFrame = vi.fn();
        class FakeVideoDecoder {
            constructor(init: { output: (frame: { close?: () => void }) => void }) {
                output = init.output;
            }
            configure(): void {}
            decode(): void {}
            close(): void {}
        }
        class FakeEncodedVideoChunk {
            constructor(_init: unknown) {}
        }

        const adapter = createBrowserLiveStreamWebCodecsAdapter({
            scope: {
                VideoDecoder: FakeVideoDecoder,
                EncodedVideoChunk: FakeEncodedVideoChunk,
            },
        });

        await adapter.configure({ description: new Uint8Array([1, 0x64, 0, 0x28]) });
        let resolved = false;
        const decodePromise = adapter.decode({
            type: 'keyframe',
            payload: new Uint8Array([0x65, 1]),
        }).then(() => {
            resolved = true;
        });

        await Promise.resolve();
        expect(resolved).toBe(false);

        getOutput()({ close: closeFrame });
        await decodePromise;

        expect(resolved).toBe(true);
        expect(closeFrame).toHaveBeenCalledTimes(1);
    });

    it('names the picture size with the first frame and again only when the picture changes shape', async () => {
        type Frame = { displayWidth: number; displayHeight: number };
        let output: (frame: Frame) => void = () => { throw new Error('expected decoder output callback'); };
        class VideoDecoder {
            constructor(init: { output: (frame: Frame) => void }) { output = init.output; }
            configure(): void {}
            decode(): void {}
            close(): void {}
        }
        class EncodedVideoChunk {}
        const sizes: unknown[] = [];
        const adapter = createBrowserLiveStreamWebCodecsAdapter({
            scope: { VideoDecoder, EncodedVideoChunk }, onFrameSize: (size) => sizes.push(size),
        });
        await adapter.configure({ description: new Uint8Array([1, 0x64, 0, 0x28]) });
        output({ displayWidth: 720, displayHeight: 1280 });
        output({ displayWidth: 720, displayHeight: 1280 });
        output({ displayWidth: 1280, displayHeight: 720 });
        expect(sizes).toEqual([{ width: 720, height: 1280 }, { width: 1280, height: 720 }]);
    });

    it('rejects pending decode when the browser decoder reports an async error', async () => {
        let rejectDecode: ((error: unknown) => void) | null = null;
        const getRejectDecode = (): (error: unknown) => void => {
            if (!rejectDecode) throw new Error('expected decoder error callback');
            return rejectDecode;
        };
        class FakeVideoDecoder {
            constructor(init: { error: (error: unknown) => void }) {
                rejectDecode = init.error;
            }
            configure(): void {}
            decode(): void {}
            close(): void {}
        }
        class FakeEncodedVideoChunk {
            constructor(_init: unknown) {}
        }

        const adapter = createBrowserLiveStreamWebCodecsAdapter({
            scope: {
                VideoDecoder: FakeVideoDecoder,
                EncodedVideoChunk: FakeEncodedVideoChunk,
            },
        });

        await adapter.configure({ description: new Uint8Array([1, 0x64, 0, 0x28]) });
        const decodePromise = adapter.decode({
            type: 'keyframe',
            payload: new Uint8Array([0x65, 1]),
        });
        getRejectDecode()(new Error('decoder failed'));

        await expect(decodePromise).rejects.toThrow(/webcodecs_decoder_error/u);
    });
});
