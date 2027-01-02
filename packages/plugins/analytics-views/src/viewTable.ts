import { measureDatabaseStatementTableJson, type DatabaseStatementResultV1 } from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { computeSha256HexDigest, createCanonicalJsonSigningInput } from '@happier-dev/plugin-sdk/protocol';
import {
    MAX_PLUGIN_DECLARATIVE_DOCUMENT_PLAIN_VALUES_V1,
    MAX_PLUGIN_DECLARATIVE_DOCUMENT_RESOURCE_BYTES_V1,
    type PluginUiDeclarativeNodeV2,
} from '@happier-dev/plugin-sdk/ui';

import { ANALYTICS_VIEW_OPEN_ACTION_ID } from './actionIds.js';
import { openAnalyticsViewAction } from './viewDetail.js';
import type { AnalyticsViewWidgetInputV1Schema } from './viewInput.js';

type Binding = ReturnType<typeof AnalyticsViewWidgetInputV1Schema.parse>;
type Revision = { headerVersion: number; bodyVersion: number };
type Completeness = DatabaseStatementResultV1['completeness'];

export function widgetDocument(children: PluginUiDeclarativeNodeV2[]): {
    version: 1; root: { kind: 'stack'; gap: 'medium'; children: PluginUiDeclarativeNodeV2[] };
} {
    return { version: 1, root: { kind: 'stack', gap: 'medium', children } };
}

/** The document is written once for every reader, so its time names the zone it is written in. */
const observationTime = new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'short', year: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' });

export function addSourceObservation(children: PluginUiDeclarativeNodeV2[], observedAtMs?: number, sourceRevision?: number) {
    if (sourceRevision !== undefined) children.push({ kind: 'status', label: 'Saved query revision', value: String(sourceRevision) });
    if (observedAtMs !== undefined) children.push({ kind: 'status', label: 'Data as of', value: observationTime.format(observedAtMs).replaceAll(' ', ' ') });
    return {
        ...(sourceRevision === undefined ? {} : { sourceRevision }),
        ...(observedAtMs === undefined ? {} : { observedAtMs }),
    };
}

function viewBindingInput(binding: Binding) {
    const { parameters, ...rest } = binding;
    return { ...rest, ...(parameters === undefined ? {} : { parameters: [...parameters] }) };
}

export function openViewNodes(binding: Binding, detailPage: boolean): PluginUiDeclarativeNodeV2[] {
    return detailPage ? [] : [{
        kind: 'action', action: ANALYTICS_VIEW_OPEN_ACTION_ID, label: openAnalyticsViewAction.title, variant: 'secondary',
        input: viewBindingInput(binding),
    }];
}

export function databaseViewAbout(trustStatus?: string): PluginUiDeclarativeNodeV2[] {
    const about: PluginUiDeclarativeNodeV2[] = [{ kind: 'text', text: 'Source: Database query' }];
    if (trustStatus) about.push({ kind: 'status', label: 'Query trust',
        value: trustStatus.charAt(0).toUpperCase() + trustStatus.slice(1),
        ...(trustStatus === 'draft' ? { tone: 'warning' as const } : {}) });
    return about;
}

const unavailableViewRows = { kind: 'text', text: 'Some results are unavailable.' } as const;
/** The answer was too large, so the source left rows out. Whether the reader may change the query isn't known here. */
const cutViewRows = { kind: 'text', text: { key: 'plugins.analyticsViews.page.cut', fallback: 'Only part of the results is shown.' } } as const;

export function isCutAnswer(completeness: Completeness | undefined): boolean {
    return completeness?.complete === false && completeness.reason === 'response_envelope';
}

export function incompleteViewRows(cut: boolean) {
    return cut ? cutViewRows : unavailableViewRows;
}

export function viewTableStatement(results: readonly DatabaseStatementResultV1[]) {
    const statement = results.length === 1 ? results[0] : undefined;
    return statement?.columns.length ? statement : undefined;
}

export function viewTableCursor(completeness: Completeness | undefined) {
    const cursor = completeness?.complete === false ? completeness.continuation : undefined;
    if (cursor?.kind === 'provider' || cursor?.kind === 'rerun' && cursor.demand.window?.kind === 'rows') return cursor;
    return undefined;
}

export function viewTableInputBinding(binding: Binding, revision: Revision) {
    return computeSha256HexDigest(createCanonicalJsonSigningInput({ ...viewBindingInput(binding), revision }));
}

export function viewTablePageInput(binding: Binding, revision: Revision, cursor: ReturnType<typeof viewTableCursor> | null) {
    return { ...viewBindingInput(binding), page: { revision, cursor: cursor ?? null } };
}

/** The statement owner can fit the table once it knows the room left by the existing document. */
export function viewTableDemand(input: Readonly<{
    binding: Binding;
    revision: Revision;
    title: string;
    observedAtMs: number;
    sourceRevision: number;
    detailPage: boolean;
}>) {
    const { binding, revision, title, observedAtMs, sourceRevision, detailPage } = input;
    // Draft has the longest trust node (it includes a tone). The source owns the definitive status.
    const about = databaseViewAbout('draft');
    addSourceObservation(about, observedAtMs, detailPage ? sourceRevision : undefined);
    // The longer of the two sentences a table can need.
    const framing = measureDatabaseStatementTableJson(widgetDocument([
        { kind: 'text', text: title }, cutViewRows, ...about, ...openViewNodes(binding, detailPage),
    ]));
    const continuation = measureDatabaseStatementTableJson({ next: viewTablePageInput(binding, revision, null) });
    // One comma inserts the table. The other adjustment inserts next into that table and leaves cursor sizing to the source.
    const bytes = MAX_PLUGIN_DECLARATIVE_DOCUMENT_RESOURCE_BYTES_V1 - framing.bytes - continuation.bytes + 4;
    const values = MAX_PLUGIN_DECLARATIVE_DOCUMENT_PLAIN_VALUES_V1 - framing.values - continuation.values + 2;
    if (bytes <= 0 || values <= 0) throw new PluginError({ code: 'analytics_view_widget_document_limit' });
    return { rows: values, table: { bytes, values } };
}
