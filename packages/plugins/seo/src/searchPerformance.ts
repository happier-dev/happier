import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ActionContract, PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { defineContributionProtocol } from '@happier-dev/plugin-sdk/contributions';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolUnion,
    growthGscRowV1Schema, growthPlacementHasCloudHistory, type GrowthGscRowV1 } from '@happier-dev/plugin-sdk/protocol';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1, type DaemonDatabaseReadTransaction, type DaemonDatabaseTransaction } from '@happier-dev/plugin-sdk/storage';
import { bingAccountRef, fetchBing } from './bing.js';
import { listCloudHistory, transferPrefix } from './crawlRepository.js';
import { collectPages, insertSeoRows, openSeoDatabase, readJsonPage } from './database.js';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from './seoActionIds.js';
import { httpUrl, readHistoryPlacement, readSite, text, writeSiteHistory, type Site } from './sites.js';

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
type SearchDimension = ReturnType<typeof dimensionRow.parse>;
type SearchReportInput = ReturnType<typeof searchReportInput.parse>;
type SearchReport = ReturnType<typeof searchReportResult.parse>;
type GrowthPlacement = NonNullable<PluginAccountActionContext['services']['growthPlacement']>;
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
    const windows = new Map<string, Set<string>>();
    for (const { dimension, windowStart } of observation.dimensions) {
        const dimensions = windows.get(windowStart) ?? new Set<string>();
        dimensions.add(dimension);
        windows.set(windowStart, dimensions);
    }
    await writeSiteHistory(site.id, context, () => db.transaction(async tx => {
        // A successful sync replaces the old observations that dropped Bing's dates.
        await replaceSearchWindow(tx, scope, ['query', 'page'], '', '', signal);
        for (const [date, dimensions] of windows) await replaceSearchWindow(tx, scope, [...dimensions], date, date, signal);
        await storeSearchRows(tx, scope, observation.daily, observation.dimensions, signal);
    }, { signal }));
    publish(site.id);
    return { source: input.source, dailyRows: observation.daily.length, dimensionRows: observation.dimensions.length };
}

function searchProperty(site: Pick<Site, 'gscProperty' | 'bingProperty'>, source: Source) {
    return source === 'gsc' ? site.gscProperty : site.bingProperty && httpUrl(site.bingProperty)?.href || null;
}

const transferFields = { site_id: text, source, property: text, synced_at: number, ...metric };
const transferDay = defineProtocolObject({ ...transferFields, date: text }, closed);
const transferDimension = defineProtocolObject({ ...transferFields, dimension: text, key: text,
    window_start: text, window_end: text, incomplete: defineProtocolUnion([defineProtocolLiteral(0), defineProtocolLiteral(1)]),
}, closed);
const dimensionKey = (row: SearchDimension) => JSON.stringify([row.dimension, row.key, row.windowStart, row.windowEnd]);

async function listNativeGscRows(service: GrowthPlacement, siteId: string, kind: GrowthGscRowV1['kind'], signal: AbortSignal) {
    const rows = await listCloudHistory(service, siteId, kind, signal);
    return rows.map(row => {
        const parsed = growthGscRowV1Schema.safeParse(row);
        if (!parsed.success) throw new PluginError({ code: 'gsc_invalid_response' });
        return parsed.data;
    });
}

