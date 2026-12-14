import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { cloudCrawlHeaders, readCloudCrawlPageRows, readPage,
    type CloudHistoryReader, type Crawl, type CrawlRecord } from './crawlRepository.js';
import { indexableDeployChanges } from './history.js';
import { settleIndexNowHost, verifyPublishedIndexNowKey, type HostReceipt, type IndexNowReceiptStore } from './indexNow.js';
import type { Page } from './crawler.js';

export async function submitHostedDeployIndexNow(input: {
    siteId: string;
    deploymentId: string;
    receiptRevision?: number;
    key: string;
    baseUrl: string;
    crawl?: Pick<CrawlRecord, 'crawlId' | 'pages'> & {
        header: Pick<CrawlRecord['header'], 'servingUrl' | 'startedAt' | 'receiptRevision'>;
        summary: { truncated: boolean; sitemapStatus: Crawl['sitemap_status'] };
    };
    history: CloudHistoryReader;
    receiptStore(host: string): IndexNowReceiptStore;
    http: Pick<HttpService, 'request'>;
    signal: AbortSignal;
    retry?: boolean;
    host?: string;
}) {
    const { history, deploymentId, receiptRevision, siteId, signal, key } = input;
    const headers = await cloudCrawlHeaders(history, siteId, signal);
    let crawl = input.crawl;
    if (!crawl) {
        const selected = headers.find(({ row }) => row.state === 'succeeded' && row.deployment_id === deploymentId
            && (receiptRevision === undefined || row.receipt_revision === receiptRevision));
        if (!selected) return { status: 'crawl_unavailable' as const };
        const pages = await readCloudCrawlPageRows(history, siteId, selected, signal);
        if (pages.length < selected.row.pages_total) return { status: 'no_changes' as const };
        crawl = { crawlId: selected.row.id, header: { startedAt: selected.row.started_at, servingUrl: selected.row.serving_url,
            receiptRevision: selected.row.receipt_revision },
            summary: { truncated: Boolean(selected.row.truncated), sitemapStatus: selected.row.sitemap_status },
            pages: pages.map(readPage) };
    }
    const { crawlId, header } = crawl;
    if (new URL(header.servingUrl).origin !== new URL(input.baseUrl).origin) return { status: 'no_changes' as const };
    const previous = headers.find(({ row }) =>
        row.state === 'succeeded' && row.id !== crawlId
        && (row.started_at < header.startedAt || (row.started_at === header.startedAt && row.id < crawlId)));
    if (!previous) return { status: 'no_baseline' as const };
    const previousPages = await readCloudCrawlPageRows(history, siteId, previous, signal);
    if (previousPages.length < previous.row.pages_total) return { status: 'no_changes' as const };
    const rows = new Map<string, { before: Page | null; after: Page | null }>();
    for (const row of previousPages) rows.set(row.url, { before: readPage(row), after: null });
    for (const page of crawl.pages) rows.set(page.url, { before: rows.get(page.url)?.before ?? null, after: page });
    const changed = indexableDeployChanges([...rows.values()], {
        complete: !crawl.summary.truncated && !previous.row.truncated
            && crawl.summary.sitemapStatus === 'present' && previous.row.sitemap_status === 'present',
    });
    // The crawler already decided which redirects to visit. A link off the
    // observed homepage chain cannot supply the origin for the key.
    let servingPage = rows.get(header.servingUrl)?.after;
    const visited = new Set<string>();
    while (servingPage?.redirectUrl && !visited.has(servingPage.url)) {
        visited.add(servingPage.url);
        servingPage = rows.get(servingPage.redirectUrl)?.after;
    }
    if (!servingPage || servingPage.redirectUrl) return { status: 'no_changes' as const };
    const siteUrl = new URL(servingPage.url);
    if (input.host && input.host !== siteUrl.host) return { status: 'no_changes' as const };
    return settleIndexNowHost({ identity: ['cloud', siteId, deploymentId, siteUrl.host], siteUrl, key, signal,
        retry: input.retry, requireReceipt: input.retry, http: input.http, store: input.receiptStore(siteUrl.host),
        receiptScope: header.receiptRevision === null ? undefined : { receiptRevision: header.receiptRevision },
        select: async () => ({ urls: changed.filter(raw => new URL(raw).origin === siteUrl.origin).sort() }),
        verifyKey: location => verifyPublishedIndexNowKey(location, key, signal),
    });
}
