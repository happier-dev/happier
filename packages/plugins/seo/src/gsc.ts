import { PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { growthPlacementHasCloudHistory, type GrowthGscRowV1, type GrowthRow } from '@happier-dev/plugin-sdk/protocol';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } from '@happier-dev/plugin-sdk/storage';
import { defineProtocolLiteral, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import type { DaemonDatabase } from '@happier-dev/plugin-sdk/storage';
import { GSC_API_ORIGIN, GSC_INSPECT_ORIGIN, GSC_PURPOSE, gscAccountRef } from './gscAccount.js';
import { collectPages, GSC_DAILY_SQL, GSC_DEPLOYS_SQL, GSC_DIMENSION_SQL, GSC_LATEST_FINAL_SQL, GSC_UNOBSERVED_SQL, openSeoDatabase, readJsonPage } from './database.js';
import { keywordCannibalization, trackedKeywords } from './keywords.js';
import { gscStorageProperty, replaceSearchWindow, storeSearchRows } from './searchPerformance.js';
import { noindex } from './crawler.js';
import { httpUrl, readSite, sites, text, writeSiteHistory, type Site } from './sites.js';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from './seoActionIds.js';

const day = 86_400_000;
const date = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10);
const offset = (value: string, days: number) => date(Date.parse(value) + days * day);
const californiaDate = (timestamp: number) => {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(timestamp);
    return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)?.value).join('-');
};
function backfillStart(end: string) {
    const value = new Date(end);
    const dayOfMonth = value.getUTCDate();
    value.setUTCDate(1);
    value.setUTCMonth(value.getUTCMonth() - 16);
    const lastDay = new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth() + 1, 0)).getUTCDate();
    value.setUTCDate(Math.min(dayOfMonth, lastDay));
    return date(+value);
}

export const gscSyncInput = defineProtocolObject({ siteId: text, connectedAccount: gscAccountRef }, { policy: 'closed' });
export const gscAuditInput = defineProtocolObject({ siteId: text, connectedAccount: gscAccountRef.optional(),
    includeExtensions: defineProtocolLiteral(true).optional(),
}, { policy: 'closed' });
export const gscReportInput = defineProtocolObject({ siteId: text, connectedAccount: gscAccountRef.optional(),
    compareDeployCrawlId: text.optional(), startDate: text.optional(), endDate: text.optional(),
    device: text.optional(), country: text.optional(),
}, { policy: 'closed' });

type Metrics = { clicks: number; impressions: number; ctr: number; position: number };
type SearchRow = Metrics & { keys: string[] };
type Window = { startDate: string; endDate: string };
type Dimension = 'date' | 'query' | 'page';
type SearchFilter = { dimension: 'device' | 'country'; operator: 'equals'; expression: string };
// Search Analytics API allows at most 25,000 rows per request and returns its top rows.
const SEARCH_ANALYTICS_ROW_LIMIT = 25_000;

function parseRows(body: Uint8Array, keyCount: number): SearchRow[] {
    try {
        const data = JSON.parse(new TextDecoder().decode(body)) as { rows?: unknown };
        if (data.rows === undefined) return [];
        if (Array.isArray(data.rows) && data.rows.every((row): row is SearchRow => row && Array.isArray(row.keys)
            && row.keys.length === keyCount && row.keys.every((key: unknown) => typeof key === 'string')
            && ['clicks', 'impressions', 'ctr', 'position'].every(field => Number.isFinite(row[field])))) {
            return data.rows.map(({ keys, clicks, impressions, ctr, position }) => ({ keys, clicks, impressions, ctr, position }));
        }
    } catch { /* The provider response is untrusted. */ }
    throw new PluginError({ code: 'gsc_invalid_response' });
}

type SearchContext = Readonly<{ signal: AbortSignal; services: Readonly<{
    connectedAccounts: Pick<PluginInvocationContext['services']['connectedAccounts'], 'materialize'>;
    http: PluginInvocationContext['services']['http'];
}> }>;

