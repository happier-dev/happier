import { ANALYTICS_DIRECT_SOURCE_KEY } from '@happier-dev/analytics/attribution';
import {
    ANALYTICS_VIEW_HOSTED_DETAIL_RESOURCE_ID_V1, ANALYTICS_VIEW_HOSTED_DOCUMENT_RESOURCE_ID_V1, AnalyticsViewRevisionV1Schema,
} from '@happier-dev/database-protocol/v1';
import type { PluginContributionRef } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { databaseStatementTable, databaseStatementTableRow, measureDatabaseStatementTableJson, type DatabaseCellV1, type DatabaseCompletenessV1, type DatabaseFailureV1, type DatabaseOperationResultV1, type DatabaseStatementCostV1 } from '@happier-dev/plugin-sdk/database';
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
import { ANALYTICS_VIEWS_PLUGIN_ID, ANALYTICS_VIEW_ACTION_IDS } from './actionIds.js';
import { AnalyticsViewWidgetCaptureInputV1Schema, AnalyticsViewWidgetInputV1Schema } from './viewInput.js';
import { analyticsViewAccountExecution } from './viewAccountActions.js';
import type { AnalyticsViewSeriesMappingV1 } from './viewContract.js';
import { databaseViewQueryFailure, type AnalyticsViewDetail } from './viewDetail.js';
import { collectorViewUnavailable, type readProductAnalyticsChart } from './viewProductAnalytics.js';
import { projectDatabaseViewChart } from './viewChart.js';
import type { AnalyticsViewPage } from './viewPage.js';
import { projectDatabaseViewChartRows } from './viewSeries.js';
import {
    addSourceObservation, databaseViewAbout, incompleteViewRows, isCutAnswer, openViewNodes,
    viewTableCursor, viewTablePageInput, viewTableStatement, widgetDocument,
} from './viewTable.js';

const columnKey = (index: number) => `c${index}`;
const readView = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.read };
const readHostedView = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.readHosted };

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

