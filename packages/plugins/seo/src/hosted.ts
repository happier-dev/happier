import { PluginError } from '@happier-dev/plugin-sdk';
import { crawlSite as crawlHtml } from './crawler.js';
import { httpUrl } from './sites.js';

export { auditCrawl } from './audit.js';
export { fetchHostedGscSync, hostedGscSyncSnapshotSchema, projectSearchDecayNotice, readHostedGscDeployDays,
    readHostedGscSyncBasis, type HostedGscSyncBasis } from './gsc.js';
export { exchangeGscServiceAccountToken, parseHostedGscServiceAccount, parseHostedGscCredential,
    invokeHostedGscCredential } from './gscAccount.js';

/** Hosted crawls always use the crawler's public-address, connection-pinned transport. */
export function crawlSite(input: { baseUrl: string; maxPages: number; signal: AbortSignal; onPage?: (current: number) => void | Promise<void> }) {
    const url = httpUrl(input.baseUrl);
    if (!url || !Number.isSafeInteger(input.maxPages) || input.maxPages < 1) {
        throw new PluginError({ code: 'invalid_input' });
    }
    return crawlHtml({ baseUrl: url.href, noSitemapPageLimit: input.maxPages }, undefined, input.signal,
        input.onPage, { maxPages: input.maxPages });
}

export { cloudCrawlRows, createCrawlRecord } from './crawlRepository.js';
export { hostedIndexNowReceiptId, hostedIndexNowReceiptRow, readHostedIndexNowReceipt } from './indexNow.js';
export { submitHostedDeployIndexNow } from './hostedIndexNow.js';
export { projectHostedCriticalRegressionNotice, readHostedDeployComparison, type HostedDeployComparison } from './history.js';

export { readCloudDeployLearningDocument } from './deployLearning.js';
export { deployImpactLearning, SEO_DEPLOY_IMPACT_LEARNING } from './workflow.js';
export { measureHostedSpeed } from './hostedSpeed.js';
