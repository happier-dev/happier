import { PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ActionContract, PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { defineContributionProtocol } from '@happier-dev/plugin-sdk/contributions';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolUnion,
    growthGscDimensionRowPrefix, growthGscLegacyDimensionRowPrefix, growthGscRowV1Schema, growthGscSyncStateRowId, growthGscWindowEndingAt,
    growthGscWindowV1Schema, growthPlacementHasCloudHistory, previousGrowthGscWindow,
    type GrowthGscRowV1, type GrowthGscWindow, type GrowthRow } from '@happier-dev/plugin-sdk/protocol';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1, type DaemonDatabaseReadTransaction, type DaemonDatabaseTransaction } from '@happier-dev/plugin-sdk/storage';
import { bingAccountRef, fetchBing } from './bing.js';
import { listCloudHistory, seoHistoryRowId, transferPrefix, type CloudHistoryReader } from './crawlRepository.js';
import { collectPages, insertSeoRows, openSeoDatabase, readJsonPage } from './database.js';
import { projectKeywordTracking, type KeywordTracking } from './keywordSearchEvidence.js';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from './seoActionIds.js';
import { httpUrl, readHistoryPlacement, readSite, readSiteAndPlacement, text, writeSiteHistory, type Site } from './sites.js';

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

type BingObservation = Awaited<ReturnType<typeof fetchBing>>;

function bingReplacementWindows({ dimensions }: BingObservation) {
    // Successful syncs also remove legacy observations that dropped Bing's dates.
    const windows = new Map<string, Set<string>>([['', new Set(['query', 'page'])]]);
    for (const { dimension, windowStart } of dimensions) {
        const observed = windows.get(windowStart) ?? new Set<string>();
        observed.add(dimension);
        windows.set(windowStart, observed);
    }
    return windows;
}

export function projectHostedBingObservation(siteId: string, observation: BingObservation, syncedAt: number) {
    const { property, daily, dimensions } = observation;
    const common = { site_id: siteId, source: 'bing', property, synced_at: syncedAt };
    const rows: GrowthRow[] = daily.map(row => ({ kind: 'seoHistory',
        id: seoHistoryRowId('search_daily', siteId, 'bing', property, row.date),
        value: { table: 'search_daily', row: { ...common, ...row } },
    }));
    for (const { dimension, key, windowStart, windowEnd, incomplete, ...metrics } of dimensions) {
        rows.push({ kind: 'seoHistory',
            id: seoHistoryRowId('search_dimensions', siteId, 'bing', property, dimension, key, windowStart, windowEnd),
            value: { table: 'search_dimensions', row: { ...common, ...metrics, dimension, key,
                window_start: windowStart, window_end: windowEnd, incomplete: Number(incomplete) } },
        });
    }
    const windows = bingReplacementWindows(observation);
    return {
        rows, idPrefix: transferPrefix('search_dimensions', siteId, 'bing', property),
        replaces(row: JsonValue) {
            if (!row || typeof row !== 'object' || !('dimension' in row) || !('window_start' in row) || !('window_end' in row)) return false;
            const { dimension, window_start: start, window_end: end } = row;
            return typeof dimension === 'string' && typeof start === 'string' && end === start
                && windows.get(start)?.has(dimension) === true;
        },
    };
}

