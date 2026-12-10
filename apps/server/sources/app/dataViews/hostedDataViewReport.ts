import { DatabaseStatementResultV1Schema, TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/plugin-sdk/database';
import { freezePluginDeclarativeDataNodeV1, type PluginDeclarativeDataNodeV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarativeDataV1';
import { HostedDataViewReportSnapshotV1Schema } from '@happier-dev/protocol/reports/reportSnapshotV1';
import { WorkflowMetricSeriesV1Schema } from '@happier-dev/protocol/workflows/workflowMetricSeriesV1';

import { openHostedDataViewRunProjection, sealHostedDataViewRunProjection } from './hostedDataViewRunProjection';

type View = Readonly<{ id: string; accountId: string; revision: number; outputBytesLimit: number }>;

function readDisplayRows(source: NonNullable<ReturnType<typeof openHostedDataViewRunProjection>>) {
    if (source.sourceKind === 'database_query') {
        const result = DatabaseStatementResultV1Schema.safeParse(source.projection);
        if (!result.success) return null;
        return {
            labels: result.data.columns.map(column => column.name),
            rows: result.data.rows.map(row => row.cells.map(cell => {
                if (cell.type === 'null') return 'NULL';
                if (cell.type === 'binary' || (cell.type === 'partial' && cell.valueType === 'binary')) return 'Binary value';
                return typeof cell.value === 'object' ? JSON.stringify(cell.value) : String(cell.value);
            })),
        };
    }
    const { trend, breakdown, retention, funnel } = TELEMETRY_ANALYTICS_SCHEMAS_V1;
    const matches = trend.result.safeParse(source.projection);
    if (matches.success) return { labels: ['Period', 'Events', 'Unique actors'],
        rows: matches.data.buckets.map(row => [new Date(row.at).toISOString(), String(row.events), String(row.uniqueActors ?? '—')]) };
    const breakdownResult = breakdown.result.safeParse(source.projection);
    if (breakdownResult.success) return { labels: ['Value', 'Events', 'Unique actors'],
        rows: breakdownResult.data.rows.map(row => [row.key, String(row.events), String(row.uniqueActors ?? '—')]) };
    const retentionResult = retention.result.safeParse(source.projection);
    if (retentionResult.success) return { labels: ['Cohort', 'Actors', 'Day', 'Retained actors', 'Rate'],
        rows: retentionResult.data.cohorts.flatMap(cohort => cohort.retention.map(point => [
            new Date(cohort.at).toISOString(), String(cohort.actors), String(point.dayOffset),
            String(point.actors ?? '—'), String(point.rate ?? '—'),
        ])) };
    const funnelResult = funnel.result.safeParse(source.projection);
    if (funnelResult.success) return { labels: ['Event', 'Actors', 'Conversion', 'Drop-off', 'Median seconds'],
        rows: funnelResult.data.steps.map(row => [row.event, String(row.actors), String(row.conversionFromStart),
            String(row.dropoffFromPrevious), String(row.medianSecondsFromPrevious ?? '—')]) };
    return null;
}

type Report = NonNullable<ReturnType<typeof readHostedDataViewReport>>;

export function readHostedDataViewReport(view: View, bytes: Uint8Array<ArrayBuffer>) {
    const source = openHostedDataViewRunProjection({ accountId: view.accountId, viewId: view.id }, bytes);
    const snapshot = HostedDataViewReportSnapshotV1Schema.safeParse(source?.reportSnapshot);
    return snapshot.success && snapshot.data.view.id === view.id && snapshot.data.view.revision === view.revision ? snapshot.data : null;
}

/** Freeze the admitted, bounded source output through the same declarative data contract as a Board report. */
export function freezeHostedDataViewReport(view: View, scheduledFor: number,
    sourceBytes: Uint8Array<ArrayBuffer>, metricSeries?: unknown): Readonly<{ snapshot: Report; ciphertext: Uint8Array }> | null {
    const owner = { accountId: view.accountId, viewId: view.id };
    const source = openHostedDataViewRunProjection(owner, sourceBytes);
    if (!source) return null;
    const asOf = new Date(scheduledFor).toISOString();
    const series = WorkflowMetricSeriesV1Schema.safeParse(metricSeries);
    let node: PluginDeclarativeDataNodeV1;
    if (series.success && series.data.periods.length) {
        const rows = series.data.periods.map(({ period, value }) => ({ period: new Date(period.from).toISOString(), value }));
        node = { kind: 'chart', label: 'Data View series', style: 'line', data: { kind: 'value', value: rows }, rows: [],
            x: { path: ['period'], type: 'string' }, y: { path: ['value'], type: 'number' } };
    } else {
        const table = readDisplayRows(source);
        if (!table || !table.labels.length) return null;
        node = { kind: 'table', data: { kind: 'value', value: table.rows.map(row => Object.fromEntries(row.map((cell, index) => [String(index), cell]))) },
            rows: [], columns: table.labels.map((label, index) => ({ label: label || `Column ${index + 1}`,
                field: { path: [String(index)], type: 'string' } })) };
    }
    const result = HostedDataViewReportSnapshotV1Schema.safeParse({
        v: 1, view: { id: view.id, revision: view.revision }, asOf,
        preview: { v: 1, asOf, provenance: [{ label: 'Hosted Data View' }],
            document: { version: 1, root: freezePluginDeclarativeDataNodeV1(node, node.data.kind === 'value' ? node.data.value : null) } },
    });
    if (!result.success) return null;
    const ciphertext = sealHostedDataViewRunProjection(owner, { ...source, reportSnapshot: result.data });
    return ciphertext.byteLength <= view.outputBytesLimit ? { snapshot: result.data, ciphertext } : null;
}