function documentBudget(document: ReturnType<typeof widgetDocument>) {
    const framing = measureDatabaseStatementTableJson(document);
    const bytesRemaining = MAX_PLUGIN_DECLARATIVE_DOCUMENT_RESOURCE_BYTES_V1 - framing.bytes;
    const valuesRemaining = MAX_PLUGIN_DECLARATIVE_DOCUMENT_PLAIN_VALUES_V1 - framing.values;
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
function chartNode(label: string, style: AnalyticsViewChart['style'], rows: AnalyticsViewChart['rows'], partial: boolean, axis: 'period' | 'category') {
    return {
        kind: 'chart', label, style,
        data: { kind: 'value', value: { rows: rows as AnalyticsViewChart['rows'][number][] } }, rows: ['rows'],
        x: { path: ['key'], type: 'string', ...(axis === 'period' ? { period: true as const } : {}) }, y: { path: ['value'], type: 'number' },
        ...(partial ? { partial: { field: { path: ['partial'], type: 'boolean' as const }, label: '(to date)' } } : {}),
    } satisfies PluginUiDeclarativeNodeV2;
}

const directSourceLabel = { key: 'plugins.analyticsViews.category.direct', fallback: 'Direct' } as const;

function renderChart(title: PluginUiDeclarativeNodeV2, about: readonly PluginUiDeclarativeNodeV2[], label: string, chart: AnalyticsViewChart,
    axis: 'period' | 'category' | 'referrer',
    noticeFirst: boolean,
    statementCompleteness?: DatabaseCompletenessV1,
    resultCompleteness?: DatabaseCompletenessV1,
) {
    const resultIncomplete = resultCompleteness?.complete === false;
    const statementIncomplete = statementCompleteness?.complete === false;
    const cut = isCutAnswer(resultIncomplete ? resultCompleteness : statementCompleteness);
    const sourceHasMore = !resultIncomplete && (statementIncomplete ? statementCompleteness.reason === 'page' : chart.hasMore);
    const rows: Array<AnalyticsViewChart['rows'][number] & { categoryLabel?: typeof directSourceLabel }> = [];
    const partial = chart.rows.some(row => row.partial);
    // Reserve room for the source coverage label before filling rows.
    const more: PluginUiDeclarativeNodeV2 = sourceHasMore
        ? { kind: 'text', text: 'More results are available from the source.' } : incompleteViewRows(cut);
    const node = chartNode(label, chart.style, rows, partial, axis === 'period' ? 'period' : 'category');
    // A card may show nothing below its chart without scrolling. The saved page places the sentence itself.
    const children: PluginUiDeclarativeNodeV2[] = [title, ...(noticeFirst ? [more, node] : [node, more]), ...about];
    const document = widgetDocument(children);
    let { bytesRemaining, valuesRemaining } = documentBudget(document);
    for (const point of chart.rows) {
        if (axis === 'referrer' && point.key === ANALYTICS_DIRECT_SOURCE_KEY) {
            const labeled = { ...point, categoryLabel: directSourceLabel };
            const { bytes, values } = measureDatabaseStatementTableJson(labeled);
            const rowBytes = bytes + Number(rows.length !== 0);
            if (values > valuesRemaining || rowBytes > bytesRemaining) break;
            rows.push(labeled);
            valuesRemaining -= values;
            bytesRemaining -= rowBytes;
            continue;
        }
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
    const whole = !resultIncomplete && !statementIncomplete && !sourceHasMore && rows.length === chart.rows.length;
    if (whole) children.splice(children.indexOf(more), 1);
    return {
        document: definePluginDeclarativeDocumentV1(document),
        page: { data: 1, ...(whole ? {} : { notice: sourceHasMore ? 'moreAtSource' as const : cut ? 'cut' as const : 'incomplete' as const }) },
    };
}

/** A result of days with one number each reads as a line first. Every row is in it, or there is no line. */
function dayChart(result: Extract<DatabaseOperationResultV1, { operation: 'statement.run' }>['results'][number], observedAtMs: number) {
    if (!result.completeness.complete || result.columns.length !== 2 || result.rows.length < 2) return undefined;
    for (const [period, measure] of [[0, 1], [1, 0]] as const) {
        const measureColumn = result.columns[measure]!.name;
        const projection = projectDatabaseViewChartRows({
            mapping: { periodColumn: result.columns[period]!.name, measureColumn, granularity: 'day' }, observedAtMs, result,
        });
        if ('rows' in projection && projection.rows.length === result.rows.length) {
            return chartNode(measureColumn, 'line', projection.rows, projection.rows.some(row => row.partial), 'period');
        }
    }
    return undefined;
}

/** Puts that line above its table when the document has room for it; answers how many nodes it added. */
function addDayChart(document: ReturnType<typeof widgetDocument>, statement: Parameters<typeof dayChart>[0], observedAtMs: number) {
    const chart = dayChart(statement, observedAtMs);
    if (!chart) return 0;
    const size = measureDatabaseStatementTableJson(chart);
    const { bytesRemaining, valuesRemaining } = documentBudget(document);
    if (size.bytes + 1 > bytesRemaining || size.values > valuesRemaining) return 0;
    document.root.children.splice(1, 0, chart);
    return 1;
}

type ProductChart = Extract<Awaited<ReturnType<typeof readProductAnalyticsChart>>, { chart: AnalyticsViewChart }>;
const productMeasureLabels = {
    events: 'Events',
    uniqueActors: 'Unique visitors',
    visits: 'Visits',
    bounceRate: 'Bounce rate',
    conversionFromStart: 'Conversion rate',
} satisfies Record<ProductChart['measure'], string>;

function renderAnalyticsViewResource(detailPage: boolean, readAction: PluginContributionRef): PluginDynamicResourceRuntime {
    const readResource: PluginDynamicResourceRuntime['read'] = async ({ context, readAction: read, signal }) => {
        const input = AnalyticsViewWidgetCaptureInputV1Schema.parse(context.kind === 'surface' ? context.launchInput : null);
        const { pricing, page: tablePage, ...viewBinding } = input;
        const openView = openViewNodes(viewBinding, detailPage);
        function resourceContent(document: ReturnType<typeof definePluginDeclarativeDocumentV1>, page: AnalyticsViewPage, detail: AnalyticsViewDetail,
            canEditChart = false, failureCode?: typeof databaseViewQueryFailure.code) {
            return JSON.stringify(detailPage ? { document, page, detail, ...(canEditChart ? { canEditChart } : {}),
                ...(failureCode === undefined ? {} : { failureCode }), ...(watchable === undefined ? {} : { watchable }) } : document);
        }
        const outcome = await read(readAction, { ...viewBinding, ...(tablePage ? { page: tablePage } : {}),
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
        const watchable = value && typeof value === 'object' && 'watchable' in value && typeof value.watchable === 'boolean'
            ? value.watchable : undefined;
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
            return resourceContent(document, { title: value.title, data: 0, notice: 'collectorElsewhere' }, { sourceKind: 'product-analytics', dimensions: [] });
        }
        if (value && typeof value === 'object' && 'chart' in value && 'title' in value
            && 'source' in value && 'measure' in value && typeof value.title === 'string') {
            const { chart, measure, source, observedAtMs } = value as ProductChart;
            const { query } = source;
            const about: PluginUiDeclarativeNodeV2[] = [{ kind: 'text', text: 'Source: Product Analytics' }];
            const observation = addSourceObservation(about, observedAtMs);
            const axis = query.operation !== 'breakdown' ? 'period' : query.input.dimension.kind === 'referrer' ? 'referrer' : 'category';
            const { document, page } = renderChart({ kind: 'text', text: value.title }, [...about, ...openView], productMeasureLabels[measure], chart, axis, !detailPage);
            if (!detailPage) return JSON.stringify(document);
            return resourceContent(document, { title: value.title, ...page }, {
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
        const status = 'trustStatus' in value && typeof value.trustStatus === 'string' ? value.trustStatus : undefined;
        const about = databaseViewAbout(status);
        const named = { title: value.title, ...(status === undefined ? {} : { trustStatus: status }) };
        const mapping = 'chartSeries' in value ? value.chartSeries as AnalyticsViewSeriesMappingV1 : undefined;
        const canEditChart = 'canEditChart' in value && value.canEditChart === true;
        if (result?.ok === false) {
            if (mapping && result.code === databaseViewQueryFailure.code) {
                return resourceContent(definePluginDeclarativeDocumentV1(widgetDocument([
                    { kind: 'state', state: 'error', title: databaseViewQueryFailure.title },
                    ...(canEditChart ? openView : []),
                ])), { ...named, data: 0 }, {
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
        const incomplete = completeness?.complete === false;
        about.push(...openView);
        if (mapping && observedAtMs !== undefined) {
            const projection = 'chart' in value ? {
                chart: value.chart as AnalyticsViewChart,
                statementCompleteness: 'statementCompleteness' in value ? value.statementCompleteness as DatabaseCompletenessV1 : undefined,
            }
                : 'chartUnavailable' in value ? { chartUnavailable: value.chartUnavailable }
                : result && projectDatabaseViewChart({ mapping, range: input.range, observedAtMs, result });
            if (projection) {
                const { document, page } = projection.chart
                    ? renderChart(title, about, mapping.measureColumn, projection.chart, 'period', !detailPage, projection.statementCompleteness, completeness)
                    : { page: { data: 0, notice: 'unavailable' as const }, document: definePluginDeclarativeDocumentV1(widgetDocument([
                        title, { kind: 'status', label: 'Unavailable', value: 'Some results are unavailable.', tone: 'warning' },
                        ...about,
                    ])) };
                return resourceContent(document, { ...named, ...(incomplete ? { notice: 'incomplete' as const } : {}), ...page }, {
                    sourceKind: 'database-query', dimensions: ['period'], period: input.range,
                    ...(projection.chart || canEditChart ? { chartSelection: { style: 'line', measure: mapping.measureColumn } } : {}),
                    ...observation,
                }, canEditChart);
            }
        }
        const heading: PluginUiDeclarativeNodeV2[] = [title];
        if (incomplete) {
            const notice = incompleteViewRows(isCutAnswer(completeness));
            if (detailPage) about.unshift(notice);
            else heading.push(notice);
        }
        if (!result) throw new PluginError({ code: 'analytics_view_invalid_source_result' });
        // A table whose next page can be read offers that page instead.
        const cutTable = isCutAnswer(completeness)
            || result.results.some(({ completeness: read }) => isCutAnswer(read) && !('tableRevision' in value && viewTableCursor(read)))
            ? { notice: 'cut' as const } : {};
        const statement = viewTableStatement(result.results);
        if ('tableRevision' in value && statement) {
            const revision = AnalyticsViewRevisionV1Schema.parse(value.tableRevision);
            const cursor = viewTableCursor(statement.completeness);
            const table = {
                ...databaseStatementTable(statement.columns, statement.rows.map(databaseStatementTableRow)),
                ...(cursor ? { next: viewTablePageInput(viewBinding, revision, cursor) } : {}),
                ...(!statement.completeness.complete ? { incomplete: true } : {}),
            };
            const document = widgetDocument([...heading, table, ...about]);
            // A line stands for the whole result, so a table that is read page by page has none.
            const drawn = detailPage && !incomplete && !tablePage && !cursor && observedAtMs !== undefined ? addDayChart(document, statement, observedAtMs) : 0;
            return resourceContent(definePluginDeclarativeDocumentV1(document), { ...named, data: 1 + drawn, ...cutTable }, { sourceKind: 'database-query', dimensions: [], period: input.range, ...observation });
        }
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
        const document = widgetDocument([...heading, ...displayed.map(({ table }) => table), ...about]);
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
        const drawn = detailPage && !incomplete && displayed.length === 1 && observedAtMs !== undefined ? addDayChart(document, displayed[0]!.statement, observedAtMs) : 0;
        return resourceContent(definePluginDeclarativeDocumentV1(document), { ...named, data: displayed.length + drawn, ...cutTable }, {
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
    runtime: renderAnalyticsViewResource(false, readView),
} as const;

export const analyticsViewDetailResource = {
    source: 'dynamic', kind: 'config', contentType: 'application/json', scope: 'surface', execution: { target: 'daemon' },
    runtime: renderAnalyticsViewResource(true, readView),
} as const;

export const analyticsViewHostedResources = {
    [ANALYTICS_VIEW_HOSTED_DOCUMENT_RESOURCE_ID_V1]: {
        ...analyticsViewDocumentResource, execution: analyticsViewAccountExecution,
        runtime: renderAnalyticsViewResource(false, readHostedView),
    },
    [ANALYTICS_VIEW_HOSTED_DETAIL_RESOURCE_ID_V1]: {
        ...analyticsViewDetailResource, execution: analyticsViewAccountExecution,
        runtime: renderAnalyticsViewResource(true, readHostedView),
    },
} as const;
