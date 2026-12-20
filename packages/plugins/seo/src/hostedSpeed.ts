import { randomUUID } from 'node:crypto';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import type { GrowthRow, GrowthSpeedInput, GrowthSpeedResult } from '@happier-dev/plugin-sdk/protocol';
import { cloudCrawlHeaders, seoHistoryRowId, type CloudHistoryReader } from './crawlRepository.js';
import { compareLabRuns, currentCruxPeriodEnd, fetchCruxHistory, fetchPsiReport } from './cwv.js';
import { readCloudLabHistory, type LabRun } from './cwvHistory.js';
import { httpUrl } from './sites.js';

type SpeedSample = Extract<GrowthRow, { kind: 'seoHistory' }>;

export async function measureHostedSpeed({
    siteId, input, key, request, history, persist, signal,
}: {
    siteId: string;
    input: GrowthSpeedInput;
    key: string;
    request: HttpService['request'];
    history: CloudHistoryReader;
    persist: (rows: readonly SpeedSample[]) => Promise<void>;
    signal: AbortSignal;
}): Promise<GrowthSpeedResult> {
    const url = httpUrl(input.url);
    if (!url) throw new PluginError({ code: 'seo_invalid_target_url' });
    url.search = '';
    if (input.vendor === 'crux') {
        const { scope, formFactor } = input;
        const location = scope === 'origin' ? url.origin : url.href;
        const currentId = seoHistoryRowId('cwv_crux_weekly', siteId, scope, location, formFactor, currentCruxPeriodEnd(Date.now()));
        const [current] = await history.listSiteRows(siteId, 'seoHistory', { take: 1, idPrefix: currentId }, { signal });
        if (current?.id === currentId) return { status: 'up_to_date' };
        const result = await fetchCruxHistory({ url, scope, formFactor, key, request, signal });
        if (result.status !== 'synced') return { status: result.status };
        await persist(result.periods.map(({ start, end, ...metrics }) => ({
            kind: 'seoHistory', id: seoHistoryRowId('cwv_crux_weekly', siteId, scope, location, formFactor, end),
            value: { table: 'cwv_crux_weekly', row: { site_id: siteId, scope, location, form_factor: formFactor,
                period_start: start, period_end: end, ...metrics } },
        })));
        return { status: 'synced', periods: result.periods.length };
    }

    if (input.formFactor === 'TABLET') return { status: 'unavailable', cause: 'unsupported_lab_form_factor' };
    const strategy = input.formFactor === 'DESKTOP' ? 'desktop' : 'mobile';
    const result = await fetchPsiReport({ url, strategy, key, request, signal });
    if (result.status !== 'measured') return result;
    const deployments = (await cloudCrawlHeaders(history, siteId, signal))
        .map(({ row }) => row)
        .filter(row => row.environment_id === input.environmentId && row.deployment_id !== null)
        .sort((a, b) => (b.deployment_observed_at ?? b.started_at) - (a.deployment_observed_at ?? a.started_at));
    const selected = input.deployId ? deployments.findIndex(row => row.deployment_id === input.deployId) : 0;
    const deploy = deployments[selected];
    const previous = deploy && deployments.slice(selected + 1).find(row => row.deployment_id !== deploy.deployment_id);
    const run: LabRun = { ...result.report, id: randomUUID(), url: url.href, source: 'psi', strategy,
        deployId: input.deployId ?? deploy?.deployment_id ?? null,
        commitSha: input.commitSha ?? deploy?.commit_sha ?? null, observedAt: Date.now() };
    const baseline = previous && (await readCloudLabHistory(history, siteId, signal, row =>
        row.url === run.url && row.strategy === run.strategy && row.deploy_id === previous.deployment_id))
        .find(row => row.source === 'psi');
    const diff = baseline ? compareLabRuns(run, baseline) : null;
    const sample: SpeedSample = { kind: 'seoHistory', id: seoHistoryRowId('cwv_lab_runs', run.id),
        value: { table: 'cwv_lab_runs', row: { site_id: siteId, id: run.id, url: run.url,
            source: run.source, strategy, deploy_id: run.deployId, observed_at: run.observedAt,
            value: JSON.stringify({ ...run, diff }) } } };
    await persist([sample]);
    return { status: 'measured', sample };
}
