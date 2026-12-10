const CWV_UTF8_DECODER = new TextDecoder();
import { randomUUID } from 'node:crypto';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { publicCrawlConnection } from './crawlTransport.js';
import { collectPages, insertSeoRows, openSeoDatabase, readJsonPage } from './database.js';
import { evidence } from './html.js';
import { readLabDeploy } from './history.js';
import { collectLocalLighthouse, type LabStrategy } from './localLighthouse.js';
import { httpUrl, readSite, text, writeSiteHistory } from './sites.js';

export const CRUX_ORIGIN = 'https://chromeuxreport.googleapis.com';
export const PSI_ORIGIN = 'https://www.googleapis.com';
const formFactor = defineProtocolUnion([defineProtocolLiteral('ALL'), defineProtocolLiteral('PHONE'),
    defineProtocolLiteral('DESKTOP'), defineProtocolLiteral('TABLET')]);
const fields = { siteId: text, url: text.optional(), formFactor: formFactor.optional() };
const closed = { policy: 'closed' } as const;
export const cwvInput = defineProtocolObject({ ...fields,
    scope: defineProtocolUnion([defineProtocolLiteral('origin'), defineProtocolLiteral('url')]).optional(),
}, closed);
export const labInput = defineProtocolObject({ ...fields, deployId: text.optional(), commitSha: text.optional(),
    runner: defineProtocolUnion([defineProtocolLiteral('local'), defineProtocolLiteral('psi')]).optional(),
}, closed);

const fieldMetrics = {
    lcp: 'largest_contentful_paint', inp: 'interaction_to_next_paint', cls: 'cumulative_layout_shift', ttfb: 'experimental_time_to_first_byte',
} as const;
const labMetrics = {
    lcp: 'largest-contentful-paint', tbt: 'total-blocking-time', cls: 'cumulative-layout-shift',
    fcp: 'first-contentful-paint', si: 'speed-index', ttfb: 'server-response-time',
} as const;
type LabMetrics = Record<keyof typeof labMetrics | 'score', number | null>;
const object = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const numeric = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const metricValue = (value: unknown) => numeric(typeof value === 'string' && value.trim() ? Number(value) : value);

