import { describe, expect, it, vi } from 'vitest';

import { createClickHouseAnalyticsStore } from './clickhouseStore.js';
import { readAnalyticsFunnel } from './funnels.js';
import { readAnalyticsOverview } from './overview.js';

describe('readAnalyticsOverview ClickHouse query batching cost contract', () => {
    it('folds 12 FINAL queries into 3 with visit metrics and 10 into 2 without visit metrics', async () => {
        const queries: string[] = [];
        const ndjson = (rows: readonly object[]) =>
            new Response(rows.map(row => JSON.stringify(row)).join('\n'), { status: 200 });
        const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
            const body = typeof init?.body === 'string' ? init.body : '';
            if (/FROM\s+analytics_events\s+FINAL/i.test(body)) {
                queries.push(body);
            }
            if (/CREATE\s+TABLE/i.test(body)) {
                return new Response('', { status: 200 });
            }
            if (/curPvEvents/.test(body)) {
                return ndjson([
                    { bucket: 0, isTotal: 1, curEvents: 5, curActors: 2, prevEvents: 3, prevActors: 1, curPvEvents: 4, curPvActors: 2, prevPvEvents: 2, prevPvActors: 1 },
                    { bucket: 1_000, isTotal: 0, curEvents: 5, curActors: 2, prevEvents: 0, prevActors: 0, curPvEvents: 4, curPvActors: 2, prevPvEvents: 0, prevPvActors: 0 },
                    { bucket: 0, isTotal: 0, curEvents: 0, curActors: 0, prevEvents: 3, prevActors: 1, curPvEvents: 0, curPvActors: 0, prevPvEvents: 2, prevPvActors: 1 },
                ]);
            }
            if (/LIMIT\s+\{limit:UInt64\}\s+BY\s+dim/i.test(body)) {
                return ndjson([
                    { dim: 'device', key: 'desktop', events: 5, actors: 2 },
                    { dim: 'service', key: 'web', events: 5, actors: 2 },
                    { dim: 'path', key: '/', events: 4, actors: 2 },
                ]);
            }
            if (/effectiveNextAt/.test(body)) {
                return ndjson([
                    { period: 'current', at: 1_000, visits: 2, bounces: 1 },
                    { period: 'previous', at: 0, visits: 1, bounces: 0 },
                ]);
            }
            return new Response('', { status: 200 });
        });

        const store = createClickHouseAnalyticsStore({
            url: 'http://clickhouse.test',
            fetch: fetchImpl as unknown as typeof fetch,
        });

        const withVisits = await readAnalyticsOverview(store, {
            partition: 'env-1',
            since: 1_000,
            until: 2_000,
            bucketMs: 1_000,
            limit: 10,
            includeVisitMetrics: true,
        });
        expect(queries).toHaveLength(3);
        expect(withVisits.trend.totalEvents).toBe(5);
        expect(withVisits.previous.totalEvents).toBe(3);
        expect(withVisits.pageviews.totalEvents).toBe(4);
        expect(withVisits.previousPageviews.totalEvents).toBe(2);
        expect(withVisits.breakdowns.device.rows).toEqual([{ key: 'desktop', events: 5, uniqueActors: 2 }]);
        expect(withVisits.visitMetrics).toEqual({
            current: { visits: 2, bounces: 1, buckets: [{ at: 1_000, visits: 2, bounces: 1 }] },
            previous: { visits: 1, bounces: 0, buckets: [{ at: 0, visits: 1, bounces: 0 }] },
        });

        queries.length = 0;
        await readAnalyticsOverview(store, {
            partition: 'env-1',
            since: 1_000,
            until: 2_000,
            bucketMs: 1_000,
            limit: 10,
        });
        expect(queries).toHaveLength(2);
    });

    it('runs a page\'s reads one after another, so their memory does not add up, and never holds back new events', async () => {
        let reading = 0;
        let mostReads = 0;
        let releaseReads: () => void = () => {};
        const readsMayFinish = new Promise<void>(resolve => { releaseReads = resolve; });
        const store = createClickHouseAnalyticsStore({
            url: 'http://clickhouse.test',
            fetch: (async (url, init) => {
                if (typeof init?.body !== 'string') {
                    return new Response('', { headers: { 'X-ClickHouse-Summary': JSON.stringify({ written_rows: '1' }) } });
                }
                if (!init.body.includes('FINAL')) return new Response('');
                mostReads = Math.max(mostReads, ++reading);
                await readsMayFinish;
                reading -= 1;
                return String(url).includes('failing') ? new Response('', { status: 500 }) : new Response('');
            }) satisfies typeof fetch,
        });
        const window = { partition: 'env-1', since: 1_000, until: 2_000 };
        const failed = store.queryTrend({ ...window, bucketMs: 1_000, event: 'failing' }).catch(() => 'failed');
        const page = Promise.all([
            readAnalyticsOverview(store, { ...window, bucketMs: 1_000, limit: 10, includeVisitMetrics: true }),
            readAnalyticsFunnel(store, { ...window, comparisonBucketMs: 1_000, steps: [{ event: 'start' }, { event: 'finish' }] }),
            store.queryRetention(window),
        ]);
        await expect(store.ingest('env-1', [{ id: 'event-1', at: 1_500, name: 'start' }])).resolves.toEqual({ accepted: 1 });
        releaseReads();
        await page;
        await failed;
        expect(mostReads).toBe(1);
    });

    it('shares one line of reads between everything in a process that reads the same store', async () => {
        let reading = 0;
        let mostReads = 0;
        const settings: (string | null)[] = [];
        // A saved View opens a store of its own beside the page's.
        const open = () => createClickHouseAnalyticsStore({
            url: 'http://shared.clickhouse.test',
            fetch: (async (url, init) => {
                if (!String(init?.body).includes('FINAL')) return new Response('');
                settings.push(new URL(String(url)).searchParams.get('cancel_http_readonly_queries_on_client_close'));
                mostReads = Math.max(mostReads, ++reading);
                await new Promise(resolve => setTimeout(resolve, 1));
                reading -= 1;
                return new Response('');
            }) satisfies typeof fetch,
        });
        const window = { partition: 'env-1', since: 1_000, until: 2_000, bucketMs: 1_000 };
        await Promise.all([open(), open(), open()].map(store => store.queryTrend(window)));
        expect(mostReads).toBe(1);
        // The next read starts when this one is given up, so the store has to end it too.
        expect(settings).toEqual(['1', '1', '1']);
    });
});
