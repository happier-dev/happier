import { cloudCrawlHeaders, listCloudHistory, readCloudCrawlHeader, readCloudCrawlPageRows, readMachineDeployCrawlHeader, type CloudHistoryReader, type DeployCrawlHeader } from './crawlRepository.js';
import { isPluginError, PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { growthGscDimensionRowPrefix, growthGscWindowEndingAt, growthPlacementHasCloudHistory, type GrowthGscWindow } from '@happier-dev/plugin-sdk/protocol';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import type { DaemonDatabase } from '@happier-dev/plugin-sdk/storage';
import { CRITICAL_NOTIFICATION } from './history.js';
import { GSC_API_ORIGIN, GSC_INSPECT_ORIGIN, GSC_PURPOSE, gscAccountRef } from './gscContract.js';
import { collectPages, GSC_DAILY_SQL, GSC_DEPLOYS_SQL, GSC_DIMENSION_SQL, GSC_LATEST_FINAL_SQL, GSC_UNOBSERVED_SQL, openSeoDatabase, readJsonPage } from './database.js';
import { keywordCannibalization, trackedKeywords } from './keywords.js';
import { gscStorageProperty, readCloudSearchHistory, readCloudGscJointEvidence, readMachineBingDays, readNativeGscPageWindow, readNativeGscSyncState, readTransferredGscCutoff, readTransferredSearchDimensions, replaceSearchWindow, storeSearchRows } from './searchPerformance.js';
import { noindex } from './robots.js';
import { httpUrl, readHistoryPlacement, readSite, sites, text, writeSiteHistory, type Site } from './sites.js';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from './seoActionIds.js';

import { DEPLOY_REVIEW_MAX_AGE_MS } from './workflow.js';

const day = 86_400_000;
const GSC_UTF8_DECODER = new TextDecoder();
const GSC_UTF8_ENCODER = new TextEncoder();
const CALIFORNIA_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
});
const date = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10);
const offset = (value: string, days: number) => date(Date.parse(value) + days * day);
const californiaDate = (timestamp: number) => {
    const parts = CALIFORNIA_DATE_FORMATTER.formatToParts(timestamp);
    let year = '';
    let month = '';
    let dayPart = '';
    for (const part of parts) {
        if (part.type === 'year') year = part.value;
        else if (part.type === 'month') month = part.value;
        else if (part.type === 'day') dayPart = part.value;
    }
    return `${year}-${month}-${dayPart}`;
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
    crawlId: text.optional(), includeExtensions: defineProtocolLiteral(true).optional(),
}, { policy: 'closed' });
export const gscReportInput = defineProtocolObject({ siteId: text, connectedAccount: gscAccountRef.optional(),
    compareDeployCrawlId: text.optional(), comparisonOnly: defineProtocolLiteral(true).optional(),
    countriesOnly: defineProtocolLiteral(true).optional(), startDate: text.optional(), endDate: text.optional(),
    device: text.optional(), country: text.optional(),
}, { policy: 'closed' });

type Metrics = { clicks: number; impressions: number; ctr: number; position: number };
type SearchRow = Metrics & { keys: readonly string[] };
type Window = { startDate: string; endDate: string };
type Dimension = 'date' | 'query' | 'page' | 'country';
type SearchFilter = { dimension: 'device' | 'country'; operator: 'equals'; expression: string };
// Search Analytics API allows at most 25,000 rows per request and returns its top rows.
const SEARCH_ANALYTICS_ROW_LIMIT = 25_000;

function parseRows(body: Uint8Array, keyCount: number): SearchRow[] {
    try {
        const data = JSON.parse(GSC_UTF8_DECODER.decode(body)) as { rows?: unknown };
        if (data.rows === undefined) return [];
        if (Array.isArray(data.rows)) {
            const parsed: SearchRow[] = new Array(data.rows.length);
            for (let i = 0; i < data.rows.length; i += 1) {
                const row = data.rows[i];
                if (!row || typeof row !== 'object' || !Array.isArray(row.keys) || row.keys.length !== keyCount) {
                    throw new PluginError({ code: 'gsc_invalid_response' });
                }
                for (let k = 0; k < keyCount; k += 1) {
                    if (typeof row.keys[k] !== 'string') throw new PluginError({ code: 'gsc_invalid_response' });
                }
                const { clicks, impressions, ctr, position } = row;
                if (!Number.isFinite(clicks) || !Number.isFinite(impressions) || !Number.isFinite(ctr) || !Number.isFinite(position)) {
                    throw new PluginError({ code: 'gsc_invalid_response' });
                }
                parsed[i] = { keys: row.keys, clicks, impressions, ctr, position };
            }
            return parsed;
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
    let result: JsonValue;
    try {
        result = JSON.parse(GSC_UTF8_DECODER.decode(response.body));
    } catch {
        throw new PluginError({ code: 'gsc_invalid_response' });
    }
    const inspectionResult = result && typeof result === 'object' && !Array.isArray(result) && 'inspectionResult' in result
        ? result.inspectionResult : undefined;
    if (!inspectionResult || typeof inspectionResult !== 'object' || Array.isArray(inspectionResult)) {
        throw new PluginError({ code: 'gsc_invalid_response' });
    }
    return { inspectionResult };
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
            body: GSC_UTF8_ENCODER.encode(JSON.stringify({
                ...window, dataState: 'final', dimensions, rowLimit: SEARCH_ANALYTICS_ROW_LIMIT,
                ...(filters.length ? { dimensionFilterGroups: [{ groupType: 'and', filters }] } : {}),
            })),
        }, { signal });
        checkSearchStatus(response.status);
        return parseRows(response.body, dimensions.length);
    };
}

