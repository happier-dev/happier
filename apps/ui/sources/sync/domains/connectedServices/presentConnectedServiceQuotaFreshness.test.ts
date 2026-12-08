import { describe, expect, it } from 'vitest';
import { presentConnectedServiceQuotaFreshness } from './presentConnectedServiceQuotaFreshness';

describe('presentConnectedServiceQuotaFreshness', () => {
    it.each([null, undefined, { fetchedAt: null }, { fetchedAt: 0 }, { state: 'not_loaded', fetchedAt: 1_000 }])(
        'leaves missing observations undated and never stale (%j)', (snapshot) => {
            expect(presentConnectedServiceQuotaFreshness(snapshot, 10_000)).toEqual({ fetchedAt: null, staleSince: null });
        },
    );
    it('expires from observation time at the exclusive boundary', () => {
        const snapshot = { fetchedAt: 1_500, evidence: { observedAtMs: 1_000 }, staleAfterMs: 2_000 };
        expect(presentConnectedServiceQuotaFreshness(snapshot, 2_999)).toEqual({ fetchedAt: 1_500, staleSince: null });
        expect(presentConnectedServiceQuotaFreshness(snapshot, 3_000)).toEqual({ fetchedAt: 1_500, staleSince: 1_000 });
    });
});
