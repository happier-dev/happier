import { PluginError } from '@happier-dev/plugin-sdk';
import { growthRowSchema, type GrowthRow } from '@happier-dev/plugin-sdk/protocol';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1, type DaemonDatabase, type DaemonDatabaseValue } from '@happier-dev/plugin-sdk/storage';
import type { crawlSite, Page } from './crawler.js';
import { noindex } from './robots.js';
import { collectPages, insertCrawl, insertSeoRows, jsonRow, pageJson, readJsonPage, seoRowFitsInsert, SEO_HISTORY_ORDER, type SeoHistoryTable } from './database.js';
import { canonicalTargets, evidence } from './pageEvidence.js';
import { httpUrl } from './sites.js';
export type Crawl = {
    graph_observed?: number; id: string; site_id: string; trigger: string; environment_id: string | null; deployment_id: string | null;
    receipt_revision: number | null; deployment_observed_at: number | null; commit_sha: string | null; serving_url: string; discovery: string | null;
    sitemap_status: string | null; truncated: number; state: string; failure_code: string | null; started_at: number;
    finished_at: number | null; pages_total: number; pages_2xx: number; pages_3xx: number; pages_4xx: number;
    pages_5xx: number; pages_fetch_error: number; pages_noindex: number; robots: string | null; llms: string | null;
};
export type PageRow = {
    url: string; status_code: number | null; fetch_error: string | null; redirect_url: string | null;
    title: string | null; meta_description: string | null; canonical_url: string | null; h1: string | null;
    robots_meta: string | null; in_sitemap: number; og_title: string | null; og_description: string | null;
    og_image: string | null; schema_types: string; json_ld: Page['jsonLd']; canonical_status: number | null;
    ttfb_ms: number | null; fetched_at: number; analysis?: string | null;
};

export function projectCrawl(row: Omit<Crawl, 'robots' | 'llms'>) {
    return {
        crawlId: row.id, siteId: row.site_id, trigger: row.trigger, environmentId: row.environment_id, deploymentId: row.deployment_id,
        receiptRevision: row.receipt_revision, deploymentObservedAt: row.deployment_observed_at, commitSha: row.commit_sha, servingUrl: row.serving_url,
        discovery: row.discovery, sitemapStatus: row.sitemap_status, truncated: row.truncated === 1,
        state: row.state, failureCode: row.failure_code, startedAt: row.started_at, finishedAt: row.finished_at,
        pagesTotal: row.pages_total, pages2xx: row.pages_2xx, pages3xx: row.pages_3xx, pages4xx: row.pages_4xx,
        pages5xx: row.pages_5xx, pagesFetchError: row.pages_fetch_error, pagesNoindex: row.pages_noindex,
    };
}
export function readPage(row: PageRow): Page {
    const storedAnalysis = row.analysis ? JSON.parse(row.analysis) as Page['analysis'] : undefined;
    // Older crawls could retain rejected canonical strings. Normalize them before reuse in findings.
    const canonicals = canonicalTargets(storedAnalysis?.canonicals ?? (row.canonical_url ? [row.canonical_url] : []), row.url);
    const canonicalUrl = canonicals[0] ?? null;
    return {
        ...(storedAnalysis ? { analysis: { ...storedAnalysis, canonicals } } : {}),
        url: row.url, statusCode: row.status_code, fetchError: row.fetch_error, redirectUrl: row.redirect_url,
        title: row.title, metaDescription: row.meta_description, canonicalUrl, h1: row.h1,
        robotsMeta: row.robots_meta, inSitemap: row.in_sitemap === 1, ogTitle: row.og_title, ogDescription: row.og_description,
        ogImage: row.og_image ? httpUrl(row.og_image, row.url)?.href ?? null : null, schemaTypes: JSON.parse(row.schema_types), jsonLd: row.json_ld,
        canonicalStatus: canonicalUrl === row.canonical_url ? row.canonical_status : null, ttfbMs: row.ttfb_ms, fetchedAt: row.fetched_at,
    };
}
export function projectPage({ analysis: _analysis, ...page }: Page) {
    return { ...page, title: evidence(page.title ?? undefined), metaDescription: evidence(page.metaDescription ?? undefined),
        h1: evidence(page.h1 ?? undefined), ogTitle: evidence(page.ogTitle ?? undefined),
        ogDescription: evidence(page.ogDescription ?? undefined), ogImage: evidence(page.ogImage ?? undefined),
        redirectUrl: page.redirectUrl, canonicalUrl: evidence(page.canonicalUrl ?? undefined),
        robotsMeta: evidence(page.robotsMeta ?? undefined), schemaTypes: page.schemaTypes.map(type => evidence(type) ?? '') };
}
export function pageValues(crawlId: string, page: Page) {
    return {
        crawl_id: crawlId, url: page.url, status_code: page.statusCode, fetch_error: page.fetchError,
        redirect_url: page.redirectUrl, title: page.title, meta_description: page.metaDescription, canonical_url: page.canonicalUrl,
        h1: page.h1, robots_meta: page.robotsMeta, in_sitemap: Number(page.inSitemap), og_title: page.ogTitle,
        og_description: page.ogDescription, og_image: page.ogImage, schema_types: JSON.stringify(page.schemaTypes),
        json_ld: page.jsonLd, canonical_status: page.canonicalStatus, ttfb_ms: page.ttfbMs, fetched_at: page.fetchedAt, analysis: page.analysis ? JSON.stringify(page.analysis) : null,
    };
}

