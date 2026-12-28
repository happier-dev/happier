import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import type { DatabaseCellV1, DatabaseFailureV1, DatabaseOperationResultV1, DatabaseStatementCostV1 } from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { PluginDynamicResourceRuntime } from '@happier-dev/plugin-sdk/resources';
import {
    definePluginDeclarativeDocumentV1,
    MAX_PLUGIN_DECLARATIVE_DOCUMENT_PLAIN_VALUES_V1,
    MAX_PLUGIN_DECLARATIVE_DOCUMENT_RESOURCE_BYTES_V1,
    PLUGIN_DECLARATIVE_DOCUMENT_CONTENT_TYPE_V1,
    type PluginUiDeclarativeNodeV2,
} from '@happier-dev/plugin-sdk/ui';
import { ANALYTICS_VIEWS_PLUGIN_ID, ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEW_OPEN_ACTION_ID } from './actionIds.js';
import { AnalyticsViewWidgetCaptureInputV1Schema, AnalyticsViewWidgetInputV1Schema } from './viewInput.js';
import type { AnalyticsViewSeriesMappingV1 } from './viewContract.js';
import { databaseViewQueryFailure, openAnalyticsViewAction, type AnalyticsViewDetail } from './viewDetail.js';
import { collectorViewUnavailable, type readProductAnalyticsChart } from './viewProductAnalytics.js';
import { projectDatabaseViewChart } from './viewChart.js';

const columnKey = (index: number) => `c${index}`;
const readAction = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.read };

/** Exact UTF-8 byte length of JSON.stringify(value) with a zero-allocation fast path for plain ASCII strings. */
function jsonStringUtf8Bytes(value: string): number {
    for (let i = 0; i < value.length; i += 1) {
        const code = value.charCodeAt(i);
        if (code < 0x20 || code === 0x22 || code === 0x5c || code >= 0x80) {
            return Buffer.byteLength(JSON.stringify(value));
        }
    }
    return value.length + 2;
}

function displayCell(cell: DatabaseCellV1): string {
    if (cell.type === 'null') return 'NULL';
    if (cell.type === 'binary' || (cell.type === 'partial' && cell.valueType === 'binary')) return 'Binary value';
    return String(cell.value);
}

function widgetDocument(children: PluginUiDeclarativeNodeV2[]) {
    return { version: 1 as const, root: { kind: 'stack' as const, gap: 'medium' as const, children } };
}

function documentBudget(document: ReturnType<typeof widgetDocument>) {
    let values = 0;
    const framing = JSON.stringify(document, (_key, value: unknown) => {
        values++;
        return value;
    });
    const bytesRemaining = MAX_PLUGIN_DECLARATIVE_DOCUMENT_RESOURCE_BYTES_V1 - Buffer.byteLength(framing);
    const valuesRemaining = MAX_PLUGIN_DECLARATIVE_DOCUMENT_PLAIN_VALUES_V1 - values;
    if (bytesRemaining < 0 || valuesRemaining < 0) {
        throw new PluginError({ code: 'analytics_view_widget_document_limit' });
    }
    return { bytesRemaining, valuesRemaining };
}

type AnalyticsViewChart = Readonly<{
    style: 'line' | 'bar';
    rows: ReadonlyArray<{ key: string; value: number; partial: boolean }>;
    hasMore: boolean;
}>;