const closedSnapshot = { policy: 'closed' } as const;
const snapshotNumber = defineProtocolNumber();
const snapshotDay = defineProtocolString({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' });
const snapshotMetrics = {
    clicks: snapshotNumber, impressions: snapshotNumber, ctr: snapshotNumber, position: snapshotNumber,
};
const snapshotRow = defineProtocolObject({
    ...snapshotMetrics, keys: defineProtocolArray(defineProtocolString(), { minItems: 1, maxItems: 1 }),
}, closedSnapshot);
const snapshotQueryPage = defineProtocolObject({
    ...snapshotMetrics, keys: defineProtocolArray(defineProtocolString(), { minItems: 2, maxItems: 2 }),
}, closedSnapshot);
const snapshotDecay = defineProtocolUnion([
    defineProtocolObject({ kind: defineProtocolLiteral('declined'), previousClicks: snapshotNumber,
        currentClicks: snapshotNumber, windowEnd: snapshotDay }, closedSnapshot),
    defineProtocolObject({ kind: defineProtocolLiteral('unavailable'), code: text }, closedSnapshot),
    defineProtocolLiteral(null),
]);
const snapshotRows = defineProtocolArray(snapshotRow);

/** The finalized Search Console snapshot exchanged with the private hosted reader. */
export const hostedGscSyncSnapshotSchema = defineProtocolObject({
    daily: snapshotRows,
    queries: snapshotRows,
    pages: snapshotRows,
    queryPages: defineProtocolArray(snapshotQueryPage).optional(),
    latestFinalDate: defineProtocolUnion([snapshotDay, defineProtocolLiteral(null)]),
    windowStart: snapshotDay,
    windowEnd: snapshotDay,
    decay: snapshotDecay,
    deployPages: defineProtocolArray(defineProtocolObject({
        windowStart: snapshotDay, windowEnd: snapshotDay, pages: snapshotRows,
    }, closedSnapshot)).optional(),
}, closedSnapshot);

type HostedGscSyncSnapshot = ReturnType<typeof hostedGscSyncSnapshotSchema.parse>;
type SearchDecay = NonNullable<HostedGscSyncSnapshot['decay']>;

function compareFinalClickWindows(rows: readonly SearchRow[], end: string) {
    const currentStart = offset(end, -27);
    const previousStart = offset(end, -55);
    let previousClicks = 0;
    let currentClicks = 0;
    for (const { keys: [key], clicks } of rows) {
        if (key < previousStart || key > end) continue;
        if (key < currentStart) previousClicks += clicks;
        else currentClicks += clicks;
    }
    return previousClicks >= 50 && currentClicks * 10 <= previousClicks * 7
        ? { previousClicks, currentClicks } : null;
}

async function readSearchDecay(search: ReturnType<typeof createSearchClient>, previousEnd: string, windowEnd: string,
    signal: AbortSignal): Promise<SearchDecay | null> {
    try {
        const rows = await search(['date'], { startDate: offset(previousEnd, -55), endDate: windowEnd });
        // A final Search Console date query omits dates without observations. The two
        // comparisons cover the previous and current finalized cutoffs in the same response.
        if (rows.length >= SEARCH_ANALYTICS_ROW_LIMIT || compareFinalClickWindows(rows, previousEnd)) return null;
        const decline = compareFinalClickWindows(rows, windowEnd);
        return decline ? { kind: 'declined', ...decline, windowEnd } : null;
    } catch (error) {
        signal.throwIfAborted();
        return { kind: 'unavailable', code: error instanceof PluginError ? error.code : 'gsc_unavailable' };
    }
}

export function projectSearchDecayNotice(siteId: string, decay: SearchDecay | null) {
    if (decay?.kind !== 'declined') return null;
    return {
        itemId: `search-decay:${siteId}:${decay.windowEnd}`,
        type: 'update' as const,
        title: 'Search Console clicks declined',
        body: `The latest finalized 28 days received ${decay.currentClicks} clicks. The preceding 28 days received ${decay.previousClicks}. Open Search to compare them.`,
    };
}

async function fetchSearchRows(search: ReturnType<typeof createSearchClient>, latest: string | null, now: number,
    signal: AbortSignal, { deployDays = [], coveredDeployPageStarts = [], includeQueryPages = false }: {
        deployDays?: readonly string[]; coveredDeployPageStarts?: readonly string[]; includeQueryPages?: boolean;
    } = {}): Promise<HostedGscSyncSnapshot & { queryPages?: SearchRow[] }> {
    const endDate = californiaDate(now);
    const startDate = latest ? offset(latest, 1) : backfillStart(endDate);
    const daily = startDate <= endDate ? await search(['date'], { startDate, endDate }) : [];
    const latestFinalDate = daily.reduce((last, row) => row.keys[0] > last ? row.keys[0] : last, latest ?? '');
    const windowEnd = latestFinalDate || offset(endDate, -1);
    const { windowStart } = growthGscWindowEndingAt(windowEnd);
    const window = { startDate: windowStart, endDate: windowEnd };
    const covered = new Set(coveredDeployPageStarts);
    const windows = deployPageWindows(deployDays, latestFinalDate).filter(period => !covered.has(period.startDate));
    const [queries, pages, queryPages, decay, deployPages] = await Promise.all([
        search(['query'], window),
        search(['page'], window),
        includeQueryPages ? search(['query', 'page'], window) : undefined,
        latest && latestFinalDate > latest ? readSearchDecay(search, latest, latestFinalDate, signal) : null,
        // A period left out here is read again by the next sync.
        Promise.all(windows.map(async ({ startDate, endDate }) => {
            try {
                return [{ windowStart: startDate, windowEnd: endDate, pages: await search(['page'], { startDate, endDate }) }];
            } catch {
                signal.throwIfAborted();
                return [];
            }
        })).then(periods => periods.flat()),
    ]);
    return { daily, queries, pages, latestFinalDate: latestFinalDate || null, windowStart, windowEnd, decay,
        ...(deployPages.length ? { deployPages } : {}), ...(queryPages ? { queryPages } : {}) };
}

export async function readHostedGscDeployDays(history: CloudHistoryReader, siteId: string, now: number, signal: AbortSignal) {
    const crawls = await cloudCrawlHeaders(history, siteId, signal);
    const days = new Set<string>();
    for (const { row } of crawls) {
        const observedAt = row.deployment_observed_at;
        if (row.state === 'succeeded' && row.deployment_id && observedAt !== null
            && observedAt >= now - DEPLOY_REVIEW_MAX_AGE_MS && observedAt <= now) {
            days.add(californiaDate(observedAt));
        }
    }
    return [...days];
}

const emptyDeployPageStartsSchema = defineProtocolArray(snapshotDay);

export function readEmptyDeployPageStarts(state: unknown): readonly string[] {
    const parsed = emptyDeployPageStartsSchema.safeParse(state && typeof state === 'object'
        && 'emptyDeployPageStarts' in state ? state.emptyDeployPageStarts : undefined);
    return parsed.success ? parsed.data : [];
}

export type HostedGscSyncBasis = Readonly<{
    eligibleDeployPageStarts: readonly string[];
    latestFinalDate: string | undefined;
    deployDays: readonly string[];
    coveredDeployPageStarts: readonly string[];
}>;

export async function readHostedGscSyncBasis(history: CloudHistoryReader, siteId: string, property: string, now: number,
    signal: AbortSignal): Promise<HostedGscSyncBasis> {
    const [state, deployDays] = await Promise.all([
        readNativeGscSyncState(history, siteId, property, signal),
        readHostedGscDeployDays(history, siteId, now, signal),
    ]);
    const latestFinalDate = state && typeof state === 'object' && 'latestFinalDate' in state
        && typeof state.latestFinalDate === 'string' ? state.latestFinalDate
        : state === undefined ? await readTransferredGscCutoff(history, siteId, property, signal) : undefined;
    const periods = deployPageWindows(deployDays, californiaDate(now));
    const emptyStarts = new Set(readEmptyDeployPageStarts(state));
    const covered = await Promise.all(periods.map(async period => {
        if (emptyStarts.has(period.startDate)) return period.startDate;
        const idPrefix = growthGscDimensionRowPrefix(property, 'page', { windowStart: period.startDate, windowEnd: period.endDate });
        const [row] = await history.listSiteRows(siteId, 'gscDimension', { take: 1, idPrefix }, { signal });
        return row ? period.startDate : undefined;
    }));
    return { latestFinalDate, deployDays, eligibleDeployPageStarts: periods.map(period => period.startDate),
        coveredDeployPageStarts: covered.filter(start => start !== undefined) };
}

export function fetchHostedGscSync(input: {
    gscProperty: string; latestFinalDate?: string; accessToken: string; deployDays?: readonly string[];
    coveredDeployPageStarts?: readonly string[]; includeQueryPages?: boolean; http: Parameters<typeof createSearchClient>[2]; signal: AbortSignal;
}): Promise<HostedGscSyncSnapshot> {
    const { latestFinalDate, gscProperty, accessToken, http, signal, deployDays, coveredDeployPageStarts, includeQueryPages } = input;
    if (!gscProperty.trim() || (latestFinalDate !== undefined && !isSearchAnalyticsDate(latestFinalDate))) {
        throw new PluginError({ code: 'invalid_input' });
    }
    return fetchSearchRows(createSearchClient(gscProperty, { authorization: `Bearer ${accessToken}` }, http, signal),
        latestFinalDate ?? null, Date.now(), signal, { deployDays, coveredDeployPageStarts, includeQueryPages });
}

export async function syncSearch(input: ReturnType<typeof gscSyncInput.parse>, context: PluginInvocationContext, publish: (siteId: string) => void): Promise<JsonValue> {
    const { value: site } = await readSite(input.siteId, context, true);
    const { placement } = await readHistoryPlacement(site.id, context, 'machineWrite');
    if (placement?.placement.kind === 'cloud') return { skipped: 'cloud_placement' as const };
    const db = await openSeoDatabase(context);
    const { signal } = context;
    const property = site.gscProperty ?? '';
    const storageProperty = await gscStorageProperty(db, site.id, property, signal);
    // Legacy daily rows have no verified property. Backfill the selected property on its first sync.
    const latest = storageProperty === property ? await getLatestFinalDate(db, site.id, property, signal) : null;
    const now = Date.now();
    const search = await searchClient(site, input.connectedAccount, context);
    const { daily, queries, pages, queryPages, latestFinalDate, windowStart, windowEnd, decay } =
        await fetchSearchRows(search, latest, now, signal, { includeQueryPages: Boolean(site.keywordAttachments?.length) });
    await writeSiteHistory(site.id, context, () => db.transaction(async tx => {
        const scope = { siteId: site.id, source: 'gsc' as const, property };
        await replaceSearchWindow(tx, scope, queryPages ? ['query', 'page', 'query_page'] : ['query', 'page'], windowStart, windowEnd, signal);
        await storeSearchRows(tx, scope, daily.map(({ keys: [date], ...row }) => ({ date, ...row })), [
            ...[queries, pages].flatMap((values, i) => values.map(({ keys: [key], ...row }) =>
                ({ ...row, dimension: i === 0 ? 'query' as const : 'page' as const, key, windowStart, windowEnd,
                    incomplete: values.length === SEARCH_ANALYTICS_ROW_LIMIT }))),
            ...queryPageDimensions(queryPages ?? [], windowStart, windowEnd),
        ], signal);
    }, { signal }));
    publish(site.id);
    const notice = projectSearchDecayNotice(site.id, decay);
    let notification: JsonValue = null;
    if (decay?.kind === 'unavailable') notification = { status: 'failed', code: decay.code };
    if (notice) {
        try {
            notification = { status: 'attempted', ...await context.services.notifications.send({
                ...notice, clientRequestId: notice.itemId, categoryId: CRITICAL_NOTIFICATION,
                data: { siteId: site.id, windowEnd },
            }, { signal }) };
        } catch (error) {
            notification = { status: 'failed', code: error instanceof PluginError ? error.code : 'seo_regression_notification_failed' };
        }
    }
    return { latestFinalDate, dailyRows: daily.length, queries: queries.length, pages: pages.length, ...(notification ? { notification } : {}) };
}

type DimensionRow = Metrics & { key: string; windowStart: string; windowEnd: string; incomplete: boolean };
type DailyRow = Metrics & { date: string };
type DeployRow = { crawlId: string; deploymentId: string; startedAt: number; deploymentObservedAt: number | null; commitSha: string | null; finishedAt: number | null };
function deployDay(deploy: Pick<DeployRow, 'deploymentObservedAt' | 'startedAt'>) {
    return californiaDate(deploy.deploymentObservedAt ?? deploy.startedAt);
}

function deployWindows(day: string) {
    return {
        before: { startDate: offset(day, -7), endDate: offset(day, -1) },
        after: { startDate: day, endDate: offset(day, 6) },
    };
}

function finalizedDeployWindows(day: string, latest: string | null) {
    const windows = deployWindows(day);
    return latest && windows.after.endDate <= latest ? windows : null;
}

function deployPageWindows(deployDays: readonly string[], latest: string | null) {
    const periods = new Map<string, Window>();
    for (const day of deployDays) {
        const windows = finalizedDeployWindows(day, latest);
        if (!windows) continue;
        for (const period of [windows.before, windows.after]) periods.set(period.startDate, period);
    }
    return [...periods.values()];
}

function deployImpressions(deploy: DeployRow, daily: ReadonlyMap<string, number>, earliest: string | undefined, latest: string | null) {
    const windows = finalizedDeployWindows(deployDay(deploy), latest);
    if (!windows || earliest === undefined || windows.before.startDate < earliest) return null;
    const { before, after } = windows;
    let beforeTotal = 0;
    let afterTotal = 0;
    for (let day = 0; day < 7; day++) {
        // Search Console leaves out a final day on which nobody saw the site.
        beforeTotal += daily.get(offset(before.startDate, day)) ?? 0;
        afterTotal += daily.get(offset(after.startDate, day)) ?? 0;
    }
    return beforeTotal ? Math.round((afterTotal - beforeTotal) * 100 / beforeTotal) : null;
}
type DeployChange = { url: string; impressionsDelta: number }
    | { url: string; status: 'not_in_top_rows'; beforeImpressions: number; impressionsDelta: null };
type DeployComparisonWindow = Window & { clicks?: 0; impressions?: 0 };
type DeployComparison = { status: 'awaiting_final_data'; changes: [] }
    | { status: 'comparable'; before: DeployComparisonWindow; after: DeployComparisonWindow; incomplete: boolean; changes: DeployChange[] };
// A null observation records a completed Home sync that returned no page rows.
type DeployPageSearch = (window: Window) => Promise<SearchRow[] | null>;

export type SeoReport = Awaited<ReturnType<typeof projectSearchReport>>;
type BingDay = Pick<DailyRow, 'date' | 'clicks' | 'impressions'>;
type BingTotals = Window & Pick<BingDay, 'clicks' | 'impressions'>;
type BingDeployComparison = { status: 'awaiting_final_data' | 'insufficient_data' }
    | { status: 'unavailable'; code: string }
    | { status: 'comparable'; before: BingTotals; after: BingTotals };
type BingComparisonReader = (startDate: string) => Promise<readonly BingDay[]>;

export type SeoDeployComparisonReport = {
    deployComparison: DeployComparison;
    gscComparisonError?: string;
    bingDeployComparison?: BingDeployComparison;
};

export async function compareBingDeploy(deploy: Parameters<typeof deployDay>[0], read: BingComparisonReader,
    signal: AbortSignal): Promise<BingDeployComparison> {
    const windows = deployWindows(deployDay(deploy));
    try {
        const daily = await read(windows.before.startDate);
        if ((daily.at(-1)?.date ?? '') < windows.after.endDate) return { status: 'awaiting_final_data' };
        const byDay = new Map(daily.map(row => [row.date, row]));
        const total = (period: Window) => {
            const result = { ...period, clicks: 0, impressions: 0 };
            for (let date = period.startDate; date <= period.endDate; date = offset(date, 1)) {
                const row = byDay.get(date);
                if (!row) return null;
                result.clicks += row.clicks;
                result.impressions += row.impressions;
            }
            return result;
        };
        const before = total(windows.before);
        const after = total(windows.after);
        return before && after ? { status: 'comparable', before, after } : { status: 'insufficient_data' };
    } catch (error) {
        signal.throwIfAborted();
        if (!isPluginError(error)) throw error;
        return { status: 'unavailable', code: error.code };
    }
}

async function projectSearchImpact(deploy: DeployRow | undefined, latest: string | null,
    search: DeployPageSearch, sources: { readBing?: BingComparisonReader; hasGoogle: boolean },
    signal: AbortSignal): Promise<SeoDeployComparisonReport> {
    if (!deploy) throw new PluginError({ code: 'gsc_deploy_not_found' });
    if (!sources.readBing) return { deployComparison: await projectDeployComparison(deploy, latest, search) };
    const pending: DeployComparison = { status: 'awaiting_final_data', changes: [] };
    const google = sources.hasGoogle
        ? projectDeployComparison(deploy, latest, search).then(deployComparison => ({ deployComparison })).catch(error => {
            signal.throwIfAborted();
            if (!isPluginError(error)) throw error;
            return { deployComparison: pending, gscComparisonError: error.code };
        })
        : { deployComparison: pending };
    const [result, bingDeployComparison] = await Promise.all([google, compareBingDeploy(deploy, sources.readBing, signal)]);
    return { ...result, bingDeployComparison };
}

export type SeoCountryChoices = { countries: string[] };

async function getLatestFinalDate(db: DaemonDatabase, siteId: string, property: string, signal: AbortSignal) {
    const [{ latest }] = await db.query<{ latest: string | null }>(GSC_LATEST_FINAL_SQL, [siteId, property], { signal });
    return latest;
}

async function readDeployPageComparison(
    deploy: Parameters<typeof deployDay>[0], latestFinalDate: string | null, search: DeployPageSearch,
) {
    const windows = finalizedDeployWindows(deployDay(deploy), latestFinalDate);
    if (!windows) return null;
    const [beforeRows, afterRows] = await Promise.all([search(windows.before), search(windows.after)]);
    return { ...windows, beforeRows, afterRows,
        incomplete: beforeRows?.length === SEARCH_ANALYTICS_ROW_LIMIT || afterRows?.length === SEARCH_ANALYTICS_ROW_LIMIT };
}

/** Reuse the report's final Search Console deploy windows for selected changed pages. */
export async function readDeploySearchEvidence(
    site: Site, db: DaemonDatabase, connectedAccount: ReturnType<typeof gscAccountRef.parse>, context: PluginInvocationContext,
) {
    const property = await gscStorageProperty(db, site.id, site.gscProperty ?? '', context.signal);
    const latestFinalDate = await getLatestFinalDate(db, site.id, property, context.signal);
    let client: ReturnType<typeof searchClient> | undefined;
    const search = async (window: Window) => {
        client ??= searchClient(site, connectedAccount, context);
        return (await client)(['page'], window);
    };
    return deploySearchEvidence(latestFinalDate, search);
}

function readStoredDeployPages(service: CloudHistoryReader, site: Pick<Site, 'id' | 'gscProperty'>, signal: AbortSignal) {
    const { id, gscProperty } = site;
    let emptyStarts: Promise<readonly string[]> | undefined;
    return async (window: Window): Promise<SearchRow[] | null | undefined> => {
        if (!gscProperty) return undefined;
        const rows = await readNativeGscPageWindow(service, id, gscProperty, {
            windowStart: window.startDate, windowEnd: window.endDate,
        }, signal);
        if (!rows.length) {
            emptyStarts ??= readNativeGscSyncState(service, id, gscProperty, signal).then(readEmptyDeployPageStarts);
            return (await emptyStarts).includes(window.startDate) ? null : undefined;
        }
        return rows.flatMap(row => {
            if (row.kind !== 'gscDimension') return [];
            const { key, clicks, impressions, ctr, position } = row.value;
            return [{ keys: [key], clicks, impressions, ctr, position }];
        });
    };
}

export async function readCloudDeploySearchEvidence(
    service: Parameters<typeof readCloudSearchHistory>[0], site: Parameters<typeof readCloudSearchHistory>[1], signal: AbortSignal,
) {
    const [{ daily }, dimensions] = await Promise.all([
        readCloudSearchHistory(service, site, 'gsc', signal, 'daily'),
        readTransferredSearchDimensions(service, site.id, 'gsc', site.gscProperty ?? '', signal),
    ]);
    const latestFinalDate = daily.at(-1)?.date ?? null;
    const pageRowsByWindow = new Map<string, SearchRow[]>();
    for (const row of dimensions) {
        if (row.dimension !== 'page' || row.ctr === null || row.position === null) continue;
        const key = `${row.windowStart}\0${row.windowEnd}`;
        const existing = pageRowsByWindow.get(key);
        const projected: SearchRow = { keys: [row.key], clicks: row.clicks, impressions: row.impressions, ctr: row.ctr, position: row.position };
        if (existing) existing.push(projected);
        else pageRowsByWindow.set(key, [projected]);
    }
    const readStored = readStoredDeployPages(service, site, signal);
    const search: DeployPageSearch = async window => {
        const stored = await readStored(window);
        return stored === undefined ? pageRowsByWindow.get(`${window.startDate}\0${window.endDate}`) ?? [] : stored;
    };
    return deploySearchEvidence(latestFinalDate, search);
}

function deploySearchEvidence(latestFinalDate: string | null, search: DeployPageSearch) {
    return async (observedAt: number, urls: readonly string[]) => {
        const comparison = await readDeployPageComparison({ startedAt: observedAt, deploymentObservedAt: observedAt }, latestFinalDate, search);
        if (!comparison) return { status: 'awaiting_final_data' as const };
        const byUrl = (rows: SearchRow[]) => new Map(rows.map(({ keys: [url], ...metrics }) => [url, metrics]));
        const previous = byUrl(comparison.beforeRows ?? []);
        const current = byUrl(comparison.afterRows ?? []);
        const pages = new Map<string, { pre: Metrics; post: Metrics }>();
        for (const url of urls) {
            const pre = previous.get(url);
            const post = current.get(url);
            if (pre && pre.impressions > 0 && post && post.impressions > 0) pages.set(url, { pre, post });
        }
        return { status: 'comparable' as const, pages, before: comparison.before, after: comparison.after,
            incomplete: comparison.incomplete };
    };
}

function readDimension(db: DaemonDatabase, siteId: string, property: string, dimension: 'query' | 'page',
    window: GrowthGscWindow | null, signal: AbortSignal) {
    return collectPages<DimensionRow>(last => readJsonPage(db, GSC_DIMENSION_SQL,
        [siteId, property, dimension, window?.windowStart ?? null, window?.windowEnd ?? null, last?.key ?? null], 'key', signal));
}

/** Deploy changes need the days around each deploy, so one read covers them and the chosen range is cut from it. */
function dailyWindow(start: string | null, end: string | null, latestFinalDate: string | null): Window {
    const latest = latestFinalDate ?? californiaDate(Date.now());
    const endDate = end && end > latest ? end : latest;
    const earliest = backfillStart(endDate);
    return { startDate: start && start < earliest ? start : earliest, endDate };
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

export function queryPageDimensions(rows: readonly SearchRow[], windowStart: string, windowEnd: string) {
    return rows.map(({ keys, ...row }) => ({ ...row, dimension: 'query_page' as const,
        key: JSON.stringify(keys), windowStart, windowEnd, incomplete: rows.length === SEARCH_ANALYTICS_ROW_LIMIT }));
}

export async function auditSearch(input: ReturnType<typeof gscAuditInput.parse>, context: PluginInvocationContext, db: DaemonDatabase, site: Site) {
    const search = await searchClient(site, input.connectedAccount, context);
    const { signal } = context;
    const property = site.gscProperty ?? '';
    const storageProperty = await gscStorageProperty(db, site.id, property, signal);
    const endDate = await getLatestFinalDate(db, site.id, storageProperty, signal) ?? californiaDate(Date.now());
    const { windowStart } = growthGscWindowEndingAt(endDate);
    const rows = await search(['query', 'page'], { startDate: windowStart, endDate });
    const tracked = site.keywordAttachments?.length ? await trackedKeywords(site.id, context) : new Set<string>();
    // Export drains admitted history work before reading a page. An audit whose
    // fetch finds a move already in progress returns fresh findings without caching them.
    const { placement } = await readHistoryPlacement(site.id, context, 'transfer');
    if (!placement || placement.placement.kind === 'machine') {
        await writeSiteHistory(site.id, context, () => db.transaction(async tx => {
            const scope = { siteId: site.id, source: 'gsc' as const, property };
            await replaceSearchWindow(tx, scope, ['query_page'], windowStart, endDate, signal);
            await storeSearchRows(tx, scope, [], queryPageDimensions(rows, windowStart, endDate), signal);
        }, { signal }));
    }
    return keywordCannibalization(rows.map(({ keys: [keyword, url], impressions }) => ({ keyword, url, impressions })), tracked);
}

export async function retainedCannibalization(site: Site, db: DaemonDatabase, context: PluginInvocationContext) {
    if (!site.gscProperty) return [];
    const { signal } = context;
    const storageProperty = await gscStorageProperty(db, site.id, site.gscProperty, signal);
    const cutoff = await getLatestFinalDate(db, site.id, storageProperty, signal);
    const current = cutoff ? growthGscWindowEndingAt(cutoff) : null;
    const rows = await collectPages<{ key: string; impressions: number }>(last => readJsonPage(db, `
        SELECT key,json_object('key',key,'impressions',impressions) AS value FROM search_dimensions own
        WHERE site_id=? AND source='gsc' AND property=? AND dimension='query_page' AND key>?
            AND window_end=coalesce(?, (SELECT max(window_end) FROM search_dimensions
                WHERE site_id=own.site_id AND source=own.source AND property=own.property AND dimension=own.dimension))
            AND (? IS NULL OR window_start=?)
    `, [site.id, site.gscProperty, last?.key ?? '', current?.windowEnd ?? null, current?.windowStart ?? null,
        current?.windowStart ?? null], 'key', signal));
    return retainedKeywordFindings(site, rows, context);
}

async function retainedKeywordFindings(site: Site, rows: { key: string; impressions: number }[],
    context: Parameters<typeof trackedKeywords>[1]) {
    if (!rows.length) return [];
    const tracked = site.keywordAttachments?.length ? await trackedKeywords(site.id, context) : new Set<string>();
    return keywordCannibalization(rows.map(({ key, impressions }) => {
        const [keyword, url]: [string, string] = JSON.parse(key);
        return { keyword, url, impressions };
    }), tracked);
}

export async function readCloudCannibalization(site: Site, service: CloudHistoryReader, context: PluginAccountActionContext) {
    if (!site.gscProperty || !site.keywordAttachments?.length) return [];
    const rows = await readCloudGscJointEvidence(service, site.id, site.gscProperty, context.signal);
    return retainedKeywordFindings(site, rows, context);
}

export function isSearchAnalyticsDate(value: string): boolean {
    const timestamp = Date.parse(value);
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(timestamp) && date(timestamp) === value;
}

function searchDate(value: string | undefined) {
    if (value !== undefined && !isSearchAnalyticsDate(value)) {
        throw new PluginError({ code: 'gsc_invalid_date' });
    }
    return value ?? null;
}

/** The public report Action chooses the Home placement once, before either reader opens history. */
export async function reportPlacedSearch(input: ReturnType<typeof gscReportInput.parse>, context: PluginAccountActionContext): Promise<JsonValue> {
    const row = await context.services.storage.account.collection(sites).get(input.siteId, { signal: context.signal });
    if (!row) throw new PluginError({ code: 'seo_site_not_found' });
    const { placement } = await readHistoryPlacement(input.siteId, context);
    if (growthPlacementHasCloudHistory(placement)) return reportCloudSearch(input, context, row.value);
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

function projectDeployHeader(row: DeployCrawlHeader): DeployRow {
    return {
        crawlId: row.id, deploymentId: row.deployment_id ?? '', startedAt: row.started_at,
        deploymentObservedAt: row.deployment_observed_at, commitSha: row.commit_sha,
        finishedAt: row.finished_at,
    };
}

function cloudSearchCrawls(crawlHeaders: Awaited<ReturnType<typeof cloudCrawlHeaders>>): Array<DeployRow & { state: string }> {
    return crawlHeaders.map(({ row }) => ({ ...projectDeployHeader(row), state: row.state }));
}

function projectCloudSearchCrawls(pageDimensions: DimensionRow[],
    crawls: ReturnType<typeof cloudSearchCrawls>,
    latestPages: Awaited<ReturnType<typeof readCloudCrawlPageRows>>) {
    const latestCrawl = crawls.find(crawl => crawl.state === 'succeeded');
    const impressionsByUrl = new Map(pageDimensions.map(row => [row.key, row.impressions]));
    const unobserved = latestCrawl && pageDimensions.length ? latestPages.filter(page =>
        page.status_code !== null && page.status_code >= 200 && page.status_code < 300
        && (page.canonical_url === null || page.canonical_url === page.url)
        && (impressionsByUrl.get(page.url) ?? 0) === 0)
        .map(page => ({ url: page.url, robotsMeta: page.robots_meta,
            impressions: impressionsByUrl.get(page.url) ?? null })) : [];
    return { unobserved,
        deploys: crawls.filter(crawl => crawl.deploymentId !== '').map(({ state: _state, ...crawl }) => crawl)
            .sort((a, b) => a.startedAt - b.startedAt || a.crawlId.localeCompare(b.crawlId)) };
}

async function reportCountryChoices(
    latestFinalDate: string | null,
    search: (groupBy: Dimension[], window: Window) => Promise<SearchRow[]>,
): Promise<SeoCountryChoices> {
    if (!latestFinalDate) return { countries: [] };
    const rows = await search(['country'], { startDate: backfillStart(latestFinalDate), endDate: latestFinalDate });
    // Google returns the countries with the most clicks first; the list keeps that order.
    const codes = rows.map(row => row.keys[0]!.toUpperCase()).filter(code => /^[A-Z]{3}$/.test(code));
    return { countries: [...new Set(codes)] };
}

async function reportCloudSearch(input: ReturnType<typeof gscReportInput.parse>, context: PluginAccountActionContext, site: Site): Promise<SeoReport | SeoDeployComparisonReport | SeoCountryChoices> {
    const start = searchDate(input.startDate);
    const end = searchDate(input.endDate);
    if (start && end && start > end) throw new PluginError({ code: 'gsc_invalid_date' });
    const service = context.services.growthPlacement;
    if (!service) throw new PluginError({ code: 'growth_placement_unavailable' });
    const filters = reportFilters(input.device, input.country);
    const readStored = readStoredDeployPages(service, site, context.signal);
    let client: ReturnType<typeof searchClient> | undefined;
    const search = async (groupBy: Dimension[], window: Window) => {
        client ??= searchClient(site, input.connectedAccount, context);
        return (await client)(groupBy, window, filters);
    };
    const searchDeployPages: DeployPageSearch = async window => {
        const stored = filters.length ? undefined : await readStored(window);
        return stored === undefined ? search(['page'], window) : stored;
    };
    if (input.countriesOnly) {
        const history = await readCloudSearchHistory(service, site, 'gsc', context.signal, 'daily');
        return reportCountryChoices(history.daily.at(-1)?.date ?? null, search);
    }
    const sources = { hasGoogle: !!site.gscProperty,
        readBing: site.bingProperty ? async () => (await readCloudSearchHistory(service, site, 'bing', context.signal, 'daily')).daily : undefined };
    if (input.comparisonOnly) {
        const [history, selected] = await Promise.all([
            sources.hasGoogle || !sources.readBing ? readCloudSearchHistory(service, site, 'gsc', context.signal, 'daily') : undefined,
            input.compareDeployCrawlId === undefined ? undefined
                : readCloudCrawlHeader(service, site.id, input.compareDeployCrawlId, context.signal),
        ]);
        const deploy = selected?.row.deployment_id ? projectDeployHeader(selected.row) : undefined;
        return projectSearchImpact(deploy, history?.daily.at(-1)?.date ?? null, searchDeployPages, sources, context.signal);
    }
    const [history, crawlHeaders] = await Promise.all([
        readCloudSearchHistory(service, site, 'gsc', context.signal),
        cloudCrawlHeaders(service, site.id, context.signal),
    ]);
    const latestFinalDate = history.daily.at(-1)?.date ?? null;
    const crawls = cloudSearchCrawls(crawlHeaders);
    const latest = crawlHeaders.find(({ row }) => row.state === 'succeeded');
    const latestPages = latest ? await readCloudCrawlPageRows(service, site.id, latest, context.signal) : [];
    let daily: DailyRow[];
    if (filters.length) {
        daily = (await search(['date'], dailyWindow(start, end, latestFinalDate)))
            .map(({ keys: [date], clicks, impressions, ctr, position }) => ({ date, clicks, impressions, ctr, position }));
    } else {
        daily = history.daily.map(row => ({ ...row, ctr: cloudNumber(row.ctr), position: cloudNumber(row.position) }));
    }
    const window = history.window ?? (latestFinalDate ? growthGscWindowEndingAt(latestFinalDate) : null);
    const projectDimension = (dimension: 'query' | 'page'): DimensionRow[] => {
        const dimensions = history.dimensions.filter(row => row.dimension === dimension);
        const windowEnd = window?.windowEnd ?? dimensions.reduce<string | null>((latest, row) =>
            row.windowEnd && (latest === null || row.windowEnd > latest) ? row.windowEnd : latest, null);
        const selected = dimensions.filter(row => row.windowEnd === windowEnd && (!window || row.windowStart === window.windowStart));
        const incomplete = selected.length === SEARCH_ANALYTICS_ROW_LIMIT;
        return selected.map(row => ({ key: row.key, windowStart: cloudString(row.windowStart), windowEnd: cloudString(row.windowEnd),
            clicks: row.clicks, impressions: row.impressions, ctr: cloudNumber(row.ctr), position: cloudNumber(row.position),
            incomplete: incomplete || row.incomplete }));
    };
    const pages = projectDimension('page');
    const { unobserved, deploys } = projectCloudSearchCrawls(pages, crawls, latestPages);
    return projectSearchReport(input, { daily, queries: projectDimension('query'), pages,
        unobserved, deploys, latestFinalDate }, searchDeployPages, sources, context.signal);
}

export async function reportSearch(input: ReturnType<typeof gscReportInput.parse>, context: PluginInvocationContext, db: DaemonDatabase, site: Site): Promise<SeoReport | SeoDeployComparisonReport | SeoCountryChoices> {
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
    const searchDeployPages = (window: Window) => search(['page'], window);
    const latestFinalDate = await getLatestFinalDate(db, site.id, property, signal);
    if (input.countriesOnly) return reportCountryChoices(latestFinalDate, search);
    const sources = { hasGoogle: !!site.gscProperty,
        readBing: site.bingProperty ? (startDate: string) => readMachineBingDays(db, site, signal, startDate) : undefined };
    if (input.comparisonOnly) {
        const row = input.compareDeployCrawlId === undefined ? undefined
            : await readMachineDeployCrawlHeader(db, site.id, input.compareDeployCrawlId, signal);
        const deploy = row ? projectDeployHeader(row) : undefined;
        return projectSearchImpact(deploy, latestFinalDate, searchDeployPages, sources, signal);
    }
    const readDeploys = () => collectPages<DeployRow>(last => readJsonPage(db, GSC_DEPLOYS_SQL,
        [site.id, last?.crawlId ?? null, last?.startedAt ?? null, last?.crawlId ?? null], 'started_at, id', signal));
    let dailyPromise: Promise<DailyRow[]>;
    if (filters.length) {
        dailyPromise = search(['date'], dailyWindow(start, end, latestFinalDate))
            .then(rows => rows.map(({ keys: [date], clicks, impressions, ctr, position }) => ({ date, clicks, impressions, ctr, position })));
    } else {
        dailyPromise = collectPages<DailyRow>(last => readJsonPage(db, GSC_DAILY_SQL, [site.id, property, last?.date ?? null, last?.date ?? null], 'date DESC', signal));
    }
    const window = latestFinalDate ? growthGscWindowEndingAt(latestFinalDate) : null;
    const [daily, queries, pages, unobserved, deploys] = await Promise.all([
        dailyPromise,
        readDimension(db, site.id, property, 'query', window, signal),
        readDimension(db, site.id, property, 'page', window, signal),
        collectPages<{ url: string; robotsMeta: string | null; impressions: number | null }>(last => readJsonPage(db,
            GSC_UNOBSERVED_SQL, [site.id, property, window?.windowStart ?? null, window?.windowEnd ?? null, last?.url ?? ''], 'url', signal)),
        readDeploys(),
    ]);
    return projectSearchReport(input, { daily, queries, pages, unobserved, deploys, latestFinalDate }, searchDeployPages, sources, signal);
}

async function projectSearchReport(input: ReturnType<typeof gscReportInput.parse>, data: Readonly<{
    daily: DailyRow[]; queries: DimensionRow[]; pages: DimensionRow[];
    unobserved: { url: string; robotsMeta: string | null; impressions: number | null }[];
    deploys: DeployRow[]; latestFinalDate: string | null;
}>, search: DeployPageSearch, sources: Parameters<typeof projectSearchImpact>[3], signal: AbortSignal) {
    const { daily, queries, pages, unobserved, deploys, latestFinalDate } = data;
    daily.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    queries.sort((a, b) => b.impressions - a.impressions);
    pages.sort((a, b) => b.impressions - a.impressions);
    // Compare with the observed site CTR rather than imposing a universal CTR cutoff.
    let totalClicks = 0;
    let totalImpressions = 0;
    for (const row of pages) {
        totalClicks += row.clicks;
        totalImpressions += row.impressions;
    }
    const ctr = totalImpressions ? totalClicks / totalImpressions : 0;
    const indexable = unobserved.filter(row => !noindex(row.robotsMeta));
    const opportunities = {
        strikingDistance: queries.filter(row => row.position >= 4 && row.position <= 20 && row.impressions > 0),
        lowCtr: pages.filter(row => row.impressions > 0 && row.ctr < ctr),
        zeroImpressions: indexable.filter(row => row.impressions === 0).map(row => row.url),
        notInTopRows: indexable.filter(row => row.impressions === null).map(row => row.url),
        zeroImpressionsCoverage: 'reported_top_rows' as const,
    };
    const impact = input.compareDeployCrawlId
        ? await projectSearchImpact(deploys.find(row => row.crawlId === input.compareDeployCrawlId), latestFinalDate, search, sources, signal)
        : { deployComparison: null };
    const impressionsByDate = new Map(daily.map(row => [row.date, row.impressions]));
    return { daily: daily.filter(({ date }) => (!input.startDate || date >= input.startDate) && (!input.endDate || date <= input.endDate)),
        latestFinalDate, queries, pages,
        deploys: deploys.map(deploy => ({ ...deploy, impressionsChange: deployImpressions(deploy, impressionsByDate, daily[0]?.date, latestFinalDate) })),
        opportunities, ...impact };
}

async function projectDeployComparison(deploy: DeployRow | undefined, latestFinalDate: string | null,
    search: DeployPageSearch): Promise<DeployComparison> {
    if (!deploy) throw new PluginError({ code: 'gsc_deploy_not_found' });
    const comparison = await readDeployPageComparison(deploy, latestFinalDate, search);
    if (!comparison) return { status: 'awaiting_final_data', changes: [] };
    const { before, after, beforeRows, afterRows, incomplete } = comparison;
    const afterByUrl = new Map((afterRows ?? []).map(row => [row.keys[0], row.impressions]));
    const changes = (beforeRows ?? []).flatMap<DeployChange>(row => {
        const url = row.keys[0];
        const current = afterRows === null ? 0 : afterByUrl.get(url);
        if (current === undefined) return row.impressions > 0
            ? [{ url, status: 'not_in_top_rows', beforeImpressions: row.impressions, impressionsDelta: null }] : [];
        const impressionsDelta = current - row.impressions;
        return impressionsDelta < 0 ? [{ url, impressionsDelta }] : [];
    }).sort((a, b) => (a.impressionsDelta ?? 0) - (b.impressionsDelta ?? 0));
    const zero = { clicks: 0, impressions: 0 } as const;
    return {
        status: 'comparable',
        before: beforeRows === null ? { ...before, ...zero } : before,
        after: afterRows === null ? { ...after, ...zero } : after,
        incomplete, changes,
    };
}
