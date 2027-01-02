import { describe, expect, it } from 'vitest';

import { t } from '@/text';

import { TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/database-protocol';
import { bindDeploymentVersionComparisonV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';

import type { TestPlan, TestTraffic } from './testPlan';

import { estimateTest, testSizingUnavailable } from './testEstimate';
import { measureFigure } from './testReading';
import { NO_VISITOR_CHOICES, pickedVisitorWords, shareWords, testVisitorItems } from './testVisitorItems';
import { prepareDeploymentTestStart } from './testStartComparison';

const plan: TestPlan = {
    goal: { event: 'purchase', title: 'Completed order', condition: { key: 'paid', value: true, title: 'Paid' }, count: 'once', withinDays: 2 },
    also: [{ event: 'signup', title: 'Created account' }],
    limits: [{ id: 'errors', title: 'Failed payment', kind: 'errors', event: 'payment_failed', allowed: 2 }],
    participation: 100, smallest: 5, startsAtMs: null, weeks: 4, decides: 'numbers',
};
const traffic: TestTraffic = { visitorsPerWeek: 1000, goalRate: 3, keepsDays: 90 };

describe('planning a counted deployment test', () => {
    it('needs about 1,200 visitors per equal arm and about three times the enrollment for 10/90', () => {
        const even = estimateTest(plan, [50, 50], traffic)!;
        const uneven = estimateTest(plan, [10, 90], traffic)!;
        expect(even.needed).toBeGreaterThan(1100);
        expect(even.needed).toBeLessThan(1300);
        expect(uneven.weeks / even.weeks).toBeGreaterThan(2.5);
        expect(uneven.weeks / even.weeks).toBeLessThan(3.5);
        expect(estimateTest(plan, [50, 50], { ...traffic, goalRate: null })).toBeNull();
        expect(estimateTest({ ...plan, smallest: 3 }, [50, 50], traffic)).toBeNull();
    });

    it('reports the harm a rate limit can rule out at the weakest comparison', () => {
        const even = estimateTest(plan, [50, 50], traffic)!;
        expect(even.surest.errors).toBeGreaterThan(3);
        expect(even.surest.errors).toBeLessThan(4);
        const speed = { id: 'speed', title: 'Loading speed', kind: 'speed', event: null, allowed: 200 } as const;
        expect(estimateTest({ ...plan, limits: [...plan.limits, speed] }, [50, 50], traffic)?.surest.speed).toBeUndefined();
    });

    it('starts a frequency goal on chosen dates while reporting why it has no visitor target', () => {
        const frequency = { ...plan, goal: { ...plan.goal, count: 'often' as const } };
        expect(testSizingUnavailable(frequency)).toEqual([{ measure: 'goal', reason: 'frequency-moments' }]);
        expect(estimateTest(frequency, [50, 50], traffic)).toBeNull();
        const shares = [{ versionId: 'original', percent: 50 }, { versionId: 'challenger', percent: 50 }];
        const now = Date.UTC(2026, 11, 26);
        expect(prepareDeploymentTestStart(frequency, shares, null, now)).toMatchObject({
            dates: { startsAtMs: now, newVisitorsUntilMs: now + 28 * 86_400_000 },
            decision: 'automatic',
            comparison: {
                versions: [{ version: 'original', share: 5000, needed: null }, { version: 'challenger', share: 5000, needed: null }],
                goal: { kind: 'frequency', step: { event: 'purchase', propertyFilter: { key: 'paid', value: true } } },
            },
        });
        expect(prepareDeploymentTestStart({ ...frequency, weeks: null }, shares, traffic, now)).toBeNull();
        expect(prepareDeploymentTestStart(frequency, [{ versionId: 'original', percent: 100 }], traffic, now)).toBeNull();
    });

    it('starts with a latency limit when its sizing moments are unavailable and preserves the millisecond measure', () => {
        const speed = { id: 'speed', title: 'Loading speed', kind: 'speed' as const, event: 'page_rendered', valueProperty: 'durationMs', allowed: 200 };
        const withSpeed = { ...plan, limits: [...plan.limits, speed] };
        expect(testSizingUnavailable(withSpeed)).toEqual([{ measure: 'limit', limitId: 'speed', reason: 'latency-moments' }]);
        const shares = [{ versionId: 'a', percent: 50 }, { versionId: 'b', percent: 50 }];
        const now = Date.UTC(2026, 11, 26);
        expect(prepareDeploymentTestStart(withSpeed, shares, traffic, now)).toMatchObject({
            comparison: { limits: [expect.any(Object), {
                measure: { kind: 'latency', unit: 'ms', direction: 'lower', summary: 'mean',
                    step: { event: 'page_rendered' }, valueProperty: 'durationMs' },
                permittedWorsening: 200,
            }] },
        });
        expect(prepareDeploymentTestStart({ ...withSpeed, limits: [{ ...speed, event: null }] }, shares, traffic, now))
            .toMatchObject({ comparison: { limits: [{ measure: { kind: 'latency', step: null, valueProperty: null } }] } });
    });

    it('keeps authored limit identifiers out of the hosted plan and keys their private titles by slot', () => {
        const privateEventLimit = { id: 'event:internal_checkout', title: 'Internal checkout', kind: 'event' as const,
            event: 'internal_checkout', allowed: 2 };
        const shares = [{ versionId: 'original', percent: 50 }, { versionId: 'challenger', percent: 50 }];
        const draft = prepareDeploymentTestStart({ ...plan, limits: [...plan.limits, privateEventLimit] }, shares, traffic, Date.UTC(2026, 11, 26))!;
        expect(draft.comparison.goal).toMatchObject({ id: 'goal', unit: 'rate' });
        expect(draft.comparison.furtherGoals).toMatchObject([{ id: 'exploratory:0', unit: 'rate' }]);
        expect(draft.comparison.limits.map(({ measure }) => ({ id: measure.id, unit: measure.unit }))).toEqual([
            { id: 'limit:0', unit: 'rate' }, { id: 'limit:1', unit: 'rate' },
        ]);
        expect(draft.measures['limit:1']?.title).toBe('Internal checkout');
    });

    it('binds original and challenger shares and per-arm targets to the admitted round', () => {
        const now = Date.UTC(2026, 11, 26);
        const draft = prepareDeploymentTestStart(plan, [{ versionId: 'original', percent: 10 }, { versionId: 'challenger', percent: 90 }], traffic, now)!;
        const comparison = bindDeploymentVersionComparisonV1(draft.comparison, {
            testId: 'home-id', round: 2, allocationRevision: 7, startedAtMs: now + 800,
            newVisitorsUntilMs: draft.dates.newVisitorsUntilMs, resultOnMs: draft.dates.resultOnMs,
        });
        expect(draft.decision).toBe('automatic');
        expect(comparison).toMatchObject({
            testId: 'home-id', round: 2, allocationRevision: 7, enrollmentStartsAt: now + 800,
            enrollmentEndsAt: now + 28 * 86_400_000, evidenceEndsAt: now + 30 * 86_400_000,
            versions: [{ version: 'original', share: 1000 }, { version: 'challenger', share: 9000 }],
            goal: { kind: 'rate', step: { event: 'purchase', propertyFilter: { key: 'paid', value: true } }, windowMs: 2 * 86_400_000 },
            limits: [{ permittedWorsening: 0.02 }],
        });
        expect(Math.abs(comparison.versions[0]!.needed! * 9 - comparison.versions[1]!.needed!)).toBeLessThan(9);
        expect(TELEMETRY_ANALYTICS_SCHEMAS_V1.versionComparison.input.parse({ ...comparison, serverId: 'server', environmentId: 'env' }))
            .toMatchObject({ goal: comparison.goal, versions: comparison.versions });
        expect(draft.measures[comparison.goal.id]?.title).toBe('Completed order');
        expect(prepareDeploymentTestStart(null, [], null, now)).toBeNull();
    });
});

it('offers nobody on a computer for a rule that is only for phones', () => {
    const { items } = testVisitorItems(plan, NO_VISITOR_CHOICES, [], { words: 'people on phones', visitors: [{ device: 'phones' }] });
    expect(items).toEqual([{ id: '', title: 'people on phones', checked: true }]);
});

it('checks who takes part, also among the other sources, and only them', () => {
    const sources = ['a.example', 'b.example', 'c.example', 'd.example', 'e.example'].map((source) => ({ visitors: { source }, share: null }));
    const checkedFor = (chosen: Parameters<typeof testVisitorItems>[0]) => {
        const { items } = testVisitorItems(chosen, { ...NO_VISITOR_CHOICES, source: { choices: sources, nextOffset: 5 } }, [{ id: 'trade', name: 'Trade customers' }]);
        return items.flatMap((item) => [item, ...(item.submenu?.items ?? [])]).filter((item) => item.checked).map((item) => item.title);
    };
    expect(checkedFor({})).toEqual([t('visitorVersions.withEverybody')]);
    expect(checkedFor({ visitors: { device: 'phones' } })).toEqual([t('visitorVersions.peopleOnPhones')]);
    expect(checkedFor({ visitors: { source: 'e.example' } })).toEqual([t('visitorVersions.comesFrom', { source: 'e.example' })]);
    expect(checkedFor({ groupIds: ['trade'] })).toEqual(['Trade customers']);
    expect(checkedFor({ groupIds: ['trade', 'news'] })).toEqual([]);
});

it('hides Environment hosts in paginated sources and retains the other shares and saved audience words', () => {
    const own = { source: 'site.example' };
    const custom = { source: 'shop.example' };
    const external = { source: 'google.com' };
    const { items, more } = testVisitorItems({ visitors: own }, {
        ...NO_VISITOR_CHOICES,
        source: { choices: [{ visitors: own, share: 67 }, { visitors: external, share: 22 }, { visitors: custom, share: 11 }], nextOffset: 3 },
    }, [], undefined, new Set([own.source, custom.source]));
    const all = items.flatMap(item => [item, ...(item.submenu?.items ?? [])]);
    expect(all.map(item => item.id)).not.toContain('#source:site.example');
    expect(all.map(item => item.id)).not.toContain('#source:shop.example');
    expect(all).toContainEqual(expect.objectContaining({ id: '#source:google.com', subtitle: shareWords(22) }));
    expect(more('#more:source')).toEqual({ dimension: 'source', offset: 3 });
    expect(pickedVisitorWords(own)).toBe(t('visitorVersions.comesFrom', { source: 'site.example' }));
});

it('starts an amount per visitor without inventing a target and sends its numeric property to the comparison', () => {
    const amount = { ...plan, goal: { ...plan.goal, count: 'amount' as const, valueProperty: 'total', unit: 'EUR', direction: 'higher' as const } };
    expect.soft(testSizingUnavailable(amount)).toEqual([{ measure: 'goal', reason: 'amount-moments' }]);
    expect.soft(estimateTest(amount, [50, 50], traffic)).toBeNull();
    const shares = [{ versionId: 'original', percent: 50 }, { versionId: 'challenger', percent: 50 }];
    const started = prepareDeploymentTestStart(amount, shares, traffic, Date.UTC(2026, 11, 26))!;
    expect.soft(started.comparison.goal).toMatchObject({
        kind: 'amount', valueProperty: 'total', unit: 'EUR', direction: 'higher', step: { event: 'purchase', propertyFilter: { key: 'paid', value: true } },
    });
    expect.soft(started.comparison.versions.map(version => version.needed)).toEqual([null, null]);
    // A number without a currency goes without the name somebody gave it.
    const plain = prepareDeploymentTestStart({ ...amount, goal: { ...amount.goal, unit: 'total' } }, shares, traffic, Date.UTC(2026, 11, 26))!.comparison.goal;
    expect.soft(plain.unit).toBe('amount');
    expect(measureFigure('amount', plain.unit, 12)).toBe('12');
});
