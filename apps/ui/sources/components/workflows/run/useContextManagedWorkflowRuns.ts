import * as React from 'react';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';

import { useWorkflowsAvailability } from '@/components/workflows/gating/workflowsAvailability';
import { retryServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { fireAndForget } from '@/utils/system/fireAndForget';

import type {
    WorkflowInvocationDetailV1,
    WorkflowRunInvocationIndexV1,
    WorkflowRunSummaryV1,
} from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowRunPrivateMetadataV1, WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { serverAccountScopeKeySuffix, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getStorage, useStorage, useActiveServerAccountScope, useActiveServerAccountScopeLifetime, useWorkflowRunRows } from '@/sync/domains/state/storage';
import { allSignals, useLayoutPresentationSignal, type LayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useOptionalSessionSurfacePresenceSignal } from '@/components/sessions/shell/sessionSurfacePresence';
import { useWorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { useWorkflowRoomWaitMachines } from './useWorkflowRoomWaitMachines';
import { describeWorkflowRoomWaitStatus, listWorkflowRoomWaitMachineIds, type WorkflowRecordedStatus } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { readWorkflowRunInvocationProgress, refreshWorkflowRunInvocationHistory } from '@/sync/domains/workflows/workflowInvocationReads';
import { subscribeVisibleWorkflowRunListInvalidation } from '@/sync/domains/workflows/workflowRunListInvalidation';
import { publishOpenedWorkflowRunDetail } from '@/sync/engine/workflows/refreshWorkflowRun';
import { discussionWorkflowRunListFilterId, selectWorkflowInvocationCurrentOpened, selectWorkflowInvocationOpened, selectWorkflowRunWindowInvocations, sessionWorkflowRunListFilterId, type SessionWorkflowRunListRelation } from '@/sync/store/domains/workflowRuns';
import {
    projectWorkflowFlow,
    type WorkflowFlowNodeRunState,
    type WorkflowFlowProjection,
} from '@/components/workflows/flow/workflowFlowProjection';
import {
    projectWorkflowFlowRunStates,
    projectWorkflowInvocationStructure,
    readCurrentWorkflowInvocationProgress,
    type WorkflowInvocationOpenedEvidence,
} from '@/components/workflows/run/workflowInvocationStructure';

/**
 * Contextual managed Workflow Runs from a Session or Discussion, using one list lifecycle.
 *
 * `originSessionId` selects provenance, `targetSessionId` selects destinations, and `workSessionId` selects
 * where results report. Discussions use `originDiscussionId` from the same storage owner. The
 * complete relation's summaries carry the canonical server attention fact.
 * They are asked of the same Action front door, so this hook adds no
 * second run store and invents no local attention rule. Following every byte
 * continuation also keeps an off-page approval discoverable.
 *
 * Row bodies land in the one Account-scoped Run row owner and are read back
 * from it, so a control the Run screen settles, or an exact invalidation,
 * reaches a mounted Session row at once. The same store retains the ordered
 * membership for this exact Home/Account/resource/relation, including across
 * consumer remounts. The Workflows collection's window reader owns initial
 * pages, continuations and typed Account changes for every mounted consumer.
 *
 * A Session origin is provenance, not ownership: these Runs keep their own
 * custody and stay inspectable from the Workflows collection after the Session
 * ends. This reader exists so the Session that started them offers the exact
 * entry point while it is still useful.
 */

export type SessionManagedWorkflowRunsState = Readonly<{
    phase: 'idle' | 'loading' | 'loaded' | 'failed';
    runs: readonly WorkflowRunSummaryV1[];
    metadataByRunId?: Readonly<Record<string, WorkflowRunPrivateMetadataV1 | null>>;
    supportsAnotherRoundByRunId?: Readonly<Record<string, boolean>>;
    callerAccessByRunId?: Readonly<Record<string, WorkflowRunGetResultV1['callerAccess']>>;
    activeWaits?: readonly WorkflowInvocationDetailV1[];
    /** Exactly the Run ids the server's attention predicate returned. */
    attentionRunIds: ReadonlySet<string>;
    /**
     * The most recent read failed.
     *
     * It is separate from `phase` because a failed refresh does not unlearn
     * what the previous one proved: `phase` stays `loaded` with its membership
     * intact and this says the content may be stale. Only a first read with
     * nothing known yet is `failed`.
     */
    refreshFailed: boolean;
    /** Time this window last completed a successful read; refresh attempts never advance it. */
    lastSuccessfulReadAt?: number | null;
    /** Whether more bounded pages remain behind the server cursor. */
    hasMore?: boolean;
    /** Whether a user-demanded continuation page is currently loading. */
    loadingMore?: boolean;
    /** Load the next bounded page on demand. */
    loadMore?: () => void;
    /** Re-ask this window through its existing read owner, without dropping retained rows. */
    retry: () => void;
}>;

const EMPTY_RUN_IDS: readonly string[] = Object.freeze([]);
const EMPTY_ATTENTION: ReadonlySet<string> = new Set<string>();
const EMPTY_RUNS: readonly WorkflowRunSummaryV1[] = Object.freeze([]);
const EMPTY_METADATA: Readonly<Record<string, WorkflowRunPrivateMetadataV1>> = Object.freeze({});
const EMPTY_CONTINUATION: Readonly<Record<string, boolean>> = Object.freeze({});
const EMPTY_ACCESS: Readonly<Record<string, WorkflowRunGetResultV1['callerAccess']>> = Object.freeze({});
const ALWAYS_PRESENTED_SIGNAL: LayoutPresentationSignal = Object.freeze({ get: () => true, subscribe: () => () => {} });

export function useSessionManagedWorkflowRuns(params: Readonly<{
    sessionId: string | null;
    serverId: string | null;
    enabled?: boolean;
    relation?: SessionWorkflowRunListRelation;
}>): SessionManagedWorkflowRunsState {
    return useContextManagedWorkflowRuns({
        resource: params.sessionId ? { kind: 'session', id: params.sessionId } : null,
        serverId: params.serverId, enabled: params.enabled, relation: params.relation,
    });
}

/** One canonical contextual query lifecycle; relation membership stays in the shared Run store. */
export function useContextManagedWorkflowRuns(params: Readonly<{
    resource: Readonly<{ kind: 'session' | 'discussion'; id: string }> | null;
    serverId: string | null;
    enabled?: boolean;
    companionPresented?: boolean;
    relation?: SessionWorkflowRunListRelation;
    accountLifetime?: ServerAccountScopeLifetime;
}>): SessionManagedWorkflowRunsState {
    const resourceId = params.resource?.id.trim() ? params.resource.id : null;
    const resourceKind = params.resource?.kind ?? 'session';
    const relation = params.relation ?? 'origin';
    const workflows = useWorkflowsAvailability(params.accountLifetime
        ? { scopeKind: 'spawn', serverId: params.accountLifetime.scope.serverId } : undefined);
    const layoutPresentationSignal = useLayoutPresentationSignal();
    const sessionPresenceSignal = useOptionalSessionSurfacePresenceSignal();
    const demandSignal = React.useMemo<LayoutPresentationSignal>(() => {
        const layoutSignal = params.companionPresented === true
            ? ALWAYS_PRESENTED_SIGNAL
            : layoutPresentationSignal;
        if (!sessionPresenceSignal) return layoutSignal;
        return allSignals(layoutSignal, {
            get: () => sessionPresenceSignal.get().presented,
            subscribe: sessionPresenceSignal.subscribe,
        });
    }, [layoutPresentationSignal, params.companionPresented, sessionPresenceSignal]);
    const enabled = (params.enabled ?? true) && workflows.available;
    const retainWhileResolving = (params.enabled ?? true) && workflows.resolving;
    const activeScope = useActiveServerAccountScope(params.serverId);
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const lifetime = params.accountLifetime ?? activeLifetime;
    const accountScope = params.accountLifetime?.scope ?? activeScope;
    const selected = resourceId !== null;
    const windowId = resourceKind === 'discussion' ? discussionWorkflowRunListFilterId(resourceId ?? '')
        : sessionWorkflowRunListFilterId(resourceId ?? '', relation);
    const window = useWorkflowRunWindow(windowId, {
        accountLifetime: accountScope === null ? null : lifetime,
        enabled: selected && (enabled || retainWhileResolving),
        demanded: selected && enabled,
        demandSignal,
        includeFailureDetails: false,
        ...(resourceKind === 'discussion' ? { readMode: 'complete' as const } : {}),
    });
    // Capability resolution releases demand without withdrawing already-proven rows.
    // Both selectors read the shared row owner; this hook owns no request or membership.
    const retainedRows = useWorkflowRunRows(retainWhileResolving ? window.runIds : EMPTY_RUN_IDS, accountScope);
    const rows = retainWhileResolving ? retainedRows : window.rows;
    const retry = React.useCallback(() => {
        if (!enabled && !retainWhileResolving) return;
        if (retainWhileResolving && lifetime?.isCurrent()) {
            fireAndForget(retryServerFeaturesSnapshot({ serverId: lifetime.scope.serverId }), {
                tag: 'useContextManagedWorkflowRuns.retryCapabilities',
            });
            return;
        }
        window.retry();
    }, [enabled, lifetime, retainWhileResolving, window.retry]);
    const runs = React.useMemo(
        () => rows.length === 0 ? EMPTY_RUNS : rows.flatMap(row => row.summary ? [row.summary] : []),
        [rows],
    );
    const metadataByRunId = React.useMemo(() => {
        const entries = rows.flatMap(row => row.metadata ? [[row.id, row.metadata] as const] : []);
        return entries.length === 0 ? EMPTY_METADATA : Object.fromEntries(entries);
    }, [rows]);
    const supportsAnotherRoundByRunId = React.useMemo(() => {
        const entries = rows.flatMap(row => row.supportsAnotherRound === undefined ? [] : [[row.id, row.supportsAnotherRound] as const]);
        return entries.length === 0 ? EMPTY_CONTINUATION : Object.fromEntries(entries);
    }, [rows]);
    const callerAccessByRunId = React.useMemo(() => {
        const entries = rows.flatMap(row => row.callerAccess === undefined ? [] : [[row.id, row.callerAccess] as const]);
        return entries.length === 0 ? EMPTY_ACCESS : Object.fromEntries(entries);
    }, [rows]);
    const attentionRunIds = React.useMemo(() => {
        const ids = runs.filter(run => run.attentionRequired).map(run => run.id);
        return ids.length ? new Set(ids) : EMPTY_ATTENTION;
    }, [runs]);
    const unavailable = enabled && selected && (accountScope === null || lifetime?.isCurrent() !== true);
    const phase: SessionManagedWorkflowRunsState['phase'] = !selected || (!enabled && !retainWhileResolving) ? 'idle'
        : unavailable ? 'failed' : window.knownAt !== null ? 'loaded' : window.status;
    const refreshFailed = unavailable || (selected && window.status === 'failed')
        || (retainWhileResolving && window.knownAt !== null);
    const lastSuccessfulReadAt = window.knownAt;
    return React.useMemo(
        () => ({
            phase, runs, metadataByRunId, supportsAnotherRoundByRunId, callerAccessByRunId, attentionRunIds, activeWaits: window.activeWaits,
            refreshFailed, lastSuccessfulReadAt, hasMore: window.hasMore, loadingMore: window.loadingMore,
            loadMore: window.loadMore, retry,
        }),
        [attentionRunIds, lastSuccessfulReadAt, metadataByRunId, supportsAnotherRoundByRunId, callerAccessByRunId,
            phase, refreshFailed, retry, runs, window.activeWaits, window.hasMore, window.loadMore, window.loadingMore],
    );
}

export type SessionManagedWorkflowRunFlow = Readonly<{
    projection: WorkflowFlowProjection;
    runStates: ReadonlyMap<string, readonly WorkflowFlowNodeRunState[]>;
}>;

const EMPTY_INVOCATIONS: readonly WorkflowRunInvocationIndexV1[] = Object.freeze([]);
const pendingFlowRunDefinitions = new WeakMap<ServerAccountScopeLifetime, Map<string, Promise<WorkflowDefinitionV1 | null>>>();

function readFlowRunDefinitionOnce(
    lifetime: ServerAccountScopeLifetime,
    runId: string,
    signal: AbortSignal,
): Promise<WorkflowDefinitionV1 | null> {
    const cached = getStorage().getState().workflowRunDetailsById[workflowRunStoreKey(runId, lifetime.scope)]?.definition;
    if (cached) return Promise.resolve(cached);
    let byRunId = pendingFlowRunDefinitions.get(lifetime);
    if (!byRunId) {
        byRunId = new Map();
        pendingFlowRunDefinitions.set(lifetime, byRunId);
    }
    const inFlight = byRunId.get(runId);
    if (inFlight) return inFlight;
    const abort = new AbortController();
    const retirement = lifetime.onRetire(() => abort.abort());
    const pending = createWorkflowRunDetailActions({ accountLifetime: lifetime }).getRun(runId, abort.signal, { includeUsage: false }).then(
        (detail) => {
            if (!lifetime.isCurrent()) return null;
            publishOpenedWorkflowRunDetail(detail, lifetime.scope);
            return detail.definition;
        },
        () => null,
    ).finally(() => {
        retirement.dispose();
        if (byRunId?.get(runId) === pending) byRunId.delete(runId);
    });
    byRunId.set(runId, pending);
    // Keep caller cancellation local without aborting a shared in-flight read for sibling rows.
    if (signal.aborted) return Promise.resolve(null);
    return pending;
}

function projectRunFlowDefinition(definition: WorkflowDefinitionV1): WorkflowFlowProjection {
    return projectWorkflowFlow(definition, undefined, undefined, { presentation: 'run' });
}

function projectRunFlowStates(
    definition: WorkflowDefinitionV1,
    invocations: readonly WorkflowRunInvocationIndexV1[],
    evidence?: ReadonlyMap<string, WorkflowInvocationOpenedEvidence>,
    recordedStatuses?: ReadonlyMap<string, WorkflowRecordedStatus>,
): SessionManagedWorkflowRunFlow['runStates'] {
    const structure = projectWorkflowInvocationStructure({ definition, invocations, invocationEvidenceById: evidence });
    return projectWorkflowFlowRunStates({ invocations, structure, recordedStatuses });
}

/** One press uses the mini-map's authored flow and full history with the opened worker/result evidence. */
export async function readSessionManagedWorkflowRunFlow(
    runId: string, lifetime: ServerAccountScopeLifetime, signal: AbortSignal, minimumHistoryRevision?: number,
): Promise<SessionManagedWorkflowRunFlow & Readonly<{
    runState: WorkflowRunSummaryV1['state'];
    evidence: ReadonlyMap<string, WorkflowInvocationOpenedEvidence>;
    acceptedInputs?: WorkflowRunGetResultV1['acceptedContext']['inputs'];
    definition?: WorkflowDefinitionV1;
}>> {
    const [definition] = await Promise.all([
        readFlowRunDefinitionOnce(lifetime, runId, signal),
        refreshWorkflowRunInvocationHistory({ runId, accountLifetime: lifetime, signal, includeContent: true }),
    ]);
    if (!definition || signal.aborted || !lifetime.isCurrent()) throw new Error('Workflow Run content unavailable');
    const key = workflowRunStoreKey(runId, lifetime.scope);
    const state = getStorage().getState();
    const runState = state.workflowRunsById[key]?.summary?.state;
    if (runState === undefined) throw new Error('Workflow Run content unavailable');
    const history = state.workflowRunInvocationsByRunId[key];
    if (minimumHistoryRevision !== undefined && (!history?.history.loaded || history.history.nextCursor !== null
        || (history.history.parentRevision ?? -1) < minimumHistoryRevision)) throw new Error('Workflow Run history unavailable');
    const invocations = selectWorkflowRunWindowInvocations(history, 'history');
    const evidence = new Map<string, WorkflowInvocationOpenedEvidence>();
    for (const invocation of invocations) {
        const opened = selectWorkflowInvocationCurrentOpened(history, invocation.id);
        if (!opened || !readCurrentWorkflowInvocationProgress(invocation, opened)) throw new Error('Workflow Run history unavailable');
        evidence.set(invocation.id, opened);
    }
    return { projection: projectRunFlowDefinition(definition), runStates: projectRunFlowStates(definition, invocations, evidence), runState, evidence,
        definition, acceptedInputs: state.workflowRunDetailsById[key]?.acceptedContext.inputs };
}

/**
 * One managed Run's live flow: the compact map a Work row draws under it (INT §6 I4).
 *
 * The definition is frozen at admission, so it is read once per mount through
 * the exact-Run reader. Lifecycles are the leading page of the Run's invocation
 * window in the one Account-scoped owner — the same window Run detail pages —
 * restated on the Run's own Account-change wake, so the map and Run detail
 * cannot disagree and nothing polls. The caller mounts this only while the row
 * is on screen: an off-screen row holds no read and no wake.
 */
export function useSessionManagedWorkflowRunFlow(runId: string, serverId: string | null): SessionManagedWorkflowRunFlow | null {
    return useSessionManagedWorkflowRunFlowRead(runId, serverId).flow;
}

/**
 * What the steps that wait for a computer wait for. The index only says that they wait, so their own content is
 * opened: nothing is read for a Run without such a step, and a changed step is read again.
 */
function useRoomWaitStatuses(
    runId: string,
    serverId: string | undefined,
    storeKey: string | null,
    subscriptionScope: Readonly<{ workflowRunInvocationsByRunId: readonly [string] }> | undefined,
    invocations: readonly WorkflowRunInvocationIndexV1[],
): ReadonlyMap<string, WorkflowRecordedStatus> {
    const lifetime = useActiveServerAccountScopeLifetime();
    const known = useStorage(state => storeKey === null ? undefined : state.workflowRunInvocationsByRunId[storeKey], subscriptionScope);
    const waiting = React.useMemo(() => invocations.filter(invocation => invocation.lifecycle === 'waiting_for_capacity'), [invocations]);
    const progressById = React.useMemo(() => new Map(waiting.flatMap(({ id }) => {
        // The last one read stays while a newer one is on its way.
        const progress = selectWorkflowInvocationOpened(known, id)?.progress;
        return progress == null ? [] : [[id, progress] as const];
    })), [known, waiting]);
    const unread = waiting.filter(({ id }) => !selectWorkflowInvocationCurrentOpened(known, id))
        .map(({ id, contentRevision }) => `${id}\u0000${contentRevision}`).join('\u0001');
    React.useEffect(() => {
        if (unread === '' || lifetime === null || storeKey !== workflowRunStoreKey(runId, lifetime.scope)) return;
        const controller = new AbortController();
        // A step this device can't open keeps the lifecycle's own word.
        void readWorkflowRunInvocationProgress({ runId, accountLifetime: lifetime, signal: controller.signal,
            invocationIds: unread.split('\u0001').map(entry => entry.split('\u0000')[0]!) }).catch(() => undefined);
        return () => controller.abort();
    }, [lifetime, runId, storeKey, unread]);
    const machines = useWorkflowRoomWaitMachines(listWorkflowRoomWaitMachineIds(waiting, progressById), serverId);
    return React.useMemo(() => new Map(waiting.flatMap(({ id, lifecycle }) => {
        const status = describeWorkflowRoomWaitStatus(lifecycle, progressById.get(id)?.poolCapacityWait, machines);
        return status === null ? [] : [[id, status] as const];
    })), [machines, progressById, waiting]);
}

/** A transcript fold can supply the definition from its already opened Run detail. */
export function useSessionManagedWorkflowRunFlowRead(
    runId: string,
    serverId: string | null,
    openedDefinition?: WorkflowDefinitionV1,
): Readonly<{
    flow: SessionManagedWorkflowRunFlow | null;
    invocationsLoaded: boolean;
    invocationFailure: { error: unknown } | null;
}> {
    const accountScope = useActiveServerAccountScope(serverId);
    const lifetime = useActiveServerAccountScopeLifetime();
    const accountScopeKey = accountScope === null ? null : serverAccountScopeKeySuffix(accountScope);
    const contentKey = accountScopeKey === null ? null : `${accountScopeKey}\u0000${runId}`;
    const storeKey = accountScope === null ? null : workflowRunStoreKey(runId, accountScope);
    const invocationSubscriptionScope = React.useMemo(
        () => storeKey === null ? undefined : ({ workflowRunInvocationsByRunId: [storeKey] as const }),
        [storeKey],
    );
    const runDetailSubscriptionScope = React.useMemo(
        () => storeKey === null || openedDefinition !== undefined ? undefined : ({ workflowRunDetailsById: [storeKey] as const }),
        [openedDefinition, storeKey],
    );
    const cachedDetailDefinition = useStorage((state) => (
        storeKey === null || openedDefinition !== undefined ? null : state.workflowRunDetailsById[storeKey]?.definition ?? null
    ), runDetailSubscriptionScope);
    const [definition, setDefinition] = React.useState<Readonly<{ key: string; value: WorkflowDefinitionV1 }> | null>(null);
    const [invalidationToken, setInvalidationToken] = React.useState(0);
    const invocations = useStorage((state) => (
        storeKey === null ? EMPTY_INVOCATIONS : selectWorkflowRunWindowInvocations(state.workflowRunInvocationsByRunId[storeKey], 'history')
    ), invocationSubscriptionScope);

    const invocationsLoaded = useStorage((state) => storeKey !== null
        && state.workflowRunInvocationsByRunId[storeKey]?.history.loaded === true, invocationSubscriptionScope);
    const [failure, setFailure] = React.useState<Readonly<{
        key: string;
        lifetime: ServerAccountScopeLifetime;
        error: unknown;
    }> | null>(null);

    React.useEffect(() => {
        if (openedDefinition !== undefined || cachedDetailDefinition !== null) return;
        if (contentKey === null) {
            setDefinition(null);
            return;
        }
        if (lifetime === null || serverAccountScopeKeySuffix(lifetime.scope) !== accountScopeKey) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        void readFlowRunDefinitionOnce(lifetime, runId, controller.signal).then(
            (loaded) => {
                if (loaded === null || controller.signal.aborted || !lifetime.isCurrent()) return;
                setDefinition({ key: contentKey, value: loaded });
            },
            // A Run this device cannot open keeps its row, without a map.
            () => undefined,
        );
        return () => {
            controller.abort();
            retirement.dispose();
        };
    }, [accountScopeKey, cachedDetailDefinition, contentKey, lifetime, openedDefinition, runId]);

    React.useEffect(() => {
        if (contentKey === null) return;
        if (lifetime === null || serverAccountScopeKeySuffix(lifetime.scope) !== accountScopeKey) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        // Use the delta history reader (knownContentRevisions) so live step ticks
        // transfer only changed invocations instead of re-reading the entire page.
        void refreshWorkflowRunInvocationHistory({
            runId,
            accountLifetime: lifetime,
            signal: controller.signal,
        }).catch((error: unknown) => {
            // A failed restatement keeps last-known lifecycles. A cold fold has no map to show yet.
            if (openedDefinition !== undefined && !controller.signal.aborted && lifetime.isCurrent()) {
                setFailure({ key: contentKey, lifetime, error });
            }
        });
        return () => {
            controller.abort();
            retirement.dispose();
        };
    }, [accountScopeKey, contentKey, invalidationToken, lifetime, openedDefinition, runId]);

    React.useEffect(() => {
        if (contentKey === null) return;
        if (lifetime === null || serverAccountScopeKeySuffix(lifetime.scope) !== accountScopeKey) return;
        return subscribeVisibleWorkflowRunListInvalidation({
            lifetime,
            runId,
            isVisibleWindowLoaded: () => true,
            readNotCurrent: () => getStorage().getState().workflowRunInvocationsByRunId[workflowRunStoreKey(runId, lifetime.scope)]?.history.loaded !== true,
            invalidate: () => setInvalidationToken((token) => token + 1),
        });
    }, [accountScopeKey, contentKey, lifetime, runId]);

    const roomWaits = useRoomWaitStatuses(runId, accountScope?.serverId, storeKey, invocationSubscriptionScope, invocations);
    const definitionValue = contentKey === null ? null
        : openedDefinition ?? cachedDetailDefinition ?? (definition?.key === contentKey ? definition.value : null);
    const projection = React.useMemo(
        () => (definitionValue === null ? null : projectRunFlowDefinition(definitionValue)),
        [definitionValue],
    );
    const flow = React.useMemo(() => {
        if (projection === null || definitionValue === null) return null;
        return { projection, runStates: projectRunFlowStates(definitionValue, invocations, undefined, roomWaits) };
    }, [definitionValue, invocations, projection, roomWaits]);
    return {
        flow, invocationsLoaded,
        invocationFailure: failure?.key === contentKey && failure.lifetime === lifetime ? failure : null,
    };
}
