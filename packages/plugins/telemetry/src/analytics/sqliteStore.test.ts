import { expect, it } from 'vitest';
import { DATABASE_TEST_TIMEOUT_MS } from '../../../../../scripts/testing/vitestDatabaseTimeout';
import { TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/plugin-sdk/database';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1, type DaemonDatabaseRow, type DaemonDatabaseValue } from '@happier-dev/plugin-sdk/storage';
import { createCaptureSqliteFixture, createCaptureSqliteWalFixture } from '../testing/sqlite.js';
import * as capture from '../store/capture.js';
import * as background from '../background.js';
import { analyticsDatabaseDefinition, createSqliteAnalyticsStore } from './sqliteStore.js';

it('writes a client batch in one statement and counts only newly committed events', async () => {
    const fixture = createCaptureSqliteFixture();
    try {
        for (const migration of analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
        const published: string[] = [];
        const store = createSqliteAnalyticsStore(fixture.db, partition => published.push(partition));
        const partition = 'environment:shop';
        const events = Array.from({ length: 49 }, (_, index) => ({ id: String(index), at: 1, name: 'buy' }));
        const batch = [...events, { ...events[0]!, name: 'duplicate' }];
        const before = fixture.statements.length;
        expect(await store.ingest(partition, batch)).toEqual({ accepted: 49 });
        expect.soft(fixture.statements.length - before).toBe(1);
        expect(await store.ingest(partition, batch)).toEqual({ accepted: 0 });
        expect(published).toEqual([partition]);
        expect(await store.queryTrend({ partition, since: 0, until: 2, bucketMs: 60_000, event: 'buy' }))
            .toMatchObject({ totalEvents: 49 });
    } finally { fixture.close(); }
});

it('keeps events in a separate database and exposes unfiltered and filtered analytics through one store', async () => {
    const analytics = createCaptureSqliteFixture();
    const otlp = createCaptureSqliteFixture();
    const owner = background.createCaptureBackgroundOwner();
    const signal = new AbortController().signal;
    const context = { signal, services: { storage: { daemon: { database: async (name: string) => {
        expect(name).toBe('analytics');
        return analytics.db;
    } } } } };
    try {
        for (const migration of capture.captureMigrations) await migration.up(otlp.db);
        expect(owner).toHaveProperty('analyticsDatabaseDefinition');
        for (const migration of owner.analyticsDatabaseDefinition.migrations) await migration.up(analytics.db);
        const store = owner.analyticsStore(context);
        const partition = 'environment:shop';
        const now = 3_600_000;
        const window = { partition, since: now - 60_000, until: now };
        await store.ingest(partition, [
            { id: 'a', at: now - 8000, name: '$pageview', path: '/first', actorId: 'one',
                utm_source: 'search', device: 'mobile', properties: { 'plan.name': 'free' } },
            { id: 'b', at: now - 7000, name: 'buy', actorId: 'two' },
            { id: 'c', at: now - 6000, name: '$pageview', path: '/last', actorId: 'one' },
            { id: 'd', at: now - 5000, name: 'buy', actorId: 'one' },
            { id: 'e', at: now - 4000, name: '$pageview', path: '/elsewhere', actorId: 'two' },
            { id: 'f', at: now - 3000, name: '$pageview' },
        ]);
        expect(await otlp.db.query('SELECT id FROM captureSummaries')).toEqual([]);
        expect(await store.queryTrend({ ...window, bucketMs: 60_000 })).toMatchObject({
            totalEvents: 6, uniqueActors: 2, buckets: [{ at: now - 60_000, events: 6 }],
        });
        expect(await store.queryTrend({ ...window, bucketMs: 60_000,
            filters: [{ kind: 'path', operator: 'is_not', value: '/first' }] })).toMatchObject({ totalEvents: 5 });
        expect(await store.queryTrend({ ...window, bucketMs: 60_000,
            filters: [{ kind: 'property', key: 'plan.name', operator: 'is', value: 'free' }] })).toMatchObject({ totalEvents: 1 });
        for (const [dimension, key] of [
            [{ kind: 'entry' }, '/first'], [{ kind: 'exit' }, '/last'], [{ kind: 'utm_source' }, 'search'],
            [{ kind: 'device' }, 'mobile'], [{ kind: 'property', key: 'plan.name' }, 'free'],
        ] as const) {
            expect((await store.queryBreakdown({ ...window, dimension, limit: 6 })).rows)
                .toContainEqual({ key, events: 1, uniqueActors: 1 });
        }
        expect(await store.queryFunnel({ ...window, steps: [{ event: '$pageview' }, { event: 'buy' }] })).toMatchObject({
            steps: [{ actors: 2, conversionFromStart: 1 }, { actors: 1, conversionFromStart: 0.5,
                dropoffFromPrevious: 0.5, medianSecondsFromPrevious: 3 }],
        });
        const readsBeforeLive = analytics.statements.length;
        const live = await store.queryLive({ partition, until: now });
        expect(live.buckets).toHaveLength(30);
        expect(live.buckets[29]).toMatchObject({ events: 6 });
        expect(live.recentEvents.map(event => event.id)).toEqual(['f', 'e', 'd', 'c', 'b', 'a']);
        // The live graph needs buckets, active pages and recent events. A separate
        // window-wide distinct-actor read has no consumer on this push path.
        expect(analytics.statements.length - readsBeforeLive).toBe(3);
        await store.clear(partition);
        expect((await store.queryTrend({ ...window, bucketMs: 60_000 })).totalEvents).toBe(0);
        const stepCount = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows + 1;
        await store.ingest(partition, Array.from({ length: stepCount }, (_, index) => ({
            id: String(index), at: window.since + index, name: 'repeat', actorId: 'one',
        })));
        const longer = await store.queryFunnel({ ...window, steps: Array.from({ length: stepCount }, () => ({ event: 'repeat' })) });
        expect(longer.steps).toHaveLength(stepCount);
        expect(longer.steps.at(-1)).toMatchObject({ actors: 1, medianSecondsFromPrevious: 0.001 });
    } finally { analytics.close(); otlp.close(); }
});

it('returns every Web Vitals row in order within the daemon database reply budget', async () => {
    const fixture = createCaptureSqliteFixture();
    try {
        for (const migration of analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
        const limits = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1;
        const db: typeof fixture.db = { ...fixture.db, async query<T extends DaemonDatabaseRow>(statement: string, params?: readonly DaemonDatabaseValue[]) {
            const rows = await fixture.db.query<T>(statement, params);
            expect(Buffer.byteLength(JSON.stringify(rows)), 'SQLite reply bytes').toBeLessThanOrEqual(limits.maximumResultBytes);
            expect(rows.length, 'SQLite reply rows').toBeLessThanOrEqual(limits.maximumResultRows);
            return rows;
        } };
        const store = createSqliteAnalyticsStore(db, () => {});
        const partition = 'environment:shop';
        const since = Date.UTC(2026, 11, 1);
        const bucketMs = 86_400_000;
        const path = '/' + 'sections/'.repeat(10) + 'product-page-1';
        const metrics = [...TELEMETRY_ANALYTICS_SCHEMAS_V1.webVitals.metrics].sort();
        const expected = Array.from({ length: 28 }, (_, day) => metrics.map(metric => ({
            at: since + day * bucketMs, metric, path, deploymentId: null, samples: 1, p75: 10,
        }))).flat();
        expect(expected).toHaveLength(140);
        await store.ingest(partition, [...expected].reverse().map(({ at, metric }, i) => ({
            id: String(i), at, name: '$web_vital', path, properties: { metric, value: 10 },
        })));
        const query = { partition, since, until: since + 28 * bucketMs, bucketMs, groupBy: 'page' as const };
        const all: Awaited<ReturnType<typeof store.queryWebVitals>>['rows'] = [];
        for (let offset = 0; ; offset = all.length) {
            const page = await store.queryWebVitals({ ...query, offset });
            expect(page.rows.length).toBeGreaterThan(0);
            all.push(...page.rows);
            expect(all.length).toBeLessThanOrEqual(expected.length);
            if (!page.hasMore) break;
        }
        expect(all).toEqual(expected);
        expect(await store.queryWebVitals({ ...query, until: since + bucketMs }))
            .toEqual({ rows: expected.slice(0, metrics.length), hasMore: false });
    } finally { fixture.close(); }
});

it('profiles retention over multiple pages of cohorts on a WAL event database', { timeout: DATABASE_TEST_TIMEOUT_MS }, async () => {
    const fixture = await createCaptureSqliteWalFixture();
    try {
        for (const migration of analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
        const store = createSqliteAnalyticsStore(fixture.db, () => {});
        const since = Date.UTC(2026, 8, 1);
        const dayMs = 86_400_000;
        const days = 64;
        const actorsPerCohort = 128;
        const partition = 'environment:shop';
        const events = Array.from({ length: days }, (_, day) =>
            Array.from({ length: actorsPerCohort }, (_, actor) => [0, 1, 7, 30].flatMap(offset =>
                day + offset >= days ? [] : ['view', 'buy'].map((name, index) => ({
                    id: `${day}:${actor}:${offset}:${name}`, actorId: `${day}:${actor}`,
                    at: since + (day + offset) * dayMs + index, name,
                })),
            )).flat(),
        ).flat();
        await store.ingest(partition, events);

        const queriesBeforeRetention = fixture.queryRows.length;
        const start = performance.now();
        const result = await store.queryRetention({ partition, since, until: since + days * dayMs });
        const elapsed = performance.now() - start;
        console.info(`queryRetention SQLite WAL: ${elapsed.toFixed(2)} ms, ${events.length} events, ${days} days, ${fixture.queryRows.length - queriesBeforeRetention} result pages`);
        expect(elapsed).toBeLessThan(PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumElapsedMs);
        expect(result.cohorts).toHaveLength(days);
        expect(result.cohorts.at(-1)).toMatchObject({ actors: actorsPerCohort, retention: [
            { actors: actorsPerCohort }, { actors: null }, { actors: null }, { actors: null },
        ] });
        expect(result.stickiness).toMatchObject({ dau: 4 * actorsPerCohort, wau: 21 * actorsPerCohort, mau: 60 * actorsPerCohort });
    } finally {
        await fixture.dispose();
    }
});
