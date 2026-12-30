import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

function avccEnvelope(tag: number, payload: readonly number[]): Uint8Array {
    const length = payload.length + 1;
    const bytes = new Uint8Array(4 + length);
    new DataView(bytes.buffer).setUint32(0, length, false);
    bytes[4] = tag;
    bytes.set(payload, 5);
    return bytes;
}

function jpegBytes(seed: number): Uint8Array {
    return new Uint8Array([0xff, 0xd8, seed, 0xff, 0xd9]);
}

describe('AvccWebCodecsRenderer web', () => {
    it('keeps decoded output observable when a newer relay batch arrives first', async () => {
        const { AvccWebCodecsRenderer } = await import('./AvccWebCodecsRenderer.web');
        const outputs: (() => void)[] = [];
        const onDecoded = vi.fn();
        const adapter = { isSupported: () => ({ ok: true as const }), configure: async () => ({}),
            decode: () => new Promise<void>((resolve) => outputs.push(resolve)), close: () => undefined };
        const screen = await renderScreen(<AvccWebCodecsRenderer adapter={adapter} onDecoded={onDecoded}
            chunks={[avccEnvelope(0x02, [0x65])]} testID="avcc" />);
        await act(async () => screen.update(<AvccWebCodecsRenderer adapter={adapter} onDecoded={onDecoded}
            chunks={[avccEnvelope(0x03, [0x41])]} testID="avcc" />));
        await act(async () => outputs[0]?.());
        expect(onDecoded).toHaveBeenCalledOnce();
        await act(async () => outputs[1]?.());
        expect(onDecoded).toHaveBeenCalledTimes(2);
    });
    it('decodes successive relay batches with the same chunk count', async () => {
        const { AvccWebCodecsRenderer } = await import('./AvccWebCodecsRenderer.web');
        const decoded: number[] = [];
        const adapter = { isSupported: () => ({ ok: true as const }), configure: async () => ({}),
            decode: async ({ payload }: { payload: Uint8Array }) => { decoded.push(payload[0]!); }, close: () => undefined };
        const screen = await renderScreen(<AvccWebCodecsRenderer adapter={adapter}
            chunks={[avccEnvelope(0x02, [0x65])]} testID="avcc" />);
        await flushHookEffects({ cycles: 2, turns: 2 });
        await act(async () => screen.update(<AvccWebCodecsRenderer adapter={adapter}
            chunks={[avccEnvelope(0x03, [0x41])]} testID="avcc" />));
        await flushHookEffects({ cycles: 2, turns: 2 });
        expect(decoded).toEqual([0x65, 0x41]);
    });

    it('routes AVCC description, seed, keyframe, delta, and reconfiguration through a sanitized adapter boundary', async () => {
        const mod = await import('./AvccWebCodecsRenderer.web').catch((error: unknown) => ({ importError: error }));

        expect(mod).toHaveProperty('AvccWebCodecsRenderer');
        if (!('AvccWebCodecsRenderer' in mod)) return;

        const calls: string[] = [];
        const reconfigured: unknown[] = [];
        const adapter = {
            isSupported: () => ({ ok: true as const }),
            configure: vi.fn(async (input: { description: Uint8Array }) => {
                calls.push(`configure:${[...input.description].join('.')}`);
                return input.description[3] === 0x2a
                    ? { width: 390, height: 844, orientation: 'portrait' as const }
                    : { width: 844, height: 390, orientation: 'landscapeLeft' as const };
            }),
            decode: vi.fn(async (input: { type: 'keyframe' | 'delta'; payload: Uint8Array }) => {
                calls.push(`decode:${input.type}:${[...input.payload].join('.')}`);
            }),
            close: vi.fn(() => {
                calls.push('close');
            }),
        };

        const screen = await renderScreen(
            <mod.AvccWebCodecsRenderer
                adapter={adapter}
                chunks={[
                    avccEnvelope(0x01, [1, 0x64, 0, 0x28]),
                    avccEnvelope(0x04, [...jpegBytes(7)]),
                    avccEnvelope(0x02, [0x65, 1]),
                    avccEnvelope(0x03, [0x41, 2]),
                    avccEnvelope(0x01, [1, 0x64, 0, 0x2a]),
                    avccEnvelope(0x02, [0x65, 3]),
                ]}
                onReconfigured={(event) => reconfigured.push(event)}
                testID="avcc"
            />,
        );
        await flushHookEffects({ cycles: 2, turns: 2 });

        expect(screen.findByTestId('avcc-webcodecs-surface')).toBeTruthy();
        expect(screen.findByTestId('avcc-seed-frame')?.props.source).toEqual({
            uri: 'data:image/jpeg;base64,/9gH/9k=',
        });
        expect(calls).toEqual([
            'configure:1.100.0.40',
            'decode:keyframe:101.1',
            'decode:delta:65.2',
            'configure:1.100.0.42',
            'decode:keyframe:101.3',
        ]);
        expect(reconfigured).toEqual([
            { type: 'decoderReconfigured', width: 844, height: 390, orientation: 'landscapeLeft' },
            { type: 'decoderReconfigured', width: 390, height: 844, orientation: 'portrait' },
        ]);
    });

    it('fails closed with an unsupported diagnostic instead of trying to decode', async () => {
        const mod = await import('./AvccWebCodecsRenderer.web').catch((error: unknown) => ({ importError: error }));

        expect(mod).toHaveProperty('AvccWebCodecsRenderer');
        if (!('AvccWebCodecsRenderer' in mod)) return;

        const diagnostics: unknown[] = [];
        const onFailure = vi.fn();
        const adapter = {
            isSupported: () => ({ ok: false as const, reasonCode: 'webcodecs_unavailable' as const }),
            configure: vi.fn(),
            decode: vi.fn(),
            close: vi.fn(),
        };

        await renderScreen(
            <mod.AvccWebCodecsRenderer
                adapter={adapter}
                chunks={[avccEnvelope(0x01, [1, 0x64, 0, 0x28])]}
                onFailure={onFailure}
                onDiagnostic={(diagnostic) => diagnostics.push(diagnostic)}
                testID="avcc"
            />,
        );
        await flushHookEffects({ cycles: 2, turns: 2 });

        expect(diagnostics).toEqual([{ reasonCode: 'webcodecs_unavailable' }]);
        expect(onFailure).toHaveBeenCalledExactlyOnceWith({ reasonCode: 'webcodecs_unavailable' });
        expect(adapter.configure).not.toHaveBeenCalled();
        expect(adapter.decode).not.toHaveBeenCalled();
    });

    it('reports a configure rejection to the stream failure channel', async () => {
        const { AvccWebCodecsRenderer } = await import('./AvccWebCodecsRenderer.web');
        const onFailure = vi.fn();
        const adapter = {
            isSupported: () => ({ ok: true as const }),
            configure: async () => { throw new Error('private decoder details'); },
            decode: vi.fn(),
            close: vi.fn(),
        };
        await renderScreen(<AvccWebCodecsRenderer adapter={adapter}
            chunks={[avccEnvelope(0x01, [1, 0x64, 0, 0x28]), avccEnvelope(0x02, [0x65])]}
            onFailure={onFailure} testID="avcc" />);
        expect(onFailure).toHaveBeenCalledExactlyOnceWith({ reasonCode: 'webcodecs_configure_failed' });
        expect(adapter.decode).not.toHaveBeenCalled();
    });

    it('reports a terminal browser decoder event to the stream failure channel', async () => {
        const { AvccWebCodecsRenderer } = await import('./AvccWebCodecsRenderer.web');
        let fail!: () => void;
        class Decoder {
            constructor({ error }: { error: () => void }) { fail = error; }
            configure() {}
            decode() {}
            close() {}
        }
        vi.stubGlobal('VideoDecoder', Decoder);
        vi.stubGlobal('EncodedVideoChunk', class {});
        try {
            const onFailure = vi.fn();
            await renderScreen(<AvccWebCodecsRenderer onFailure={onFailure}
                chunks={[avccEnvelope(0x01, [1, 0x64, 0, 0x28]), avccEnvelope(0x02, [0x65])]} testID="avcc" />);
            await act(async () => fail());
            expect(onFailure).toHaveBeenCalledExactlyOnceWith({ reasonCode: 'webcodecs_decoder_error' });
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('ends the stream once when the browser refuses a frame at once', async () => {
        const { AvccWebCodecsRenderer } = await import('./AvccWebCodecsRenderer.web');
        const decode = vi.fn(() => { throw new DOMException('private decoder details', 'DataError'); });
        class Decoder {
            configure() {}
            decode = decode;
            close() {}
        }
        vi.stubGlobal('VideoDecoder', Decoder);
        vi.stubGlobal('EncodedVideoChunk', class {});
        try {
            const onFailure = vi.fn();
            await renderScreen(<AvccWebCodecsRenderer onFailure={onFailure}
                chunks={[avccEnvelope(0x01, [1, 0x64, 0, 0x28]), avccEnvelope(0x02, [0x65]), avccEnvelope(0x03, [0x41])]} testID="avcc" />);
            await flushHookEffects({ cycles: 2, turns: 2 });
            expect(onFailure).toHaveBeenCalledExactlyOnceWith({ reasonCode: 'webcodecs_decode_failed' });
            expect(decode).toHaveBeenCalledOnce();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('waits for the next complete picture when the stream starts between two', async () => {
        const { AvccWebCodecsRenderer } = await import('./AvccWebCodecsRenderer.web');
        const decoded: string[] = [];
        class Decoder {
            constructor(private readonly init: { output: (frame: object) => void }) {}
            configure() {}
            decode(chunk: { type: string }) {
                // A browser refuses a delta until it has had a key frame.
                if (chunk.type === 'delta' && decoded.length === 0) throw new DOMException('A key frame is required', 'DataError');
                decoded.push(chunk.type);
                queueMicrotask(() => this.init.output({ close() {} }));
            }
            close() {}
        }
        vi.stubGlobal('VideoDecoder', Decoder);
        vi.stubGlobal('EncodedVideoChunk', class { type: string; constructor(init: { type: string }) { this.type = init.type; } });
        try {
            const onFailure = vi.fn();
            const onDecoded = vi.fn();
            const onDiagnostic = vi.fn();
            await renderScreen(<AvccWebCodecsRenderer onFailure={onFailure} onDecoded={onDecoded} onDiagnostic={onDiagnostic}
                chunks={[avccEnvelope(0x01, [1, 0x64, 0, 0x28]), avccEnvelope(0x03, [0x41]), avccEnvelope(0x02, [0x65])]} testID="avcc" />);
            await flushHookEffects({ cycles: 2, turns: 2 });
            expect(decoded).toEqual(['key']);
            expect(onDecoded).toHaveBeenCalledOnce();
            // The player takes a diagnostic for the end of the stream and removes the picture.
            expect(onDiagnostic).not.toHaveBeenCalled();
            expect(onFailure).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('reports an actual decoder rejection through the sanitized boundary', async () => {
        const mod = await import('./AvccWebCodecsRenderer.web').catch((error: unknown) => ({ importError: error }));

        expect(mod).toHaveProperty('AvccWebCodecsRenderer');
        if (!('AvccWebCodecsRenderer' in mod)) return;

        const diagnostics: unknown[] = [];
        const adapter = {
            isSupported: () => ({ ok: true as const }),
            configure: vi.fn(async () => ({})),
            decode: vi.fn(async () => { throw new Error('private decoder details'); }),
            close: vi.fn(),
        };

        await renderScreen(
            <mod.AvccWebCodecsRenderer
                adapter={adapter}
                chunks={[
                    avccEnvelope(0x01, [1, 0x64, 0, 0x28]),
                    avccEnvelope(0x02, [0x65, 1]),
                ]}
                onDiagnostic={(diagnostic) => diagnostics.push(diagnostic)}
                testID="avcc"
            />,
        );
        await flushHookEffects({ cycles: 2, turns: 2 });
        expect(diagnostics).toEqual([{ reasonCode: 'webcodecs_decode_failed' }]);
    });
});
