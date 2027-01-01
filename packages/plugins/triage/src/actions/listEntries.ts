import { indexTriageAdmittedSourcesV1, readAccountDataSourceRecordsV1 } from '../corpus/configuration/accountDataSources.js';
import { admitSourceFacts } from '@happier-dev/triage-protocol/v1';
import type { TriageDataActionContext, TriageDataActionHandler } from './dataContext.js';
import { isPluginError, readPluginErrorRequestIdV1, type LoggerService, type PluginCancellationOptions, type TargetedContributionSnapshot } from '@happier-dev/plugin-sdk';
import { readTodoReturnAcceptanceV1 } from '@happier-dev/plugin-sdk/protocol';
import type { AdmittedTargetedOperationExecutionHandle } from '@happier-dev/plugin-sdk/actions';
import {
    TriageListScopeUnitsResultV1Schema,
    TriageSourceFailureV1Schema,
    projectTriageDisplayTextV1,
    type TriageConfiguredSourceInstanceV1,
    type TriageListScopeUnitsInputV1,
    type TriageListScopeUnitsResultV1,
    type TriageScanInputV1,
    type TriageScanResultV1,
    type TriageSourceFailureV1,
} from '@happier-dev/triage-protocol/v1';

import { bindCorpusCollections } from '../corpus/collections/bindCorpusCollections.js';
import { requireTriageAccountStorage } from '../requiredAccountStorage.js';
import { readPassInternalTaskList, projectInternalTaskJobsV1, projectInternalTaskScan, projectInternalTaskSessionLinks, readInternalTaskStatusFacts, internalTaskLocalRefV1, type TaskList } from '../internalTasks/source.js';
import { isInternalTaskConfiguredInstanceV1 } from '../internalTasks/configuration.js';
import type { InternalTaskListProjection } from '../internalTasks/listProjection.js';
import { INTERNAL_TASK_DATA_UNAVAILABLE_V1 } from '../internalTasks/failure.js';
import { entryReferenceComponents } from '../corpus/identity/components.js';
import {
    readActiveConfiguredSourceRowPage,
    readActiveConfiguredSourceRows,
    readSelectedActiveConfiguredSourceRows,
} from '../corpus/configuration/readConfiguredSourceRows.js';
import type { CorpusCollectionHandleV1 } from '../corpus/collections/handles.js';
import {
    CORPUS_DEFAULT_SMART_POLICY_V1,
    parseCorpusSmartPolicy,
} from '../corpus/query/smartPolicy.js';
import {
    TRIAGE_LIST_NO_FILTERS_V1,
    foldTriageListWindow,
    triageListCoverageLanes,
    type TriageListIntendedSourceV1,
    type TriageListLensV1,
    type TriageListWindowV1,
} from '../projection/listWindow.js';
import { toTriageListWireRows } from '../projection/listWindowWire.js';
import { readTriageListSortFieldsV1, selectTriageListSourcesV1 } from '../projection/listSort.js';
import {
    runTriageScanPass,
    type TriageScanLaneV1,
} from '../projection/scanPass.js';
import { TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1 } from '../targetedContributions.js';
import {
    MAX_TRIAGE_LIST_SOURCE_BATCH_V1,
    triageListRowBudgetV1,
    type TriageListEntriesInputV1,
    type TriageListEntriesResultV1,
} from './listEntriesProtocol.js';

/**
 * The one aggregate PRs & Issues list Action.
 *
 * This is the composed vertical the surface actually opens: it enumerates the
 * configured source instances from their durable Collection, binds each to the
 * admitted V1 source contribution that can be invoked for it, walks every lane's
 * `scan` through the published protocol, and folds the qualified observations
 * into one bounded ordered window through the single projection owner.
 *
 * It persists nothing provider-derived. The only Collection it touches is
 * `source-instances`, and it only reads it.
 */

/** The admitted V1 source contribution shape this target observes at its own point. */
export type TriageAdmittedSourceV1 =
    NonNullable<(typeof TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1)['__targetedContribution']>;

export function triageConfiguredScopeDraft(configured: TriageConfiguredSourceInstanceV1): TriageListScopeUnitsInputV1['draft'] {
    return {
        v: 1, binding: configured.binding, localInstanceKey: configured.localInstanceKey,
        configuration: configured.configuration,
        ...(configured.locator === undefined ? {} : { locator: configured.locator }),
    };
}

