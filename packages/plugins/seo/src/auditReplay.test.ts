import { expect, it } from 'vitest';
import { auditCrawl } from './audit.js';
import { cloudCrawlRows, createCrawlRecord, readCloudAuditSnapshot, type CloudHistoryReader } from './crawlRepository.js';
import { crawlSite } from './crawler.js';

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
    const service: CloudHistoryReader = {
        async listSiteRows(_siteId, kind, page) {
            return rows.filter(row => row.kind === kind && (page.idPrefix === undefined || row.id.startsWith(page.idPrefix)));
        },
    };
    const snapshot = await readCloudAuditSnapshot(service, 'site', signal, 'old');
    expect(snapshot?.crawl.crawlId).toBe('old');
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
});
