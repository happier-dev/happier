import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { defineContributionProtocol } from '@happier-dev/plugin-sdk/contributions';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1, type DaemonDatabaseReadTransaction, type DaemonDatabaseTransaction } from '@happier-dev/plugin-sdk/storage';
import { bingAccountRef, fetchBing } from './bing.js';
import { collectPages, insertSeoRows, openSeoDatabase, readJsonPage } from './database.js';
import { httpUrl, readSite, text, writeSiteHistory } from './sites.js';

const closed = { policy: 'closed' } as const;
const source = defineProtocolUnion([defineProtocolLiteral('gsc'), defineProtocolLiteral('bing')]);
export const searchReportInput = defineProtocolObject({ siteId: text, source, startDate: text.optional(), endDate: text.optional() }, closed);
export const searchSyncInput = defineProtocolObject({ siteId: text, source: defineProtocolLiteral('bing'), bingAccount: bingAccountRef }, closed);
const number = defineProtocolNumber();
const nullable = defineProtocolUnion([number, defineProtocolLiteral(null)]);
const metric = { clicks: number, impressions: number, ctr: nullable, position: nullable };
const dailyRow = defineProtocolObject({ date: text, ...metric }, closed);
const nullableText = defineProtocolUnion([text, defineProtocolLiteral(null)]);
const dimensionRow = defineProtocolObject({ dimension: text, key: text, windowStart: nullableText, windowEnd: nullableText,
    incomplete: defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]), ...metric,
}, closed);
export const searchReportResult = defineProtocolObject({ source, property: nullableText,
    daily: defineProtocolArray(dailyRow), dimensions: defineProtocolArray(dimensionRow) }, closed);

export const searchPerformanceProtocol = defineContributionProtocol({
    id: 'happier.seo/search-performance', version: 1,
    descriptor: defineProtocolObject({ experimental: defineProtocolLiteral(true) }, closed),
    operations: { report: {
        required: true, input: { kind: 'protocolDefined', schema: searchReportInput }, resultSchema: searchReportResult,
        action: { surfaces: ['plugin'], dangerLevel: 'safe' },
    } },
});
type Source = ReturnType<typeof source.parse>;
type Daily = ReturnType<typeof dailyRow.parse>;
type Metrics = Omit<Daily, 'date'>;
type Dimension = Metrics & { dimension: string; key: string; windowStart: string; windowEnd: string; incomplete: boolean };
const values = (row: Metrics) => [row.clicks, row.impressions, row.ctr, row.position];

export async function storeSearchRows(tx: DaemonDatabaseTransaction, scope: { siteId: string; source: Source; property: string },
    daily: readonly Daily[], dimensions: readonly Dimension[], signal: AbortSignal) {
    const key = [scope.siteId, scope.source, scope.property];
    const now = Date.now();
    function* dailyValues() {
        for (const row of daily) yield [...key, row.date, ...values(row), now];
    }
    function* dimensionValues() {
        for (const row of dimensions) yield [...key, row.dimension, row.key, ...values(row),
            row.windowStart, row.windowEnd, Number(row.incomplete), now];
    }
    await insertSeoRows(tx, 'search_daily (site_id,source,property,date,clicks,impressions,ctr,position,synced_at)', dailyValues(), signal,
        'ON CONFLICT DO UPDATE SET clicks=excluded.clicks,impressions=excluded.impressions,ctr=excluded.ctr,position=excluded.position,synced_at=excluded.synced_at');
    await insertSeoRows(tx, 'search_dimensions (site_id,source,property,dimension,key,clicks,impressions,ctr,position,window_start,window_end,incomplete,synced_at)',
        dimensionValues(), signal,
        'ON CONFLICT DO UPDATE SET clicks=excluded.clicks,impressions=excluded.impressions,ctr=excluded.ctr,position=excluded.position,incomplete=excluded.incomplete,synced_at=excluded.synced_at');
}

