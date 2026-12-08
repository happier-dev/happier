import type { DatabaseCellV1, DatabaseFailureV1, DatabaseOperationResultV1 } from '@happier-dev/plugin-sdk/database';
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
import { AnalyticsViewReadInputV1Schema } from './viewActions.js';

const columnKey = (index: number) => `c${index}`;
const readAction = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.read };

function displayCell(cell: DatabaseCellV1): string {
    if (cell.type === 'null') return 'NULL';
    if (cell.type === 'binary' || (cell.type === 'partial' && cell.valueType === 'binary')) return 'Binary value';
    return String(cell.value);
}

const runtime: PluginDynamicResourceRuntime = {
    async read({ context, readAction: read, signal }) {
        const input = AnalyticsViewReadInputV1Schema.parse(context.kind === 'surface' ? context.launchInput : null);
        const outcome = await read(readAction, { ...input, includeTrust: true }, { signal });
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
        if (value !== null && typeof value === 'object' && 'ok' in value && value.ok === false) {
            const failure = value as DatabaseFailureV1;
            throw new PluginError({ code: failure.code, details: failure });
        }
        if (!value || typeof value !== 'object' || !('result' in value) || !('title' in value) || typeof value.title !== 'string') {
            throw new PluginError({ code: 'analytics_view_invalid_source_result' });
        }
        // The View Read Action forwards the result validated by the Workbench Action.
        const result = value.result as DatabaseOperationResultV1;
        if (result.ok && result.operation !== 'statement.run') throw new PluginError({ code: 'analytics_view_invalid_source_result' });

        const children: PluginUiDeclarativeNodeV2[] = [
            { kind: 'text', text: value.title },
            { kind: 'text', text: 'Source: Database query' },
        ];
        if ('trustStatus' in value && typeof value.trustStatus === 'string') {
            const status = value.trustStatus;
            children.push({ kind: 'status', label: 'Query trust', value: status.charAt(0).toUpperCase() + status.slice(1),
                ...(status === 'draft' ? { tone: 'warning' as const } : {}) });
        }
        if (!result.ok) throw new PluginError({ code: result.code, details: result });
        if (result.completeness?.complete === false) children.push({ kind: 'text', text: 'Some results are unavailable.' });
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
            children.push(table);
        }
        const document = { version: 1 as const, root: { kind: 'stack' as const, gap: 'medium' as const, children } };
        let values = 0;
        const framing = JSON.stringify(document, (_key, value: unknown) => {
            values++;
            return value;
        });
        let bytesRemaining = MAX_PLUGIN_DECLARATIVE_DOCUMENT_RESOURCE_BYTES_V1 - Buffer.byteLength(framing);
        let valuesRemaining = MAX_PLUGIN_DECLARATIVE_DOCUMENT_PLAIN_VALUES_V1 - values;
        if (bytesRemaining < 0 || valuesRemaining < 0) {
            throw new PluginError({ code: 'analytics_view_widget_document_limit' });
        }
        for (const { table, rows, statement } of displayed) {
            for (const row of statement.rows) {
                // Each added row contributes one object and one scalar per cell.
                const values = 1 + row.cells.length;
                if (values > valuesRemaining) break;
                const cells = Object.fromEntries(row.cells.map((cell, index) => [columnKey(index), displayCell(cell)]));
                const bytes = Buffer.byteLength(JSON.stringify(cells)) + Number(rows.length !== 0);
                if (bytes > bytesRemaining) break;
                bytesRemaining -= bytes;
                valuesRemaining -= values;
                rows.push(cells);
            }
            // An omitted flag saves bytes while preserving source and presentation incompleteness.
            if (statement.completeness.complete && rows.length === statement.rows.length) delete table.incomplete;
        }
        return JSON.stringify(definePluginDeclarativeDocumentV1(document));
    },
    // The mounted surface owns the refresh lifetime for this finite result.
    observe() { return { dispose() {} }; },
};

export const analyticsViewDocumentResource = {
    source: 'dynamic', kind: 'config', contentType: PLUGIN_DECLARATIVE_DOCUMENT_CONTENT_TYPE_V1,
    maxBytes: MAX_PLUGIN_DECLARATIVE_DOCUMENT_RESOURCE_BYTES_V1, scope: 'surface', execution: { target: 'daemon' }, runtime,
} as const;