/** `axis` is what the View maps on x: a period of time, or a breakdown by category (which can be names). */
function renderChart(title: PluginUiDeclarativeNodeV2, about: readonly PluginUiDeclarativeNodeV2[], label: string, chart: AnalyticsViewChart, axis: 'period' | 'category') {
    const rows: Array<AnalyticsViewChart['rows'][number]> = [];
    const partial = chart.rows.some(row => row.partial);
    // Reserve room for the source coverage label before filling rows.
    const more: PluginUiDeclarativeNodeV2 = { kind: 'text', text: chart.hasMore
        ? 'More results are available from the source.' : 'Some results are unavailable.' };
    const children: PluginUiDeclarativeNodeV2[] = [title, {
        kind: 'chart', label, style: chart.style,
        data: { kind: 'value', value: { rows } }, rows: ['rows'],
        x: { path: ['key'], type: 'string', ...(axis === 'period' ? { period: true as const } : {}) }, y: { path: ['value'], type: 'number' },
        ...(partial ? { partial: { field: { path: ['partial'], type: 'boolean' as const }, label: '(to date)' } } : {}),
    }, more, ...about];
    const document = widgetDocument(children);
    let { bytesRemaining, valuesRemaining } = documentBudget(document);
    for (const point of chart.rows) {
        const values = 4;
        // Exact UTF-8 byte length of JSON.stringify({ key, value, partial }):
        // {"key": (7) + keyBytes + ,"value": (9) + valueBytes + ,"partial": (11) + (4|5) + } (1) = 28 + ...
        const valueBytes = Number.isFinite(point.value) ? String(point.value).length : 4;
        const bytes = 28 + jsonStringUtf8Bytes(point.key) + valueBytes + (point.partial ? 4 : 5) + Number(rows.length !== 0);
        if (values > valuesRemaining || bytes > bytesRemaining) break;
        rows.push(point);
        valuesRemaining -= values;
        bytesRemaining -= bytes;
    }
    if (!chart.hasMore && rows.length === chart.rows.length) children.splice(children.indexOf(more), 1);
    return definePluginDeclarativeDocumentV1(document);
}

type ProductChart = Extract<Awaited<ReturnType<typeof readProductAnalyticsChart>>, { chart: AnalyticsViewChart }>;
const productMeasureLabels = {
    events: 'Events',
    uniqueActors: 'Unique visitors',
    visits: 'Visits',
    bounceRate: 'Bounce rate',
    conversionFromStart: 'Conversion rate',
} satisfies Record<ProductChart['measure'], string>;

/** The document is written once for every reader, so its time names the zone it is written in. */
const observationTime = new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'short', year: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' });

function addSourceObservation(children: PluginUiDeclarativeNodeV2[], observedAtMs?: number, sourceRevision?: number) {
    if (sourceRevision !== undefined) children.push({ kind: 'status', label: 'Saved query revision', value: String(sourceRevision) });
    if (observedAtMs !== undefined) children.push({ kind: 'status', label: 'Data as of', value: observationTime.format(observedAtMs).replaceAll('\u202f', ' ') });
    return {
        ...(sourceRevision === undefined ? {} : { sourceRevision }),
        ...(observedAtMs === undefined ? {} : { observedAtMs }),
    };
}