/** Keep admission diagnostics beside the contributions that share their snapshot. */
export type TriageSourceSnapshotV1 = Pick<TargetedContributionSnapshot<TriageAdmittedSourceV1>,
    'contributions' | 'unavailablePlugins'>;

export function indexTriageSourceAvailabilityFailuresV1(snapshot: TriageSourceSnapshotV1, requestId?: string): ReadonlyMap<string, TriageSourceFailureV1> {
    return new Map((snapshot.unavailablePlugins ?? []).map(cause => [cause.pluginId, {
        class: 'unknown' as const, code: cause.code, detail: cause.pluginId,
        ...(requestId === undefined ? {} : { requestId }),
    }]));
}

/**
 * The host-owned execution of one admitted operation handle. Only the original
 * host-created handle carries authority, so it is passed through untouched.
 */
export type TriageAdmittedOperationExecutorV1 = (
    operation: AdmittedTargetedOperationExecutionHandle<TriageScanInputV1, TriageScanResultV1, 'scan'>,
    input: TriageScanInputV1,
    options?: PluginCancellationOptions,
) => Promise<TriageScanResultV1>;

export type TriageListEntriesDepsV1 = Readonly<{
    requestId?: string;
    /** The `source-instances` Collection. This Action never writes it. */
    sourceInstances: Pick<CorpusCollectionHandleV1, 'query' | 'get' | 'identityTag'>;
    /** The current admitted view of this target's own sources point. */
    readSourceSnapshot: (options?: PluginCancellationOptions) => Promise<TriageSourceSnapshotV1>;
    executeScan: TriageAdmittedOperationExecutorV1;
    readInternalTasks?: () => Promise<TaskList | null>;
    executeScopeUnits?: (
        operation: AdmittedTargetedOperationExecutionHandle<TriageListScopeUnitsInputV1, TriageListScopeUnitsResultV1, 'listScopeUnits'>,
        input: TriageListScopeUnitsInputV1,
        options?: PluginCancellationOptions,
    ) => Promise<TriageListScopeUnitsResultV1>;
    nowMs: () => number;
    logger?: Pick<LoggerService, 'warn'>;
    signal?: AbortSignal;
    /** Tasks is a lens over this same scan/window owner. */
    taskOnly?: boolean;
}>;

function lensFrom(
    input: TriageListEntriesInputV1,
    /** The lanes this request will actually walk, and so the frontiers it may return. */
    laneCount: number,
    taskOnly = false,
): TriageListLensV1 {
    return {
        ...(!taskOnly || input.tasks === undefined ? {} : { tasks: input.tasks }),
        order: input.order,
        ...(input.sort === undefined ? {} : { sort: input.sort }),
        // The one closed policy owner decides. An omitted or unrecognized
        // ladder resolves to the retained default rather than to no order at
        // all, and it is never repaired into a nearby one.
        smartPolicy: parseCorpusSmartPolicy(input.smartPolicy) ?? CORPUS_DEFAULT_SMART_POLICY_V1,
        query: input.query ?? '',
        filters: input.filters ?? TRIAGE_LIST_NO_FILTERS_V1,
        // The requested share stays within the finite wire maximum. The scan
        // owner decides the capacity needed for its first atomic native page;
        // the result projection below consumes that decision without cutting
        // rows behind the returned provider frontier.
        limit: Math.max(0, Math.min(input.limit, triageListRowBudgetV1(laneCount))),
    };
}

function selectionAdmits(input: TriageListEntriesInputV1, sourceInstanceId: string): boolean {
    return input.sources.kind === 'allConfigured'
        || input.sources.sourceInstances.some(source => source.sourceInstanceId === sourceInstanceId);
}

function walkAdmits(input: TriageListEntriesInputV1, sourceInstanceId: string): boolean {
    return selectionAdmits(input, sourceInstanceId)
        && (input.sources.kind !== 'allConfigured' || input.resume === undefined
            || input.resume.some((frontier) => frontier.sourceInstanceId === sourceInstanceId));
}