async function searchCredentials(site: Site, selection: ReturnType<typeof gscAccountRef.parse> | undefined, context: SearchContext, origin = GSC_API_ORIGIN) {
    if (!site.gscProperty || !site.gscConnectedAccountId || selection?.accountId !== site.gscConnectedAccountId) {
        throw new PluginError({ code: 'gsc_connection_required' });
    }
    const { connectedAccounts, http } = context.services;
    const { signal } = context;
    const material = await connectedAccounts.materialize(GSC_PURPOSE,
        { kind: 'httpHeaders', origin, headerNames: ['authorization'] }, { signal, expectedAccount: selection });
    if (material.kind !== 'httpHeaders') throw new PluginError({ code: 'gsc_connection_required' });
    return { property: site.gscProperty, headers: material.headers, http, signal };
}

async function searchClient(site: Site, selection: ReturnType<typeof gscAccountRef.parse> | undefined, context: SearchContext) {
    const { property, headers, http, signal } = await searchCredentials(site, selection, context);
    return createSearchClient(property, headers, http, signal);
}

export const gscInspectInput = defineProtocolObject({ siteId: text, url: text, connectedAccount: gscAccountRef }, { policy: 'closed' });
export async function inspectUrl(input: ReturnType<typeof gscInspectInput.parse>, context: PluginInvocationContext) {
    const { value: site } = await readSite(input.siteId, context);
    const target = httpUrl(input.url, site.baseUrl);
    if (!target || target.origin !== new URL(site.baseUrl).origin) throw new PluginError({ code: 'seo_invalid_target_url' });
    const { property, headers, http, signal } = await searchCredentials(site, input.connectedAccount, context, GSC_INSPECT_ORIGIN);
    const response = await http.request({
        url: GSC_INSPECT_ORIGIN + '/v1/urlInspection/index:inspect', method: 'POST', redirect: 'error',
        headers: { ...headers, 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify({ inspectionUrl: target.href, siteUrl: property })),
    }, { signal });
    checkSearchStatus(response.status);
    const result = JSON.parse(new TextDecoder().decode(response.body));
    if (!result?.inspectionResult || typeof result.inspectionResult !== 'object') throw new PluginError({ code: 'gsc_invalid_response' });
    return { inspectionResult: result.inspectionResult };
}

function checkSearchStatus(status: number) {
    if (status === 401 || status === 403) throw new PluginError({ code: 'gsc_access_denied' });
    if (status === 429) throw new PluginError({ code: 'gsc_rate_limited' });
    if (status !== 200) throw new PluginError({ code: 'gsc_unavailable' });
}

function createSearchClient(property: string, headers: Readonly<Record<string, string>>,
    http: Pick<PluginInvocationContext['services']['http'], 'request'>, signal: AbortSignal,
) {
    const url = GSC_API_ORIGIN + '/webmasters/v3/sites/' + encodeURIComponent(property) + '/searchAnalytics/query';
    return async (dimensions: Dimension[], window: Window, filters: SearchFilter[] = []) => {
        const response = await http.request({
            url, method: 'POST', redirect: 'error',
            headers: { ...headers, 'content-type': 'application/json' },
            body: new TextEncoder().encode(JSON.stringify({
                ...window, dataState: 'final', dimensions, rowLimit: SEARCH_ANALYTICS_ROW_LIMIT,
                ...(filters.length ? { dimensionFilterGroups: [{ groupType: 'and', filters }] } : {}),
            })),
        }, { signal });
        checkSearchStatus(response.status);
        return parseRows(response.body, dimensions.length);
    };
}

async function fetchSearchRows(search: ReturnType<typeof createSearchClient>, latest: string | null, now: number) {
    const endDate = californiaDate(now);
    const startDate = latest ? offset(latest, 1) : backfillStart(endDate);
    const daily = startDate <= endDate ? await search(['date'], { startDate, endDate }) : [];
    const latestFinalDate = daily.reduce((last, row) => row.keys[0] > last ? row.keys[0] : last, latest ?? '');
    const windowEnd = latestFinalDate || offset(endDate, -1);
    const windowStart = offset(windowEnd, -27);
    const window = { startDate: windowStart, endDate: windowEnd };
    const [queries, pages] = await Promise.all([search(['query'], window), search(['page'], window)]);
    return { daily, queries, pages, latestFinalDate: latestFinalDate || null, windowStart, windowEnd };
}

