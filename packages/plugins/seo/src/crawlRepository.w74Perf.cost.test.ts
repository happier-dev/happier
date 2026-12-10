import { afterEach, describe, expect, it } from 'vitest';
import type { DaemonDatabase } from '@happier-dev/plugin-sdk/storage';
import { createCaptureSqliteFixture } from '../../telemetry/src/testing/sqlite.js';
import { seoDatabase } from './database.js';
import { finalizeGrowthHistoryImport } from './crawlRepository.js';

const opened: Array<ReturnType<typeof createCaptureSqliteFixture>> = [];
afterEach(async () => {
    while (opened.length) await opened.pop()!.close();
});

describe('finalizeGrowthHistoryImport SQL aggregation cost contract (W74)', () => {
    it('aggregates crawl page counts in SQL instead of paginating every page row through readJsonPage', async () => {
        const fixture = createCaptureSqliteFixture();
        opened.push(fixture);
        for (const migration of seoDatabase.migrations) await migration.up(fixture.db);
        const db = fixture.db;

        const siteId = 'site-w74';
        const crawlId = 'crawl-w74';
        const pageCount = 600;
        await db.execute(
            `INSERT INTO crawls(id,site_id,trigger,serving_url,state,started_at,pages_total,graph_observed)
             VALUES (?,?, 'manual','https://example.com/','succeeded',1000,?,0)`,
            [crawlId, siteId, pageCount],
        );

        const rows: string[] = [];
        for (let i = 0; i < pageCount; i += 1) {
            const statusCode = i % 10 === 0 ? 500 : i % 7 === 0 ? 404 : i % 5 === 0 ? 301 : 200;
            const fetchError = i % 15 === 0 ? 'timeout' : null;
            const robotsMeta = i % 12 === 0
                ? 'NOINDEX, follow'
                : i % 17 === 0
                    ? 'none'
                    : i % 19 === 0
                        ? 'mynoindex, index'
                        : i === 599
                            ? 'noindex\u00a0nofollow'
                            : 'index, follow';
            rows.push(JSON.stringify([crawlId, `https://example.com/p/${String(i).padStart(4, '0')}`, statusCode, fetchError, robotsMeta, 1, '[]', 'absent', 1000 + i]));
        }
        for (let start = 0; start < rows.length; start += 100) {
            await db.execute(
                `INSERT INTO crawl_pages(crawl_id,url,status_code,fetch_error,robots_meta,in_sitemap,schema_types,json_ld,fetched_at)
                 SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),json_extract(value,'$[3]'),
                        json_extract(value,'$[4]'),json_extract(value,'$[5]'),json_extract(value,'$[6]'),json_extract(value,'$[7]'),
                        json_extract(value,'$[8]')
                 FROM json_each(?)`,
                [`[${rows.slice(start, start + 100).join(',')}]`],
            );
        }
        await db.execute(
            `INSERT INTO crawl_links(crawl_id,source_url,target_url) VALUES (?,'https://example.com/p/0000','https://example.com/p/0001')`,
            [crawlId],
        );

        let queryCalls = 0;
        let totalRowsReturned = 0;
        const instrumented: DaemonDatabase = {
            ...db,
            async query(sql, params, options) {
                queryCalls += 1;
                const result = await db.query(sql, params, options);
                totalRowsReturned += result.length;
                return result;
            },
        };

        await finalizeGrowthHistoryImport(instrumented, siteId, new AbortController().signal);

        // Cost contract: must NOT pull all 600 crawl_pages rows through readJsonPage pagination.
        expect(queryCalls).toBeLessThanOrEqual(4);
        expect(totalRowsReturned).toBeLessThan(20);

        // Exact correctness verification including tricky robots_meta tokens & non-ASCII whitespace.
        const [updated] = await db.query<Record<string, number>>(
            `SELECT pages_total, pages_2xx, pages_3xx, pages_4xx, pages_5xx, pages_fetch_error, pages_noindex, graph_observed
             FROM crawls WHERE id=?`,
            [crawlId],
        );
        let expected2xx = 0, expected3xx = 0, expected4xx = 0, expected5xx = 0, expectedErr = 0, expectedNoindex = 0;
        for (let i = 0; i < pageCount; i += 1) {
            const statusCode = i % 10 === 0 ? 500 : i % 7 === 0 ? 404 : i % 5 === 0 ? 301 : 200;
            if (statusCode === 200) expected2xx += 1;
            else if (statusCode === 301) expected3xx += 1;
            else if (statusCode === 404) expected4xx += 1;
            else if (statusCode === 500) expected5xx += 1;
            if (i % 15 === 0) expectedErr += 1;
            if (i % 12 === 0 || i % 17 === 0 || i === 599) expectedNoindex += 1;
        }
        expect(updated).toEqual({
            pages_total: pageCount,
            pages_2xx: expected2xx,
            pages_3xx: expected3xx,
            pages_4xx: expected4xx,
            pages_5xx: expected5xx,
            pages_fetch_error: expectedErr,
            pages_noindex: expectedNoindex,
            graph_observed: 1,
        });
    });
});
