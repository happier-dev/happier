import { createFetchPluginHttpRuntime } from '@happier-dev/cli-common/plugins/http';
import type { GrowthIndexNowRetryInput } from '@happier-dev/protocol/growth/growthPlacementV1';
import { hostedIndexNowReceiptId, hostedIndexNowReceiptRow, readHostedIndexNowReceipt, submitHostedDeployIndexNow,
    type createCrawlRecord } from '@happier-dev/plugins-seo/hosted';

import { lockActiveGrowthRunInTx, type CloudGrowthAttempt } from '@/app/automations/automationCloudGrowthUsage';
import { createHostedGrowthStore } from '@/app/growth/growthStore';
import { readCloudSeoCrawlTarget } from '@/app/growth/verifiedCloudGrowthJobs';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';

export async function publishHostedDeployIndexNow(input: {
    attempt: CloudGrowthAttempt;
    siteId: string;
    placementRevision: number;
    deploymentId: string;
    key: string;
    baseUrl: string;
    crawl: ReturnType<typeof createCrawlRecord>;
    signal: AbortSignal;
}) {
    return submit({ ...input, accountId: input.attempt.accountId });
}

export async function retryHostedDeployIndexNow(input: GrowthIndexNowRetryInput & {
    accountId: string; siteId: string; signal: AbortSignal;
}) {
    const { accountId, siteId } = input;
    const store = createHostedGrowthStore(accountId);
    const placement = await store.readPlacement(siteId);
    if (placement?.placement.kind !== 'cloud') return null;
    const automation = await db.automation.findFirst({
        where: { id: input.automationId, accountId, cloudSiteId: siteId, cloudJobKind: 'seo_crawl', enabled: true, deletedAt: null },
        select: { cloudGrowthTarget: true },
    });
    const target = readCloudSeoCrawlTarget(automation?.cloudGrowthTarget);
    if (!target || target.siteId !== siteId) return null;
    if (!target.indexNowKey) return { status: 'disabled' as const };
    return submit({ ...input, placementRevision: placement.revision, key: target.indexNowKey, baseUrl: target.baseUrl, retry: true });
}

function submit(input: Pick<Parameters<typeof submitHostedDeployIndexNow>[0], 'baseUrl' | 'crawl' | 'deploymentId' | 'host' | 'key' | 'retry' | 'signal' | 'siteId'> & {
    accountId: string; placementRevision: number; attempt?: CloudGrowthAttempt;
}) {
    const { accountId, attempt, siteId, placementRevision, deploymentId, signal } = input;
    const store = createHostedGrowthStore(accountId);
    return submitHostedDeployIndexNow({ ...input, http: createFetchPluginHttpRuntime(globalThis.fetch), history: store,
        receiptStore(host) {
            const row = (result: Parameters<typeof hostedIndexNowReceiptRow>[3]) =>
                hostedIndexNowReceiptRow(siteId, deploymentId, host, result);
            return {
                async read() {
                    const id = hostedIndexNowReceiptId(siteId, deploymentId, host);
                    return readHostedIndexNowReceipt(await store.readSiteRow(siteId, 'seoHistory', id));
                },
                compareAndSet: (expected, next) => inTx(async tx => {
                    if (attempt && !await lockActiveGrowthRunInTx(tx, attempt)) return false;
                    return store.compareAndSetSeoReceiptInTx(tx, siteId, placementRevision, expected ? row(expected) : null, row(next));
                }, { signal }),
            };
        },
    });
}