export async function replaceSearchWindow(tx: DaemonDatabaseTransaction,
    scope: { siteId: string; source: Source; property: string },
    dimensions: readonly string[], start: string, end: string, signal: AbortSignal,
) {
    const limit = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumAffectedRows;
    for (const dimension of dimensions) {
        for (;;) {
            const { changes } = await tx.execute(
                `DELETE FROM search_dimensions WHERE (site_id,source,property,dimension,key,window_start,window_end) IN (
                    SELECT site_id,source,property,dimension,key,window_start,window_end FROM search_dimensions
                    WHERE site_id=? AND source=? AND property=? AND dimension=? AND window_start=? AND window_end=? LIMIT ?
                )`, [scope.siteId, scope.source, scope.property, dimension, start, end, limit], { signal });
            if (changes < limit) break;
        }
    }
}

export async function gscStorageProperty(db: DaemonDatabaseReadTransaction, siteId: string, property: string, signal: AbortSignal) {
    const [row] = await db.query<{ property: string }>(
        "SELECT property FROM search_daily WHERE site_id=? AND source='gsc' AND property IN (?, '') ORDER BY property DESC LIMIT 1",
        [siteId, property], { signal });
    return row?.property ?? property;
}

export async function syncBing(input: ReturnType<typeof searchSyncInput.parse>,
    context: PluginInvocationContext, publish: (id: string) => void) {
    const { value: site } = await readSite(input.siteId, context, true);
    const observation = await fetchBing(site, input.bingAccount, context);
    const db = await openSeoDatabase(context);
    const { signal } = context;
    const scope = { siteId: site.id, source: input.source, property: observation.property };
    await writeSiteHistory(site.id, context, () => db.transaction(async tx => {
        await replaceSearchWindow(tx, scope, ['query', 'page'], '', '', signal);
        await storeSearchRows(tx, scope, observation.daily, observation.dimensions, signal);
    }, { signal }));
    publish(site.id);
    return { source: input.source, dailyRows: observation.daily.length, dimensionRows: observation.dimensions.length };
}

export async function reportSearchPerformance(input: ReturnType<typeof searchReportInput.parse>, context: PluginInvocationContext) {
    const { value: site } = await readSite(input.siteId, context, true);
    const db = await openSeoDatabase(context);
    const { signal } = context;
    const property = input.source === 'gsc' ? site.gscProperty : site.bingProperty && httpUrl(site.bingProperty)?.href || null;
    const storageProperty = input.source === 'gsc' ? await gscStorageProperty(db, site.id, property ?? '', signal) : property ?? '';
    const args = [site.id, input.source, storageProperty];
    const dateArgs = [input.startDate ?? null, input.startDate ?? null, input.endDate ?? null, input.endDate ?? null];
    const daily = await collectPages<Daily>(last => readJsonPage(db, `SELECT date,
        json_object('date',date,'clicks',clicks,'impressions',impressions,'ctr',ctr,'position',position) AS value
        FROM search_daily WHERE site_id=? AND source=? AND property=? AND date>?
            AND (? IS NULL OR date>=?) AND (? IS NULL OR date<=?)`,
    [...args, last?.date ?? '', ...dateArgs], 'date', signal));
    const dimensions = await collectPages<ReturnType<typeof dimensionRow.parse>>(last => readJsonPage(db, `SELECT dimension,key,window_start,window_end,
        json_object('dimension',dimension,'key',key,'clicks',clicks,'impressions',impressions,'ctr',ctr,'position',position,
            'windowStart',nullif(window_start,''),'windowEnd',nullif(window_end,''),'incomplete',json(CASE incomplete WHEN 1 THEN 'true' ELSE 'false' END)) AS value
        FROM search_dimensions WHERE site_id=? AND source=? AND property=? AND (dimension,key,window_start,window_end)>(?,?,?,?)
            AND (? IS NULL OR window_end>=?) AND (? IS NULL OR window_start<=?)`,
    [...args, last?.dimension ?? '', last?.key ?? '', last?.windowStart ?? '', last?.windowEnd ?? '', ...dateArgs],
    'dimension,key,window_start,window_end', signal));
    return { source: input.source, property, daily, dimensions };
}