export async function syncBing(input: ReturnType<typeof searchSyncInput.parse>,
    context: PluginInvocationContext, publish: (id: string) => void) {
    const { site, service, placement } = await readSiteAndPlacement(input.siteId, context);
    if (placement?.placement.kind === 'moving') throw new PluginError({ code: 'placement_conflict' });
    const cloud = placement?.placement.kind === 'cloud';
    if (!cloud && context.chosenMachine?.machineId !== site.homeMachineId) {
        throw new PluginError({ code: 'seo_history_machine_unavailable', details: { homeMachineId: site.homeMachineId } });
    }
    if (cloud && !service.writeBingObservation) throw new PluginError({ code: 'growth_placement_unavailable' });
    const observation = await fetchBing(site, input.bingAccount, context);
    const { signal } = context;
    if (cloud) {
        const result = await service.writeBingObservation!(site.id, placement.revision, observation, { signal });
        if (!result.ok) throw new PluginError({ code: result.error });
    } else {
        const db = await openSeoDatabase(context);
        const scope = { siteId: site.id, source: input.source, property: observation.property };
        await writeSiteHistory(site.id, context, () => db.transaction(async tx => {
            for (const [day, dimensions] of bingReplacementWindows(observation)) {
                await replaceSearchWindow(tx, scope, [...dimensions], day, day, signal);
            }
            await storeSearchRows(tx, scope, observation.daily, observation.dimensions, signal);
        }, { signal }));
        publish(site.id);
    }
    return { source: input.source, dailyRows: observation.daily.length, dimensionRows: observation.dimensions.length };
}

function searchProperty(site: Pick<Site, 'gscProperty' | 'bingProperty'>, source: Source) {
    return source === 'gsc' ? site.gscProperty : site.bingProperty && httpUrl(site.bingProperty)?.href || null;
}

// The v4 Local migration retains the original Search Console property as an empty string.
const transferFields = { site_id: text, source, property: defineProtocolUnion([text, defineProtocolLiteral('')]),
    synced_at: number, ...metric };
const transferDay = defineProtocolObject({ ...transferFields, date: text }, closed);
const transferDimension = defineProtocolObject({ ...transferFields, dimension: text, key: text,
    window_start: text, window_end: text, incomplete: defineProtocolUnion([defineProtocolLiteral(0), defineProtocolLiteral(1)]),
}, closed);
const dimensionKey = (row: SearchDimension) => JSON.stringify([row.dimension, row.key, row.windowStart, row.windowEnd]);

async function listNativeGscRows(service: CloudHistoryReader, siteId: string, kind: GrowthGscRowV1['kind'],
    signal: AbortSignal, idPrefix?: string) {
    const rows = await listCloudHistory(service, siteId, kind, signal, idPrefix);
    return rows.map(row => {
        const parsed = growthGscRowV1Schema.safeParse(row);
        if (!parsed.success) throw new PluginError({ code: 'gsc_invalid_response' });
        return parsed.data;
    });
}

export async function readNativeGscSyncState(service: CloudHistoryReader, siteId: string, property: string, signal: AbortSignal) {
    const id = growthGscSyncStateRowId(property);
    const [state] = await service.listSiteRows(siteId, 'site', { take: 1, idPrefix: id }, { signal });
    return state?.id === id ? state.value : undefined;
}

async function readNativeGscWindow(service: CloudHistoryReader, siteId: string, property: string, signal: AbortSignal) {
    const window = growthGscWindowV1Schema.safeParse(await readNativeGscSyncState(service, siteId, property, signal));
    return window.success ? window.data : null;
}

async function readNativeQueryDimensions(service: CloudHistoryReader, siteId: string, property: string,
    window: GrowthGscWindow, signal: AbortSignal) {
    const rows = await Promise.all([window, previousGrowthGscWindow(window)].map(period => listNativeGscRows(
        service, siteId, 'gscDimension', signal, growthGscDimensionRowPrefix(property, 'query', period),
    )));
    return rows.flat();
}

export function readNativeGscPageWindow(service: CloudHistoryReader, siteId: string, property: string,
    window: GrowthGscWindow, signal: AbortSignal) {
    return listNativeGscRows(service, siteId, 'gscDimension', signal, growthGscDimensionRowPrefix(property, 'page', window));
}

export async function readNativeGscQueryPages(service: CloudHistoryReader, siteId: string, property: string, signal: AbortSignal) {
    const state = await readNativeGscSyncState(service, siteId, property, signal);
    const window = growthGscWindowV1Schema.safeParse(state && typeof state === 'object' && 'queryPageWindow' in state
        ? state.queryPageWindow : undefined);
    if (!window.success) return null;
    const rows = await listNativeGscRows(service, siteId, 'gscDimension', signal,
        growthGscDimensionRowPrefix(property, 'query_page', window.data));
    return rows.flatMap(row => row.kind === 'gscDimension' && row.value.dimension === 'query_page' ? [row.value] : []);
}

