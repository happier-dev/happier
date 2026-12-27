import { randomUUID } from 'node:crypto';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { publicCrawlConnection } from './crawlTransport.js';
import { cwvInput, cwvTarget, labInput, type CwvPeriod, type LabDiff, type LabHistory, type LabMetrics, type LabRun } from './cwvHistory.js';
import { collectPages, insertSeoRows, openSeoDatabase, readJsonPage } from './database.js';
import { evidence } from './pageEvidence.js';
import { readLabDeploy } from './history.js';
import { collectLocalLighthouse, type LabStrategy, type LocalLabMissing } from './localLighthouse.js';
import { readSite, writeSiteHistory } from './sites.js';

export const CRUX_ORIGIN = 'https://chromeuxreport.googleapis.com';
export const PSI_ORIGIN = 'https://www.googleapis.com';
const CWV_UTF8_DECODER = new TextDecoder();

const fieldMetrics = {
    lcp: 'largest_contentful_paint', inp: 'interaction_to_next_paint', cls: 'cumulative_layout_shift', ttfb: 'experimental_time_to_first_byte',
} as const;
const labMetrics = {
    lcp: 'largest-contentful-paint', tbt: 'total-blocking-time', cls: 'cumulative-layout-shift',
    fcp: 'first-contentful-paint', si: 'speed-index', ttfb: 'server-response-time',
} as const;
const object = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const numeric = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const metricValue = (value: unknown) => numeric(typeof value === 'string' && value.trim() ? Number(value) : value);

async function target(input: ReturnType<typeof cwvInput.parse>, context: PluginInvocationContext) {
    const { value: site } = await readSite(input.siteId, context, true);
    return { ...cwvTarget(input, site), site };
}

async function requirePublic(url: URL, signal: AbortSignal) {
    signal.throwIfAborted();
    await publicCrawlConnection(url);
    signal.throwIfAborted();
}

function date(value: unknown) {
    const { year, month, day } = object(value);
    if (typeof year !== 'number' || typeof month !== 'number' || typeof day !== 'number') return null;
    const iso = [String(year).padStart(4, '0'), String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-');
    const time = Date.parse(iso);
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === iso ? iso : null;
}

function cruxPeriods(body: Uint8Array): CwvPeriod[] {
    const record = object(object(JSON.parse(CWV_UTF8_DECODER.decode(body))).record);
    if (!Array.isArray(record.collectionPeriods)) throw new PluginError({ code: 'invalid_provider_response' });
    const metrics = object(record.metrics);
    const points = Object.values(fieldMetrics).map(id => object(object(metrics[id]).percentilesTimeseries).p75s);
    return record.collectionPeriods.flatMap((period: unknown, i: number) => {
        const start = date(object(period).firstDate);
        const end = date(object(period).lastDate);
        if (!start || !end || Date.parse(end) - Date.parse(start) !== 27 * 86_400_000) {
            throw new PluginError({ code: 'invalid_provider_response' });
        }
        const values = points.map(series => Array.isArray(series) ? metricValue(series[i]) : null);
        return [{ start, end, lcp: values[0], inp: values[1], cls: values[2], ttfb: values[3] }];
    });
}

// The weekly CrUX history release is Monday 04:00 UTC, covering through Saturday.
export function currentCruxPeriodEnd(now: number) {
    const release = new Date(now - 4 * 60 * 60 * 1000);
    const daysSinceMonday = (release.getUTCDay() + 6) % 7;
    release.setUTCDate(release.getUTCDate() - daysSinceMonday - 2);
    return release.toISOString().slice(0, 10);
}

type CruxSyncResult = { status: 'unavailable'; cause: 'crux_key_required' }
    | { status: 'rate_limited' | 'no_field_data' | 'up_to_date' }
    | { status: 'synced'; periods: number };

type CruxMeasurement = { status: 'rate_limited' | 'no_field_data' }
    | { status: 'synced'; periods: CwvPeriod[] };

export async function fetchCruxHistory(input: Readonly<{
    url: URL; scope: 'origin' | 'url'; formFactor: string; key: string;
    request: HttpService['request']; signal: AbortSignal;
}>): Promise<CruxMeasurement> {
    const { url, scope, formFactor, key, request, signal } = input;
    await requirePublic(url, signal);
    const response = await request({
        url: CRUX_ORIGIN + '/v1/records:queryHistoryRecord',
        method: 'POST', redirect: 'error', headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify({ [scope]: scope === 'origin' ? url.origin : url.href, metrics: Object.values(fieldMetrics),
            ...(formFactor === 'ALL' ? {} : { formFactor }) })),
    }, { signal });
    if (response.status === 429) return { status: 'rate_limited' };
    if (response.status === 404) return { status: 'no_field_data' };
    if (response.status !== 200) throw new PluginError({ code: 'crux_unavailable' });
    const periods = cruxPeriods(response.body);
    if (!periods.some(period => [period.lcp, period.inp, period.cls, period.ttfb].some(value => value !== null))) {
        return { status: 'no_field_data' };
    }
    return { status: 'synced', periods };
}