async function target(input: ReturnType<typeof cwvInput.parse>, context: PluginInvocationContext) {
    const { value: site } = await readSite(input.siteId, context, true);
    const url = httpUrl(input.url ?? site.baseUrl, site.baseUrl);
    if (!url || url.origin !== new URL(site.baseUrl).origin) throw new PluginError({ code: 'seo_invalid_target_url' });
    // Search vendors receive only the public page location.
    url.search = '';
    return { url, site, factor: input.formFactor ?? 'ALL' };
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

function cruxPeriods(body: Uint8Array) {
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

type CruxSyncResult = { status: 'unavailable'; cause: 'crux_key_required' }
    | { status: 'rate_limited' | 'no_field_data' }
    | { status: 'synced'; periods: number };

export async function syncCrux(input: ReturnType<typeof cwvInput.parse>, context: PluginInvocationContext, publish: (id: string) => void): Promise<CruxSyncResult> {
    const { url, site, factor } = await target(input, context);
    const scope = input.scope ?? 'origin';
    const location = scope === 'origin' ? url.origin : url.href;
    const key = process.env.HAPPIER_SEO_CRUX_API_KEY?.trim();
    if (!key) return { status: 'unavailable' as const, cause: 'crux_key_required' };
    const { signal, services } = context;
    await requirePublic(url, signal);
    const response = await services.http.request({
        url: CRUX_ORIGIN + '/v1/records:queryHistoryRecord',
        method: 'POST', redirect: 'error', headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify({ [scope]: location, metrics: Object.values(fieldMetrics),
            ...(factor === 'ALL' ? {} : { formFactor: factor }) })),
    }, { signal });
    if (response.status === 429) return { status: 'rate_limited' as const };
    if (response.status === 404) return { status: 'no_field_data' as const };
    if (response.status !== 200) throw new PluginError({ code: 'crux_unavailable' });
    const periods = cruxPeriods(response.body);
    if (!periods.some(period => [period.lcp, period.inp, period.cls, period.ttfb].some(value => value !== null))) {
        return { status: 'no_field_data' as const };
    }
    const db = await openSeoDatabase(context);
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
type LabRun = ReturnType<typeof labReport> & {
    id: string; url: string; strategy: LabStrategy; deployId: string | null; commitSha?: string | null; observedAt: number; source: 'psi' | 'local';
};

type LabDiff = { previousDeployId: string | null; previousRunId: string; metrics: Record<string, number | null> };
type LabResult = { status: 'unavailable'; cause: 'managed_lab_runner_unavailable' | 'unsupported_lab_form_factor' }
    | { status: 'rate_limited' }
    | { status: 'measured'; run: LabRun; diff: LabDiff | null };

export async function runLab(input: ReturnType<typeof labInput.parse>, context: PluginInvocationContext, publish: (id: string) => void): Promise<LabResult> {
    const { url, site, factor } = await target(input, context);
    if (factor === 'TABLET') return { status: 'unavailable' as const, cause: 'unsupported_lab_form_factor' };
    const { signal, services } = context;
    const strategy = factor === 'DESKTOP' ? 'desktop' : 'mobile';
    const db = await openSeoDatabase(context);
    const deploy = await readLabDeploy(site, input.deployId, db, signal);
    const source = input.runner ?? 'psi';
    let report: ReturnType<typeof labReport>;
    if (source === 'local') {
        const reports = await collectLocalLighthouse(url, strategy, signal);
        if (!reports) return { status: 'unavailable', cause: 'managed_lab_runner_unavailable' };
        report = medianLabReport(reports);
    } else {
        await requirePublic(url, signal);
        const endpoint = new URL('/pagespeedonline/v5/runPagespeed', PSI_ORIGIN);
        endpoint.search = new URLSearchParams({ url: url.href, strategy, category: 'performance' }).toString();
        const key = process.env.HAPPIER_SEO_PSI_API_KEY?.trim();
        const response = await services.http.request({ url: endpoint.href, method: 'GET', redirect: 'error',
            ...(key ? { headers: { 'x-goog-api-key': key } } : {}) }, { signal });
        if (response.status === 429) return { status: 'rate_limited' };
        if (response.status !== 200) throw new PluginError({ code: 'psi_unavailable' });
        report = labReport(object(JSON.parse(CWV_UTF8_DECODER.decode(response.body))).lighthouseResult);
    }
    const run: LabRun = { ...report, id: randomUUID(), url: url.href, source, strategy,
        ...deploy, commitSha: input.commitSha ?? deploy.commitSha, observedAt: Date.now() };
    const diff = await writeSiteHistory(site.id, context, () => db.transaction(async tx => {
        const [prior] = run.deployId ? await tx.query<{ value: string }>(
            'SELECT value FROM cwv_lab_runs WHERE site_id=? AND url=? AND source=? AND strategy=? AND deploy_id<>? ORDER BY observed_at DESC,id DESC LIMIT 1',
            [site.id, run.url, run.source, run.strategy, run.deployId], { signal },
        ) : [];
        const baseline = prior && JSON.parse(prior.value) as LabRun;
        const diff: LabDiff | null = baseline ? { previousDeployId: baseline.deployId, previousRunId: baseline.id,
            metrics: Object.fromEntries((Object.keys(run.metrics) as (keyof LabMetrics)[]).map(metric => {
                const before = baseline.metrics[metric];
                const after = run.metrics[metric];
                return [metric, typeof before === 'number' && after !== null ? after - before : null];
            })) } : null;
        await tx.execute('INSERT INTO cwv_lab_runs VALUES (?,?,?,?,?,?,?,?)',
            [run.id, site.id, run.url, run.source, strategy, run.deployId, run.observedAt, JSON.stringify({ ...run, diff })], { signal });
        return diff;
    }, { signal }));
    publish(site.id);
    return { status: 'measured' as const, run, diff };
}

export async function readCwv(input: ReturnType<typeof cwvInput.parse>, context: PluginInvocationContext) {
    const { site, url, factor } = await target(input, context);
    const { signal } = context;
    const db = await openSeoDatabase(context);
    const scope = input.scope ?? 'origin';
    const field = await collectPages<ReturnType<typeof cruxPeriods>[number]>(last => readJsonPage(db, `
        SELECT period_end,json_object('start',period_start,'end',period_end,'lcp',lcp,'inp',inp,'cls',cls,'ttfb',ttfb) AS value
        FROM cwv_crux_weekly WHERE site_id=? AND scope=? AND location=? AND form_factor=? AND (? IS NULL OR period_end<?)
    `, [site.id, scope, scope === 'origin' ? url.origin : url.href, factor, last?.end ?? null, last?.end ?? null], 'period_end DESC', signal));
    const lab = await collectPages<LabRun & { diff: LabDiff | null }>(last => readJsonPage(db,
        'SELECT observed_at,id,value FROM cwv_lab_runs WHERE site_id=? AND url=? AND (? IS NULL OR strategy=?) AND (? IS NULL OR (observed_at,id)<(?,?))',
        [site.id, url.href, factor === 'ALL' ? null : factor, factor === 'DESKTOP' ? 'desktop' : 'mobile',
            last?.id ?? null, last?.observedAt ?? null, last?.id ?? null], 'observed_at DESC,id DESC', signal));
    return { scope, formFactor: factor, field, lab: factor === 'TABLET' ? [] : lab };
}