export function fetchHostedGscSync(input: {
    gscProperty: string; latestFinalDate?: string; accessToken: string;
    http: Parameters<typeof createSearchClient>[2]; signal: AbortSignal;
}) {
    const { latestFinalDate, gscProperty, accessToken, http, signal } = input;
    if (!gscProperty.trim() || (latestFinalDate !== undefined
        && (!/^\d{4}-\d{2}-\d{2}$/.test(latestFinalDate) || !Number.isFinite(Date.parse(latestFinalDate))
            || date(Date.parse(latestFinalDate)) !== latestFinalDate))) {
        throw new PluginError({ code: 'invalid_input' });
    }
    return fetchSearchRows(createSearchClient(gscProperty, { authorization: `Bearer ${accessToken}` }, http, signal),
        latestFinalDate ?? null, Date.now());
}

export async function syncSearch(input: ReturnType<typeof gscSyncInput.parse>, context: PluginInvocationContext, publish: (siteId: string) => void): Promise<JsonValue> {
    const { value: site } = await readSite(input.siteId, context, true);
    if (!context.services.growthPlacement) throw new PluginError({ code: 'gsc_placement_unavailable' });
    const placement = await context.services.growthPlacement.read(site.id, { signal: context.signal });
    if (placement?.placement.kind === 'cloud') return { skipped: 'cloud_placement' as const };
    if (placement?.placement.kind === 'moving') return { skipped: 'placement_moving' as const };
    const db = await openSeoDatabase(context);
    const { signal } = context;
    const property = site.gscProperty ?? '';
    const storageProperty = await gscStorageProperty(db, site.id, property, signal);
    // Legacy daily rows have no verified property. Backfill the selected property on its first sync.
    const latest = storageProperty === property ? await getLatestFinalDate(db, site.id, property, signal) : null;
    const now = Date.now();
    const search = await searchClient(site, input.connectedAccount, context);
    const { daily, queries, pages, latestFinalDate, windowStart, windowEnd } = await fetchSearchRows(search, latest, now);
    await writeSiteHistory(site.id, context, () => db.transaction(async tx => {
        const scope = { siteId: site.id, source: 'gsc' as const, property };
        await replaceSearchWindow(tx, scope, ['query', 'page'], windowStart, windowEnd, signal);
        await storeSearchRows(tx, scope,
            daily.map(({ keys: [date], ...row }) => ({ date, ...row })),
            [queries, pages].flatMap((values, i) => values.map(({ keys: [key], ...row }) =>
                ({ ...row, dimension: i === 0 ? 'query' : 'page', key, windowStart, windowEnd,
                    incomplete: values.length === SEARCH_ANALYTICS_ROW_LIMIT }))), signal);
    }, { signal }));
    publish(site.id);
    return { latestFinalDate, dailyRows: daily.length, queries: queries.length, pages: pages.length };
}

type DimensionRow = Metrics & { key: string; windowStart: string; windowEnd: string; incomplete: boolean };
type DailyRow = Metrics & { date: string };
type DeployRow = { crawlId: string; deploymentId: string; startedAt: number; deploymentObservedAt: number | null; commitSha: string | null; finishedAt: number | null };
function deployWindows(deploy: DeployRow) {
    const day = californiaDate(deploy.deploymentObservedAt ?? deploy.startedAt);
    return {
        before: { startDate: offset(day, -7), endDate: offset(day, -1) },
        after: { startDate: day, endDate: offset(day, 6) },
    };
}

function deployImpressions(deploy: DeployRow, daily: ReadonlyMap<string, number>, latest: string | null) {
    const { before, after } = deployWindows(deploy);
    if (!latest || after.endDate > latest) return null;
    let beforeTotal = 0;
    let afterTotal = 0;
    for (let day = 0; day < 7; day++) {
        const previous = daily.get(offset(before.startDate, day));
        const current = daily.get(offset(after.startDate, day));
        if (previous === undefined || current === undefined) return null;
        beforeTotal += previous;
        afterTotal += current;
    }
    return beforeTotal ? Math.round((afterTotal - beforeTotal) * 100 / beforeTotal) : null;
}
type DeployChange = { url: string; impressionsDelta: number }
    | { url: string; status: 'not_in_top_rows'; beforeImpressions: number; impressionsDelta: null };
