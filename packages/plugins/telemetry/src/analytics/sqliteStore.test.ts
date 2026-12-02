import { expect, it } from 'vitest';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } from '@happier-dev/plugin-sdk/storage';
import { createCaptureSqliteFixture } from '../testing/sqlite.js';
import * as capture from '../store/capture.js';
import * as background from '../background.js';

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
