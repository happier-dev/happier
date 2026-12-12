import { isPluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type ActionApprovalRequestCreatedResult } from '@happier-dev/plugin-sdk/actions';
import { defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { collectPages, openSeoDatabase, readJsonPage } from './database.js';
import { readDeploySearchEvidence } from './gsc.js';
import { gscAccountRef } from './gscContract.js';
import { readDeployChanges } from './history.js';
import { readSite, saveSiteLearningArtifact, text } from './sites.js';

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
    const since = now - 28 * day;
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
    const labByUrl = new Map<string, Lab[]>();
    for (const run of lab) {
        const existing = labByUrl.get(run.url);
        if (existing) existing.push(run);
        else labByUrl.set(run.url, [run]);
    }

    const lines = ['# Deploy impact', '', 'The comparisons below show observed differences. Analytics conversion evidence is unavailable in this run.'];
    let changedPages = 0;
    let searchComparisons = 0;
    let labComparisons = 0;
    const readSearch = connectedAccount && deployEvidence.some(({ changed }) => changed.urls.length > 0)
        ? await readDeploySearchEvidence(site, db, connectedAccount, context) : undefined;
    for (const { deploy, changed, previous } of deployEvidence) {
        const deployDay = date(deploy.observedAt);
        lines.push('', '## ' + markdown(deploy.deploymentId) + ' · ' + deployDay);
        if (!changed.previousId || !changed.urls.length) {
            lines.push('No changed canonical pages with retained comparison evidence.');
            continue;
        }
        const search = await readSearch?.(deploy.observedAt, changed.urls).catch(error => {
            signal.throwIfAborted();
            if (!isPluginError(error)) throw error;
            return { status: 'unavailable' as const, code: error.code };
        });
        if (search?.status === 'comparable') {
            lines.push(`Search Console ${search.before.startDate} through ${search.before.endDate} versus ${search.after.startDate} through ${search.after.endDate}.`);
            if (search.incomplete) lines.push('Search Console returned only its top pages for at least one period.');
        } else if (search?.status === 'awaiting_final_data') {
            lines.push('Search Console is awaiting final data for the comparison.');
        } else if (search?.status === 'unavailable') {
            lines.push('Search Console unavailable (' + markdown(search.code) + ').');
        } else lines.push('Select a Search Console connection to compare search performance.');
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

    const insufficientSample = searchComparisons === 0 && labComparisons === 0;
    lines.push('', '## Takeaways', '',
        `Across ${changedPages} changed page observations, ${searchComparisons} had comparable search windows and ${labComparisons} had comparable lab runs.`);
    if (insufficientSample) lines.push('Insufficient sample for a comparison.');
    const result = await context.services.actions.execute('artifact.create', {
        header: { kind: 'markdown', title: 'Deploy impact · ' + site.displayName }, body: lines.join('\n'),
    }, { signal });
    if (isPluginActionApprovalRequestCreated(result)) return result;
    await saveSiteLearningArtifact(siteId, result.artifactId, context);
    return { status: 'written' as const, artifactId: result.artifactId, insufficientSample, changedPages };
}
