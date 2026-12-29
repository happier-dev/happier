import { PluginError } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolUnion,
    growthPlacementHasCloudHistory, type GrowthRow } from '@happier-dev/plugin-sdk/protocol';
import type { DaemonDatabase } from '@happier-dev/plugin-sdk/storage';
import { collectPages, readJsonPage } from './database.js';
import { listCloudHistory, transferPrefix, type CloudHistoryReader } from './crawlRepository.js';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from './seoActionIds.js';
import { httpUrl, readHistoryPlacement, readSite, text, type Site } from './sites.js';

const closed = { policy: 'closed' } as const;
const formFactor = defineProtocolUnion([defineProtocolLiteral('ALL'), defineProtocolLiteral('PHONE'),
    defineProtocolLiteral('DESKTOP'), defineProtocolLiteral('TABLET')]);
const scope = defineProtocolUnion([defineProtocolLiteral('origin'), defineProtocolLiteral('url')]);
export const cwvTargetFields = { siteId: text, url: text.optional(), formFactor: formFactor.optional() };
export const cwvInput = defineProtocolObject({ ...cwvTargetFields, scope: scope.optional() }, closed);
export const labInput = defineProtocolObject({ ...cwvTargetFields, deployId: text.optional(), commitSha: text.optional(),
    runner: defineProtocolUnion([defineProtocolLiteral('local'), defineProtocolLiteral('psi')]).optional(),
}, closed);

export function cwvTarget(input: ReturnType<typeof cwvInput.parse>, site: Site) {
    const url = httpUrl(input.url ?? site.baseUrl, site.baseUrl);
    if (!url || url.origin !== new URL(site.baseUrl).origin) throw new PluginError({ code: 'seo_invalid_target_url' });
    // Vendor requests and history use the page location without query secrets.
    url.search = '';
    const factor = input.formFactor ?? 'ALL';
    const scope = input.scope ?? 'origin';
    const lab = factor === 'TABLET' ? null : {
        strategy: factor === 'DESKTOP' ? 'desktop' as const : 'mobile' as const,
        allStrategies: factor === 'ALL',
    };
    return { url, factor, scope, location: scope === 'origin' ? url.origin : url.href, lab };
}

const number = defineProtocolNumber();
const nullableNumber = defineProtocolUnion([number, defineProtocolLiteral(null)]);
const nullableText = defineProtocolUnion([text, defineProtocolLiteral(null)]);
const fieldMetrics = { lcp: nullableNumber, inp: nullableNumber, cls: nullableNumber, ttfb: nullableNumber };
const labMetrics = { lcp: nullableNumber, tbt: nullableNumber, cls: nullableNumber, fcp: nullableNumber,
    si: nullableNumber, ttfb: nullableNumber, score: nullableNumber };
const labMetricsSchema = defineProtocolObject(labMetrics, closed);
export type LabMetrics = ReturnType<typeof labMetricsSchema.parse>;
const strategy = defineProtocolUnion([defineProtocolLiteral('mobile'), defineProtocolLiteral('desktop')]);
const source = defineProtocolUnion([defineProtocolLiteral('local'), defineProtocolLiteral('psi')]);
const labRunFields = { id: text, url: text, source, strategy, deployId: nullableText, commitSha: nullableText.optional(),
    observedAt: number, metrics: labMetricsSchema, lcpElement: nullableText,
    diagnostics: defineProtocolArray(defineProtocolObject({ id: text, savingsMs: number }, closed)),
    payloadSummary: defineProtocolObject({ auditCount: number, version: nullableText }, closed) };
const labRunSchema = defineProtocolObject(labRunFields, closed);
export type LabRun = ReturnType<typeof labRunSchema.parse>;
const labDiffSchema = defineProtocolObject({ previousDeployId: nullableText, previousRunId: text, metrics: labMetricsSchema }, closed);
export type LabDiff = ReturnType<typeof labDiffSchema.parse>;
const labHistorySchema = defineProtocolObject({ ...labRunFields,
    diff: defineProtocolUnion([labDiffSchema, defineProtocolLiteral(null)]) }, closed);
export type LabHistory = ReturnType<typeof labHistorySchema.parse>;
export type CwvPeriod = { start: string; end: string; lcp: number | null; inp: number | null; cls: number | null; ttfb: number | null };

const fieldRow = defineProtocolObject({ site_id: text, scope, location: text, form_factor: formFactor,
    period_start: text, period_end: text, ...fieldMetrics }, closed);
const labRow = defineProtocolObject({ site_id: text, id: text, url: text, source, strategy,
    deploy_id: nullableText, observed_at: number, value: text }, closed);
