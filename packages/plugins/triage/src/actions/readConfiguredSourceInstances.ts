import { indexTriageAdmittedSourcesV1, readAccountDataSourceRecordsV1, projectAccountDataSourceCatalogV1, type AccountDataSourceReadOptionsV1 } from '../corpus/configuration/accountDataSources.js';
import type { TriageDataActionContext, TriageDataActionHandler } from './dataContext.js';
import { PluginError, type PluginCancellationOptions } from '@happier-dev/plugin-sdk';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import type { PluginTargetedContributionSourceCustodyV1 } from '@happier-dev/plugin-sdk/contributions';
import type { PluginContributionIdentity } from '@happier-dev/plugin-sdk/manifest';
import { fitActionResultSequenceV1 } from '@happier-dev/triage-sources/projection/actionResultSequence';
import {
    createTriageConfigureSourceOfferV1,
    isTriageSourceConnectedAccountInstanceV1,
    TriageListScopeUnitsResultV1Schema,
    type TriageConfiguredSourceConnectedAccountInstanceV1,
    type TriageListScopeUnitsInputV1,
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
import { readActiveConfiguredSourceRows } from '../corpus/configuration/readConfiguredSourceRows.js';
import { readReachableTriageLaunchCandidatesV1, resolveTriageLaunchCandidatesV1 } from '../sessions/launchPlacement.js';
import { readTriageProjectRegistryV1, type TRIAGE_PROJECTS_LIST_ACTION_ID_V1 } from '../sessions/projectCandidates.js';
import { sourceResourceReadError } from '../sourceResourceFailure.js';
import { triageConfiguredScopeDraft, type TriageAdmittedSourceV1 } from './listEntries.js';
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

type EventReviewWorkspaceRead = NonNullable<TriageReadConfiguredSourceInstancesInputV1['forReviewWorkspace']>;
type EventReviewSourceRead = Extract<EventReviewWorkspaceRead, { kind: 'source' }>;

async function admitsEventReviewRepository(
    request: EventReviewSourceRead,
    configured: TriageConfiguredSourceConnectedAccountInstanceV1,
    operation: NonNullable<TriageAdmittedSourceV1['operations']['listScopeUnits']>,
    context: TriageDataActionContext,
    options?: PluginCancellationOptions,
): Promise<boolean> {
    const draft = triageConfiguredScopeDraft(configured);
    const read = async (input: TriageListScopeUnitsInputV1) => {
        const result = TriageListScopeUnitsResultV1Schema.parse(await context.services.actions
            .executeAdmittedTargetedOperation(operation, input, { ...options, machineAvailability: 'current' }));
        if (result.kind === 'failed') throw sourceResourceReadError(result.failure);
        return result;
    };
    const scope = await read({ v: 1, mode: 'configured', draft });
    const selection = scope.selection;
    const containsRepository = (unit: typeof scope.units[number]) => unit.collisionScope === request.repositoryScope
        && (selection.kind === 'all' || selection.unitIds.includes(unit.id));
    if (selection.kind === 'selected') {
        if (scope.units.some(containsRepository)) return true;
        if (scope.status === 'complete' && selection.unitIds.every(id =>
            scope.units.some(unit => unit.id === id && unit.collisionScope !== undefined))) return false;
    }

    // Account-wide and older path-only scopes require the provider's repository identity.
    let cursor: TriageListScopeUnitsInputV1['cursor'];
    const seen: Set<string> = new Set();
    do {
        const page = await read({ v: 1, mode: 'available', draft, query: request.repository.repository,
            ...(cursor === undefined ? {} : { cursor }) });
        if (page.units.some(containsRepository)) return true;
        if (page.status === 'complete') return false;
        if (page.failure !== undefined) throw sourceResourceReadError(page.failure);
        cursor = page.nextCursor;
        advanceConfiguredSourceCollectionCursor(seen, cursor?.token);
    } while (cursor !== undefined);
    return false;
}

async function readEventReviewSource(
    request: EventReviewSourceRead,
    sourceInstances: Pick<CorpusCollectionHandleV1, 'query'>,
    admitted: ReadonlyMap<string, TriageAdmittedSourceV1>,
    targetSourceCustody: PluginTargetedContributionSourceCustodyV1 | undefined,
    context: TriageDataActionContext,
    options?: PluginCancellationOptions,
): Promise<TriageReadConfiguredSourceInstancesResultV1> {
    const instances: TriageConfiguredSourceInstanceRecordV1[] = [];
    if (targetSourceCustody !== undefined) {
        const rows = await readActiveConfiguredSourceRows(sourceInstances, options);
        for (const row of rows.rows) {
            const { configured } = row;
            if (!isTriageSourceConnectedAccountInstanceV1(configured)
                || !sameQualifiedConnectedAccountRef(configured.binding.account, request.credentialRef)) continue;
            const source = admitted.get(renderSourceQualifiedId(configured.instance.source));
            const prepare = source?.operations.prepareReviewWorkspace;
            const listScope = source?.operations.listScopeUnits;
            if (prepare === undefined || listScope === undefined
                || !await admitsEventReviewRepository(request, configured, listScope, context, options)) continue;
            const { target, point, contributor } = prepare.identity;
            instances.push({ ...recordFrom(row, undefined), prepareReviewWorkspaceSelection: {
                target: { pluginId: target.pluginId, sourceCustody: targetSourceCustody },
                point,
                contributor: { pluginId: contributor.pluginId, contributionId: contributor.contributionId,
                    sourceCustody: contributor.sourceCustody },
            } });
        }
    }

    return fitTriageConfiguredSourceInstancesResult(instances);
}

async function readEventReviewWorkspaceChoices(
    repository: EventReviewWorkspaceRead['repository'],
    context: TriageDataActionContext,
    options?: PluginCancellationOptions,
): Promise<TriageReadConfiguredSourceInstancesResultV1> {
    const registry = await readTriageProjectRegistryV1({
        executeAction: (action: typeof TRIAGE_PROJECTS_LIST_ACTION_ID_V1, input: Readonly<{ includeUnlisted: true }>, cancellation) =>
            context.services.actions.execute(action, input, cancellation),
    }, options);
    if (registry.status === 'unavailable') {
        throw new PluginError({ code: registry.failure?.codes[0] ?? 'workspaceRequired', effectAttempted: false,
            ...(registry.failure === undefined ? {} : { details: registry.failure }) });
    }
    const workspaces = readReachableTriageLaunchCandidatesV1(resolveTriageLaunchCandidatesV1({ forge: repository, projects: registry.projects }))
        .map(({ serverId, machineId, rootPath }) => ({ serverId, machineId, rootPath }));
    return fitActionResultSequenceV1(workspaces, (included, omittedCount) => ({
        kind: 'read' as const,
        instances: [],
        reviewWorkspaces: [...included],
        status: registry.complete && omittedCount === 0 ? 'complete' as const : 'truncated' as const,
    })).result;
}

export function createTriageReadConfiguredSourceInstancesActionHandler(): TriageDataActionHandler<
    TriageReadConfiguredSourceInstancesInputV1,
    TriageReadConfiguredSourceInstancesResultV1
> {
    return async (input, context: TriageDataActionContext) => {
        const cancellation: PluginCancellationOptions | undefined = context.signal
            ? { signal: context.signal }
            : undefined;
        const review = input.forReviewWorkspace;
        if (review?.kind === 'workspaceChoices') return await readEventReviewWorkspaceChoices(review.repository, context, cancellation);

        const resolution = await resolveTriageCallerSources(context, cancellation, input.source);
        if (resolution.kind === 'invalidCaller') return INVALID_CALLER;

        const callers = input.purpose === 'issueWatch'
            ? resolution.callers.filter(caller => caller.contribution.descriptor.issueWatch !== undefined)
            : resolution.callers;
        if (input.purpose === 'issueWatch' && callers.length === 0) return fitTriageConfiguredSourceInstancesResult([]);
        const { sourceInstances } = bindCorpusCollections(requireTriageAccountStorage(context));
        const admitted = indexTriageAdmittedSourcesV1(callers.map(caller => caller.contribution));
        if (review?.kind === 'source') {
            return await readEventReviewSource(review, sourceInstances, admitted, resolution.targetSourceCustody, context, cancellation);
        }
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
