import { describe, expect, it, vi } from 'vitest';

import { createSyncPerformanceTelemetry } from './syncPerformanceTelemetry';

describe('SyncPerformanceTelemetry hot-path cost contract', () => {
    it('does zero clock or recording work when disabled on measure, measureAsync, count, and countLazy', async () => {
        const now = vi.fn(() => 100);
        const telemetry = createSyncPerformanceTelemetry({ enabled: false, now });
        now.mockClear();

        const lazyFields = vi.fn(() => ({ items: 10 }));
        const syncResult = telemetry.measure('sync.hot.sync', { items: 1 }, () => 42);
        const asyncResult = await telemetry.measureAsync('sync.hot.async', { items: 1 }, async () => 99);
        telemetry.count('sync.hot.count', { items: 1 });
        telemetry.countLazy('sync.hot.lazy', lazyFields);

        expect(syncResult).toBe(42);
        expect(asyncResult).toBe(99);
        expect(now).not.toHaveBeenCalled();
        expect(lazyFields).not.toHaveBeenCalled();
        expect(telemetry.snapshot().events).toEqual([]);
    });

    it('accumulates exact stats and preserves snapshot immutability under repeated hot-path recordings', () => {
        let tick = 10;
        const telemetry = createSyncPerformanceTelemetry({
            enabled: true,
            slowThresholdMs: 50,
            now: () => tick,
        });

        telemetry.recordDuration('sync.applySessions', 12, { sessions: 2, ignored: 'str', nan: Number.NaN });
        const snap1 = telemetry.snapshot();
        telemetry.recordDuration('sync.applySessions', 60, { sessions: 5 });
        telemetry.recordDuration('sync.applySessions', 4, { sessions: 1 });
        const snap2 = telemetry.snapshot();

        // First snapshot must not have been mutated by later recordings.
        expect(snap1.events).toEqual([
            expect.objectContaining({
                name: 'sync.applySessions',
                count: 1,
                totalMs: 12,
                minMs: 12,
                maxMs: 12,
                slowCount: 0,
                fields: { sessions: 2 },
                fieldStats: { sessions: { sum: 2, min: 2, max: 2, last: 2 } },
            }),
        ]);

        expect(snap2.events).toEqual([
            expect.objectContaining({
                name: 'sync.applySessions',
                count: 3,
                totalMs: 76,
                minMs: 4,
                maxMs: 60,
                slowCount: 1,
                fields: { sessions: 8 },
                fieldStats: { sessions: { sum: 8, min: 1, max: 5, last: 1 } },
            }),
        ]);
    });
});