/** Read the transferred observations and overlay native Cloud GSC observations by their storage identity. */
export async function readCloudSearchHistory(
    service: Pick<GrowthPlacement, 'listSiteRows'>,
    site: Pick<Site, 'id' | 'gscProperty' | 'bingProperty'>,
    source: Source,
    signal: AbortSignal,
    projection: 'full' | 'daily' = 'full',
) {
    const property = searchProperty(site, source);
    const transfer = (table: 'search_daily' | 'search_dimensions') =>
        listCloudHistory(service, site.id, 'seoHistory', signal, transferPrefix(table, site.id, source));
    const includeDimensions = projection === 'full';
    const [dayRows, dimensionRows, nativeDays, nativeDimensions] = await Promise.all([
        transfer('search_daily'), includeDimensions ? transfer('search_dimensions') : [],
        source === 'gsc' ? listNativeGscRows(service, site.id, 'gscDay', signal) : [],
        source === 'gsc' && includeDimensions ? listNativeGscRows(service, site.id, 'gscDimension', signal) : [],
    ]);
    const importedDays = dayRows.map(item => {
        if (item.kind !== 'seoHistory' || item.value.table !== 'search_daily') throw new PluginError({ code: 'seo_history_row_invalid' });
        return transferDay.parse(item.value.row);
    });
    const storageProperty = source === 'gsc' && !importedDays.some(row => row.property === property)
        && importedDays.some(row => row.property === '') ? '' : property ?? '';
    const daily = new Map<string, Daily>();
    const dimensions = new Map<string, SearchDimension>();
    for (const { site_id, source: rowSource, property: rowProperty, synced_at: _syncedAt, ...row } of importedDays) {
        if (site_id === site.id && rowSource === source && rowProperty === storageProperty) daily.set(row.date, row);
    }
    for (const item of dimensionRows) {
        if (item.kind !== 'seoHistory' || item.value.table !== 'search_dimensions') throw new PluginError({ code: 'seo_history_row_invalid' });
        const { site_id, source: rowSource, property: rowProperty, synced_at: _syncedAt,
            window_start, window_end, incomplete, ...row } = transferDimension.parse(item.value.row);
        if (site_id !== site.id || rowSource !== source || rowProperty !== storageProperty) continue;
        const dimension = { ...row, windowStart: window_start || null, windowEnd: window_end || null, incomplete: incomplete === 1 };
        dimensions.set(dimensionKey(dimension), dimension);
    }
    for (const item of nativeDays) if (item.kind === 'gscDay' && item.value.property === property) {
        const { property: _property, syncedAt: _syncedAt, ...row } = item.value;
        daily.set(row.date, row);
    }
    for (const item of nativeDimensions) if (item.kind === 'gscDimension' && item.value.property === property) {
        const { property: _property, syncedAt: _syncedAt, ...row } = item.value;
        const dimension = { ...row, incomplete: false };
        dimensions.set(dimensionKey(dimension), dimension);
    }
    const compare = (a: string | null, b: string | null) => a === b ? 0 : (a ?? '') < (b ?? '') ? -1 : 1;
    return { source, property, daily: [...daily.values()].sort((a, b) => compare(a.date, b.date)),
        dimensions: [...dimensions.values()].sort((a, b) => compare(a.dimension, b.dimension) || compare(a.key, b.key)
            || compare(a.windowStart, b.windowStart) || compare(a.windowEnd, b.windowEnd)) };
}

export async function reportPlacedSearchPerformance(input: SearchReportInput, context: PluginAccountActionContext): Promise<SearchReport> {
    const { value: site } = await readSite(input.siteId, context);
    const { service, placement } = await readHistoryPlacement(input.siteId, context);
    if (growthPlacementHasCloudHistory(placement)) {
        const report = await readCloudSearchHistory(service, site, input.source, context.signal);
        const { startDate, endDate } = input;
        return { ...report,
            daily: report.daily.filter(row => (!startDate || row.date >= startDate) && (!endDate || row.date <= endDate)),
            dimensions: report.dimensions.filter(row => (!startDate || (row.windowEnd ?? '') >= startDate)
                && (!endDate || (row.windowStart ?? '') <= endDate)),
        };
    }
    if (placement?.placement.kind === 'moving') throw new PluginError({ code: 'placement_conflict' });
    const localReport = { pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.searchReportLocal } as ActionContract<SearchReportInput, SearchReport>;
    return context.services.actions.execute(localReport, input, {
        signal: context.signal, machineId: placement?.placement.kind === 'machine' ? placement.placement.machineId : site.homeMachineId,
    });
}

export async function reportSearchPerformance(input: SearchReportInput, context: PluginInvocationContext): Promise<SearchReport> {
    const { value: site } = await readSite(input.siteId, context, true);
    const db = await openSeoDatabase(context);
    const { signal } = context;
    const property = searchProperty(site, input.source);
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
