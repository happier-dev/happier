import { afterEach, describe, expect, it, vi } from 'vitest';
import { activityCache } from './sessionCache';

describe('ActivityCache O(1) lookup cost contract', () => {
    afterEach(async () => {
        await activityCache.shutdown();
    });

    it('resolves isSessionObservedActive and markSessionInactive in O(1) without scanning all cached sessions', () => {
        const now = Date.now();
        // Seed 2,000 distinct sessions.
        for (let i = 0; i < 2_000; i++) {
            activityCache.seedSessionValidity({ sessionId: `sess-${i}`, userId: `user-${i}`, active: true });
        }
        const origValues = Map.prototype.values;
        // Observe Map.prototype.values / entries iterations during lookup & invalidation.
        const valuesSpy = vi.spyOn(Map.prototype, 'values');
        const entriesSpy = vi.spyOn(Map.prototype, 'entries');
        try {
            // Measure actual element visits via iterator wrapper:
            let totalYielded = 0;
            valuesSpy.mockImplementation(function (this: Map<unknown, unknown>) {
                const iter = origValues.call(this);
                return {
                    [Symbol.iterator]() { return this; },
                    next() {
                        const res = iter.next();
                        if (!res.done) totalYielded += 1;
                        return res;
                    },
                } as ReturnType<Map<unknown, unknown>['values']>;
            });

            expect(activityCache.isSessionObservedActive('sess-1999', now)).toBe(true);
            expect(activityCache.isSessionObservedActive('missing-session', now)).toBe(false);
            // O(1): at most 1 entry visited for a single-user session, 0 for missing (BEFORE: 4,000 visits!).
            expect(totalYielded).toBeLessThanOrEqual(1);

            entriesSpy.mockClear();
            activityCache.markSessionInactive('sess-1999', 'user-1999', now);
            expect(activityCache.isSessionObservedActive('sess-1999', now)).toBe(false);
            // markSessionInactive must delete directly by sessionId, never scanning all 2,000 entries.
            expect(entriesSpy).toHaveBeenCalledTimes(0);
        } finally {
            valuesSpy.mockRestore();
            entriesSpy.mockRestore();
        }
    });
});
