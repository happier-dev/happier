import { describe, expect, it } from 'vitest';

import { mapTerminalBytesFrame, mapTerminalByteStreamReadResponse } from './frames';

describe('terminal stream frames', () => {
    it('carries retained bounds separately from page progress even when no gap is emitted', () => {
        const result = mapTerminalByteStreamReadResponse({ ok: true, terminalId: 'finished', frames: [],
            nextByteOffset: 200, availableByteOffset: 2500, droppedBeforeByteOffset: 100, done: false });
        expect(result).toMatchObject({ nextCursor: 200, done: false, outputRetention: {
            mode: 'byte-offset', retainedFromCursor: 100, availableCursor: 2500, truncated: true,
        } });
        expect(mapTerminalByteStreamReadResponse({ ok: true, terminalId: 'complete', frames: [],
            nextByteOffset: 2500, availableByteOffset: 2500, droppedBeforeByteOffset: 0, done: true }))
            .toMatchObject({ done: true, outputRetention: { retainedFromCursor: 0, availableCursor: 2500, truncated: false } });
    });
    it('surfaces the byte-stream provider capability response', () => {
        expect(mapTerminalByteStreamReadResponse({
            ok: true, terminalId: 'term', nextByteOffset: 0, availableByteOffset: 0, droppedBeforeByteOffset: 0,
            done: false, frames: [{ t: 'legacyOnly', terminalId: 'term', provider: 'windows-conpty', reason: 'byte fidelity unavailable' }],
        })).toEqual({ ok: false, code: 'terminal_byte_stream_unavailable', message: 'byte fidelity unavailable' });
    });

    it('decodes base64 byte frames and validates decoded length', () => {
        const mapped = mapTerminalBytesFrame({
            t: 'bytes',
            terminalId: 'term-1',
            seq: 4,
            byteOffset: 12,
            byteLength: 3,
            encoding: 'base64',
            data: 'AAH/',
        });

        expect(mapped.bytes).toEqual(new Uint8Array([0, 1, 255]));
        expect(mapped.byteOffset).toBe(12);
        expect(mapped.seq).toBe(4);
    });

    it('rejects base64 byte frames whose decoded length does not match byteLength', () => {
        expect(() => mapTerminalBytesFrame({
            t: 'bytes',
            terminalId: 'term-1',
            seq: 4,
            byteOffset: 12,
            byteLength: 4,
            encoding: 'base64',
            data: 'AAH/',
        })).toThrow(/byteLength/i);
    });
});
