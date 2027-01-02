import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { shallow } from 'zustand/vanilla/shallow';
import { USAGE_SOURCE_DISCOVER_ACTION_ID, USAGE_SOURCE_GET_ACTION_ID, USAGE_SOURCE_DISMISS_ACTION_ID, USAGE_SOURCE_CONSENT_SET_ACTION_ID, USAGE_SOURCE_ROOT_SET_ACTION_ID, USAGE_SOURCE_STOP_ACTION_ID, USAGE_SOURCE_HISTORY_DELETE_ACTION_ID } from '@happier-dev/protocol/usage/usageSourcesActionIdsV1';
import { type ActionApprovalRequestCreatedResult,
    type ActionExecuteFailure, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { buildUsageSourceDismissalsKvKey, isDismissibleUsageSource, UsageSourceDeleteLocalSettlementV1Schema,
    type UsageSourceDeleteLocalSettlementV1, USAGE_SOURCE_ACTION_INPUT_SCHEMAS, USAGE_SOURCE_CONSENT_DISCLOSURE,
    type UsageSourceActionId, type UsageSourceActionInputById, type UsageSourceActionOutputById, type UsageSourceDateRangeV1,
    type UsageSourcesActionListV1, type UsageSourceV1 } from '@happier-dev/protocol/usage/usageSources';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { canRetainUsageReadFailure } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { invalidateUsageQueryResources } from '@/sync/api/account/usageQueryResource';
import { subscribeKvPrefixChanges } from '@/sync/engine/socket/kvUpdateDispatcher';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';

export type UsageSourcesOperation = Readonly<{ actionId: UsageSourceActionId; sourceId?: string }>;
export type UsageSourcesSnapshot = Readonly<{
    sources: readonly UsageSourceV1[];
    dismissedSources: readonly UsageSourceV1[];
    dismissalReadWarning?: UsageSourcesActionListV1['dismissalReadWarning'];
    loaded: boolean;
    retired: boolean;
    pending: readonly UsageSourcesOperation[];
    error: ActionExecuteFailure | null;
    approval: ActionApprovalRequestCreatedResult | null;
    historyDeletion: (Readonly<{ sourceId: string; dateRange?: UsageSourceDateRangeV1 }> &
        (Readonly<{ deletedEventCount: number }> | Readonly<{ local: UsageSourceDeleteLocalSettlementV1; error: ActionExecuteFailure }>)) | null;
    /** The last whole-machine read failed: said once for the machine, while every source keeps its own status. */
    machineReadError: ActionExecuteFailure | null;
}>;
export type UsageSourcesController = Readonly<{
    disclosure: typeof USAGE_SOURCE_CONSENT_DISCLOSURE;
    getSnapshot(): UsageSourcesSnapshot;
    subscribe(listener: () => void): () => void;
    discover(callerContext?: ActionExecutorContext): Promise<ActionExecuteResult>;
    refresh(sourceId?: string): Promise<ActionExecuteResult>;
    setConsent(sourceId: string, enabled: boolean): Promise<ActionExecuteResult>;
    notNow(sourceId: string): Promise<ActionExecuteResult>;
    restore(sourceId: string): Promise<ActionExecuteResult>;
    setRoot(sourceId: string, root: string | null, callerContext?: ActionExecutorContext): Promise<ActionExecuteResult>;
    stop(sourceId: string): Promise<ActionExecuteResult>;
    deleteHistory(sourceId: string, dateRange?: UsageSourceDateRangeV1): Promise<ActionExecuteResult>;
    stopWatching(): void;
    dispose(): void;
}>;

const failure = (errorCode: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode });
const isRead = (id: UsageSourceActionId) => id === USAGE_SOURCE_DISCOVER_ACTION_ID || id === USAGE_SOURCE_GET_ACTION_ID;

/**
 * The last sources each Machine answered, per Account scope (stale-while-revalidate, R139): a revisit opens on
 * them while its own read refreshes them, never on loading rows. Keyed by the scope's lifetime, so another Account
 * (a new lifetime) never sees them and they go with it.
 */
