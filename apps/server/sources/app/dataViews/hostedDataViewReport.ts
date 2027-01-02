import { DatabaseStatementResultV1Schema, TELEMETRY_ANALYTICS_SCHEMAS_V1, TelemetryAnalyticsVisitMetricsV1Schema } from '@happier-dev/plugin-sdk/database';
import { isAnalyticsViewVisitMeasureV1, type AnalyticsViewSeriesMappingV1 } from '@happier-dev/database-protocol/v1';
import { projectDatabaseViewChartRows, projectNativeAnalyticsBreakdownChart,
    projectNativeAnalyticsBucketChart, projectNativeAnalyticsVisitChart } from '@happier-dev/plugins-analytics-views/view-series';
import { freezePluginDeclarativeDataNodeV1, type PluginDeclarativeDataNodeV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarativeDataV1';
import { HostedDataViewReportSnapshotV1Schema } from '@happier-dev/protocol/reports/reportSnapshotV1';
import { z } from 'zod';

import { hostedAnalyticsDigestRange, type HostedAnalyticsViewSource } from './hostedAnalyticsViewDefinition';
import type { HostedDatabaseViewDefinition } from './hostedDatabaseViewDefinition';
import { hostedDataViewProjectionBytes, type HostedDataViewRunProjection } from './hostedDataViewEffect';
import { openHostedDataViewRunProjection, sealHostedDataViewRunProjection } from './hostedDataViewRunProjection';

type View = Readonly<{ id: string; accountId: string; revision: number; outputBytesLimit: number }>;
export type HostedReportDisplay = Readonly<
    | { kind: 'table' }
    | { kind: 'chart'; series: AnalyticsViewSeriesMappingV1 }
    | { kind: 'analytics'; definition: HostedAnalyticsViewSource }
>;

export function selectHostedDatabaseReportDisplay({ reportTable, series }: HostedDatabaseViewDefinition): HostedReportDisplay | undefined {
    if (reportTable === true && !series) return { kind: 'table' };
    if (series && reportTable === undefined) return { kind: 'chart', series };
}

export async function renderHostedDataViewAttachment(snapshot: Report) {
    const { renderReportSnapshotHtml } = await import('@/app/reports/reportHtmlRenderer');
    const rendered = await renderReportSnapshotHtml(snapshot);
    let html = rendered.html;
    // The existing renderer returns mail CIDs. Telegram downloads one standalone document.
    for (const attachment of rendered.attachments) {
        html = html.replace(`src="cid:${attachment.cid}"`,
            `src="data:${attachment.mime};base64,${Buffer.from(attachment.bytes).toString('base64')}"`);
    }
    return { filename: 'data-view-digest.html', mime: 'text/html', bytes: new TextEncoder().encode(html) };
}

function displayChart(label: string, style: 'line' | 'bar', rows: ReadonlyArray<{ key: string; value: number; partial: boolean }>): PluginDeclarativeDataNodeV1 {
    return { kind: 'chart', label, style, data: { kind: 'value', value: [...rows] }, rows: [],
        x: { path: ['key'], type: 'string' }, y: { path: ['value'], type: 'number' },
        partial: { field: { path: ['partial'], type: 'boolean' }, label: '(to date)' } };
}

function nativeChart(definition: HostedAnalyticsViewSource, projection: unknown, scheduledFor: number) {
    const { input, operation, measure } = definition;
    const { trend, breakdown, funnelRead } = TELEMETRY_ANALYTICS_SCHEMAS_V1;
    // The rows were read for the scheduled occurrence; the saved dates only give its length.
    const occurrence = (saved: Readonly<{ since: number; until: number }>) => {
        const { from, to } = hostedAnalyticsDigestRange(scheduledFor, saved);
        return { since: from, until: to, observedAtMs: scheduledFor };
    };
    if (operation === 'funnel' && measure === 'conversionFromStart') {
        const request = funnelRead.hostedInput.safeParse(input);
        const result = funnelRead.hostedResult.safeParse(projection);
        if (!request.success || !result.success || !request.data.bucketMs) return null;
        return displayChart('Conversion from start', 'line', projectNativeAnalyticsBucketChart(result.data.conversionBuckets ?? [],
            bucket => bucket.conversionFromStart, { ...occurrence(request.data), bucketMs: request.data.bucketMs }).rows);
    }
    if (operation === 'overview' && isAnalyticsViewVisitMeasureV1(measure)) {
        const request = TELEMETRY_ANALYTICS_SCHEMAS_V1.overview.input.safeParse(input);
        const result = TelemetryAnalyticsVisitMetricsV1Schema.safeParse(projection);
        if (!request.success || !result.success) return null;
        return displayChart(measure === 'visits' ? 'Visits' : 'Bounce rate', 'line',
            projectNativeAnalyticsVisitChart(result.data, measure, { ...occurrence(request.data), bucketMs: request.data.bucketMs }).rows);
    }
    if (measure !== 'events' && measure !== 'uniqueActors') return null;
    const label = measure === 'events' ? 'Events' : 'Unique actors';
    if (operation === 'trend') {
        const request = trend.input.safeParse(input);
        const result = trend.result.safeParse(projection);
        if (!request.success || !result.success) return null;
        return displayChart(label, 'line', projectNativeAnalyticsBucketChart(result.data.buckets,
            bucket => bucket[measure], { ...occurrence(request.data), bucketMs: request.data.bucketMs,
                retainedSince: result.data.retainedSince }, measure === 'events').rows);
    }
    if (operation === 'breakdown') {
        const result = breakdown.result.safeParse(projection);
        if (!result.success) return null;
        const { rows, hasMore } = projectNativeAnalyticsBreakdownChart(result.data, measure);
        return displayChart(hasMore ? `${label} (only the first ${rows.length})` : label, 'bar', rows);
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
        return [String(index), String(cell.value)];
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
    return readHostedDataViewDisplayedSnapshot(view, source?.reportSnapshot);
}

export function readHostedDataViewDisplayedSnapshot(view: Pick<View, 'id' | 'revision'>, projection: unknown): Report | null {
    // Older queued retries can contain a snapshot frozen before the display projection was enforced.
    const stored = DeliverableReportSchema.safeParse(projection);
    if (!stored.success) return null;
    const { snapshot } = stored.data;
    return snapshot.view.id === view.id && snapshot.view.revision === view.revision ? snapshot : null;
}

/** The chat message beside the attached report; it repeats the title that says when rows were left out. */
export function hostedDataViewDigestText({ preview: { document: { root } } }: Report) {
    const title = 'label' in root && typeof root.label === 'string' ? root.label : null;
    return ['Scheduled Data View digest', title].filter(line => line !== null).join('\n');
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
    const reportSnapshot = projectHostedDataViewReport(view, scheduledFor, source, display);
    if (!reportSnapshot) return null;
    const { sourceKind, projection, sourceRevision } = source;
    const ciphertext = sealHostedDataViewRunProjection(owner, { sourceKind, projection, sourceRevision, reportSnapshot });
    return { snapshot: reportSnapshot.snapshot, ciphertext };
}

/** The bounded, displayed snapshot used by both hosted execution placements. */
export function projectHostedDataViewReport(view: Omit<View, 'accountId'>, scheduledFor: number,
    { sourceKind, projection, sourceRevision }: HostedDataViewRunProjection,
    display: HostedReportDisplay): z.output<typeof DeliverableReportSchema> | null {
    if (hostedDataViewProjectionBytes({ sourceKind, projection, sourceRevision }) > view.outputBytesLimit) return null;
    const node = sourceKind === 'database_query' && display.kind !== 'analytics' ? databaseNode(display, projection, scheduledFor)
        : sourceKind === 'analytics_view' && display.kind === 'analytics' ? nativeChart(display.definition, projection, scheduledFor) : null;
    if (!node) return null;
    const asOf = new Date(scheduledFor).toISOString();
    const result = HostedDataViewReportSnapshotV1Schema.safeParse({
        v: 1, view: { id: view.id, revision: view.revision }, asOf,
        preview: { v: 1, asOf, provenance: [{ label: 'Hosted Data View' }],
            document: { version: 1, root: freezePluginDeclarativeDataNodeV1(node, node.data.kind === 'value' ? node.data.value : null) } },
    });
    if (!result.success) return null;
    const reportSnapshot = { projection: 'displayed', snapshot: result.data } as const;
    return Buffer.byteLength(JSON.stringify(reportSnapshot)) <= view.outputBytesLimit ? reportSnapshot : null;
}
