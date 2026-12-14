import { createHash } from 'node:crypto';
import { isPluginError, PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolObject,
    type GrowthIndexNowHostReceipt, type GrowthIndexNowResult, type GrowthRow, growthPlacementHasCloudHistory } from '@happier-dev/plugin-sdk/protocol';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } from '@happier-dev/plugin-sdk/storage';
import { seoHistoryRowId, transferPrefix } from './crawlRepository.js';
import { publicCrawlConnection, requestPinnedPage } from './crawlTransport.js';
import { openSeoDatabase, readJsonPage } from './database.js';
import { getDeployCrawl, readDeployChanges } from './history.js';
import { httpUrl, integer, readHistoryPlacement, readSite, text, writeSiteHistory } from './sites.js';

export const INDEXNOW_ORIGIN = 'https://api.indexnow.org';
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
type HostResult = Omit<HostReceipt, 'deploymentId' | 'receiptRevision'>;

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

export async function readIndexNowReceipts(input: ReturnType<typeof indexNowReceiptsInput.parse>, context: PluginInvocationContext) {
    const { value: site } = await readSite(input.siteId, context);
    const { service, placement } = await readHistoryPlacement(site.id, context);
    if (growthPlacementHasCloudHistory(placement)) {
        const idPrefix = transferPrefix('indexnow_results', site.id);
        const take = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows;
        const afterId = input.after ? hostedIndexNowReceiptId(site.id, input.after.key, input.after.host) : undefined;
        const page = await service.listSiteRows(site.id, 'seoHistory', { afterId, idPrefix, take }, { signal: context.signal });
        const receipts = page.flatMap(row => {
            const decoded = decodeHostedIndexNowReceipt(row);
            return decoded ? [{ ...decoded.result, key: decoded.key, deploymentId: decoded.result.deploymentId ?? decoded.key }] : [];
        });
        const last = receipts.at(-1);
        return { placement: 'cloud' as const, items: input.deploymentId ? receipts.filter(row => row.deploymentId === input.deploymentId) : receipts,
            nextCursor: page.length === take && last ? { key: last.key, host: last.host } : null };
    }
    if (placement?.placement.kind === 'moving') throw new PluginError({ code: 'placement_conflict' });
    if (context.chosenMachine?.machineId !== site.homeMachineId) {
        throw new PluginError({ code: 'seo_history_machine_unavailable', details: { homeMachineId: site.homeMachineId } });
    }
    const db = await openSeoDatabase(context);
    const page = await readJsonPage<HostResult & { key: string; deploymentId: string | null }>(db, `
        SELECT deployment_id,host,json_set(result,'$.key',deployment_id,'$.deploymentId',
            CASE WHEN json_type(result,'$.deploymentId') IS NULL THEN deployment_id ELSE json_extract(result,'$.deploymentId') END) AS value
        FROM indexnow_results WHERE site_id=?
            AND (? IS NULL OR deployment_id=? OR json_extract(result,'$.deploymentId')=?)
            AND (? IS NULL OR (deployment_id,host)>(?,?))
    `, [input.siteId, input.deploymentId ?? null, input.deploymentId ?? null, input.deploymentId ?? null,
        input.after?.key ?? null, input.after?.key ?? null, input.after?.host ?? null], 'deployment_id,host', context.signal);
    const last = page.items.at(-1);
    return { placement: 'machine' as const, items: page.items, nextCursor: page.hasMore && last ? { key: last.key, host: last.host } : null };
}
async function submitHost(
    host: string, key: string, keyLocation: URL, urls: readonly string[], submitted: number,
    http: Pick<HttpService, 'request'>, signal: AbortSignal, verifyKey?: (url: URL) => Promise<string | undefined>,
): Promise<HostResult> {
    const total = urls.length;
    try {
        while (submitted < total) {
            const code = await verifyKey?.(keyLocation);
            if (code) return { host, status: submitted ? 'partial' : 'refused', code, submitted, total };
            signal.throwIfAborted();
            const urlList = urls.slice(submitted, submitted + 10_000);
            const response = await http.request({
                url: INDEXNOW_ORIGIN + '/indexnow', method: 'POST', redirect: 'error', responseBody: 'discard',
                headers: { 'content-type': 'application/json' },
                body: Buffer.from(JSON.stringify({ host, key, keyLocation: keyLocation.href, urlList })),
            }, { signal });
            if (response.status !== 200 && response.status !== 202) {
                return { host, status: submitted ? 'partial' : response.status === 429 ? 'rate_limited' : 'refused',
                    submitted, total, httpStatus: response.status };
            }
            submitted += urlList.length;
        }
        return { host, status: 'accepted', submitted, total };
    } catch (error) {
        signal.throwIfAborted();
        return { host, status: submitted ? 'partial' : 'unconfirmed', submitted, total,
            code: isPluginError(error) ? error.code : 'indexnow_transport_failed' };
    }
}

