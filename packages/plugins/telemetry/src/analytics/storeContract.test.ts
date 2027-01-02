import { AnalyticsVersionComparisonResultV1Schema } from '../../../../protocol/src/deployments/telemetryAnalyticsV1.js';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPostgresqlObservationNormalizer } from '@happier-dev/databases/postgresql';
import { TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/database-protocol';
import { ANALYTICS_DIRECT_SOURCE_KEY } from '@happier-dev/analytics/attribution';
import { PAGE_EVENT_MISSING_ANALYTICS_NAME_V1 } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';
import { readPostSiteVisits } from '../../../social/src/posting.js';
import { scheduledPosts } from '../../../social/src/postRecords.js';
import { readWeeklyLearningDocument } from '../../../social/src/workflows.js';
import { startOtlpReceiver } from '../otlp/receiver.js';
import { createCaptureSqliteWalFixture } from '../testing/sqlite.js';
import { createClickHouseAnalyticsStore } from './clickhouseStore.js';
import { readAnalyticsFunnel } from './funnels.js';
import { createAnalyticsEventNormalizer, parseAnalyticsIngestBatch } from './ingest.js';
import { analyticsDatabaseDefinition, createSqliteAnalyticsStore } from './sqliteStore.js';
import type { AnalyticsEventV1, AnalyticsStore } from './types.js';
import type { VersionComparisonQuery } from './versionComparison.js';

const minute = 60_000;
const dayMs = 86_400_000;
const now = Date.UTC(2026, 11, 2, 12);
const start = now - minute;
const quote = "Pro'\\tier\t\n";
const planKey = "plan'\\tier";
const events: AnalyticsEventV1[] = [
    { id: 'outside', at: now - 31 * minute, name: '$pageview', path: '/old', actorId: 'old' },
    { id: 'a', at: start, name: '$pageview', path: '/first', actorId: 'one', referrer: 'https://example.test/a',
        utm_source: 'search', utm_medium: 'cpc', utm_campaign: 'launch', device: 'mobile', browser: 'Safari', os: 'iOS',
        serviceName: 'shop', serviceVersion: 'v1', properties: { [planKey]: quote, enabled: true } },
    { id: 'b', at: start + 5, name: 'buy', actorId: 'two' },
    { id: 'c', at: start + 10, name: '$pageview', path: '/last', actorId: 'one', serviceName: 'shop',
        serviceVersion: 'v2', properties: { enabled: 1 } },
    { id: 'd', at: start + 17, name: 'buy', actorId: 'one', properties: { enabled: 'true' } },
    { id: 'e', at: start + 25, name: '$pageview', path: '/other', actorId: 'two' },
    { id: 'f', at: start + 30, name: '$pageview', path: '/other', actorId: 'three' },
    { id: 'g', at: start + 50, name: 'buy', actorId: 'three' },
    { id: 'h', at: start + 55, name: '$pageview', path: '' },
    { id: 'i', at: start + 60, name: 'buy' },
    { id: 'future', at: now, name: 'excluded' },
];

type StoreFixture = { store: AnalyticsStore; published: string[]; dispose(): Promise<void>; queryCount(): number; statelessDuplicateIngest?: boolean };
function storeContract(open: () => Promise<StoreFixture>) {
    let fixture: StoreFixture;
    let partition: string;
    let other: string;
    const window = () => ({ partition, since: start, until: now });
    const row = (key: string, count = 1, actors: number | null = 1) => ({ key, events: count, uniqueActors: actors });

    beforeEach(async () => {
        partition = `contract:${randomUUID()}`;
        other = `${partition}:other`;
        fixture = await open();
    });
    afterEach(async () => {
        if (!fixture) return;
        try {
            await fixture.store.clear(partition);
            await fixture.store.clear(other);
        } finally {
            await fixture.dispose();
        }
    });

    it('reads one true seven-day funnel for each daily close', async () => {
        const { store } = fixture;
        const since = Date.UTC(2026, 10, 4);
        const steps = [{ event: 'view' }, { event: 'checkout' }];
        await store.ingest(partition, [
            { id: 'one-view', at: since + 1, name: 'view', actorId: 'one' },
            { id: 'one-buy', at: since + 6 * dayMs + 1, name: 'checkout', actorId: 'one' },
            ...Array.from({ length: 19 }, (_, i) => ({
                id: `view-${i}`, at: since + (i + 1) * dayMs + 1, name: 'view', actorId: `visitor-${i}`,
            })),
            { id: 'return-view', at: since + dayMs + 2, name: 'view', actorId: 'visitor-0' },
            { id: 'two-buy', at: since + 7 * dayMs + 1, name: 'checkout', actorId: 'visitor-0' },
        ]);
        const read = async (closes: number) => {
            const first = fixture.queryCount();
            const result = await readAnalyticsFunnel(store, {
                partition, steps, since, until: since + (closes + 6) * dayMs, rollingWindowDays: 7,
                ...(closes === 2 ? { bucketMs: dayMs, comparisonBucketMs: 2 * dayMs } : { comparisonBucketMs: dayMs }),
            });
            expect(fixture.queryCount() - first).toBe(1);
            return result;
        };
        expect((await read(2)).conversionBuckets).toEqual([
            { at: since, conversionFromStart: 1 / 7, sampleCount: 7 },
            { at: since + dayMs, conversionFromStart: 1 / 7, sampleCount: 7 },
        ]);
        expect((await read(20)).conversionBuckets).toHaveLength(20);
    });

    it('reports daily bot visits without adding them to product analytics or setup status', async () => {
        const { store } = fixture;
        const midnight = Date.UTC(2026, 11, 2);
        const input = { partition, since: midnight - minute, until: midnight + minute, limit: 10 };
        const bot = (id: string, at: number, family = 'googlebot', purpose = 'traditional_search') =>
            ({ id, at, name: '$bot_visit', properties: { family, purpose } });
        const first = bot('one', midnight);
        await store.ingest(partition, [bot('prior', midnight - 1), first, bot('two', midnight + 1),
            bot('three', midnight + 2, 'gptbot', 'training'), bot('excluded', input.until)]);
        await store.ingest(partition, [first]);
        await store.ingest(other, [bot('other-site', midnight)]);

        const expected = [
            { at: midnight - dayMs, family: 'googlebot', purpose: 'traditional_search', count: 1 },
            { at: midnight, family: 'googlebot', purpose: 'traditional_search', count: 2 },
            { at: midnight, family: 'gptbot', purpose: 'training', count: 1 },
        ];
        expect(await store.queryBotTraffic({ ...input, limit: 2 })).toEqual({ rows: expected.slice(0, 2), hasMore: true });
        expect(await store.queryBotTraffic({ ...input, limit: 2, offset: 2 })).toEqual({ rows: expected.slice(2), hasMore: false });
        expect(await store.lastSampleAt(partition)).toBeNull();

        await store.ingest(partition, [{ id: 'human', at: midnight, name: '$pageview', path: '/shop', actorId: 'visitor' }]);
        expect(await store.queryTrend({ ...input, bucketMs: minute })).toMatchObject({ totalEvents: 1, uniqueActors: 1 });
        expect(await store.queryTrend({ ...input, bucketMs: minute, event: '$bot_visit' })).toMatchObject({ totalEvents: 0 });
        expect(await store.listCatalog({ ...input, kind: 'names' })).toEqual({ events: [{ name: '$pageview', count: 1 }], hasMore: false });
        expect(await store.exportEvents(input)).toMatchObject({ events: [{ id: 'human' }], hasMore: false });
        expect((await store.queryLive({ partition, until: input.until })).recentEvents).toMatchObject([{ id: 'human' }]);

        await store.clear(other);
        expect(await store.queryBotTraffic({ ...input, partition: other })).toEqual({ rows: [], hasMore: false });
    });

    it('ingests once per event ID, reports the accepted count and publishes only changes', async () => {
        const { store, published, statelessDuplicateIngest } = fixture;
        const [first, second] = events.slice(1, 3) as [AnalyticsEventV1, AnalyticsEventV1];
        expect(await store.ingest(partition, [])).toEqual({ accepted: 0 });
        expect(await store.ingest(partition, [first, { ...first, name: 'duplicate' }, second])).toEqual({ accepted: 2 });
        expect(await store.ingest(partition, [{ ...first, at: now, name: 'retry' }])).toEqual({
            accepted: statelessDuplicateIngest ? 1 : 0,
        });
        expect(await store.ingest(other, [first])).toEqual({ accepted: 1 });
        expect(published).toEqual(statelessDuplicateIngest ? [partition, partition, other] : [partition, other]);
        expect(await store.lastSampleAt(partition)).toBe(second.at);
        expect(await store.lastSampleAt(other)).toBe(first.at);
        expect(await store.queryTrend({ ...window(), bucketMs: minute })).toEqual({
            totalEvents: 2, uniqueActors: 2, buckets: [{ at: start, events: 2, uniqueActors: 2 }],
        });
    });

    it('reads the displayed flag cohorts in the requested revision range and carries gaps', async () => {
        const { store } = fixture;
        const signal = (id: string, version: string, visitorId: string, at: number,
            outcome?: 'assigned' | 'shown' | 'couldnt_show', revision = 4, name = '$version', key = 'checkout') => ({
            id, name, at, versionContext: [{ kind: 'flag' as const, key, revision, version, visitorId, outcome }],
        });
        await store.ingest(partition, [
            signal('bad-show', 'bad', 'bad-visitor', start + 1, 'shown'),
            signal('bad-repeat', 'bad', 'bad-visitor', start + 2, 'shown', 5),
            ...Array.from({ length: 9 }, (_, i) => [
                signal(`good-show-${i}`, 'good', `visitor-${i}`, start + 1, 'shown'),
                signal(`good-buy-${i}`, 'good', `visitor-${i}`, start + 3, undefined, 4, 'buy'),
            ]).flat(),
            signal('unshown-answer', 'bad', 'unshown', start + 1, 'assigned'),
            signal('unshown-buy', 'bad', 'unshown', start + 3, undefined, 4, 'buy'),
            signal('old-show', 'bad', 'old', start + 1, 'shown', 3),
            signal('old-buy', 'bad', 'bad-visitor', start + 3, undefined, 3, 'buy'),
            signal('other-flag', 'bad', 'wrong-flag', start + 1, 'shown', 4, '$version', 'upsell'),
            signal('before-show', 'bad', 'bad-visitor', start, undefined, 4, 'buy'),
            signal('after-window', 'bad', 'bad-visitor', now, undefined, 5, 'buy'),
            signal('failed', 'bad', 'failed', start + 1, 'couldnt_show'),
            signal('failed-buy', 'bad', 'failed', start + 3, undefined, 4, 'buy'),
        ]);
        const scope = { key: 'checkout', firstRevision: 4, lastRevision: 5 };
        const gap = { reason: 'collector-away' as const, since: start + 10 };
        const result = await store.queryVersionComparison({
            partition, flag: scope, readAt: now, enrollmentStartsAt: start, enrollmentEndsAt: now, evidenceEndsAt: now,
            versions: [{ version: 'good' }, { version: 'bad' }],
            goal: { id: 'buy', kind: 'rate', direction: 'higher', unit: 'share', step: { event: 'buy' }, windowMs: minute },
            furtherGoals: [], limits: [], gaps: [gap],
        });
        expect(result).toMatchObject({
            flag: scope, gaps: [gap],
            versions: [{ version: 'good', displayed: 9, couldntShow: 0 }, { version: 'bad', displayed: 1, couldntShow: 1 }],
            goals: [{ versions: [{ version: 'good', n: 9, value: 1 }, { version: 'bad', n: 1, value: 0 }] }],
        });
    });

    it.each([
        { total: 14, errors: 5, judgment: 'worse' },
        { total: 3, errors: 0, judgment: 'uncertain' },
    ])('judges a rollout guard for $errors of $total visitors without whole-site errors', async ({ total, errors, judgment }) => {
        const { store } = fixture;
        const visits = (version: string, count: number, failed: number): AnalyticsEventV1[] =>
            Array.from({ length: count }, (_, index) => {
                const visitorId = version + index;
                const context = { kind: 'flag' as const, key: 'checkout', revision: 4, version, visitorId };
                const shown = { id: visitorId, name: '$version', at: start + 1,
                    versionContext: [{ ...context, outcome: 'shown' as const }] };
                const error = { id: visitorId + '-error', name: 'failed', at: start + 2, versionContext: [context] };
                return index < failed ? [shown, error] : [shown];
            }).flat();
        await store.ingest(partition, [...visits('old', 1310, 6), ...visits('new', total, errors)]);
        const input = {
            partition, flag: { key: 'checkout', firstRevision: 4, lastRevision: 4 },
            readAt: now, enrollmentStartsAt: start, enrollmentEndsAt: now, evidenceEndsAt: now,
            versions: [{ version: 'old' }, { version: 'new' }], furtherGoals: [],
            gaps: [{ reason: 'rollback' as const, since: start + 10 }],
        };
        const before = fixture.queryCount();
        const reading = await store.queryVersionComparison({ ...input, limits: [{ permittedWorsening: 0,
            measure: { id: 'errors', direction: 'lower', unit: 'share', kind: 'rate', step: { event: 'failed' }, windowMs: minute },
        }] });
        expect(fixture.queryCount() - before).toBe(1);
        expect(reading).toMatchObject({ gaps: input.gaps,
            limits: [{ judgment, versions: [{ version: 'old', n: 1310, value: 6 / 1310 },
                { version: 'new', n: total, value: errors / total }] }],
        });
        expect(await store.queryVersionComparison({ ...input, limits: [] })).toMatchObject({
            versions: [{ version: 'old', displayed: 1310 }, { version: 'new', displayed: total }],
            limits: [],
        });
    });

    it('attributes accepted events across midnight and sign-in once per test and excludes the exact cutoff', async () => {
        const { store } = fixture;
        const midnight = Date.UTC(2026, 11, 2);
        const first = midnight - 10;
        const context = (testId: string, visitorId: string, version: string, outcome?: 'assigned' | 'shown' | 'couldnt_show', allocationRevision = 1) =>
            ({ kind: 'test' as const, testId, visitorId, version, round: 1, allocationRevision, outcome });
        const a = (outcome?: 'assigned' | 'shown' | 'couldnt_show') => context('checkout', 'v1', 'B', outcome);
        const b = (outcome?: 'assigned' | 'shown' | 'couldnt_show') => context('upsell', 'v2', 'B', outcome);
        const original = context('checkout', 'other', 'A', 'assigned');
        const order = { id: 'order', at: first + 19, name: 'buy', actorId: 'signed-in',
            properties: { amount: 12, paid: true }, versionContext: [a(), b()] };
        await store.ingest(partition, [
            { id: 'assign', at: first, name: '$version', versionContext: [a('assigned'), b('assigned')] },
            { id: 'show', at: first + 1, name: '$version', versionContext: [a('shown'), b('shown')] },
            { id: 'other', at: first + 1, name: '$version', actorId: 'untouched', versionContext: [original] },
            { id: 'order-before-assignment', at: first - 1, name: 'buy', properties: { amount: 400, paid: true }, versionContext: [a(), b()] },
            order,
            { ...order, id: 'at-cutoff', at: first + 20, properties: { amount: 500, paid: true } },
            { ...order, id: 'wrong-scalar', properties: { amount: 200, paid: 1 } },
            { ...order, id: 'new-revision', versionContext: [context('checkout', 'v1', 'B', undefined, 2)] },
        ]);
        await store.ingest(partition, [order]);
        await store.ingest(other, [order]);
        const input = {
            partition, testId: 'checkout', round: 1, allocationRevision: 1,
            enrollmentStartsAt: first - 2, enrollmentEndsAt: midnight, evidenceEndsAt: midnight + 50,
            readAt: midnight + 50, state: 'running' as const, mode: 'concurrent' as const,
            versions: [{ version: 'A', share: 5000, needed: 1 }, { version: 'B', share: 5000, needed: 1 }],
            goal: { id: 'amount', kind: 'amount' as const, unit: 'EUR', direction: 'higher' as const, windowMs: 20,
                valueProperty: 'amount', step: { event: 'buy', propertyFilter: { key: 'paid', value: true } } },
            furtherGoals: [], limits: [], gaps: [],
        };
        const checkout = await store.queryVersionComparison(input);
        expect(checkout.cohorts).toMatchObject([
            { at: midnight - dayMs, versions: [{ version: 'A', assigned: 1, waiting: 0 }, { version: 'B', assigned: 1, waiting: 0 }] },
        ]);
        expect(checkout.versions).toMatchObject([
            { version: 'A', assigned: 1, displayed: 0, unreported: 1 },
            { version: 'B', assigned: 1, displayed: 1, unreported: 0 },
        ]);
        expect(checkout.goals[0]?.versions).toMatchObject([{ value: 0 }, { value: 12 }]);
        const upsell = await store.queryVersionComparison({ ...input, testId: 'upsell' });
        expect(upsell.goals[0]?.versions[1]).toMatchObject({ value: 12 });
        const early = await store.queryVersionComparison({ ...input, readAt: midnight });
        expect(early.cohorts[0]?.versions).toMatchObject([{ waiting: 1 }, { waiting: 1 }]);
        expect(early.case).toBe('last-visitors');

        expect(await store.deleteActor(partition, 'signed-in')).toEqual({ deleted: 7 });
        expect(await store.exportEvents({ partition, since: first - 2, until: input.evidenceEndsAt, limit: 20 }))
            .toMatchObject({ events: [{ id: 'other' }] });
        expect(await store.exportEvents({ partition: other, since: first - 2, until: input.evidenceEndsAt, limit: 20 }))
            .toMatchObject({ events: [{ id: 'order' }] });
        expect(checkout.goals[0]?.versions[1]).toMatchObject({ value: 12 });
    });

    it('reports when all arrivals for a test goal or limit lack version context', async () => {
        const { store } = fixture;
        const test = { kind: 'test' as const, testId: 'checkout', round: 1, allocationRevision: 1 };
        const assignment = (version: string) => ({ ...test, version, visitorId: version });
        const input = {
            ...test, partition, enrollmentStartsAt: start, enrollmentEndsAt: start + 30,
            evidenceEndsAt: start + 50, readAt: start + 50, state: 'running' as const, mode: 'concurrent' as const,
            versions: [{ version: 'A', share: 5000, needed: 1 }, { version: 'B', share: 5000, needed: 1 }],
            goal: { id: 'orders', kind: 'rate' as const, unit: 'share', direction: 'higher' as const,
                step: { event: 'order_confirmed' }, windowMs: 40 },
            furtherGoals: [], gaps: [],
            limits: [{ permittedWorsening: 0.1, measure: { id: 'errors', kind: 'rate' as const, unit: 'share',
                direction: 'lower' as const, step: { event: 'failed', propertyFilter: { key: 'checkout', value: true } }, windowMs: 40 } }],
        };
        const read = async () => {
            const before = fixture.queryCount();
            const result = await store.queryVersionComparison(input);
            expect(fixture.queryCount() - before).toBe(1);
            return AnalyticsVersionComparisonResultV1Schema.parse(JSON.parse(JSON.stringify(result)));
        };
        await store.ingest(partition, ['A', 'B'].flatMap(version => (['assigned', 'shown'] as const).map((outcome, i) => ({
            id: version + outcome, at: start + i + 1, name: '$version', actorId: version,
            versionContext: [{ ...assignment(version), outcome }],
        }))));
        const absent = await read();
        expect(absent.versions.map(row => row.assigned)).toEqual([1, 1]);
        expect(absent.goals[0]?.unversionedEvents).toBeUndefined();
        expect(absent.limits[0]?.unversionedEvents).toBeUndefined();
        expect(absent.case).toBe('too-close');
        const orders = Array.from({ length: 3 }, (_, i) =>
            ({ id: 'order-' + i, at: start + 10 + i, name: 'order_confirmed', actorId: 'B' }));
        await store.ingest(partition, [
            ...orders, { ...orders[0]!, id: 'at-cutoff', at: input.evidenceEndsAt },
            { id: 'checkout-failed', at: start + 15, name: 'failed', properties: { checkout: true } },
            { id: 'other-failed', at: start + 15, name: 'failed', properties: { checkout: false } },
        ]);
        await store.ingest(other, [{ ...orders[0]!, versionContext: [assignment('B')] }]);
        const missing = await read();
        expect(missing).toMatchObject({ case: 'missing-evidence', keepVersion: null });
        expect(missing.goals[0]).toMatchObject({ unversionedEvents: 3, versions: [{ value: null }, { value: null }] });
        expect(missing.limits[0]).toMatchObject({ unversionedEvents: 1 });
        await store.ingest(partition, [{ ...orders[0]!, id: 'with-version', versionContext: [assignment('B')] }]);
        const onlyLimitMissing = await read();
        expect(onlyLimitMissing).toMatchObject({ case: 'missing-evidence', keepVersion: null });
        expect(onlyLimitMissing.goals[0]?.unversionedEvents).toBeUndefined();
        expect(onlyLimitMissing.limits[0]?.unversionedEvents).toBe(1);
        await store.ingest(partition, [{ id: 'tagged-error', at: start + 17, name: 'failed', properties: { checkout: true },
            versionContext: [{ kind: 'flag', key: 'other-flag', revision: 1, version: 'on' }] }]);
        const mixed = await read();
        expect(mixed.goals[0]?.unversionedEvents).toBeUndefined();
        expect(mixed.goals[0]?.versions).toMatchObject([{ value: 0 }, { value: 1 }]);
        expect(mixed.limits[0]?.unversionedEvents).toBeUndefined();
    });

    it('keeps a page event gap with the visitor who saw it', async () => {
        const { store } = fixture;
        const assignedAt = now - 2 * dayMs;
        const context = (version: string, index: number) => ({
            kind: 'test' as const, testId: 'checkout', round: 1, allocationRevision: 1, version, visitorId: version + index,
        });
        const at = (index: number) => assignedAt + (index < 6 ? 0 : dayMs);
        const event = (id: string, name: string, version: string, index: number, when = at(index) + 1): AnalyticsEventV1 => ({
            id, name, at: when, versionContext: [context(version, index)],
        });
        const report = (id: string, name = 'buy', when?: number, index = 0): AnalyticsEventV1 => ({
            ...event(id, PAGE_EVENT_MISSING_ANALYTICS_NAME_V1, 'A', index, when),
            properties: { ruleId: 'buy-button', event: name, path: '/checkout' },
        });
        await store.ingest(partition, ['A', 'B'].flatMap(version =>
            Array.from({ length: 12 }, (_, i) => {
                const visit = event(version + i, '$version', version, i, at(i));
                return [
                    { ...visit, device: 'mobile', browser: i < 6 ? 'Safari' : 'Chrome',
                        versionContext: [{ ...context(version, i), outcome: 'assigned' as const }] },
                    { ...visit, id: visit.id + '-shown', versionContext: [{ ...context(version, i), outcome: 'shown' as const }] },
                    ...(version === 'B' ? [event(visit.id + '-buy', 'buy', version, i)] : []),
                ];
            }).flat()));
        const goal = { id: 'buy-rate', kind: 'rate', direction: 'higher', unit: 'share', step: { event: 'buy' }, windowMs: minute } as const;
        const frequency = { ...goal, id: 'buy-frequency', kind: 'frequency', unit: 'events' } as const;
        const input = {
            partition, testId: 'checkout', round: 1, allocationRevision: 1, readAt: now,
            enrollmentStartsAt: assignedAt - minute, enrollmentEndsAt: now - minute, evidenceEndsAt: now,
            state: 'running' as const, mode: 'concurrent' as const,
            versions: ['A', 'B'].map(version => ({ version, share: 5000, needed: 12 })),
            goal, furtherGoals: [frequency], limits: [], gaps: [],
        };
        const read = async () => {
            const before = fixture.queryCount();
            const result = await store.queryVersionComparison(input);
            expect(fixture.queryCount() - before).toBe(1);
            return result;
        };
        const zero = { case: 'one-winner', keepVersion: 'B', goals: [{ versions: [{ value: 0 }, { value: 1 }] }, {}] };
        expect(await read()).toMatchObject(zero);
        await store.ingest(partition, [
            report('wrong-event', 'refund'), report('before', 'buy', assignedAt - 1), report('past-window', 'buy', assignedAt + minute),
            { ...report('wrong-test'), versionContext: [{ ...context('A', 0), testId: 'other' }] },
            { ...report('wrong-round'), versionContext: [{ ...context('A', 0), round: 2 }] },
            { ...report('wrong-version'), versionContext: [{ ...context('A', 0), version: 'B' }] },
            { ...report('unassigned'), versionContext: [context('A', 100)] },
            { ...report('old-report'), properties: { ruleId: 'buy-button' } },
        ]);
        expect(await read()).toMatchObject(zero);

        await store.ingest(partition, [report('missing')]);
        const partial = [{ n: 11, value: 0, range: null }, { n: 12, value: 1 }];
        const missing = await read();
        expect.soft(missing).toMatchObject({ case: 'missing-evidence', keepVersion: null });
        expect.soft(missing.goals.map(({ versions, series }) => ({ versions, series }))).toMatchObject([
            { versions: partial, series: [{ versions: [{ n: 5, value: 0, range: null }, { n: 6, value: 1 }] }, { versions: partial }] },
            { versions: partial },
        ]);
        const group = await store.queryVersionComparison({ ...input, visitorGroup: 'phones' });
        expect.soft(group.goals[0]?.versions).toMatchObject(partial);
        const breakdown = () => store.queryVersionBreakdown({ ...input, dimension: 'browser', limit: 10 });
        expect.soft(await breakdown()).toMatchObject({ rows: [
            { key: 'Chrome', versions: [{ value: 0 }, { value: 1 }] },
            { key: 'Safari', versions: [{ value: 0 }, { value: 1 }] },
        ] });

        await store.ingest(partition, Array.from({ length: 12 }, (_, i) => report('all-missing-' + i, 'subscribe', undefined, i)));
        const allMissing = await store.queryVersionComparison({ ...input, goal: { ...goal, step: { event: 'subscribe' } } });
        expect.soft(allMissing).toMatchObject({ case: 'missing-evidence', keepVersion: null,
            goals: [{ versions: [{ n: 0, value: null, range: null }, { n: 12, value: 0 }] }, {}] });

        await store.ingest(partition, [event('someone-else', 'buy', 'A', 6), report('missing-limit', 'refund')]);
        const stillMissing = await read();
        expect.soft(stillMissing).toMatchObject({ case: 'missing-evidence', keepVersion: null,
            goals: [{ versions: [{ n: 11, value: 1 / 11, range: null }, { n: 12, value: 1 }] }, {}] });
        expect.soft(stillMissing.goals[0]?.series?.map(({ versions }) => versions[0]?.value)).toEqual([0, 1 / 11]);
        expect.soft(await breakdown()).toMatchObject({ rows: [
            { key: 'Chrome', versions: [{ value: 1 / 6 }, { value: 1 }] },
            { key: 'Safari', versions: [{ value: 0 }, { value: 1 }] },
        ] });

        const refunds = { ...frequency, id: 'refunds', direction: 'lower', step: { event: 'refund' } } as const;
        await store.ingest(partition, Array.from({ length: 12 }, (_, i) => event('purchase-' + i, 'purchase', 'B', i)));
        const completeGoalInput = { ...input, goal: { ...goal, step: { event: 'purchase' } } };
        const exploratory = await store.queryVersionComparison({ ...completeGoalInput, furtherGoals: [refunds] });
        expect.soft(exploratory).toMatchObject({ case: 'one-winner', keepVersion: 'B',
            goals: [{}, { versions: [{ n: 11, value: 0, range: null }, { value: 0 }] }] });

        const limits = [{ permittedWorsening: 1, measure: refunds }];
        const guarded = await store.queryVersionComparison({ ...completeGoalInput, limits });
        expect.soft(guarded).toMatchObject({ case: 'limit-uncertain', keepVersion: null,
            limits: [{ versions: [{ n: 11, value: 0, range: null }, { value: 0 }], contrasts: [{ judgment: 'uncertain' }] }] });

        await store.ingest(partition, [
            ...Array.from({ length: 12 }, (_, i) => [
                { ...event('C-assigned-' + i, '$version', 'C', i, at(i)),
                    versionContext: [{ ...context('C', i), outcome: 'assigned' as const }] },
                { ...event('C-shown-' + i, '$version', 'C', i, at(i)),
                    versionContext: [{ ...context('C', i), outcome: 'shown' as const }] },
            ]).flat(),
            event('chargeback-in-A', 'chargeback', 'A', 0, at(0) + 2),
            { ...report('missing-limit-in-C', 'chargeback'), versionContext: [context('C', 0)] },
        ]);
        const three = await store.queryVersionComparison({ ...completeGoalInput,
            limits: [{ ...limits[0]!, measure: { ...refunds, step: { event: 'chargeback' } } }],
            versions: ['A', 'B', 'C'].map((version, i) => ({ version, share: i === 0 ? 3334 : 3333, needed: 12 })),
        });
        expect.soft(three).toMatchObject({ case: 'one-winner', keepVersion: 'B',
            limits: [{ contrasts: [{ version: 'B', judgment: 'within' }, { version: 'C', judgment: 'uncertain' }] }] });

        await store.ingest(partition, [{ ...event('same-visitor', 'buy', 'A', 0, at(0) + 2), path: '/thanks' }]);
        expect.soft(await read()).toMatchObject({ case: 'missing-evidence', keepVersion: null,
            goals: [0, 1].map(() => ({ versions: [{ n: 11, value: 1 / 11, range: null }, { n: 12, value: 1 }],
                contrasts: [{ difference: null, range: null }] })) });
        const belowMinimum = await store.queryVersionComparison({ ...input, goal: { ...goal, minimumEvents: 2 } });
        expect.soft(belowMinimum.goals[0]?.versions).toMatchObject([{ n: 11, value: 0 }, { n: 12, value: 0 }]);
    });

    it('shows known amounts across a missing visit and an arrival with no number', async () => {
        const { store } = fixture;
        const test = { kind: 'test' as const, testId: 'checkout', round: 1, allocationRevision: 1 };
        const event = (visitorId: string, version: string, name: string, offset: number, properties?: AnalyticsEventV1['properties']): AnalyticsEventV1 => ({
            id: visitorId + '-' + offset, name, at: start + offset, path: offset === 2 ? '/checkout' : '/thanks', properties,
            versionContext: [{ ...test, version, visitorId, ...(offset === 0 ? { outcome: 'assigned' as const }
                : offset === 1 ? { outcome: 'shown' as const } : {}) }],
        });
        const amounts = { id: 'euros', kind: 'amount', unit: 'EUR', direction: 'higher', valueProperty: 'value',
            step: { event: 'buy' }, windowMs: minute } as const;
        const latency = { ...amounts, id: 'time', kind: 'latency', summary: 'mean', unit: 'ms',
            direction: 'lower', step: { event: 'timed' } } as const;
        const input = {
            ...test, partition, enrollmentStartsAt: start, enrollmentEndsAt: now, evidenceEndsAt: now, readAt: now,
            state: 'running' as const, mode: 'concurrent' as const,
            versions: ['A', 'B'].map(version => ({ version, share: 5000, needed: 4 })),
            goal: amounts, furtherGoals: [], limits: [], gaps: [],
        };
        await store.ingest(partition, ['A', 'B'].flatMap(version => [0, 1, 2, 3].flatMap(index => [
            event(version + index, version, '$version', 0), event(version + index, version, '$version', 1),
        ])));
        await store.ingest(partition, [
            event('A0', 'A', 'buy', 3, { value: 100 }),
            event('A2', 'A', 'buy', 3, { value: 8 }),
            event('B0', 'B', 'buy', 3, { value: 12 }),
            ...[0, 1, 2, 3].map(index => event('A' + index, 'A', 'timed', 4, { value: 8 })),
            ...[0, 1, 2, 3].map(index => event('B' + index, 'B', 'timed', 4, { value: 12 })),
        ]);
        expect(await store.queryVersionComparison(input)).toMatchObject({
            goals: [{ versions: [{ n: 4, value: 27 }, { n: 4, value: 3 }] }],
        });
        const mark = (visitor: string, name: string, offset = 2) =>
            event(visitor, 'A', PAGE_EVENT_MISSING_ANALYTICS_NAME_V1, offset, { ruleId: 'target', event: name });
        await store.ingest(partition, [mark('A0', 'buy'), event('A1', 'A', 'buy', 3), mark('A0', 'timed', 5)]);
        const partial = { n: 2, value: 4, range: null };
        expect.soft(await store.queryVersionComparison({ ...input, furtherGoals: [latency] })).toMatchObject({
            case: 'missing-evidence', keepVersion: null,
            goals: [
                { versions: [partial, { n: 4, value: 3 }], contrasts: [{ difference: null, range: null }],
                    series: [{ versions: [partial, { n: 4, value: 3 }] }] },
                { versions: [{ n: 3, value: null, range: null }, { n: 4, value: 12 }] },
            ],
            cohorts: [{ versions: [{ assigned: 4, goal: 4 }, { assigned: 4, goal: 3 }] }],
        });
        expect.soft(await store.queryVersionBreakdown({ ...input, dimension: 'entry', limit: 10 })).toMatchObject({
            rows: [{ key: '/thanks', versions: [{ assigned: 4, value: 4 }, { assigned: 4, value: 3 }] }],
        });
        await store.ingest(partition, [mark('A1', 'buy'), mark('A2', 'buy'), mark('A3', 'buy')]);
        expect(await store.queryVersionComparison(input)).toMatchObject({ case: 'missing-evidence', keepVersion: null,
            goals: [{ versions: [{ n: 0, value: null, range: null }, { n: 4, value: 3 }] }] });
    });

    it('holds a flag guard when a counted part is missing', async () => {
        const { store } = fixture;
        const scope = { key: 'checkout', firstRevision: 4, lastRevision: 4 };
        const context = (version: string, index: number) =>
            ({ kind: 'flag' as const, key: scope.key, revision: 4, version, visitorId: version + index });
        await store.ingest(partition, ['old', 'new'].flatMap(version =>
            Array.from({ length: 30 }, (_, i) => ({
                id: version + i, name: '$version', at: start, versionContext: [{ ...context(version, i), outcome: 'shown' as const }],
            }))));
        const read = () => store.queryVersionComparison({
            partition, flag: scope, readAt: now, enrollmentStartsAt: start, enrollmentEndsAt: now, evidenceEndsAt: now,
            versions: [{ version: 'old' }, { version: 'new' }], furtherGoals: [], gaps: [],
            limits: [{ permittedWorsening: 0.5,
                measure: { id: 'errors', direction: 'lower', unit: 'share', kind: 'rate', step: { event: 'failed' }, windowMs: minute } }],
        });
        expect(await read()).toMatchObject({ limits: [{ judgment: 'within', versions: [{ value: 0 }, { value: 0 }] }] });
        await store.ingest(partition, [
            { id: 'missing', at: start + 1, name: PAGE_EVENT_MISSING_ANALYTICS_NAME_V1,
                properties: { ruleId: 'checkout', event: 'failed' }, versionContext: [context('old', 0)] },
            { id: 'counted', at: start + 1, name: 'failed', versionContext: [context('new', 0)] },
            { id: 'other-visitor', at: start + 1, name: 'failed', versionContext: [context('old', 1)] },
        ]);
        expect(await read()).toMatchObject({ limits: [{ judgment: 'uncertain',
            versions: [{ n: 29, value: 1 / 29 }, { n: 30, value: 1 / 30 }] }] });
        await store.ingest(partition, [
            { id: 'same-visitor', at: start + 2, name: 'failed', versionContext: [context('old', 0)] },
        ]);
        expect(await read()).toMatchObject({ limits: [{ judgment: 'uncertain',
            versions: [{ n: 29, value: 1 / 29 }, { n: 30, value: 1 / 30 }] }] });
    });

    it('reads cumulative test numbers from first assignments and event context', async () => {
        const { store } = fixture;
        const day = Date.UTC(2026, 11, 1);
        const end = day + 5 * dayMs;
        const visit = (id: string, visitorId: string, version: string, at: number, event: Partial<AnalyticsEventV1> = {},
            outcome?: 'assigned', testId = 'purchase'): AnalyticsEventV1 => ({
            id, at: day + at, actorId: visitorId, name: '$pageview', path: '/first',
            versionContext: [{ kind: 'test', testId, version, visitorId, round: 1, allocationRevision: 1, outcome }], ...event,
        });
        await store.ingest(partition, [
            visit('before', 'a', 'A', 1, { name: 'buy' }),
            visit('a', 'a', 'A', 2, { device: 'mobile', browser: 'Safari' }, 'assigned'),
            visit('a-again', 'a', 'A', dayMs + 2, { device: 'desktop', browser: 'Chrome' }, 'assigned'),
            visit('b', 'b', 'B', dayMs + 2, { device: 'desktop', browser: 'Chrome' }, 'assigned'),
            visit('c', 'c', 'A', 2 * dayMs + 2, { device: 'tablet', browser: 'Safari' }, 'assigned'),
            visit('d', 'd', 'A', 3 * dayMs + 2, { device: 'desktop', browser: 'Chrome' }, 'assigned'),
            visit('e', 'e', 'B', 3 * dayMs + 2, { device: 'mobile', browser: 'Safari' }, 'assigned'),
            visit('a-page', 'a', 'A', 3 * dayMs + 3, { path: '/checkout' }),
            visit('a-later-page', 'a', 'A', 3 * dayMs + 4, { path: '/thanks' }),
            visit('a-buy', 'a', 'A', 4 * dayMs + 1, { name: 'buy' }),
            visit('different-test', 'f', 'B', 4 * dayMs + 1, { name: 'buy' }, undefined, 'other'),
        ]);
        const input = {
            partition, testId: 'purchase', round: 1, allocationRevision: 1,
            enrollmentStartsAt: day, enrollmentEndsAt: end - dayMs, evidenceEndsAt: end,
            readAt: end, state: 'running' as const, mode: 'concurrent' as const,
            versions: [{ version: 'A', share: 5000, needed: null }, { version: 'B', share: 5000, needed: null }],
            goal: { id: 'buy', kind: 'rate' as const, unit: 'rate', direction: 'higher' as const, windowMs: 5 * dayMs,
                minimumEvents: 1, step: { event: 'buy' } },
            furtherGoals: [{ id: 'view', kind: 'frequency' as const, unit: 'count', direction: 'higher' as const,
                windowMs: 5 * dayMs, step: { event: '$pageview' } }],
            limits: [], gaps: [{ reason: 'collector-away' as const, since: day + 2 * dayMs, until: day + 3 * dayMs }],
        };
        const before = fixture.queryCount();
        const all = await store.queryVersionComparison(input);
        expect(fixture.queryCount() - before).toBe(1);
        expect(all.goals.map(goal => goal.series?.at(-1)?.versions)).toEqual(all.goals.map(goal => goal.versions));
        expect(all.goals[0]?.series?.map(point => point.versions[0]?.value)).toEqual([1, 1, 1 / 2, 1 / 3]);
        expect(all.goals[0]?.series?.[2]).toMatchObject({ evidence: 'unavailable' });

        const phones = await store.queryVersionComparison({ ...input, visitorGroup: 'phones' });
        const computers = await store.queryVersionComparison({ ...input, visitorGroup: 'computers' });
        expect(phones.versions.map(row => row.assigned)).toEqual([1, 1]);
        expect(computers.versions.map(row => row.assigned)).toEqual([1, 1]);
        expect(phones).toMatchObject({ case: 'exploratory', keepVersion: null, qualifyingVersions: [] });

        expect(AnalyticsVersionComparisonResultV1Schema.safeParse(phones).success).toBe(false);
        expect(TELEMETRY_ANALYTICS_SCHEMAS_V1.versionComparison.result.safeParse(phones).success).toBe(true);
        const breakdown = await store.queryVersionBreakdown({ ...input, dimension: 'browser', limit: 10 });
        expect(breakdown).toMatchObject({ status: 'ready', hasMore: false, rows: [
            { key: 'Safari', versions: [{ assigned: 2, value: 1 / 2 }, { assigned: 1, value: 0 }] },
            { key: 'Chrome', versions: [{ assigned: 1, value: 0 }, { assigned: 1, value: 0 }] },
        ] });
        expect(await store.queryVersionBreakdown({ ...input, dimension: 'next', limit: 10 })).toMatchObject({
            rows: [{ key: null }, { key: '/checkout' }],
        });
        expect(await store.queryVersionWay({ ...input, steps: [{ event: '$pageview', propertyFilter: { key: 'path', value: '/checkout' } }, { event: 'buy' }] }))
            .toMatchObject({ status: 'ready', steps: [
                { versions: [{ reached: 1 }, { reached: 0 }] },
                { versions: [{ reached: 1 }, { reached: 0 }] },
            ] });
        expect(await store.queryTrend({ partition, since: day, until: end, bucketMs: end - day, event: 'buy',
            filters: [{ kind: 'test', operator: 'is', value: 'purchase' }, { kind: 'version', operator: 'is', value: 'A' }] }))
            .toMatchObject({ totalEvents: 2 });
        const stored = JSON.stringify(all);
        await store.clear(partition);
        const reopened = AnalyticsVersionComparisonResultV1Schema.parse(JSON.parse(stored));
        expect(reopened.goals[0]?.series).toEqual(all.goals[0]?.series);
        expect(AnalyticsVersionComparisonResultV1Schema.safeParse({
            ...reopened, goals: reopened.goals.map(({ series: _series, ...goal }) => goal),
        }).success).toBe(true);
        expect(await store.queryVersionBreakdown({ ...input, dimension: 'browser', limit: 10, savedEvidence: { readAt: end, assigned: 5 } }))
            .toEqual({ kind: 'breakdown', status: 'no-longer-kept' });
    });

    it('keeps the better rate across many assignment days even with fewer orders', async () => {
        const { store } = fixture;
        const days = 56;
        const from = Date.UTC(2026, 11, 2) - days * dayMs;
        const versions = [{ version: 'A', share: 5000, needed: 100 }, { version: 'B', share: 3000, needed: 100 },
            { version: 'C', share: 2000, needed: 100 }];
        const samples: AnalyticsEventV1[] = [];
        for (let day = 0; day < days; day++) {
            const at = from + day * dayMs;
            for (const { version, share } of versions) {
                for (let visit = 0; visit < share / 1000; visit++) {
                    const visitorId = `${version}-${day}-${visit}`;
                    const pin = { kind: 'test' as const, testId: 'purchase', round: 1, allocationRevision: 1, version, visitorId };
                    samples.push(
                        { id: `${visitorId}-assign`, at, name: '$version', versionContext: [{ ...pin, outcome: 'assigned' }] },
                        { id: `${visitorId}-display`, at: at + 1, name: '$version', versionContext: [{ ...pin, outcome: 'shown' }] },
                    );
                    const bought = version === 'A' ? visit === 0 && day % 2 === 0
                        : version === 'B' ? visit === 0 || (visit === 1 && day % 3 !== 0) : visit === 0 || day % 4 === 0;
                    if (bought) samples.push({ id: `${visitorId}-buy`, at: at + 2, name: 'buy', versionContext: [pin] });
                }
            }
        }
        await store.ingest(partition, samples);
        const result = await store.queryVersionComparison({
            partition, testId: 'purchase', round: 1, allocationRevision: 1, enrollmentStartsAt: from,
            enrollmentEndsAt: from + days * dayMs, evidenceEndsAt: from + (days + 1) * dayMs,
            readAt: from + (days + 1) * dayMs, state: 'running', mode: 'concurrent', versions,
            goal: { id: 'orders', kind: 'rate', unit: 'share', direction: 'higher', step: { event: 'buy' }, windowMs: dayMs },
            furtherGoals: [], limits: [], gaps: [],
        });
        expect(result).toMatchObject({ case: 'several-winners', keepVersion: 'C', qualifyingVersions: ['B', 'C'] });
        expect(result.cohorts).toHaveLength(days);
        expect(result.versions.map(({ assigned }) => assigned)).toEqual([280, 168, 112]);
        expect(result.goals[0]?.versions.map(({ value }) => value)).toEqual([28 / 280, 93 / 168, 70 / 112]);
    });

    it.each(['test', 'flag'] as const)('erases pseudonymous %s arrivals and preserves a second person through HTTP ingest', async kind => {
        const { store } = fixture;
        const pin = kind === 'test'
            ? { kind, testId: 'purchase', round: 1, allocationRevision: 1, version: 'A', visitorId: 'visitor' }
            : { kind, key: 'purchase', revision: 1, version: 'A', visitorId: 'visitor', outcome: 'assigned' as const };
        const actor = { id: 'signed', at: start + 3, name: '$identify', actorId: 'person', versionContext: [pin] };
        const second = { id: 'second', at: start + 4, name: 'buy', actorId: 'a'.repeat(64), versionContext: [pin] };
        const visits = [
            { id: 'assign', at: start, name: '$version', versionContext: [{ ...pin, outcome: 'assigned' as const }] },
            { id: 'show', at: start + 1, name: '$version', versionContext: [{ ...pin, outcome: 'shown' as const }] },
            { id: 'browse', at: start + 2, name: '$pageview', versionContext: [pin] },
        ];
        const receiver = await startOtlpReceiver({
            port: 0, context: {}, normalizeStatement: createPostgresqlObservationNormalizer(),
            onBatch: async () => ({ accepted: true }),
            analytics: {
                admit: () => ({ accepted: true, context: { partition, browser: true, isAssigned: () => true } }),
                allowsOrigin: () => false,
                ingest: (scope, batch) => store.ingest(scope, batch),
            },
        });
        try {
            const send = (batch: readonly unknown[]) => fetch(`${receiver.url}/v1/analytics/events`, {
                method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0' },
                body: JSON.stringify({ events: batch }),
            });
            const anonymous = await send(visits);
            expect(anonymous.status).toBe(200);
            expect(await anonymous.json()).toMatchObject({ accepted: 3 });
            const signedIn = await send([actor, second]);
            expect(signedIn.status).toBe(200);
            expect(await signedIn.json()).toMatchObject({ accepted: 2 });

            const before = await store.exportEvents({ ...window(), limit: 20 });
            if (before.format !== 'json') throw new Error('Expected JSON export');
            expect(before.events.filter(({ id }) => visits.some(visit => visit.id === id)))
                .toEqual(visits.map(({ id }) => expect.objectContaining({ id, actorId: expect.stringMatching(/^[a-f0-9]{64}$/u) })));
            const { deleted } = await store.deleteActor(partition, 'person');
            const remaining = await store.exportEvents({ ...window(), limit: 20 });
            if (remaining.format !== 'json') throw new Error('Expected JSON export');
            expect({ deleted, actors: remaining.events.map(({ id, actorId }) => ({ id, actorId })) })
                .toEqual({ deleted: 4, actors: [{ id: second.id, actorId: second.actorId }] });
            expect(await store.deleteActor(partition, 'person')).toEqual({ deleted: 0 });
        } finally {
            await receiver.close();
        }
    }, 30_000);

    it.each([
        { scenario: 'sharing a browser', firstVisitor: 'shared', secondVisitor: 'shared' },
        { scenario: 'using the second person’s visitor ID', firstVisitor: 'first-browser', secondVisitor: 'second-browser' },
    ])('preserves the second person when erasing the first ($scenario)', async ({ firstVisitor, secondVisitor }) => {
        const { store } = fixture;
        const row = { at: start, name: 'buy' };
        const context = (visitorId: string): NonNullable<AnalyticsEventV1['versionContext']> =>
            [{ kind: 'test', testId: 'purchase', round: 1, allocationRevision: 1, version: 'A', visitorId }];
        await store.ingest(partition, [
            { ...row, id: 'first', actorId: 'first-person', versionContext: context(firstVisitor) },
            { ...row, id: 'first-shared', actorId: 'first-person', versionContext: context(secondVisitor) },
            { ...row, id: 'second-linked', actorId: 'second-person', versionContext: context(secondVisitor) },
            { ...row, id: 'second-unlinked', actorId: 'second-person' },
            { ...row, id: 'anonymous', versionContext: context(secondVisitor) },
            { ...row, id: 'anonymous-empty', actorId: '', versionContext: context(secondVisitor) },
            { ...row, id: 'anonymous-unlinked', versionContext: context('different') },
        ]);

        const result = await store.deleteActor(partition, 'first-person');
        const remaining = await store.exportEvents({ ...window(), limit: 20 });
        if (remaining.format !== 'json') throw new Error('Expected JSON export');
        expect(remaining.events.map(({ id }) => id).sort()).toEqual(['anonymous-unlinked', 'second-linked', 'second-unlinked']);
        expect(result).toEqual({ deleted: 4 });
    });

    it('counts a retried idempotency-keyed HTTP batch once before any store compaction', async () => {
        const { store } = fixture;
        const receiver = await startOtlpReceiver({
            port: 0, context: {}, normalizeStatement: createPostgresqlObservationNormalizer(),
            onBatch: async () => ({ accepted: true }),
            analytics: {
                admit: () => ({ accepted: true, context: { partition, browser: false, isAssigned: () => true } }),
                allowsOrigin: () => false,
                ingest: (scope, batch) => store.ingest(scope, batch),
            },
        });
        try {
            const post = () => fetch(`${receiver.url}/v1/analytics/events`, {
                method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'checkout' },
                body: JSON.stringify({ events: [{ at: start, name: 'buy' }] }),
            });
            for (const response of [await post(), await post()]) {
                expect(response.status).toBe(200);
                expect(await response.json()).toHaveProperty('accepted');
            }
            expect((await store.queryTrend({ ...window(), bucketMs: minute })).totalEvents).toBe(1);
        } finally { await receiver.close(); }
    });

    it('groups weekly alert measures on UTC Monday in both analytics stores', async () => {
        const { store } = fixture;
        await store.ingest(partition, [
            { id: 'sun', at: now - 3 * dayMs, name: '$pageview', actorId: 'sunday' },
            { id: 'mon', at: now - 2 * dayMs, name: '$pageview', actorId: 'monday' },
            { id: 'buy', at: now - 2 * dayMs + minute, name: 'buy', actorId: 'monday' },
        ]);
        const monday = Date.UTC(2026, 10, 30);
        const bucketMs = 7 * dayMs;
        const input = { partition, since: monday - bucketMs, until: monday + bucketMs, bucketMs };
        expect((await store.queryTrend(input)).buckets).toEqual([
            { at: monday - bucketMs, events: 1, uniqueActors: 1 }, { at: monday, events: 2, uniqueActors: 1 },
        ]);
        expect((await store.queryVisits(input)).buckets).toEqual([
            { at: monday - bucketMs, visits: 1, bounces: 1 }, { at: monday, visits: 1, bounces: 1 },
        ]);
        expect((await store.queryFunnel({ ...input, steps: [{ event: '$pageview' }, { event: 'buy' }] })).conversionBuckets)
            .toEqual([{ at: monday - bucketMs, conversionFromStart: 0, sampleCount: 1 },
                { at: monday, conversionFromStart: 1, sampleCount: 1 }]);
    });

    it('counts exact unique actors in half-open windows and composes typed filters', async () => {
        const { store } = fixture;
        await store.ingest(partition, events);
        expect(await store.queryTrend({ ...window(), bucketMs: minute })).toEqual({
            totalEvents: 9, uniqueActors: 3, buckets: [{ at: start, events: 9, uniqueActors: 3 }],
        });
        expect(await store.queryTrend({ ...window(), bucketMs: 25, event: 'buy' })).toEqual({
            totalEvents: 4, uniqueActors: 3, buckets: [
                { at: start, events: 2, uniqueActors: 2 }, { at: start + 50, events: 2, uniqueActors: 1 },
            ],
        });
        expect((await store.queryTrend({ ...window(), bucketMs: minute, serviceName: 'shop',
            filters: [{ kind: 'property', key: planKey, operator: 'is', value: quote }] })).totalEvents).toBe(1);
        expect((await store.queryTrend({ ...window(), bucketMs: minute,
            filters: [{ kind: 'property', key: 'enabled', operator: 'is', value: true }] })).totalEvents).toBe(1);
        expect((await store.queryTrend({ ...window(), bucketMs: minute,
            filters: [{ kind: 'property', key: 'enabled', operator: 'is_not', value: true }] })).totalEvents).toBe(8);
        expect((await store.queryTrend({ ...window(), bucketMs: minute,
            filters: [{ kind: 'path', operator: 'is_not', value: '' }] })).totalEvents).toBe(8);
    });

    it('keeps Boolean, numeric and text property choices distinct through a selected filter', async () => {
        const { store } = fixture;
        await store.ingest(partition, [
            ...events,
            { id: 'more-boolean', at: start + 75, name: 'buy', actorId: 'two', properties: { enabled: true } },
            { id: 'third-boolean', at: start + 80, name: 'buy', actorId: 'three', properties: { enabled: true } },
            { id: 'more-number', at: start + 85, name: 'buy', actorId: 'three', properties: { enabled: 1 } },
        ]);
        const unusualKey = 'amount."quoted"';
        const amount = 0.12345678901234566;
        await store.ingest(partition, [
            { id: 'precise-value', at: start + 90, name: 'buy', properties: { [unusualKey]: amount } },
        ]);
        const choice = (offset: number) => store.queryBreakdown({
            ...window(), dimension: { kind: 'property', key: 'enabled', scalarValues: true }, limit: 1, offset,
        });
        const boolean = await choice(0);
        const numeric = await choice(1);
        const text = await choice(2);
        expect(boolean).toMatchObject({ rows: [{ propertyValue: true, events: 3 }], hasMore: true });
        expect(numeric).toMatchObject({ rows: [{ propertyValue: 1, events: 2 }], hasMore: true });
        expect(text).toMatchObject({ rows: [{ propertyValue: 'true', events: 1 }], hasMore: false });
        expect(await store.queryBreakdown({
            ...window(), dimension: { kind: 'property', key: unusualKey, scalarValues: true }, limit: 1,
        })).toMatchObject({ rows: [{ propertyValue: amount, events: 1 }], hasMore: false });
        for (const result of [boolean, numeric, text]) {
            const row = result.rows[0]!;
            const { propertyValue } = row;
            if (propertyValue === undefined) throw new Error('Expected a typed property choice');
            const selected = await store.queryTrend({
                ...window(), bucketMs: minute, filters: [{ kind: 'property', key: 'enabled', operator: 'is', value: propertyValue }],
            });
            expect(selected.totalEvents).toBe(row.events);
        }
    });

    it('counts visits and one-page bounces at the entry time after 30 minutes of inactivity', async () => {
        const { store } = fixture;
        const since = now;
        const until = since + 60 * minute;
        const page = (id: string, offset: number, actorId?: string, serviceName = 'shop'): AnalyticsEventV1 =>
            ({ id, at: since + offset * minute, actorId, serviceName, name: '$pageview', path: '/shop' });
        await store.ingest(partition, [
            page('already-started', -1, 'continuing'), page('continuation', 0, 'continuing'),
            page('entry', 1, 'returning'), page('second-page', 2, 'returning'),
            page('new-after-30-minutes', 32, 'returning'),
            page('bounce', 4, 'one-page'), page('unknown-actor', 4), page('empty-actor', 5, ''),
            { ...page('custom-event', 5, 'one-page'), name: 'buy' },
            page('other-service', 6, 'one-page', 'docs'), page('upper-bound', 60, 'late'),
        ]);
        await store.ingest(other, [page('other-environment', 5, 'foreign')]);
        expect(await store.queryVisits({ partition, since, until, bucketMs: 30 * minute, serviceName: 'shop' })).toEqual({
            visits: 3, bounces: 2, buckets: [
                { at: since, visits: 2, bounces: 1 },
                { at: since + 30 * minute, visits: 1, bounces: 1 },
            ],
        });
    });

    it('buckets conversion by the admitted grain and keeps starts that never convert', async () => {
        const { store } = fixture;
        await store.ingest(partition, [
            ...events,
            { id: 'prior-start', at: start - minute + 1, name: '$pageview', actorId: 'prior' },
            { id: 'prior-end', at: start - minute + 2, name: 'buy', actorId: 'prior' },
        ]);
        const result = await readAnalyticsFunnel(store, {
            ...window(), comparisonBucketMs: 25, steps: [{ event: '$pageview' }, { event: 'buy' }],
        });
        expect(result.steps.at(-1)?.conversionFromStart).toBe(2 / 3);
        expect(result).toHaveProperty('previousConversionFromStart', 1);
        expect(result.conversionBuckets).toEqual([
            { at: start, conversionFromStart: 1, sampleCount: 1 },
            { at: start + 25, conversionFromStart: 0, sampleCount: 2 },
        ]);
    });

    it('preserves event totals, visits and ordered conversion across a Product Week of occupied buckets', async () => {
        const { store } = fixture;
        const hour = 60 * minute;
        const boundary = now - (7 * 24 - 100) * hour;
        const first = now - 7 * dayMs;
        const buckets = Array.from({ length: 169 }, (_, index) => {
            const at = first + index * hour;
            const actorId = `visit-${index}`;
            const sampledAt = at + (index === 99 ? 55 : index === 168 ? 1 : 5) * minute;
            return { at, events: [
                { id: `${actorId}:page`, at: sampledAt, name: '$pageview', actorId },
                { id: `${actorId}:select`, at: sampledAt + 1, name: 'select', actorId },
                { id: `${actorId}:buy`, at: sampledAt + 2, name: 'buy', actorId },
            ] };
        });
        await store.ingest(partition, [
            ...buckets.flatMap(bucket => bucket.events),
            { id: 'continued-visit', at: boundary + minute, name: '$pageview', actorId: 'visit-99' },
        ]);
        const input = { partition, since: first + 3 * minute, until: now + 3 * minute, bucketMs: hour };
        expect(await store.queryTrend(input)).toEqual({
            totalEvents: 508, uniqueActors: 169,
            buckets: buckets.map(({ at }, index) => ({ at, events: index === 100 ? 4 : 3, uniqueActors: index === 100 ? 2 : 1 })),
        });
        const visits = await store.queryVisits(input);
        expect(visits).toEqual({ visits: 169, bounces: 168, buckets: buckets.map(({ at }, index) =>
            ({ at, visits: 1, bounces: index === 99 ? 0 : 1 })) });
        const funnel = await store.queryFunnel({ ...input, steps: [
            { event: '$pageview' }, { event: 'select' }, { event: 'buy' },
        ] });
        expect(funnel.conversionBuckets).toEqual(buckets.map(({ at }, index) =>
            ({ at, conversionFromStart: index === 100 ? 0.5 : 1, sampleCount: index === 100 ? 2 : 1 })));
    });

    it('groups a week of samples on the Monday the trend groups its visits on', async () => {
        const { store } = fixture;
        const monday = Date.UTC(2026, 5, 1), bucketMs = 7 * 24 * 60 * 60 * 1000;
        await store.ingest(partition, [2, 5].map((day): AnalyticsEventV1 => ({ id: `vital-${day}`, at: monday + day * 24 * 60 * 60 * 1000,
            name: '$web_vital', path: '/shop', properties: { metric: 'LCP', value: 20, deploymentId: 'blue' } })));
        const input = { ...window(), since: monday, until: monday + bucketMs, bucketMs };
        expect((await store.queryWebVitals(input)).rows.map(({ at, samples }) => ({ at, samples }))).toEqual([{ at: monday, samples: 2 }]);
        expect((await store.queryTrend({ ...input, event: '$web_vital' })).buckets.map(({ at }) => at)).toEqual([monday]);
    });

    it('computes interpolated p75 over deduplicated samples within each metric, bucket, path and deployment', async () => {
        const { store } = fixture;
        const sample = (id: string, value: number, patch: Partial<AnalyticsEventV1> = {}, metric = 'LCP', deploymentId = 'blue'): AnalyticsEventV1 =>
            ({ id, at: start, name: '$web_vital', path: '/shop', properties: { metric, value, deploymentId }, ...patch });
        const input = { ...window(), bucketMs: 1000 };
        await store.ingest(partition, [
            ...[10, 20, 40, 100].map((value, index) => sample(String(index), value)),
            sample('other-path', 14, { path: '/home' }),
            sample('other-deploy', 16, {}, 'LCP', 'green'),
            sample('other-metric', 0.125, {}, 'CLS'),
            sample('later', 17, { at: start + 1000 }),
            sample('excluded', 999, { at: now }),
            sample('bad', 20, { properties: { metric: 'LCP', value: '999', deploymentId: 'blue' } }),
        ]);
        await store.ingest(partition, [sample('3', 999)]);
        await store.ingest(other, [sample('other-account', 999)]);
        expect(await store.queryWebVitals(input)).toEqual({ hasMore: false, rows: [
            { at: start, metric: 'CLS', path: '/shop', deploymentId: 'blue', p75: 0.125, samples: 1 },
            { at: start, metric: 'LCP', path: '/home', deploymentId: 'blue', p75: 14, samples: 1 },
            { at: start, metric: 'LCP', path: '/shop', deploymentId: 'blue', p75: 55, samples: 4 },
            { at: start, metric: 'LCP', path: '/shop', deploymentId: 'green', p75: 16, samples: 1 },
            { at: start + 1000, metric: 'LCP', path: '/shop', deploymentId: 'blue', p75: 17, samples: 1 },
        ] });
        expect(await store.queryWebVitals({ ...input, groupBy: 'window' })).toEqual({ hasMore: false, rows: [
            { at: start, metric: 'CLS', path: null, deploymentId: null, p75: 0.125, samples: 1 },
            { at: start, metric: 'LCP', path: null, deploymentId: null, p75: 30, samples: 7 },
        ] });
        expect(await store.queryWebVitals({ ...input, metric: 'INP' })).toEqual({ rows: [], hasMore: false });
        expect(await store.queryWebVitals({ ...input, metric: 'LCP', limit: 1, offset: 1 })).toEqual({
            hasMore: true, rows: [{ at: start, metric: 'LCP', path: '/shop', deploymentId: 'blue', p75: 55, samples: 4 }],
        });
        const selectedPage = { ...input, path: '/shop', metric: 'LCP' as const, limit: 1 };
        expect(await store.queryWebVitals(selectedPage)).toEqual({
            hasMore: true, rows: [{ at: start, metric: 'LCP', path: '/shop', deploymentId: 'blue', p75: 55, samples: 4 }],
        });
        expect(await store.queryWebVitals({ ...selectedPage, offset: 1 })).toEqual({
            hasMore: true, rows: [{ at: start, metric: 'LCP', path: '/shop', deploymentId: 'green', p75: 16, samples: 1 }],
        });
    });

    it('computes a daily page p75 from all raw samples while preserving the deployment breakdown', async () => {
        const { store } = fixture;
        const day = Math.floor(start / dayMs) * dayMs;
        const input = { ...window(), bucketMs: dayMs, path: '/shop', metric: 'LCP' as const };
        await store.ingest(partition, [
            ...[100, 120, 140, 160, 180, 200, 220].map((value, index) => ({
                id: `blue-${index}`, at: start, name: '$web_vital', path: '/shop',
                properties: { metric: 'LCP', value, deploymentId: 'blue' },
            })),
            { id: 'green', at: start + 1, name: '$web_vital', path: '/shop',
                properties: { metric: 'LCP', value: 3000, deploymentId: 'green' } },
        ]);

        const page = { ...input, groupBy: 'page' as const, limit: 1 };
        expect(await store.queryWebVitals(page)).toEqual({ hasMore: false, rows: [
            { at: day, path: '/shop', metric: 'LCP', deploymentId: null, p75: 205, samples: 8 },
        ] });
        expect(await store.queryWebVitals(input)).toEqual({ hasMore: false, rows: [
            { at: day, path: '/shop', metric: 'LCP', deploymentId: 'blue', p75: 190, samples: 7 },
            { at: day, path: '/shop', metric: 'LCP', deploymentId: 'green', p75: 3000, samples: 1 },
        ] });
    });

    it('computes page p75 from only the selected device samples', async () => {
        const { store } = fixture;
        await store.ingest(partition, [
            { id: 'phone', at: start, name: '$web_vital', path: '/shop', device: 'mobile', properties: { metric: 'LCP', value: 3800 } },
            { id: 'desktop', at: start, name: '$web_vital', path: '/shop', device: 'desktop', properties: { metric: 'LCP', value: 400 } },
        ]);
        const query = { ...window(), bucketMs: dayMs, path: '/shop', groupBy: 'page' as const };
        const row = { at: Math.floor(start / dayMs) * dayMs, path: '/shop', metric: 'LCP', deploymentId: null };
        expect(await store.queryWebVitals(query)).toEqual({ hasMore: false, rows: [{ ...row, p75: 2950, samples: 2 }] });
        const phone = { ...query, device: 'mobile' as const };
        const desktop = { ...query, device: 'desktop' as const };
        expect(await store.queryWebVitals(phone)).toEqual({ hasMore: false, rows: [{ ...row, p75: 3800, samples: 1 }] });
        expect(await store.queryWebVitals(desktop)).toEqual({ hasMore: false, rows: [{ ...row, p75: 400, samples: 1 }] });
    });

    it('classifies historical and new referral hosts at read time and counts a dual-signal entry once', async () => {
        const { store } = fixture;
        const entry = (id: string, referrer?: string, utm_medium?: string, name = '$pageview') =>
            ({ id, referrer, utm_medium, name, at: start });
        await store.ingest(partition, [
            entry('historical', 'https://www.google.com/a'), entry('ai', 'gemini.google.com'),
            entry('copilot', 'copilot.microsoft.com'), entry('dual', 'https://www.linkedin.com/a', 'social'),
            entry('tag', undefined, 'Social'), entry('network', 'mastodon.social'),
            entry('lookalike', 'chatgpt.com.example.org'), entry('conversion', 'claude.ai', undefined, 'buy'),
        ]);
        await store.ingest(other, [entry('other-account', 'x.com')]);
        expect(await store.queryReferralChannels(window())).toEqual({ rows: [
            { channel: 'organic_search', entries: 1 },
            { channel: 'ai_referrals', entries: 2 },
            { channel: 'social_referrals', entries: 3 },
        ] });
    });

    it('groups two publications with the same campaign and reports covered goals within the admitted partition', async () => {
        const { store } = fixture;
        await store.ingest(partition, [
            { id: 'x', at: start, name: '$pageview', actorId: 'visitor-x', utm_medium: 'social',
                utm_campaign: 'spring', referrer: 'x.com', properties: { happier_post: 'target-x' } },
            { id: 'linkedin', at: start + 1, name: '$pageview', actorId: 'visitor-linkedin', utm_medium: 'social',
                utm_campaign: 'spring', properties: { happier_post: 'target-linkedin' } },
            { id: 'paid', at: start + 2, name: 'subscription', actorId: 'visitor-x' },
            { id: 'untagged', at: start + 3, name: '$pageview', actorId: 'visitor-referral', referrer: 'linkedin.com' },
            { id: 'untagged-purchase', at: start + 4, name: 'subscription', actorId: 'visitor-referral' },
        ]);
        await store.ingest(other, [
            { id: 'foreign', at: start, name: '$pageview', actorId: 'visitor-x',
                utm_medium: 'social', properties: { happier_post: 'target-x' } },
        ]);
        const input = { ...window(), attribution: { postKeys: ['target-linkedin', 'target-x'], goalEvents: ['subscription'] } };
        expect(await store.queryReferralChannels(input)).toEqual({
            rows: [{ channel: 'social_referrals', entries: 3 }],
            attribution: { since: start, until: now, observedEntries: 3, lastEntryAt: start + 3, posts: [
                { postKey: 'target-linkedin', siteClicks: 1, cohortLandings: 1, goals: [{ event: 'subscription', count: 0 }] },
                { postKey: 'target-x', siteClicks: 1, cohortLandings: 1, goals: [{ event: 'subscription', count: 1 }] },
            ] },
        });
        expect((await store.queryReferralChannels({ ...window(), attribution: { goalEvents: [] } })).attribution?.posts).toEqual([
            { postKey: 'target-linkedin', siteClicks: 1, cohortLandings: 1, goals: [] },
            { postKey: 'target-x', siteClicks: 1, cohortLandings: 1, goals: [] },
        ]);
        await store.ingest(partition, [
            { id: 'outside-selection', at: start + 5, name: '$pageview', actorId: 'visitor-x',
                properties: { happier_post: 'target-unselected' } },
            { id: 'paid-later', at: start + 6, name: 'subscription', actorId: 'visitor-x' },
        ]);
        expect((await store.queryReferralChannels(input)).attribution?.posts[1]?.goals)
            .toEqual([{ event: 'subscription', count: 1 }]);
    });

    it('measures each publication window with one Analytics read per site', async () => {
        const { store } = fixture;
        const post = (id: string, daysAgo: number) => scheduledPosts.schema.parse({
            id, account: { service: { pluginId: 'happier.social', localId: 'bluesky' }, accountId: 'test-account' },
            publicToken: `post.${id}`, attributionSiteId: 'site-1',
            parts: [{ text: `https://site.example/?happier_post=post.${id}` }],
            scheduledAt: now - daysAgo * dayMs, automationId: null,
            outcome: { status: 'published', publishedAt: now - daysAgo * dayMs,
                posts: [{ id, url: `https://social.example/${id}` }] },
        });
        const older = post('older', 6);
        const newer = post('newer', 3);
        const signal = new AbortController().signal;
        const read = async (rows: readonly (typeof older)[], legacy = false) => {
            const readSiteAnalytics = vi.fn<Parameters<typeof readPostSiteVisits>[1]['readSiteAnalytics']>(async (_siteId, time, selection) => {
                const result = await store.queryReferralChannels({ ...time, partition,
                    attribution: { ...selection, goalEvents: ['subscription'] } });
                if (legacy && result.attribution) {
                    const { since, until, observedEntries, posts } = result.attribution;
                    return { ...result, attribution: { since, until, observedEntries, posts } };
                }
                return result;
            });
            const visits = await readPostSiteVisits(rows, { signal, invokedAtMs: now, readSiteAnalytics });
            expect(readSiteAnalytics).toHaveBeenCalledTimes(1);
            return visits;
        };

        await store.ingest(partition, [
            { id: 'early-entry', at: now - 5 * dayMs, name: '$pageview' },
            { id: 'later-goal', at: now - dayMs, name: 'subscription' },
        ]);
        expect((await read([newer])).get(newer.id)).toEqual({ status: 'unavailable' });
        const early = await read([older, newer]);
        expect(early.get(older.id)).toMatchObject({ status: 'available', count: 0, observedEntries: 1 });
        expect.soft(early.get(newer.id)).toEqual({ status: 'unavailable' });
        expect.soft((await read([older, newer], true)).get(newer.id)).toEqual({ status: 'unavailable' });

        const document = await readWeeklyLearningDocument({}, {
            invokedAtMs: now, signal,
            async readPage() { return { rows: [older, newer].map(value => ({ value })), nextCursor: null }; },
            async readMetrics() { return []; },
            readSiteVisits: read,
        });
        expect.soft(document).toHaveProperty('markdown', expect.stringContaining('Site visits were measured for 1 of 2 eligible publications.'));
        expect.soft(document).toHaveProperty('markdown', expect.stringContaining('https://social.example/newer · Provider metrics unavailable\n'));

        await store.ingest(partition, [{ id: 'later-entry', at: now - 2 * dayMs + 123, name: '$pageview' }]);
        expect((await read([newer])).get(newer.id)).toMatchObject({ status: 'available', count: 0, observedEntries: 1 });
        const covered = await read([older, newer]);
        expect(covered.get(older.id)).toMatchObject({ status: 'available', count: 0, observedEntries: 2 });
        expect(covered.get(newer.id)).toMatchObject({ status: 'available', count: 0 });
        const batchedNewer = covered.get(newer.id);
        expect.soft(batchedNewer).not.toHaveProperty('observedEntries');

        await store.ingest(partition, [
            { id: 'preview', at: now - 4 * dayMs, name: '$pageview', actorId: 'editor',
                properties: { happier_post: newer.publicToken! } },
            { id: 'preview-goal', at: now - 2 * dayMs, name: 'subscription', actorId: 'editor' },
            { id: 'tagged-entry', at: now - 3 * dayMs, name: '$pageview', actorId: 'reader',
                properties: { happier_post: newer.publicToken! } },
            { id: 'tagged-goal', at: now - 2 * dayMs, name: 'subscription', actorId: 'reader' },
        ]);
        for (const visits of [await read([newer]), await read([older, newer]), await read([older, newer], true)]) {
            expect.soft(visits.get(newer.id)).toMatchObject({ status: 'available', count: 1, goals: [{ event: 'subscription', count: 1 }] });
        }
    });

    it('uses the query start for a requested post without its own start', async () => {
        const { store } = fixture;
        await store.ingest(partition, [
            { id: 'older', at: start, name: '$pageview', actorId: 'visitor', properties: { happier_post: 'older' } },
            { id: 'early-newer', at: start + 1, name: '$pageview', actorId: 'visitor', properties: { happier_post: 'newer' } },
            { id: 'goal', at: start + 3, name: 'subscription', actorId: 'visitor' },
        ]);
        const query = (postWindows: { postKey: string; since?: number }[]) => {
            const parsed = TELEMETRY_ANALYTICS_SCHEMAS_V1.referralChannels.input.parse({
                serverId: 'home', environmentId: 'site', since: start, until: now,
                attribution: { postWindows, goalEvents: ['subscription'] },
            });
            return store.queryReferralChannels({ ...parsed, partition });
        };
        const older = { postKey: 'older', siteClicks: 1, cohortLandings: 1, goals: [{ event: 'subscription', count: 0 }] };
        const newer = { postKey: 'newer', siteClicks: 0, cohortLandings: 0, goals: [{ event: 'subscription', count: 0 }] };
        expect((await query([{ postKey: 'newer', since: start + 2 }])).attribution?.posts).toEqual([newer]);
        expect((await query([{ postKey: 'older' }, { postKey: 'newer', since: start + 2 }])).attribution?.posts)
            .toEqual([older, newer]);
    });

    it('attributes equal-time goals to the last landing across sequential ingests', async () => {
        const { store } = fixture;
        const landing = (id: string, actorId: string, post: string, at: number) => ({
            id, actorId, at, name: '$pageview', utm_medium: 'social', properties: { happier_post: post },
        });
        await store.ingest(partition, [landing('old', 'a', 'prior', start)]);
        await store.ingest(partition, [
            landing('reset', 'b', 'prior', start),
            landing('z', 'a', 'selected', start + 1),
            landing('y', 'b', 'outside', start + 1),
        ]);
        await store.ingest(partition, [
            { id: 'a', at: start + 1, name: 'buy', actorId: 'a' },
            { id: 'b', at: start + 1, name: 'buy', actorId: 'b' },
        ]);
        const read = async (postKeys?: string[]) => Object.fromEntries(
            (await store.queryReferralChannels({ ...window(), attribution: { goalEvents: ['buy'], postKeys } }))
                .attribution!.posts.map(post => [post.postKey, post.goals[0]?.count]),
        );
        expect(await read(['prior', 'selected'])).toEqual({ prior: 0, selected: 1 });
        expect(await read()).toEqual({ outside: 1, prior: 0, selected: 1 });
    });

    it('groups pages, actor entry and exit, attribution, custom events, properties and client dimensions', async () => {
        const { store } = fixture;
        await store.ingest(partition, events);
        for (const [dimension, rows] of [
            [{ kind: 'path' }, [row('/other', 2, 2), row('', 1, null), row('/first'), row('/last')]],
            [{ kind: 'entry' }, [row('/other', 2, 2), row('/first')]],
            [{ kind: 'exit' }, [row('/other', 2, 2), row('/last')]],
            [{ kind: 'referrer' }, [row(ANALYTICS_DIRECT_SOURCE_KEY, 2, 2), row('https://example.test/a')]],
            [{ kind: 'utm_source' }, [row('search')]], [{ kind: 'utm_medium' }, [row('cpc')]],
            [{ kind: 'utm_campaign' }, [row('launch')]], [{ kind: 'event' }, [row('$pageview', 5, 3), row('buy', 4, 3)]],
            [{ kind: 'property', key: planKey }, [row(quote)]],
            [{ kind: 'property', key: 'enabled' }, [row('1', 2), row('true')]],
            [{ kind: 'device' }, [row('mobile')]], [{ kind: 'browser' }, [row('Safari')]],
            [{ kind: 'os' }, [row('iOS')]], [{ kind: 'release' }, [row('v1'), row('v2')]], [{ kind: 'service' }, [row('shop', 2, 1)]],
        ] as const) {
            expect(await store.queryBreakdown({ ...window(), dimension, limit: 6 }), dimension.kind)
                .toEqual({ rows, hasMore: false });
        }
        expect(await store.queryBreakdown({ ...window(), dimension: { kind: 'path' }, limit: 1, offset: 1,
            filters: [{ kind: 'path', operator: 'is_not', value: '/other' }] }))
            .toEqual({ rows: [row('/first')], hasMore: true });
        expect(await store.queryBreakdown({ ...window(), dimension: { kind: 'event' }, limit: 1,
            filters: [{ kind: 'path', operator: 'is', value: '/first' }] }))
            .toEqual({ rows: [row('$pageview')], hasMore: false });
        const referrer = await store.queryBreakdown({ ...window(), dimension: { kind: 'referrer' }, limit: 6 });
        expect(referrer.rows.filter(({ key }) => key !== ANALYTICS_DIRECT_SOURCE_KEY))
            .toEqual([row('https://example.test/a')]);
    });

    it('aggregates direct arrivals for only all-direct actors and preserves source rows', async () => {
        const { store } = fixture;
        await store.ingest(partition, [
            { id: 'direct-1', at: start + 1, name: '$pageview', path: '/one', actorId: 'direct' },
            { id: 'direct-2', at: start + 2, name: '$pageview', path: '/two', actorId: 'direct' },
            { id: 'direct-3', at: start + 3, name: '$pageview', path: '/three', actorId: 'direct' },
            { id: 'named-1', at: start + 4, name: '$pageview', path: '/named', actorId: 'named', referrer: 'named.example' },
            { id: 'named-2', at: start + 5, name: '$pageview', path: '/inside', actorId: 'named' },
            { id: 'campaign', at: start + 6, name: '$pageview', path: '/campaign', actorId: 'campaign', utm_source: 'newsletter' },
            { id: 'mixed-1', at: start + 7, name: '$pageview', path: '/direct', actorId: 'mixed' },
            { id: 'mixed-2', at: start + 8, name: '$pageview', path: '/named', actorId: 'mixed', referrer: 'mixed.example' },
            { id: 'anonymous', at: start + 9, name: '$pageview', path: '/anonymous' },
        ]);
        const result = await store.queryBreakdown({ ...window(), dimension: { kind: 'referrer' }, limit: 6 });
        expect(result).toEqual({ rows: [row(ANALYTICS_DIRECT_SOURCE_KEY, 3, 1), row('mixed.example'), row('named.example')], hasMore: false });
        expect(result.rows.filter(({ key }) => key !== ANALYTICS_DIRECT_SOURCE_KEY))
            .toEqual([row('mixed.example'), row('named.example')]);
        expect(await store.queryBreakdown({ ...window(), dimension: { kind: 'referrer' }, limit: 1 }))
            .toEqual({ rows: [row(ANALYTICS_DIRECT_SOURCE_KEY, 3, 1)], hasMore: true });
        expect((await store.queryBreakdown({ ...window(), since: start + 4, dimension: { kind: 'referrer' }, limit: 6 })).rows)
            .not.toContainEqual(expect.objectContaining({ key: ANALYTICS_DIRECT_SOURCE_KEY }));
    });

    it('orders funnels at millisecond precision and uses the exact midpoint median', async () => {
        const { store } = fixture;
        await store.ingest(partition, events);
        const result = await store.queryFunnel({ ...window(), steps: [{ event: '$pageview' }, { event: 'buy' }] });
        expect(result.steps).toEqual([
            { index: 0, event: '$pageview', actors: 3, conversionFromStart: 1, dropoffFromPrevious: 0, medianSecondsFromPrevious: null },
            { index: 1, event: 'buy', actors: 2, conversionFromStart: 2 / 3, dropoffFromPrevious: 1 / 3, medianSecondsFromPrevious: 0.0185 },
        ]);
        expect((await store.queryFunnel({ ...window(), steps: [
            { event: '$pageview', propertyFilter: { key: planKey, value: quote } },
            { event: 'buy', propertyFilter: { key: 'enabled', value: 'true' } },
            { event: '$pageview' },
        ] })).steps.map(step => [step.actors, step.medianSecondsFromPrevious])).toEqual([[1, null], [1, 0.017], [0, null]]);
        const wrongType = await store.queryFunnel({ ...window(),
            steps: [{ event: '$pageview' }, { event: 'buy', propertyFilter: { key: 'enabled', value: true } }] });
        expect(wrongType.steps[1]?.actors).toBe(0);
    });

    it('takes the median of each converter’s first-to-final duration', async () => {
        const { store } = fixture;
        const steps = ['checkout', 'payment', 'purchase'];
        await store.ingest(partition, [[1, 100], [1, 1], [100, 1]].flatMap(([first, second], actor) =>
            [0, first!, first! + second!].map((seconds, step) => ({
                id: `${actor}-${step}`, actorId: String(actor), at: start + seconds * 1_000, name: steps[step]!,
            }))));
        const result = await store.queryFunnel({ ...window(), until: start + 120_000,
            steps: steps.map(event => ({ event })) });
        expect(result.steps.map(step => step.medianSecondsFromPrevious)).toEqual([null, 1, 1]);
        expect(result).toHaveProperty('medianSecondsToConvert', 101);
    });

    it('breaks equal timestamps by ingestion order and consumes each funnel event once', async () => {
        const { store } = fixture;
        await store.ingest(partition, [
            { id: 'z', at: start, name: 'begin', actorId: 'one' },
            { id: 'a', at: start, name: 'end', actorId: 'one' },
            { id: 'b', at: start, name: 'end', actorId: 'two' },
            { id: 'y', at: start, name: 'begin', actorId: 'two' },
        ]);
        await store.ingest(partition, [{ id: 'a2', at: start, name: 'begin', actorId: 'one' }]);
        const steps = async (...names: string[]) => (await store.queryFunnel({ ...window(),
            steps: names.map(event => ({ event })) })).steps.map(step => [step.actors, step.medianSecondsFromPrevious]);
        expect(await steps('begin', 'end')).toEqual([[2, null], [1, 0]]);
        expect(await steps('begin', 'begin', 'end')).toEqual([[2, null], [1, 0], [0, null]]);
    });

    it('returns 30 live bars, active pages and newest-first events up to the sample time', async () => {
        const { store } = fixture;
        await store.ingest(partition, events);
        // Speed measurements count as traffic, but are nothing a visitor did.
        await store.ingest(partition, [{ id: 'vital', at: now - 2, name: '$web_vital', properties: { metric: 'LCP', value: 10 } }]);
        const live = await store.queryLive({ partition, until: now - 1 });
        expect(live).toMatchObject({
            since: now - 30 * minute, until: now - 1,
            activePages: [row('/other', 2, 2), row('', 1, null), row('/first'), row('/last')],
        });
        expect(live.buckets).toEqual(Array.from({ length: 30 }, (_, index) => ({
            at: now - (30 - index) * minute, events: index === 29 ? 10 : 0, uniqueActors: index === 29 ? 3 : null,
        })));
        expect(live.recentEvents.map(({ id, path }) => [id, path])).toEqual([
            ['i', null], ['h', ''], ['g', null], ['f', '/other'], ['e', '/other'], ['d', null],
        ]);
    });

    it('returns only the five busiest pages in Live Now without dropping traffic from the chart', async () => {
        const { store } = fixture;
        const pages = Array.from({ length: 8 }, (_, index) => `/page-${index + 1}`);
        await store.ingest(partition, pages.flatMap((path, index) =>
            Array.from({ length: index + 1 }, (_, visit) => ({
                id: `${path}-${visit}`, at: start, name: '$pageview', path, actorId: `${path}-${visit}`,
            }))));
        const live = await store.queryLive({ partition, until: now });
        expect(live.activePages).toEqual(pages.slice(3).reverse().map(path => {
            const visits = pages.indexOf(path) + 1;
            return row(path, visits, visits);
        }));
        expect(live.buckets.at(-1)?.events).toBe(36);
    });

    it('counts exact UTC cohort returns and distinct active actors within the filtered window', async () => {
        const { store } = fixture;
        const since = Date.UTC(2026, 9, 20);
        const until = since + 31 * dayMs;
        const scope = { partition, since: since + 1, until };
        expect(await store.queryRetention(scope)).toEqual({
            cohorts: [], stickiness: { dau: 0, wau: 0, mau: 0, dauOverWau: null, dauOverMau: null, wauOverMau: null },
        });
        const activity = (id: string, day: number, actorId?: string, atOffset = 1): AnalyticsEventV1 =>
            ({ id, at: since + day * dayMs + atOffset, name: 'visit', actorId, serviceName: 'shop', properties: { paid: true } });
        await store.ingest(partition, [
            activity('missed-start', 0, 'old', 0), activity('start', 0, 'a', dayMs - 1),
            activity('start-b', 0, 'b'), activity('return', 1, 'a', 0), activity('repeat', 1, 'a'),
            activity('week-return', 7, 'b'), activity('month-return', 30, 'a'),
            activity('week-boundary', 24, 'c'), activity('before-week', 23, 'e'),
            activity('month-boundary', 1, 'f'), activity('last-new', 30, 'd'),
            activity('anonymous', 30), activity('until', 31, 'late', 0),
            { ...activity('other-service', 30, 'b'), serviceName: 'other' },
            { ...activity('wrong-type', 30, 'c'), properties: { paid: 1 } },
        ]);
        await store.ingest(other, [activity('other-partition', 30, 'b')]);
        const result = await store.queryRetention({ ...scope, serviceName: 'shop',
            filters: [{ kind: 'property', key: 'paid', operator: 'is', value: true }] });
        expect(result).toEqual({
            cohorts: [
                { at: since, actors: 2, retention: [
                    { dayOffset: 0, actors: 2, rate: 1 }, { dayOffset: 1, actors: 1, rate: 0.5 },
                    { dayOffset: 7, actors: 1, rate: 0.5 }, { dayOffset: 30, actors: 1, rate: 0.5 },
                ] },
                ...[1, 23, 24, 30].map(day => ({ at: since + day * dayMs, actors: 1,
                    retention: [0, 1, 7, 30].map(dayOffset => {
                        const actors = dayOffset === 0 ? 1 : day + dayOffset <= 30 ? 0 : null;
                        return { dayOffset, actors, rate: actors };
                    }),
                })),
            ],
            stickiness: { dau: 2, wau: 3, mau: 6, dauOverWau: 2 / 3, dauOverMau: 2 / 6, wauOverMau: 3 / 6 },
        });

        expect(await store.queryRetention({ partition, since: until - dayMs, until, dayOffsets: [2, 0],
            filters: [{ kind: 'property', key: 'paid', operator: 'is', value: true }] })).toEqual({
            cohorts: [{ at: until - dayMs, actors: 3, retention: [
                { dayOffset: 2, actors: null, rate: null }, { dayOffset: 0, actors: 3, rate: 1 },
            ] }],
            stickiness: { dau: 3, wau: 3, mau: 3, dauOverWau: 1, dauOverMau: 1, wauOverMau: 1 },
        });
    });

    it('exports pages in order and deletes only the selected actor in one environment', async () => {
        const { store } = fixture;
        await store.ingest(partition, [events[1]!, events[2]!, events[3]!]);
        await store.ingest(other, [events[1]!]);
        const page = await store.exportEvents({ ...window(), limit: 1 });
        expect(page).toMatchObject({ events: [{ id: 'a', actorId: 'one', properties: { [planKey]: quote } }], hasMore: true });
        expect(await store.exportEvents({ ...window(), limit: 2, offset: 1 })).toMatchObject({
            events: [{ id: 'b' }, { id: 'c' }], hasMore: false,
        });
        const ndjson = await store.exportEvents({ ...window(), limit: 1, format: 'ndjson' });
        expect(ndjson).toMatchObject({ format: 'ndjson', nextOffset: 1, hasMore: true });
        if (ndjson.format !== 'ndjson') throw new Error('Expected NDJSON export');
        expect(JSON.parse(ndjson.ndjson)).toMatchObject({ id: 'a', actorId: 'one' });
        expect(await store.deleteActor(partition, 'one')).toEqual({ deleted: 2 });
        expect(await store.deleteActor(partition, 'one')).toEqual({ deleted: 0 });
        expect(await store.exportEvents({ ...window(), limit: 5 })).toMatchObject({ events: [{ id: 'b' }], hasMore: false });
        expect(await store.exportEvents({ ...window(), partition: other, limit: 5 })).toMatchObject({ events: [{ id: 'a' }] });
    });

    it('pages the latest missing observation per rule within one Environment', async () => {
        const { store } = fixture;
        const missing = (id: string, ruleId: string | number, at: number) => ({
            id, name: PAGE_EVENT_MISSING_ANALYTICS_NAME_V1, at, properties: { ruleId, path: '/offer' },
        });
        await store.ingest(partition, [missing('latest', 'offer', start + 8), missing('earlier', 'offer', start + 1),
            missing('second-rule', 'receipt', start + 2), missing('malformed', 7, start + 3),
            missing('outside-window', 'offer', now)]);
        await store.ingest(other, [missing('other-environment', 'offer', start + 30)]);
        const input = { ...window(), kind: 'names', limit: 1 } as const;

        const names = await store.listCatalog({ ...input, arrivalHistory: true });
        expect(TELEMETRY_ANALYTICS_SCHEMAS_V1.names.result.parse(names)).toEqual({
            events: [{ name: PAGE_EVENT_MISSING_ANALYTICS_NAME_V1, count: 4, days: [0, 0, 0, 0, 0, 0, 4], lastArrivedAtMs: start + 8 }],
            hasMore: false, pageEventObservations: [],
        });
        expect(await store.listCatalog(input)).toEqual({
            events: [{ name: PAGE_EVENT_MISSING_ANALYTICS_NAME_V1, count: 4 }], hasMore: false,
        });

        const observations = { ...input, pageEventObservations: true } as const;
        const first = await store.listCatalog(observations);
        expect(TELEMETRY_ANALYTICS_SCHEMAS_V1.names.result.parse(first)).toEqual({
            events: [], pageEventObservations: [{ ruleId: 'offer', sinceMs: start + 8 }], hasMore: true,
        });
        expect(await store.listCatalog({ ...observations, offset: 1 })).toEqual({
            events: [], pageEventObservations: [{ ruleId: 'receipt', sinceMs: start + 2 }], hasMore: false,
        });
    });

    it('pages catalog results and clears only the requested partition', async () => {
        const { store, published } = fixture;
        await store.ingest(partition, events);
        await store.ingest(other, [events[1]!]);
        expect(await store.listCatalog({ ...window(), kind: 'names', limit: 1, offset: 1 }))
            .toEqual({ events: [{ name: 'buy', count: 4 }], hasMore: false });
        expect(await store.listCatalog({ ...window(), kind: 'properties', event: '$pageview', limit: 1 }))
            .toEqual({ propertyKeys: ['enabled'], hasMore: true });
        expect(await store.listCatalog({ ...window(), kind: 'properties', event: '$pageview', limit: 1, offset: 1 }))
            .toEqual({ propertyKeys: [planKey], hasMore: false });
        await store.ingest(partition, [{ ...events[1]!, id: 'unnamed-property', name: 'unnamed', properties: { '': 1, kept: true } }]);
        expect(await store.listCatalog({ ...window(), kind: 'properties', event: 'unnamed', limit: 1 }))
            .toEqual({ propertyKeys: ['kept'], hasMore: false });
        await store.clear(partition);
        await store.clear(partition);
        expect(published).toEqual([partition, other, partition, partition]);
        expect(await store.lastSampleAt(partition)).toBeNull();
        expect(await store.queryTrend({ ...window(), bucketMs: minute })).toEqual({ totalEvents: 0, uniqueActors: null, buckets: [] });
        expect(await store.lastSampleAt(other)).toBe(start);
    });
}

