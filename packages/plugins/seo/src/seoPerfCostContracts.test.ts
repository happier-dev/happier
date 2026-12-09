import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { crawlSite } from './crawler.js';
import type { Site } from './sites.js';
import { chartDays, crawlRows, deployMarkers, formatDay, formatMoment, searchDay, type SeoCrawl, type SeoReport } from './ui/model.js';

afterEach(() => vi.restoreAllMocks());

const site = {
    id: 'site', displayName: 'Example', baseUrl: 'http://93.184.216.34', serverId: 'server', homeMachineId: 'machine',
    environmentId: null, gscProperty: null, gscConnectedAccountId: null, noSitemapPageLimit: 50, createdAt: 0, updatedAt: 0,
} satisfies Site;

describe('SEO performance cost contracts', () => {
    it('crawlSite visits sitemap pages with bounded concurrency while enforcing requestLimit', async () => {
        let inFlight = 0;
        let maxInFlight = 0;
        const pagePaths = Array.from({ length: 12 }, (_, i) => `/page-${i}`);
        const sitemap = new TextEncoder().encode(
            `<urlset>${pagePaths.map(path => `<url><loc>${site.baseUrl}${path}</loc></url>`).join('')}</urlset>`,
        );
        const request = vi.fn<HttpService['request']>(async ({ url }) => {
            if (url.endsWith('/robots.txt') || url.endsWith('/llms.txt')) {
                return { status: 404, finalUrl: url, headers: {}, body: new Uint8Array() };
            }
            if (url.endsWith('/sitemap.xml')) {
                return { status: 200, finalUrl: url, headers: { 'content-type': 'application/xml' }, body: sitemap };
            }
            inFlight += 1;
            if (inFlight > maxInFlight) maxInFlight = inFlight;
            try {
                await new Promise<void>(resolve => setImmediate(resolve));
                return {
                    status: 200,
                    finalUrl: url,
                    headers: { 'content-type': 'text/html' },
                    body: Buffer.from(`<html><head><title>${url}</title></head><body><h1>${url}</h1></body></html>`),
                };
            } finally {
                inFlight -= 1;
            }
        });

        const result = await crawlSite(site, { request }, new AbortController().signal, undefined, { minHostDelayMs: 0 });
        expect(result.state).toBe('succeeded');
        expect(result.pages).toHaveLength(13); // home + 12 sitemap pages
        expect(maxInFlight).toBeGreaterThanOrEqual(4);
        expect(maxInFlight).toBeLessThanOrEqual(8);
    });

    it('reuses cached Intl.DateTimeFormat instances across 180 chart days and 40 deploy/crawl rows', () => {
        let dtfCalls = 0;
        const OrigDTF = Intl.DateTimeFormat;
        vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (this: unknown, ...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
            dtfCalls += 1;
            return new OrigDTF(...args);
        } as unknown as typeof Intl.DateTimeFormat);

        const now = Date.UTC(2026, 11, 2, 12, 0, 0);
        const daily = Array.from({ length: 180 }, (_, i) => {
            const d = new Date(now - (180 - i) * 86_400_000).toISOString().slice(0, 10);
            return { date: d, clicks: 100 + i, impressions: 1000 + i * 10, ctr: 0.1, position: 5.2 };
        });
        const days = chartDays(daily, '16m');
        const deploys = Array.from({ length: 40 }, (_, i) => ({
            crawlId: `crawl-${i}`,
            deploymentId: `dep-${i}`,
            commitSha: `abc1234${i}`,
            startedAt: now - i * 86_400_000,
            deploymentObservedAt: now - i * 86_400_000,
            impressionsChange: i % 2 === 0 ? 12 : -5,
        }));
        const report = { daily, deploys } as unknown as SeoReport;
        const markers = deployMarkers(report, days, { now });
        const crawls = deploys.map((d): SeoCrawl => ({
            crawlId: d.crawlId,
            siteId: 'site',
            deploymentId: d.deploymentId,
            commitSha: d.commitSha,
            trigger: 'deploy',
            state: 'succeeded',
            failureCode: null,
            startedAt: d.startedAt,
            finishedAt: d.startedAt + 1000,
            pagesTotal: 42,
            pages2xx: 42,
            pagesNoindex: 0,
            sitemapStatus: 'present',
            truncated: false,
            baseUrl: site.baseUrl,
            servingUrl: site.baseUrl,
            receiptRevision: null,
            deploymentObservedAt: d.deploymentObservedAt,
            discovery: 'sitemap',
        }));
        const rows = crawlRows(crawls, { now });
        formatDay('2026-12-01');
        searchDay(now);
        formatMoment(now - 86_400_000, now);

        expect(days).toHaveLength(180);
        expect(markers.length).toBeGreaterThan(0);
        expect(rows).toHaveLength(40);
        expect(dtfCalls).toBeLessThanOrEqual(6);
    });
});
