import { afterEach, expect, it } from 'vitest';
import { createCaptureSqliteFixture } from '../../telemetry/src/testing/sqlite.js';
import { seoDatabase } from './database.js';
import { exportSiteHistoryPage, finalizeGrowthHistoryImport, importGrowthHistoryPage, SEO_HISTORY_TABLES } from './growthHistoryTransfer.js';

const opened: Array<ReturnType<typeof createCaptureSqliteFixture>> = [];
afterEach(async () => { while (opened.length) await opened.pop()!.close(); });

async function database() {
    const fixture = createCaptureSqliteFixture();
    opened.push(fixture);
    for (const migration of seoDatabase.migrations) await migration.up(fixture.db);
    return fixture.db;
}

it('transfers retained crawl pages, links and Search Console rows without importing another site', async () => {
    const source = await database();
    const target = await database();
    const siteId = 'site-one';
    const crawlId = 'crawl-one';
    await source.execute(`INSERT INTO crawls(id,site_id,trigger,serving_url,state,started_at,pages_total)
        VALUES (?,?, 'manual','https://example.com/','succeeded',123,1)`, [crawlId, siteId]);
    await source.execute(`INSERT INTO crawl_pages(crawl_id,url,in_sitemap,schema_types,json_ld,fetched_at)
        VALUES (?, 'https://example.com/',1,'[]','absent',124)`, [crawlId]);
    await source.execute(`INSERT INTO crawl_links(crawl_id,source_url,target_url)
        VALUES (?,'https://example.com/','https://example.com/about')`, [crawlId]);
    await source.execute(`INSERT INTO search_daily VALUES (?,'gsc','sc-domain:example.com','2026-12-05',4,10,0.4,2,125)`, [siteId]);
    await source.execute(`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<104)
        INSERT INTO search_daily SELECT ?,'gsc','sc-domain:example.com',date('2026-01-01','+' || i || ' day'),
            1,10,0.1,3,125 FROM n`, [siteId]);
    await source.execute(`INSERT INTO search_daily VALUES ('site-two','gsc','sc-domain:other.com','2026-12-05',99,99,1,1,125)`);

    const signal = new AbortController().signal;
    const transferred = [];
    for (const table of Object.keys(SEO_HISTORY_TABLES) as Array<keyof typeof SEO_HISTORY_TABLES>) {
        let cursor: string | null = null;
        do {
            const page = await exportSiteHistoryPage(source, siteId, table, cursor, signal);
            transferred.push(...page.rows);
            cursor = page.nextCursor;
        } while (cursor);
    }
    await importGrowthHistoryPage(target, siteId, transferred, signal);
    await importGrowthHistoryPage(target, siteId, transferred, signal);
    expect(await target.query('SELECT id,site_id,pages_total FROM crawls')).toEqual([{ id: crawlId, site_id: siteId, pages_total: 1 }]);
    expect(await target.query('SELECT crawl_id,url FROM crawl_pages')).toEqual([{ crawl_id: crawlId, url: 'https://example.com/' }]);
    expect(await target.query('SELECT crawl_id,source_url,target_url FROM crawl_links')).toEqual([{
        crawl_id: crawlId, source_url: 'https://example.com/', target_url: 'https://example.com/about',
    }]);
    expect(await target.query('SELECT count(*) AS total, max(clicks) AS max_clicks FROM search_daily'))
        .toEqual([{ total: 106, max_clicks: 4 }]);
    const foreign = transferred.find(row => row.kind === 'seoHistory' && row.value.table === 'search_daily');
    if (!foreign || foreign.kind !== 'seoHistory') throw new Error('Expected daily history');
    await expect(importGrowthHistoryPage(target, 'site-two', [foreign], signal))
        .rejects.toMatchObject({ code: 'seo_history_site_mismatch' });
});

it('imports Cloud crawl detail and final Search Console dates into the local history schema', async () => {
    const target = await database();
    const siteId = 'cloud-site';
    const crawlId = 'cloud-crawl';
    const signal = new AbortController().signal;
    const rows = [{ kind: 'crawl', id: crawlId, value: {
        header: { servingUrl: 'https://example.com/', trigger: 'manual', environmentId: null,
            deploymentId: null, receiptRevision: null, deploymentObservedAt: null, commitSha: null,
            startedAt: 123, finishedAt: 125 },
        summary: { state: 'succeeded', failureCode: null, discovery: 'sitemap', sitemapStatus: 'present',
            truncated: false, pagesTotal: 1, robots: null, llms: null },
    } }, { kind: 'crawlPage', id: JSON.stringify([crawlId, 'https://example.com/']), value: {
        crawlId, page: { url: 'https://example.com/', statusCode: 200, fetchError: null,
            redirectUrl: null, title: 'Home', metaDescription: null, canonicalUrl: null, h1: null,
            robotsMeta: 'noindex', inSitemap: true, ogTitle: null, ogDescription: null, ogImage: null,
            schemaTypes: [], jsonLd: 'absent', canonicalStatus: null, ttfbMs: 12, fetchedAt: 124 },
    } }, { kind: 'crawlLink', id: JSON.stringify([crawlId, 'https://example.com/', 'https://example.com/about']),
        value: { crawlId, sourceUrl: 'https://example.com/', targetUrl: 'https://example.com/about' } },
    { kind: 'gscDay', id: 'sc-domain:example.com:2026-12-05', value: { property: 'sc-domain:example.com',
        date: '2026-12-05', clicks: 4, impressions: 10, ctr: 0.4, position: 2, syncedAt: 130 } },
    { kind: 'gscDay', id: 'sc-domain:example.com:2026-12-04', value: { property: 'sc-domain:example.com',
        date: '2026-12-04', clicks: 3, impressions: 8, ctr: 0.375, position: 3 } },
    { kind: 'gscDimension', id: JSON.stringify(['sc-domain:example.com', 'query', 'growth']), value: {
        property: 'sc-domain:example.com', dimension: 'query', key: 'growth', windowStart: '2026-11-08',
        windowEnd: '2026-12-05', clicks: 4, impressions: 10, ctr: 0.4, position: 2, syncedAt: 130,
    } }] as const;
    await importGrowthHistoryPage(target, siteId, rows, signal);
    await finalizeGrowthHistoryImport(target, siteId, signal);
    expect(await target.query('SELECT id,site_id,started_at,pages_total,pages_2xx,pages_noindex FROM crawls'))
        .toEqual([{ id: crawlId, site_id: siteId, started_at: 123, pages_total: 1, pages_2xx: 1, pages_noindex: 1 }]);
    expect(await target.query('SELECT title,robots_meta FROM crawl_pages')).toEqual([{ title: 'Home', robots_meta: 'noindex' }]);
    expect(await target.query('SELECT source_url,target_url FROM crawl_links')).toEqual([{
        source_url: 'https://example.com/', target_url: 'https://example.com/about',
    }]);
    expect(await target.query('SELECT date,clicks,synced_at FROM search_daily ORDER BY date')).toEqual([
        { date: '2026-12-04', clicks: 3, synced_at: expect.any(Number) },
        { date: '2026-12-05', clicks: 4, synced_at: 130 },
    ]);
    expect(await target.query('SELECT dimension,key,window_end,synced_at FROM search_dimensions'))
        .toEqual([{ dimension: 'query', key: 'growth', window_end: '2026-12-05', synced_at: 130 }]);
});