function renderAnalyticsViewResource(detailPage: boolean): PluginDynamicResourceRuntime {
    const readResource: PluginDynamicResourceRuntime['read'] = async ({ context, readAction: read, signal }) => {
        const input = AnalyticsViewWidgetCaptureInputV1Schema.parse(context.kind === 'surface' ? context.launchInput : null);
        const { pricing, parameters, ...viewBinding } = input;
        const openView: PluginUiDeclarativeNodeV2[] = detailPage ? [] : [{
            kind: 'action', action: ANALYTICS_VIEW_OPEN_ACTION_ID, label: openAnalyticsViewAction.title, variant: 'secondary',
            input: { ...viewBinding, ...(parameters === undefined ? {} : { parameters: [...parameters] }) },
        }];
        function resourceContent(document: ReturnType<typeof definePluginDeclarativeDocumentV1>, detail: AnalyticsViewDetail,
            canEditChart = false, failureCode?: typeof databaseViewQueryFailure.code) {
            return JSON.stringify(detailPage ? { document, detail, ...(canEditChart ? { canEditChart } : {}),
                ...(failureCode === undefined ? {} : { failureCode }) } : document);
        }
        const outcome = await read(readAction, { ...viewBinding, ...(parameters === undefined ? {} : { parameters }),
            ...(pricing === undefined ? {} : { pricing }), includeTrust: true }, { signal });
        if (!outcome.ok) {
            throw new PluginError({
                code: outcome.errorCode,
                message: outcome.error,
                details: outcome.details === undefined ? undefined : projectNativeJsonValueForTransport(outcome.details),
                failureCause: outcome.failureCause,
                effectAttempted: outcome.effectAttempted,
            });
        }
        const value = outcome.result;
        if (isPluginActionApprovalRequestCreated(value)) {
            throw new PluginError({ code: 'analytics_view_source_approval_required', details: value });
        }
        if (pricing?.kind === 'estimate' && value !== null && typeof value === 'object'
            && 'kind' in value && value.kind === 'source-estimate') return JSON.stringify(value);
        if (value !== null && typeof value === 'object' && 'ok' in value && value.ok === false) {
            const { cost: _cost, sourceBillingOperand: _operand, ...failure } =
                value as DatabaseFailureV1 & { cost?: DatabaseStatementCostV1; sourceBillingOperand?: unknown };
            throw new PluginError({ code: failure.code, details: failure });
        }
        if (value && typeof value === 'object' && 'unavailable' in value && value.unavailable === collectorViewUnavailable
            && 'title' in value && typeof value.title === 'string') {
            const document = definePluginDeclarativeDocumentV1(widgetDocument([
                { kind: 'text', text: value.title },
                { kind: 'status', label: 'Unavailable', value: 'The Collector is on another Machine.', tone: 'warning' },
                ...openView,
            ]));
            return resourceContent(document, { sourceKind: 'product-analytics', dimensions: [] });
        }
        if (value && typeof value === 'object' && 'chart' in value && 'title' in value
            && 'source' in value && 'measure' in value && typeof value.title === 'string') {
            const { chart, measure, source, observedAtMs } = value as ProductChart;
            const { query } = source;
            const about: PluginUiDeclarativeNodeV2[] = [{ kind: 'text', text: 'Source: Product Analytics' }];
            const observation = addSourceObservation(about, observedAtMs);
            const document = renderChart({ kind: 'text', text: value.title }, [...about, ...openView], productMeasureLabels[measure], chart, query.operation === 'breakdown' ? 'category' : 'period');
            if (!detailPage) return JSON.stringify(document);
            return resourceContent(document, {
                sourceKind: source.kind, dimensions: query.operation === 'breakdown' ? [query.input.dimension.kind] : ['period'],
                period: { from: query.input.since, to: query.input.until },
                environmentId: query.input.environmentId,
                chartSelection: { style: chart.style, measure }, ...observation,
            });
        }
        if (!value || typeof value !== 'object' || !('title' in value) || typeof value.title !== 'string') {
            throw new PluginError({ code: 'analytics_view_invalid_source_result' });
        }
        // The View Read Action forwards Workbench's validated result or its projected chart.
        const result = 'result' in value ? value.result as DatabaseOperationResultV1 : undefined;
        if (result?.ok && result.operation !== 'statement.run') throw new PluginError({ code: 'analytics_view_invalid_source_result' });

        const title: PluginUiDeclarativeNodeV2 = { kind: 'text', text: value.title };
        // Where the data comes from and how far to trust it reads under the data itself.
        const about: PluginUiDeclarativeNodeV2[] = [{ kind: 'text', text: 'Source: Database query' }];
        if ('trustStatus' in value && typeof value.trustStatus === 'string') {
            const status = value.trustStatus;
            about.push({ kind: 'status', label: 'Query trust', value: status.charAt(0).toUpperCase() + status.slice(1),
                ...(status === 'draft' ? { tone: 'warning' as const } : {}) });
        }
        const mapping = 'chartSeries' in value ? value.chartSeries as AnalyticsViewSeriesMappingV1 : undefined;
        const canEditChart = 'canEditChart' in value && value.canEditChart === true;
        if (result?.ok === false) {
            if (mapping && result.code === databaseViewQueryFailure.code) {
                return resourceContent(definePluginDeclarativeDocumentV1(widgetDocument([
                    { kind: 'state', state: 'error', title: databaseViewQueryFailure.title },
                    ...(canEditChart ? openView : []),
                ])), {
                    sourceKind: 'database-query', dimensions: [], period: input.range,
                    ...(canEditChart ? { chartSelection: { style: 'line', measure: mapping.measureColumn } } : {}),
                }, canEditChart, result.code);
            }
            if (!('cost' in result)) throw new PluginError({ code: result.code, details: result });
            const { cost: _cost, ...failure } = result;
            throw new PluginError({ code: failure.code, details: failure });
        }
        const observedAtMs = 'observedAtMs' in value && typeof value.observedAtMs === 'number' ? value.observedAtMs : undefined;
        const sourceRevision = result?.provenance?.savedQuery.revision
            ?? ('sourceRevision' in value && typeof value.sourceRevision === 'number' ? value.sourceRevision : undefined);
        const observation = addSourceObservation(about, observedAtMs, detailPage ? sourceRevision : undefined);
        const completeness = result?.completeness ?? ('completeness' in value
            ? value.completeness as NonNullable<typeof result>['completeness'] : undefined);
        if (completeness?.complete === false) about.unshift({ kind: 'text', text: 'Some results are unavailable.' });
        about.push(...openView);
        if (mapping && observedAtMs !== undefined) {
            const projection = 'chart' in value ? { chart: value.chart as AnalyticsViewChart }
                : 'chartUnavailable' in value ? { chartUnavailable: value.chartUnavailable }
                : result && projectDatabaseViewChart({ mapping, range: input.range, observedAtMs, result });
            if (projection) {
                const document = projection.chart ? renderChart(title, about, mapping.measureColumn, projection.chart, 'period')
                    : definePluginDeclarativeDocumentV1(widgetDocument([
                        title, { kind: 'status', label: 'Unavailable', value: 'Some results are unavailable.', tone: 'warning' },
                        ...about,
                    ]));
                return resourceContent(document, {
                    sourceKind: 'database-query', dimensions: ['period'], period: input.range,
                    ...(projection.chart || canEditChart ? { chartSelection: { style: 'line', measure: mapping.measureColumn } } : {}),
                    ...observation,
                }, canEditChart);
            }
        }
        if (!result) throw new PluginError({ code: 'analytics_view_invalid_source_result' });
        const displayed: Array<{ table: Extract<PluginUiDeclarativeNodeV2, { kind: 'table' }>; rows: Array<Record<string, string>>; statement: typeof result.results[number] }> = [];
        for (const statement of result.results) {
            if (statement.columns.length === 0) continue;
            const rows: Array<Record<string, string>> = [];
            const table = {
                kind: 'table',
                data: { kind: 'value', value: { rows } },
                rows: ['rows'],
                columns: statement.columns.map((column, index) => ({
                    label: column.name || `Column ${index + 1}`,
                    field: { path: [columnKey(index)], type: 'string' as const },
                })),
                incomplete: true,
            } satisfies Extract<PluginUiDeclarativeNodeV2, { kind: 'table' }>;
            displayed.push({ table, rows, statement });
        }
        const document = widgetDocument([title, ...displayed.map(({ table }) => table), ...about]);
        let { bytesRemaining, valuesRemaining } = documentBudget(document);
        for (const { table, rows, statement } of displayed) {
            const keys = Array.from({ length: statement.columns.length }, (_, index) => columnKey(index));
            for (const row of statement.rows) {
                const cellCount = row.cells.length;
                // Each added row contributes one object and one scalar per cell.
                const values = 1 + cellCount;
                if (values > valuesRemaining) break;
                const cells: Record<string, string> = {};
                let bytes = 2 + Number(rows.length !== 0);
                for (let index = 0; index < cellCount; index += 1) {
                    const key = index < keys.length ? keys[index]! : columnKey(index);
                    const text = displayCell(row.cells[index]!);
                    cells[key] = text;
                    // "key":<json-text> plus a comma before every entry after the first.
                    bytes += (index > 0 ? 1 : 0) + key.length + 3 + jsonStringUtf8Bytes(text);
                }
                if (bytes > bytesRemaining) break;
                bytesRemaining -= bytes;
                valuesRemaining -= values;
                rows.push(cells);
            }
            // An omitted flag saves bytes while preserving source and presentation incompleteness.
            if (statement.completeness.complete && rows.length === statement.rows.length) delete table.incomplete;
        }
        return resourceContent(definePluginDeclarativeDocumentV1(document), {
            sourceKind: 'database-query', dimensions: [], period: input.range, ...observation,
        });
    };
    return {
        read: readResource,
        observe(invalidate, { context, observeAction, signal }) {
            const input = AnalyticsViewWidgetInputV1Schema.parse(context.kind === 'surface' ? context.launchInput : null);
            return observeAction(readAction, { ...input, includeTrust: true }, invalidate, { signal });
        },
    };
}

export const analyticsViewDocumentResource = {
    source: 'dynamic', kind: 'config', contentType: PLUGIN_DECLARATIVE_DOCUMENT_CONTENT_TYPE_V1,
    maxBytes: MAX_PLUGIN_DECLARATIVE_DOCUMENT_RESOURCE_BYTES_V1, scope: 'surface', execution: { target: 'daemon' },
    runtime: renderAnalyticsViewResource(false),
} as const;

export const analyticsViewDetailResource = {
    source: 'dynamic', kind: 'config', contentType: 'application/json', scope: 'surface', execution: { target: 'daemon' },
    runtime: renderAnalyticsViewResource(true),
} as const;