type CrawlOutput = Awaited<ReturnType<typeof crawlSite>>;
export type CrawlHeader = {
    trigger: string; environmentId: string | null; deploymentId: string | null;
    receiptRevision: number | null; deploymentObservedAt: number | null; commitSha: string | null;
    servingUrl: string; startedAt: number; finishedAt: number | null;
};

export const emptyPageCounts = () => ({
    pagesTotal: 0, pages2xx: 0, pages3xx: 0, pages4xx: 0, pages5xx: 0, pagesFetchError: 0, pagesNoindex: 0,
});

export function countPage(counts: ReturnType<typeof emptyPageCounts>, page: Pick<Page, 'fetchError' | 'statusCode' | 'robotsMeta'>) {
    counts.pagesTotal++;
    if (page.fetchError) counts.pagesFetchError++;
    if (noindex(page.robotsMeta)) counts.pagesNoindex++;
    const band = Math.floor((page.statusCode ?? 0) / 100);
    if (band === 2 || band === 3 || band === 4 || band === 5) counts[`pages${band}xx`]++;
}

function crawlPageInsertTarget(values: ReturnType<typeof pageValues>) {
    return `crawl_pages (${Object.keys(values).join(', ')})`;
}

function retainedPageFits(crawlId: string, page: Page) {
    const values = pageValues(crawlId, page);
    if (!seoRowFitsInsert(crawlPageInsertTarget(values), Object.values(values))) return false;
    const { crawl_id: _crawlId, ...detail } = values;
    // A diff returns both pages in a single row. Each side must fit alongside another page of the same size.
    const value = JSON.stringify({ url: page.url, current: detail, previous: detail });
    return Buffer.byteLength(JSON.stringify({ value, more: 1 })) <= PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultBytes;
}

function retainPageEvidence(crawlId: string, page: Page): Page {
    const { analysis } = page;
    if (!analysis || (!analysis.edges?.length && !analysis.hreflang.length) || retainedPageFits(crawlId, page)) return page;

    function fittingPrefix<T>(items: readonly T[], candidate: (prefix: T[]) => Page) {
        let low = 0;
        let high = items.length - 1;
        while (low < high) {
            const mid = Math.floor((low + high + 1) / 2);
            if (retainedPageFits(crawlId, candidate(items.slice(0, mid)))) low = mid;
            else high = mid - 1;
        }
        return candidate(items.slice(0, low));
    }

    const candidateWithEdges = (edges: NonNullable<typeof analysis.edges>): Page =>
        ({ ...page, analysis: { ...analysis, edges, edgesTruncated: true } });
    const withoutEdges = analysis.edges?.length ? { ...analysis, edges: [], edgesTruncated: true as const } : analysis;
    if (analysis.edges?.length && retainedPageFits(crawlId, { ...page, analysis: withoutEdges })) {
        return fittingPrefix(analysis.edges, candidateWithEdges);
    }
    if (!analysis.hreflang.length) return { ...page, analysis: withoutEdges };
    return fittingPrefix(analysis.hreflang, hreflang =>
        ({ ...page, analysis: { ...withoutEdges, hreflang, hreflangTruncated: true } }));
}

export function createCrawlRecord(crawlId: string, header: CrawlHeader, output: CrawlOutput) {
    const { pages, links, ...facts } = output;
    const counts = emptyPageCounts();
    for (const page of pages) countPage(counts, page);
    return { crawlId, header, summary: { ...facts, ...counts, graphObserved: true }, pages: pages.map(page => retainPageEvidence(crawlId, page)), links };
}

