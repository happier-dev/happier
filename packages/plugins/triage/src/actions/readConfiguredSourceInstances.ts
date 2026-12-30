import { indexTriageAdmittedSourcesV1, readAccountDataSourceRecordsV1, projectAccountDataSourceCatalogV1, type AccountDataSourceReadOptionsV1 } from '../corpus/configuration/accountDataSources.js';
import type { TriageDataActionContext, TriageDataActionHandler } from './dataContext.js';
import type { PluginCancellationOptions } from '@happier-dev/plugin-sdk';
import type { PluginContributionIdentity } from '@happier-dev/plugin-sdk/manifest';
import { fitActionResultSequenceV1 } from '@happier-dev/triage-sources/projection/actionResultSequence';
import {
    createTriageConfigureSourceOfferV1,
    isTriageSourceConnectedAccountInstanceV1,
    type TriageConfigureSourceOfferV1,
    type TriageConfiguredSourceInstanceRecordV1,
    type TriageReadConfiguredSourceInstancesInputV1,
    type TriageReadConfiguredSourceInstancesResultV1,
} from '@happier-dev/triage-protocol/v1';

import { bindCorpusCollections } from '../corpus/collections/bindCorpusCollections.js';
import type { CorpusCollectionHandleV1 } from '../corpus/collections/handles.js';
import {
    CORPUS_SOURCE_INSTANCES_INDEX_ID,
    CORPUS_SOURCE_INSTANCE_LIFECYCLE,
} from '../corpus/collections/ids.js';
import { fromCorpusStoredRow, type CorpusRowV1 } from '../corpus/collections/rowCodec.js';
import type { CorpusSourceInstanceRowV1 } from '../corpus/collections/rows.js';
import {
    advanceConfiguredSourceCollectionCursor,
    configuredSourceInstanceIsOwnedBy,
    readExactConfiguredSourceInstanceRow,
} from '../corpus/configuration/administerConfiguredSourceInstance.js';
import { requireTriageAccountStorage } from '../requiredAccountStorage.js';
import { resolveTriageCallerSources } from './callerSource.js';
import { renderSourceQualifiedId, sameTriageSourceIdentity } from '../corpus/identity/components.js';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from '../internalTasks/configuration.js';

/**
 * The caller-scoped configured-instance read.
 *
 * `sources/administer-v1` has four lifecycle arms and three of them —
 * `reconfigure`, `remove`, `reactivate` — name a `sourceInstanceId` the caller
 * must already hold. Nothing published one, so a source Settings surface could
 * only ever ADD a source: it could not list what it had already configured and
 * therefore could not offer to change or remove it. This is the missing read,
 * and it is deliberately only a read — administration remains the sole writer.
 *
 * The canonical caller owner scopes plugins to their own admitted contribution
 * and host agent/MCP/CLI/API callers to their requested source or all admitted sources.
 * A supplied source address cannot promote a plugin into host authority.
 */

const INVALID_CALLER: TriageReadConfiguredSourceInstancesResultV1 = Object.freeze({
    kind: 'invalidCaller',
});
function recordFrom(
    row: CorpusSourceInstanceRowV1,
    initialScanPage: TriageReadConfiguredSourceInstancesInputV1['initialScanPage'],
): TriageConfiguredSourceInstanceRecordV1 {
    const active = row.lifecycle === CORPUS_SOURCE_INSTANCE_LIFECYCLE.active;
    const { configured } = row;
    const sourceRead = initialScanPage && active && isTriageSourceConnectedAccountInstanceV1(configured)
        ? { v: 1 as const, instance: configured, page: initialScanPage }
        : undefined;
    return Object.freeze({
        v: 1,
        lifecycle: active ? 'active' : 'retired',
        configured,
        ...(sourceRead === undefined ? {} : { sourceRead }),
    });
}

/** Fits whole configured-instance records through the canonical Action owner. */
export function fitTriageConfiguredSourceInstancesResult(
    instances: readonly TriageConfiguredSourceInstanceRecordV1[],
    setupOffer?: TriageConfigureSourceOfferV1,
): TriageReadConfiguredSourceInstancesResultV1 {
    const configureSource = setupOffer && !instances.some(instance => instance.lifecycle === 'active') ? setupOffer : undefined;
    return fitActionResultSequenceV1(instances, (included, omittedCount) => Object.freeze({
        kind: 'read' as const,
        instances: Object.freeze([...included]),
        status: omittedCount === 0 ? 'complete' as const : 'truncated' as const,
        ...(omittedCount === 0 && configureSource !== undefined ? { configureSource } : {}),
    })).result;
}

export type TriageReadConfiguredSourceInstancesDepsV1 = Readonly<{
    /** The `source-instances` Collection. This Action never writes it. */
    sourceInstances: Pick<CorpusCollectionHandleV1, 'query'>;
    signal?: AbortSignal;
    accountDataSources?: AccountDataSourceReadOptionsV1['accountDataSources'];
    configureSource?: TriageConfigureSourceOfferV1;
    initialScanPage?: TriageReadConfiguredSourceInstancesInputV1['initialScanPage'];
}>;

