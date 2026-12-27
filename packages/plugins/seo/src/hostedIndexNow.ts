import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { cloudCrawlHeaders, readCloudCrawlPageRows, readPage, type CloudHistoryReader } from './crawlRepository.js';
import { indexableDeployChanges, readHostedDeployComparison, type HostedDeployComparison } from './history.js';
import { settleIndexNowHost, verifyPublishedIndexNowKey, type IndexNowReceiptStore } from './indexNow.js';
import type { HostReceipt } from './indexNowHistory.js';

export async function submitHostedDeployIndexNow(input: {
    siteId: string;
    deploymentId: string;
    receiptRevision?: number;
    key: string;
    baseUrl: string;
    comparison?: HostedDeployComparison;
    history: CloudHistoryReader;
    receiptStore(host: string): IndexNowReceiptStore;
    http: Pick<HttpService, 'request'>;
    signal: AbortSignal;
    retry?: boolean;
    host?: string;
}) {
    const { history, deploymentId, receiptRevision, siteId, signal, key } = input;
    const servesBaseOrigin = (servingUrl: string) => new URL(servingUrl).origin === new URL(input.baseUrl).origin;
    let comparison = input.comparison;
    if (!comparison) {
        const headers = await cloudCrawlHeaders(history, siteId, signal);
        const selected = headers.find(({ row }) => row.state === 'succeeded' && row.deployment_id === deploymentId
            && (receiptRevision === undefined || row.receipt_revision === receiptRevision));
        if (!selected) return { status: 'crawl_unavailable' as const };
        const pages = await readCloudCrawlPageRows(history, siteId, selected, signal);
        if (pages.length < selected.row.pages_total) return { status: 'no_changes' as const };
        if (!servesBaseOrigin(selected.row.serving_url)) return { status: 'no_changes' as const };
        comparison = await readHostedDeployComparison(siteId, {
            crawlId: selected.row.id, header: { startedAt: selected.row.started_at, servingUrl: selected.row.serving_url,
                receiptRevision: selected.row.receipt_revision },
            summary: { truncated: Boolean(selected.row.truncated), sitemapStatus: selected.row.sitemap_status },
            pages: pages.map(readPage),
        }, history, signal, headers);
    } else if (comparison.status === 'compared' && !servesBaseOrigin(comparison.crawl.header.servingUrl)) {
        return { status: 'no_changes' as const };
    }
    if (comparison.status !== 'compared') return { status: comparison.status };
    const { crawl, pages, previous } = comparison;
    const { header } = crawl;
    const changed = indexableDeployChanges([...pages.values()], {
        complete: !crawl.summary.truncated && !previous.truncated
            && crawl.summary.sitemapStatus === 'present' && previous.sitemap_status === 'present',
    });
    // The crawler already decided which redirects to visit. A link off the
    // observed homepage chain cannot supply the origin for the key.
    let servingPage = pages.get(header.servingUrl)?.after;
    const visited = new Set<string>();
    while (servingPage?.redirectUrl && !visited.has(servingPage.url)) {
        visited.add(servingPage.url);
        servingPage = pages.get(servingPage.redirectUrl)?.after;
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