export type CrawlRecord = ReturnType<typeof createCrawlRecord>;

export function crawlRow(crawlId: string, siteId: string, header: CrawlHeader,
    summary: ReturnType<typeof emptyPageCounts> & {
        graphObserved: boolean; state: string; failureCode: string | null; discovery: string | null;
        sitemapStatus: string | null; truncated: boolean; robots: unknown; llms: unknown;
    }): Crawl {
    return {
        id: crawlId, site_id: siteId, graph_observed: Number(summary.graphObserved), trigger: header.trigger,
        environment_id: header.environmentId, deployment_id: header.deploymentId, receipt_revision: header.receiptRevision,
        deployment_observed_at: header.deploymentObservedAt, commit_sha: header.commitSha, serving_url: header.servingUrl,
        discovery: summary.discovery, sitemap_status: summary.sitemapStatus, truncated: Number(summary.truncated),
        state: summary.state, failure_code: summary.failureCode, started_at: header.startedAt, finished_at: header.finishedAt,
        pages_total: summary.pagesTotal, pages_2xx: summary.pages2xx, pages_3xx: summary.pages3xx,
        pages_4xx: summary.pages4xx, pages_5xx: summary.pages5xx, pages_fetch_error: summary.pagesFetchError,
        pages_noindex: summary.pagesNoindex, robots: JSON.stringify(summary.robots), llms: JSON.stringify(summary.llms),
    };
}

export async function persistMachineCrawl(db: DaemonDatabase, siteId: string, record: CrawlRecord, signal: AbortSignal) {
    const { crawlId, header, summary, pages, links } = record;
    await db.transaction(async tx => {
        await insertCrawl(tx, crawlRow(crawlId, siteId, header, summary));
        const [first] = pages;
        if (first) {
            const target = crawlPageInsertTarget(pageValues(crawlId, first));
            function* rows() {
                for (const page of pages) yield Object.values(pageValues(crawlId, page));
            }
            await insertSeoRows(tx, target, rows(), signal);
        }
        function* linkRows() {
            for (const [source, targets] of links) for (const target of targets) yield [crawlId, source, target];
        }
        await insertSeoRows(tx, 'crawl_links (crawl_id, source_url, target_url)', linkRows(), signal);
    }, { signal });
}

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

function normalizeJsonValue(value: unknown): JsonValue {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (Array.isArray(value)) {
        const out = new Array<JsonValue>(value.length);
        for (let i = 0; i < value.length; i += 1) {
            const item = value[i];
            out[i] = item === undefined || typeof item === 'function' || typeof item === 'symbol'
                ? null
                : normalizeJsonValue(item);
        }
        return out;
    }
    if (typeof value === 'object') {
        if ('toJSON' in value && typeof (value as { toJSON?: unknown }).toJSON === 'function') {
            return normalizeJsonValue((value as { toJSON: () => unknown }).toJSON());
        }
        const out: { [key: string]: JsonValue } = {};
        for (const [key, entry] of Object.entries(value)) {
            if (entry === undefined || typeof entry === 'function' || typeof entry === 'symbol') continue;
            out[key] = normalizeJsonValue(entry);
        }
        return out;
    }
    return null;
}

export function cloudCrawlRows(record: CrawlRecord): GrowthRow[] {
    const { crawlId, header, summary, pages, links } = record;
    const rows: GrowthRow[] = [growthRowSchema.parse({ kind: 'crawl', id: crawlId, value: { header, summary } })];
    for (const page of pages) {
        rows.push({
            kind: 'crawlPage',
            id: JSON.stringify([crawlId, page.url]),
            value: { crawlId, page: normalizeJsonValue(page) },
        });
    }
    for (const [sourceUrl, targets] of links) for (const targetUrl of targets) {
        rows.push({ kind: 'crawlLink', id: JSON.stringify([crawlId, sourceUrl, targetUrl]), value: { crawlId, sourceUrl, targetUrl } });
    }
    return rows;
}

export function readCrawlPages(db: DaemonDatabase, siteId: string, crawlId: string, after: string,
    signal: AbortSignal, limit?: number, urls?: readonly string[]) {
    const filter = urls === undefined ? [] : [JSON.stringify(urls)];
    return readJsonPage<PageRow>(db, `
        SELECT p.url, ${pageJson('p')} AS value FROM crawl_pages p JOIN crawls c ON c.id=p.crawl_id
        WHERE c.site_id=? AND p.crawl_id=? AND p.url>?
        ${urls === undefined ? '' : 'AND p.url IN (SELECT value FROM json_each(?))'}
    `, [siteId, crawlId, after, ...filter], 'url', signal, limit);
}