it('carries the collector and warehouse retention boundary to sparse analytics readers', async () => {
    const fixture = await createCaptureSqliteWalFixture();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
        for (const migration of analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
        const readAt = Date.UTC(2026, 11, 29);
        vi.setSystemTime(readAt);
        const partition = 'retention';
        const window = { partition, since: readAt - 2 * dayMs, until: readAt, bucketMs: minute };
        const machine = createSqliteAnalyticsStore(fixture.db, () => {}, 1);
        const hosted = createClickHouseAnalyticsStore({
            url: 'http://example.test:8123', readRetentionDays: 1, fetch: async () => new Response(''),
        });
        expect(await machine.queryTrend(window)).toMatchObject({ retainedSince: readAt - dayMs + 1, buckets: [] });
        expect(await hosted.queryTrend(window)).toMatchObject({ retainedSince: readAt - dayMs + 1000, buckets: [] });
        expect(await machine.queryVisits(window)).toMatchObject({ retainedSince: readAt - dayMs + 1, buckets: [] });
        expect(await hosted.queryVisits(window)).toMatchObject({ retainedSince: readAt - dayMs + 1000, buckets: [] });
        const retained = { ...window, since: readAt - dayMs + minute };
        expect(await machine.queryTrend(retained)).toEqual({ totalEvents: 0, uniqueActors: null, buckets: [] });
        expect(await hosted.queryTrend(retained)).toEqual({ totalEvents: 0, uniqueActors: null, buckets: [] });
        await machine.close();
    } finally {
        vi.useRealTimers();
        await fixture.dispose();
    }
});