export async function syncCrux(input: ReturnType<typeof cwvInput.parse>, context: PluginInvocationContext, publish: (id: string) => void): Promise<CruxSyncResult> {
    const { url, site, factor, scope, location } = await target(input, context);
    const key = process.env.HAPPIER_SEO_CRUX_API_KEY?.trim();
    if (!key) return { status: 'unavailable', cause: 'crux_key_required' };
    const { signal, services, invokedAtMs } = context;
    const db = await openSeoDatabase(context);
    const [current] = await db.query<{ period_end: string }>(
        `SELECT period_end FROM cwv_crux_weekly WHERE site_id=? AND scope=? AND location=? AND form_factor=? AND period_end=?`,
        [site.id, scope, location, factor, currentCruxPeriodEnd(invokedAtMs)], { signal });
    if (current) return { status: 'up_to_date' };
    const result = await fetchCruxHistory({ url, scope, formFactor: factor, key,
        request: services.http.request.bind(services.http), signal });
    if (result.status !== 'synced') return result;
    const { periods } = result;
    await writeSiteHistory(site.id, context, () => db.transaction(tx => insertSeoRows(tx, 'cwv_crux_weekly',
        periods.map(period => [site.id, scope, location, factor, period.start, period.end, period.lcp, period.inp, period.cls, period.ttfb]), signal,
        'ON CONFLICT(site_id,scope,location,form_factor,period_end) DO UPDATE SET period_start=excluded.period_start,lcp=excluded.lcp,inp=excluded.inp,cls=excluded.cls,ttfb=excluded.ttfb'),
    { signal }));
    publish(site.id);
    return { status: 'synced' as const, periods: periods.length };
}

function labReport(value: unknown) {
    const report = object(value);
    const audits = object(report.audits);
    const audit = (id: string) => object(audits[id]);
    const metric = (id: string) => numeric(audit(id).numericValue);
    const metrics: LabMetrics = { lcp: metric(labMetrics.lcp), tbt: metric(labMetrics.tbt), cls: metric(labMetrics.cls),
        fcp: metric(labMetrics.fcp), si: metric(labMetrics.si), ttfb: metric(labMetrics.ttfb),
        score: numeric(object(object(report.categories).performance).score) };
    if (Object.values(metrics).every(metric => metric === null)) throw new PluginError({ code: 'invalid_provider_response' });
    const lcpDetails = object(audit('largest-contentful-paint-element').details);
    const entries = Array.isArray(lcpDetails.items) ? lcpDetails.items : [];
    const nested = entries.flatMap(entry => {
        const item = object(entry);
        const details = object(item.details);
        return Array.isArray(details.items) ? details.items : [item];
    });
    const lcpElement = nested.map(item => object(object(item).node).selector)
        .find((selector): selector is string => typeof selector === 'string');
    const diagnostics = Object.entries(audits).flatMap(([id, entry]) => {
        const auditEntry = object(entry);
        const details = object(auditEntry.details);
        const savings = numeric(details.overallSavingsMs);
        return savings !== null && savings > 0 ? [{ id, savingsMs: savings }] : [];
    }).sort((a, b) => b.savingsMs - a.savingsMs).slice(0, 5);
    return { metrics, lcpElement: evidence(lcpElement), diagnostics,
        payloadSummary: { auditCount: Object.keys(audits).length,
            version: typeof report.lighthouseVersion === 'string' ? evidence(report.lighthouseVersion) : null } };
}
function medianLabReport(values: unknown[]) {
    const reports = values.map(labReport);
    // Keep diagnostics together from the middle-scoring pass. Each metric has its own median.
    const ordered = [...reports].sort((a, b) => (a.metrics.score ?? -1) - (b.metrics.score ?? -1));
    const representative = ordered[Math.floor(ordered.length / 2)]!;
    const metrics = { ...representative.metrics };
    for (const key of Object.keys(metrics) as (keyof LabMetrics)[]) {
        const samples = reports.map(report => report.metrics[key]).filter((sample): sample is number => sample !== null)
            .sort((a, b) => a - b);
        metrics[key] = samples.length === reports.length ? samples[Math.floor(samples.length / 2)]! : null;
    }
    return { ...representative, metrics };
}
export function compareLabRuns(run: LabRun, baseline: LabRun): LabDiff {
    const metrics = { ...run.metrics };
    for (const key of Object.keys(metrics) as (keyof LabMetrics)[]) {
        const before = baseline.metrics[key];
        const after = run.metrics[key];
        metrics[key] = typeof before === 'number' && after !== null ? after - before : null;
    }
    return { previousDeployId: baseline.deployId, previousRunId: baseline.id, metrics };
}

