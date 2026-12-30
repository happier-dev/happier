import { buildMachineLiveStreamAvcCodecStringV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/codecsV1';
import type { SimulatorOrientationV1 } from '@happier-dev/protocol/devices/simulator/inputV1';

export type LiveStreamWebCodecsUnsupportedReasonCode =
    | 'webcodecs_unavailable'
    | 'webcodecs_decoder_unavailable'
    | 'webcodecs_chunk_unavailable';

export type LiveStreamWebCodecsSupport =
    | Readonly<{ ok: true }>
    | Readonly<{ ok: false; reasonCode: LiveStreamWebCodecsUnsupportedReasonCode }>;

export type LiveStreamWebCodecsReconfiguration = Readonly<{
    width?: number;
    height?: number;
    orientation?: SimulatorOrientationV1;
}>;

export type LiveStreamWebCodecsAdapter = Readonly<{
    isSupported: () => LiveStreamWebCodecsSupport;
    configure: (input: Readonly<{ description: Uint8Array }>) => Promise<LiveStreamWebCodecsReconfiguration>;
    decode: (input: Readonly<{
        type: 'keyframe' | 'delta';
        payload: Uint8Array;
        timestampUs?: number;
        /** `false`: skipped, the browser takes deltas only after a key frame. */
    }>) => Promise<void | false>;
    close: () => void;
}>;

type BrowserVideoFrame = Readonly<{
    codedWidth?: number;
    codedHeight?: number;
    displayWidth?: number;
    displayHeight?: number;
    close?: () => void;
}>;

type BrowserVideoDecoder = Readonly<{
    configure: (config: Readonly<{ codec: string; description?: Uint8Array }>) => void;
    decode: (chunk: unknown) => void;
    close: () => void;
}>;

type BrowserVideoDecoderConstructor = new (init: Readonly<{
    output: (frame: BrowserVideoFrame) => void;
    error: (error: unknown) => void;
}>) => BrowserVideoDecoder;

type BrowserEncodedVideoChunkConstructor = new (init: Readonly<{
    type: 'key' | 'delta';
    timestamp: number;
    data: Uint8Array;
}>) => unknown;

type BrowserWebCodecsScope = Readonly<{
    VideoDecoder?: unknown;
    EncodedVideoChunk?: unknown;
}>;

type BrowserCanvasSurface = {
    width?: number;
    height?: number;
    getContext?: (contextId: '2d') => CanvasRenderingContext2D | null;
};

type PendingDecode = {
    resolve: (skipped?: false) => void;
    reject: (error: Error) => void;
};

function getWebCodecsScope(scope: unknown): BrowserWebCodecsScope {
    return scope && typeof scope === 'object' ? scope as BrowserWebCodecsScope : {};
}

export function resolveBrowserLiveStreamWebCodecsSupport(scope: unknown = globalThis): LiveStreamWebCodecsSupport {
    const webCodecsScope = getWebCodecsScope(scope);
    if (!webCodecsScope || typeof webCodecsScope !== 'object') {
        return { ok: false, reasonCode: 'webcodecs_unavailable' };
    }
    if (typeof webCodecsScope.VideoDecoder !== 'function') {
        return { ok: false, reasonCode: 'webcodecs_decoder_unavailable' };
    }
    if (typeof webCodecsScope.EncodedVideoChunk !== 'function') {
        return { ok: false, reasonCode: 'webcodecs_chunk_unavailable' };
    }
    return { ok: true };
}

export function createBrowserLiveStreamWebCodecsAdapter(input: Readonly<{
    scope?: unknown;
    getCanvas?: () => BrowserCanvasSurface | null;
    onDecoderError?: (reasonCode: 'webcodecs_decoder_error' | 'webcodecs_decode_failed') => void;
    /** The picture's own size, told with the first decoded frame and again when it changes. */
    onFrameSize?: (size: Readonly<{ width: number; height: number }>) => void;
}> = {}): LiveStreamWebCodecsAdapter {
    const scope = input.scope ?? globalThis;
    let decoder: { instance: BrowserVideoDecoder; description?: Uint8Array } | null = null;
    let encodedVideoChunkCtor: BrowserEncodedVideoChunkConstructor | null = null;
    let cachedCanvas: BrowserCanvasSurface | null = null;
    let cachedContext: CanvasRenderingContext2D | null = null;
    const pendingDecodes: Array<PendingDecode | undefined> = [];
    let pendingHead = 0;

    const rejectPendingDecodes = (error: Error): void => {
        const start = pendingHead;
        const end = pendingDecodes.length;
        pendingHead = 0;
        if (start >= end) {
            pendingDecodes.length = 0;
            return;
        }
        const pending = pendingDecodes.slice(start, end);
        pendingDecodes.length = 0;
        for (const decode of pending) {
            decode?.reject(error);
        }
    };

    const close = (): void => {
        if (!decoder) return;
        try {
            decoder.instance.close();
        } finally {
            decoder = null;
            encodedVideoChunkCtor = null;
            cachedCanvas = null;
            cachedContext = null;
            rejectPendingDecodes(new Error('webcodecs_decoder_closed'));
        }
    };

    let frameSize: Readonly<{ width: number; height: number }> | null = null;
    const drawFrame = (frame: BrowserVideoFrame): void => {
        const width = Math.max(1, Math.floor(frame.displayWidth ?? frame.codedWidth ?? 1));
        const height = Math.max(1, Math.floor(frame.displayHeight ?? frame.codedHeight ?? 1));
        if (frameSize?.width !== width || frameSize.height !== height) {
            frameSize = { width, height };
            input.onFrameSize?.(frameSize);
        }
        const canvas = input.getCanvas?.() ?? null;
        if (!canvas) {
            cachedCanvas = null;
            cachedContext = null;
            return;
        }
        if (canvas !== cachedCanvas || cachedContext === null) {
            cachedCanvas = canvas;
            cachedContext = canvas.getContext?.('2d') ?? null;
        }
        const context = cachedContext;
        if (!context) return;

        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        context.drawImage(frame as unknown as CanvasImageSource, 0, 0, width, height);
    };

    const handleOutputFrame = (frame: BrowserVideoFrame): void => {
        try {
            drawFrame(frame);
        } finally {
            frame.close?.();
        }
        while (pendingHead < pendingDecodes.length) {
            const pending = pendingDecodes[pendingHead];
            pendingDecodes[pendingHead] = undefined;
            pendingHead += 1;
            if (pendingHead === pendingDecodes.length) {
                pendingDecodes.length = 0;
                pendingHead = 0;
            }
            if (pending) {
                pending.resolve();
                return;
            }
        }
    };

    const handleDecoderError = (): void => {
        decoder = null;
        input.onDecoderError?.('webcodecs_decoder_error');
        rejectPendingDecodes(new Error('webcodecs_decoder_error'));
    };

    return {
        isSupported: () => resolveBrowserLiveStreamWebCodecsSupport(scope),
        configure: async ({ description }) => {
            const support = resolveBrowserLiveStreamWebCodecsSupport(scope);
            if (!support.ok) return {};

            const webCodecsScope = getWebCodecsScope(scope);
            const VideoDecoderCtor = webCodecsScope.VideoDecoder as BrowserVideoDecoderConstructor;
            const chunkCtor = webCodecsScope.EncodedVideoChunk as BrowserEncodedVideoChunkConstructor;
            const activeDescription = decoder?.description;
            if (activeDescription?.length === description.length
                && activeDescription.every((byte, index) => byte === description[index])) return {};
            close();
            encodedVideoChunkCtor = chunkCtor;
            const instance = new VideoDecoderCtor({
                output: handleOutputFrame,
                error: handleDecoderError,
            });
            decoder = { instance };
            instance.configure({
                codec: buildMachineLiveStreamAvcCodecStringV1(description),
                description,
            });
            decoder.description = description;
            return {};
        },
        decode: async ({ type, payload, timestampUs }) => {
            if (decoder === null || encodedVideoChunkCtor === null) {
                const support = resolveBrowserLiveStreamWebCodecsSupport(scope);
                if (!support.ok) throw new Error(support.reasonCode);
                throw new Error('webcodecs_decoder_not_configured');
            }

            const EncodedVideoChunkCtor = encodedVideoChunkCtor;
            return await new Promise<void | false>((resolveDecode, rejectDecode) => {
                const pending: PendingDecode = {
                    resolve: resolveDecode,
                    reject: rejectDecode,
                };
                const slot = pendingDecodes.push(pending) - 1;
                try {
                    decoder?.instance.decode(new EncodedVideoChunkCtor({
                        type: type === 'keyframe' ? 'key' : 'delta',
                        timestamp: timestampUs ?? 0,
                        data: payload,
                    }));
                } catch (error) {
                    if (pendingDecodes[slot] === pending) {
                        pendingDecodes[slot] = undefined;
                        if (slot === pendingDecodes.length - 1 && pendingHead === slot) {
                            pendingDecodes.length = 0;
                            pendingHead = 0;
                        }
                    }
                    if (type === 'delta' && error instanceof Error && error.name === 'DataError') {
                        resolveDecode(false);
                        return;
                    }
                    rejectDecode(error instanceof Error ? error : new Error('webcodecs_decode_failed'));
                    input.onDecoderError?.('webcodecs_decode_failed');
                    close();
                }
            });
        },
        close,
    };
}
