import { PluginError } from '@happier-dev/plugin-sdk';
import { crawlSite as crawlHtml, MAX_SITEMAP_PAGES, type CrawlPageBudget } from './crawler.js';
export { MAX_CRAWL_CONCURRENCY, MAX_SITEMAP_PAGES } from './crawler.js';
import { httpUrl } from './sites.js';

export { projectHostedBingObservation, readReplacedTransferredGscRows } from './searchPerformance.js';
export { auditCrawl } from './audit.js';
export { fetchHostedGscSync, hostedGscSyncSnapshotSchema, projectSearchDecayNotice, queryPageDimensions, readHostedGscDeployDays,
    readEmptyDeployPageStarts, readHostedGscSyncBasis, type HostedGscSyncBasis } from './gsc.js';
export { exchangeGscServiceAccountToken, parseHostedGscServiceAccount, parseHostedGscCredential,
    invokeHostedGscCredential } from './gscAccount.js';
export { exchangeGscOAuthGrant, GSC_OAUTH_SCOPE, GSC_OAUTH_TOKEN_URL, type GscOAuthWebClient } from './gscOAuth.js';

/** Hosted crawls use the crawler's public-address, connection-pinned transport and the admitted Plan ceiling. */
export function crawlSite(input: { baseUrl: string; maxPages?: number; noSitemapPageLimit?: number; reservedPages: number;
    reserveMorePages?: CrawlPageBudget['reserveMorePages']; signal: AbortSignal; onPage?: (current: number) => void | Promise<void> }) {
    const url = httpUrl(input.baseUrl);
    const noSitemapPageLimit = input.noSitemapPageLimit ?? input.maxPages;
    if (!url || noSitemapPageLimit === undefined
        || ![input.maxPages ?? noSitemapPageLimit, noSitemapPageLimit].every(limit => Number.isSafeInteger(limit) && limit >= 1)) {
        throw new PluginError({ code: 'invalid_input' });
    }
    return crawlHtml({ baseUrl: url.href, sitemapPageLimit: input.maxPages, noSitemapPageLimit }, undefined, input.signal,
        input.onPage, input.reserveMorePages
            ? { maxPages: Math.max(input.maxPages ?? MAX_SITEMAP_PAGES, noSitemapPageLimit),
                pageBudget: { reservedPages: input.reservedPages, reserveMorePages: input.reserveMorePages } }
            : { maxPages: input.reservedPages });
}

export { cloudCrawlRows, createCrawlRecord } from './crawlRepository.js';
export { hostedIndexNowReceiptId, hostedIndexNowReceiptRow, readHostedIndexNowReceipt } from './indexNowHistory.js';
export { submitHostedDeployIndexNow } from './hostedIndexNow.js';
export { projectHostedCriticalRegressionNotice, readHostedDeployComparison, type HostedDeployComparison } from './history.js';

export { readCloudDeployLearningDocument } from './deployLearning.js';
export { deployImpactLearning, SEO_DEPLOY_IMPACT_LEARNING } from './workflow.js';
export { measureHostedSpeed } from './hostedSpeed.js';
