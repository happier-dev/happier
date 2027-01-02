import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { isRecord, PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import { PLUGIN_ACTION_OUTCOME_UNKNOWN_CODE } from '@happier-dev/plugin-sdk/errors';
import { readTaskBlockerAddressV1 } from '@happier-dev/plugin-sdk/events';
import type { TriageDataActionContext } from '../actions/dataContext.js';
import type { Disposable, PluginWorkItemV1, PluginWorkItemsFindLinkedRequestV1, PluginWorkItemsFindLinkedResultV1, PluginWorkItemTransitionInputV1, PluginWorkItemsWatchRequestV1, PluginWorkItemsResolveRequestV1, PluginWorkItemsResolveResultV1, PluginWorkItemsRuntime } from '@happier-dev/plugin-sdk';
import { admitSourceFacts, buildTriageEntryRouteSegmentV1, readTriageEntryRouteSegmentV1,
    isInternalTaskReferenceV1, TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, TriageTaskWriteResultV1Schema,
    triageTaskStatusCategoryV1, type TriageTaskWriteResultV1 } from '@happier-dev/triage-protocol/v1';
import type { TriageEntryRefV1, TriageEntryLocatorV1, TriageGetInputV1 } from '@happier-dev/triage-protocol/v1';
import { projectTriageSourceInvocationFailureV1 } from '@happier-dev/triage-sources/runtime';
import { formatTriageEntrySessionTitle } from '../sessions/entrySessionLinks.js';
import { reobserveTriageEntry, type TriageReobserveEntryResultV1 } from '../actions/reobserveEntry.js';
import { TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1, type TriageTransitionTaskActionInputV1 } from '../actions/tasksProtocol.js';
import type { TriageReadSourceSessionLinksInputV1 } from '../actions/sessionLinksProtocol.js';
import { bindCorpusCollections } from '../corpus/collections/bindCorpusCollections.js';
import { renderSourceQualifiedId } from '../corpus/identity/components.js';
import { foldTriageListWindow, TRIAGE_LIST_DEFAULT_LENS_V1 } from '../projection/listWindow.js';
import { isCurrentTriageTaskTransitionV1 } from '../projection/taskTransitions.js';
import { requireTriageAccountStorage } from '../requiredAccountStorage.js';
import { createTriageSourceSessionRelations } from '../sessions/sourceSessionRelations.js';
import { observeTriageSourceSessionLinks } from '../sessions/sessionLinksObservation.js';
import { buildTriageRouteSubPathV1, TRIAGE_ROUTE_DEFAULT_LENS_V1 } from '../ui/navigation/location.js';
import { INTERNAL_TASK_SOURCE_RECORD_V1, isInternalTaskConfiguredInstanceV1 } from '../internalTasks/configuration.js';
import { getInternalTasks, INTERNAL_TASK_STATES_V1, projectInternalTaskSessionWorkRefs, readPassInternalTaskList } from '../internalTasks/source.js';
import { readInternalTaskDetailDataV1 } from '../internalTasks/detailData.js';
import { TRIAGE_APP_PAGE_LOCAL_ID_V1, TRIAGE_TASKS_PAGE_LOCAL_ID_V1 } from '../composer/openEntryDetails.js';

function isWorkSourcePiece(entryRef: TriageEntryRefV1, kind: Readonly<{ workflowSubject: string }> | undefined, includeWork: true | undefined): boolean {
    return includeWork === true && !isInternalTaskReferenceV1(entryRef)
        && (kind?.workflowSubject === 'issue' || kind?.workflowSubject === 'pullRequest');
}

// Matches the parallel source-read budget used by Linear hydration and GitHub issue observation.
const WORK_SOURCE_READ_CONCURRENCY = 6;

type WorkSourceUnavailableReason = NonNullable<NonNullable<PluginWorkItemV1['source']>['reason']>;

function readWorkSourceFailure(read: TriageReobserveEntryResultV1) {
    return read.kind === 'unavailable' ? read.failure
        : read.kind === 'observed' && read.observation.outcome.kind === 'unresolved' ? read.observation.outcome.failure
        : undefined;
}

function workSourceUnavailableReason(failure: ReturnType<typeof readWorkSourceFailure>): WorkSourceUnavailableReason {
    if (failure?.class === 'permission') return 'permission';
    if (failure?.class === 'transient' || failure?.class === 'rateLimit') return 'transient';
    return 'unavailable';
}

type WorkItemContext = Pick<TriageDataActionContext, 'services' | 'signal' | 'invokedAtMs'>;
const isJsonRecord = (value: JsonValue | undefined): value is Readonly<Record<string, JsonValue>> => isRecord(value);

// The Board creates a fresh context for each surface load, and passes that same
// context to discovery and resolution. Reuse the canonical pass-scoped reader.
function taskListForSurface(context: WorkItemContext) {
    return readPassInternalTaskList(context);
}
type ResolvedWorkItem = Readonly<{
    item: PluginWorkItemV1;
    entryRef: TriageEntryRefV1;
    sourceInstanceId: string;
    locator: TriageEntryLocatorV1;
    /** Every move a request may name. The item offers all but the state the Task is in; asking for that one again stays harmless. */
    transitionIds: readonly string[];
}> | Readonly<{ item: PluginWorkItemV1 }>;

export const TRIAGE_WORK_ITEMS_TRANSITION_ACTION_LOCAL_ID_V1 = 'work-items/transition-v1';

/** The host owns the watch signal; the relation owner owns asynchronous attachment. */
export const TRIAGE_WORK_ITEMS_RUNTIME: PluginWorkItemsRuntime = {
    resolve: resolveTriageWorkItems,
    findLinked: findLinkedTriageWorkItems,
    watch(request, changed, context) {
        const pending = observeTriageWorkItems(request, changed, context);
        void pending.catch(() => { if (!context.signal.aborted) changed(); });
        return () => { void pending.then(observation => observation.dispose()).catch(() => {}); };
    },
};

export async function findLinkedTriageWorkItems(request: PluginWorkItemsFindLinkedRequestV1, context: WorkItemContext): Promise<PluginWorkItemsFindLinkedResultV1> {
    context.signal.throwIfAborted();
    const sessionIds = new Set(request.sessionIds);
    if (sessionIds.size === 0) return { itemIds: [], complete: true };
    const relations = createTriageSourceSessionRelations(context, bindCorpusCollections(requireTriageAccountStorage(context)), undefined, () => taskListForSurface(context));
    const [{ sources }, read, tasks] = await Promise.all([
        relations.readSources(), relations.readSessions([...sessionIds]), taskListForSurface(context),
    ]);
    context.signal.throwIfAborted();
    // The relation owner supplies both proven links and coverage, including partial reads.
    const linked = read.links.flatMap(link => {
        const kind = sources.get(renderSourceQualifiedId(link.entryRef.source))?.descriptor.kinds.find(kind => kind.id === link.entryRef.kindId);
        return kind?.task === true || isWorkSourcePiece(link.entryRef, kind, request.includeNativeTaskFacts) ? [link.entryRef] : [];
    });
    const workLinks = request.includeNativeTaskFacts ? linked : undefined;
    const nativeSessionWork = tasks === null ? [] : projectInternalTaskSessionWorkRefs(tasks, sessionIds, workLinks);
    const refs = workLinks === undefined ? [...linked, ...nativeSessionWork] : [...nativeSessionWork, ...linked];
    const itemIds = [...new Set(refs.map(buildTriageEntryRouteSegmentV1))];
    return { itemIds, complete: read.kind === 'complete' };
}

export async function observeTriageWorkItems(request: PluginWorkItemsWatchRequestV1, changed: () => void, context: TriageDataActionContext): Promise<Disposable> {
    const entries = [...new Set(request.itemIds)].flatMap(itemId => {
        const entryRef = readTriageEntryRouteSegmentV1(itemId);
        return entryRef === null ? [] : [{ entryRef }];
    });
    const inputs: TriageReadSourceSessionLinksInputV1[] = [...new Set(request.sessionIds ?? [])].map(sessionId => ({ v: 1, sessionId }));
    if (entries.length > 0) inputs.push({ v: 1, entries });
    if (inputs.length === 0) return { dispose() {} };
    return observeTriageSourceSessionLinks(inputs, changed, context);
}

export async function transitionTriageWorkItem(request: PluginWorkItemTransitionInputV1, context: TriageDataActionContext): Promise<TriageTaskWriteResultV1> {
    const entryRef = readTriageEntryRouteSegmentV1(request.itemId);
    const transition = { v: 1 as const, transitionId: request.transitionId };
    let input: TriageTransitionTaskActionInputV1;
    if (entryRef !== null && isInternalTaskReferenceV1(entryRef)) {
        input = { ...transition, entryRef, sourceInstanceId: INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance.sourceInstanceId };
    } else {
        const current = (await readWorkItems({ serverId: request.serverId, itemIds: [request.itemId] }, context, { includeLinkedSessions: false })).get(request.itemId);
        if (current === undefined || !('transitionIds' in current) || !current.transitionIds.includes(request.transitionId)) {
            throw new PluginError({ code: 'unsupportedOperation', effectAttempted: false });
        }
        input = { ...transition, entryRef: current.entryRef, sourceInstanceId: current.sourceInstanceId, lastKnownLocator: current.locator };
    }
    const result = TriageTaskWriteResultV1Schema.parse(await context.services.actions.execute({
        pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, localId: TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1,
    }, input, { signal: context.signal }));
    switch (result.kind) {
        case 'applied':
            return result;
        case 'refused': {
            const { reason, message, retryable, details, requestId } = result;
            throw new PluginError({ code: reason, message, retryable, effectAttempted: false,
                details: requestId === undefined ? details : {
                    ...(isJsonRecord(details) ? details : details === undefined ? {} : { details }),
                    requestId,
                },
            });
        }
        case 'failed':
            throw new PluginError({ code: result.failure.code, message: result.failure.detail,
                details: result.failure, effectAttempted: false });
        case 'uncertain':
            throw new PluginError({ code: PLUGIN_ACTION_OUTCOME_UNKNOWN_CODE, message: result.failure?.detail,
                details: result.failure, effectAttempted: true });
    }
}

export async function resolveTriageWorkItems(
    request: PluginWorkItemsResolveRequestV1,
    context: WorkItemContext,
): Promise<PluginWorkItemsResolveResultV1> {
    const current = await readWorkItems(request, context);
    return Object.fromEntries(request.itemIds.map(id => [id, current.get(id)?.item ?? null]));
}

async function readWorkItems(
    request: PluginWorkItemsResolveRequestV1,
    context: WorkItemContext,
    options?: Readonly<{ includeLinkedSessions?: boolean }>,
): Promise<ReadonlyMap<string, ResolvedWorkItem>> {
    const includeLinkedSessions = options?.includeLinkedSessions ?? true;
    context.signal.throwIfAborted();
    const result = new Map<string, ResolvedWorkItem>();
    const entries = [...new Set(request.itemIds)].flatMap(itemId => {
        const entryRef = readTriageEntryRouteSegmentV1(itemId);
        return entryRef === null ? [] : [{ itemId, entryRef }];
    });
    if (entries.length === 0) return result;
    const relations = createTriageSourceSessionRelations(context, bindCorpusCollections(requireTriageAccountStorage(context)), undefined, () => taskListForSurface(context));
    const view = await relations.readSources();
    const tasks = entries.flatMap(entry => {
        const source = view.sources.get(renderSourceQualifiedId(entry.entryRef.source));
        const kind = source?.descriptor.kinds.find(kind => kind.id === entry.entryRef.kindId);
        const sourcePiece = isWorkSourcePiece(entry.entryRef, kind, request.includeNativeTaskFacts);
        return source && kind && (kind.task === true || sourcePiece) ? [{ ...entry, source, kind, sourcePiece }] : [];
    });
    const demands = tasks.map(task => ({ task,
        instances: view.configured.rows.filter(row => row.sourceQualifiedId === renderSourceQualifiedId(task.entryRef.source)),
    }));
    const internal = demands.flatMap(demand => demand.instances.flatMap(row => isInternalTaskConfiguredInstanceV1(row.configured)
        ? [{ task: demand.task, input: { v: 1, instance: row.configured,
            localRef: { kindId: demand.task.entryRef.kindId, collisionScope: demand.task.entryRef.collisionScope,
                entryId: demand.task.entryRef.entryId } } satisfies TriageGetInputV1 }] : []));
    // This plugin's task source composes its own admitted list once for both
    // observations and links. Other sources retain their targeted operations.
    const internalTasks = new Set(internal.map(demand => demand.task));
    const external = tasks.filter(task => !internalTasks.has(task));
    const taskList = internal.length === 0 ? Promise.resolve(null) : taskListForSurface(context);
    const [nativeResults, externalLinks, inventory] = await Promise.all([
        internal.length === 0
            ? Promise.resolve([])
            : taskList.then(list => getInternalTasks(internal.map(demand => demand.input), context, list, request.includeNativeTaskFacts)),
        !includeLinkedSessions || external.length === 0
            ? Promise.resolve([])
            : relations.readEntries(external.map(task => ({ entryRef: task.entryRef }))),
        taskList,
    ]);
    const native = new Map(nativeResults.map((result, index) => [internal[index]!.task, result]));
    const linked = new Map(external.map((task, index) => [task, externalLinks[index]?.result]));
    const read = ({ task, sourceInstanceId }: { task: (typeof tasks)[number]; sourceInstanceId: string }) => reobserveTriageEntry({
        entryRef: task.entryRef, sourceInstanceId,
        ...(task.sourcePiece ? { summaryOnly: true } : {}),
    }, {
        readConfiguredInstance: async id => view.configured.rows.find(row => row.configured.instance.sourceInstanceId === id)?.configured ?? null,
        readSourceSnapshot: async () => ({ contributions: [...view.sources.values()] }),
        executeGet: async (operation, input, options) => native.get(task)?.observation
            ?? admitSourceFacts(await context.services.actions.executeAdmittedTargetedOperation(operation, input, options)),
        nowMs: () => context.invokedAtMs, signal: context.signal,
    }).catch((error: unknown) => {
        if (!task.sourcePiece) throw error;
        context.signal.throwIfAborted();
        return { kind: 'unavailable', failure: projectTriageSourceInvocationFailureV1(error, 'workSourceReadFailed') } satisfies TriageReobserveEntryResultV1;
    });
    const operations = demands.flatMap(({ task, instances }) => instances.map(row => ({
        task, sourceInstanceId: row.configured.instance.sourceInstanceId,
    })));
    const [internalReads, externalReads] = await Promise.all([
        Promise.all(operations.filter(({ task }) => internalTasks.has(task)).map(async operation => ({ ...operation, result: await read(operation) }))),
        mapWithConcurrency(operations.filter(({ task }) => !internalTasks.has(task)), WORK_SOURCE_READ_CONCURRENCY,
            async operation => ({ ...operation, result: await read(operation) }), { signal: context.signal }),
    ]);
    const readsByTask = new Map<(typeof tasks)[number], TriageReobserveEntryResultV1[]>();
    for (const { task, result } of [...internalReads, ...externalReads]) {
        const reads = readsByTask.get(task);
        if (reads) reads.push(result);
        else readsByTask.set(task, [result]);
    }
    await Promise.all(demands.map(async ({ task, instances }) => {
        const reads = readsByTask.get(task) ?? [];
        const row = foldTriageListWindow({
            observations: reads.flatMap(read => read.kind === 'observed' ? [read.observation] : []),
            lanes: [], configuredSourcesStatus: 'complete',
            activeSourceInstanceIds: instances.map(row => row.configured.instance.sourceInstanceId),
            lens: { ...TRIAGE_LIST_DEFAULT_LENS_V1, limit: 1 }, assembledAtMs: context.invokedAtMs,
        }).rows[0];
        const links = includeLinkedSessions ? (native.get(task)?.sessionLinks ?? linked.get(task)) : undefined;
        const linkedSessions = links && 'links' in links
            ? links.links.map(link => ({ serverId: request.serverId, sessionId: link.sessionId })) : [];
        const tracker = task.source.descriptor.displayName;
        if (row?.selected.kind !== 'selected' || row.content === null) {
            if (task.sourcePiece && linkedSessions.length > 0) {
                const reasons = reads.map(read => workSourceUnavailableReason(readWorkSourceFailure(read)));
                const first = reasons[0];
                const reason = instances.length === 0 && view.configured.status === 'complete' ? 'disconnected'
                    : first !== undefined && reasons.every(candidate => candidate === first) ? first : 'unavailable';
                result.set(task.itemId, { item: {
                    title: linked.get(task)?.links[0]?.displayPath ?? task.kind.displayName, category: null, linkedSessions,
                    source: { tracker, unavailable: true, reason },
                } });
            }
            return;
        }
        if (includeLinkedSessions && links?.kind !== 'complete' && !task.sourcePiece) return;
        const snapshot = row.content.outcome.snapshot;
        const transitions = task.source.operations.transition === undefined ? undefined
            : (snapshot.taskCapabilities ?? task.kind.taskCapabilities)?.transitions?.flatMap(transition => {
                const category = triageTaskStatusCategoryV1(transition.state);
                return category === null || (transition.requiredFields?.length ?? 0) > 0 ? []
                    : [{ id: transition.id, label: transition.label, category, state: transition.state }];
            });
        const current = { label: snapshot.state.nativeLabel ?? null, state: snapshot.state };
        const offered = transitions?.filter(transition => !isCurrentTriageTaskTransitionV1(transition, current))
            .map(({ id, label, category }) => ({ id, label, category }));
        const nativeRead = native.get(task);
        const observation = request.includeNativeTaskFacts ? nativeRead?.observation : undefined;
        const nativeDetail = observation?.kind === 'present' ? readInternalTaskDetailDataV1(observation.detailData) : null;
        const claim = nativeRead?.claim;
        const hasEarlierWork = nativeRead?.hasEarlierWork;
        const savedJobLeadSessionId = nativeRead?.savedJobLeadSessionId;
        const state = INTERNAL_TASK_STATES_V1.find(candidate => candidate === nativeDetail?.state);
        const address = (nativeDetail !== null || claim !== undefined || hasEarlierWork !== undefined || savedJobLeadSessionId !== undefined) && inventory !== null
            ? readTaskBlockerAddressV1(task.entryRef, inventory.scope.accountId) : null;
        const savedLeadSessionId = request.includeNativeTaskFacts ? nativeRead?.savedLeadSessionId : undefined;
        const expectedVersion = observation?.kind === 'present' ? observation.snapshot.version : undefined;
        const children = snapshot.relations?.children;
        const item: PluginWorkItemV1 = {
            ...(address !== null && inventory !== null ? { task: {
                address,
                ...(nativeDetail === null ? {} : {
                    blockedBy: snapshot.relations?.blockedBy?.flatMap(ref => {
                        const blocker = readTaskBlockerAddressV1(ref, inventory.scope.accountId);
                        return blocker === null ? [] : [blocker];
                    }) ?? [],
                    ...(children?.total && children.completed !== undefined ? { steps: {
                        total: children.total,
                        completed: children.completed,
                        children: children.entries?.flatMap(ref => {
                            const child = readTaskBlockerAddressV1(ref, inventory.scope.accountId);
                            return child === null ? [] : [child];
                        }) ?? [],
                    } } : {}),
                    ...(state === undefined ? {} : { state }),
                    ...(snapshot.taskReadiness === undefined ? {} : { readiness: snapshot.taskReadiness }),
                    ...(expectedVersion === undefined ? {} : { version: expectedVersion }),
                    ...(nativeDetail.acceptance?.asked ? { returnToAccept: nativeDetail.acceptance.returnVersion } : {}),
                    ...(nativeDetail.earlierResult?.results === undefined ? {} : { returned: {
                        results: nativeDetail.earlierResult.results,
                        ...(nativeDetail.acceptance?.by === undefined ? {} : { acceptedBy: nativeDetail.acceptance.by }),
                    } }),
                    ...(nativeDetail.assignedAgent?.sessionId === undefined ? {} : { assigneeSessionId: nativeDetail.assignedAgent.sessionId }),
                }),
                ...(nativeRead?.finishedAtMs === undefined ? {} : { finishedAtMs: nativeRead.finishedAtMs }),
                ...(claim !== undefined ? { claim }
                    : nativeDetail?.earlierResult !== undefined ? { returnedBy: nativeDetail.earlierResult.by } : {}),
                ...(hasEarlierWork === undefined ? {} : { hasEarlierWork }),
                ...(savedJobLeadSessionId === undefined ? {} : { savedJobLeadSessionId }),
                ...(savedLeadSessionId === undefined || expectedVersion === undefined ? {} : {
                    savedTaskHandover: { leadSessionId: savedLeadSessionId, expectedVersion },
                }),
                ...(nativeRead?.about === undefined ? {} : { sourceItemId: buildTriageEntryRouteSegmentV1(nativeRead.about) }),
                ...nativeRead?.ownTaskFacts,
                ...(nativeRead?.parent === undefined ? {} : { parent: {
                    itemId: buildTriageEntryRouteSegmentV1(nativeRead.parent.ref), title: nativeRead.parent.title,
                } }),
                ...(nativeRead?.group ? { group: nativeRead.group } : {}),
            } } : {}),
            title: (task.sourcePiece ? formatTriageEntrySessionTitle(snapshot) : undefined) ?? snapshot.title,
            category: triageTaskStatusCategoryV1(snapshot.state),
            ...(snapshot.state.nativeLabel === undefined ? {} : { categoryLabel: snapshot.state.nativeLabel }),
            ...(snapshot.relations?.parent === undefined ? {} : { parentItemId: buildTriageEntryRouteSegmentV1(snapshot.relations.parent) }),
            linkedSessions,
            ...(task.sourcePiece ? { source: {
                tracker, ...(snapshot.designation ? { designation: snapshot.designation } : {}),
                ...(row.content.outcome.locator.webUrl === undefined ? {} : { url: row.content.outcome.locator.webUrl }),
            } } : {}),
            page: {
                pageId: task.sourcePiece ? TRIAGE_APP_PAGE_LOCAL_ID_V1 : TRIAGE_TASKS_PAGE_LOCAL_ID_V1,
                subPath: buildTriageRouteSubPathV1({
                    ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
                    ...(task.sourcePiece ? {} : { filters: { ...TRIAGE_ROUTE_DEFAULT_LENS_V1.filters, tasks: 'mine' } }),
                    selection: task.entryRef,
                }),
            },
            ...(offered === undefined || task.sourcePiece ? {} : { transitions: offered }),
        };
        result.set(task.itemId, { item, entryRef: task.entryRef, sourceInstanceId: row.selected.sourceInstanceId,
            locator: row.content.outcome.locator, transitionIds: transitions?.map(transition => transition.id) ?? [] });
    }));
    context.signal.throwIfAborted();
    return result;
}
