import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginDeclarativeDocumentV1Schema } from '@happier-dev/protocol/plugins/contributions/ui/declarative-document-authoring';

import { createReadLifetimeResponse, type ResponseBodyChunk } from '@/sync/http/readLifetimeResponse';
import { decodeBoundedJsonResponse } from '@/sync/api/capabilities/decodeBoundedJsonResponse';
import {
    decodeWorkspaceFileText,
    reconstructWorkspaceFileTextBytes,
} from '@/sync/ops/workspaceFileSystem/workspaceFileTextDecoding';
import { projectDeclarativeDataResourceSnapshot } from '@/components/plugins/surfaces/declarativeDataSource';
import { encodeBase64 } from '@/encryption/base64';

function makeStream(chunks: ResponseBodyChunk[]): ReadableStream<ResponseBodyChunk> {
    return new ReadableStream<ResponseBodyChunk>({
        start(controller) {
            for (const chunk of chunks) {
                controller.enqueue(chunk);
            }
            controller.close();
        },
    });
}

function makeStreamResponse(chunks: ResponseBodyChunk[]): Response {
    return new Response(makeStream(chunks), {
        status: 200,
        headers: { 'content-type': 'application/json' },
    });
}

// Node loads its own fetch classes, and their decoders, on the first Response: not a cost of this App.
new Response(null);

describe('W73 Pass #12 — HTTP / UTF-8 / Binary codec hot-path cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('ReadLifetimeResponse avoids per-call TextDecoder allocations and avoids copying single-chunk full-buffer bodies', async () => {
        const RealTextDecoder = globalThis.TextDecoder;
        let decoderConstructs = 0;
        vi.stubGlobal('TextDecoder', function (this: unknown, label?: string, options?: TextDecoderOptions) {
            decoderConstructs += 1;
            return new RealTextDecoder(label, options);
        } as unknown as typeof TextDecoder);

        const setSpy = vi.spyOn(Uint8Array.prototype, 'set');
        const payloadText = JSON.stringify({ ok: true, items: Array.from({ length: 64 }, (_, i) => `row-${i}`) });
        const templateBytes = new TextEncoder().encode(payloadText);

        for (let i = 0; i < 20; i += 1) {
            const chunk = new Uint8Array(new ArrayBuffer(templateBytes.byteLength));
            chunk.set(templateBytes);
            setSpy.mockClear();

            const resp = createReadLifetimeResponse(new Response(null, { status: 200 }), makeStream([chunk]));
            const buf = await resp.arrayBuffer();
            expect(buf).toBe(chunk.buffer);
            expect(setSpy).toHaveBeenCalledTimes(0);

            const copy = new Uint8Array(new ArrayBuffer(templateBytes.byteLength));
            copy.set(templateBytes);
            const resp2 = createReadLifetimeResponse(new Response(null, { status: 200 }), makeStream([copy]));
            expect(await resp2.text()).toBe(payloadText);
        }

        // Multi-chunk responses still concatenate accurately.
        const partA = templateBytes.slice(0, 32);
        const partB = templateBytes.slice(32);
        const multiResp = createReadLifetimeResponse(new Response(null, { status: 200 }), makeStream([partA, partB]));
        expect(await multiResp.text()).toBe(payloadText);

        expect(decoderConstructs).toBe(0);
    });

    it('decodeBoundedJsonResponse avoids per-call TextDecoder allocations and single-chunk Uint8Array copies', async () => {
        const RealTextDecoder = globalThis.TextDecoder;
        let decoderConstructs = 0;
        vi.stubGlobal('TextDecoder', function (this: unknown, label?: string, options?: TextDecoderOptions) {
            decoderConstructs += 1;
            return new RealTextDecoder(label, options);
        } as unknown as typeof TextDecoder);

        const setSpy = vi.spyOn(Uint8Array.prototype, 'set');
        const expected = { capabilities: ['voice', 'terminal', 'skia'], version: 3 };
        const bytes = new TextEncoder().encode(JSON.stringify(expected));

        for (let i = 0; i < 25; i += 1) {
            setSpy.mockClear();
            const parsed = await decodeBoundedJsonResponse(makeStreamResponse([bytes]), 65_536);
            expect(parsed).toEqual(expected);
            expect(setSpy).toHaveBeenCalledTimes(0);
        }

        const multi = await decodeBoundedJsonResponse(
            makeStreamResponse([bytes.slice(0, 10), bytes.slice(10)]),
            65_536,
        );
        expect(multi).toEqual(expected);
        expect(decoderConstructs).toBe(0);
    });

    it('decodeWorkspaceFileText, reconstructWorkspaceFileTextBytes, and projectDeclarativeDataResourceSnapshot allocate 0 TextEncoder/TextDecoder per call', async () => {
        const RealTextEncoder = globalThis.TextEncoder;
        const RealTextDecoder = globalThis.TextDecoder;
        const sampleText = 'export const greeting = "hello world";\n';
        const sampleBytes = new RealTextEncoder().encode(sampleText);
        const sampleBase64 = encodeBase64(sampleBytes, 'base64');

        const document = PluginDeclarativeDocumentV1Schema.parse({
            version: 1,
            root: {
                kind: 'metric',
                label: 'Checks',
                data: {
                    kind: 'resource',
                    resource: { pluginId: 'com.acme.checks', localId: 'summary' },
                    inputSchema: { type: 'object', additionalProperties: false },
                    input: {},
                    outputSchema: {
                        type: 'object',
                        properties: { count: { type: 'number' } },
                        required: ['count'],
                        additionalProperties: false,
                    },
                },
                value: { path: ['count'], type: 'number' },
            },
        });
        if (document.root.kind !== 'metric') throw new Error('Expected metric');
        const jsonBytes = new RealTextEncoder().encode(JSON.stringify({ count: 7 }));
        const snapshot = {
            freshness: 'fresh',
            pending: 'idle',
            digest: 'd1',
            value: { contentType: 'application/json', bytes: jsonBytes },
        } as unknown as Parameters<typeof projectDeclarativeDataResourceSnapshot>[1];

        let encoderConstructs = 0;
        let decoderConstructs = 0;
        vi.stubGlobal('TextEncoder', function (this: unknown) {
            encoderConstructs += 1;
            return new RealTextEncoder();
        } as unknown as typeof TextEncoder);
        vi.stubGlobal('TextDecoder', function (this: unknown, label?: string, options?: TextDecoderOptions) {
            decoderConstructs += 1;
            return new RealTextDecoder(label, options);
        } as unknown as typeof TextDecoder);

        for (let i = 0; i < 15; i += 1) {
            const decoded = await decodeWorkspaceFileText(sampleBase64);
            expect(decoded.kind).toBe('text');
            if (decoded.kind === 'text') {
                expect(decoded.text).toBe(sampleText);
                expect(decoded.hash).toMatch(/^[a-f0-9]{64}$/);
            }
            const reconstructed = reconstructWorkspaceFileTextBytes({
                text: sampleText,
                complete: true,
                encoding: { hasBom: false, editable: true },
            });
            expect(reconstructed).toEqual(sampleBytes);
        }
        expect(encoderConstructs).toBe(0);

        for (let i = 0; i < 15; i += 1) {
            const projected = projectDeclarativeDataResourceSnapshot(document.root, snapshot, true);
            expect(projected.freshness).toBe('fresh');
            expect(projected.errorCode).toBeUndefined();
            expect(projected.node).toMatchObject({ data: { kind: 'value', value: 7 } });
        }
        expect(decoderConstructs).toBe(0);
    });
});
