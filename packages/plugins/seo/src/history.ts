import { randomUUID } from 'node:crypto';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { defineProtocolArray, defineProtocolNumber, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import type { NotificationBatchResult } from '@happier-dev/plugin-sdk/notifications';
import type { DaemonDatabase } from '@happier-dev/plugin-sdk/storage';
import { crawlSite, noindex, type Page } from './crawler.js';
import { collectPages, DIFF_HEADER_SQL, DIFF_PAGE_SQL, insertCrawl, insertSeoRows, jsonRow, openSeoDatabase, pageJson, readJsonPage } from './database.js';
import { canonicalTargets, evidence } from './html.js';
import { httpUrl, integer, readSite, text, writeSiteHistory, type Site } from './sites.js';

export const crawlInput = defineProtocolObject({ siteId: text, deploymentId: text.optional(),
    receiptRevision: integer.optional(), deploymentObservedAt: integer.optional(), trigger: text.optional() }, { policy: 'closed' });
export const crawlSelection = defineProtocolObject({ siteId: text, crawlId: text, after: text.optional() }, { policy: 'closed' });
export const pagesInput = defineProtocolObject({ siteId: text, crawlId: text, after: text.optional(),
    limit: defineProtocolNumber({ integer: true, minimum: 1 }).optional() }, { policy: 'closed' });
export const redirectSuggestionInput = defineProtocolObject({ siteId: text, urls: defineProtocolArray(text) }, { policy: 'closed' });
export const CRITICAL_NOTIFICATION = 'critical-regression';

type Crawl = {
    graph_observed?: number; id: string; site_id: string; trigger: string; environment_id: string | null; deployment_id: string | null;
    receipt_revision: number | null; deployment_observed_at: number | null; commit_sha: string | null; serving_url: string; discovery: string | null;
    sitemap_status: string | null; truncated: number; state: string; failure_code: string | null; started_at: number;
    finished_at: number | null; pages_total: number; pages_2xx: number; pages_3xx: number; pages_4xx: number;
    pages_5xx: number; pages_fetch_error: number; pages_noindex: number; robots: string | null; llms: string | null;
};
type PageRow = {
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
function projectPage({ analysis: _analysis, ...page }: Page) {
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

type CrawlNotification = ({ status: 'attempted' } & NotificationBatchResult) | { status: 'failed'; code: string };
type CrawlResult = {
    crawlId: string; state: Awaited<ReturnType<typeof crawlSite>>['state']; failureCode: string | null;
    pagesTotal: number; commitSha: string | null; notification: CrawlNotification | null;
};

export async function runCrawl(
    input: ReturnType<typeof crawlInput.parse>, context: PluginInvocationContext, publish: (siteId: string) => void,
): Promise<CrawlResult> {
    const { value: site } = await readSite(input.siteId, context, true);
    const db = await openSeoDatabase(context);
    const crawlId = randomUUID();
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
            const source = receipt.investigation?.source;
            if (source?.kind === 'repository') commitSha = source.sha;
        }
    }
    const result = await crawlSite(site, undefined, signal, context.operation
        && (current => context.operation?.update({ phase: 'crawling', current })));
    const bands = [0, 0, 0, 0, 0, 0];
    let fetchErrors = 0;
    let noindexCount = 0;
    for (const page of result.pages) {
        if (page.fetchError) fetchErrors++;
        if (page.statusCode && page.statusCode >= 200 && page.statusCode < 600) bands[Math.floor(page.statusCode / 100)]++;
        if (noindex(page.robotsMeta)) noindexCount++;
    }
    await writeSiteHistory(site.id, context, () => db.transaction(async tx => {
        await insertCrawl(tx, {
            id: crawlId, site_id: site.id, graph_observed: 1, trigger: input.deploymentId ? 'deploy' : input.trigger === 'schedule' ? 'schedule' : 'manual',
            environment_id: site.environmentId, deployment_id: input.deploymentId ?? null, receipt_revision: input.receiptRevision ?? null,
            deployment_observed_at: deploymentObservedAt, commit_sha: commitSha, serving_url: site.baseUrl, discovery: result.discovery, sitemap_status: result.sitemapStatus,
            truncated: Number(result.truncated), state: result.state, failure_code: result.failureCode,
            started_at: startedAt, finished_at: Date.now(), pages_total: result.pages.length, pages_2xx: bands[2], pages_3xx: bands[3],
            pages_4xx: bands[4], pages_5xx: bands[5], pages_fetch_error: fetchErrors, pages_noindex: noindexCount,
            robots: JSON.stringify(result.robots), llms: JSON.stringify(result.llms),
        });
        const [first] = result.pages;
        if (first) {
            const columns = Object.keys(pageValues(crawlId, first)).join(', ');
            function* rows() {
                for (const page of result.pages) yield Object.values(pageValues(crawlId, page));
            }
            await insertSeoRows(tx, `crawl_pages (${columns})`, rows(), signal);
        }
        function* edges() {
            for (const [source, targets] of result.links) for (const target of targets) yield [crawlId, source, target];
        }
        await insertSeoRows(tx, 'crawl_links (crawl_id, source_url, target_url)', edges(), signal);
    }, { signal }));
    publish(site.id);
    const notification = input.deploymentId && result.state === 'succeeded'
        ? await notifyCriticalRegression(site.id, crawlId, input.deploymentId, db, context) : null;
    return { crawlId, state: result.state, failureCode: result.failureCode, pagesTotal: result.pages.length, commitSha, notification };
}

const crawlFields = ['id', 'site_id', 'trigger', 'environment_id', 'deployment_id', 'receipt_revision', 'deployment_observed_at', 'commit_sha', 'serving_url',
    'discovery', 'sitemap_status', 'truncated', 'state', 'failure_code', 'started_at', 'finished_at', 'pages_total', 'pages_2xx',
    'pages_3xx', 'pages_4xx', 'pages_5xx', 'pages_fetch_error', 'pages_noindex'];

export async function listCrawls(site: Site, db: DaemonDatabase, signal: AbortSignal) {
    const rows = await collectPages<Omit<Crawl, 'robots' | 'llms'>>(last => readJsonPage(db, `
        SELECT c.started_at, c.id, ${jsonRow('c', crawlFields)} AS value FROM crawls c
        WHERE c.site_id=? AND (? IS NULL OR (c.started_at,c.id)<(?,?))
    `, [site.id, last?.id ?? null, last?.started_at ?? null, last?.id ?? null], 'started_at DESC, id DESC', signal));
    const [search] = await db.query<{ synced_at: number | null }>(`SELECT max(synced_at) AS synced_at FROM (
        SELECT max(synced_at) AS synced_at FROM search_daily WHERE site_id=?
        UNION ALL SELECT max(synced_at) FROM search_dimensions WHERE site_id=?
    )`, [site.id, site.id], { signal });
    return { items: rows.map(projectCrawl), searchSyncedAt: search.synced_at };
}

export async function listPages(input: ReturnType<typeof pagesInput.parse>, db: DaemonDatabase, signal: AbortSignal) {
    const page = await readCrawlPages(db, input.siteId, input.crawlId, input.after ?? '', signal, input.limit);
    return { items: page.items.map(row => projectPage(readPage(row))), nextCursor: page.hasMore ? page.items.at(-1)!.url : null };
}

export type Severity = 'Critical' | 'Warning' | 'Info';
type Change = { code: string; severity: Severity; ttfbDeltaMs?: number };
const successful = (page: Page) => page.statusCode !== null && page.statusCode >= 200 && page.statusCode < 300;
export function classifyPageChange(prev: Page | null, cur: Page | null): Change[] {
    if (!prev) return cur ? [{ code: 'page_added', severity: 'Info' }] : [];
    if (!cur) return [{ code: 'page_missing', severity: 'Critical' }];
    if (cur.fetchError === 'inconclusive') return [];
    const changes: Change[] = [];
    if (successful(prev) && (cur.fetchError || (cur.statusCode ?? 0) >= 400)) changes.push({ code: 'became_error', severity: 'Critical' });
    if (successful(prev) && cur.redirectUrl) changes.push({ code: 'became_redirect', severity: 'Critical' });
    if (!noindex(prev.robotsMeta) && noindex(cur.robotsMeta)) changes.push({ code: 'became_noindex', severity: 'Critical' });
    if (cur.canonicalUrl && cur.canonicalUrl !== cur.url && cur.canonicalUrl !== prev.canonicalUrl) changes.push({ code: 'canonical_moved_away', severity: 'Critical' });
    if (prev.inSitemap && !cur.inSitemap) changes.push({ code: 'dropped_from_sitemap', severity: 'Critical' });
    if (successful(cur)) {
        if (prev.title && !cur.title) changes.push({ code: 'title_removed', severity: 'Warning' });
        else if (prev.title && cur.title && prev.title !== cur.title) changes.push({ code: 'title_changed', severity: 'Warning' });
        if (prev.metaDescription && !cur.metaDescription) changes.push({ code: 'meta_description_removed', severity: 'Warning' });
        else if (prev.metaDescription && cur.metaDescription && prev.metaDescription !== cur.metaDescription) {
            changes.push({ code: 'meta_description_changed', severity: 'Warning' });
        }
        if (prev.h1 && !cur.h1) changes.push({ code: 'h1_removed', severity: 'Warning' });
        else if (prev.h1 && cur.h1 && prev.h1 !== cur.h1) changes.push({ code: 'h1_changed', severity: 'Warning' });
    }
    if (prev.ttfbMs !== null && cur.ttfbMs !== null && prev.ttfbMs !== cur.ttfbMs) {
        changes.push({ code: 'ttfb_changed', severity: 'Info', ttfbDeltaMs: cur.ttfbMs - prev.ttfbMs });
    }
    return changes;
}
function readCrawlPages(db: DaemonDatabase, siteId: string, crawlId: string, after: string, signal: AbortSignal, limit?: number) {
    return readJsonPage<PageRow>(db, `
        SELECT p.url, ${pageJson('p')} AS value FROM crawl_pages p JOIN crawls c ON c.id=p.crawl_id
        WHERE c.site_id=? AND p.crawl_id=? AND p.url>?
    `, [siteId, crawlId, after], 'url', signal, limit);
}

type DiffHeader = {
    currentState: string; previousId: string | null; truncated: number; previousTruncated: number | null;
    currentSitemap: string | null; previousSitemap: string | null; currentDiscovery: string | null;
    currentPruned: number; previousPruned: number | null;
};

async function readDiffHeader(siteId: string, crawlId: string, db: DaemonDatabase, signal: AbortSignal) {
    const [header] = await db.query<DiffHeader>(DIFF_HEADER_SQL, [siteId, crawlId], { signal });
    if (!header) throw new PluginError({ code: 'seo_crawl_not_found' });
    return header;
}

type DiffRow = { url: string; current: PageRow | null; previous: PageRow | null };

async function readDiffPage(crawlId: string, header: DiffHeader, db: DaemonDatabase, signal: AbortSignal, after: string) {
    const { currentState, previousId, truncated, currentSitemap, previousSitemap, currentPruned, previousPruned } = header;
    const counts = { critical: 0, warning: 0, info: 0 };
    const changes: (Change & { url: string; previous: ReturnType<typeof projectPage> | null; current: ReturnType<typeof projectPage> | null })[] = [];
    if (currentState !== 'succeeded' || !previousId || currentPruned || previousPruned) return { counts, changes, nextCursor: null };
    const page = await readJsonPage<DiffRow>(db, DIFF_PAGE_SQL, [previousId, crawlId, after, crawlId, previousId, after], 'url', signal);
    const incompleteSitemap = previousSitemap === 'present' && currentSitemap !== 'present';
    for (const row of page.items) {
        const cur = row.current ? readPage(row.current) : null;
        const prev = row.previous ? readPage(row.previous) : null;
        for (const change of classifyPageChange(prev, cur)) {
            const downgraded = (change.code === 'page_missing' && (truncated || incompleteSitemap))
                || (change.code === 'dropped_from_sitemap' && incompleteSitemap);
            const severity = downgraded ? 'Info' : change.severity;
            counts[severity === 'Critical' ? 'critical' : severity === 'Warning' ? 'warning' : 'info']++;
            changes.push({ ...change, severity, url: row.url,
                previous: prev ? projectPage(prev) : null, current: cur ? projectPage(cur) : null });
        }
    }
    return { counts, changes, nextCursor: page.hasMore ? page.items.at(-1)!.url : null };
}

export async function diffCrawl(siteId: string, crawlId: string, db: DaemonDatabase, signal: AbortSignal, after = '') {
    const header = await readDiffHeader(siteId, crawlId, db, signal);
    const { previousId, truncated, previousTruncated, currentSitemap, previousSitemap, currentDiscovery, currentPruned, previousPruned } = header;
    const banners = [
        ...(!previousId ? ['first_crawl'] : []),
        ...(previousSitemap === 'present' && currentDiscovery === 'links' && currentSitemap === 'absent' ? ['sitemap_disappeared'] : []),
        ...(truncated || previousTruncated ? ['truncated'] : []),
        ...(currentPruned || previousPruned ? ['detail_pruned'] : []),
    ];
    return { crawlId, previousCrawlId: previousId, banners, ...await readDiffPage(crawlId, header, db, signal, after) };
}

async function notifyCriticalRegression(
    siteId: string, crawlId: string, deploymentId: string, db: DaemonDatabase, context: PluginInvocationContext,
): Promise<CrawlNotification | null> {
    const { signal } = context;
    try {
        const header = await readDiffHeader(siteId, crawlId, db, signal);
        let cursor: string | null = '';
        do {
            const page = await readDiffPage(crawlId, header, db, signal, cursor);
            if (page.counts.critical > 0) {
                return { status: 'attempted' as const, ...await context.services.notifications.send({
                    clientRequestId: `seo-regression:${crawlId}`,
                    categoryId: CRITICAL_NOTIFICATION,
                    itemId: crawlId,
                    type: 'update',
                    title: 'Critical search regressions',
                    body: 'The deployment crawl found critical search regressions. Open the crawl diff to inspect them.',
                    data: { siteId, crawlId, deploymentId },
                }, { signal }) };
            }
            cursor = page.nextCursor;
        } while (cursor !== null);
        return null;
    } catch (error) {
        return { status: 'failed' as const, code: error instanceof PluginError ? error.code : 'seo_regression_notification_failed' };
    }
}

export async function readLabDeploy(site: Site, deployId: string | undefined, db: DaemonDatabase, signal: AbortSignal) {
    const [row] = await db.query<{ deployId: string; commitSha: string | null }>(`
        SELECT deployment_id AS deployId,commit_sha AS commitSha FROM crawls
        WHERE site_id=? AND environment_id IS ? AND deployment_id IS NOT NULL AND (? IS NULL OR deployment_id=?)
        ORDER BY COALESCE(deployment_observed_at, started_at) DESC,started_at DESC,id DESC LIMIT 1
    `, [site.id, site.environmentId, deployId ?? null, deployId ?? null], { signal });
    return { deployId: deployId ?? row?.deployId ?? null, commitSha: row?.commitSha ?? null };
}

export async function getDeployCrawl(siteId: string, deployId: string, revision: number | undefined, db: DaemonDatabase, signal: AbortSignal) {
    // Both ends of every hop must have been visited in this crawl. The crawler
    // owns which homepage redirects are followed, including on retained crawls.
    const [row] = await db.query<{ id: string; baseUrl: string; servingUrl: string }>(`
        WITH RECURSIVE deployment AS (
            SELECT id,serving_url FROM crawls WHERE site_id=? AND deployment_id=? AND state='succeeded'
                AND (? IS NULL OR receipt_revision=?) ORDER BY started_at,id LIMIT 1
        ), homepage(url) AS (
            SELECT serving_url FROM deployment
            UNION
            SELECT target.url FROM homepage JOIN deployment
                JOIN crawl_pages page ON page.crawl_id=deployment.id AND page.url=homepage.url
                JOIN crawl_pages target ON target.crawl_id=deployment.id AND target.url=page.redirect_url
        )
        SELECT id,serving_url AS baseUrl,COALESCE((
            SELECT page.url FROM homepage
                JOIN crawl_pages page ON page.crawl_id=deployment.id AND page.url=homepage.url
                WHERE page.redirect_url IS NULL LIMIT 1
        ), serving_url) AS servingUrl FROM deployment
    `, [siteId, deployId, revision ?? null, revision ?? null], { signal });
    return row;
}

export async function readDeployChanges(siteId: string, crawlId: string, db: DaemonDatabase, signal: AbortSignal) {
    const header = await readDiffHeader(siteId, crawlId, db, signal);
    const previousId = header.previousId;
    if (!previousId || header.currentState !== 'succeeded' || header.currentPruned || header.previousPruned) return { previousId, urls: [] };
    const rows = await collectPages<DiffRow>(last => readJsonPage(db, DIFF_PAGE_SQL,
        [previousId, crawlId, last?.url ?? '', crawlId, previousId, last?.url ?? ''], 'url', signal));
    const canonical = (page: Page) => successful(page) && !noindex(page.robotsMeta) && (!page.canonicalUrl || page.canonicalUrl === page.url);
    const complete = !header.truncated && !header.previousTruncated
        && header.currentSitemap === 'present' && header.previousSitemap === 'present'
        && !rows.some(({ current, previous }) => current?.fetch_error || previous?.fetch_error);
    const urls = rows.flatMap(row => {
        const before = row.previous && readPage(row.previous);
        const after = row.current && readPage(row.current);
        if (after && canonical(after)) {
            if (!before) return complete ? [row.url] : [];
            if (!canonical(before)) return before.statusCode === 404 || before.statusCode === 410 || successful(before) ? [row.url] : [];
            if (before.analysis?.contentDigest !== after.analysis?.contentDigest && before.analysis && after.analysis) return [row.url];
            if (classifyPageChange(before, after).some(({ code }) => code === 'title_changed' || code === 'h1_changed'
                || code === 'meta_description_changed' || code === 'title_removed' || code === 'h1_removed' || code === 'meta_description_removed')) return [row.url];
        }
        if (before && canonical(before) && after && (after.statusCode === 404 || after.statusCode === 410 || after.redirectUrl || successful(after) && !canonical(after))) return [row.url];
        return [];
    });
    return { previousId, urls };
}

export async function suggestRedirects(input: ReturnType<typeof redirectSuggestionInput.parse>, context: PluginInvocationContext) {
    const { value: site } = await readSite(input.siteId, context, true);
    const db = await openSeoDatabase(context);
    const { signal } = context;
    const [crawl] = await db.query<{ id: string }>(
        "SELECT id FROM crawls WHERE site_id=? AND state='succeeded' ORDER BY started_at DESC,id DESC LIMIT 1", [site.id], { signal });
    const pages = crawl ? await collectPages<PageRow>(last => readCrawlPages(db, site.id, crawl.id, last?.url ?? '', signal)) : [];
    const siteOrigin = new URL(site.baseUrl).origin;
    const byUrl = new Map(pages.map(page => [page.url, page]));
    const uniqueSlug = new Map<string, string | null>();
    const slug = (url: URL) => url.pathname.split('/').filter(Boolean).at(-1);
    for (const row of pages) {
        const url = new URL(row.url);
        if (url.origin !== siteOrigin || row.status_code === null || row.status_code < 200 || row.status_code >= 300
            || noindex(row.robots_meta) || row.canonical_url && row.canonical_url !== row.url) continue;
        const key = slug(url);
        if (key) uniqueSlug.set(key, uniqueSlug.has(key) ? null : row.url);
    }
    return { suggestions: input.urls.map(source => {
        const url = httpUrl(source);
        const row = url && byUrl.get(url.href);
        const key = url?.origin === siteOrigin && slug(url);
        if (!key || row && row.status_code !== 404 && row.status_code !== 410) return { source, destination: null };
        return { source, destination: uniqueSlug.get(key) ?? null };
    }) };
}

export async function readAuditSnapshot(siteId: string, db: DaemonDatabase, signal: AbortSignal) {
    const [crawl] = await db.query<Crawl>(`SELECT * FROM crawls WHERE site_id=? AND state='succeeded'
        ORDER BY started_at DESC,id DESC LIMIT 1`, [siteId], { signal });
    if (!crawl) return null;
    const rows = await collectPages<PageRow>(last => readCrawlPages(db, siteId, crawl.id, last?.url ?? '', signal));
    const links = crawl.graph_observed ? await collectPages<{ source_url: string; target_url: string }>(last =>
        readJsonPage(db, `SELECT source_url, target_url, ${jsonRow('l', ['source_url', 'target_url'])} AS value
            FROM crawl_links l WHERE crawl_id=? AND (source_url,target_url)>(?,?)`,
        [crawl.id, last?.source_url ?? '', last?.target_url ?? ''], 'source_url, target_url', signal)) : undefined;
    return { crawl: projectCrawl(crawl), pages: rows.map(readPage), links,
        robots: JSON.parse(crawl.robots ?? 'null') as Awaited<ReturnType<typeof crawlSite>>['robots'] | null,
        llms: JSON.parse(crawl.llms ?? 'null') as Awaited<ReturnType<typeof crawlSite>>['llms'] | null };
}