/**
 * The lane frontiers this request carries in, keyed the one way a lane is
 * addressed.
 *
 * A token naming a connection this request does not walk is simply never looked
 * up. That is deliberate: a stale frontier is not a malformed request, and
 * refusing the invocation over one would cost the caller their whole list —
 * the whole-result rejection `PLAN.md` §0a A9 names as the harm.
 */
function resumeByInstanceId(
    input: TriageListEntriesInputV1,
): ReadonlyMap<string, NonNullable<TriageListEntriesInputV1['resume']>[number]> {
    const byInstance = new Map<
        string,
        NonNullable<TriageListEntriesInputV1['resume']>[number]
    >();
    for (const entry of input.resume ?? []) {
        byInstance.set(entry.sourceInstanceId, entry);
    }
    return byInstance;
}

/**
 * One assembled pass, before any wire projection.
 *
 * The list Action projects it to its own bounded wire rows; the search Action
 * projects the same rows to bounded search items. Both read the SAME assembled
 * window, so a query cannot find in one surface what it cannot find in the
 * other, and neither owns a second scan, fold, order or matcher.
 */
export type TriageAssembledListPassV1 = Readonly<{
    admittedSources: ReadonlyMap<string, TriageAdmittedSourceV1>;
    configuredSources: TriageListEntriesResultV1['configuredSources'];
    configuredSourcesStatus: 'complete' | 'truncated';
    configuredSourcesNextCursor?: string;
    window: TriageListWindowV1;
    taskProjection?: InternalTaskListProjection;
    /** Absent when no walked lane stopped with more to give. */
    continuations?: TriageListEntriesResultV1['window']['continuations'];
}>;