type StoredLink = { source_url: string; target_url: string };

function projectAuditSnapshot(crawl: Crawl, rows: readonly PageRow[], links: readonly StoredLink[] | undefined) {
    return { crawl: projectCrawl(crawl), pages: rows.map(readPage), links,
        robots: JSON.parse(crawl.robots ?? 'null') as CrawlOutput['robots'] | null,
        llms: JSON.parse(crawl.llms ?? 'null') as CrawlOutput['llms'] | null };
}

export async function readAuditSnapshot(siteId: string, db: DaemonDatabase, signal: AbortSignal, crawlId?: string) {
    const [crawl] = await db.query<Crawl>(`SELECT * FROM crawls WHERE site_id=? AND state='succeeded'
        ${crawlId === undefined ? '' : 'AND id=?'} ORDER BY started_at DESC,id DESC LIMIT 1`,
        crawlId === undefined ? [siteId] : [siteId, crawlId], { signal });
    if (!crawl) return null;
    const rows = await collectPages<PageRow>(last => readCrawlPages(db, siteId, crawl.id, last?.url ?? '', signal));
    const links = crawl.graph_observed ? await collectPages<{ source_url: string; target_url: string }>(last =>
        readJsonPage(db, `SELECT source_url, target_url, ${jsonRow('l', ['source_url', 'target_url'])} AS value
            FROM crawl_links l WHERE crawl_id=? AND (source_url,target_url)>(?,?)`,
        [crawl.id, last?.source_url ?? '', last?.target_url ?? ''], 'source_url, target_url', signal)) : undefined;
    return projectAuditSnapshot(crawl, rows, links);
}

export type CloudHistoryReader = Pick<NonNullable<PluginAccountActionContext['services']['growthPlacement']>, 'listSiteRows'>;

export async function listCloudHistory(service: CloudHistoryReader, siteId: string, kind: GrowthRow['kind'],
    signal: AbortSignal | undefined, idPrefix?: string) {
    const rows: GrowthRow[] = [];
    const take = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows;
    let afterId: string | undefined;
    for (;;) {
        const page = await service.listSiteRows(siteId, kind, { take, afterId, idPrefix }, signal ? { signal } : undefined);
        rows.push(...page);
        if (page.length < take) return rows;
        afterId = page.at(-1)?.id;
    }
}

export function crawlMemberPrefix(...key: (number | string)[]) {
    return JSON.stringify(key).slice(0, -1) + ',';
}
export function transferPrefix(table: SeoHistoryTable, ...keys: (number | string)[]) {
    return crawlMemberPrefix(SEO_HISTORY_ORDER.indexOf(table), table, ...keys);
}

export function seoHistoryRowId(table: SeoHistoryTable, ...keys: DaemonDatabaseValue[]) {
    return JSON.stringify([SEO_HISTORY_ORDER.indexOf(table), table, ...keys]);
}

// The URL is the final JSON member of both native and transferred page IDs.
export function cloudCrawlPageUrlOrderKey(url: string) {
    return Buffer.from(JSON.stringify(url), 'utf8').toString('hex');
}

type CloudCrawlSelection = { row: Crawl; native: boolean };

function readCloudHeader(item: GrowthRow, siteId: string): CloudCrawlSelection | undefined {
    if (item.kind === 'seoHistory' && item.value.table === 'crawls') {
        const row = record(item.value.row) as Crawl;
        return row.site_id === siteId ? { row, native: false } : undefined;
    }
    const decoded = readCloudCrawlRow(item, siteId);
    return decoded?.table === 'crawls' ? { row: decoded.row, native: true } : undefined;
}

export async function readCloudCrawlHeader(service: CloudHistoryReader, siteId: string, crawlId: string, signal: AbortSignal) {
    const [native] = await service.listSiteRows(siteId, 'crawl', { ids: [crawlId] }, { signal });
    if (native) return readCloudHeader(native, siteId);
    const [imported] = await service.listSiteRows(siteId, 'seoHistory', { ids: [seoHistoryRowId('crawls', crawlId)] }, { signal });
    return imported ? readCloudHeader(imported, siteId) : undefined;
}

