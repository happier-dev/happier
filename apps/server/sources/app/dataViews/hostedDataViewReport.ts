import { DatabaseStatementResultV1Schema, TELEMETRY_ANALYTICS_SCHEMAS_V1, TelemetryAnalyticsVisitMetricsV1Schema } from '@happier-dev/plugin-sdk/database';
import { isAnalyticsViewVisitMeasureV1, type AnalyticsViewSeriesMappingV1 } from '@happier-dev/database-protocol/v1';
import { projectDatabaseViewChartRows, projectNativeAnalyticsBreakdownChart,
    projectNativeAnalyticsBucketChart, projectNativeAnalyticsVisitChart } from '@happier-dev/plugins-analytics-views/view-series';
import { freezePluginDeclarativeDataNodeV1, type PluginDeclarativeDataNodeV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarativeDataV1';
import { HostedDataViewReportSnapshotV1Schema } from '@happier-dev/protocol/reports/reportSnapshotV1';
import { z } from 'zod';

import { hostedAnalyticsDigestRange, type HostedAnalyticsViewSource } from './hostedAnalyticsViewDefinition';
import type { HostedDataViewRunProjection } from './hostedDataViewEffect';
import { openHostedDataViewRunProjection, sealHostedDataViewRunProjection } from './hostedDataViewRunProjection';

type View = Readonly<{ id: string; accountId: string; revision: number; outputBytesLimit: number }>;
export type HostedReportDisplay = Readonly<
    | { kind: 'table' }
    | { kind: 'chart'; series: AnalyticsViewSeriesMappingV1 }
    | { kind: 'analytics'; definition: HostedAnalyticsViewSource }
>;

function displayChart(label: string, style: 'line' | 'bar', rows: ReadonlyArray<{ key: string; value: number; partial: boolean }>): PluginDeclarativeDataNodeV1 {
    return { kind: 'chart', label, style, data: { kind: 'value', value: [...rows] }, rows: [],
        x: { path: ['key'], type: 'string' }, y: { path: ['value'], type: 'number' },
        partial: { field: { path: ['partial'], type: 'boolean' }, label: '(to date)' } };
}

function nativeChart(definition: HostedAnalyticsViewSource, projection: unknown, scheduledFor: number) {
    const { input, operation, measure } = definition;
    const { trend, breakdown, funnelRead } = TELEMETRY_ANALYTICS_SCHEMAS_V1;
    if (operation === 'funnel' && measure === 'conversionFromStart') {
        const request = funnelRead.hostedInput.safeParse(input);
        const result = funnelRead.hostedResult.safeParse(projection);
        if (!request.success || !result.success || !request.data.bucketMs) return null;
        const { from, to } = hostedAnalyticsDigestRange(scheduledFor, request.data);
        return displayChart('Conversion from start', 'line', projectNativeAnalyticsBucketChart(result.data.conversionBuckets ?? [],
            bucket => bucket.conversionFromStart, from, to, request.data.bucketMs).rows);
    }
    if (operation === 'overview' && isAnalyticsViewVisitMeasureV1(measure)) {
        const request = TELEMETRY_ANALYTICS_SCHEMAS_V1.overview.input.safeParse(input);
        const result = TelemetryAnalyticsVisitMetricsV1Schema.safeParse(projection);
        if (!request.success || !result.success) return null;
        const { from, to } = hostedAnalyticsDigestRange(scheduledFor, request.data);
        return displayChart(measure === 'visits' ? 'Visits' : 'Bounce rate', 'line',
            projectNativeAnalyticsVisitChart(result.data, measure, from, to, request.data.bucketMs).rows);
    }
    if (measure !== 'events' && measure !== 'uniqueActors') return null;
    const label = measure === 'events' ? 'Events' : 'Unique actors';
    if (operation === 'trend') {
        const request = trend.input.safeParse(input);
        const result = trend.result.safeParse(projection);
        if (!request.success || !result.success) return null;
        const { from, to } = hostedAnalyticsDigestRange(scheduledFor, request.data);
        return displayChart(label, 'line', projectNativeAnalyticsBucketChart(result.data.buckets,
            bucket => bucket[measure], from, to, request.data.bucketMs).rows);
    }
    if (operation === 'breakdown') {
        const result = breakdown.result.safeParse(projection);
        if (!result.success) return null;
        return displayChart(label, 'bar', projectNativeAnalyticsBreakdownChart(result.data, measure).rows);
    }
    return null;
}

function databaseNode(display: Exclude<HostedReportDisplay, { kind: 'analytics' }>, projection: unknown,
    scheduledFor: number): PluginDeclarativeDataNodeV1 | null {
    const result = DatabaseStatementResultV1Schema.safeParse(projection);
    if (!result.success) return null;
    if (display.kind === 'chart') {
        const { series: mapping } = display;
        const chart = projectDatabaseViewChartRows({ mapping, observedAtMs: scheduledFor, result: result.data });
        return 'unavailable' in chart ? null : displayChart(mapping.measureColumn, 'line', chart.rows);
    }
    const { columns, rows, completeness } = result.data;
    if (!columns.length) return null;
    const tableRows = rows.map(row => Object.fromEntries(row.cells.map((cell, index) => {
        if (cell.type === 'null') return [String(index), 'NULL'];
        if (cell.type === 'binary' || (cell.type === 'partial' && cell.valueType === 'binary')) return [String(index), 'Binary value'];
        return [String(index), typeof cell.value === 'object' ? JSON.stringify(cell.value) : String(cell.value)];
    })));
    return { kind: 'table', data: { kind: 'value', value: tableRows }, rows: [],
        ...(completeness.complete ? {} : completeness.reason === 'response_envelope'
            ? { label: rows.length === 1 ? 'Only the first row' : `Only the first ${rows.length} rows` } : { incomplete: true }),
        columns: columns.map(({ name }, index) => ({ label: name || `Column ${index + 1}`,
            field: { path: [String(index)], type: 'string' } })) };
}

const DeliverableReportSchema = z.strictObject({
    projection: z.literal('displayed'),
    snapshot: HostedDataViewReportSnapshotV1Schema,
});

type Report = z.output<typeof DeliverableReportSchema>['snapshot'];

export function readHostedDataViewReport(view: View, bytes: Uint8Array<ArrayBuffer>) {
    const source = openHostedDataViewRunProjection({ accountId: view.accountId, viewId: view.id }, bytes);
    // Older queued retries can contain a snapshot frozen before the display projection was enforced.
    const stored = DeliverableReportSchema.safeParse(source?.reportSnapshot);
    if (!stored.success) return null;
    const { snapshot } = stored.data;
    return snapshot.view.id === view.id && snapshot.view.revision === view.revision ? snapshot : null;
}

/** The chat message beside the attached report; it repeats that a table was shortened. */
export function hostedDataViewDigestText({ preview: { document: { root } } }: Report) {
    const shortened = root.kind === 'table' && typeof root.label === 'string' ? root.label : null;
    return ['Scheduled Data View digest', shortened].filter(line => line !== null).join('\n');
}

/** Freeze the admitted, bounded source output through the same declarative data contract as a Board report. */
export function freezeHostedDataViewReport(view: View, scheduledFor: number,
    sourceInput: Uint8Array<ArrayBuffer> | HostedDataViewRunProjection,
    display?: HostedReportDisplay): Readonly<{ snapshot: Report; ciphertext: Uint8Array }> | null {
    const owner = { accountId: view.accountId, viewId: view.id };
    const source = sourceInput instanceof Uint8Array
        ? openHostedDataViewRunProjection(owner, sourceInput)
        : sourceInput;
    if (!source || !display) return null;
    const node = source.sourceKind === 'database_query' && display.kind !== 'analytics' ? databaseNode(display, source.projection, scheduledFor)
        : source.sourceKind === 'analytics_view' && display.kind === 'analytics' ? nativeChart(display.definition, source.projection, scheduledFor) : null;
    if (!node) return null;
    const asOf = new Date(scheduledFor).toISOString();
    const result = HostedDataViewReportSnapshotV1Schema.safeParse({
        v: 1, view: { id: view.id, revision: view.revision }, asOf,
        preview: { v: 1, asOf, provenance: [{ label: 'Hosted Data View' }],
            document: { version: 1, root: freezePluginDeclarativeDataNodeV1(node, node.data.kind === 'value' ? node.data.value : null) } },
    });
    if (!result.success) return null;
    const ciphertext = sealHostedDataViewRunProjection(owner, { ...source, reportSnapshot: { projection: 'displayed', snapshot: result.data } });
    return ciphertext.byteLength <= view.outputBytesLimit ? { snapshot: result.data, ciphertext } : null;
}
