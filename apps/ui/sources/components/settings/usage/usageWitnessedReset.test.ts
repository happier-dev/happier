import { describe, expect, it } from 'vitest';
import { ProviderAccountUsageSnapshotV1Schema, buildProviderAccountUsageRecordId } from '@happier-dev/protocol/connect/account-usage-primitives';

import { createWitnessedResetWatch, detectWitnessedResets } from './usageWitnessedReset';

const HOUR = 3_600_000;

function reading(observedAtMs: number, resetAtMs: number, used: number, planLabel = 'Pro') {
    const recordKey = { providerId: 'anthropic', accountSubjectId: 'test', subjectKind: 'account', quotaScope: 'account' } as const;
    const meterId = 'weekly';
    const snapshot = ProviderAccountUsageSnapshotV1Schema.parse({
        v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
        providerId: 'anthropic', accountSubject: { kind: 'providerSubject', id: 'test' },
        observedAtMs, fetchedAtMs: observedAtMs, staleAfterMs: HOUR,
        source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', planLabel,
        meters: [{ meterId, label: 'Weekly', used, limit: 100, usedPct: used, utilizationPct: used, unit: 'count',
            status: 'ok', resetAtMs, resetsAt: resetAtMs, windowDurationMs: HOUR }],
    });
    return { key: 'test:weekly', meterId, snapshot, resetAtMs, remainingFraction: 1 - used / 100 };
}

describe('witnessed reset', () => {
    it('never celebrates a reset-clock correction or changed entitlement', () => {
        const before = reading(2 * HOUR + 600, 3 * HOUR + 490, 100);
        const corrected = reading(2 * HOUR + 800, 3 * HOUR + 510, 0);
        const upgraded = reading(3 * HOUR + 1000, 4 * HOUR + 490, 0, 'Max');
        const rolled = reading(3 * HOUR + 1000, 4 * HOUR + 490, 0);
        expect.soft(detectWitnessedResets([before], [corrected], corrected.snapshot.observedAtMs)).toEqual([]);
        expect.soft(detectWitnessedResets([before], [upgraded], upgraded.snapshot.observedAtMs)).toEqual([]);
        expect(detectWitnessedResets([before], [rolled], rolled.snapshot.observedAtMs)).toEqual([rolled]);
    });

    it('celebrates only a fresh refill of an exhausted window', () => {
        const before = reading(2 * HOUR, 3 * HOUR, 100);
        const withRoom = reading(2 * HOUR, 3 * HOUR, 70);
        const stillSpent = reading(3 * HOUR, 4 * HOUR, 100);
        const rolled = reading(3 * HOUR, 4 * HOUR, 0);
        expect(detectWitnessedResets(null, [rolled], 3 * HOUR)).toEqual([]);
        expect(detectWitnessedResets([withRoom], [rolled], 3 * HOUR)).toEqual([]);
        expect(detectWitnessedResets([before], [stillSpent], 3 * HOUR)).toEqual([]);
        expect(detectWitnessedResets([before], [rolled], 4 * HOUR)).toEqual([]);
    });

    it('fires once per reset and forgets the previous reading while hidden', () => {
        const watch = createWitnessedResetWatch();
        const before = reading(2 * HOUR, 3 * HOUR, 100);
        const rolled = reading(3 * HOUR, 4 * HOUR, 0);
        expect(watch.observe([before], true, 2 * HOUR)).toEqual([]);
        expect(watch.observe([rolled], true, 3 * HOUR)).toEqual([rolled]);
        expect(watch.observe([rolled], true, 3 * HOUR)).toEqual([]);

        const spentAgain = reading(3 * HOUR + 1, 4 * HOUR, 100);
        const later = reading(4 * HOUR, 5 * HOUR, 0);
        expect(watch.observe([spentAgain], true, spentAgain.snapshot.observedAtMs)).toEqual([]);
        expect(watch.observe([spentAgain], false, spentAgain.snapshot.observedAtMs)).toEqual([]);
        expect(watch.observe([later], true, 4 * HOUR)).toEqual([]);
    });
});
