import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { createCrawlRecord, persistMachineCrawl } from './crawlRepository.js';
import type { crawlSite } from './crawler.js';
import { openSeoDatabase } from './database.js';
import { notifyCriticalRegression } from './history.js';
import english from './i18n/en.json' with { type: 'json' };
import { cloudCrawlLimits, integer, readHistoryPlacement, readSite, text, writeSiteHistory } from './sites.js';

export const crawlInput = defineProtocolObject({ siteId: text, deploymentId: text.optional(),
    receiptRevision: integer.optional(), deploymentObservedAt: integer.optional(), trigger: text.optional() }, { policy: 'closed' });

type CrawlResult = {
    crawlId: string; state: Awaited<ReturnType<typeof crawlSite>>['state']; failureCode: string | null;
    pagesTotal: number; commitSha: string | null; notification: Awaited<ReturnType<typeof notifyCriticalRegression>>;
    usageSettlementError?: 'usage_settlement_failed';
};

const failureWords: Readonly<Record<string, string>> = english;

function rejectFailedCrawl({ state, failureCode, crawlId }: Pick<CrawlResult, 'state' | 'failureCode' | 'crawlId'>) {
    if (state !== 'failed') return;
    const code = failureCode ?? 'growth_execution_failed';
    throw new PluginError({
        code, message: failureWords[`plugins.seo.failure.${code}`] ?? english['plugins.seo.ui.crawlFailed'],
        details: { crawlId }, effectAttempted: true,
    });
}

export async function runCrawl(
    input: ReturnType<typeof crawlInput.parse>, context: PluginInvocationContext, publish: (siteId: string) => void,
): Promise<CrawlResult> {
    const { value: site } = await readSite(input.siteId, context);
    const { service, placement } = await readHistoryPlacement(site.id, context);
    if (placement?.placement.kind === 'moving') throw new PluginError({ code: 'placement_conflict' });
    if (placement?.placement.kind === 'cloud') {
        if (input.deploymentId || !service.runSeoCrawl) throw new PluginError({ code: 'seo_cloud_crawl_unavailable' });
        const result = await service.runSeoCrawl(site.id, {
            baseUrl: site.baseUrl, ...cloudCrawlLimits(site), displayName: site.displayName,
        }, { idempotencyKey: context.invocationId ?? globalThis.crypto.randomUUID(), signal: context.signal });
        if (!result.ok) throw new PluginError({
            code: result.error,
            message: result.error === 'bucket_limit_exceeded' ? english['plugins.seo.ui.crawlStoppedAtThePage'] : undefined,
        });
        const { ok: _ok, ...crawl } = result;
        publish(site.id);
        rejectFailedCrawl(crawl);
        return { ...crawl, commitSha: null, notification: null };
    }
    if (context.chosenMachine?.machineId !== site.homeMachineId) {
        throw new PluginError({ code: 'seo_history_machine_unavailable', details: { homeMachineId: site.homeMachineId } });
    }
    const { crawlSite } = await import('./crawler.js');
    const db = await openSeoDatabase(context);
    const crawlId = globalThis.crypto.randomUUID();
    const startedAt = Date.now();
    const { signal } = context;
    let deploymentObservedAt = input.deploymentId ? input.deploymentObservedAt ?? null : null;
    let commitSha: string | null = null;
    if (input.deploymentId) {
        const receipt = await context.services.actions.execute('deployments.receipts.get', {
            serverId: site.serverId, ...(site.environmentId ? { environmentId: site.environmentId } : {}),
            deploymentId: input.deploymentId, projection: 'investigation',
        }, { signal });
        if ('ok' in receipt && receipt.ok) {
            deploymentObservedAt ??= receipt.deployment?.settledAtMs ?? null;
            const built = receipt.investigation?.sourceLabel;
            if (built?.kind === 'repository') commitSha = built.sha;
        }
    }
    const header = {
        trigger: input.deploymentId ? 'deploy' : input.trigger === 'schedule' ? 'schedule' : 'manual',
        environmentId: site.environmentId, deploymentId: input.deploymentId ?? null,
        receiptRevision: input.receiptRevision ?? null, deploymentObservedAt, commitSha,
        servingUrl: site.baseUrl, startedAt, finishedAt: null,
    };
    context.operation?.update({ phase: 'crawling', label: 'Crawling site' });
    const result = await crawlSite(site, undefined, signal, undefined, { allowPrivateSite: true });
    await writeSiteHistory(site.id, context, () => persistMachineCrawl(db, site.id,
        createCrawlRecord(crawlId, { ...header, finishedAt: Date.now() }, result), signal));
    publish(site.id);
    rejectFailedCrawl({ state: result.state, failureCode: result.failureCode, crawlId });
    const notification = header.deploymentId
        ? await notifyCriticalRegression(site.id, crawlId, header.deploymentId, db, context) : null;
    return { crawlId, state: result.state, failureCode: result.failureCode, pagesTotal: result.pages.length,
        commitSha: header.commitSha, notification };
}