export async function fetchPsiReport(input: Readonly<{
    url: URL; strategy: LabStrategy; key?: string; request: HttpService['request']; signal: AbortSignal;
}>) {
    const { url, strategy, key, request, signal } = input;
    await requirePublic(url, signal);
    const endpoint = new URL('/pagespeedonline/v5/runPagespeed', PSI_ORIGIN);
    endpoint.search = new URLSearchParams({ url: url.href, strategy, category: 'performance' }).toString();
    const response = await request({ url: endpoint.href, method: 'GET', redirect: 'error',
        ...(key ? { headers: { 'x-goog-api-key': key } } : {}) }, { signal });
    if (response.status === 429) return { status: 'rate_limited' } as const;
    if (response.status !== 200) throw new PluginError({ code: 'psi_unavailable' });
    return { status: 'measured', report: labReport(object(JSON.parse(CWV_UTF8_DECODER.decode(response.body))).lighthouseResult) } as const;
}

type LabResult = { status: 'unavailable'; cause: LocalLabMissing | 'psi_key_required' | 'site_address_disallowed' | 'unsupported_lab_form_factor' }
    | { status: 'rate_limited' }
    | { status: 'measured'; run: LabRun; diff: LabDiff | null };

export async function runLab(input: ReturnType<typeof labInput.parse>, context: PluginInvocationContext, publish: (id: string) => void): Promise<LabResult> {
    const { url, site, lab } = await target(input, context);
    if (!lab) return { status: 'unavailable' as const, cause: 'unsupported_lab_form_factor' };
    const { signal, services } = context;
    const { strategy } = lab;
    const db = await openSeoDatabase(context);
    const { deployId, commitSha, previousDeployId } = await readLabDeploy(site, input.deployId, db, signal);
    const source = input.runner ?? 'psi';
    let report: ReturnType<typeof labReport>;
    if (source === 'local') {
        const local = await collectLocalLighthouse(url, strategy, signal, services);
        if ('missing' in local) return { status: 'unavailable', cause: local.missing };
        report = medianLabReport(local.reports);
    } else {
        const key = process.env.HAPPIER_SEO_PSI_API_KEY?.trim();
        const result = await fetchPsiReport({ url, strategy, key,
            request: services.http.request.bind(services.http), signal }).catch((error: unknown) => {
            if (error instanceof PluginError && error.code === 'site_address_disallowed') return 'site_address_disallowed' as const;
            throw error;
        });
        // Google can't open an address only this computer or its network reaches; its own Chrome can.
        if (result === 'site_address_disallowed') return { status: 'unavailable', cause: result };
        // Google gives a call without a key no quota, so waiting never helps it.
        if (result.status === 'rate_limited') return key ? result : { status: 'unavailable', cause: 'psi_key_required' };
        report = result.report;
    }
    const run: LabRun = { ...report, id: randomUUID(), url: url.href, source, strategy,
        deployId, commitSha: input.commitSha ?? commitSha, observedAt: Date.now() };
    const diff = await writeSiteHistory(site.id, context, () => db.transaction(async tx => {
        const [prior] = previousDeployId ? await tx.query<{ value: string }>(
            'SELECT value FROM cwv_lab_runs WHERE site_id=? AND url=? AND source=? AND strategy=? AND deploy_id=? ORDER BY observed_at DESC,id DESC LIMIT 1',
            [site.id, run.url, run.source, run.strategy, previousDeployId], { signal },
        ) : [];
        const baseline = prior && JSON.parse(prior.value) as LabRun;
        const diff = baseline ? compareLabRuns(run, baseline) : null;
        await tx.execute('INSERT INTO cwv_lab_runs VALUES (?,?,?,?,?,?,?,?)',
            [run.id, site.id, run.url, run.source, strategy, run.deployId, run.observedAt, JSON.stringify({ ...run, diff })], { signal });
        return diff;
    }, { signal }));
    publish(site.id);
    return { status: 'measured' as const, run, diff };
}

export async function readCwv(input: ReturnType<typeof cwvInput.parse>, context: PluginInvocationContext) {
    const { site, url, factor, scope, location, lab: labSelection } = await target(input, context);
    const { signal } = context;
    const db = await openSeoDatabase(context);
    const field = await collectPages<CwvPeriod>(last => readJsonPage(db, `
        SELECT period_end,json_object('start',period_start,'end',period_end,'lcp',lcp,'inp',inp,'cls',cls,'ttfb',ttfb) AS value
        FROM cwv_crux_weekly WHERE site_id=? AND scope=? AND location=? AND form_factor=? AND (? IS NULL OR period_end<?)
    `, [site.id, scope, location, factor, last?.end ?? null, last?.end ?? null], 'period_end DESC', signal));
    const lab = labSelection ? await collectPages<LabHistory>(last => readJsonPage(db,
        'SELECT observed_at,id,value FROM cwv_lab_runs WHERE site_id=? AND url=? AND (? IS NULL OR strategy=?) AND (? IS NULL OR (observed_at,id)<(?,?))',
        [site.id, url.href, labSelection.allStrategies ? null : labSelection.strategy, labSelection.strategy,
            last?.id ?? null, last?.observedAt ?? null, last?.id ?? null], 'observed_at DESC,id DESC', signal)) : [];
    return { scope, formFactor: factor, field, lab };
}