type DeployComparison = { status: 'awaiting_final_data'; changes: [] }
    | { status: 'comparable'; before: Window; after: Window; incomplete: boolean; changes: DeployChange[] };
async function getLatestFinalDate(db: DaemonDatabase, siteId: string, property: string, signal: AbortSignal) {
    const [{ latest }] = await db.query<{ latest: string | null }>(GSC_LATEST_FINAL_SQL, [siteId, property], { signal });
    return latest;
}

function readDimension(db: DaemonDatabase, siteId: string, property: string, dimension: 'query' | 'page', signal: AbortSignal) {
    return collectPages<DimensionRow>(last => readJsonPage(db, GSC_DIMENSION_SQL, [siteId, property, dimension, last?.key ?? null, last?.key ?? null], 'key', signal));
}

function reportFilters(deviceInput: string | undefined, countryInput: string | undefined): SearchFilter[] {
    const device = deviceInput?.toUpperCase();
    const country = countryInput?.toLowerCase();
    if (device && !['DESKTOP', 'MOBILE', 'TABLET'].includes(device) || country && !/^[a-z]{3}$/.test(country)) {
        throw new PluginError({ code: 'gsc_invalid_filter' });
    }
    return [
        ...(device ? [{ dimension: 'device', operator: 'equals', expression: device } as const] : []),
        ...(country ? [{ dimension: 'country', operator: 'equals', expression: country } as const] : []),
    ];
}

export async function auditSearch(input: ReturnType<typeof gscAuditInput.parse>, context: PluginInvocationContext, db: DaemonDatabase, site: Site) {
    const search = await searchClient(site, input.connectedAccount, context);
    const { signal } = context;
    const property = site.gscProperty ?? '';
    const storageProperty = await gscStorageProperty(db, site.id, property, signal);
    const endDate = await getLatestFinalDate(db, site.id, storageProperty, signal) ?? californiaDate(Date.now());
    const windowStart = offset(endDate, -27);
    const rows = await search(['query', 'page'], { startDate: windowStart, endDate });
    const tracked = site.keywordAttachments?.length ? await trackedKeywords(site.id, context) : new Set<string>();
    await writeSiteHistory(site.id, context, () => db.transaction(async tx => {
        const scope = { siteId: site.id, source: 'gsc' as const, property };
        await replaceSearchWindow(tx, scope, ['query_page'], windowStart, endDate, signal);
        await storeSearchRows(tx, scope, [], rows.map(({ keys, ...row }) =>
            ({ ...row, dimension: 'query_page', key: JSON.stringify(keys), windowStart, windowEnd: endDate,
                incomplete: rows.length === SEARCH_ANALYTICS_ROW_LIMIT })), signal);
    }, { signal }));
    return keywordCannibalization(rows.map(({ keys: [keyword, url], impressions }) => ({ keyword, url, impressions })), tracked);
}

export async function retainedCannibalization(site: Site, db: DaemonDatabase, context: PluginInvocationContext) {
    if (!site.gscProperty) return [];
    const { signal } = context;
    const rows = await collectPages<{ key: string; impressions: number }>(last => readJsonPage(db, `
        SELECT key,json_object('key',key,'impressions',impressions) AS value FROM search_dimensions own
        WHERE site_id=? AND source='gsc' AND property=? AND dimension='query_page' AND key>?
            AND window_end=(SELECT max(window_end) FROM search_dimensions
                WHERE site_id=own.site_id AND source=own.source AND property=own.property AND dimension=own.dimension)
    `, [site.id, site.gscProperty, last?.key ?? ''], 'key', signal));
    if (!rows.length) return [];
    const tracked = site.keywordAttachments?.length ? await trackedKeywords(site.id, context) : new Set<string>();
    return keywordCannibalization(rows.map(({ key, impressions }) => {
        const [keyword, url]: [string, string] = JSON.parse(key);
        return { keyword, url, impressions };
    }), tracked);
}

function searchDate(value: string | undefined) {
    if (value !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || date(Date.parse(value)) !== value)) {
        throw new PluginError({ code: 'gsc_invalid_date' });
    }
    return value ?? null;
}