type UsageSourcesInventory = Pick<UsageSourcesSnapshot, 'sources' | 'dismissedSources' | 'dismissalReadWarning'>;
const lastKnownSources = new WeakMap<ServerAccountScopeLifetime, Map<string, UsageSourcesInventory>>();

export function readUsageSourcesLastKnown(lifetime: ServerAccountScopeLifetime | null, machineId: string): UsageSourcesInventory | null {
    return lifetime?.isCurrent() ? lastKnownSources.get(lifetime)?.get(machineId) ?? null : null;
}

/** Mounted UI state only. The Action owner admits effects; the Machine owns capture/status. */

type UsageSourcesExecutor = Pick<ReturnType<typeof createDefaultActionExecutor>, 'execute'>;
export type UsageSourcesControllerOptions = Readonly<{
    machineId: string;
    lifetime: ServerAccountScopeLifetime;
    credentials?: AuthCredentials;
    executor?: UsageSourcesExecutor;
}>;

const retiredSnapshot: UsageSourcesSnapshot = {
    sources: [], dismissedSources: [], loaded: false, retired: true, pending: [], error: null, approval: null,
    historyDeletion: null, machineReadError: null,
};

function createUsageSourcesOwner(options: UsageSourcesControllerOptions) {
    const target = USAGE_SOURCE_ACTION_INPUT_SCHEMAS[USAGE_SOURCE_DISCOVER_ACTION_ID].parse({
        serverId: options.lifetime.scope.serverId, machineId: options.machineId,
    });
    const lastKnown = readUsageSourcesLastKnown(options.lifetime, options.machineId);
    let snapshot: UsageSourcesSnapshot = { ...(lastKnown ?? { sources: [], dismissedSources: [] }),
        loaded: lastKnown !== null, retired: false, pending: [], error: null, approval: null, historyDeletion: null, machineReadError: null };
    const listeners = new Set<() => void>();
    const activePlacements = new Set<{ invoke: UsageSourcesExecutor['execute'] }>();
    const notify = () => { for (const listener of listeners) listener(); };
    const operations = new Map<AbortController, UsageSourcesOperation>();
    let retirement: Readonly<{ dispose(): void }> | undefined;
    let unsubscribeWake: (() => void) | undefined;
    let refreshRequested: 'firstConnect' | 'refresh' | undefined;
    let exactErrorSourceId: string | undefined;
    const publish = (next: UsageSourcesSnapshot) => {
        if (shallow(snapshot, next)) return;
        snapshot = next;
        if (!next.retired && options.lifetime.isCurrent()) {
            const known = lastKnownSources.get(options.lifetime) ?? new Map<string, UsageSourcesInventory>();
            if (next.loaded) known.set(options.machineId, { sources: next.sources, dismissedSources: next.dismissedSources,
                dismissalReadWarning: next.dismissalReadWarning });
            else known.delete(options.machineId);
            lastKnownSources.set(options.lifetime, known);
        }
        notify();
    };
    const stopWatching = () => {
        refreshRequested = undefined;
        unsubscribeWake?.();
        unsubscribeWake = undefined;
    };
    const dispose = () => {
        if (snapshot.retired) return;
        for (const controller of operations.keys()) controller.abort();
        operations.clear();
        stopWatching();
        retirement?.dispose();
        activePlacements.clear();
        publish(retiredSnapshot);
    };
    const current = () => {
        if (!options.lifetime.isCurrent()) dispose();
        return !snapshot.retired;
    };
    const reconcile = (sources: readonly UsageSourceV1[], previousSources = snapshot.sources) => {
        const next = sources.map(source => {
            const previous = previousSources.find(row => row.sourceId === source.sourceId);
            if (!previous) return source;
            if (sameStrictJsonValue(previous, source)) return previous;
            // Progress changes must not retire a mounted candidate listing for the
            // same admitted producer/root. Preserve unchanged metadata references.
            return { ...source,
                agent: sameStrictJsonValue(previous.agent, source.agent) ? previous.agent : source.agent,
                root: sameStrictJsonValue(previous.root, source.root) ? previous.root : source.root,
                ...(source.externalSessionSource === undefined ? {} : { externalSessionSource:
                    previous.externalSessionSource && sameStrictJsonValue(previous.externalSessionSource, source.externalSessionSource)
                        ? previous.externalSessionSource : source.externalSessionSource }),
            };
        });
        return next.length === previousSources.length && next.every((row, index) => row === previousSources[index])
            ? previousSources : next;
    };
    // A machine read that reports a source last known failed only as re-checking ('reading', no error) has not
    // answered for it yet: the Machine clears the error on rediscovery and re-checks. It keeps its failed status until
    // its own answer arrives (ready, or failed again), so a revisit never flips that row away and back (R141).
    const keepFailedThroughRecheck = (sources: readonly UsageSourceV1[]): UsageSourceV1[] => sources.map(source => {
        const previous = snapshot.sources.find(row => row.sourceId === source.sourceId);
        return previous && (previous.status === 'unavailable' || previous.status === 'error')
            && source.status === 'reading' && source.errorCode === undefined
            ? { ...source, status: previous.status, ...(previous.errorCode === undefined ? {} : { errorCode: previous.errorCode }) }
            : source;
    });
    const pendingOperations = () => [...operations.values()].filter(operation => operation.actionId !== USAGE_SOURCE_GET_ACTION_ID);
    const publishFailure = (actionId: UsageSourceActionId, sourceId: string | undefined, error: ActionExecuteFailure) => {
        const read = isRead(actionId);
        const wholeMachine = read && sourceId === undefined;
        const previous = wholeMachine ? snapshot.machineReadError : snapshot.error;
        if (previous && sameStrictJsonValue(previous, error)) error = previous;
        if (!wholeMachine) exactErrorSourceId = read ? sourceId : undefined;
        if (!read) { publish({ ...snapshot, error }); return; }
        const retain = canRetainUsageReadFailure(error.errorCode);
        // A whole-machine outage leaves each source's last admitted status intact.
        if (wholeMachine && retain) { publish({ ...snapshot, machineReadError: error }); return; }
        const sources = snapshot.sources.flatMap(source => sourceId !== undefined && source.sourceId !== sourceId ? [source]
            : !retain ? [] : [source.status === 'unavailable' ? source : { ...source, status: 'unavailable' as const }]);
        const dismissedSources = retain ? snapshot.dismissedSources : snapshot.dismissedSources.filter(source =>
            sourceId !== undefined && source.sourceId !== sourceId);
        if (wholeMachine) exactErrorSourceId = undefined;
        publish({ ...snapshot, sources: reconcile(sources), dismissedSources,
            ...(wholeMachine ? { loaded: false, machineReadError: error, error: null } : { error }),
            ...(!retain ? { historyDeletion: null } : {}),
            dismissalReadWarning: wholeMachine ? undefined : snapshot.dismissalReadWarning });
    };

    async function run<K extends UsageSourceActionId>(invoke: UsageSourcesExecutor['execute'], actionId: K,
        input: UsageSourceActionInputById[K], callerContext?: ActionExecutorContext): Promise<ActionExecuteResult> {
        const sourceId = 'sourceId' in input ? input.sourceId : undefined;
        // A root/consent transition must not be overwritten by an older metadata read.
        for (const [controller, operation] of operations) {
            if (isRead(operation.actionId) && (!isRead(actionId) || operation.sourceId === sourceId)) {
                operations.delete(controller);
                controller.abort();
            }
        }
        const controller = new AbortController();
        const operation = { actionId, ...(sourceId === undefined ? {} : { sourceId }) };
        operations.set(controller, operation);
        const isRefresh = actionId === USAGE_SOURCE_GET_ACTION_ID;
        const started = snapshot;
        // A metadata refresh keeps the admitted view and has no visible pending state.
        if (!isRefresh) {
            exactErrorSourceId = undefined;
            publish({ ...snapshot, pending: pendingOperations(), error: null, approval: null });
        }
        try {
            let discovered: UsageSourcesActionListV1 | undefined;
            const result = await invoke(actionId, input, {
                ...(callerContext ?? { surface: 'ui' as const }),
                serverId: target.serverId, expectedAccountId: options.lifetime.scope.accountId,
                signal: controller.signal,
                ...(actionId === USAGE_SOURCE_DISCOVER_ACTION_ID && callerContext ? {
                    captureUsageSourceDiscovery: inventory => { discovered = inventory; },
                } : {}),
            });
            if (!current()) return failure('action_account_scope_changed');
            if (!operations.has(controller)) return failure('cancelled');
            if (!result.ok) {
                const local = actionId === USAGE_SOURCE_HISTORY_DELETE_ACTION_ID
                    ? UsageSourceDeleteLocalSettlementV1Schema.safeParse(result.details) : undefined;
                if (local?.success && sourceId !== undefined) {
                    const range = 'dateRange' in input ? input.dateRange : undefined;
                    publish({ ...snapshot, error: result, historyDeletion: { sourceId, local: local.data, error: result,
                        ...(range === undefined ? {} : { dateRange: range }) } });
                } else publishFailure(actionId, sourceId, result);
                return result;
            }
            const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
            if (approval.success) {
                if (approval.data.actionId !== actionId) {
                    const invalid = failure(isRead(actionId) ? 'usage_source_response_invalid' : 'usage_source_mutation_outcome_unknown');
                    publishFailure(actionId, sourceId, invalid);
                    return invalid;
                }
                publish({ ...snapshot, approval: approval.data });
                return result;
            }
            // The generic front door erases the result type. The Usage Source Action
            // supplies these outputs after checking the Machine response and target.
            const data = discovered ?? (result.result as UsageSourceActionOutputById[UsageSourceActionId]);
            if ('sources' in data) {
                const sources = sourceId === undefined ? keepFailedThroughRecheck(data.sources) : snapshot.sources.filter(source => source.sourceId !== sourceId);
                if (sourceId !== undefined) {
                    const index = snapshot.sources.findIndex(source => source.sourceId === sourceId);
                    sources.splice(index < 0 ? sources.length : index, 0, ...data.sources);
                }
                // A concurrent command can settle while a metadata read is outstanding.
                const clearExactError = sourceId !== undefined && exactErrorSourceId === sourceId && snapshot.error === started.error;
                if (clearExactError) exactErrorSourceId = undefined;
                // First connect only retries a failed initial read. A source change may
                // already postdate the Machine's in-flight response.
                if (sourceId === undefined && !started.loaded && refreshRequested === 'firstConnect') {
                    refreshRequested = undefined;
                }
                publish({ ...snapshot, sources: reconcile(sources), loaded: true,
                    dismissedSources: sourceId === undefined
                        ? reconcile(data.dismissedSources ?? [], snapshot.dismissedSources) : snapshot.dismissedSources,
                    dismissalReadWarning: sourceId === undefined ? data.dismissalReadWarning : snapshot.dismissalReadWarning,
                    ...(sourceId === undefined ? { machineReadError: null } : {}),
                    ...(clearExactError ? { error: null } : {}),
                    ...(isRefresh && snapshot.approval === started.approval ? { approval: null } : {}) });
            } else if ('source' in data) {
                // root.set may legitimately replace its opaque source identity.
                const sources = snapshot.sources.filter(source => source.sourceId !== sourceId && source.sourceId !== data.source.sourceId);
                const index = snapshot.sources.findIndex(source => source.sourceId === sourceId);
                sources.splice(index < 0 ? sources.length : index, 0, data.source);
                publish({ ...snapshot, sources: reconcile(sources) });
            } else if ('deletedEventCount' in data && sourceId !== undefined) {
                invalidateUsageQueryResources(options.lifetime);
                const range = 'dateRange' in input ? input.dateRange : undefined;
                publish({ ...snapshot, historyDeletion: { sourceId, deletedEventCount: data.deletedEventCount,
                    ...(range === undefined ? {} : { dateRange: range }) } });
            } else if ('status' in data) {
                if (data.status === 'unavailable') publish({ ...snapshot, error: failure('usage_source_dismiss_unavailable') });
                else if (data.status === 'dismissed') {
                    const source = snapshot.sources.find(row => row.sourceId === sourceId && isDismissibleUsageSource(row));
                    if (source) publish({ ...snapshot, sources: snapshot.sources.filter(row => row !== source),
                        dismissedSources: [...snapshot.dismissedSources, source] });
                } else {
                    const source = snapshot.dismissedSources.find(row => row.sourceId === sourceId);
                    if (source) publish({ ...snapshot, sources: [...snapshot.sources, source],
                        dismissedSources: snapshot.dismissedSources.filter(row => row !== source) });
                }
            }
            return result;
        } catch {
            if (!current()) return failure('action_account_scope_changed');
            const error = failure(controller.signal.aborted ? 'cancelled'
                : isRead(actionId) || actionId === USAGE_SOURCE_DISMISS_ACTION_ID ? 'usage_source_unavailable' : 'usage_source_mutation_outcome_unknown');
            if (operations.has(controller)) publishFailure(actionId, sourceId, error);
            return error;
        } finally {
            if (operations.delete(controller) && !isRefresh) publish({ ...snapshot, pending: pendingOperations() });
            drainRefresh();
        }
    }
    function drainRefresh() {
        if (!refreshRequested || operations.size > 0 || !current()) return;
        // Let explicit discovery establish the initial inventory before a wake can re-read it.
        if (!snapshot.loaded && !snapshot.machineReadError) return;
        const placement = activePlacements.values().next().value;
        if (!placement) return;
        refreshRequested = undefined;
        void run(placement.invoke, snapshot.loaded ? USAGE_SOURCE_GET_ACTION_ID : USAGE_SOURCE_DISCOVER_ACTION_ID, target);
    }
    // A retained list can be displayed before its mounted Action engine binds.
    // Push reads start with the first explicit demand, never with presentation alone.
    function subscribeWake() {
        if (unsubscribeWake) return;
        const requestRefresh = (reason: 'firstConnect' | 'refresh' = 'refresh') => {
            if (!current()) return;
            if (refreshRequested !== 'refresh') refreshRequested = reason;
            drainRefresh();
        };
        const offHome = subscribeHomeAccountChange(event => requestRefresh(event.firstConnect ? 'firstConnect' : 'refresh'),
            { serverIds: [target.serverId], usageSourcesMachineIds: [target.machineId],
                // A page's first connect has nothing to catch up on, unless this machine's first read failed before it.
                reconnect: { readNotCurrent: event => event.firstConnect !== true || !snapshot.loaded } });
        const key = buildUsageSourceDismissalsKvKey(target.machineId);
        const offDismissals = options.credentials ? subscribeKvPrefixChanges(key, changes => {
            if (changes.some(change => change.key === key || change.key === null)) requestRefresh();
        }, { credentials: options.credentials, shouldContinue: current }) : undefined;
        unsubscribeWake = () => { offHome(); offDismissals?.(); };
    }
    retirement = options.lifetime.onRetire(dispose);
    if (!current()) retirement.dispose();
    const bind = (invoke: UsageSourcesExecutor['execute'], releaseOwner: () => void) => {
        const placement = { invoke };
        let released = false;
        const activate = () => {
            if (released || !current()) return false;
            activePlacements.add(placement);
            subscribeWake();
            return true;
        };
        const stopPlacementWatching = () => {
            if (activePlacements.delete(placement) && activePlacements.size === 0) stopWatching();
        };
        const disposePlacement = () => {
            if (released) return;
            released = true;
            stopPlacementWatching();
            releaseOwner();
            if (!snapshot.retired) notify();
        };
        const runMounted = <K extends UsageSourceActionId>(actionId: K, input: UsageSourceActionInputById[K],
            callerContext?: ActionExecutorContext) => activate()
            ? run(invoke, actionId, input, callerContext)
            : Promise.resolve(failure('action_account_scope_changed'));
        const controller: UsageSourcesController = {
            disclosure: USAGE_SOURCE_CONSENT_DISCLOSURE,
            getSnapshot: () => { if (released) return retiredSnapshot; current(); return snapshot; },
            subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
            discover: callerContext => runMounted(USAGE_SOURCE_DISCOVER_ACTION_ID, target, callerContext),
            refresh: sourceId => {
                const source = sourceId === undefined ? undefined : snapshot.sources.find(source => source.sourceId === sourceId);
                // Retry looks again: the Machine then reads an allowed source again, and nobody is asked to allow it twice.
                // Passive reads never grant consent, and the saved record of a failed source cannot change by itself.
                if (source && (source.status === 'unavailable' || source.status === 'error')) return runMounted(USAGE_SOURCE_DISCOVER_ACTION_ID, target);
                return runMounted(USAGE_SOURCE_GET_ACTION_ID, { ...target, ...(sourceId === undefined ? {} : { sourceId }) });
            },
            setConsent: (sourceId, enabled) => runMounted(USAGE_SOURCE_CONSENT_SET_ACTION_ID, { ...target, sourceId, enabled }),
            notNow: sourceId => runMounted(USAGE_SOURCE_DISMISS_ACTION_ID, { ...target, sourceId }),
            restore: sourceId => runMounted(USAGE_SOURCE_DISMISS_ACTION_ID, { ...target, sourceId, dismissed: false }),
            setRoot: (sourceId, root, callerContext) => runMounted(USAGE_SOURCE_ROOT_SET_ACTION_ID, { ...target, sourceId, root }, callerContext),
            stop: sourceId => runMounted(USAGE_SOURCE_STOP_ACTION_ID, { ...target, sourceId }),
            deleteHistory: (sourceId, dateRange) => runMounted(USAGE_SOURCE_HISTORY_DELETE_ACTION_ID, { ...target, sourceId,
                ...(dateRange === undefined ? {} : { dateRange }) }),
            stopWatching: stopPlacementWatching,
            dispose: disposePlacement,
        };
        return {
            controller,
            watch() {
                const first = activePlacements.size === 0;
                if (activate() && first) void run(invoke, USAGE_SOURCE_DISCOVER_ACTION_ID, target);
                return stopPlacementWatching;
            },
            dispose: disposePlacement,
        };
    };
    return { bind, dispose };
}


type MountedSources = {
    options: UsageSourcesControllerOptions;
    owner: ReturnType<typeof createUsageSourcesOwner>;
    placements: number;
};
const mountedSources = new WeakMap<ServerAccountScopeLifetime, Set<MountedSources>>();

export function acquireUsageSourcesPlacement(options: UsageSourcesControllerOptions, invoke: UsageSourcesExecutor['execute']) {
    const placements = mountedSources.get(options.lifetime) ?? new Set<MountedSources>();
    let entry = [...placements].find(({ options: existing }) => existing.machineId === options.machineId
        && existing.credentials?.token === options.credentials?.token && existing.executor?.execute === options.executor?.execute);
    if (!entry) {
        entry = { options, owner: createUsageSourcesOwner(options), placements: 0 };
        placements.add(entry);
        mountedSources.set(options.lifetime, placements);
    }
    const mounted = entry;
    mounted.placements++;
    return mounted.owner.bind(invoke, () => {
        if (--mounted.placements !== 0) return;
        placements.delete(mounted);
        mounted.owner.dispose();
    });
}