export async function cloudCrawlHeaders(service: CloudHistoryReader, siteId: string, signal: AbortSignal) {
    const [heads, imported] = await Promise.all([
        listCloudHistory(service, siteId, 'crawl', signal),
        listCloudHistory(service, siteId, 'seoHistory', signal, transferPrefix('crawls')),
    ]);
    const crawls = new Map<string, CloudCrawlSelection>();
    for (const item of [...imported, ...heads]) {
        const selection = readCloudHeader(item, siteId);
        if (selection) crawls.set(selection.row.id, selection);
    }
    return [...crawls.values()].sort((a, b) => b.row.started_at - a.row.started_at || Number(b.row.id > a.row.id) - Number(b.row.id < a.row.id));
}

export async function listCloudCrawls(service: CloudHistoryReader, siteId: string, signal: AbortSignal) {
    const [headers, siteRows] = await Promise.all([
        cloudCrawlHeaders(service, siteId, signal),
        listCloudHistory(service, siteId, 'site', signal),
    ]);
    // Home keeps one Search sync observation for each property.
    const syncTimes = siteRows.flatMap(({ value }) =>
        value !== null && typeof value === 'object' && 'syncedAt' in value && typeof value.syncedAt === 'number' ? [value.syncedAt] : []);
    return { items: headers.map(({ row }) => projectCrawl(row)),
        searchSyncedAt: syncTimes.length ? Math.max(...syncTimes) : null };
}

export type DeployCrawlHeader = Pick<Crawl,
    'id' | 'deployment_id' | 'started_at' | 'deployment_observed_at' | 'commit_sha' | 'finished_at'>;

export async function readMachineDeployCrawlHeader(db: DaemonDatabase, siteId: string, crawlId: string, signal: AbortSignal) {
    const [row] = await db.query<DeployCrawlHeader>(`
        SELECT id, deployment_id, started_at, deployment_observed_at, commit_sha, finished_at
        FROM crawls WHERE site_id=? AND id=? AND deployment_id IS NOT NULL
    `, [siteId, crawlId], { signal });
    return row;
}

export function previousSuccessfulCloudCrawl(
    headers: readonly CloudCrawlSelection[], crawlId: string, startedAt: number,
) {
    return headers.find(({ row }) => row.state === 'succeeded'
        && (row.started_at < startedAt || (row.started_at === startedAt && row.id < crawlId)));
}

function projectCloudCrawlPages(pageRows: readonly GrowthRow[], siteId: string, crawlId: string) {
    const pages = new Map<string, PageRow>();
    for (const item of pageRows) {
        if (item.kind === 'crawlPage' && item.value.crawlId === crawlId) {
            const decoded = readCloudCrawlRow(item, siteId);
            if (decoded?.table === 'crawl_pages') pages.set(decoded.row.url, decoded.row);
        } else if (item.kind === 'seoHistory' && item.value.table === 'crawl_pages') {
            const row = record(item.value.row);
            if (row.crawl_id === crawlId) pages.set(string(row.url), row as PageRow);
        }
    }
    return [...pages.values()];
}

function comparePageUrls(a: PageRow, b: PageRow) {
    return a.url < b.url ? -1 : Number(a.url !== b.url);
}

export async function readCloudCrawlPageRows(service: CloudHistoryReader, siteId: string,
    { row: crawl, native }: CloudCrawlSelection, signal: AbortSignal) {
    const pageRows = native ? await listCloudHistory(service, siteId, 'crawlPage', signal, crawlMemberPrefix(crawl.id))
        : await listCloudHistory(service, siteId, 'seoHistory', signal, transferPrefix('crawl_pages', crawl.id));
    return projectCloudCrawlPages(pageRows, siteId, crawl.id).sort(comparePageUrls);
}