/** The public report Action chooses the Home placement once, before either reader opens history. */
export async function reportPlacedSearch(input: ReturnType<typeof gscReportInput.parse>, context: PluginAccountActionContext): Promise<JsonValue> {
    const row = await context.services.storage.account.collection(sites).get(input.siteId, { signal: context.signal });
    if (!row) throw new PluginError({ code: 'seo_site_not_found' });
    const placementService = context.services.growthPlacement;
    if (!placementService) throw new PluginError({ code: 'gsc_placement_unavailable' });
    const placement = await placementService.read(input.siteId, { signal: context.signal });
    if (growthPlacementHasCloudHistory(placement)) return reportCloudSearch(input, context, row.value);
    if (placement?.placement.kind === 'moving') throw new PluginError({ code: 'placement_conflict' });
    return context.services.actions.execute({ pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.gscReportLocal }, input,
        { signal: context.signal, machineId: placement?.placement.kind === 'machine'
            ? placement.placement.machineId : row.value.homeMachineId }) as Promise<JsonValue>;
}

function cloudRecord(value: unknown): Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new PluginError({ code: 'seo_history_row_invalid' });
    }
    return value as Record<string, unknown>;
}

function cloudString(value: unknown): string {
    if (typeof value !== 'string') throw new PluginError({ code: 'seo_history_row_invalid' });
    return value;
}

function cloudNumber(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new PluginError({ code: 'seo_history_row_invalid' });
    return value;
}

function cloudOptionalString(value: unknown): string | null {
    return value == null ? null : cloudString(value);
}

function cloudOptionalNumber(value: unknown): number | null {
    return value == null ? null : cloudNumber(value);
}

/** Projects the retained transfer format and native Cloud crawls into the existing Search report inputs. */
function projectImportedCloudSearchHistory(siteId: string, property: string, rows: GrowthRow[],
    nativeCrawls: GrowthRow[], nativePages: GrowthRow[], currentDimensions: GrowthGscRowV1[]) {
    const daily: DailyRow[] = [];
    const dimensions: Array<DimensionRow & { property: string; dimension: 'query' | 'page' }> = [];
    const crawls: Array<DeployRow & { state: string }> = [];
    const pages: Array<{ crawlId: string; url: string; statusCode: number | null;
        canonicalUrl: string | null; robotsMeta: string | null }> = [];
    for (const item of rows) {
        if (item.kind !== 'seoHistory') continue;
        const row = cloudRecord(item.value.row);
        if (item.value.table === 'search_daily' || item.value.table === 'search_dimensions') {
            if (row.site_id !== siteId || row.source !== 'gsc' || row.property !== property) continue;
            const metrics = { clicks: cloudNumber(row.clicks), impressions: cloudNumber(row.impressions),
                ctr: cloudNumber(row.ctr), position: cloudNumber(row.position) };
            if (item.value.table === 'search_daily') daily.push({ date: cloudString(row.date), ...metrics });
            else if (row.dimension === 'query' || row.dimension === 'page') dimensions.push({
                property, dimension: row.dimension, key: cloudString(row.key), ...metrics,
                windowStart: cloudString(row.window_start), windowEnd: cloudString(row.window_end),
                incomplete: row.incomplete === 1,
            });
        } else if (item.value.table === 'crawls' && row.site_id === siteId) {
            crawls.push({ crawlId: cloudString(row.id), deploymentId: cloudOptionalString(row.deployment_id) ?? '',
                startedAt: cloudNumber(row.started_at), deploymentObservedAt: cloudOptionalNumber(row.deployment_observed_at),
                commitSha: cloudOptionalString(row.commit_sha), finishedAt: cloudOptionalNumber(row.finished_at),
                state: cloudString(row.state) });
        } else if (item.value.table === 'crawl_pages') {
            pages.push({ crawlId: cloudString(row.crawl_id), url: cloudString(row.url),
                statusCode: cloudOptionalNumber(row.status_code), canonicalUrl: cloudOptionalString(row.canonical_url),
                robotsMeta: cloudOptionalString(row.robots_meta) });
        }
    }
    for (const item of nativeCrawls) if (item.kind === 'crawl') {
        const header = cloudRecord(item.value.header);
        const summary = cloudRecord(item.value.summary);
        crawls.push({ crawlId: item.id, deploymentId: cloudOptionalString(header.deploymentId) ?? '',
            startedAt: cloudNumber(header.startedAt), deploymentObservedAt: cloudOptionalNumber(header.deploymentObservedAt),
            commitSha: cloudOptionalString(header.commitSha), finishedAt: cloudOptionalNumber(header.finishedAt),
            state: cloudString(summary.state) });
    }
    for (const item of nativePages) if (item.kind === 'crawlPage') {
        const page = cloudRecord(item.value.page);
        pages.push({ crawlId: item.value.crawlId, url: cloudString(page.url),
            statusCode: cloudOptionalNumber(page.statusCode), canonicalUrl: cloudOptionalString(page.canonicalUrl),
            robotsMeta: cloudOptionalString(page.robotsMeta) });
    }
    const latestCrawl = crawls.filter(crawl => crawl.state === 'succeeded')
        .sort((a, b) => b.startedAt - a.startedAt || b.crawlId.localeCompare(a.crawlId))[0];
    const pageDimensions = [...dimensions.filter(row => row.dimension === 'page'),
        ...currentDimensions.filter((row): row is Extract<GrowthGscRowV1, { kind: 'gscDimension' }> =>
        row.kind === 'gscDimension' && row.value.property === property && row.value.dimension === 'page').map(row => row.value)];
    const latestWindow = pageDimensions.reduce<string | null>((latest, row) =>
        latest === null || row.windowEnd > latest ? row.windowEnd : latest, null);
    const impressionsByUrl = new Map(pageDimensions.filter(row => row.windowEnd === latestWindow)
        .map(row => [row.key, row.impressions]));
    const unobserved = latestCrawl && pageDimensions.length ? pages.filter(page => page.crawlId === latestCrawl.crawlId
        && page.statusCode !== null && page.statusCode >= 200 && page.statusCode < 300
        && (page.canonicalUrl === null || page.canonicalUrl === page.url)
        && (impressionsByUrl.get(page.url) ?? 0) === 0)
        .map(page => ({ url: page.url, robotsMeta: page.robotsMeta,
            impressions: impressionsByUrl.get(page.url) ?? null })) : [];
    return { daily, dimensions, unobserved,
        deploys: crawls.filter(crawl => crawl.deploymentId !== '').map(({ state: _state, ...crawl }) => crawl)
            .sort((a, b) => a.startedAt - b.startedAt || a.crawlId.localeCompare(b.crawlId)) };
}

