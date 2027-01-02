import { describe, expect, it } from 'vitest';
import { planRateComparison } from '@happier-dev/databases/stats-comparisons';
import { compareVersions, type VersionComparisonQuery, type VersionCohortRow } from './versionComparison.js';

const day = 86_400_000;
const rate = { id: 'orders', kind: 'rate', direction: 'higher', unit: 'share', step: { event: 'order' }, windowMs: day } as const;
const input = {
    partition: 'shop', testId: 'purchase', round: 1, allocationRevision: 1, enrollmentStartsAt: 0,
    enrollmentEndsAt: day, evidenceEndsAt: 2 * day, readAt: 3 * day, state: 'running', mode: 'concurrent',
    versions: [{ version: 'A', share: 5000, needed: 100 }, { version: 'B', share: 3000, needed: 100 },
        { version: 'C', share: 2000, needed: 100 }],
    goal: rate, furtherGoals: [], limits: [], gaps: [],
} satisfies VersionComparisonQuery;

function row(version: string, assigned: number, successes: number): VersionCohortRow {
    return { at: 0, version, assigned, displayed: assigned, couldntShow: 0, waiting: 0,
        measures: [{ n: assigned, sum: successes, squares: successes, missing: 0 }] };
}

describe('visitor version comparison', () => {
    it('uses the best value per assigned visitor among qualifying versions and stops on a known gap', () => {
        const rows = [row('A', 5000, 150), row('B', 3000, 240), row('C', 2000, 200)];
        expect(compareVersions(input, rows)).toMatchObject({
            case: 'several-winners', keepVersion: 'C', qualifyingVersions: ['B', 'C'],
        });
        expect(compareVersions({ ...input, gaps: [{ reason: 'monthly-allowance', since: day }] }, rows))
            .toMatchObject({ case: 'missing-evidence', keepVersion: null });
    });

    it('shows the mean of known amounts and withholds a decision on incomplete evidence', () => {
        const goal = { ...rate, kind: 'amount', unit: 'EUR', valueProperty: 'amount' } as const;
        const versions = input.versions.slice(0, 2).map(version => ({ ...version, share: 5000 }));
        const rows = [row('A', 100, 0), row('B', 100, 0)].map((sample, index) => ({
            ...sample, measures: index === 0
                ? [{ n: 99, sum: 198, squares: 396, missing: 1 }]
                : [{ n: 100, sum: 700, squares: 5000, missing: 0 }],
        }));
        const query = { ...input, versions, goal, limits: [{ measure: goal, permittedWorsening: 0 }] };
        expect(compareVersions(query, rows.map(sample => ({ ...sample, measures: [...sample.measures, ...sample.measures] }))))
            .toMatchObject({ case: 'missing-evidence', keepVersion: null,
                goals: [{ versions: [{ n: 99, value: 2, range: null }, { n: 100, value: 7 }],
                    contrasts: [{ difference: null, range: null }] }],
                limits: [{ contrasts: [{ difference: null, range: null, judgment: 'uncertain' }] }],
            });
    });

    it('holds a decision when the display failed in both versions or latency was only partly measured', () => {
        const versions = input.versions.slice(0, 2).map(version => ({ ...version, share: 5000 }));
        const rates = [row('A', 1000, 30), row('B', 1000, 100)];
        expect(compareVersions({ ...input, versions }, rates.map(item => ({
            ...item, displayed: 0, couldntShow: item.assigned,
        })))).toMatchObject({ case: 'display-gap', keepVersion: null });
        const latency = { ...rate, kind: 'latency', summary: 'mean', unit: 'ms',
            valueProperty: 'ms', direction: 'lower' } as const;
        const samples = rates.map((item, index) => {
            const n = index ? 100 : 1000;
            const mean = index ? 300 : 500;
            return { ...item, measures: [{ n, sum: n * mean, squares: n * (mean ** 2 + 100), missing: 1000 - n }] };
        });
        expect(compareVersions({ ...input, versions, goal: latency }, samples))
            .toMatchObject({ case: 'missing-evidence', keepVersion: null });
    });

    it.each([
        { aShown: 1, bShown: 1000, resultCase: 'display-gap', keepVersion: null },
        { aShown: 1000, bShown: 1, resultCase: 'display-gap', keepVersion: null },
        { aShown: 1000, bShown: 1000, resultCase: 'one-winner', keepVersion: 'B' },
        { aShown: 999, bShown: 1000, resultCase: 'one-winner', keepVersion: 'B' },
    ])('compares display in both directions ($aShown and $bShown shown)', ({ aShown, bShown, resultCase, keepVersion }) => {
        const versions = input.versions.slice(0, 2).map(version => ({ ...version, share: 5000 }));
        const rows = [row('A', 1000, 0), row('B', 1000, 100)].map((sample, index) => {
            const displayed = index === 0 ? aShown : bShown;
            return { ...sample, displayed, couldntShow: 1000 - displayed };
        });
        expect(compareVersions({ ...input, versions }, rows)).toMatchObject({ case: resultCase, keepVersion });
    });

    it('says too few, not a display fault, when a test without an estimate got nobody', () => {
        const versions = input.versions.slice(0, 2).map(version => ({ ...version, share: 5000, needed: null }));
        const nobody = { ...input, versions };
        expect(compareVersions(nobody, [])).toMatchObject({ case: 'too-few', keepVersion: null });
        expect(compareVersions(nobody, [row('A', 1, 0)]).case).toBe('too-few');
        expect(compareVersions(nobody, [row('A', 3, 0), { ...row('B', 3, 0), displayed: 0, couldntShow: 3 }]).case)
            .toBe('display-gap');
    });

    it('uses an exact, two-sided arrival check and a Wilson difference at the rate boundary', () => {
        const two = { ...input, versions: input.versions.slice(0, 2).map(version => ({ ...version, share: 5000 })) };
        const small = compareVersions(two, [row('A', 60, 0), row('B', 40, 4)]);
        expect(small.arrival[0]?.pValue).toBeCloseTo(0.05688793364, 10);
        expect(small.case).toBe('too-few');
        const large = compareVersions(two, [row('A', 6000, 0), row('B', 4000, 0)]);
        expect(large.case).toBe('uneven');
        const withEnough = compareVersions(two, [row('A', 100, 0), row('B', 100, 5)]);
        const estimate = withEnough.goals[0]?.contrasts[0]?.range;
        expect(estimate?.lower).toBeCloseTo(0.01337, 3);
        expect(estimate?.upper).toBeCloseTo(0.0992, 3);
    });

    it('compares latency in milliseconds and can rule out, confirm or leave a guard uncertain', () => {
        const milliseconds = { ...rate, kind: 'latency', summary: 'mean', unit: 'ms',
            valueProperty: 'ms', direction: 'lower' } as const;
        const errors = { ...rate, id: 'errors', direction: 'lower' } as const;
        const versions = input.versions.slice(0, 2).map(version => ({ ...version, share: 5000 }));
        const limit = { measure: errors, permittedWorsening: 0.01 };
        const rows = (bErrors: number) => [row('A', 1000, 10), row('B', 1000, bErrors)].map((item, index) => {
            const mean = index === 0 ? 500 : 400;
            return { ...item, measures: [{ n: 1000, sum: mean * 1000, squares: 1000 * (mean ** 2 + 2500), missing: 0 },
                item.measures[0]!] };
        });
        const query = { ...input, versions, goal: milliseconds, limits: [limit] };
        expect(compareVersions(query, rows(10))).toMatchObject({ keepVersion: 'B',
            goals: [{ unit: 'ms', contrasts: [{ difference: -100 }] }], limits: [{ contrasts: [{ judgment: 'within' }] }] });
        expect(compareVersions(query, rows(20))).toMatchObject({ case: 'limit-uncertain', keepVersion: null });
        expect(compareVersions(query, rows(50))).toMatchObject({ case: 'limit-exceeded', keepVersion: null });
    });

    it('plans 80% power at the specified baselines and accounts for unequal shares and audience', () => {
        const estimate = (challengerRate: number, shares = [0.5, 0.5], participation = 1) =>
            planRateComparison({ baselineRate: 0.03, challengerRate, shares, participation, eligiblePerWeek: 1000 });
        for (const [challengerRate, expected] of [[0.05, 1200], [0.04, 4200], [0.033, 42000]] as const) {
            expect(estimate(challengerRate).needed[0]! / expected).toBeCloseTo(1, 1);
        }
        expect(estimate(0.05, [0.1, 0.9]).enrollmentWeeks / estimate(0.05).enrollmentWeeks).toBeGreaterThan(2.5);
        expect(estimate(0.05, [0.5, 0.5], 0.1).enrollmentWeeks / estimate(0.05).enrollmentWeeks).toBeCloseTo(10);
        expect(estimate(0.05, [0.34, 0.33, 0.33]).needed[0]).toBeGreaterThan(estimate(0.05).needed[0]!);
    });
});
