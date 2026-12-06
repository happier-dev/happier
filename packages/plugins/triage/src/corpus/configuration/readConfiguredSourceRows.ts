import { PluginError } from '@happier-dev/plugin-sdk';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { projectAccountDataSourceCatalogV1, type AccountDataSourceReadOptionsV1 } from './accountDataSources.js';
import type { CorpusCollectionHandleV1 } from '../collections/handles.js';
import {
    CORPUS_SOURCE_INSTANCES_INDEX_ID,
    CORPUS_SOURCE_INSTANCE_LIFECYCLE,
} from '../collections/ids.js';
import { fromCorpusStoredRow, type CorpusRowV1 } from '../collections/rowCodec.js';
import type { CorpusSourceInstanceRowV1 } from '../collections/rows.js';
import {
    advanceConfiguredSourceCollectionCursor,
    configuredSourceInstanceIsOwnedBy,
    findConfiguredSourceInstanceRow,
    readExactConfiguredSourceInstanceRow,
} from './administerConfiguredSourceInstance.js';
import {
    INTERNAL_TASK_SOURCE_RECORD_V1,
    projectInternalTaskSourceRecordV1,
    readInternalTaskSourceRecordV1,
} from '../../internalTasks/configuration.js';

import { TRIAGE_SOURCE_RETIRED_CODE } from './configuredSourceAuthority.js';

/** Keep retirement visible only for an exact binding owned by the entry's source. */
export function admitConfiguredEntrySourceRow(
    row: CorpusRowV1<CorpusSourceInstanceRowV1> | null,
    source: TriageEntryRefV1['source'],
    activeOnly = false,
): CorpusRowV1<CorpusSourceInstanceRowV1> | null {
    if (row === null || !configuredSourceInstanceIsOwnedBy(row.value, source)) return null;
    if (row.value.lifecycle === CORPUS_SOURCE_INSTANCE_LIFECYCLE.retired) {
        if (activeOnly) return null;
        throw new PluginError({ code: TRIAGE_SOURCE_RETIRED_CODE, retryable: false });
    }
    return row;
}

/** Old exact links can carry the source instance id alone. */
export function readConfiguredEntrySourceRow(
    sourceInstances: Pick<CorpusCollectionHandleV1, 'get' | 'identityTag' | 'query'>,
    selection: Readonly<{ sourceInstanceId: string; sourceInstanceRowId?: string }>,
    options?: AccountDataSourceReadOptionsV1,
): Promise<CorpusRowV1<CorpusSourceInstanceRowV1> | null> {
    const { sourceInstanceId, sourceInstanceRowId } = selection;
    return sourceInstanceRowId === undefined
        ? findConfiguredSourceInstanceRow(sourceInstances, sourceInstanceId, options)
        : readExactConfiguredSourceInstanceRow(sourceInstances, {
            sourceInstanceId, configurationRowId: sourceInstanceRowId,
        }, options);
}

/** The selected-detail counterpart of the active catalog read below. */
export async function readActiveConfiguredSourceRow(
    sourceInstances: Pick<CorpusCollectionHandleV1, 'get' | 'identityTag'>,
    exact: Parameters<typeof readExactConfiguredSourceInstanceRow>[1],
    options?: AccountDataSourceReadOptionsV1,
): Promise<CorpusRowV1<CorpusSourceInstanceRowV1> | null> {
    const record = await readExactConfiguredSourceInstanceRow(sourceInstances, exact, options);
    return record?.value.lifecycle === CORPUS_SOURCE_INSTANCE_LIFECYCLE.active ? record : null;
}

/**
 * Reads an explicit set of active configured source rows without N+1 `get` fan-out.
 *
 * Built-in Account-data instances resolve in memory with zero storage reads.
 * A single stored selection uses one exact `get`; multiple stored selections
 * read the active lifecycle index once via `query` instead of fanning out N `get` calls.
 */
export async function readSelectedActiveConfiguredSourceRows(
    sourceInstances: Pick<CorpusCollectionHandleV1, 'get' | 'identityTag' | 'query'>,
    selections: readonly Readonly<{ sourceInstanceId: string; configurationRowId: string }>[],
    options?: AccountDataSourceReadOptionsV1,
): Promise<Readonly<{
    rows: readonly CorpusSourceInstanceRowV1[];
    records: readonly CorpusRowV1<CorpusSourceInstanceRowV1>[];
    status: 'complete';
}>> {
    const unique = [...new Map(selections.map(exact => [exact.sourceInstanceId, exact])).values()];
    if (unique.length === 0) {
        return Object.freeze({ rows: Object.freeze([]), records: Object.freeze([]), status: 'complete' as const });
    }
    const resolvedByInstanceId = new Map<string, CorpusRowV1<CorpusSourceInstanceRowV1>>();
    const storedSelections: Array<Readonly<{ sourceInstanceId: string; configurationRowId: string }>> = [];
    for (const exact of unique) {
        const builtin = options?.accountDataSources?.find(
            row => row.value.configured.instance.sourceInstanceId === exact.sourceInstanceId,
        ) ?? readInternalTaskSourceRecordV1(exact.sourceInstanceId);
        if (builtin !== null && exact.configurationRowId === builtin.rowId) {
            if (builtin.value.lifecycle === CORPUS_SOURCE_INSTANCE_LIFECYCLE.active) {
                resolvedByInstanceId.set(exact.sourceInstanceId, builtin);
            }
            continue;
        }
        storedSelections.push(exact);
    }
    if (storedSelections.length === 1) {
        const record = await readActiveConfiguredSourceRow(sourceInstances, storedSelections[0]!, options);
        if (record !== null) resolvedByInstanceId.set(storedSelections[0]!.sourceInstanceId, record);
    } else if (storedSelections.length > 1) {
        const storedRows = await readStoredActiveConfiguredSourceRows(sourceInstances, options);
        const byRowId = new Map(storedRows.map(record => [record.rowId, record]));
        for (const exact of storedSelections) {
            const stored = byRowId.get(exact.configurationRowId);
            if (stored === undefined || stored.value.configured.instance.sourceInstanceId !== exact.sourceInstanceId) continue;
            const projected = projectInternalTaskSourceRecordV1(stored);
            if (projected.value.lifecycle === CORPUS_SOURCE_INSTANCE_LIFECYCLE.active) {
                resolvedByInstanceId.set(exact.sourceInstanceId, projected);
            }
        }
    }
    const records = unique.flatMap(exact => {
        const record = resolvedByInstanceId.get(exact.sourceInstanceId);
        return record === undefined ? [] : [record];
    });
    return Object.freeze({
        rows: Object.freeze(records.map(record => record.value)),
        records: Object.freeze(records),
        status: 'complete' as const,
    });
}