async function reportCloudSearch(input: ReturnType<typeof gscReportInput.parse>, context: PluginAccountActionContext, site: Site) {
    const start = searchDate(input.startDate);
    const end = searchDate(input.endDate);
    if (start && end && start > end) throw new PluginError({ code: 'gsc_invalid_date' });
    const service = context.services.growthPlacement;
    if (!service) throw new PluginError({ code: 'gsc_placement_unavailable' });
    const read = async (kind: GrowthGscRowV1['kind']) => {
        const rows: GrowthGscRowV1[] = [];
        const take = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows;
        let afterId: string | undefined;
        for (;;) {
            const page = await service.listGscRows(site.id, kind, { take,
                ...(afterId === undefined ? {} : { afterId }) }, { signal: context.signal });
            rows.push(...page);
            if (page.length < take) return rows;
            afterId = page[page.length - 1]!.id;
        }
    };
    const readHistory = async (kind: GrowthRow['kind']): Promise<GrowthRow[]> => {
        const rows: GrowthRow[] = [];
        const take = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows;
        let afterId: string | undefined;
        for (;;) {
            const page = await service.listSiteRows(site.id, kind, { take,
                ...(afterId === undefined ? {} : { afterId }) }, { signal: context.signal });
            rows.push(...page);
            if (page.length < take) return rows;
            afterId = page[page.length - 1]!.id;
        }
    };
    const [dayRows, dimensionRows, importedRows, crawlRows, crawlPageRows] = await Promise.all([
        read('gscDay'), read('gscDimension'), readHistory('seoHistory'), readHistory('crawl'), readHistory('crawlPage'),
    ]);
    const property = site.gscProperty ?? '';
    const imported = projectImportedCloudSearchHistory(site.id, property, importedRows, crawlRows, crawlPageRows, dimensionRows);
    const dailyByDate = new Map(imported.daily.map(row => [row.date, row]));
    for (const row of dayRows) if (row.kind === 'gscDay' && row.value.property === property) {
        const { property: _property, syncedAt: _syncedAt, ...daily } = row.value;
        dailyByDate.set(daily.date, daily);
    }
    const allDaily = [...dailyByDate.values()];
    const latestFinalDate = allDaily.reduce<string | null>((latest, row) => latest === null || row.date > latest ? row.date : latest, null);
    const filters = reportFilters(input.device, input.country);
    let client: ReturnType<typeof searchClient> | undefined;
    const search = async (groupBy: Dimension[], window: Window) => {
        client ??= searchClient(site, input.connectedAccount, context);
        return (await client)(groupBy, window, filters);
    };
    let daily: DailyRow[];
    if (filters.length) {
        const endDate = end ?? latestFinalDate ?? californiaDate(Date.now());
        const startDate = start ?? backfillStart(endDate);
        if (startDate > endDate) throw new PluginError({ code: 'gsc_invalid_date' });
        daily = (await search(['date'], { startDate, endDate }))
            .map(({ keys: [date], clicks, impressions, ctr, position }) => ({ date, clicks, impressions, ctr, position }));
    } else {
        daily = allDaily.filter(row => (!start || row.date >= start) && (!end || row.date <= end));
    }
    const dimensionsByKey = new Map<string, DimensionRow & { property: string; dimension: 'query' | 'page' }>();
    for (const row of [...imported.dimensions,
        ...dimensionRows.filter((row): row is Extract<GrowthGscRowV1, { kind: 'gscDimension' }> =>
            row.kind === 'gscDimension' && row.value.property === property).map(row => row.value)]) {
        dimensionsByKey.set(JSON.stringify([row.dimension, row.key, row.windowEnd]), { ...row, incomplete: false });
    }
    const dimensions = [...dimensionsByKey.values()];
    const projectDimension = (dimension: 'query' | 'page'): DimensionRow[] => {
        const latestWindow = dimensions.filter(row => row.dimension === dimension)
            .reduce<string | null>((latest, row) => latest === null || row.windowEnd > latest ? row.windowEnd : latest, null);
        const selected = dimensions.filter(row => row.dimension === dimension && row.windowEnd === latestWindow);
        const incomplete = selected.length === SEARCH_ANALYTICS_ROW_LIMIT;
        return selected.map(row => ({ key: row.key, windowStart: row.windowStart, windowEnd: row.windowEnd,
            clicks: row.clicks, impressions: row.impressions, ctr: row.ctr, position: row.position, incomplete }));
    };
    return projectSearchReport(input, { daily, queries: projectDimension('query'), pages: projectDimension('page'),
        unobserved: imported.unobserved, deploys: imported.deploys, latestFinalDate }, search);
}