async function readNativeReportDimensions(service: CloudHistoryReader, site: Pick<Site, 'id' | 'gscProperty'>, signal: AbortSignal) {
    const property = site.gscProperty;
    const window = property ? await readNativeGscWindow(service, site.id, property, signal) : null;
    if (!property || !window) {
        return { window, rows: await listNativeGscRows(service, site.id, 'gscDimension', signal) };
    }
    const [queries, pages] = await Promise.all([
        readNativeQueryDimensions(service, site.id, property, window, signal),
        readNativeGscPageWindow(service, site.id, property, window, signal),
    ]);
    return { window, rows: [...queries, ...pages] };
}

function isGscQueryOrPage(row: SearchDimension): boolean {
    return row.dimension === 'query' || row.dimension === 'page';
}

function isSupersededByNativeGscWindow(row: SearchDimension, window: GrowthGscWindow | null): boolean {
    return window !== null && isGscQueryOrPage(row)
        && row.windowStart === window.windowStart && row.windowEnd === window.windowEnd;
}

function mergeCloudSearchDimensions(imported: readonly SearchDimension[], window: GrowthGscWindow | null,
    native: readonly GrowthGscRowV1[], property: string | null) {
    const rows = new Map<string, SearchDimension>();
    for (const row of imported) {
        if (!isSupersededByNativeGscWindow(row, window)) rows.set(dimensionKey(row), row);
    }
    for (const item of native) {
        if (item.kind !== 'gscDimension' || item.value.property !== property || item.value.dimension === 'query_page') continue;
        const { property: _property, syncedAt: _syncedAt, ...row } = item.value;
        const dimension = { ...row, incomplete: row.incomplete ?? false };
        rows.set(dimensionKey(dimension), dimension);
    }
    return [...rows.values()];
}

function transferredDimension(item: GrowthRow) {
    if (item.kind !== 'seoHistory' || item.value.table !== 'search_dimensions') throw new PluginError({ code: 'seo_history_row_invalid' });
    const { site_id, source, property, synced_at: _syncedAt, window_start, window_end, incomplete, ...row } =
        transferDimension.parse(item.value.row);
    return { siteId: site_id, source, property,
        dimension: { ...row, windowStart: window_start || null, windowEnd: window_end || null, incomplete: incomplete === 1 } };
}

export async function cloudSearchTransferFilter(
    service: CloudHistoryReader, site: Pick<Site, 'id' | 'gscProperty'>, signal: AbortSignal,
) {
    const property = site.gscProperty;
    const window = property ? await readNativeGscWindow(service, site.id, property, signal) : null;
    return (item: GrowthRow) => {
        if (!window || item.kind !== 'seoHistory' || item.value.table !== 'search_dimensions') return true;
        const row = transferredDimension(item);
        return row.siteId !== site.id || row.source !== 'gsc' || (row.property !== property && row.property !== '')
            || !isSupersededByNativeGscWindow(row.dimension, window);
    };
}

function transferredDay(item: Awaited<ReturnType<typeof listCloudHistory>>[number]) {
    if (item.kind !== 'seoHistory' || item.value.table !== 'search_daily') throw new PluginError({ code: 'seo_history_row_invalid' });
    return transferDay.parse(item.value.row);
}

export async function readTransferredGscCutoff(service: CloudHistoryReader, siteId: string, property: string,
    signal: AbortSignal): Promise<string | undefined> {
    const rows = await listCloudHistory(service, siteId, 'seoHistory', signal, transferPrefix('search_daily', siteId, 'gsc', property));
    let cutoff: string | undefined;
    for (const item of rows) {
        const row = transferredDay(item);
        if (row.site_id === siteId && row.source === 'gsc' && row.property === property && (!cutoff || row.date > cutoff)) cutoff = row.date;
    }
    return cutoff;
}

