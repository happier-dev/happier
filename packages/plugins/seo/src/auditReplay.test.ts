import { expect, it, vi } from 'vitest';
import type { GrowthRow } from '@happier-dev/plugin-sdk/protocol';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } from '@happier-dev/plugin-sdk/storage';
import { auditCrawl } from './audit.js';
import { cloudCrawlRows, createCrawlRecord, readCloudAuditSnapshot, readCloudCrawlRow, seoHistoryRowId, type CloudHistoryReader } from './crawlRepository.js';
import { crawlSite } from './crawler.js';
import { listCloudPages } from './history.js';

it('replays a selected Cloud crawl with its observed graph and current check policy', async () => {
    const root = 'http://93.184.216.34/';
    const destination = new URL('/docs', root).href;
    const signal = new AbortController().signal;
    const output = await crawlSite({ baseUrl: root, noSitemapPageLimit: 2, sitemapPageLimit: 2 }, {
        async request({ url }) {
            const html = url === root ? '<html><nav><a href="/docs">Docs</a></nav></html>'
                : url === destination ? '<html><title>Docs</title></html>' : '';
            return { status: html ? 200 : 404, finalUrl: url, headers: {}, body: Buffer.from(html) };
        },
    }, signal, undefined, { minHostDelayMs: 0 });
    const rows = ['old', 'new'].flatMap((id, index) => cloudCrawlRows(createCrawlRecord(id, {
        servingUrl: root, trigger: 'manual', startedAt: index, finishedAt: index + 1,
        deploymentId: null, environmentId: null, receiptRevision: null, deploymentObservedAt: null, commitSha: null,
    }, output)));
    const listSiteRows = vi.fn<CloudHistoryReader['listSiteRows']>(async (_siteId, kind, page) => {
        return rows.filter(row => row.kind === kind && ('ids' in page
            ? page.ids.includes(row.id) : page.idPrefix === undefined || row.id.startsWith(page.idPrefix)));
    });
    const service: CloudHistoryReader = { listSiteRows };
    const snapshot = await readCloudAuditSnapshot(service, 'site', signal, 'old');
    expect(snapshot?.crawl.crawlId).toBe('old');
    expect(listSiteRows.mock.calls.filter(([, kind]) => kind === 'crawl').map(([, , selection]) => selection))
        .toEqual([{ ids: ['old'] }]);
    if (!snapshot) throw new Error('Stored crawl is unavailable');
    expect(snapshot.pages[0].analysis?.edges).toContainEqual(expect.objectContaining({
        kind: 'link', sourceUrl: root, targetUrl: destination, anchor: 'Docs',
    }));
    const policy = [
        { code: 'missing_title', severity: 'Info' },
        { code: 'missing_meta_description', enabled: false },
    ] as const;
    const replay = auditCrawl(snapshot, policy);
    expect(replay.analysis).toMatchObject({ status: 'done', pages: [
        { url: root, depth: 0, inlinks: 0 }, { url: destination, depth: 1, inlinks: 1 },
    ] });
    expect(replay.findings).toContainEqual(expect.objectContaining({
        code: 'missing_title', severity: 'Info', guidance: expect.objectContaining({ fix: expect.any(String) }),
    }));
    expect(replay.findings.map(finding => finding.code)).not.toContain('missing_meta_description');
    expect(auditCrawl(snapshot, policy)).toEqual(replay);

    listSiteRows.mockClear();
    const listed = await listCloudPages({ siteId: 'site', crawlId: 'old', urls: [destination, root] }, service, signal);
    expect(listed.items.map(page => page.url)).toEqual([root, destination]);
    expect(listSiteRows.mock.calls.filter(([, kind]) => kind === 'crawlPage')).toHaveLength(1);
});

it('does not judge a linked file as a web page', async () => {
    const root = 'http://93.184.216.34/';
    const file = new URL('/guide.pdf', root).href;
    const signal = new AbortController().signal;
    const output = await crawlSite({ baseUrl: root, noSitemapPageLimit: 5, sitemapPageLimit: 5 }, {
        async request({ url }) {
            if (url === file) return { status: 200, finalUrl: url,
                headers: { 'content-type': 'application/pdf', 'x-robots-tag': 'noindex' }, body: Buffer.from('%PDF-1.7') };
            return url === root
                ? { status: 200, finalUrl: url, headers: { 'content-type': 'text/html' }, body: Buffer.from('<html><a href="/guide.pdf">Guide</a></html>') }
                : { status: 404, finalUrl: url, headers: {}, body: Buffer.from('') };
        },
    }, signal, undefined, { minHostDelayMs: 0 });
    const rows = cloudCrawlRows(createCrawlRecord('files', {
        servingUrl: root, trigger: 'manual', startedAt: 0, finishedAt: 1,
        deploymentId: null, environmentId: null, receiptRevision: null, deploymentObservedAt: null, commitSha: null,
    }, output));
    const snapshot = await readCloudAuditSnapshot({ listSiteRows: async (_siteId, kind, page) => rows.filter(row => row.kind === kind
        && ('ids' in page ? page.ids.includes(row.id) : page.idPrefix === undefined || row.id.startsWith(page.idPrefix))) }, 'site', signal, 'files');
    if (!snapshot) throw new Error('Stored crawl is unavailable');

    const { findings, graphCoverage } = auditCrawl(snapshot);
    expect(findings).toContainEqual(expect.objectContaining({ code: 'missing_title', urls: [root] }));
    expect(findings.filter(finding => finding.urls.includes(file))).toEqual([]);
    expect(graphCoverage).toEqual({ status: 'observed', unobservedTargets: 0 });
});

