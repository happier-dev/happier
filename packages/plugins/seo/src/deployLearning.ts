import { isPluginError, PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type ActionApprovalRequestCreatedResult } from '@happier-dev/plugin-sdk/actions';
import { deploymentProductAnalyticsReader, TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/plugin-sdk/database';
import { defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { seoCollectorAnalyticsReadRef } from '@happier-dev/seo-protocol/v1';
import { collectPages, openSeoDatabase, readJsonPage } from './database.js';
import { readCloudDeploySearchEvidence, readDeploySearchEvidence } from './gsc.js';
import { gscAccountRef } from './gscContract.js';
import { countCloudCrawlPages, openCloudDiff, readDeployChanges } from './history.js';
import { readCloudLabHistory } from './cwvHistory.js';
import { cloudCrawlHeaders, previousSuccessfulCloudCrawl } from './crawlRepository.js';
import { readSite, saveSiteLearningArtifact, text, type Site } from './sites.js';
import { DEPLOY_REVIEW_MAX_AGE_MS } from './workflow.js';

export const deployLearningInput = defineProtocolObject({
    siteId: text, connectedAccount: gscAccountRef.nullable().optional(),
}, { policy: 'closed' });

const day = 86_400_000;
const date = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10);
const markdown = (text: string) => text.replace(/[\r\n]/g, ' ').replace(/[\\*_[\]()#<>&|]/g, '\\$&');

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
        const differences = (['lcp', 'tbt', 'cls'] as const).flatMap(metric => {
            const pre = before.metrics[metric], post = after.metrics[metric];
            return pre === null || post === null ? [] : [metric.toUpperCase() + ' ' + pre + ' → ' + post];
        });
        if (differences.length) return differences.join(', ') + ' (' + after.source + ', ' + after.strategy + ')';
    }
    return null;
}

type Conversions = Readonly<{ status: 'measured'; event: string; before: number; after: number }>
    | Readonly<{ status: 'unavailable'; code: string }>;

type ConversionTrendReader = (window: { since: number; until: number; bucketMs: number; event: string }) => Promise<unknown>;

/** Compares how often the site's goal happened in the 14 days before and after each deploy. */
function deployConversionReader(event: string, readTrend: ConversionTrendReader, signal: AbortSignal) {
    const count = async (since: number, until: number) => {
        const parsed = TELEMETRY_ANALYTICS_SCHEMAS_V1.trend.result.safeParse(
            await readTrend({ since, until, bucketMs: until - since, event }));
        if (!parsed.success) throw new PluginError({ code: 'analytics_result_unavailable' });
        return parsed.data.totalEvents;
    };
    return async (deployedAt: number): Promise<Conversions> => {
        try {
            const [before, after] = await Promise.all([count(deployedAt - 14 * day, deployedAt), count(deployedAt, deployedAt + 14 * day)]);
            return { status: 'measured', event, before, after };
        } catch (error) {
            signal.throwIfAborted();
            if (!isPluginError(error)) throw error;
            return { status: 'unavailable', code: error.code };
        }
    };
}

function siteConversionReader(site: Site, { chosenMachine, services, signal }: PluginInvocationContext) {
    const { serverId, environmentId, conversionGoalEvent } = site;
    if (!environmentId || !conversionGoalEvent) return undefined;
    const address = { serverId, environmentId };
    const read = deploymentProductAnalyticsReader(services.actions, address, signal, {
        localMachineId: chosenMachine?.machineId, accountAction: seoCollectorAnalyticsReadRef,
    });
    return deployConversionReader(conversionGoalEvent, window => read({ operation: 'trend', input: { ...address, ...window } }), signal);
}

type LearningResult = { status: 'no_eligible_deploys' }
    | { status: 'written'; artifactId: string; insufficientSample: boolean; changedPages: number }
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
    `, [siteId, since, now - 14 * day, last?.observedAt ?? 0, last?.id ?? ''], 'deployment_observed_at,id', signal));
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
        readConversions: siteConversionReader(site, context),
        title: 'Deploy impact · ' + site.displayName });
    const result = await context.services.actions.execute('artifact.create', {
        header: { kind: 'markdown', title: report.title }, body: report.markdown,
    }, { signal });
    if (isPluginActionApprovalRequestCreated(result)) return result;
    await saveSiteLearningArtifact(siteId, result.artifactId, context);
    return { status: 'written' as const, artifactId: result.artifactId, insufficientSample: report.insufficientSample, changedPages: report.changedPages };
}

type DeployEvidence = Readonly<{
    deploy: Deploy;
    changed: Readonly<{ urls: readonly string[]; previousId: string | null }>;
    previous?: Readonly<{ deployment_id: string | null }>;
}>;
type SearchReader = Awaited<ReturnType<typeof readDeploySearchEvidence>>;

async function renderDeployLearningDocument({ lab, deployEvidence, readSearch, readConversions, signal, title }: Readonly<{
    lab: readonly Lab[];
    deployEvidence: readonly DeployEvidence[];
    readSearch?: SearchReader;
    readConversions?: (deployedAt: number) => Promise<Conversions>;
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

    const conversionResults = await Promise.all(deployEvidence.map(({ deploy, changed }) =>
        changed.previousId && changed.urls.length ? readConversions?.(deploy.observedAt) : undefined));

    const lines = ['# Deploy impact', '', 'The comparisons below show observed differences.'
        + (readConversions ? '' : ' Site conversions are not part of this report, because no Analytics goal was set for it.')];
    let changedPages = 0;
    let searchComparisons = 0;
    let labComparisons = 0;
    for (let index = 0; index < deployEvidence.length; index += 1) {
        const { deploy, changed, previous } = deployEvidence[index]!;
        const deployDay = date(deploy.observedAt);
        lines.push('', '## ' + markdown(deploy.deploymentId) + ' · ' + deployDay);
        if (!changed.previousId || !changed.urls.length) {
            lines.push('No changed canonical pages with retained comparison evidence.');
            continue;
        }
        const search = searchResults[index];
        if (search?.status === 'comparable') {
            lines.push(`Search Console ${search.before.startDate} through ${search.before.endDate} versus ${search.after.startDate} through ${search.after.endDate}.`);
            if (search.incomplete) lines.push('Search Console returned only its top pages for at least one period.');
        } else if (search?.status === 'awaiting_final_data') {
            lines.push('Search Console is awaiting final data for the comparison.');
        } else if (search?.status === 'unavailable') {
            lines.push('Search Console unavailable (' + markdown(search.code) + ').');
        } else lines.push('Select a Search Console connection to compare search performance.');
        const conversions = conversionResults[index];
        if (conversions?.status === 'measured') lines.push('Site conversions, 14 days before and after: '
            + `${markdown(conversions.event)} ${conversions.before} → ${conversions.after}.`);
        else if (conversions) lines.push('Analytics conversions unavailable (' + markdown(conversions.code) + ').');
        changedPages += changed.urls.length;
        for (const url of changed.urls) {
            const pair = search?.status === 'comparable' ? search.pages.get(url) : undefined;
            const cwv = previous?.deployment_id && compareLab(labByUrl.get(url) ?? [], previous.deployment_id, deploy.deploymentId);
            lines.push('', '- ' + markdown(url));
            if (pair) {
                searchComparisons++;
                const { pre, post } = pair;
                lines.push(`  - Clicks ${pre.clicks} → ${post.clicks}, average position ${pre.position} → ${post.position}.`);
            } else lines.push('  - Search Console has insufficient comparable observations.');
            if (cwv) labComparisons++;
            lines.push(cwv ? '  - Lab vitals ' + cwv + '.' : '  - Lab vitals have no comparable deploy pair.');
        }
    }

    const conversionsCompared = conversionResults.some(result => result?.status === 'measured' && result.before + result.after > 0);
    const insufficientSample = searchComparisons === 0 && labComparisons === 0 && !conversionsCompared;
    lines.push('', '## Takeaways', '',
        `Across ${changedPages} changed page observations, ${searchComparisons} had comparable search windows and ${labComparisons} had comparable lab runs.`);
    if (insufficientSample) lines.push('Insufficient sample for a comparison.');
    return { title, markdown: lines.join('\n'), changedPages, insufficientSample };
}

/** A scheduled Home review uses only the site's admitted retained Cloud evidence. */
export async function readCloudDeployLearningDocument(input: Readonly<{
    siteId: string; gscProperty?: string; invokedAtMs: number; signal: AbortSignal;
    history: Parameters<typeof openCloudDiff>[2];
    conversions?: Readonly<{ event: string; readTrend: ConversionTrendReader }>;
}>) {
    const { siteId, gscProperty, invokedAtMs, signal, history, conversions } = input;
    const crawls = await cloudCrawlHeaders(history, siteId, signal);
    const eligible = crawls.filter(({ row }) =>
        row.state === 'succeeded' && Boolean(row.deployment_id) && row.deployment_observed_at !== null
        && row.deployment_observed_at >= invokedAtMs - DEPLOY_REVIEW_MAX_AGE_MS && row.deployment_observed_at <= invokedAtMs - 14 * day,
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
        const diff = await openCloudDiff(siteId, row.id, history, signal, crawls, rowCountByCrawlId);
        let after = '';
        const urls = new Set<string>();
        do {
            signal.throwIfAborted();
            const page = await diff.readPage(after);
            for (const { url, code, current } of page.changes) {
                if (code !== 'ttfb_changed' && (!current?.canonicalUrl || current.canonicalUrl === url)) urls.add(url);
            }
            after = page.nextCursor ?? '';
        } while (after);
        const previousId = diff.header.previousId;
        const previous = previousId ? crawlById.get(previousId)?.row : undefined;
        return { deploy: { id: row.id, deploymentId: row.deployment_id!, observedAt: row.deployment_observed_at! },
            changed: { previousId, urls: [...urls] }, previous };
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
    return renderDeployLearningDocument({ lab, deployEvidence, readSearch, signal, title: 'Deploy impact',
        readConversions: conversions && deployConversionReader(conversions.event, conversions.readTrend, signal) });
}
