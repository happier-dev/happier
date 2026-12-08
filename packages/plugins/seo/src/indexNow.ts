import { createHash } from 'node:crypto';
import { isPluginError, PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { publicCrawlConnection } from './crawlTransport.js';
import { openSeoDatabase, readJsonPage } from './database.js';
import { getDeployCrawl, readDeployChanges } from './history.js';
import { httpUrl, integer, readSite, text, writeSiteHistory } from './sites.js';

export const INDEXNOW_ORIGIN = 'https://api.indexnow.org';
const closed = { policy: 'closed' } as const;
export const indexNowInput = defineProtocolObject({
    siteId: text, deploymentId: text.optional(), receiptRevision: integer.optional(),
    urls: defineProtocolArray(text).optional(),
    retry: defineProtocolLiteral(true).optional(),
}, closed);
const receiptCursor = defineProtocolObject({ key: text, host: text }, closed);
export const indexNowReceiptsInput = defineProtocolObject({
    siteId: text, deploymentId: text.optional(), after: receiptCursor.optional(),
}, closed);
type HostResult = { host: string; status: 'accepted' | 'partial' | 'refused' | 'rate_limited' | 'unconfirmed';
    submitted: number; total: number; httpStatus?: number; code?: string };
type HostReceipt = HostResult & { deploymentId?: string | null };

export async function readIndexNowReceipts(input: ReturnType<typeof indexNowReceiptsInput.parse>, context: PluginInvocationContext) {
    await readSite(input.siteId, context, true);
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
    return { items: page.items, nextCursor: page.hasMore && last ? { key: last.key, host: last.host } : null };
}
async function submitHost(
    host: string, key: string, urls: string[], submitted: number, context: PluginInvocationContext,
): Promise<HostResult> {
    const { services, signal } = context;
    const total = urls.length;
    try {
        while (submitted < total) {
            const urlList = urls.slice(submitted, submitted + 10_000);
            const response = await services.http.request({
                url: INDEXNOW_ORIGIN + '/indexnow', method: 'POST', redirect: 'error', responseBody: 'discard',
                headers: { 'content-type': 'application/json' },
                body: Buffer.from(JSON.stringify({ host, key, keyLocation: new URL('/' + key + '.txt', urls[0]).href, urlList })),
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

const active = new Set<string>();

type IndexNowResult = { status: 'disabled' | 'crawl_unavailable' | 'no_baseline' | 'no_changes' }
    | { status: 'settled'; hosts: HostResult[] };

export async function submitIndexNow(input: ReturnType<typeof indexNowInput.parse>, context: PluginInvocationContext): Promise<IndexNowResult> {
    const { value: site } = await readSite(input.siteId, context, true);
    const key = site.indexNowKey;
    if (!key) return { status: 'disabled' as const };
    const db = await openSeoDatabase(context);
    const { signal } = context;
    if (!input.deploymentId && !input.urls) throw new PluginError({ code: 'seo_indexnow_selection_required' });
    const crawl = input.deploymentId ? await getDeployCrawl(site.id, input.deploymentId, input.receiptRevision, db, signal) : undefined;
    if (input.deploymentId && !crawl) return { status: 'crawl_unavailable' as const };
    const configuredUrl = new URL(site.baseUrl);
    const siteUrl = crawl && new URL(crawl.baseUrl).origin === configuredUrl.origin ? new URL(crawl.servingUrl) : configuredUrl;
    const host = siteUrl.host;
    const selected = input.urls && [...new Set(input.urls.map(raw => {
        const url = httpUrl(raw, siteUrl.href);
        if (!url || url.origin !== siteUrl.origin) throw new PluginError({ code: 'seo_invalid_target_url' });
        return url.href;
    }))].sort();
    const receiptKey = selected
        ? 'selection:' + createHash('sha256').update(JSON.stringify([input.deploymentId ?? null, selected])).digest('hex')
        : input.deploymentId!;
    const identity = [site.id, receiptKey, host] as const;
    const readResult = async () => {
        const [row] = await db.query<{ result: string }>(
            'SELECT result FROM indexnow_results WHERE site_id=? AND deployment_id=? AND host=?', identity, { signal });
        return row && JSON.parse(row.result) as HostReceipt;
    };
    const settled = (result: HostResult) => ({ status: 'settled' as const, hosts: [result] });
    const previous = await readResult();
    if (previous && (!input.retry || previous.status === 'accepted')) return settled(previous);
    let urls = selected;
    if (!urls && crawl) {
        const change = await readDeployChanges(site.id, crawl.id, db, signal);
        if (!change.previousId) return { status: 'no_baseline' as const };
        urls = change.urls.filter(raw => new URL(raw).origin === siteUrl.origin);
    }
    if (!urls?.length) return { status: 'no_changes' as const };
    await publicCrawlConnection(siteUrl);
    signal.throwIfAborted();

    // Record the possibility of transmission before the irreversible POST. A lost
    // response or canceled caller is recoverable through an explicit host retry.
    const receiptScope = selected ? { deploymentId: input.deploymentId ?? null } : {};
    const claim: HostReceipt = { ...receiptScope, host, status: 'unconfirmed', submitted: previous?.submitted ?? 0, total: urls.length };
    const claimed = JSON.stringify(claim);
    const activeKey = JSON.stringify(identity);
    if (active.has(activeKey)) return settled(await readResult() ?? claim);
    active.add(activeKey);
    try {
        const { changes } = await writeSiteHistory(site.id, context, () => input.retry && previous
            ? db.execute('UPDATE indexnow_results SET result=? WHERE site_id=? AND deployment_id=? AND host=? AND result=?',
                [claimed, ...identity, JSON.stringify(previous)], { signal })
            : db.execute('INSERT INTO indexnow_results VALUES (?,?,?,?) ON CONFLICT DO NOTHING', [...identity, claimed], { signal }));
        if (!changes) return settled(await readResult() ?? claim);
        const result = await submitHost(host, key, urls, claim.submitted, context);
        await writeSiteHistory(site.id, context, () => db.execute(
            'UPDATE indexnow_results SET result=? WHERE site_id=? AND deployment_id=? AND host=?',
            [JSON.stringify({ ...result, ...receiptScope }), ...identity], { signal },
        ));
        return settled({ ...result, ...receiptScope });
    } finally {
        active.delete(activeKey);
    }
}