export async function assembleTriageListPass(
    input: TriageListEntriesInputV1,
    deps: TriageListEntriesDepsV1,
): Promise<TriageAssembledListPassV1> {
    const sourceSnapshot = await deps.readSourceSnapshot(deps.signal ? { signal: deps.signal } : undefined);
    const admittedByQualifiedId = indexTriageAdmittedSourcesV1(sourceSnapshot.contributions);
    const options = { ...(deps.signal ? { signal: deps.signal } : {}),
        accountDataSources: readAccountDataSourceRecordsV1(admittedByQualifiedId) };
    const resumeByInstance = resumeByInstanceId(input);
    const sources = input.sources;
    const configured = await (
        sources.kind === 'allConfigured'
            ? input.sort !== undefined && input.limit > 0
                ? readActiveConfiguredSourceRows(deps.sourceInstances, options)
                : readActiveConfiguredSourceRowPage(deps.sourceInstances, {
                limit: MAX_TRIAGE_LIST_SOURCE_BATCH_V1,
                ...(sources.cursor === undefined ? {} : { cursor: sources.cursor }),
            }, options)
            : readSelectedActiveConfiguredSourceRows(deps.sourceInstances, sources.sourceInstances, options)
    );
    const configuredRows = configured.rows.flatMap(row => {
        const contribution = admittedByQualifiedId.get(row.sourceQualifiedId);
        const selectedKindIds = deps.taskOnly
            ? contribution?.descriptor.kinds.filter(kind => kind.task === true).map(kind => kind.id)
            : undefined;
        if (selectedKindIds?.length === 0) return [];
        const declaredKindIds = contribution?.descriptor?.kinds.map((kind) => kind.id) ?? [];
        // Missing contribution admission cannot invoke a source or retire its configured row.
        return [{ row, contribution, selectedKindIds, declaredKindIds,
            available: contribution !== undefined && declaredKindIds.length > 0 }];
    });
    const selectedSortSourceIds = input.sort === undefined ? undefined : new Set(selectTriageListSourcesV1(
        configured.rows.map(row => row.configured.instance), input.filters ?? TRIAGE_LIST_NO_FILTERS_V1,
    ).map(source => source.sourceInstanceId));
    const configuredRecords = configured.records;
    const configuredSourcesStatus = configured.status;
    const configuredSourcesNextCursor = 'nextCursor' in configured ? configured.nextCursor : undefined;

    const availabilityFailures = indexTriageSourceAvailabilityFailuresV1(sourceSnapshot, deps.requestId);

    /** Every instance this request set out to cover, invocable or not. */
    const intended: TriageListIntendedSourceV1[] = [];
    const lanes: TriageScanLaneV1[] = [];
    let taskList: TaskList | null = null;
    let taskReadFailure: Readonly<{ error: unknown }> | undefined;
    let taskListPromise: Promise<TaskList | null> | undefined;
    const unknownCompletedCoverage = new Set<string>();
    const configurationBySourceInstanceId = new Map(configuredRecords.map((record) => [
        record.value.configured.instance.sourceInstanceId,
        record,
    ]));
    const includeConfiguredScope = input.includeConfiguredScope !== false || input.sort !== undefined;
    const configuredScopes = new Map<string, NonNullable<TriageListEntriesResultV1['configuredSources'][number]['scope']>>();
    const scopeReadByInstanceId = new Map<string, Promise<void>>();
    const configuredSourcesRead = Promise.all(configuredRows.map(({ row, contribution }) => {
        if (!includeConfiguredScope || contribution === undefined) return Promise.resolve();
        const sourceInstanceId = row.configured.instance.sourceInstanceId;
        const unit = contribution.descriptor.scopeUnit;
        const operation = contribution.operations.listScopeUnits;
        if (unit === undefined || operation === undefined || deps.executeScopeUnits === undefined) return Promise.resolve();
        const configured = row.configured;
        const readPromise = (async () => {
            let projection: TriageListScopeUnitsResultV1;
            try {
                // Decode only retained source-owned bytes. No fabricated discovery
                // locator/stability, provider directory read or aggregate token parser.
                const result = await deps.executeScopeUnits!(operation, { v: 1, mode: 'configured', draft: triageConfiguredScopeDraft(configured) }, options);
                const parsed = TriageListScopeUnitsResultV1Schema.safeParse(result);
                projection = parsed.success ? parsed.data : { kind: 'failed',
                    failure: { class: 'unsupportedContract', code: 'scope_projection_invalid' } };
            } catch (error) {
                if (deps.signal?.aborted) throw error;
                const requestId = readPluginErrorRequestIdV1(error);
                const failure = isPluginError(error)
                    ? TriageSourceFailureV1Schema.safeParse({ class: 'unknown', code: error.code,
                        ...(requestId === undefined ? {} : { requestId }) })
                    : undefined;
                projection = { kind: 'failed', failure: failure?.success ? failure.data
                    : { class: 'unknown', code: 'scope_projection_unavailable' } };
            }
            configuredScopes.set(sourceInstanceId, { unit, projection });
        })();
        scopeReadByInstanceId.set(sourceInstanceId, readPromise);
        return readPromise;
    })).then(() => configuredRows.map(({ row, contribution, available }): TriageListEntriesResultV1['configuredSources'][number] => {
        const source = {
            pluginId: row.configured.instance.source.pluginId,
            localId: row.configured.instance.source.localId,
        };
        const configuration = configurationBySourceInstanceId.get(
            row.configured.instance.sourceInstanceId,
        )!;
        const connectionLabel = row.configured.locator?.displayLabel;
        const sourceName = contribution?.descriptor?.displayName;
        const displayLabel = connectionLabel === undefined
            ? (sourceName === undefined ? undefined : projectTriageDisplayTextV1(sourceName))
            : projectTriageDisplayTextV1(sourceName === undefined || sourceName === connectionLabel
                ? connectionLabel : `${sourceName} · ${connectionLabel}`);
        const configuredScope = configuredScopes.get(row.configured.instance.sourceInstanceId);
        // Source-owned configuration metadata can refine a static declaration.
        // A failed projection cannot establish a configured capability.
        const sortFields = configuredScope?.projection.kind === 'failed' ? undefined
            : configuredScope?.projection.sortFields ?? contribution?.descriptor.sortFields;
        const availabilityFailure = available ? undefined : availabilityFailures.get(source.pluginId);
        return {
            sourceInstanceId: row.configured.instance.sourceInstanceId,
            configurationRowId: configuration.rowId,
            source,
            configurationRevision: configuration.revision,
            ...(displayLabel === undefined
                ? {}
                : { displayLabel: displayLabel.value, ...(displayLabel.truncated ? { projectionTruncated: true as const } : {}) }),
            available,
            ...(availabilityFailure === undefined ? {} : { availabilityFailure }),
            ...(sortFields === undefined ? {} : { sortFields }),
            ...(configuredScope === undefined ? {} : { scope: configuredScope }),
        };
    }));
    for (const { row, contribution, selectedKindIds, declaredKindIds, available } of configuredRows) {
        const source = row.configured.instance.source;
        if (input.limit === 0 || !walkAdmits(input, row.configured.instance.sourceInstanceId)
            || selectedSortSourceIds !== undefined && !selectedSortSourceIds.has(row.configured.instance.sourceInstanceId)) continue;
        // Selected, so this window is answering for it either way. A source that
        // cannot be invoked becomes an unfinished lane rather than a silent
        // absence, which is what keeps the coverage claim about what was asked.
        intended.push({ sourceInstanceId: row.configured.instance.sourceInstanceId, source });
        if (!available || contribution === undefined) continue;
        const completedKindIds = selectedKindIds === undefined || input.tasks === undefined ? []
            : contribution.descriptor.kinds.filter(kind => kind.task === true && kind.taskCapabilities?.completedScan === true)
                .map(kind => kind.id);
        if (selectedKindIds !== undefined && input.tasks !== undefined && completedKindIds.length < selectedKindIds.length) {
            unknownCompletedCoverage.add(row.configured.instance.sourceInstanceId);
        }
        const resume = resumeByInstance.get(row.configured.instance.sourceInstanceId);
        lanes.push({
            sourceInstanceId: row.configured.instance.sourceInstanceId,
            source,
            declaredKindIds,
            ...(input.sort === undefined ? {} : { sort: input.sort }),
            ...(contribution.descriptor.minimumScanPageSize === undefined ? {} : {
                minimumScanPageSize: contribution.descriptor.minimumScanPageSize,
            }),
            ...(selectedKindIds === undefined ? {} : { selectedKindIds }),
            ...(completedKindIds.length === 0 || input.tasks === undefined ? {} : {
                completed: { kindIds: completedKindIds, sinceMs: input.tasks.completedSinceMs },
            }),
            configured: row.configured,
            ...(input.query?.trim() ? { query: input.query.trim() } : {}),
            ...(resume === undefined
                ? {}
                : { resume: resume.continuation, retained: resume.retained, pageLimit: resume.pageLimit }),
            scan: async (scanInput, scanOptions) => {
                if (deps.readInternalTasks !== undefined && isInternalTaskConfiguredInstanceV1(scanInput.instance)) {
                    if (taskListPromise !== undefined) await taskListPromise;
                    if (taskReadFailure !== undefined) throw taskReadFailure.error;
                    return projectInternalTaskScan(scanInput, taskList);
                }
                return await deps.executeScan(contribution.operations.scan, scanInput, scanOptions);
            },
        });
    }

    const lens = lensFrom(input, lanes.length, deps.taskOnly);
    // One transport page walks every admitted lane fairly without fetching rows
    // the result cannot carry. The shared per-lane geometry is the largest whole
    // share whose first round fits the result row budget. The pass honors a
    // source-declared native minimum, promoting capacity for the first lane's
    // atomic page. Later pages that cannot fit retain their ordered frontier.
    const pageLimit = Math.max(
        1,
        Math.floor(lens.limit / Math.max(lanes.length, 1)),
    );
    const taskLane = deps.readInternalTasks === undefined ? undefined
        : lanes.find(lane => isInternalTaskConfiguredInstanceV1(lane.configured));
    const [{ pass, loadedTaskList }, configuredSources] = await Promise.all([
        (async () => {
            // Admission owns the selected-source capability decision. An agent cannot
            // request a field that the same lens would not offer in the UI.
            // Only selected sort sources that declare listScopeUnits need to settle before scan.
            let sortSupported = true;
            if (input.sort !== undefined) {
                const selectedForSort = configuredRows.filter(({ row }) =>
                    selectionAdmits(input, row.configured.instance.sourceInstanceId)
                    && selectedSortSourceIds?.has(row.configured.instance.sourceInstanceId),
                );
                const pendingSelectedScopes = selectedForSort.flatMap(({ row }) => {
                    const read = scopeReadByInstanceId.get(row.configured.instance.sourceInstanceId);
                    return read === undefined ? [] : [read];
                });
                if (pendingSelectedScopes.length > 0) await Promise.all(pendingSelectedScopes);
                sortSupported = readTriageListSortFieldsV1(selectedForSort.map(({ row, contribution }) => {
                    const configuredScope = configuredScopes.get(row.configured.instance.sourceInstanceId);
                    const sortFields = configuredScope?.projection.kind === 'failed' ? undefined
                        : configuredScope?.projection.sortFields ?? contribution?.descriptor.sortFields;
                    return { sortFields };
                })).includes(input.sort.field);
            }
            const admittedLanes = sortSupported ? lanes : lanes.map(lane => ({ ...lane,
                scan: async (): Promise<TriageScanResultV1> => ({ kind: 'failed', failure: {
                    class: 'unsupportedContract', code: 'triage/sortUnsupported',
                } }),
            }));
            // An explicitly selected new lane starts before existing walks deepen.
            // Other unfinished lanes keep the rotation order returned by scanPass;
            // configured-row ordering must not restart the rotation on every window.
            const admittedByInstance = input.resume === undefined
                ? null
                : new Map(admittedLanes.map((lane) => [lane.sourceInstanceId, lane]));
            const orderedLanes = admittedByInstance === null ? admittedLanes : [
                ...admittedLanes.filter((lane) => !resumeByInstance.has(lane.sourceInstanceId)),
                ...[...resumeByInstance.keys()].flatMap((sourceInstanceId) => {
                    const lane = admittedByInstance.get(sourceInstanceId);
                    return lane === undefined ? [] : [lane];
                }),
            ];
            if (taskLane !== undefined && lens.limit > 0) {
                taskListPromise = (async (): Promise<TaskList | null> => {
                    try { taskList = await deps.readInternalTasks!(); }
                    catch (error) {
                        if (deps.signal?.aborted) throw error;
                        // The scan pass projects the native refusal on its lane while peers remain readable.
                        taskReadFailure = { error };
                        return null;
                    }
                    return taskList;
                })();
            }
            const [pass, loadedTaskList] = await Promise.all([
                runTriageScanPass({
                    lanes: orderedLanes,
                    pageLimit,
                    observationBudget: lens.limit,
                    nowMs: deps.nowMs,
                    logger: deps.logger,
                    ...(deps.signal ? { signal: deps.signal } : {}),
                }),
                taskListPromise ?? null,
            ]);
            return { pass, loadedTaskList };
        })(),
        configuredSourcesRead,
    ]);

    const settledLanes = pass.lanes.map(lane => (
        unknownCompletedCoverage.has(lane.sourceInstanceId) ? { ...lane, exhausted: false,
            health: lane.health.kind === 'walkFinished'
                ? { kind: 'partial' as const, reason: 'completedScanUnavailable' } : lane.health,
        } : lane
    ));

    // This Action is stateless. Retained callers reconcile its admitted wire output at their mounted fold baseline.
    const window: TriageListWindowV1 = foldTriageListWindow({
        observations: pass.observations,
        lanes: triageListCoverageLanes({
            intended,
            walked: settledLanes,
        }),
        configuredSourcesStatus,
        activeSourceInstanceIds: configuredSources
            .filter((summary) => summary.available)
            .map((summary) => summary.sourceInstanceId),
        lens: { ...lens, limit: pass.observationBudget },
        assembledAtMs: deps.nowMs(),
    });

    // Every lane that stopped with more to give, in the rotation's own order.
    // All of them: the row budget above already reserved the bytes for one
    // frontier per walked lane, so there is nothing here to cut — and cutting
    // is what starved the tail of the rotation on every page (`PLAN.md` §0a
    // A9a).
    const continuations = pass.stopped;

    let taskProjection: InternalTaskListProjection | undefined;
    if (taskLane !== undefined) {
        const refs = window.rows.filter(row => row.content?.sourceInstanceId === taskLane.sourceInstanceId).map(row => row.entryRef);
        const keyOf = (ref: typeof refs[number]) => JSON.stringify(entryReferenceComponents(ref));
        const relation = loadedTaskList === null ? { kind: 'failed' as const,
            failure: INTERNAL_TASK_DATA_UNAVAILABLE_V1 }
            : projectInternalTaskSessionLinks({}, loadedTaskList);
        // A partial inventory says which retained entries could not be opened.
        // Publish those facts even though this scan cannot produce their rows.
        const refKeys = new Set(refs.map(keyOf));
        if (relation.kind === 'partial') for (const localRef of relation.unavailableRefs) {
            const entryRef = { source: taskLane.source, ...localRef };
            if (!refKeys.has(keyOf(entryRef))) { refs.push(entryRef); refKeys.add(keyOf(entryRef)); }
        }
        const selectedIds = new Set(refs.filter(ref => ref.collisionScope === 'personal').map(ref => ref.entryId));
        const statusFactsByEntry = new Map<string, Pick<InternalTaskListProjection['entries'][number], 'claim' | 'hasEarlierWork' | 'savedJobLeadSessionId' | 'about' | 'outsideWorkOutcome'>>();
        const groupTasks = new Set<string>();
        const jobFactsByEntry = new Map<string, Pick<InternalTaskListProjection['entries'][number], 'job' | 'jobTasks'>>();
        if (loadedTaskList !== null) {
            const refOf = (task: typeof loadedTaskList.todos[number]) => ({ source: taskLane.source, ...internalTaskLocalRefV1(task.id,
                task.ownerAccountId === loadedTaskList.scope.accountId ? undefined : task.ownerAccountId) });
            for (const [task, { task: job, ...jobTasks }] of projectInternalTaskJobsV1(loadedTaskList)) {
                const jobRef = refOf(job);
                jobFactsByEntry.set(keyOf(refOf(task)), { job: jobRef });
                jobFactsByEntry.set(keyOf(jobRef), { jobTasks: { ...jobTasks, sessionIds: [...jobTasks.sessionIds] } });
            }
        }
        if (loadedTaskList !== null) for (const task of loadedTaskList.todos) {
            const owner = task.ownerAccountId === loadedTaskList.scope.accountId ? undefined : task.ownerAccountId;
            const key = keyOf({ source: taskLane.source, ...internalTaskLocalRefV1(task.id, owner) });
            if (!refKeys.has(key)) continue;
            if (owner === undefined && 'group' in task && task.group === true) groupTasks.add(key);
            const { hasEarlierWork, savedJobLeadSessionId } = readInternalTaskStatusFacts(task);
            const claim = task.attemptBinding !== undefined && task.version !== undefined
                ? { attemptBinding: task.attemptBinding, version: task.version,
                    ...(task.claimedAt === undefined ? {} : { claimedAt: task.claimedAt }) }
                : undefined;
            const about = task.about;
            const acceptance = about === undefined ? undefined : readTodoReturnAcceptanceV1(task);
            const outsideWorkOutcome = acceptance?.pullRequest === 'merged' ? 'merged'
                : acceptance?.by === undefined ? undefined : 'accepted';
            if (claim !== undefined || hasEarlierWork !== undefined || savedJobLeadSessionId !== undefined || about !== undefined) statusFactsByEntry.set(key, {
                ...(about === undefined ? {} : { about }),
                ...(outsideWorkOutcome === undefined ? {} : { outsideWorkOutcome }),
                ...(claim === undefined ? {} : { claim }), ...(hasEarlierWork === undefined ? {} : { hasEarlierWork }),
                ...(savedJobLeadSessionId === undefined ? {} : { savedJobLeadSessionId }),
            });
        }
        const linksByEntry = new Map<string, Array<InternalTaskListProjection['entries'][number]['result']['links'][number]>>();
        if (relation.kind !== 'failed') for (const { localRef, ...link } of relation.links) {
            const entryRef = { source: taskLane.source, ...localRef };
            const key = keyOf(entryRef);
            const links = linksByEntry.get(key) ?? [];
            links.push({ ...link, entryRef, sourceInstanceId: taskLane.sourceInstanceId });
            linksByEntry.set(key, links);
        }
        const unavailableKeys = new Set(relation.kind === 'partial'
            ? relation.unavailableRefs.map(ref => keyOf({ source: taskLane.source, ...ref })) : []);
        taskProjection = {
            sourceInstanceId: taskLane.sourceInstanceId,
            ...(loadedTaskList === null ? {} : { order: { scope: loadedTaskList.scope,
                undoneOrder: loadedTaskList.undoneOrder.filter(id => selectedIds.has(id)) } }),
            ...(relation.kind === 'failed' ? { failure: relation.failure } : {}),
            entries: refs.map(entryRef => {
                const key = keyOf(entryRef);
                const unavailable = relation.kind === 'failed' || unavailableKeys.has(key);
                const statusFacts = unavailable ? undefined : statusFactsByEntry.get(key);
                const health = relation.kind === 'failed' ? relation : unavailable
                    ? { kind: 'partial' as const, unavailableRefs: [entryRef] } : { kind: 'complete' as const };
                return { entryRef, ...statusFacts, ...(unavailable ? {} : jobFactsByEntry.get(key)),
                    ...(!unavailable && groupTasks.has(key) ? { groupTask: true as const } : {}),
                    result: { kind: relation.kind === 'failed' ? 'failed' as const : unavailable ? 'partial' as const : 'complete' as const,
                    links: linksByEntry.get(key) ?? [],
                    lanes: [{ source: taskLane.source, sourceInstanceId: taskLane.sourceInstanceId,
                        displayLabel: taskLane.configured.localInstanceKey, kindIds: ['task'], health }],
                } };
            }),
        };
    }

    return {
        admittedSources: admittedByQualifiedId,
        configuredSources,
        configuredSourcesStatus,
        ...(configuredSourcesNextCursor === undefined ? {} : { configuredSourcesNextCursor }),
        window,
        ...(taskProjection === undefined ? {} : { taskProjection }),
        ...(continuations.length === 0 ? {} : { continuations }),
    };
}