export async function verifyPublishedIndexNowKey(location: URL, key: string, signal: AbortSignal) {
    try {
        const connection = await publicCrawlConnection(location);
        const response = await requestPinnedPage(location, connection, { responseBody: 'buffer' }, signal);
        if (response.status !== 200) return 'indexnow_key_unavailable';
        return new TextDecoder().decode(response.body).replace(/\r?\n$/, '') === key ? undefined : 'indexnow_key_mismatch';
    } catch (error) {
        signal.throwIfAborted();
        return isPluginError(error) ? error.code : 'indexnow_key_unavailable';
    }
}

const active = new Set<string>();

type IndexNowResult = GrowthIndexNowResult;

export type IndexNowReceiptStore = {
    read(): Promise<HostReceipt | undefined>;
    compareAndSet(expected: HostReceipt | undefined, next: HostReceipt): Promise<boolean>;
};

/** Machine and Cloud use the same claim, batch, receipt settlement and explicit retry decisions. */
export async function settleIndexNowHost(input: {
    identity: readonly string[];
    siteUrl: URL;
    key: string;
    retry?: boolean;
    requireReceipt?: boolean;
    receiptScope?: Pick<HostReceipt, 'deploymentId' | 'receiptRevision'>;
    select(): Promise<{ urls: readonly string[] } | { status: 'no_baseline' | 'no_changes' }>;
    verifyKey?(url: URL): Promise<string | undefined>;
    http: Pick<HttpService, 'request'>;
    signal: AbortSignal;
    store: IndexNowReceiptStore;
}): Promise<IndexNowResult> {
    const { signal, store, siteUrl, key, http } = input;
    const host = siteUrl.host;
    const settled = (result: HostReceipt) => ({ status: 'settled' as const, hosts: [result] });
    const previous = await store.read();
    if (!previous && input.requireReceipt) return { status: 'no_changes' };
    if (previous?.receiptRevision !== undefined && input.receiptScope?.receiptRevision !== undefined
        && previous.receiptRevision !== input.receiptScope.receiptRevision) return { status: 'crawl_unavailable' };
    if (previous && (!input.retry || previous.status === 'accepted')) return settled(previous);
    const selection = await input.select();
    if ('status' in selection) return selection;
    if (!selection.urls.length) return { status: 'no_changes' };
    const keyLocation = new URL('/' + key + '.txt', siteUrl);
    if (!input.verifyKey) await publicCrawlConnection(siteUrl);
    signal.throwIfAborted();

    // Reserve the one host receipt before any provider POST. An interrupted
    // response remains visible and can only be resent by an explicit retry.
    const claim: HostReceipt = { ...input.receiptScope, host, status: 'unconfirmed',
        submitted: previous?.submitted ?? 0, total: selection.urls.length };
    const activeKey = JSON.stringify(input.identity);
    if (active.has(activeKey)) return settled(await store.read() ?? claim);
    active.add(activeKey);
    try {
        if (!await store.compareAndSet(previous, claim)) return settled(await store.read() ?? claim);
        const result = await submitHost(host, key, keyLocation, selection.urls, claim.submitted, http, signal, input.verifyKey);
        const receipt = { ...result, ...input.receiptScope };
        if (!await store.compareAndSet(claim, receipt)) return settled(await store.read() ?? claim);
        return settled(receipt);
    } finally {
        active.delete(activeKey);
    }
}

