import { describe, expect, it, vi } from 'vitest';

import { createXtermWriteQueue } from './writeQueue';

describe('createXtermWriteQueue', () => {
    it('continues queued writes on parser completion without waiting for another presentation frame', () => {
        const scheduled: Array<() => void> = [];
        const written: string[] = [];
        const parserCallbacks: Array<() => void> = [];
        const completed: string[] = [];
        const queue = createXtermWriteQueue({
            write: (data, callback) => {
                written.push(String(data));
                parserCallbacks.push(callback);
            },
            schedule: (flush) => scheduled.push(flush),
            maxPendingBytes: 1024,
        });

        expect(queue.enqueue({ data: 'one', byteLength: 3, onComplete: () => completed.push('one') })).toBe(true);
        expect(queue.enqueue({ data: 'two', byteLength: 3, onComplete: () => completed.push('two') })).toBe(true);
        expect(written).toEqual([]);

        scheduled.shift()?.();
        scheduled.shift()?.();
        expect(written).toEqual(['one']);
        expect(completed).toEqual([]);

        parserCallbacks.shift()?.();
        expect(completed).toEqual(['one']);
        expect(written).toEqual(['one', 'two']);
        parserCallbacks.shift()?.();
        expect(completed).toEqual(['one', 'two']);
    });

    it('rejects writes that would exceed the pending-byte cap and frees the budget on clear', () => {
        const onReject = vi.fn();
        const queue = createXtermWriteQueue({
            write: () => {},
            schedule: () => {},
            maxPendingBytes: 4,
            onReject,
        });

        expect(queue.enqueue({ data: 'abcd', byteLength: 4 })).toBe(true);
        expect(queue.enqueue({ data: 'e', byteLength: 1 })).toBe(false);
        expect(onReject).toHaveBeenCalledWith({
            byteLength: 1,
            pendingBytes: 4,
            maxPendingBytes: 4,
        });

        queue.clear();
        expect(queue.enqueue({ data: 'efgh', byteLength: 4 })).toBe(true);
    });

    it.each([false, true])('drops stale parser callbacks after clear (synchronous=%s)', async (synchronous) => {
        const written: string[] = [];
        const parserCallbacks: Array<() => void> = [];
        const onComplete = vi.fn();
        const onNextComplete = vi.fn();
        const queue = createXtermWriteQueue({
            write: (data, callback) => {
                written.push(String(data));
                if (synchronous) callback();
                else parserCallbacks.push(callback);
            },
            schedule: (flush) => flush(),
            maxPendingBytes: 1024,
        });

        queue.enqueue({ data: 'hello', byteLength: 5, onComplete });
        queue.clear();
        parserCallbacks.shift()?.();
        await Promise.resolve();

        expect(onComplete).not.toHaveBeenCalled();

        queue.enqueue({ data: 'next', byteLength: 4, onComplete: onNextComplete });
        expect(written).toEqual(['hello', 'next']);
        parserCallbacks.shift()?.();
        await Promise.resolve();
        expect(onNextComplete).toHaveBeenCalledTimes(1);
        expect(onComplete).not.toHaveBeenCalled();
    });

    it('coalesces buffered same-type chunks when coalesce=true while delivering onComplete in FIFO order', () => {
        const scheduled: Array<() => void> = [];
        const written: Array<string | Uint8Array> = [];
        const parserCallbacks: Array<() => void> = [];
        const completed: string[] = [];
        const queue = createXtermWriteQueue({
            write: (data, callback) => {
                written.push(data);
                parserCallbacks.push(callback);
            },
            schedule: (flush) => scheduled.push(flush),
            maxPendingBytes: 64 * 1024,
            coalesce: true,
        });

        for (let i = 0; i < 100; i += 1) {
            expect(queue.enqueue({ data: `chunk-${i}\n`, byteLength: 10, onComplete: () => completed.push(`s:${i}`) })).toBe(true);
        }

        // Flush once: all 100 string chunks merge into 1 terminal.write call.
        scheduled.shift()?.();
        expect(written).toHaveLength(1);
        expect(written[0]).toBe(Array.from({ length: 100 }, (_, i) => `chunk-${i}\n`).join(''));
        expect(completed).toEqual([]);

        // Enqueue 3 Uint8Array chunks while string write is in flight.
        expect(queue.enqueue({ data: new Uint8Array([1, 2]), byteLength: 2, onComplete: () => completed.push('b:0') })).toBe(true);
        expect(queue.enqueue({ data: new Uint8Array([3]), byteLength: 1, onComplete: () => completed.push('b:1') })).toBe(true);
        expect(queue.enqueue({ data: new Uint8Array([4, 5]), byteLength: 2, onComplete: () => completed.push('b:2') })).toBe(true);

        parserCallbacks.shift()?.();
        expect(completed).toHaveLength(100);
        expect(completed[0]).toBe('s:0');
        expect(completed[99]).toBe('s:99');
        expect(written).toHaveLength(2);
        expect(written[1]).toEqual(new Uint8Array([1, 2, 3, 4, 5]));

        parserCallbacks.shift()?.();
        expect(completed.slice(100)).toEqual(['b:0', 'b:1', 'b:2']);
    });
});
