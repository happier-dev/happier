import { isPluginError, PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type ActionApprovalRequestCreatedResult } from '@happier-dev/plugin-sdk/actions';
import { deploymentProductAnalyticsReader, TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/plugin-sdk/database';
import { defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { seoCollectorAnalyticsReadRef } from '@happier-dev/seo-protocol/v1';
import { collectPages, openSeoDatabase, readJsonPage } from './database.js';
import { compareBingDeploy, readCloudDeploySearchEvidence, readDeploySearchEvidence } from './gsc.js';
import { gscAccountRef } from './gscContract.js';
import { countCloudCrawlPages, readCloudDeployChanges, readDeployChanges } from './history.js';
import { readCloudCruxPeriods, readCloudLabHistory, readMachineCruxPeriods, type CwvPeriod } from './cwvHistory.js';
import { readCloudSearchHistory, readMachineBingDays } from './searchPerformance.js';
import { cloudCrawlHeaders, previousSuccessfulCloudCrawl } from './crawlRepository.js';
import { readSite, saveSiteLearningArtifact, text, type Site } from './sites.js';
import { DEPLOY_REVIEW_MAX_AGE_MS } from './workflow.js';
import { formatSeoDate, formatSeoDay, formatSeoNumber } from './ui/seoIntlCache.js';

export const deployLearningInput = defineProtocolObject({
    siteId: text, connectedAccount: gscAccountRef.nullable().optional(),
}, { policy: 'closed' });

const day = 86_400_000;
const reviewWindowMs = 14 * day;
const deployReviewWindows = (at: number) => [
    { since: at - reviewWindowMs, until: at, bucketMs: reviewWindowMs },
    { since: at, until: at + reviewWindowMs, bucketMs: reviewWindowMs },
] as const;
const date = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10);
const markdown = (text: string) => text.replace(/[\r\n]/g, ' ').replace(/[\\*_[\]()#<>&|]/g, '\\$&');

/**
 * The document is written once, by the computer or Home that runs the review, for everybody who opens it. Its language is
 * English; days read as days, and the exact windows, codes and values stay in the Action's result.
 */
const documentPeriod = ({ startDate, endDate }: { startDate: string; endDate: string }) => `${formatSeoDay(startDate)} – ${formatSeoDay(endDate)}`;
const documentPeriods = (before: Parameters<typeof documentPeriod>[0], after: Parameters<typeof documentPeriod>[0]) =>
    `${documentPeriod(before)} compared with ${documentPeriod(after)}`;
const oneDecimal = (value: number) => formatSeoNumber(value, 'en-US', { max: 1 });
const vital = (metric: string, value: number) => metric === 'CLS' ? formatSeoNumber(value, 'en-US', { max: 3 })
    : `${formatSeoNumber(Math.round(value))} ms`;
function pageLink(url: string) {
    const { pathname, search } = new URL(url);
    return `[${markdown(pathname + search)}](<${url}>)`;
}

type Deploy = { id: string; deploymentId: string; observedAt: number };
type Lab = { id: string; url: string; source: string; strategy: string; deployId: string; observedAt: number;
    metrics: { lcp: number | null; tbt: number | null; cls: number | null } };
function compareLab(runs: readonly Lab[], beforeId: string, afterId: string) {
    const beforeByKey = new Map<string, Lab>();
    for (const row of runs) {
        if (row.deployId !== beforeId) continue;
        const key = `${row.source}\0${row.strategy}`;
        if (!beforeByKey.has(key)) beforeByKey.set(key, row);
    }
    for (const after of runs) {
        if (after.deployId !== afterId) continue;
        const before = beforeByKey.get(`${after.source}\0${after.strategy}`);
        if (!before) continue;
        const metrics = (['lcp', 'tbt', 'cls'] as const).flatMap(metric => {
            const pre = before.metrics[metric], post = after.metrics[metric];
            return pre === null || post === null ? [] : [{ metric, pre, post }];
        });
        if (metrics.length) return { source: after.source, strategy: after.strategy, metrics };
    }
    return null;
}

type Conversions = Readonly<{ status: 'measured'; event: string; before: number; after: number }>
    | Readonly<{ status: 'unavailable'; code: string }>;

type AnalyticsWindow = ReturnType<typeof deployReviewWindows>[number];
type ConversionTrendReader = (window: AnalyticsWindow & { event: string }) => Promise<unknown>;
type WebVitalsReader = (window: AnalyticsWindow & { groupBy: 'window' }) => Promise<unknown>;
type WebVitalRow = ReturnType<typeof TELEMETRY_ANALYTICS_SCHEMAS_V1.webVitals.result.parse>['rows'][number];
type ReviewAnalytics = Readonly<{ conversions?: { event: string; readTrend: ConversionTrendReader }; readWebVitals?: WebVitalsReader }>;
const reviewMetrics = ['LCP', 'INP', 'CLS'] as const;

async function readDeployWebVitals(deployedAt: number, read: WebVitalsReader, signal: AbortSignal) {
    const windows = deployReviewWindows(deployedAt);
    const results = await Promise.all(windows.map(async window => {
        try {
            const result = TELEMETRY_ANALYTICS_SCHEMAS_V1.webVitals.result.safeParse(
                await read({ ...window, groupBy: 'window' }));
            if (!result.success || result.data.hasMore) throw new PluginError({ code: 'analytics_result_unavailable' });
            const rows = new Map(result.data.rows.map(row => [row.metric, row]));
            if (rows.size !== result.data.rows.length || result.data.rows.some(row =>
                row.at !== window.since || row.path !== null || row.deploymentId !== null)) {
                throw new PluginError({ code: 'analytics_result_unavailable' });
            }
            return { status: 'measured' as const, rows };
        } catch (error) {
            signal.throwIfAborted();
            if (!isPluginError(error)) throw error;
            return { status: 'unavailable' as const, code: error.code };
        }
    }));
    return { windows, results };
}

function fieldSample(metric: string, row: WebVitalRow | undefined) {
    return row?.samples ? `${vital(metric, row.p75)} (${formatSeoNumber(row.samples)} samples)` : 'not enough visits yet';
}

/** Compares how often the site's goal happened in the 14 days before and after each deploy. */
function deployConversionReader(event: string, readTrend: ConversionTrendReader, signal: AbortSignal) {
    const count = async (window: AnalyticsWindow) => {
        const parsed = TELEMETRY_ANALYTICS_SCHEMAS_V1.trend.result.safeParse(
            await readTrend({ ...window, event }));
        if (!parsed.success) throw new PluginError({ code: 'analytics_result_unavailable' });
        return parsed.data.totalEvents;
    };
    return async (deployedAt: number): Promise<Conversions> => {
        try {
            const [before, after] = await Promise.all(deployReviewWindows(deployedAt).map(count));
            return { status: 'measured', event, before, after };
        } catch (error) {
            signal.throwIfAborted();
            if (!isPluginError(error)) throw error;
            return { status: 'unavailable', code: error.code };
        }
    };
}

function siteReviewAnalytics(site: Site, { chosenMachine, services, signal }: PluginInvocationContext): ReviewAnalytics {
    const { serverId, environmentId, conversionGoalEvent } = site;
    if (!environmentId) return {};
    const address = { serverId, environmentId };
    const read = deploymentProductAnalyticsReader(services.actions, address, signal, {
        localMachineId: chosenMachine?.machineId, accountAction: seoCollectorAnalyticsReadRef,
    });
    return {
        readWebVitals: window => read({ operation: 'webVitals', input: { ...address, ...window } }),
        ...(conversionGoalEvent ? { conversions: { event: conversionGoalEvent,
            readTrend: (window: Parameters<ConversionTrendReader>[0]) => read({ operation: 'trend', input: { ...address, ...window } }),
        } } : {}),
    };
}

/** Which changed pages won or lost, the largest change first: Google's clicks, and the lab test's largest paint. */
function deployTakeaway(pages: readonly Readonly<{
    url: string; search: Readonly<{ pre: { clicks: number }; post: { clicks: number } }> | null; lab: ReturnType<typeof compareLab>;
}>[]) {
    const named = (words: string, measured: readonly { url: string; pre: number; post: number }[], shown: (value: number) => string) => {
        const changed = [...measured].sort((a, b) => Math.abs(b.post - b.pre) - Math.abs(a.post - a.pre));
        return changed.length ? [`${words} ${changed.map(({ url, pre, post }) => `${pageLink(url)} (${shown(pre)} → ${shown(post)})`).join(', ')}`] : [];
    };
    const clicks = pages.flatMap(({ url, search }) => search ? [{ url, pre: search.pre.clicks, post: search.post.clicks }] : []);
    const paint = pages.flatMap(({ url, lab }) => (lab?.metrics ?? []).flatMap(({ metric, pre, post }) =>
        metric === 'lcp' && Math.round(pre) !== Math.round(post) ? [{ url, pre, post }] : []));
    const milliseconds = (value: number) => vital('LCP', value);
    const parts = [
        ...named('more Google clicks on', clicks.filter(({ pre, post }) => post > pre), formatSeoNumber),
        ...named('fewer Google clicks on', clicks.filter(({ pre, post }) => post < pre), formatSeoNumber),
        ...named('faster in the lab test (LCP):', paint.filter(({ pre, post }) => post < pre), milliseconds),
        ...named('slower in the lab test (LCP):', paint.filter(({ pre, post }) => post > pre), milliseconds),
    ];
    if (parts.length) return parts.join('; ');
    return clicks.length ? 'no changed page won or lost Google clicks' : null;
}

type LearningResult = { status: 'no_eligible_deploys' }
    | { status: 'written'; artifactId: string; insufficientSample: boolean; changedPages: number;
        deploys: readonly JsonValue[] }
    | ActionApprovalRequestCreatedResult;

export async function learnDeployImpact(
    { siteId, connectedAccount }: ReturnType<typeof deployLearningInput.parse>, context: PluginInvocationContext,
): Promise<LearningResult> {
    const { value: site } = await readSite(siteId, context, true);
    const { signal } = context;
    const db = await openSeoDatabase(context);
    const now = context.invokedAtMs;
    const since = now - DEPLOY_REVIEW_MAX_AGE_MS;
    const deploys = await collectPages<Deploy>(last => readJsonPage(db, `
        SELECT deployment_observed_at,id,json_object('id',id,'deploymentId',deployment_id,'observedAt',deployment_observed_at) AS value
        FROM crawls WHERE site_id=? AND state='succeeded' AND deployment_id IS NOT NULL
            AND deployment_observed_at BETWEEN ? AND ? AND (deployment_observed_at,id)>(?,?)
    `, [siteId, since, now - reviewWindowMs, last?.observedAt ?? 0, last?.id ?? ''], 'deployment_observed_at,id', signal));
    if (!deploys.length) return { status: 'no_eligible_deploys' as const };

    const [lab, deployEvidence] = await Promise.all([
        collectPages<Lab>(last => readJsonPage(db, `
            SELECT observed_at,id,value FROM cwv_lab_runs WHERE site_id=? AND deploy_id IS NOT NULL
                AND observed_at>=? AND (? IS NULL OR (observed_at,id)<(?,?))
        `, [siteId, since - 28 * day, last?.id ?? null, last?.observedAt ?? null, last?.id ?? null], 'observed_at DESC,id DESC', signal)),
        Promise.all(deploys.map(async (deploy) => {
            const changed = await readDeployChanges(siteId, deploy.id, db, signal);
            const [previous] = changed.previousId && changed.urls.length ? await db.query<{ deployment_id: string | null }>(
                'SELECT deployment_id FROM crawls WHERE id=?', [changed.previousId], { signal },
            ) : [];
            return { deploy, changed, previous };
        })),
    ]);
    const readSearch = connectedAccount && deployEvidence.some(({ changed }) => changed.urls.length > 0)
        ? await readDeploySearchEvidence(site, db, connectedAccount, context) : undefined;
    const report = await renderDeployLearningDocument({ lab, deployEvidence, readSearch, signal,
        ...siteReviewAnalytics(site, context),
        readBing: site.bingProperty ? deployedAt => compareBingDeploy({ deploymentObservedAt: deployedAt, startedAt: deployedAt },
            startDate => readMachineBingDays(db, site, signal, startDate), signal) : undefined,
        readCrux: location => readMachineCruxPeriods(db, siteId, { scope: 'origin', factor: 'ALL', location }, signal),
        invokedAtMs: now, title: 'Deploy impact · ' + site.displayName });
    const result = await context.services.actions.execute('artifact.create', {
        header: { kind: 'markdown', title: report.title }, body: report.markdown,
    }, { signal });
    if (isPluginActionApprovalRequestCreated(result)) return result;
    await saveSiteLearningArtifact(siteId, result.artifactId, context);
    return { status: 'written' as const, artifactId: result.artifactId, insufficientSample: report.insufficientSample,
        changedPages: report.changedPages, deploys: report.deploys };
}

type DeployEvidence = Readonly<{
    deploy: Deploy;
    changed: Readonly<{ urls: readonly string[]; previousId: string | null }>;
    previous?: Readonly<{ deployment_id: string | null }>;
}>;
type ChromeUsers = { origin: string } & ({ status: 'read'; period: CwvPeriod | null } | { status: 'unavailable'; code: string });
type SearchReader = Awaited<ReturnType<typeof readDeploySearchEvidence>>;

async function renderDeployLearningDocument({ lab, deployEvidence, readSearch, conversions, readWebVitals, readBing, readCrux,
    invokedAtMs, signal, title }: ReviewAnalytics & Readonly<{
    lab: readonly Lab[];
    deployEvidence: readonly DeployEvidence[];
    readSearch?: SearchReader;
    readBing?: (deployedAt: number) => ReturnType<typeof compareBingDeploy>;
    readCrux: (origin: string) => Promise<CwvPeriod[]>;
    invokedAtMs: number;
    signal: AbortSignal;
    title: string;
}>) {
    const labByUrl = new Map<string, Lab[]>();
    for (const run of lab) {
        const existing = labByUrl.get(run.url);
        if (existing) existing.push(run);
        else labByUrl.set(run.url, [run]);
    }

    const searchResults = await Promise.all(deployEvidence.map(({ deploy, changed }) =>
        changed.previousId && changed.urls.length && readSearch
            ? readSearch(deploy.observedAt, changed.urls).catch(error => {
                signal.throwIfAborted();
                if (!isPluginError(error)) throw error;
                return { status: 'unavailable' as const, code: error.code };
            })
            : undefined,
    ));

    const readConversions = conversions && deployConversionReader(conversions.event, conversions.readTrend, signal);
    const readCruxSnapshot = async (origin: string): Promise<ChromeUsers> => {
        try {
            const period = (await readCrux(origin)).find(period => period.end <= date(invokedAtMs)) ?? null;
            return { origin, status: 'read', period };
        } catch (error) {
            signal.throwIfAborted();
            if (!isPluginError(error)) throw error;
            return { origin, status: 'unavailable', code: error.code };
        }
    };
    const cruxByOrigin = new Map<string, ReturnType<typeof readCruxSnapshot>>();
    const evidence = await Promise.all(deployEvidence.map(async ({ deploy, changed }) => {
        const firstUrl = changed.urls[0];
        if (!changed.previousId || !firstUrl) return null;
        const origin = new URL(firstUrl).origin;
        let crux = cruxByOrigin.get(origin);
        if (!crux) {
            crux = readCruxSnapshot(origin);
            cruxByOrigin.set(origin, crux);
        }
        const [conversions, webVitals, bing, chromeUsers] = await Promise.all([
            readConversions?.(deploy.observedAt),
            readWebVitals ? readDeployWebVitals(deploy.observedAt, readWebVitals, signal) : undefined,
            readBing?.(deploy.observedAt),
            crux,
        ]);
        return { conversions, webVitals, bing, chromeUsers };
    }));

    const lines = ['# Deploy impact', '', 'What was measured before and after each deploy.'
        + (readConversions ? '' : ' Site conversions are not part of this report, because no Analytics goal was set for it.')];
    const takeaways: string[] = [];
    let changedPages = 0;
    let searchComparisons = 0;
    let labComparisons = 0;
    let fieldComparisons = 0;
    // Exact windows, codes and values for the Agent; the document beside them is for reading.
    const deploys = deployEvidence.map(({ deploy, changed, previous }, index): JsonValue => {
        lines.push('', `## ${markdown(deploy.deploymentId)} · ${formatSeoDate(deploy.observedAt)}`, '');
        const exact = { deploymentId: deploy.deploymentId, observedAt: deploy.observedAt };
        const report = evidence[index];
        if (!report) {
            lines.push('No page changed that an earlier crawl can be compared with.');
            return { ...exact, pages: [] };
        }
        const { bing, webVitals: field, chromeUsers, conversions } = report;
        lines.push('### Whole site', '');
        if (bing?.status === 'comparable') {
            const change = (metric: 'clicks' | 'impressions') =>
                `${metric} ${formatSeoNumber(bing.before[metric])} → ${formatSeoNumber(bing.after[metric])}`;
            lines.push(`- Bing, ${documentPeriods(bing.before, bing.after)}: ${change('clicks')}, ${change('impressions')}.`);
        } else if (bing?.status === 'unavailable') lines.push('- Bing could not be read this time.');
        else if (bing) lines.push('- Bing has no numbers yet for some of the days before and after this deploy.');
        if (!field) lines.push('- Visitors’ speed is not measured. Connect the site to an Analytics environment to see it here.');
        else if (field.results.every(result => result.status === 'unavailable')) lines.push(
            field.results.every(result => result.status === 'unavailable' && result.code === 'events_disabled')
                ? '- Visitors’ speed is not measured: product events are switched off for this site’s Environment.'
                : '- Visitors’ speed could not be read this time.');
        else {
            lines.push('- Visitors’ speed, 14 days before the deploy → 14 days after it:');
            for (const metric of reviewMetrics) {
                const samples = field.results.map(result => result.status === 'measured' ? result.rows.get(metric) : undefined);
                if (samples.every(row => row && row.samples > 0)) fieldComparisons++;
                const values = field.results.map((result, side) => result.status === 'measured'
                    ? fieldSample(metric, samples[side]) : 'could not be read');
                lines.push(`  - ${metric} p75: ${values[0] === values[1] && !samples.some(row => row?.samples)
                    ? values[0] : values.join(' → ')}`);
            }
        }
        if (chromeUsers.status === 'unavailable') lines.push('- Chrome users’ speed (CrUX) could not be read this time.');
        else if (!chromeUsers.period) lines.push('- Chrome users’ speed (CrUX): no data yet.');
        else {
            const { period } = chromeUsers;
            const values = (['lcp', 'inp', 'cls'] as const).flatMap(metric => period[metric] === null ? []
                : [`${metric.toUpperCase()} ${vital(metric.toUpperCase(), period[metric])}`]);
            lines.push(`- Chrome users’ speed (CrUX), ${documentPeriod({ startDate: period.start, endDate: period.end })}, all devices: `
                + `${values.length ? values.join(', ') : 'no data yet'}.`);
        }
        if (conversions?.status === 'measured') lines.push(`- Conversions, 14 days before the deploy → 14 days after it: `
            + `${markdown(conversions.event)} ${formatSeoNumber(conversions.before)} → ${formatSeoNumber(conversions.after)}.`);
        else if (conversions) lines.push(conversions.code === 'events_disabled'
            ? '- Conversions are not counted: product events are switched off for this site’s Environment.'
            : '- Conversions could not be read this time.');

        const search = searchResults[index];
        lines.push('', '### Changed pages', '');
        if (search?.status === 'comparable') {
            lines.push(`Google Search, ${documentPeriods(search.before, search.after)}.`
                + (search.incomplete ? ' It listed only its top pages for at least one of these periods.' : ''));
        } else if (search?.status === 'awaiting_final_data') lines.push('Google Search has no final numbers yet for the days after this deploy.');
        else if (search?.status === 'unavailable') lines.push('Google Search could not be read this time.');
        else lines.push('Connect Search Console to compare how these pages do in Google Search.');
        lines.push('');
        changedPages += changed.urls.length;
        const pages = changed.urls.map(url => {
            const pair = search?.status === 'comparable' ? search.pages.get(url) ?? null : null;
            const lab = previous?.deployment_id
                ? compareLab(labByUrl.get(url) ?? [], previous.deployment_id, deploy.deploymentId) : null;
            if (pair || lab) lines.push(`- ${pageLink(url)}`);
            if (pair) {
                searchComparisons++;
                const { pre, post } = pair;
                lines.push(`  - Google Search: clicks ${formatSeoNumber(pre.clicks)} → ${formatSeoNumber(post.clicks)}, `
                    + `average position ${oneDecimal(pre.position)} → ${oneDecimal(post.position)}.`);
            }
            if (lab) {
                labComparisons++;
                lines.push(`  - Lab test (${lab.source}, ${lab.strategy}): ${lab.metrics.map(({ metric, pre, post }) =>
                    `${metric.toUpperCase()} ${vital(metric.toUpperCase(), pre)} → ${vital(metric.toUpperCase(), post)}`).join(', ')}.`);
            }
            return { url, search: pair, lab };
        });
        const takeaway = deployTakeaway(pages);
        if (takeaway) takeaways.push(`- After the deploy on ${formatSeoDate(deploy.observedAt)}: ${takeaway}.`);
        const withoutData = pages.filter(page => !page.search && !page.lab);
        if (withoutData.length) lines.push('', `${withoutData.length} changed ${withoutData.length === 1 ? 'page has' : 'pages have'} `
            + `too little data to compare yet: ${withoutData.map(page => pageLink(page.url)).join(', ')}.`);
        return {
            ...exact, pages, chromeUsers,
            search: search?.status === 'comparable'
                ? { status: search.status, before: search.before, after: search.after, incomplete: search.incomplete }
                : search?.status === 'unavailable' ? { status: search.status, code: search.code } : search ? { status: search.status } : null,
            bing: bing ?? null,
            conversions: conversions ?? null,
            webVitals: field ? field.windows.map(({ since, until }, side) => {
                const result = field.results[side]!;
                return { since, until, ...(result.status === 'measured'
                    ? { status: result.status, metrics: [...result.rows.values()].map(({ metric, p75, samples }) => ({ metric, p75, samples })) }
                    : { status: result.status, code: result.code }) };
            }) : null,
        };
    });

    const anySiteComparison = evidence.some(result => result?.bing?.status === 'comparable'
        || (result?.conversions?.status === 'measured' && result.conversions.before + result.conversions.after > 0));
    const insufficientSample = searchComparisons === 0 && labComparisons === 0 && fieldComparisons === 0 && !anySiteComparison;
    // What changed, by the numbers above. Without a page to name there is no such section.
    if (takeaways.length) lines.push('', '## Takeaways', '', ...takeaways);
    if (insufficientSample) lines[2] += ' There is not enough data yet to say whether these deploys helped.';
    return { title, markdown: lines.join('\n'), changedPages, insufficientSample, deploys };
}

/** A scheduled Home review uses only the site's admitted retained Cloud evidence. */
export async function readCloudDeployLearningDocument(input: Readonly<{
    siteId: string; gscProperty?: string; bingProperty?: string; invokedAtMs: number; signal: AbortSignal;
    history: Parameters<typeof readCloudDeployChanges>[2];
}> & ReviewAnalytics) {
    const { siteId, gscProperty, bingProperty, invokedAtMs, signal, history, conversions, readWebVitals } = input;
    const crawls = await cloudCrawlHeaders(history, siteId, signal);
    const eligible = crawls.filter(({ row }) =>
        row.state === 'succeeded' && Boolean(row.deployment_id) && row.deployment_observed_at !== null
        && row.deployment_observed_at >= invokedAtMs - DEPLOY_REVIEW_MAX_AGE_MS && row.deployment_observed_at <= invokedAtMs - reviewWindowMs,
    );
    if (!eligible.length) return null;
    const crawlById = new Map(crawls.map(item => [item.row.id, item]));
    const countTargets: (typeof crawls)[number][] = [];
    for (const item of eligible) {
        countTargets.push(item);
        const previous = previousSuccessfulCloudCrawl(crawls, item.row.id, item.row.started_at);
        if (previous) countTargets.push(previous);
    }
    const rowCountByCrawlId = await countCloudCrawlPages(history, siteId, countTargets, signal);
    const deployEvidence: DeployEvidence[] = await Promise.all(eligible.map(async ({ row }) => {
        const changed = await readCloudDeployChanges(siteId, row.id, history, signal, crawls, rowCountByCrawlId);
        const previous = changed.previousId ? crawlById.get(changed.previousId)?.row : undefined;
        return { deploy: { id: row.id, deploymentId: row.deployment_id!, observedAt: row.deployment_observed_at! },
            changed, previous };
    }));
    const changedUrls = new Set<string>();
    const comparedDeployments = new Set<string>();
    for (const { changed, previous, deploy } of deployEvidence) {
        if (!previous?.deployment_id) continue;
        for (const url of changed.urls) changedUrls.add(url);
        comparedDeployments.add(previous.deployment_id);
        comparedDeployments.add(deploy.deploymentId);
    }
    const [labHistory, readSearch] = await Promise.all([
        changedUrls.size > 0 ? readCloudLabHistory(history, siteId, signal, row =>
            row.deploy_id !== null && comparedDeployments.has(row.deploy_id) && changedUrls.has(row.url)) : [],
        gscProperty && deployEvidence.some(item => item.changed.urls.length > 0)
            ? readCloudDeploySearchEvidence(history, { id: siteId, gscProperty, bingProperty: null }, signal) : undefined,
    ]);
    const lab = labHistory.flatMap(row => row.deployId === null ? [] : [{ ...row, deployId: row.deployId }]);
    let bingDays: ReturnType<typeof readCloudSearchHistory> | undefined;
    return renderDeployLearningDocument({ lab, deployEvidence, readSearch, signal, title: 'Deploy impact', invokedAtMs,
        conversions, readWebVitals,
        readBing: bingProperty ? deployedAt => compareBingDeploy({ deploymentObservedAt: deployedAt, startedAt: deployedAt }, async () => {
            bingDays ??= readCloudSearchHistory(history, { id: siteId, gscProperty: null, bingProperty }, 'bing', signal, 'daily');
            return (await bingDays).daily;
        }, signal) : undefined,
        readCrux: location => readCloudCruxPeriods(history, siteId, { scope: 'origin', factor: 'ALL', location }, signal),
    });
}