export async function submitIndexNow(input: ReturnType<typeof indexNowInput.parse>, context: PluginInvocationContext): Promise<IndexNowResult> {
    const { value: site } = await readSite(input.siteId, context);
    const key = site.indexNowKey;
    if (!key) return { status: 'disabled' as const };
    const { signal } = context;
    const { service, placement } = await readHistoryPlacement(site.id, context);
    if (placement?.placement.kind === 'moving') throw new PluginError({ code: 'placement_conflict' });
    if (placement?.placement.kind === 'cloud') {
        const automationId = site.workflowTriggers?.deploy?.automationId;
        if (!automationId || !service.retryIndexNow) throw new PluginError({ code: 'seo_indexnow_cloud_unavailable' });
        if (!input.retry || !input.deploymentId || input.urls) throw new PluginError({ code: 'seo_indexnow_cloud_retry_required' });
        return service.retryIndexNow(site.id, {
            automationId, deploymentId: input.deploymentId, host: input.host, receiptRevision: input.receiptRevision,
        }, { signal });
    }
    if (context.chosenMachine?.machineId !== site.homeMachineId) {
        throw new PluginError({ code: 'seo_history_machine_unavailable', details: { homeMachineId: site.homeMachineId } });
    }
    const db = await openSeoDatabase(context);
    if (!input.deploymentId && !input.urls) throw new PluginError({ code: 'seo_indexnow_selection_required' });
    const crawl = input.deploymentId ? await getDeployCrawl(site.id, input.deploymentId, input.receiptRevision, db, signal) : undefined;
    if (input.deploymentId && !crawl) return { status: 'crawl_unavailable' as const };
    const configuredUrl = new URL(site.baseUrl);
    const siteUrl = crawl && new URL(crawl.baseUrl).origin === configuredUrl.origin ? new URL(crawl.servingUrl) : configuredUrl;
    const host = siteUrl.host;
    if (input.host !== undefined && input.host !== host) return { status: 'no_changes' };
    const selected = input.urls && [...new Set(input.urls.map(raw => {
        const url = httpUrl(raw, siteUrl.href);
        if (!url || url.origin !== siteUrl.origin) throw new PluginError({ code: 'seo_invalid_target_url' });
        return url.href;
    }))].sort();
    const receiptKey = selected
        ? 'selection:' + createHash('sha256').update(JSON.stringify([input.deploymentId ?? null, selected])).digest('hex')
        : input.deploymentId!;
    const identity = [site.id, receiptKey, host] as const;
    const read = async () => {
        const [row] = await db.query<{ result: string }>(
            'SELECT result FROM indexnow_results WHERE site_id=? AND deployment_id=? AND host=?', identity, { signal });
        return row && JSON.parse(row.result) as HostReceipt;
    };
    return settleIndexNowHost({
        identity, siteUrl, key, retry: input.retry, signal, http: context.services.http,
        receiptScope: selected ? { deploymentId: input.deploymentId ?? null }
            : input.receiptRevision === undefined ? undefined : { receiptRevision: input.receiptRevision },
        async select() {
            if (selected) return { urls: selected };
            if (!crawl) return { status: 'no_baseline' };
            const change = await readDeployChanges(site.id, crawl.id, db, signal);
            return change.previousId ? { urls: change.urls.filter(raw => new URL(raw).origin === siteUrl.origin) }
                : { status: 'no_baseline' };
        },
        store: { read, async compareAndSet(expected, next) {
            const encoded = JSON.stringify(next);
            const { changes } = await writeSiteHistory(site.id, context, () => expected
                ? db.execute('UPDATE indexnow_results SET result=? WHERE site_id=? AND deployment_id=? AND host=? AND result=?',
                    [encoded, ...identity, JSON.stringify(expected)], { signal })
                : db.execute('INSERT INTO indexnow_results VALUES (?,?,?,?) ON CONFLICT DO NOTHING', [...identity, encoded], { signal }));
            return changes === 1;
        } },
    });
}