it.each(['native', 'imported'] as const)('pages selected %s Cloud crawl URLs without draining headers or future pages', async source => {
    const root = 'https://example.com/';
    const crawlId = 'selected';
    const signal = new AbortController().signal;
    const paths = ['alpha', 'beta', 'gamma', 'omega', 'zeta'];
    const output = await crawlSite({ baseUrl: root, noSitemapPageLimit: 10, sitemapPageLimit: 10 }, {
        async request({ url }) {
            const html = url === root ? paths.map(path => `<a href="/${path}">${path}</a>`).join('')
                : paths.some(path => url === root + path) ? '<title>Crawled</title>' : '';
            return { status: html ? 200 : 404, finalUrl: url, headers: {}, body: Buffer.from(html) };
        },
    }, signal, undefined, { minHostDelayMs: 0 });
    const nativeRows = cloudCrawlRows(createCrawlRecord(crawlId, {
        servingUrl: root, trigger: 'manual', startedAt: 1, finishedAt: 2,
        deploymentId: null, environmentId: null, receiptRevision: null, deploymentObservedAt: null, commitSha: null,
    }, output));
    const nativeHeader = nativeRows.find(row => row.kind === 'crawl');
    if (!nativeHeader) throw new Error('Stored crawl header expected');
    const importedRows = nativeRows.flatMap((item): GrowthRow[] => {
        const decoded = readCloudCrawlRow(item, 'site');
        if (decoded?.table === 'crawls') {
            return [{ kind: 'seoHistory', id: seoHistoryRowId('crawls', crawlId),
                value: { table: 'crawls', row: decoded.row } }];
        }
        if (decoded?.table === 'crawl_pages') {
            return [{ kind: 'seoHistory', id: seoHistoryRowId('crawl_pages', crawlId, decoded.row.url),
                value: { table: 'crawl_pages', row: decoded.row } }];
        }
        return [];
    });
    const unrelated = Array.from({
        length: 1 + PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows,
    }, (_, i): GrowthRow => ({ ...nativeHeader, id: `prior-${String(i).padStart(6, '0')}` }));
    const rows = [...unrelated, ...importedRows, ...(source === 'native' ? nativeRows : [])];
    const listSiteRows = vi.fn<CloudHistoryReader['listSiteRows']>(async (_siteId, kind, page) => {
        const matching = rows.filter(row => row.kind === kind && ('ids' in page
            ? page.ids.includes(row.id) : (page.idPrefix === undefined || row.id.startsWith(page.idPrefix))
                && (page.afterId === undefined || row.id > page.afterId)));
        return matching.sort((a, b) => a.id < b.id ? -1 : Number(a.id !== b.id))
            .slice(0, 'ids' in page ? undefined : page.take);
    });
    const service = { listSiteRows };
    const urls = ['zeta', 'alpha', '0-missing', 'gamma', 'beta', 'omega', 'alpha'].map(path => root + path);
    const input = { siteId: 'site', crawlId, urls, limit: 2 };
    const first = await listCloudPages(input, service, signal);
    const second = await listCloudPages({ ...input, after: first.nextCursor ?? undefined }, service, signal);
    const third = await listCloudPages({ ...input, after: second.nextCursor ?? undefined }, service, signal);
    expect([first, second, third].map(({ items, nextCursor }) => ({ urls: items.map(page => page.url), nextCursor }))).toEqual([
        { urls: [root + 'alpha', root + 'beta'], nextCursor: root + 'beta' },
        { urls: [root + 'gamma', root + 'omega'], nextCursor: root + 'omega' },
        { urls: [root + 'zeta'], nextCursor: null },
    ]);
    const pageId = (url: string) => source === 'native'
        ? JSON.stringify([crawlId, url]) : seoHistoryRowId('crawl_pages', crawlId, url);
    const pageKind = source === 'native' ? 'crawlPage' : 'seoHistory';
    const readHeaders = [[input.siteId, 'crawl', { ids: [crawlId] }, { signal }],
        ...(source === 'imported' ? [[input.siteId, 'seoHistory', { ids: [seoHistoryRowId('crawls', crawlId)] }, { signal }]] : [])];
    const pageRead = (...paths: string[]) => [input.siteId, pageKind, { ids: paths.map(path => pageId(root + path)) }, { signal }];
    expect(listSiteRows.mock.calls).toEqual([
        ...readHeaders, pageRead('0-missing', 'alpha', 'beta'), pageRead('gamma'),
        ...readHeaders, pageRead('gamma', 'omega', 'zeta'),
        ...readHeaders, pageRead('zeta'),
    ]);
});
