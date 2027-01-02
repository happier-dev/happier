import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { createCaptureSqliteWalFixture } from '../testing/sqlite.js';
import { createClickHouseAnalyticsStore } from './clickhouseStore.js';
import { analyticsDatabaseDefinition, createSqliteAnalyticsStore } from './sqliteStore.js';
import type { AnalyticsEventV1, AnalyticsStore } from './types.js';

const day = 86_400_000;
const keepsDays = 30;

function goalRateContract(
    open: () => Promise<{ store: AnalyticsStore; dispose(): Promise<void> }>,
    cutoffAdjustment: number,
) {
    it('counts mature visitors once using qualifying goals inside their own half-open windows and retained dates', async () => {
        const { store, dispose } = await open();
        // Keep the ClickHouse retention fixture in the same cutoff second as the server clock.
        const readAt = Math.floor(Date.now() / 1000) * 1000;
        const cutoff = readAt - keepsDays * day;
        const start = readAt - 2 * day;
        const withinMs = day;
        const partition = `goal-rate:${randomUUID()}`;
        const other = `${partition}:other`;
        const view = (id: string, actorId: string | null, at: number): AnalyticsEventV1 =>
            ({ id, actorId, at, name: '$pageview' });
        const order = (id: string, actorId: string, at: number, paid: string | boolean = true): AnalyticsEventV1 =>
            ({ id, actorId, at, name: 'order', properties: { paid } });
        const goal = { event: 'order', propertyFilter: { key: 'paid', value: true } };
        try {
            await store.ingest(partition, [
                view('old', 'expired', cutoff - 2_000), order('old-success', 'expired', cutoff - 1_000),
                { ...view('one', 'a', start), device: 'mobile', referrer: 'newsletter.example', utm_campaign: 'spring' },
                { ...view('repeat', 'a', start + 80), device: 'mobile' },
                order('wrong-type', 'a', start + 1, 'true'), order('just-before', 'a', start + withinMs - 1),
                order('repeat-goal', 'a', start + withinMs - 1),
                { ...view('two', 'b', start + 10), device: 'desktop', utm_campaign: 'summer' }, order('at-end', 'b', start + 10 + withinMs),
                order('before-pageview', 'c', start + 15), view('three', 'c', start + 20),
                { ...view('later-view', 'b', start + 100), utm_campaign: 'spring' }, order('late-after-repeat', 'b', start + 11 + withinMs),
                view('four', 'd', start + 30), order('string-only', 'd', start + 31, 'true'),
                view('unripe', 'e', readAt - withinMs), order('unripe-success', 'e', readAt - 1),
                view('anonymous', null, start), order('no-pageview', 'f', start + 1),
            ]);
            await store.ingest(other, [order('foreign-success', 'd', start + 31)]);
            expect((await store.queryFunnel({ partition, since: start, until: readAt, steps: [{ event: '$pageview' }, goal] })).steps[1]?.actors)
                .toBe(3);

            const input = { partition, since: cutoff - day, until: readAt + day, withinMs, goal, readAt };
            expect(await store.queryGoalRate(input)).toEqual({
                visitors: 4, reached: 1, keepsDays, range: { since: cutoff + cutoffAdjustment, until: readAt - withinMs },
            });
            for (const visitors of [{ device: 'phones' }, { source: 'newsletter.example' }, { campaign: 'spring' }] as const) {
                expect(await store.queryGoalRate({ ...input, visitors })).toMatchObject({ visitors: 1, reached: 1 });
            }
            expect(await store.queryGoalRate({ ...input, visitors: { campaign: 'absent' } })).toMatchObject({ visitors: 0, reached: 0 });
            expect(await store.queryGoalRate({ ...input, since: cutoff - 2 * day, until: cutoff - day })).toEqual({
                visitors: 0, reached: 0, keepsDays, range: null,
            });
        } finally {
            try {
                await store.clear(partition);
                await store.clear(other);
            } finally {
                await dispose();
            }
        }
    });
}

describe('SQLite Analytics goal rate', () => {
    goalRateContract(async () => {
        const fixture = await createCaptureSqliteWalFixture();
        try {
            for (const migration of analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
            return { store: createSqliteAnalyticsStore(fixture.db, () => {}, keepsDays), dispose: () => fixture.dispose() };
        } catch (error) {
            await fixture.dispose();
            throw error;
        }
    }, 1);
});

const liveUrl = process.env.ANALYTICS_TEST_CH_URL;
describe.skipIf(!liveUrl)('ClickHouse Analytics goal rate', () => {
    goalRateContract(async () => {
        const endpoint = new URL(liveUrl!);
        const headers = {
            'X-ClickHouse-User': decodeURIComponent(endpoint.username || 'default'),
            'X-ClickHouse-Key': decodeURIComponent(endpoint.password),
        };
        endpoint.username = '';
        endpoint.password = '';
        endpoint.searchParams.set('wait_end_of_query', '1');
        const database = `goal_rate_${randomUUID().replaceAll('-', '')}`;
        // Setting retention changes the whole table, even when the inserted events are partitioned.
        async function manageDatabase(operation: 'CREATE' | 'DROP') {
            const response = await fetch(endpoint, { method: 'POST', headers, body: `${operation} DATABASE ${database}` });
            expect(response.ok, await response.text()).toBe(true);
        }
        await manageDatabase('CREATE');
        const url = new URL(liveUrl!);
        url.searchParams.set('database', database);
        const store = createClickHouseAnalyticsStore({ url, retentionDays: keepsDays });
        return { store, async dispose() {
            try {
                await store.close();
            } finally {
                await manageDatabase('DROP');
            }
        } };
    }, 1000);
});