describe('SQLite AnalyticsStore contract', () => {
    it('retains a late allowance gap when reopening a settled test by visitor group', async () => {
        const fixture = await createCaptureSqliteWalFixture();
        try {
            for (const migration of analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
            const store = createSqliteAnalyticsStore(fixture.db, () => {});
            const refusedAt = Date.UTC(2026, 11, 1, 0, 1);
            const evidenceEndsAt = refusedAt - 2 * minute;
            const since = evidenceEndsAt - minute;
            const operands = {
                partition: 'shop', testId: 'purchase', round: 1, allocationRevision: 1,
                enrollmentStartsAt: since - dayMs, enrollmentEndsAt: evidenceEndsAt - minute, evidenceEndsAt,
                readAt: refusedAt, state: 'running', mode: 'concurrent',
                versions: [{ version: 'A', share: 5000, needed: 100 }, { version: 'B', share: 5000, needed: 100 }],
                goal: { id: 'orders', kind: 'rate', unit: 'share', direction: 'higher', step: { event: 'buy' }, windowMs: minute },
                furtherGoals: [], limits: [], gaps: [{ reason: 'monthly-allowance', since, refusedAt }],
            } satisfies VersionComparisonQuery;
            const settled = AnalyticsVersionComparisonResultV1Schema.parse(await store.queryVersionComparison(operands));
            expect(settled.case).toBe('missing-evidence');
            const reopened = await store.queryVersionComparison({
                ...operands,
                gaps: settled.gaps,
                savedEvidence: { readAt: settled.readAt, assigned: settled.versions.reduce((total, version) => total + version.assigned, 0) },
                visitorGroup: 'phones',
            });
            expect(reopened).toMatchObject({
                case: 'exploratory', keepVersion: null, gaps: [{ reason: 'monthly-allowance', since, refusedAt }],
            });
            expect(settled.gaps).toEqual(reopened.gaps);
            await store.close();
        } finally {
            await fixture.dispose();
        }
    });

    it('holds a final comparison when its enrollment began beyond the collector retention cutoff', async () => {
        const fixture = await createCaptureSqliteWalFixture();
        try {
            for (const migration of analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
            const store = createSqliteAnalyticsStore(fixture.db, () => {}, 30);
            const readAt = Date.UTC(2026, 11, 29);
            const enrollmentStartsAt = readAt - 31 * dayMs;
            const result = await store.queryVersionComparison({
                partition: 'shop', testId: 'purchase', round: 1, allocationRevision: 1, enrollmentStartsAt,
                enrollmentEndsAt: readAt - dayMs, evidenceEndsAt: readAt, readAt, state: 'running', mode: 'concurrent',
                versions: [{ version: 'A', share: 5000, needed: 100 }, { version: 'B', share: 5000, needed: 100 }],
                goal: { id: 'orders', kind: 'rate', unit: 'share', direction: 'higher', step: { event: 'buy' }, windowMs: dayMs },
                furtherGoals: [], limits: [], gaps: [],
            });
            expect(result).toMatchObject({ case: 'missing-evidence', keepVersion: null,
                gaps: [{ reason: 'retention', since: enrollmentStartsAt, until: readAt - 30 * dayMs + 1 }] });
            await store.close();
        } finally {
            await fixture.dispose();
        }
    });

    storeContract(async () => {
        const fixture = await createCaptureSqliteWalFixture();
        try {
            for (const migration of analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
            const published: string[] = [];
            const store = createSqliteAnalyticsStore(fixture.db, partition => published.push(partition));
            const query = vi.spyOn(fixture.db, 'query');
            return { store, published, queryCount: () => query.mock.calls.length,
                async dispose() { await store.close(); await fixture.dispose(); } };
        } catch (error) {
            await fixture.dispose();
            throw error;
        }
    });
});

const liveUrl = process.env.ANALYTICS_TEST_CH_URL;
describe.skipIf(!liveUrl)('ClickHouse AnalyticsStore contract', () => {
    storeContract(async () => {
        const published: string[] = [];
        const fetchWithQueryCount = vi.fn<typeof fetch>((input, init) => globalThis.fetch(input, init));
        const store = createClickHouseAnalyticsStore({ url: liveUrl!, fetch: fetchWithQueryCount,
            publish: partition => published.push(partition) });
        return { store, published, queryCount: () => fetchWithQueryCount.mock.calls.length,
            statelessDuplicateIngest: true, dispose: () => store.close() };
    });

    it('limits person erasure settlement to the person and linked pseudonymous rows', async () => {
        const partition = `erasure:${randomUUID()}`;
        const store = createClickHouseAnalyticsStore({ url: liveUrl! });
        const row = { at: start, name: 'buy' };
        const context: NonNullable<AnalyticsEventV1['versionContext']> =
            [{ kind: 'test', testId: 'purchase', round: 1, allocationRevision: 1, version: 'A', visitorId: 'shared' }];
        try {
            const normalize = createAnalyticsEventNormalizer();
            await store.ingest(partition, normalize([
                { ...row, id: 'first', actorId: 'first-person', versionContext: context },
                { ...row, id: 'second', actorId: 'a'.repeat(64), versionContext: context },
                { ...row, id: 'anonymous', versionContext: context },
                { ...row, id: 'anonymous-unlinked' },
            ], { partition, now, browser: true, ip: '192.0.2.1', ua: 'Mozilla/5.0' }));

            const prepare = vi.fn(async (findStoredEvents: (ids: readonly string[]) => Promise<ReadonlySet<string>>) => {
                const stored = await findStoredEvents(['first', 'second', 'anonymous', 'anonymous-unlinked', 'missing']);
                expect([...stored].sort()).toEqual(['anonymous', 'first']);
            });
            expect(await store.deleteActor(partition, 'first-person', prepare)).toEqual({ deleted: 2 });
            expect(prepare).toHaveBeenCalledOnce();
        } finally {
            await store.clear(partition);
            await store.close();
        }
    }, 30_000);

    it('keeps new linked arrivals after a person erasure starts', async () => {
        const partition = `erasure:${randomUUID()}`;
        const writer = createClickHouseAnalyticsStore({ url: liveUrl! });
        const context = [{ kind: 'test', testId: 'purchase', round: 1, allocationRevision: 1,
            visitorId: 'visitor', version: 'candidate' }] as const;
        const fetchWithArrival: typeof globalThis.fetch = async (input, init) => {
            if (String(init?.body).includes('SELECT DISTINCT toJSONString(')) {
                await writer.ingest(partition, [{ id: 'later', name: 'purchase', at: start, versionContext: [...context] }]);
            }
            return globalThis.fetch(input, init);
        };
        const store = createClickHouseAnalyticsStore({ url: liveUrl!, fetch: fetchWithArrival });
        try {
            await writer.ingest(partition, [
                { id: 'identified', name: 'purchase', at: start, actorId: 'actor', versionContext: [...context] },
                { id: 'earlier', name: 'purchase', at: start, versionContext: [...context] },
            ]);
            expect(await store.deleteActor(partition, 'actor')).toEqual({ deleted: 2 });
            expect([...await store.existingEventIds(partition, ['identified', 'earlier', 'later'])]).toEqual(['later']);
        } finally {
            await writer.clear(partition);
            await Promise.all([store.close(), writer.close()]);
        }
    }, 30_000);

    it('deduplicates concurrent multi-replica ingests via ReplacingMergeTree + FINAL', async () => {
        const partition = `replica:${randomUUID()}`;
        const [replicaA, replicaB] = await Promise.all([
            createClickHouseAnalyticsStore({ url: liveUrl! }),
            createClickHouseAnalyticsStore({ url: liveUrl! }),
        ]);
        try {
            const batch = events.slice(1, 6);
            await Promise.all([replicaA.ingest(partition, batch), replicaB.ingest(partition, batch)]);
            const trend = await replicaA.queryTrend({ partition, since: start, until: now, bucketMs: minute });
            expect(trend.totalEvents).toBe(batch.length);
            expect(trend.uniqueActors).toBe(2);
        } finally {
            await replicaA.clear(partition);
            await Promise.all([replicaA.close(), replicaB.close()]);
        }
    });
});

describe('ClickHouse HTTP transport', () => {
    it('sets merge-time retention on an existing table before querying it', async () => {
        const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => new Response());
        const store = createClickHouseAnalyticsStore({ url: 'http://example.test:8123', retentionDays: 30, fetch });
        await expect(store.lastSampleAt('p')).resolves.toBeNull();
        expect(fetch.mock.calls[2]?.[1]?.body).toContain('MODIFY TTL toDateTime(at) + INTERVAL 30 DAY');
    });

    it('refuses invalid retention before sending any DDL', async () => {
        const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => new Response());
        const store = createClickHouseAnalyticsStore({ url: 'http://example.test:8123', retentionDays: Infinity, fetch });
        await expect(store.lastSampleAt('p')).rejects.toThrow(RangeError);
        expect(fetch).not.toHaveBeenCalled();
    });

    it('uses ReplacingMergeTree(version) + FINAL with stateless inserts (no NOT IN race) and JSONEachRow bindings', async () => {
        const fetch = vi.fn<typeof globalThis.fetch>()
            .mockResolvedValueOnce(new Response())
            .mockResolvedValueOnce(new Response()) // Extend the event table on existing stores.
            .mockResolvedValueOnce(new Response('', { headers: { 'X-ClickHouse-Summary': '{"written_rows":"1"}' } }))
            .mockResolvedValueOnce(new Response('{"bucket":0,"isTotal":1,"events":1,"actors":0}\n{"bucket":0,"isTotal":0,"events":1,"actors":0}\n'));
        const store = await createClickHouseAnalyticsStore({ url: 'http://example.test:8123/?database=analytics', fetch });
        expect(await store.ingest('partition', [{ id: 'id', at: 1, name: 'buy' }])).toEqual({ accepted: 1 });
        expect(await store.queryTrend({ partition: 'partition', since: 0, until: 2, bucketMs: minute,
            filters: [{ kind: 'property', key: planKey, operator: 'is', value: quote }] }))
            .toEqual({ totalEvents: 1, uniqueActors: null, buckets: [{ at: 0, events: 1, uniqueActors: null }] });

        const [, createReq] = fetch.mock.calls[0]!;
        expect(createReq?.body).toEqual(expect.stringContaining('ENGINE = ReplacingMergeTree(version)'));
        expect(createReq?.body).toEqual(expect.stringContaining('ORDER BY (partition, id)'));
        const [insertUrl, insert] = fetch.mock.calls[2]!;
        const insertQuery = new URL(String(insertUrl)).searchParams.get('query') ?? '';
        expect(insertQuery).toMatch(/^INSERT INTO analytics_events/);
        expect(insertQuery).not.toContain('NOT IN');
        expect(insert?.method).toBe('POST');
        expect(insert?.body).toBeInstanceOf(FormData);
        const data = (insert!.body as FormData).get('incoming');
        expect(data).toBeInstanceOf(Blob);
        expect(JSON.parse(await (data as Blob).text())).toMatchObject({ partition: 'partition', id: 'id', at: 1, name: 'buy' });
        const [queryUrl, query] = fetch.mock.calls[3]!;
        const params = new URL(String(queryUrl)).searchParams;
        expect(params.get('database')).toBe('analytics');
        expect(params.get('param_partition')).toBe('partition');
        expect(params.get('param_filter0_key')).toBe("plan'\\\\tier");
        expect(params.get('param_filter0_value')).toBe(JSON.stringify(quote).replaceAll('\\', '\\\\'));
        expect(query?.body).toEqual(expect.stringContaining('FROM analytics_events FINAL'));
        expect(query?.body).toEqual(expect.stringContaining('{filter0_value:String}'));
        expect(query?.body).toEqual(expect.stringContaining('FORMAT JSONEachRow'));
        expect(query?.body).not.toEqual(expect.stringContaining(planKey));
    });

    it('surfaces network and HTTP 5xx failures with a stable code and allows another request', async () => {
        const fetch = vi.fn<typeof globalThis.fetch>()
            .mockResolvedValueOnce(new Response())
            .mockResolvedValueOnce(new Response()) // Extend the event table on existing stores.
            .mockRejectedValueOnce(new TypeError('network failed'))
            .mockResolvedValueOnce(new Response('gateway unavailable', { status: 503 }))
            .mockResolvedValueOnce(new Response('bad request', { status: 400 }))
            .mockResolvedValueOnce(new Response('{"at":123}\n'));
        const store = await createClickHouseAnalyticsStore({ url: 'http://example.test:8123/', fetch });
        await expect(store.lastSampleAt('p')).rejects.toMatchObject({ code: 'analytics_store_unavailable' });
        await expect(store.lastSampleAt('p')).rejects.toMatchObject({ code: 'analytics_store_unavailable', status: 503 });
        await expect(store.lastSampleAt('p')).rejects.toMatchObject({ status: 400 });
        expect(await store.lastSampleAt('p')).toBe(123);
    });

    it.each([2, 4000])('checks quiescence for %i inserts within the HTTP field limit', async count => {
        const inserts = Array.from({ length: count }, (_, index) => ({
            queryId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
            writeBefore: index === 0 || index === count - 1 ? 99 : 101,
        }));
        const runningId = inserts.at(-1)!.queryId;
        const requests = { processes: 0, queryLog: 0 };
        const fetch: typeof globalThis.fetch = async (input, init) => {
            const url = new URL(String(input));
            const field = url.search.slice(1).split('&').find(part => part.startsWith('param_queryIds='));
            const encodedBytes = field?.slice('param_queryIds='.length).length ?? 0;
            if (encodedBytes > store.eventIdLookupParameter.maxBytes) {
                return new Response('HTTP field is too long', { status: 400 });
            }

            const binding = url.searchParams.get('param_queryIds') ?? '';
            const queryIds = Array.from(binding.matchAll(/'([^']+)'/g), match => match[1]!);
            const sql = String(init?.body);
            if (sql.startsWith('CREATE TABLE') || sql.startsWith('ALTER TABLE')) return new Response();
            if (sql.includes('system.processes')) {
                requests.processes++;
                return new Response(JSON.stringify({
                    observedAt: 100, runningIds: queryIds.filter(id => id === runningId),
                }));
            }
            if (sql.includes('system.query_log')) {
                requests.queryLog++;
                return new Response(queryIds.filter(id => id !== runningId && id !== inserts[0]!.queryId)
                    .map(query_id => JSON.stringify({ query_id })).join('\n'));
            }
            return new Response('unexpected ClickHouse query', { status: 400 });
        };
        const store = createClickHouseAnalyticsStore({ url: 'http://example.test:8123', fetch });

        await expect(store.quiescentInsertIds(inserts, () => {
            throw new Error('Unexpected quiescence lookup failure');
        })).resolves.toEqual(
            new Set(inserts.slice(0, -1).map(({ queryId }) => queryId)),
        );
        if (count === 2) {
            expect(requests).toEqual({ processes: 1, queryLog: 1 });
        } else {
            expect(requests.processes).toBeGreaterThan(1);
            expect(requests.queryLog).toBeGreaterThan(1);
        }
    });

    it('checks all submitted event IDs within the encoded warehouse field bound', async () => {
        const ids = Array.from({ length: 10 }, (_, index) => `event-${index}-${'a'.repeat(14_000)}`);
        expect(parseAnalyticsIngestBatch({ events: ids.map(id => ({ id, name: 'purchase' })) }).ok).toBe(true);
        let responses = 0;
        let failLastSlice = true;
        const fetch: typeof globalThis.fetch = async (input, init) => {
            if (!String(init?.body).includes('SELECT DISTINCT id FROM analytics_events')) return new Response();
            const field = new URL(String(input)).search.slice(1).split('&').find(part => part.startsWith('param_ids='));
            if (!field || field.length > 128 * 1024) return new Response('', { status: 400 });
            responses++;
            const stored = [ids[0]!, ids.at(-1)!].filter(id => field.includes(id));
            if (failLastSlice && stored.includes(ids.at(-1)!)) return new Response('', { status: 503 });
            return new Response(stored.map(id => JSON.stringify({ id })).join('\n'));
        };
        const store = createClickHouseAnalyticsStore({ url: 'http://example.test:8123', fetch });

        await expect(store.existingEventIds('p', ids)).rejects.toThrow();
        expect(responses).toBe(2);

        failLastSlice = false;
        expect([...await store.existingEventIds('p', ids)]).toEqual([ids[0], ids.at(-1)]);
        expect(responses).toBe(4);
    });

    it('encodes Array(String) and Array(Int64) HTTP parameters in ClickHouse quoted-array syntax', async () => {
        const fetch = vi.fn<typeof globalThis.fetch>()
            .mockResolvedValueOnce(new Response()) // CREATE TABLE
            .mockResolvedValueOnce(new Response()) // ALTER TABLE
            .mockResolvedValueOnce(new Response('{"id":"evt-1"}\n')) // existingEventIds
            .mockResolvedValueOnce(new Response('{"observedAt":10,"runningIds":["q-1"]}\n')) // system.processes
            .mockResolvedValueOnce(new Response('{"query_id":"q-1"}\n{"query_id":"q\'2\\\\3"}\n')) // system.query_log
            .mockResolvedValueOnce(new Response('')); // queryRetention
        const store = createClickHouseAnalyticsStore({ url: 'http://example.test:8123/', fetch });

        const trickyIds = ['evt-1', "o'brien", 'a\\b', "c\\'d", 'e\nf\tg\rh\0i', 'quote"ok'];
        expect([...await store.existingEventIds('p', trickyIds)]).toEqual(['evt-1']);

        expect(await store.hasQuiescentInserts([
            { queryId: 'q-1', writeBefore: 100 },
            { queryId: "q'2\\3", writeBefore: 100 },
        ])).toBe(true);

        await store.queryRetention({ partition: 'p', since: 0, until: 86_400_000 * 8, dayOffsets: [0, 1, 7] });

        const existingParams = new URL(String(fetch.mock.calls[2]![0])).searchParams;
        expect(existingParams.get('param_ids')).toBe(
            "['evt-1','o\\'brien','a\\\\b','c\\\\\\'d','e\\nf\\tg\\rh\\0i','quote\"ok']",
        );

        const processesParams = new URL(String(fetch.mock.calls[3]![0])).searchParams;
        expect(processesParams.get('param_queryIds')).toBe("['q-1','q\\'2\\\\3']");

        const queryLogParams = new URL(String(fetch.mock.calls[4]![0])).searchParams;
        expect(queryLogParams.get('param_queryIds')).toBe("['q-1','q\\'2\\\\3']");

        const retentionParams = new URL(String(fetch.mock.calls[5]![0])).searchParams;
        expect(retentionParams.get('param_dayOffsets')).toBe('[0,1,7]');
    });
});