/**
 * Walk the declared lifecycle index and keep the caller's own rows.
 *
 * The walk is cursor-paged and covers both lifecycles, because a retired row is
 * exactly what an explicit reactivation restores. There is no second index
 * keyed on the owning source: an index value is plaintext server metadata even
 * on an E2EE Account, and adding one would publish which sources an Account has
 * configured to the server. The set it walks is the one the writer already
 * bounds — active rows are capped, and retired rows accumulate only when a user
 * reconfigures a connection onto a genuinely different account or key. It
 * returns every caller-owned record; this Action is the Settings read that
 * gives the source its stable ids for later lifecycle operations.
 */
export async function readTriageConfiguredSourceInstances(
    source: PluginContributionIdentity | readonly PluginContributionIdentity[],
    deps: TriageReadConfiguredSourceInstancesDepsV1,
): Promise<TriageReadConfiguredSourceInstancesResultV1> {
    const options: PluginCancellationOptions | undefined = deps.signal
        ? { signal: deps.signal }
        : undefined;
    const records: CorpusRowV1<CorpusSourceInstanceRowV1>[] = [];
    const sources = 'pluginId' in source ? [source] : source;
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    do {
        const page = await deps.sourceInstances.query({
            index: CORPUS_SOURCE_INSTANCES_INDEX_ID.byLifecycle,
            order: 'asc',
            ...(cursor === undefined ? {} : { cursor }),
        }, options);
        for (const stored of page.rows) {
            records.push(fromCorpusStoredRow<CorpusSourceInstanceRowV1>(stored));
        }
        cursor = advanceConfiguredSourceCollectionCursor(seenCursors, page.nextCursor);
    } while (cursor !== undefined);

    const automatic = projectAccountDataSourceCatalogV1(deps.accountDataSources ?? [], [INTERNAL_TASK_SOURCE_RECORD_V1]);
    return fitTriageConfiguredSourceInstancesResult(projectAccountDataSourceCatalogV1(records, automatic)
        .filter(record => sources.some(candidate => configuredSourceInstanceIsOwnedBy(record.value, candidate)))
        .map(record => recordFrom(record.value, deps.initialScanPage)), deps.configureSource);
}

export function createTriageReadConfiguredSourceInstancesActionHandler(): TriageDataActionHandler<
    TriageReadConfiguredSourceInstancesInputV1,
    TriageReadConfiguredSourceInstancesResultV1
> {
    return async (input, context: TriageDataActionContext) => {
        const cancellation: PluginCancellationOptions | undefined = context.signal
            ? { signal: context.signal }
            : undefined;
        const resolution = await resolveTriageCallerSources(context, cancellation, input.source);
        if (resolution.kind === 'invalidCaller') return INVALID_CALLER;

        const callers = input.purpose === 'issueWatch'
            ? resolution.callers.filter(caller => caller.contribution.descriptor.issueWatch !== undefined)
            : resolution.callers;
        if (input.purpose === 'issueWatch' && callers.length === 0) return fitTriageConfiguredSourceInstancesResult([]);
        const { sourceInstances } = bindCorpusCollections(requireTriageAccountStorage(context));
        const admitted = indexTriageAdmittedSourcesV1(callers.map(caller => caller.contribution));
        const accountDataSources = readAccountDataSourceRecordsV1(admitted);
        const initialScanPage = input.source === undefined ? undefined : input.initialScanPage;
        if (input.exact !== undefined) {
            const exact = input.exact;
            // Resolve caller authority BEFORE deriving or reading another source's private row.
            if (!callers.some(caller => sameTriageSourceIdentity(caller.source, exact.instance.source))) {
                return fitTriageConfiguredSourceInstancesResult([]);
            }
            const stored = await readExactConfiguredSourceInstanceRow(sourceInstances, exact, { ...cancellation,
                accountDataSources });
            const row = stored?.value ?? null;
            return fitTriageConfiguredSourceInstancesResult(row !== null
                && callers.some(caller => configuredSourceInstanceIsOwnedBy(row, caller.source))
                ? [recordFrom(row, initialScanPage)] : []);
        }
        const selected = input.source && admitted.get(renderSourceQualifiedId(input.source));
        const configureSource = selected && createTriageConfigureSourceOfferV1(selected.contributor.pluginId, selected.descriptor);
        return await readTriageConfiguredSourceInstances(callers.map((caller) => caller.source), {
            sourceInstances,
            accountDataSources,
            ...(initialScanPage === undefined ? {} : { initialScanPage }),
            ...(configureSource === undefined ? {} : { configureSource }),
            ...(context.signal ? { signal: context.signal } : {}),
        });
    };
}