export async function readTransferredSearchDimensions(
    service: CloudHistoryReader, siteId: string, source: Source, property: string, signal: AbortSignal,
): Promise<SearchDimension[]> {
    async function read(storageProperty: string) {
        const rows = await listCloudHistory(service, siteId, 'seoHistory', signal,
            transferPrefix('search_dimensions', siteId, source, storageProperty));
        return rows.map(transferredDimension)
            .filter(row => row.siteId === siteId && row.source === source && row.property === storageProperty)
            .map(row => row.dimension);
    }
    const selected = await read(property);
    if (source !== 'gsc' || !property || selected.some(isGscQueryOrPage)) return selected;

    // Legacy Machine observations can coexist with explicit-property joint evidence.
    const legacy = await read('');
    return selected.length ? [...legacy.filter(isGscQueryOrPage), ...selected] : legacy;
}

/** Read the transferred observations and overlay native Cloud GSC observations by their storage identity. */
export async function readCloudSearchHistory(
    service: CloudHistoryReader,
    site: Pick<Site, 'id' | 'gscProperty' | 'bingProperty'>,
    source: Source,
    signal: AbortSignal,
    projection: 'full' | 'daily' = 'full',
) {
    const property = searchProperty(site, source);
    const includeDimensions = projection === 'full';
    const [dayRows, importedDimensions, nativeDays, nativeDimensions] = await Promise.all([
        listCloudHistory(service, site.id, 'seoHistory', signal, transferPrefix('search_daily', site.id, source)),
        includeDimensions ? readTransferredSearchDimensions(service, site.id, source, property ?? '', signal) : [],
        source === 'gsc' ? listNativeGscRows(service, site.id, 'gscDay', signal) : [],
        source === 'gsc' && includeDimensions ? readNativeReportDimensions(service, site, signal) : { window: null, rows: [] },
    ]);
    const importedDays = dayRows.map(transferredDay);
    const storageProperty = source === 'gsc' && !importedDays.some(row => row.property === property)
        && importedDays.some(row => row.property === '') ? '' : property ?? '';
    const daily = new Map<string, Daily>();
    for (const { site_id, source: rowSource, property: rowProperty, synced_at: _syncedAt, ...row } of importedDays) {
        if (site_id === site.id && rowSource === source && rowProperty === storageProperty) daily.set(row.date, row);
    }
    const dimensions = mergeCloudSearchDimensions(importedDimensions, nativeDimensions.window, nativeDimensions.rows, property);
    for (const item of nativeDays) if (item.kind === 'gscDay' && item.value.property === property) {
        const { property: _property, syncedAt: _syncedAt, ...row } = item.value;
        daily.set(row.date, row);
    }
    const compare = (a: string | null, b: string | null) => a === b ? 0 : (a ?? '') < (b ?? '') ? -1 : 1;
    return { source, property, window: nativeDimensions.window, daily: [...daily.values()].sort((a, b) => compare(a.date, b.date)),
        dimensions: dimensions.sort((a, b) => compare(a.dimension, b.dimension) || compare(a.key, b.key)
            || compare(a.windowStart, b.windowStart) || compare(a.windowEnd, b.windowEnd)) };
}

function latestQueryWindow(dimensions: readonly SearchDimension[]) {
    let latest: GrowthGscWindow | null = null;
    for (const row of dimensions) {
        if (row.dimension !== 'query' || !row.windowEnd || !row.windowStart) continue;
        if (latest && row.windowEnd <= latest.windowEnd) continue;
        latest = { windowStart: row.windowStart, windowEnd: row.windowEnd };
    }
    return latest;
}