export async function reportSearch(input: ReturnType<typeof gscReportInput.parse>, context: PluginInvocationContext, db: DaemonDatabase, site: Site) {
    const start = searchDate(input.startDate);
    const end = searchDate(input.endDate);
    if (start && end && start > end) throw new PluginError({ code: 'gsc_invalid_date' });
    const filters = reportFilters(input.device, input.country);
    const { signal } = context;
    let client: ReturnType<typeof searchClient> | undefined;
    const search = async (groupBy: Dimension[], window: Window) => {
        client ??= searchClient(site, input.connectedAccount, context);
        return (await client)(groupBy, window, filters);
    };
    const property = await gscStorageProperty(db, site.id, site.gscProperty ?? '', signal);
    const latestFinalDate = await getLatestFinalDate(db, site.id, property, signal);
    let daily: DailyRow[];
    if (filters.length) {
        const endDate = end ?? latestFinalDate ?? californiaDate(Date.now());
        const startDate = start ?? backfillStart(endDate);
        if (startDate > endDate) throw new PluginError({ code: 'gsc_invalid_date' });
        daily = (await search(['date'], { startDate, endDate }))
            .map(({ keys: [date], clicks, impressions, ctr, position }) => ({ date, clicks, impressions, ctr, position }));
    } else {
        daily = await collectPages<DailyRow>(last => readJsonPage(db, GSC_DAILY_SQL, [site.id, property, start, start, end, end, last?.date ?? null, last?.date ?? null], 'date DESC', signal));
    }
    const queries = await readDimension(db, site.id, property, 'query', signal);
    const pages = await readDimension(db, site.id, property, 'page', signal);
    const unobserved = await collectPages<{ url: string; robotsMeta: string | null; impressions: number | null }>(last => readJsonPage(db, GSC_UNOBSERVED_SQL, [site.id, property, site.id, site.id, property, last?.url ?? ''], 'url', signal));
    const deploys = await collectPages<DeployRow>(last => readJsonPage(db, GSC_DEPLOYS_SQL, [site.id, last?.crawlId ?? null, last?.startedAt ?? null, last?.crawlId ?? null], 'started_at, id', signal));
    return projectSearchReport(input, { daily, queries, pages, unobserved, deploys, latestFinalDate }, search);
}