type SpeedTable = 'cwv_crux_weekly' | 'cwv_lab_runs';

function transferredRow<T extends { site_id: string }>(item: GrowthRow, table: SpeedTable, siteId: string,
    schema: { parse(value: unknown): T }) {
    if (item.kind !== 'seoHistory' || item.value.table !== table) throw new PluginError({ code: 'seo_history_row_invalid' });
    const row = schema.parse(item.value.row);
    if (row.site_id !== siteId) throw new PluginError({ code: 'seo_history_row_invalid' });
    return row;
}

export function readCloudLabSample(item: GrowthRow, siteId: string): LabHistory {
    const row = transferredRow(item, 'cwv_lab_runs', siteId, labRow);
    return labHistorySchema.parse(JSON.parse(row.value));
}

function descending(left: string, right: string) {
    return left === right ? 0 : left < right ? 1 : -1;
}

export async function readCloudLabHistory(service: CloudHistoryReader, siteId: string, signal: AbortSignal,
    include: (row: Pick<ReturnType<typeof labRow.parse>, 'url' | 'strategy' | 'deploy_id'>) => boolean): Promise<LabHistory[]> {
    const rows = await listCloudHistory(service, siteId, 'seoHistory', signal, transferPrefix('cwv_lab_runs'));
    try {
        return rows.flatMap(item => {
            const row = transferredRow(item, 'cwv_lab_runs', siteId, labRow);
            return include(row) ? [labHistorySchema.parse(JSON.parse(row.value))] : [];
        }).sort((a, b) => b.observedAt - a.observedAt || descending(a.id, b.id));
    } catch {
        throw new PluginError({ code: 'seo_history_row_invalid' });
    }
}

type FieldTarget = Pick<ReturnType<typeof cwvTarget>, 'scope' | 'location' | 'factor'>;

export function readMachineCruxPeriods(db: DaemonDatabase, siteId: string, { scope, location, factor }: FieldTarget, signal: AbortSignal) {
    return collectPages<CwvPeriod>(last => readJsonPage(db, `
        SELECT period_end,json_object('start',period_start,'end',period_end,'lcp',lcp,'inp',inp,'cls',cls,'ttfb',ttfb) AS value
        FROM cwv_crux_weekly WHERE site_id=? AND scope=? AND location=? AND form_factor=? AND (? IS NULL OR period_end<?)
    `, [siteId, scope, location, factor, last?.end ?? null, last?.end ?? null], 'period_end DESC', signal));
}

export async function readCloudCruxPeriods(service: CloudHistoryReader, siteId: string, { scope, location, factor }: FieldTarget,
    signal: AbortSignal) {
    const fieldRows = await listCloudHistory(service, siteId, 'seoHistory', signal, transferPrefix('cwv_crux_weekly', siteId, scope, location, factor));
    try {
        const field: CwvPeriod[] = fieldRows.map(item => {
            const row = transferredRow(item, 'cwv_crux_weekly', siteId, fieldRow);
            if (row.scope !== scope || row.location !== location || row.form_factor !== factor) {
                throw new PluginError({ code: 'seo_history_row_invalid' });
            }
            return { start: row.period_start, end: row.period_end, lcp: row.lcp, inp: row.inp, cls: row.cls, ttfb: row.ttfb };
        });
        field.sort((a, b) => descending(a.end, b.end));
        return field;
    } catch {
        throw new PluginError({ code: 'seo_history_row_invalid' });
    }
}

async function readCloudCwv(input: ReturnType<typeof cwvInput.parse>, site: Site, service: CloudHistoryReader, signal: AbortSignal) {
    const { url, factor, scope, location, lab: labSelection } = cwvTarget(input, site);
    const [field, lab] = await Promise.all([
        readCloudCruxPeriods(service, site.id, { factor, scope, location }, signal),
        labSelection ? readCloudLabHistory(service, site.id, signal, row =>
            row.url === url.href && (labSelection.allStrategies || row.strategy === labSelection.strategy)) : [],
    ]);
    return { scope, formFactor: factor, field, lab };
}

export async function readPlacedCwv(input: ReturnType<typeof cwvInput.parse>, context: PluginAccountActionContext) {
    const { value: site } = await readSite(input.siteId, context);
    const { service, placement } = await readHistoryPlacement(input.siteId, context);
    if (growthPlacementHasCloudHistory(placement)) return readCloudCwv(input, site, service, context.signal);
    return context.services.actions.execute({ pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.cwvReadLocal }, input, {
        signal: context.signal, machineId: placement?.placement.kind === 'machine' ? placement.placement.machineId : site.homeMachineId,
    });
}