export async function readCloudCrawlPage(service: CloudHistoryReader, siteId: string,
    { row: crawl, native }: CloudCrawlSelection, signal: AbortSignal, after: string, limit: number, urls?: readonly string[]) {
    const kind = native ? 'crawlPage' : 'seoHistory';
    const maxRows = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows;
    const take = Math.min(limit, maxRows);
    if (urls !== undefined) {
        const pending = [...new Set(urls)].filter(url => url > after).sort();
        const items: PageRow[] = [];
        for (let start = 0; start < pending.length && items.length <= take;) {
            // Reserve one lookahead match. An absent URL leaves room for the next exact key.
            const end = start + Math.min(maxRows, take + 1 - items.length);
            const ids = pending.slice(start, end).map(url =>
                native ? JSON.stringify([crawl.id, url]) : seoHistoryRowId('crawl_pages', crawl.id, url));
            const rows = await service.listSiteRows(siteId, kind, { ids }, { signal });
            items.push(...projectCloudCrawlPages(rows, siteId, crawl.id).sort(comparePageUrls));
            start = end;
        }
        return { items: items.slice(0, take), hasMore: items.length > take };
    }
    const idPrefix = native ? crawlMemberPrefix(crawl.id) : transferPrefix('crawl_pages', crawl.id);
    const afterId = after ? native ? JSON.stringify([crawl.id, after])
        : JSON.stringify([SEO_HISTORY_ORDER.indexOf('crawl_pages'), 'crawl_pages', crawl.id, after]) : undefined;
    const rows = await service.listSiteRows(siteId, kind, { take: Math.min(take + 1, maxRows), idPrefix, afterId }, { signal });
    const items = rows.slice(0, take);
    const lastId = items.at(-1)?.id;
    const hasMore = rows.length > take || (take === maxRows && rows.length === take && lastId !== undefined
        && (await service.listSiteRows(siteId, kind, { take: 1, idPrefix, afterId: lastId }, { signal })).length > 0);
    // Keep the range order so its last URL resumes at the same storage boundary.
    return { items: projectCloudCrawlPages(items, siteId, crawl.id), hasMore };
}

export async function readCloudAuditSnapshot(service: CloudHistoryReader, siteId: string, signal: AbortSignal, crawlId?: string) {
    const selection = crawlId === undefined
        ? (await cloudCrawlHeaders(service, siteId, signal)).find(({ row }) => row.state === 'succeeded')
        : await readCloudCrawlHeader(service, siteId, crawlId, signal);
    if (!selection || selection.row.state !== 'succeeded') return null;
    const { row: crawl, native } = selection;
    const links: StoredLink[] = [];
    const [rows, linkRows] = await Promise.all([
        readCloudCrawlPageRows(service, siteId, selection, signal),
        native ? listCloudHistory(service, siteId, 'crawlLink', signal, crawlMemberPrefix(crawl.id))
            : listCloudHistory(service, siteId, 'seoHistory', signal, transferPrefix('crawl_links', crawl.id)),
    ]);
    for (const item of linkRows) {
        if (item.kind === 'crawlLink' && item.value.crawlId === crawl.id) {
            const decoded = readCloudCrawlRow(item, siteId);
            if (decoded?.table === 'crawl_links') links.push(decoded.row);
        } else if (item.kind === 'seoHistory' && item.value.table === 'crawl_links') {
            const row = record(item.value.row);
            if (row.crawl_id === crawl.id) links.push({ source_url: string(row.source_url), target_url: string(row.target_url) });
        }
    }
    if (!crawl.graph_observed && rows.length === crawl.pages_total) {
        const counts = emptyPageCounts();
        for (const row of rows) countPage(counts, readPage(row));
        crawl.pages_2xx = counts.pages2xx;
        crawl.pages_3xx = counts.pages3xx;
        crawl.pages_4xx = counts.pages4xx;
        crawl.pages_5xx = counts.pages5xx;
        crawl.pages_fetch_error = counts.pagesFetchError;
        crawl.pages_noindex = counts.pagesNoindex;
    }
    return projectAuditSnapshot(crawl, rows, crawl.graph_observed || links.length ? links : undefined);
}

function record(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new PluginError({ code: 'seo_history_row_invalid' });
    }
    return value as Record<string, unknown>;
}

function string(value: unknown): string {
    if (typeof value !== 'string') throw new PluginError({ code: 'seo_history_row_invalid' });
    return value;
}

function optionalString(value: unknown): string | null {
    if (value !== null && value !== undefined && typeof value !== 'string') {
        throw new PluginError({ code: 'seo_history_row_invalid' });
    }
    return value ?? null;
}

function number(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new PluginError({ code: 'seo_history_row_invalid' });
    return value;
}

function optionalNumber(value: unknown): number | null {
    return value === null || value === undefined ? null : number(value);
}

function boolean(value: unknown): boolean {
    if (typeof value !== 'boolean') throw new PluginError({ code: 'seo_history_row_invalid' });
    return value;
}

