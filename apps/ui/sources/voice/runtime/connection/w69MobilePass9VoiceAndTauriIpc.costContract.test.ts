import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDesktopHostInternals, desktopHttpFrame } from '@/dev/testkit/harness/desktopHttpHost';
import { encodeWavPcm16 } from '@/voice/kokoro/audio/encodeWavPcm16';
import { decodePcm16LeBase64, encodePcm16LeBase64 } from '@/voice/runtime/connection/Pcm16LeBase64';
import { resolveTauriRuntimeFetch } from '@/utils/platform/tauri/transferFetch';
import { resetDesktopHostCacheForTests } from '@/utils/platform/desktopHost';

afterEach(() => {
    resetDesktopHostCacheForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('W69 Mobile Pass 9 — Voice Audio PCM/WAV & Tauri Desktop IPC Cost Contracts', () => {
    it('C8a: encodeWavPcm16 writes PCM16 samples via Int16Array without per-sample DataView.setInt16 on little-endian hosts', () => {
        const samples = new Float32Array(24_000);
        samples[0] = -2;
        samples[1] = -1;
        samples[2] = -0.5;
        samples[3] = -0;
        samples[4] = 0;
        samples[5] = 0.5;
        samples[6] = 1;
        samples[7] = 2;
        samples[8] = Number.NaN;
        for (let i = 9; i < samples.length; i += 1) {
            samples[i] = Math.sin((i * 2 * Math.PI) / 100);
        }

        const setInt16Spy = vi.spyOn(DataView.prototype, 'setInt16');
        const wav = encodeWavPcm16({ samples, sampleRate: 24_000 });

        const isLittleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
        if (isLittleEndian) {
            expect(setInt16Spy.mock.calls.length).toBe(0);
        }
        const dv = new DataView(wav);
        expect(dv.getInt16(44 + 0, true)).toBe(-32768);
        expect(dv.getInt16(44 + 2, true)).toBe(-32768);
        expect(dv.getInt16(44 + 4, true)).toBe(-16384);
        expect(dv.getInt16(44 + 6, true)).toBe(0);
        expect(dv.getInt16(44 + 8, true)).toBe(0);
        expect(dv.getInt16(44 + 10, true)).toBe(16384);
        expect(dv.getInt16(44 + 12, true)).toBe(32767);
        expect(dv.getInt16(44 + 14, true)).toBe(32767);
        expect(dv.getInt16(44 + 16, true)).toBe(0);
    });

    it('C8b: decodePcm16LeBase64 validates base64 in a single ASCII pass with 0 RegExp.test calls', () => {
        const pcm = new Int16Array(480);
        for (let i = 0; i < pcm.length; i += 1) pcm[i] = ((i * 4099) % 65536) - 32768;
        const encoded = encodePcm16LeBase64(pcm);

        const regexTestSpy = vi.spyOn(RegExp.prototype, 'test');
        const decoded = decodePcm16LeBase64(encoded);
        expect(decoded).toEqual(pcm);
        expect(regexTestSpy).not.toHaveBeenCalled();

        // Preserve exact validation parity on edge cases.
        expect(() => decodePcm16LeBase64('')).toThrowError('invalid_pcm_base64');
        expect(() => decodePcm16LeBase64('====')).toThrowError('invalid_pcm_base64');
        expect(() => decodePcm16LeBase64('A===')).toThrowError('invalid_pcm_base64');
        expect(() => decodePcm16LeBase64('A=AA')).toThrowError('invalid_pcm_base64');
        expect(() => decodePcm16LeBase64('!!!!')).toThrowError('invalid_pcm_base64');
        expect(() => decodePcm16LeBase64('AA==')).toThrowError('invalid_pcm16_length');
        expect(decodePcm16LeBase64(`  ${encoded}  `)).toEqual(pcm);
    });

    it('C9a: Tauri transferFetch POST string/Uint8Array frames skip Request/arrayBuffer and DataView allocations', async () => {
        const prebuiltResponseFrame = desktopHttpFrame(
            {
                status: 200,
                statusText: 'OK',
                url: 'https://example.test/v1/echo',
                headers: [['content-type', 'application/json']],
                streamed: false,
            },
            '{"ok":true}',
        );
        let inHostMock = false;
        const host = createDesktopHostInternals(({ command }) => {
            if (command !== 'desktop_http_fetch') throw new Error(`Unexpected IPC: ${command}`);
            return prebuiltResponseFrame;
        });
        const rawInvoke = host.internals.invoke;
        vi.stubGlobal('window', {
            __TAURI_INTERNALS__: {
                ...host.internals,
                invoke: async (cmd: string, payload?: Uint8Array | Record<string, unknown>) => {
                    inHostMock = true;
                    try {
                        return await rawInvoke(cmd, payload);
                    } finally {
                        inHostMock = false;
                    }
                },
            },
        });

        const desktopFetch = await resolveTauriRuntimeFetch('https://example.test/v1/echo');
        expect(desktopFetch).not.toBeNull();

        const OriginalRequest = globalThis.Request;
        let requestConstructions = 0;
        vi.stubGlobal(
            'Request',
            class TrackedRequest extends OriginalRequest {
                constructor(input: RequestInfo | URL, init?: RequestInit) {
                    if (!inHostMock) requestConstructions += 1;
                    super(input, init);
                }
            },
        );
        const OriginalDataView = globalThis.DataView as unknown as new (
            buffer: ArrayBufferLike,
            byteOffset?: number,
            byteLength?: number,
        ) => DataView;
        let dataViewConstructions = 0;
        vi.stubGlobal(
            'DataView',
            class TrackedDataView extends OriginalDataView {
                constructor(buffer: ArrayBufferLike, byteOffset?: number, byteLength?: number) {
                    if (!inHostMock) dataViewConstructions += 1;
                    super(buffer, byteOffset, byteLength);
                }
            },
        );

        // 1. JSON string POST with custom content-type
        const r1 = await desktopFetch!('https://example.test/v1/echo', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-test': '1' },
            body: '{"hello":"tauri"}',
        });
        expect(r1.status).toBe(200);
        expect(await r1.json()).toEqual({ ok: true });

        // 2. Plain string POST (must still set Fetch default text/plain;charset=UTF-8)
        const r2 = await desktopFetch!('https://example.test/v1/echo', {
            method: 'POST',
            body: 'plain-text',
        });
        expect(r2.status).toBe(200);

        // 3. Uint8Array binary POST
        const r3 = await desktopFetch!('https://example.test/v1/echo', {
            method: 'PUT',
            body: new Uint8Array([1, 2, 3, 4]),
        });
        expect(r3.status).toBe(200);

        expect(requestConstructions).toBe(0);
        expect(dataViewConstructions).toBe(0);

        expect(host.calls[0]!.args.clientConfig).toMatchObject({
            method: 'POST',
            url: 'https://example.test/v1/echo',
            data: new TextEncoder().encode('{"hello":"tauri"}'),
        });
        expect(host.calls[1]!.args.clientConfig).toHaveProperty(
            'headers',
            expect.arrayContaining([['content-type', 'text/plain;charset=UTF-8']]),
        );
        expect(host.calls[2]!.args.clientConfig).toMatchObject({
            method: 'PUT',
            data: new Uint8Array([1, 2, 3, 4]),
        });
    });
});