async function readCloudKeywordTracking(service: CloudHistoryReader, site: Site, source: Source, property: string,
    terms: readonly string[], signal: AbortSignal): Promise<KeywordTracking> {
    const window = source === 'gsc' ? await readNativeGscWindow(service, site.id, property, signal) : null;
    const [importedRows, native] = await Promise.all([
        readTransferredSearchDimensions(service, site.id, source, property, signal),
        source !== 'gsc' ? [] : window
            ? readNativeQueryDimensions(service, site.id, property, window, signal)
            : listNativeGscRows(service, site.id, 'gscDimension', signal, growthGscLegacyDimensionRowPrefix(property, 'query')),
    ]);
    const dimensions = mergeCloudSearchDimensions(importedRows, window, native, property);
    return projectKeywordTracking(terms, source, window ?? latestQueryWindow(dimensions), dimensions);
}

const localReport = { pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.searchReportLocal } as ActionContract<SearchReportInput, SearchReport>;

async function readMachineReport(site: Site, input: SearchReportInput,
    placement: Awaited<ReturnType<typeof readHistoryPlacement>>['placement'], context: PluginAccountActionContext) {
    if (placement?.placement.kind === 'moving') throw new PluginError({ code: 'placement_conflict' });
    return context.services.actions.execute(localReport, input, {
        signal: context.signal, machineId: placement?.placement.kind === 'machine' ? placement.placement.machineId : site.homeMachineId,
    });
}

async function readPlacedKeywordTracking(site: Site, source: Source, property: string, terms: readonly string[],
    authority: Awaited<ReturnType<typeof readHistoryPlacement>>, context: PluginAccountActionContext) {
    const { service, placement } = authority;
    if (growthPlacementHasCloudHistory(placement)) return readCloudKeywordTracking(service, site, source, property, terms, context.signal);
    const report = await readMachineReport(site, { siteId: site.id, source }, placement, context);
    const latest = report.daily.at(-1)?.date;
    const window = source === 'gsc' && latest ? growthGscWindowEndingAt(latest) : latestQueryWindow(report.dimensions);
    return projectKeywordTracking(terms, source, window, report.dimensions);
}

type PlacedKeywordSource =
    | { status: 'ready'; evidence: KeywordTracking }
    | { status: 'unavailable'; code: string };

export async function readPlacedSiteKeywordTracking(site: Site, terms: readonly string[], context: PluginAccountActionContext) {
    const gscProperty = searchProperty(site, 'gsc');
    const bingProperty = searchProperty(site, 'bing');
    if (!terms.length || (!gscProperty && !bingProperty)) return { gsc: null, bing: null };
    const authority = readHistoryPlacement(site.id, context);
    async function read(source: Source, property: string | null): Promise<PlacedKeywordSource | null> {
        if (!property) return null;
        try {
            const evidence = await readPlacedKeywordTracking(site, source, property, terms, await authority, context);
            return { status: 'ready', evidence };
        } catch (error) {
            context.signal.throwIfAborted();
            if (!(error instanceof PluginError)) throw error;
            return { status: 'unavailable', code: error.code };
        }
    }
    const [gsc, bing] = await Promise.all([read('gsc', gscProperty), read('bing', bingProperty)]);
    return { gsc, bing };
}

export async function reportPlacedSearchPerformance(input: SearchReportInput, context: PluginAccountActionContext): Promise<SearchReport> {
    const { value: site } = await readSite(input.siteId, context);
    const { service, placement } = await readHistoryPlacement(input.siteId, context);
    if (growthPlacementHasCloudHistory(placement)) {
        const report = await readCloudSearchHistory(service, site, input.source, context.signal);
        const { startDate, endDate } = input;
        return { source: report.source, property: report.property,
            daily: report.daily.filter(row => (!startDate || row.date >= startDate) && (!endDate || row.date <= endDate)),
            dimensions: report.dimensions.filter(row => (!startDate || (row.windowEnd ?? '') >= startDate)
                && (!endDate || (row.windowStart ?? '') <= endDate)),
        };
    }
    return readMachineReport(site, input, placement, context);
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