async function projectSearchReport(input: ReturnType<typeof gscReportInput.parse>, data: Readonly<{
    daily: DailyRow[]; queries: DimensionRow[]; pages: DimensionRow[];
    unobserved: { url: string; robotsMeta: string | null; impressions: number | null }[];
    deploys: DeployRow[]; latestFinalDate: string | null;
}>, search: (groupBy: Dimension[], window: Window) => Promise<SearchRow[]>) {
    const { daily, queries, pages, unobserved, deploys, latestFinalDate } = data;
    daily.sort((a, b) => a.date.localeCompare(b.date));
    queries.sort((a, b) => b.impressions - a.impressions);
    pages.sort((a, b) => b.impressions - a.impressions);
    // Compare with the observed site CTR rather than imposing a universal CTR cutoff.
    const total = pages.reduce((sum, row) => ({ clicks: sum.clicks + row.clicks, impressions: sum.impressions + row.impressions }), { clicks: 0, impressions: 0 });
    const ctr = total.impressions ? total.clicks / total.impressions : 0;
    const indexable = unobserved.filter(row => !noindex(row.robotsMeta));
    const opportunities = {
        strikingDistance: queries.filter(row => row.position >= 4 && row.position <= 20 && row.impressions > 0),
        lowCtr: pages.filter(row => row.impressions > 0 && row.ctr < ctr),
        zeroImpressions: indexable.filter(row => row.impressions === 0).map(row => row.url),
        notInTopRows: indexable.filter(row => row.impressions === null).map(row => row.url),
        zeroImpressionsCoverage: 'reported_top_rows' as const,
    };
    let deployComparison: DeployComparison | null = null;
    if (input.compareDeployCrawlId) {
        const deploy = deploys.find(row => row.crawlId === input.compareDeployCrawlId);
        if (!deploy) throw new PluginError({ code: 'gsc_deploy_not_found' });
        const { before: beforeWindow, after: afterWindow } = deployWindows(deploy);
        if (!latestFinalDate || afterWindow.endDate > latestFinalDate) {
            deployComparison = { status: 'awaiting_final_data', changes: [] };
        } else {
            const [before, after] = await Promise.all([search(['page'], beforeWindow), search(['page'], afterWindow)]);
            const afterByUrl = new Map(after.map(row => [row.keys[0], row.impressions]));
            const incomplete = before.length === SEARCH_ANALYTICS_ROW_LIMIT || after.length === SEARCH_ANALYTICS_ROW_LIMIT;
            const changes = before.flatMap<DeployChange>(row => {
                const url = row.keys[0];
                const current = afterByUrl.get(url);
                if (current === undefined) return row.impressions > 0
                    ? [{ url, status: 'not_in_top_rows', beforeImpressions: row.impressions, impressionsDelta: null }] : [];
                const impressionsDelta = current - row.impressions;
                return impressionsDelta < 0 ? [{ url, impressionsDelta }] : [];
            }).sort((a, b) => (a.impressionsDelta ?? 0) - (b.impressionsDelta ?? 0));
            deployComparison = { status: 'comparable', before: beforeWindow, after: afterWindow, incomplete, changes };
        }
    }
    const impressionsByDate = new Map(daily.map(row => [row.date, row.impressions]));
    return { daily, latestFinalDate, queries, pages,
        deploys: deploys.map(deploy => ({ ...deploy, impressionsChange: deployImpressions(deploy, impressionsByDate, latestFinalDate) })),
        opportunities, deployComparison };
}
