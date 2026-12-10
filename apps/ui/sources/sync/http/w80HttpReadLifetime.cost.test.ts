import { afterEach, describe, expect, it, vi } from 'vitest';
import { withServerReadLifetime } from './client';

describe('W80-WEB-A17 F1 — withServerReadLifetime bounded consumeResponse cost contract', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it('allocates 0 ReadableStreams and arms at most 1 inactivity timer for multi-chunk bounded .json()/.text()/.arrayBuffer()/.bytes() consumeResponse reads', async () => {
        const RealReadableStream = globalThis.ReadableStream;
        const chunks = Array.from({ length: 32 }, (_, i) =>
            new TextEncoder().encode(i === 0 ? '{"items":[' : i === 31 ? '31]}' : `${i},`),
        );
        const makeMultiChunkResponse = () => {
            const stream = new RealReadableStream<Uint8Array>({
                start(controller) {
                    for (const chunk of chunks) controller.enqueue(chunk.slice());
                    controller.close();
                },
            });
            return new Response(stream, { status: 200, headers: { 'content-type': 'application/json' } });
        };

        const rJson = makeMultiChunkResponse();
        const rText = makeMultiChunkResponse();
        const rBuf = makeMultiChunkResponse();
        const rBytes = makeMultiChunkResponse();
        const rStream = makeMultiChunkResponse();

        let streamConstructs = 0;
        vi.stubGlobal('ReadableStream', function (this: unknown, ...args: ConstructorParameters<typeof ReadableStream>) {
            streamConstructs += 1;
            return new RealReadableStream(...args);
        } as unknown as typeof ReadableStream);
        const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');

        // 1) Bounded .json() inside consumeResponse: 0 ReadableStream wrappers, <= 1 timer for all 32 chunks!
        const parsed = await withServerReadLifetime<unknown>(
            undefined,
            async (_init, consume) => consume(rJson),
            async (response) => response.json(),
        );
        expect((parsed as { items: number[] }).items).toHaveLength(31);
        expect(streamConstructs).toBe(0);
        expect(setTimeoutSpy.mock.calls.length).toBeLessThanOrEqual(1);

        // 2) Bounded .text(), .arrayBuffer(), .bytes(): all 0 ReadableStreams, <= 1 timer each!
        setTimeoutSpy.mockClear();
        const text = await withServerReadLifetime<string>(undefined, async (_init, consume) => consume(rText), r => r.text());
        expect(JSON.parse(text as string)).toEqual(parsed);
        expect(streamConstructs).toBe(0);
        expect(setTimeoutSpy.mock.calls.length).toBeLessThanOrEqual(1);

        setTimeoutSpy.mockClear();
        const buf = await withServerReadLifetime<ArrayBuffer>(undefined, async (_init, consume) => consume(rBuf), r => r.arrayBuffer());
        expect(new TextDecoder().decode(buf as ArrayBuffer)).toBe(text);
        expect(streamConstructs).toBe(0);
        expect(setTimeoutSpy.mock.calls.length).toBeLessThanOrEqual(1);

        setTimeoutSpy.mockClear();
        const bytes = await withServerReadLifetime<Uint8Array<ArrayBuffer>>(undefined, async (_init, consume) => consume(rBytes), r => r.bytes());
        expect(new TextDecoder().decode(bytes as Uint8Array<ArrayBuffer>)).toBe(text);
        expect(streamConstructs).toBe(0);
        expect(setTimeoutSpy.mock.calls.length).toBeLessThanOrEqual(1);

        // 3) Explicit streaming consumer (.body.getReader()): creates exactly 1 ReadableStream lazily!
        const streamedLen = await withServerReadLifetime<number>(
            undefined,
            async (_init, consume) => consume(rStream),
            async (response) => {
                const reader = response.body!.getReader();
                let total = 0;
                while (true) {
                    const next = await reader.read();
                    if (next.done) break;
                    total += next.value.byteLength;
                }
                return total;
            },
        );
        expect(streamedLen).toBe((bytes as Uint8Array<ArrayBuffer>).byteLength);
        expect(streamConstructs).toBe(1);
    });
});
