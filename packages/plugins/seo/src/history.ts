import { SEO_PAGE_CHANGES, type SeoSeverity } from './checkRegistry.js';
import { randomUUID } from 'node:crypto';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { defineProtocolArray, defineProtocolNumber, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import type { NotificationBatchResult } from '@happier-dev/plugin-sdk/notifications';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1, type DaemonDatabase } from '@happier-dev/plugin-sdk/storage';
import { crawlSite, noindex, type Page } from './crawler.js';
import { createMachineCrawlLookup } from './crawlTransport.js';
import { collectPages, DIFF_HEADER_SQL, DIFF_PAGE_SQL, jsonRow, openSeoDatabase, readJsonPage } from './database.js';
import {
    cloudCrawlHeaders, createCrawlRecord, persistMachineCrawl, projectCrawl, projectPage,
    crawlMemberPrefix, previousSuccessfulCloudCrawl, readCloudCrawlPage, readCloudCrawlPageRows, readCrawlPages,
    readPage, transferPrefix, type CloudHistoryReader, type Crawl, type CrawlRecord, type PageRow,
} from './crawlRepository.js';
import { httpUrl, integer, readHistoryPlacement, readSite, text, writeSiteHistory, type Site } from './sites.js';

export const crawlInput = defineProtocolObject({ siteId: text, deploymentId: text.optional(),
    receiptRevision: integer.optional(), deploymentObservedAt: integer.optional(), trigger: text.optional() }, { policy: 'closed' });
export const crawlSelection = defineProtocolObject({ siteId: text, crawlId: text, after: text.optional() }, { policy: 'closed' });
export const pagesInput = defineProtocolObject({ siteId: text, crawlId: text, after: text.optional(),
    limit: defineProtocolNumber({ integer: true, minimum: 1 }).optional() }, { policy: 'closed' });
export const redirectSuggestionInput = defineProtocolObject({ siteId: text, urls: defineProtocolArray(text) }, { policy: 'closed' });
export const CRITICAL_NOTIFICATION = 'critical-regression';

type CrawlNotification = ({ status: 'attempted' } & NotificationBatchResult) | { status: 'failed'; code: string };
type CrawlResult = {
    crawlId: string; state: Awaited<ReturnType<typeof crawlSite>>['state']; failureCode: string | null;
    pagesTotal: number; commitSha: string | null; notification: CrawlNotification | null;
    usageSettlementError?: 'usage_settlement_failed';
};