function cloudPage(value: unknown): Page {
    const raw = record(value);
    const schemaTypes = raw.schemaTypes;
    if (!Array.isArray(schemaTypes) || !schemaTypes.every(type => typeof type === 'string')) {
        throw new PluginError({ code: 'seo_history_row_invalid' });
    }
    return {
        url: string(raw.url), statusCode: optionalNumber(raw.statusCode), fetchError: optionalString(raw.fetchError),
        redirectUrl: optionalString(raw.redirectUrl), title: optionalString(raw.title),
        metaDescription: optionalString(raw.metaDescription), canonicalUrl: optionalString(raw.canonicalUrl),
        h1: optionalString(raw.h1), robotsMeta: optionalString(raw.robotsMeta), inSitemap: boolean(raw.inSitemap),
        ogTitle: optionalString(raw.ogTitle), ogDescription: optionalString(raw.ogDescription),
        ogImage: optionalString(raw.ogImage), schemaTypes, jsonLd: string(raw.jsonLd) as Page['jsonLd'],
        canonicalStatus: optionalNumber(raw.canonicalStatus), ttfbMs: optionalNumber(raw.ttfbMs),
        fetchedAt: number(raw.fetchedAt),
        ...(raw.analysis === undefined ? {} : { analysis: raw.analysis as Page['analysis'] }),
    };
}

export function readCloudCrawlRow(item: GrowthRow, siteId: string) {
    if (item.kind === 'crawl') {
        const header = record(item.value.header);
        const summary = record(item.value.summary);
        return { table: 'crawls' as const, row: crawlRow(item.id, siteId, {
            trigger: string(header.trigger), environmentId: optionalString(header.environmentId),
            deploymentId: optionalString(header.deploymentId), receiptRevision: optionalNumber(header.receiptRevision),
            deploymentObservedAt: optionalNumber(header.deploymentObservedAt), commitSha: optionalString(header.commitSha),
            servingUrl: string(header.servingUrl), startedAt: number(header.startedAt), finishedAt: optionalNumber(header.finishedAt),
        }, {
            graphObserved: summary.graphObserved === undefined ? false : boolean(summary.graphObserved),
            discovery: optionalString(summary.discovery), sitemapStatus: optionalString(summary.sitemapStatus),
            truncated: boolean(summary.truncated), state: string(summary.state), failureCode: optionalString(summary.failureCode),
            pagesTotal: number(summary.pagesTotal), pages2xx: optionalNumber(summary.pages2xx) ?? 0,
            pages3xx: optionalNumber(summary.pages3xx) ?? 0, pages4xx: optionalNumber(summary.pages4xx) ?? 0,
            pages5xx: optionalNumber(summary.pages5xx) ?? 0, pagesFetchError: optionalNumber(summary.pagesFetchError) ?? 0,
            pagesNoindex: optionalNumber(summary.pagesNoindex) ?? 0, robots: summary.robots ?? null, llms: summary.llms ?? null,
        }) };
    }
    if (item.kind === 'crawlPage') {
        const page = cloudPage(item.value.page);
        if (item.id !== JSON.stringify([item.value.crawlId, page.url])) {
            throw new PluginError({ code: 'seo_history_row_invalid' });
        }
        return { table: 'crawl_pages' as const, row: pageValues(item.value.crawlId, page) };
    }
    if (item.kind === 'crawlLink') {
        if (item.id !== JSON.stringify([item.value.crawlId, item.value.sourceUrl, item.value.targetUrl])) {
            throw new PluginError({ code: 'seo_history_row_invalid' });
        }
        return { table: 'crawl_links' as const, row: { crawl_id: item.value.crawlId,
            source_url: item.value.sourceUrl, target_url: item.value.targetUrl } };
    }
    return null;
}

/** Older Cloud summaries contain only a total. Use detail when the imported crawl is complete. */
const ASCII_ROBOTS_SAFE_PREDICATE = 'length(CAST(robots_meta AS BLOB))=length(robots_meta) AND instr(robots_meta,char(11))=0 AND instr(robots_meta,char(12))=0';
const NORMALIZED_ASCII_ROBOTS_EXPR = "' ' || replace(replace(replace(replace(lower(robots_meta),',',' '),char(9),' '),char(10),' '),char(13),' ') || ' '";

const ASCII_ROBOTS_SAFE_PREDICATE_P = 'length(CAST(p.robots_meta AS BLOB))=length(p.robots_meta) AND instr(p.robots_meta,char(11))=0 AND instr(p.robots_meta,char(12))=0';
const NORMALIZED_ASCII_ROBOTS_EXPR_P = "' ' || replace(replace(replace(replace(lower(p.robots_meta),',',' '),char(9),' '),char(10),' '),char(13),' ') || ' '";

