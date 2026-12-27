import { PluginError } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolObject,
    type GrowthIndexNowHostReceipt, type GrowthIndexNowResult, type GrowthRow } from '@happier-dev/plugin-sdk/protocol';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } from '@happier-dev/plugin-sdk/storage';
import { seoHistoryRowId, transferPrefix, type CloudHistoryReader } from './crawlRepository.js';
import { integer, text, type Site } from './sites.js';

const closed = { policy: 'closed' } as const;
export const indexNowInput = defineProtocolObject({
    siteId: text, deploymentId: text.optional(), receiptRevision: integer.optional(),
    urls: defineProtocolArray(text).optional(),
    retry: defineProtocolLiteral(true).optional(), host: text.optional(),
}, closed);
const receiptCursor = defineProtocolObject({ key: text, host: text }, closed);
export const indexNowReceiptsInput = defineProtocolObject({
    siteId: text, deploymentId: text.optional(), after: receiptCursor.optional(),
}, closed);
export type HostReceipt = GrowthIndexNowHostReceipt;

export const hostedIndexNowReceiptId = (siteId: string, deploymentId: string, host: string) =>
    seoHistoryRowId('indexnow_results', siteId, deploymentId, host);

export function hostedIndexNowReceiptRow(siteId: string, deploymentId: string, host: string, result: HostReceipt): Extract<GrowthRow, { kind: 'seoHistory' }> {
    return { kind: 'seoHistory', id: hostedIndexNowReceiptId(siteId, deploymentId, host),
        value: { table: 'indexnow_results', row: { site_id: siteId, deployment_id: deploymentId, host,
            result: JSON.stringify(result) } } };
}

function decodeHostedIndexNowReceipt(row: GrowthRow | null) {
    if (row?.kind !== 'seoHistory' || row.value.table !== 'indexnow_results') return undefined;
    const raw = row.value.row;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)
        || typeof raw.result !== 'string' || typeof raw.deployment_id !== 'string') return undefined;
    const result = JSON.parse(raw.result) as HostReceipt;
    return { key: raw.deployment_id, result };
}

export function readHostedIndexNowReceipt(row: GrowthRow | null): HostReceipt | undefined {
    return decodeHostedIndexNowReceipt(row)?.result;
}

export async function readCloudIndexNowReceipts(input: ReturnType<typeof indexNowReceiptsInput.parse>,
    service: CloudHistoryReader, signal: AbortSignal) {
    const idPrefix = transferPrefix('indexnow_results', input.siteId);
    const take = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows;
    const afterId = input.after ? hostedIndexNowReceiptId(input.siteId, input.after.key, input.after.host) : undefined;
    const page = await service.listSiteRows(input.siteId, 'seoHistory', { afterId, idPrefix, take }, { signal });
    const receipts = page.flatMap(row => {
        const decoded = decodeHostedIndexNowReceipt(row);
        return decoded ? [{ ...decoded.result, key: decoded.key, deploymentId: decoded.result.deploymentId ?? decoded.key }] : [];
    });
    const last = receipts.at(-1);
    return { placement: 'cloud' as const, items: input.deploymentId ? receipts.filter(row => row.deploymentId === input.deploymentId) : receipts,
        nextCursor: page.length === take && last ? { key: last.key, host: last.host } : null };
}

export async function retryCloudIndexNow(input: ReturnType<typeof indexNowInput.parse>, site: Site,
    service: NonNullable<PluginAccountActionContext['services']['growthPlacement']>, signal: AbortSignal): Promise<GrowthIndexNowResult> {
    const automationId = site.workflowTriggers?.deploy?.automationId;
    if (!automationId || !service.retryIndexNow) throw new PluginError({ code: 'seo_indexnow_cloud_unavailable' });
    if (!input.retry || !input.deploymentId || input.urls) throw new PluginError({ code: 'seo_indexnow_cloud_retry_required' });
    return service.retryIndexNow(site.id, {
        automationId, deploymentId: input.deploymentId, host: input.host, receiptRevision: input.receiptRevision,
    }, { signal });
}