export async function runCrawl(
    input: ReturnType<typeof crawlInput.parse>, context: PluginInvocationContext, publish: (siteId: string) => void,
): Promise<CrawlResult> {
    const { value: site } = await readSite(input.siteId, context);
    const { service, placement } = await readHistoryPlacement(site.id, context);
    if (placement?.placement.kind === 'moving') throw new PluginError({ code: 'placement_conflict' });
    if (placement?.placement.kind === 'cloud') {
        if (input.deploymentId || !service.runSeoCrawl) throw new PluginError({ code: 'seo_cloud_crawl_unavailable' });
        const result = await service.runSeoCrawl(site.id, {
            baseUrl: site.baseUrl, maxPages: site.sitemapPageLimit ?? site.noSitemapPageLimit, displayName: site.displayName,
        }, { idempotencyKey: context.invocationId ?? randomUUID(), signal: context.signal });
        if (!result.ok) throw new PluginError({ code: result.error });
        const { ok: _ok, ...crawl } = result;
        publish(site.id);
        return { ...crawl, commitSha: null, notification: null };
    }
    if (context.chosenMachine?.machineId !== site.homeMachineId) {
        throw new PluginError({ code: 'seo_history_machine_unavailable', details: { homeMachineId: site.homeMachineId } });
    }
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
    const header = {
        trigger: input.deploymentId ? 'deploy' : input.trigger === 'schedule' ? 'schedule' : 'manual',
        environmentId: site.environmentId, deploymentId: input.deploymentId ?? null,
        receiptRevision: input.receiptRevision ?? null, deploymentObservedAt, commitSha,
        servingUrl: site.baseUrl, startedAt, finishedAt: null,
    };
    context.operation?.update({ phase: 'crawling', label: 'Crawling site' });
    const result = await crawlSite(site, undefined, signal, undefined, { lookup: createMachineCrawlLookup() });
    await writeSiteHistory(site.id, context, () => persistMachineCrawl(db, site.id,
        createCrawlRecord(crawlId, { ...header, finishedAt: Date.now() }, result), signal));
    publish(site.id);
    const notification = header.deploymentId && result.state === 'succeeded'
        ? await notifyCriticalRegression(site.id, crawlId, header.deploymentId, db, context) : null;
    return { crawlId, state: result.state, failureCode: result.failureCode, pagesTotal: result.pages.length,
        commitSha: header.commitSha, notification };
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

function cloudResultPage<T extends { url: string }>(rows: readonly T[], after: string, limit?: number) {
    const maxRows = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows;
    const size = Math.min(limit ?? maxRows, maxRows);
    const start = rows.findIndex(row => row.url > after);
    return start < 0 ? { items: [], hasMore: false }
        : { items: rows.slice(start, start + size), hasMore: rows.length > start + size };
}

export async function listCloudPages(input: ReturnType<typeof pagesInput.parse>, service: CloudHistoryReader, signal: AbortSignal) {
    const headers = await cloudCrawlHeaders(service, input.siteId, signal);
    const crawl = headers.find(({ row }) => row.id === input.crawlId);
    const page = crawl ? await readCloudCrawlPage(service, input.siteId, crawl, signal,
        input.after ?? '', input.limit ?? PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows)
        : { items: [], hasMore: false };
    return { items: page.items.map(row => projectPage(readPage(row))), nextCursor: page.hasMore ? page.items.at(-1)!.url : null };
}

export type Severity = SeoSeverity;
type Change = { code: keyof typeof SEO_PAGE_CHANGES; severity: Severity; ttfbDeltaMs?: number };
const successful = (page: Page) => page.statusCode !== null && page.statusCode >= 200 && page.statusCode < 300;
export function classifyPageChange(prev: Page | null, cur: Page | null): Change[] {
    if (!prev) return cur ? [{ code: 'page_added', severity: SEO_PAGE_CHANGES.page_added.severity }] : [];
    if (!cur) return [{ code: 'page_missing', severity: SEO_PAGE_CHANGES.page_missing.severity }];
    if (cur.fetchError === 'inconclusive') return [];
    const changes: Change[] = [];
    if (successful(prev) && (cur.fetchError || (cur.statusCode ?? 0) >= 400)) changes.push({ code: 'became_error', severity: SEO_PAGE_CHANGES.became_error.severity });
    if (successful(prev) && cur.redirectUrl) changes.push({ code: 'became_redirect', severity: SEO_PAGE_CHANGES.became_redirect.severity });
    if (!noindex(prev.robotsMeta) && noindex(cur.robotsMeta)) changes.push({ code: 'became_noindex', severity: SEO_PAGE_CHANGES.became_noindex.severity });
    if (cur.canonicalUrl && cur.canonicalUrl !== cur.url && cur.canonicalUrl !== prev.canonicalUrl) changes.push({ code: 'canonical_moved_away', severity: SEO_PAGE_CHANGES.canonical_moved_away.severity });
    if (prev.inSitemap && !cur.inSitemap) changes.push({ code: 'dropped_from_sitemap', severity: SEO_PAGE_CHANGES.dropped_from_sitemap.severity });
    if (successful(cur)) {
        if (prev.title && !cur.title) changes.push({ code: 'title_removed', severity: SEO_PAGE_CHANGES.title_removed.severity });
        else if (prev.title && cur.title && prev.title !== cur.title) changes.push({ code: 'title_changed', severity: SEO_PAGE_CHANGES.title_changed.severity });
        if (prev.metaDescription && !cur.metaDescription) changes.push({ code: 'meta_description_removed', severity: SEO_PAGE_CHANGES.meta_description_removed.severity });
        else if (prev.metaDescription && cur.metaDescription && prev.metaDescription !== cur.metaDescription) {
            changes.push({ code: 'meta_description_changed', severity: SEO_PAGE_CHANGES.meta_description_changed.severity });
        }
        if (prev.h1 && !cur.h1) changes.push({ code: 'h1_removed', severity: SEO_PAGE_CHANGES.h1_removed.severity });
        else if (prev.h1 && cur.h1 && prev.h1 !== cur.h1) changes.push({ code: 'h1_changed', severity: SEO_PAGE_CHANGES.h1_changed.severity });
    }
    if (prev.ttfbMs !== null && cur.ttfbMs !== null && prev.ttfbMs !== cur.ttfbMs) {
        changes.push({ code: 'ttfb_changed', severity: SEO_PAGE_CHANGES.ttfb_changed.severity, ttfbDeltaMs: cur.ttfbMs - prev.ttfbMs });
    }
    return changes;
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

const canCompare = (header: DiffHeader) => header.currentState === 'succeeded' && Boolean(header.previousId)
    && !header.currentPruned && !header.previousPruned;

function diffChanges(
    header: Pick<DiffHeader, 'truncated' | 'currentSitemap' | 'previousSitemap'>,
    previous: Page | null, current: Page | null,
) {
    const incompleteSitemap = header.previousSitemap === 'present' && header.currentSitemap !== 'present';
    return classifyPageChange(previous, current).map((change): Change => {
        const downgraded = (change.code === 'page_missing' && (header.truncated || incompleteSitemap))
            || (change.code === 'dropped_from_sitemap' && incompleteSitemap);
        return downgraded ? { ...change, severity: 'Info' } : change;
    });
}

function projectDiffPage(header: DiffHeader, page: { items: DiffRow[]; hasMore: boolean }) {
    const counts = { critical: 0, warning: 0, info: 0 };
    const changes: (Change & { url: string; previous: ReturnType<typeof projectPage> | null; current: ReturnType<typeof projectPage> | null })[] = [];
    for (const row of page.items) {
        const cur = row.current ? readPage(row.current) : null;
        const prev = row.previous ? readPage(row.previous) : null;
        for (const change of diffChanges(header, prev, cur)) {
            counts[change.severity === 'Critical' ? 'critical' : change.severity === 'Warning' ? 'warning' : 'info']++;
            changes.push({ ...change, url: row.url,
                previous: prev ? projectPage(prev) : null, current: cur ? projectPage(cur) : null });
        }
    }
    return { counts, changes, nextCursor: page.hasMore ? page.items.at(-1)!.url : null };
}

async function readDiffPage(crawlId: string, header: DiffHeader, db: DaemonDatabase, signal: AbortSignal, after: string) {
    const { previousId } = header;
    const page = canCompare(header)
        ? await readJsonPage<DiffRow>(db, DIFF_PAGE_SQL, [previousId, crawlId, after, crawlId, previousId, after], 'url', signal)
        : { items: [], hasMore: false };
    return projectDiffPage(header, page);
}

function projectDiffHeader(crawlId: string, header: DiffHeader) {
    const { previousId, truncated, previousTruncated, currentSitemap, previousSitemap, currentDiscovery, currentPruned, previousPruned } = header;
    const banners = [
        ...(!previousId ? ['first_crawl'] : []),
        ...(previousSitemap === 'present' && currentDiscovery === 'links' && currentSitemap === 'absent' ? ['sitemap_disappeared'] : []),
        ...(truncated || previousTruncated ? ['truncated'] : []),
        ...(currentPruned || previousPruned ? ['detail_pruned'] : []),
    ];
    return { crawlId, previousCrawlId: previousId, banners };
}

export async function diffCrawl(siteId: string, crawlId: string, db: DaemonDatabase, signal: AbortSignal, after = '') {
    const header = await readDiffHeader(siteId, crawlId, db, signal);
    return { ...projectDiffHeader(crawlId, header), ...await readDiffPage(crawlId, header, db, signal, after) };
}

export async function diffCloudCrawl(siteId: string, crawlId: string,
    service: CloudHistoryReader & Pick<NonNullable<PluginAccountActionContext['services']['growthPlacement']>, 'countSiteRows'>,
    signal: AbortSignal, after = '') {
    const crawls = await cloudCrawlHeaders(service, siteId, signal);
    const selection = crawls.find(({ row }) => row.id === crawlId);
    if (!selection) throw new PluginError({ code: 'seo_crawl_not_found' });
    const previous = previousSuccessfulCloudCrawl(crawls, crawlId, selection.row.started_at);
    const [currentPage, previousPage, currentCount, previousCount] = await Promise.all([
        readCloudCrawlPage(service, siteId, selection, signal, after,
            PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows),
        previous ? readCloudCrawlPage(service, siteId, previous, signal, after,
            PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows) : { items: [], hasMore: false },
        service.countSiteRows(siteId, selection.native ? 'crawlPage' : 'seoHistory',
            selection.native ? crawlMemberPrefix(selection.row.id) : transferPrefix('crawl_pages', selection.row.id), { signal }),
        previous ? service.countSiteRows(siteId, previous.native ? 'crawlPage' : 'seoHistory',
            previous.native ? crawlMemberPrefix(previous.row.id) : transferPrefix('crawl_pages', previous.row.id), { signal }) : 0,
    ]);
    const current = selection.row;
    const header: DiffHeader = { currentState: current.state, previousId: previous?.row.id ?? null,
        truncated: current.truncated, previousTruncated: previous?.row.truncated ?? null,
        currentSitemap: current.sitemap_status, previousSitemap: previous?.row.sitemap_status ?? null,
        currentDiscovery: current.discovery, currentPruned: Number(currentCount < current.pages_total),
        previousPruned: previous ? Number(previousCount < previous.row.pages_total) : null };
    const rows = new Map<string, DiffRow>();
    if (canCompare(header)) {
        for (const current of currentPage.items) rows.set(current.url, { url: current.url, current, previous: null });
        for (const previous of previousPage.items) {
            const row = rows.get(previous.url);
            if (row) row.previous = previous;
            else rows.set(previous.url, { url: previous.url, current: null, previous });
        }
    }
    const ordered = [...rows.keys()].sort().map(url => rows.get(url)!);
    const page = cloudResultPage(ordered, '');
    return { ...projectDiffHeader(crawlId, header), ...projectDiffPage(header, canCompare(header)
        ? { ...page, hasMore: page.hasMore || currentPage.hasMore || previousPage.hasMore }
        : { items: [], hasMore: false }) };
}

function criticalRegressionNotice(crawlId: string) {
    return {
        itemId: crawlId,
        type: 'update' as const,
        title: 'Critical search regressions',
        body: 'The deployment crawl found critical search regressions. Open the crawl diff to inspect them.',
    };
}

type HostedDeployCrawl = Pick<CrawlRecord, 'crawlId' | 'pages'> & {
    header: Pick<CrawlRecord['header'], 'servingUrl' | 'startedAt' | 'receiptRevision'>;
    summary: Pick<CrawlRecord['summary'], 'truncated'> & { sitemapStatus: Crawl['sitemap_status'] };
};

export async function readHostedDeployComparison(
    siteId: string, crawl: HostedDeployCrawl, service: CloudHistoryReader, signal: AbortSignal,
    headers?: Awaited<ReturnType<typeof cloudCrawlHeaders>>,
) {
    const previous = previousSuccessfulCloudCrawl(headers ?? await cloudCrawlHeaders(service, siteId, signal),
        crawl.crawlId, crawl.header.startedAt);
    if (!previous) return { status: 'no_baseline' as const };
    const previousPages = await readCloudCrawlPageRows(service, siteId, previous, signal);
    if (previousPages.length < previous.row.pages_total) return { status: 'no_changes' as const };

    const pages = new Map<string, { before: Page | null; after: Page | null }>();
    for (const row of previousPages) pages.set(row.url, { before: readPage(row), after: null });
    for (const page of crawl.pages) pages.set(page.url, { before: pages.get(page.url)?.before ?? null, after: page });
    return { status: 'compared' as const, crawl, pages, previous: previous.row };
}

export type HostedDeployComparison = Awaited<ReturnType<typeof readHostedDeployComparison>>;

export function projectHostedCriticalRegressionNotice(comparison: HostedDeployComparison) {
    if (comparison.status !== 'compared') return null;
    const { crawl, pages, previous } = comparison;
    const coverage = { truncated: Number(crawl.summary.truncated), currentSitemap: crawl.summary.sitemapStatus,
        previousSitemap: previous.sitemap_status };
    for (const { before, after } of pages.values()) {
        if (diffChanges(coverage, before, after).some(change => change.severity === 'Critical')) {
            return criticalRegressionNotice(crawl.crawlId);
        }
    }
    return null;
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
                    ...criticalRegressionNotice(crawlId),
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
    const [row] = await db.query<{ deployId: string; commitSha: string | null; previousDeployId: string | null }>(`
        WITH selected AS (
            SELECT site_id,environment_id,deployment_id,commit_sha,started_at,id,
                COALESCE(deployment_observed_at,started_at) AS observed_at
            FROM crawls WHERE site_id=? AND environment_id IS ? AND deployment_id IS NOT NULL AND (? IS NULL OR deployment_id=?)
            ORDER BY observed_at DESC,started_at DESC,id DESC LIMIT 1
        )
        SELECT selected.deployment_id AS deployId,selected.commit_sha AS commitSha,(
            SELECT candidate.deployment_id FROM crawls candidate
            WHERE candidate.site_id=selected.site_id AND candidate.environment_id IS selected.environment_id
                AND candidate.deployment_id<>selected.deployment_id
                AND (COALESCE(candidate.deployment_observed_at,candidate.started_at),candidate.started_at,candidate.id)
                    < (selected.observed_at,selected.started_at,selected.id)
            ORDER BY COALESCE(candidate.deployment_observed_at,candidate.started_at) DESC,candidate.started_at DESC,candidate.id DESC LIMIT 1
        ) AS previousDeployId FROM selected
    `, [site.id, site.environmentId, deployId ?? null, deployId ?? null], { signal });
    return { deployId: deployId ?? row?.deployId ?? null, commitSha: row?.commitSha ?? null, previousDeployId: row?.previousDeployId ?? null };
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
    return { previousId, urls: indexableDeployChanges(rows.map(row => ({
        before: row.previous && readPage(row.previous), after: row.current && readPage(row.current),
    })), {
        complete: !header.truncated && !header.previousTruncated
            && header.currentSitemap === 'present' && header.previousSitemap === 'present',
    }) };
}

/** Both placements submit the same confirmed additions, changes and removals. */
export function indexableDeployChanges(rows: readonly { before: Page | null; after: Page | null }[], coverage: { complete: boolean }) {
    const canonical = (page: Page) => successful(page) && !noindex(page.robotsMeta) && (!page.canonicalUrl || page.canonicalUrl === page.url);
    const complete = coverage.complete && !rows.some(({ after, before }) => after?.fetchError || before?.fetchError);
    return rows.flatMap(({ before, after }) => {
        if (after && canonical(after)) {
            if (!before) return complete ? [after.url] : [];
            if (!canonical(before)) return before.statusCode === 404 || before.statusCode === 410 || successful(before) ? [after.url] : [];
            if (before.analysis?.contentDigest !== after.analysis?.contentDigest && before.analysis && after.analysis) return [after.url];
            if (classifyPageChange(before, after).some(({ code }) => code === 'title_changed' || code === 'h1_changed'
                || code === 'meta_description_changed' || code === 'title_removed' || code === 'h1_removed' || code === 'meta_description_removed')) return [after.url];
        }
        if (before && canonical(before) && after && (after.statusCode === 404 || after.statusCode === 410 || after.redirectUrl || successful(after) && !canonical(after))) return [before.url];
        return [];
    });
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