/** The bounded wire projection of one assembled pass. */
export async function listTriageEntries(
    input: TriageListEntriesInputV1,
    deps: TriageListEntriesDepsV1,
): Promise<TriageListEntriesResultV1> {
    const pass = await assembleTriageListPass(input, deps);
    return {
        v: 1,
        configuredSources: pass.configuredSources,
        configuredSourcesStatus: pass.configuredSourcesStatus,
        ...(pass.configuredSourcesNextCursor === undefined
            ? {}
            : { configuredSourcesNextCursor: pass.configuredSourcesNextCursor }),
        window: {
            v: 1,
            ...(pass.taskProjection === undefined ? {} : { taskProjection: pass.taskProjection }),
            rows: toTriageListWireRows(pass.window),
            lanes: pass.window.lanes,
            coverage: pass.window.coverage,
            ...(pass.continuations === undefined || pass.continuations.length === 0
                ? {}
                : { continuations: pass.continuations }),
            assembledAtMs: pass.window.assembledAtMs,
        },
    };
}

/**
 * The registered Action handler. It binds the narrow owner above to the exact
 * invocation context the host supplies and adds no dispatch, cache or registry
 * of its own.
 */
export function createTriageListEntriesDeps(
    context: Pick<TriageDataActionContext, 'signal' | 'requestId'> & Readonly<{
        services: Pick<TriageDataActionContext['services'], 'storage' | 'targetedContributions' | 'actions'>;
    }>,
    lens?: Readonly<{ taskOnly?: boolean }>,
): TriageListEntriesDepsV1 {
    return {
        sourceInstances: bindCorpusCollections(requireTriageAccountStorage(context)).sourceInstances,
        readInternalTasks: () => readPassInternalTaskList(context),
        readSourceSnapshot: async (options) => {
            const observation = context.services.targetedContributions.observeForSelf(
                TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1,
                { onInvalidated: () => {} },
            );
            try {
                return await observation.readCurrent(options);
            } finally {
                observation.dispose();
            }
        },
        executeScan: async (operation, scanInput, options) => admitSourceFacts(await context.services.actions
            .executeAdmittedTargetedOperation(operation, scanInput, { ...options, machineAvailability: 'current' })),
        executeScopeUnits: async (operation, scopeInput, options) => await context.services.actions
            .executeAdmittedTargetedOperation(operation, scopeInput, { ...options, machineAvailability: 'current' }),
        nowMs: () => Date.now(),
        taskOnly: lens?.taskOnly,
        requestId: context.requestId,
        signal: context.signal,
    };
}

export function createTriageListEntriesActionHandler(lens?: Readonly<{ taskOnly?: boolean }>): TriageDataActionHandler<
    TriageListEntriesInputV1,
    TriageListEntriesResultV1
> {
    return async (input, context) => await listTriageEntries(input, createTriageListEntriesDeps(context, lens));
}
