import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type ActionApprovalRequestCreatedResult } from '@happier-dev/plugin-sdk/actions';
import { collectPages, openSeoDatabase, readJsonPage } from './database.js';
import { readDeployChanges } from './history.js';
import { reportSearchPerformance } from './searchPerformance.js';
import { readSite, saveSiteLearningArtifact } from './sites.js';

const day = 86_400_000;
const date = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10);
const markdown = (text: string) => text.replace(/[\r\n]/g, ' ').replace(/[\\*_[\]()#<>&|]/g, '\\$&');

type Deploy = { id: string; deploymentId: string; observedAt: number };
type Lab = { id: string; url: string; source: string; strategy: string; deployId: string; observedAt: number;
    metrics: { lcp: number | null; tbt: number | null; cls: number | null } };
type SearchRow = Awaited<ReturnType<typeof reportSearchPerformance>>['dimensions'][number];

function compareSearch(rows: readonly SearchRow[], deployDay: string, startDay: string, endDay: string) {
    const eligible = rows.filter(row => !row.incomplete && row.impressions > 0 && row.windowStart && row.windowEnd);
    const length = (row: SearchRow) => Date.parse(row.windowEnd!) - Date.parse(row.windowStart!);
    const before = eligible.filter(row => row.windowStart! >= startDay && row.windowEnd! < deployDay)
        .sort((a, b) => b.windowEnd!.localeCompare(a.windowEnd!));
    const after = eligible.filter(row => row.windowStart! > deployDay && row.windowEnd! <= endDay)
        .sort((a, b) => b.windowEnd!.localeCompare(a.windowEnd!));
    const beforeByLength = new Map<number, SearchRow>();
    for (const row of before) {
        const duration = length(row);
        if (!beforeByLength.has(duration)) beforeByLength.set(duration, row);
    }
    for (const post of after) {
        const pre = beforeByLength.get(length(post));
        if (pre) return { pre, post };
    }
    return null;
}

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

type LearningResult = { status: 'no_eligible_deploys' }
    | { status: 'written'; artifactId: string; insufficientSample: boolean; changedPages: number }
    | ActionApprovalRequestCreatedResult;

export async function learnDeployImpact({ siteId }: { siteId: string }, context: PluginInvocationContext): Promise<LearningResult> {
    const { value: site } = await readSite(siteId, context, true);
    const { signal } = context;
    const db = await openSeoDatabase(context);
    const now = context.invokedAtMs;
    const since = now - 28 * day;
    const deploys = await collectPages<Deploy>(last => readJsonPage(db, `
        SELECT deployment_observed_at,id,json_object('id',id,'deploymentId',deployment_id,'observedAt',deployment_observed_at) AS value
        FROM crawls WHERE site_id=? AND state='succeeded' AND deployment_id IS NOT NULL
            AND deployment_observed_at BETWEEN ? AND ? AND (deployment_observed_at,id)>(?,?)
    `, [siteId, since, now - 14 * day, last?.observedAt ?? 0, last?.id ?? ''], 'deployment_observed_at,id', signal));
    if (!deploys.length) return { status: 'no_eligible_deploys' as const };

    const [search, lab] = await Promise.all([
        reportSearchPerformance({ siteId, source: 'gsc', startDate: date(since - 28 * day), endDate: date(now) }, context),
        collectPages<Lab>(last => readJsonPage(db, `
            SELECT observed_at,id,value FROM cwv_lab_runs WHERE site_id=? AND deploy_id IS NOT NULL
                AND observed_at>=? AND (? IS NULL OR (observed_at,id)<(?,?))
        `, [siteId, since - 28 * day, last?.id ?? null, last?.observedAt ?? null, last?.id ?? null], 'observed_at DESC,id DESC', signal)),
    ]);
    const searchByUrl = new Map<string, SearchRow[]>();
    for (const row of search.dimensions) {
        if (row.dimension !== 'page') continue;
        const existing = searchByUrl.get(row.key);
        if (existing) existing.push(row);
        else searchByUrl.set(row.key, [row]);
    }
    const labByUrl = new Map<string, Lab[]>();
    for (const run of lab) {
        const existing = labByUrl.get(run.url);
        if (existing) existing.push(run);
        else labByUrl.set(run.url, [run]);
    }

    const lines = ['# Deploy impact', '', 'Insufficient sample for overall impact. Analytics conversion evidence is unavailable in this run.',
        'The comparisons below are observed differences.'];
    let changedPages = 0;
    let searchComparisons = 0;
    let labComparisons = 0;
    const deployEvidence = await Promise.all(deploys.map(async (deploy) => {
        const changed = await readDeployChanges(siteId, deploy.id, db, signal);
        const [previous] = changed.previousId ? await db.query<{ deployment_id: string | null }>(
            'SELECT deployment_id FROM crawls WHERE id=?', [changed.previousId], { signal },
        ) : [];
        return { deploy, changed, previous };
    }));
    for (const { deploy, changed, previous } of deployEvidence) {
        const deployDay = date(deploy.observedAt);
        const startDay = date(deploy.observedAt - 28 * day);
        const endDay = date(Math.min(deploy.observedAt + 28 * day, now));
        lines.push('', '## ' + markdown(deploy.deploymentId) + ' · ' + deployDay,
            'Evidence window ' + startDay + ' through ' + endDay + '.');
        if (!changed.previousId || !changed.urls.length) {
            lines.push('No changed canonical pages with retained comparison evidence.');
            continue;
        }
        changedPages += changed.urls.length;
        for (const url of changed.urls) {
            const pair = compareSearch(searchByUrl.get(url) ?? [], deployDay, startDay, endDay);
            const cwv = previous?.deployment_id && compareLab(labByUrl.get(url) ?? [], previous.deployment_id, deploy.deploymentId);
            lines.push('', '- ' + markdown(url));
            if (pair) {
                searchComparisons++;
                const { pre, post } = pair;
                const position = pre.position !== null && post.position !== null ? ', average position ' + pre.position + ' → ' + post.position : '';
                lines.push('  - Search Console ' + pre.windowStart + ' to ' + pre.windowEnd + ' vs ' + post.windowStart
                    + ' to ' + post.windowEnd + '. Clicks ' + pre.clicks + ' → ' + post.clicks + position + '.');
            } else lines.push('  - Search Console has insufficient comparable observations.');
            if (cwv) labComparisons++;
            lines.push(cwv ? '  - Lab vitals ' + cwv + '.' : '  - Lab vitals have no comparable deploy pair.');
        }
    }

    lines.push('', '## Takeaways', '',
        changedPages ? `Across ${changedPages} changed page observations, ${searchComparisons} had comparable search windows and ${labComparisons} had comparable lab runs. There was insufficient evidence to assess overall impact.`
            : 'No changed canonical pages had retained comparison evidence.');
    const result = await context.services.actions.execute('artifact.create', {
        header: { kind: 'markdown', title: 'Deploy impact · ' + site.displayName }, body: lines.join('\n'),
    }, { signal });
    if (isPluginActionApprovalRequestCreated(result)) return result;
    await saveSiteLearningArtifact(siteId, result.artifactId, context);
    return { status: 'written' as const, artifactId: result.artifactId, insufficientSample: true, changedPages };
}