export async function finalizeGrowthHistoryImport(db: DaemonDatabase, siteId: string, signal: AbortSignal) {
    type LegacyCrawlAggregate = {
        id: string;
        expectedTotal: number;
        pagesTotal: number;
        pages2xx: number;
        pages3xx: number;
        pages4xx: number;
        pages5xx: number;
        pagesFetchError: number;
        pagesNoindexAscii: number;
        pagesNoindexExotic: number;
        hasLinks: number;
    };
    const crawls = await collectPages<LegacyCrawlAggregate>(last => readJsonPage(db, `
        SELECT c.id, json_object(
            'id', c.id,
            'expectedTotal', c.pages_total,
            'pagesTotal', COUNT(p.url),
            'pages2xx', COALESCE(SUM(CASE WHEN p.status_code>=200 AND p.status_code<300 THEN 1 ELSE 0 END), 0),
            'pages3xx', COALESCE(SUM(CASE WHEN p.status_code>=300 AND p.status_code<400 THEN 1 ELSE 0 END), 0),
            'pages4xx', COALESCE(SUM(CASE WHEN p.status_code>=400 AND p.status_code<500 THEN 1 ELSE 0 END), 0),
            'pages5xx', COALESCE(SUM(CASE WHEN p.status_code>=500 AND p.status_code<600 THEN 1 ELSE 0 END), 0),
            'pagesFetchError', COALESCE(SUM(CASE WHEN p.fetch_error IS NOT NULL AND p.fetch_error!='' THEN 1 ELSE 0 END), 0),
            'pagesNoindexAscii', COALESCE(SUM(CASE WHEN p.robots_meta IS NOT NULL AND ${ASCII_ROBOTS_SAFE_PREDICATE_P}
                AND (instr(${NORMALIZED_ASCII_ROBOTS_EXPR_P},' noindex ')>0 OR instr(${NORMALIZED_ASCII_ROBOTS_EXPR_P},' none ')>0)
                THEN 1 ELSE 0 END), 0),
            'pagesNoindexExotic', COALESCE(SUM(CASE WHEN p.robots_meta IS NOT NULL AND NOT (${ASCII_ROBOTS_SAFE_PREDICATE_P})
                AND (instr(lower(p.robots_meta),'noindex')>0 OR instr(lower(p.robots_meta),'none')>0)
                THEN 1 ELSE 0 END), 0),
            'hasLinks', EXISTS(SELECT 1 FROM crawl_links l WHERE l.crawl_id=c.id)
        ) AS value
        FROM crawls c
        LEFT JOIN crawl_pages p ON p.crawl_id=c.id
        WHERE c.site_id=? AND c.graph_observed=0 AND c.id>?
        GROUP BY c.id, c.pages_total
    `, [siteId, last?.id ?? ''], 'id', signal));
    for (const crawl of crawls) {
        if (Number(crawl.pagesTotal) !== Number(crawl.expectedTotal)) continue;
        let pagesNoindex = Number(crawl.pagesNoindexAscii);
        if (Number(crawl.pagesNoindexExotic) > 0) {
            let after = '';
            for (;;) {
                type ExoticRobotsRow = { url: string; robotsMeta: string | null };
                const page = await readJsonPage<ExoticRobotsRow>(db, `
                    SELECT url, json_object('url',url,'robotsMeta',robots_meta) AS value
                    FROM crawl_pages
                    WHERE crawl_id=? AND url>? AND robots_meta IS NOT NULL AND NOT (${ASCII_ROBOTS_SAFE_PREDICATE})
                        AND (instr(lower(robots_meta),'noindex')>0 OR instr(lower(robots_meta),'none')>0)
                `, [crawl.id, after], 'url', signal);
                for (const row of page.items) {
                    if (noindex(row.robotsMeta)) pagesNoindex += 1;
                }
                if (!page.hasMore) break;
                after = page.items.at(-1)!.url;
            }
        }
        await db.execute(`UPDATE crawls SET pages_2xx=?,pages_3xx=?,pages_4xx=?,pages_5xx=?,pages_fetch_error=?,pages_noindex=?,
            graph_observed=? WHERE id=? AND site_id=?`,
        [Number(crawl.pages2xx), Number(crawl.pages3xx), Number(crawl.pages4xx),
            Number(crawl.pages5xx), Number(crawl.pagesFetchError), pagesNoindex,
            Number(crawl.hasLinks) ? 1 : 0, crawl.id, siteId], { signal });
    }
}