/**
 * The canonical active configured-source read.
 *
 * Both the daemon aggregate and mounted Account surface consume this owner, so
 * lifecycle selection, cursor handling and decoding cannot drift between
 * transports.
 */
export async function readActiveConfiguredSourceRowPage(
    sourceInstances: Pick<CorpusCollectionHandleV1, 'query'>,
    input: Readonly<{ limit: number; cursor?: string }>,
    options?: AccountDataSourceReadOptionsV1,
): Promise<Readonly<{
    rows: readonly CorpusSourceInstanceRowV1[];
    /** Stored revisions, or the immutable built-in configuration's revision. */
    records: readonly CorpusRowV1<CorpusSourceInstanceRowV1>[];
    status: 'complete' | 'truncated';
    nextCursor?: string;
}>> {
    const automatic = projectAccountDataSourceCatalogV1(options?.accountDataSources ?? [], [INTERNAL_TASK_SOURCE_RECORD_V1]);
    const page = await sourceInstances.query({
        index: CORPUS_SOURCE_INSTANCES_INDEX_ID.byLifecycle,
        prefix: [CORPUS_SOURCE_INSTANCE_LIFECYCLE.active],
        order: 'asc',
        // Setup-free declarations share the existing catalog page budget.
        limit: input.limit - (input.cursor === undefined ? automatic.length : 0),
        ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
    }, options);
    const records = projectAccountDataSourceCatalogV1(page.rows.map(
        (row) => fromCorpusStoredRow<CorpusSourceInstanceRowV1>(row),
    ), automatic, input.cursor === undefined);
    return Object.freeze({
        rows: Object.freeze(records.map((record) => record.value)),
        records,
        status: page.nextCursor === undefined ? 'complete' : 'truncated',
        ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
    });
}

/** Reads the stored roster once, before applying surface-specific source declarations. */
export async function readStoredActiveConfiguredSourceRows(
    sourceInstances: Pick<CorpusCollectionHandleV1, 'query'>,
    options?: AccountDataSourceReadOptionsV1,
): Promise<readonly CorpusRowV1<CorpusSourceInstanceRowV1>[]> {
    const records: CorpusRowV1<CorpusSourceInstanceRowV1>[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    do {
        const page = await sourceInstances.query({
            index: CORPUS_SOURCE_INSTANCES_INDEX_ID.byLifecycle,
            prefix: [CORPUS_SOURCE_INSTANCE_LIFECYCLE.active],
            order: 'asc',
            ...(cursor === undefined ? {} : { cursor }),
        }, options);
        records.push(...page.rows.map(
            (row) => fromCorpusStoredRow<CorpusSourceInstanceRowV1>(row),
        ));
        cursor = advanceConfiguredSourceCollectionCursor(seenCursors, page.nextCursor);
    } while (cursor !== undefined);

    return records;
}

export function projectActiveConfiguredSourceRows(
    records: readonly CorpusRowV1<CorpusSourceInstanceRowV1>[],
    options?: AccountDataSourceReadOptionsV1,
) {
    const automatic = projectAccountDataSourceCatalogV1(options?.accountDataSources ?? [], [INTERNAL_TASK_SOURCE_RECORD_V1]);
    const catalog = projectAccountDataSourceCatalogV1(records, automatic);
    return Object.freeze({
        rows: Object.freeze(catalog.map((record) => record.value)),
        records: catalog,
        status: 'complete' as const,
        automaticSourceInstanceIds: automatic.map(record => record.value.configured.instance.sourceInstanceId),
    });
}

/** Reads every active configured source through the same cursor owner. */
export async function readActiveConfiguredSourceRows(
    sourceInstances: Pick<CorpusCollectionHandleV1, 'query'>,
    options?: AccountDataSourceReadOptionsV1,
) {
    return projectActiveConfiguredSourceRows(await readStoredActiveConfiguredSourceRows(sourceInstances, options), options);
}
