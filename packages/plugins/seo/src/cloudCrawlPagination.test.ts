import { afterEach, expect, it } from 'vitest';
import type { GrowthRow } from '@happier-dev/plugin-sdk/protocol';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } from '@happier-dev/plugin-sdk/storage';
import { createCaptureSqliteFixture } from '../../telemetry/src/testing/sqlite.js';
import { readCloudCrawlRow, seoHistoryRowId } from './crawlRepository.js';
import { diffCloudCrawl, listCloudPages } from './history.js';

const siteId = 'site';
const origin = 'https://crawl.example.test';
const signal = new AbortController().signal;
type Shape = 'native' | 'transferred';

function crawlRows(id: string, startedAt: number, urls: readonly string[], shape: Shape): GrowthRow[] {
    const rows: GrowthRow[] = [{
        id, kind: 'crawl', value: {
            header: { trigger: 'manual', servingUrl: origin, startedAt, finishedAt: startedAt + 1 },
            summary: { state: 'succeeded', pagesTotal: urls.length, truncated: false, sitemapStatus: 'present' },
        },
    }, ...urls.map((url): GrowthRow => ({
        id: JSON.stringify([id, url]), kind: 'crawlPage',
        value: { crawlId: id, page: { url, statusCode: 200, inSitemap: true, schemaTypes: [], jsonLd: '[]', fetchedAt: 3 } },
    }))];
    if (shape === 'native') return rows;
    return rows.map(item => {
        const decoded = readCloudCrawlRow(item, siteId);
        if (decoded?.table === 'crawls') {
            return { kind: 'seoHistory', id: seoHistoryRowId('crawls', id), value: decoded };
        }
        if (decoded?.table === 'crawl_pages') {
            return { kind: 'seoHistory', id: seoHistoryRowId('crawl_pages', id, decoded.row.url), value: decoded };
        }
        throw new Error('Expected a crawl header or page');
    });
}

const disposals: Array<() => void> = [];
afterEach(() => {
    for (const dispose of disposals.splice(0)) dispose();
});

// This storage boundary uses the same hex UTF-8 key order as Home's range reads.
async function history(rows: readonly GrowthRow[]): Promise<Parameters<typeof diffCloudCrawl>[2]> {
    const { db, close } = createCaptureSqliteFixture();
    disposals.push(close);
    await db.execute('CREATE TABLE history (kind TEXT, key TEXT COLLATE BINARY, position INTEGER, PRIMARY KEY (kind,key))');
    const key = (id: string) => Buffer.from(id, 'utf8').toString('hex');
    await db.transaction(async () => {
        for (const [position, row] of rows.entries()) {
            await db.execute('INSERT INTO history VALUES (?,?,?)', [row.kind, key(row.id), position]);
        }
    });
    return {
        async listSiteRows(_siteId, kind, page) {
            const found = 'ids' in page
                ? page.ids.length === 0 ? [] : await db.query<{ position: number }>(
                    `SELECT position FROM history WHERE kind=? AND key IN (${page.ids.map(() => '?').join(',')}) ORDER BY key`,
                    [kind, ...page.ids.map(key)])
                : await db.query<{ position: number }>(
                    'SELECT position FROM history WHERE kind=? AND key LIKE ? AND key>? ORDER BY key LIMIT ?',
                    [kind, key(page.idPrefix ?? '') + '%', key(page.afterId ?? ''), page.take]);
            return found.map(({ position }) => rows[position]);
        },
        async countSiteRows(_siteId, kind, prefix) {
            const [row] = await db.query<{ total: number }>(
                'SELECT count(*) AS total FROM history WHERE kind=? AND key LIKE ?', [kind, key(prefix ?? '') + '%']);
            return row.total;
        },
    };
}

async function walkPages<T extends { nextCursor: string | null }>(read: (after: string | undefined) => Promise<T>) {
    const pages: T[] = [];
    const cursors = new Set<string>();
    let cursor: string | null = null;
    do {
        const page = await read(cursor ?? undefined);
        pages.push(page);
        cursor = page.nextCursor;
        if (cursor !== null) {
            expect(cursors.has(cursor), 'Crawl cursor repeated').toBe(false);
            cursors.add(cursor);
        }
    } while (cursor !== null);
    return pages;
}

it.each(['native', 'transferred'] as const)('lists each %s crawl URL once in storage order', async shape => {
    const urls = ['/p!', '/p', '/p/', '/q/', '/q"', '/\ue000', '/\u{10000}'].map(path => origin + path);
    const service = await history(crawlRows('current', 2, [...urls].reverse(), shape));
    const pages = await walkPages(after => listCloudPages({ siteId, crawlId: 'current', limit: 2, after }, service, signal));

    expect(pages.map(page => page.items.map(({ url }) => url))).toEqual([
        urls.slice(0, 2), urls.slice(2, 4), urls.slice(4, 6), urls.slice(6),
    ]);
    expect(pages.map(page => page.nextCursor)).toEqual([urls[1], urls[3], urls[5], null]);
});

const diffCases = [
    { current: 'native', previous: 'native', shared: '/page', extra: '/page!', change: 'page_added' },
    { current: 'transferred', previous: 'transferred', shared: '/page', extra: '/page!', change: 'page_added' },
    { current: 'native', previous: 'transferred', shared: '/z', extra: '/z!', change: 'page_added' },
    { current: 'transferred', previous: 'native', shared: '/z', extra: '/z!', change: 'page_added' },
    { current: 'native', previous: 'transferred', shared: '/z', extra: '/z!', change: 'page_missing' },
    { current: 'transferred', previous: 'native', shared: '/z', extra: '/z!', change: 'page_missing' },
    { current: 'native', previous: 'transferred', shared: '/q"', extra: '/q/', change: 'page_added' },
    { current: 'transferred', previous: 'native', shared: '/\u{10000}', extra: '/\ue000', change: 'page_added' },
] as const;

it.each(diffCases)('reports only $change for $extra across a $previous to $current crawl boundary', async test => {
    const limit = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows;
    const shared = Array.from({ length: limit - 1 }, (_, index) => `${origin}/a-${String(index).padStart(6, '0')}`);
    shared.push(origin + test.shared);
    const extra = origin + test.extra;
    const longer = [...shared, extra];
    const added = test.change === 'page_added';
    const service = await history([
        ...crawlRows('previous', 1, added ? shared : longer, test.previous),
        ...crawlRows('current', 2, added ? longer : shared, test.current),
    ]);
    const pages = await walkPages(after => diffCloudCrawl(siteId, 'current', service, signal, after));

    expect(pages.flatMap(page => page.changes.map(({ code, url }) => ({ code, url }))))
        .toEqual([{ code: test.change, url: extra }]);
    expect(pages.map(page => page.nextCursor)).toEqual([extra, null]);
});
