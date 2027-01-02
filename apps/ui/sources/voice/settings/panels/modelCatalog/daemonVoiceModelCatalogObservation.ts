import * as React from 'react';

import { isActionApprovalDeclinedErrorCode, readActionFailureCauseV1, type ActionExecuteFailure, type ActionExecuteResult, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isDeferredApprovalResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import { SettingsDeclarationActionOutputSchemasV1 } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';
import { resolveCanonicalModelPackId } from '@happier-dev/protocol/modelPacks/catalog';
import { readRpcErrorCode, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import {
    hasDaemonVoiceInferenceInstallChanged,
    type DaemonVoiceInferenceInstallObservation,
    type DaemonVoiceInferenceModelStatus,
} from '@happier-dev/protocol/daemon/voiceInference';
import {
    captureActiveServerAccountScopeCurrentness,
    captureActiveServerAccountScopeLifetime,
    type ActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import { getMachineContributionRegistryProjectionRevision, subscribeMachineContributionRegistryProjectionInvalidation } from '@/sync/ops/machineContributionRegistryProjectionRevision';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import type { DaemonVoiceInferenceClient } from '@/voice/runtime/daemonInference/DaemonVoiceInferenceClient';
import { createDaemonVoiceInferenceClientError, readDaemonVoiceInferenceClientErrorCode, type DaemonVoiceInferenceClientErrorCode } from '@/voice/runtime/daemonInference/daemonVoiceInferenceErrors';
import { createAbortRacer } from '@/voice/agent/voiceAgentAbort';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';

export type DaemonVoiceModelCatalogErrorCode = DaemonVoiceInferenceClientErrorCode | typeof RPC_ERROR_CODES.FORBIDDEN | null;

export type DaemonVoiceModelCatalogObservationState = Readonly<{
    statuses: readonly DaemonVoiceInferenceModelStatus[];
    errorCode: DaemonVoiceModelCatalogErrorCode;
    message?: string;
    failureCause?: ActionFailureCauseV1;
    loading: boolean;
    lastObservedAtMs?: number;
    /** The full discovery catalog still needs a read; partial rows may be current. */
    stale: boolean;
}>;

const EMPTY_OBSERVATION: DaemonVoiceModelCatalogObservationState = {
    statuses: [], errorCode: null, loading: false, stale: true,
};
type CatalogClient = Pick<DaemonVoiceInferenceClient, 'getModelsStatus'> & Partial<Pick<DaemonVoiceInferenceClient, 'followModelInventory'>>;
type InstallProgressDemand = Readonly<{ client: CatalogClient; includeIdlePacks: boolean }>;

export function readDaemonVoiceModelCatalogErrorCode(error: unknown): DaemonVoiceInferenceClientErrorCode {
    return readDaemonVoiceInferenceClientErrorCode(error) ?? 'internal_error';
}

/** Keep the daemon client's existing message and content-free diagnostic together. */
export function readDaemonVoiceModelCatalogFailure(error: unknown) {
    const failureCause = error && typeof error === 'object' && 'failureCause' in error ? readActionFailureCauseV1(error.failureCause) : undefined;
    const rpcError = readRpcErrorCode(error);
    return { errorCode: rpcError === RPC_ERROR_CODES.FORBIDDEN ? rpcError : readDaemonVoiceModelCatalogErrorCode(error),
        message: error instanceof Error ? error.message : undefined, failureCause };
}

/** Both Machine and device mutations preserve the Action owner's refusal. */
export function readDaemonVoiceModelCatalogActionFailure(outcome: ActionExecuteResult) {
    let failure: ActionExecuteFailure;
    if (!outcome.ok) {
        if (isActionApprovalDeclinedErrorCode(outcome.errorCode)) return null;
        failure = outcome;
    } else {
        if (isDeferredApprovalResult(outcome)) return null;
        const result = SettingsDeclarationActionOutputSchemasV1['settings.invoke'].parse(outcome.result);
        if (result.status !== 'unavailable') return null;
        const errorCode = result.reason ?? 'action_failed';
        failure = { ok: false, errorCode, error: errorCode };
    }
    return { errorCode: failure.errorCode, message: presentActionExecutionFailure(failure).reason,
        failureCause: failure.failureCause };
}

/** One actual model observation and in-flight read, independent of its UI or Action consumer. */
export function createDaemonVoiceModelCatalogObservation(target: Readonly<{
    account?: ActiveServerAccountScopeLifetime | null;
    machineId?: string | null;
    revision?: number;
}> = {}) {
    let snapshot = EMPTY_OBSERVATION;
    let requestSequence = 0;
    type Reading = Readonly<{ query: string; promise: Promise<readonly DaemonVoiceInferenceModelStatus[] | null>;
        controller: AbortController; readers: Set<symbol> }>;
    let pending: Reading | null = null;
    const listeners = new Set<() => void>();
    const progressDemands = new Set<InstallProgressDemand>();
    const activeInstalls = new Set<Readonly<{ packId: string }>>();
    let progress: Readonly<{ controller: AbortController; observed: readonly DaemonVoiceInferenceInstallObservation[] }> | null = null;
    let inventory: { controller: AbortController; initial: Promise<readonly DaemonVoiceInferenceModelStatus[] | null>; received: boolean } | null = null;
    let finiteInventory = false;
    const visibility = typeof document !== 'undefined' ? document : undefined;

    function clearInventory() {
        inventory?.controller.abort();
        inventory = null;
    }
    function clearInstallProgress() {
        progress?.controller.abort();
        progress = null;
    }
    const onVisibilityChange = () => scheduleInstallProgress();
    function scheduleInstallProgress(retryInventory = false) {
        const demands = [...progressDemands];
        const demand = demands.find(item => item.includeIdlePacks) ?? demands[0];
        if (!demand) finiteInventory = false;
        if (!demand || visibility?.visibilityState === 'hidden' || !targetIsCurrent()) {
            clearInventory();
            clearInstallProgress();
            return;
        }
        const streamClient = demand.client.followModelInventory ? demand.client
            : demands.find(item => item.client.followModelInventory)?.client;
        if (streamClient?.followModelInventory && !finiteInventory) {
            clearInstallProgress();
            if (!inventory && (!snapshot.errorCode || retryInventory)) {
                startInventory(streamClient, streamClient.followModelInventory);
            }
            return;
        }
        clearInventory();
        if (pending || snapshot.errorCode) {
            clearInstallProgress();
            return;
        }
        const observed = snapshot.statuses
            .filter(status => demand.includeIdlePacks || status.installState === 'installing'
                || [...activeInstalls].some(install => install.packId === status.packId))
            .map(({ packId, installState, progress }) => ({ packId, installState, progress }));
        if (observed.length === 0) {
            clearInstallProgress();
            return;
        }
        if (progress?.observed.length === observed.length && observed.every((model, index) => {
            const waiting = progress?.observed[index];
            return waiting?.packId === model.packId && !hasDaemonVoiceInferenceInstallChanged(waiting, model);
        })) return;
        clearInstallProgress();
        const controller = new AbortController();
        const request = { controller, observed };
        progress = request;
        const account = target.account ?? captureActiveServerAccountScopeCurrentness();
        const retirement = account.onRetire(() => controller.abort());
        const scope = target.machineId ? { machineId: target.machineId } : undefined;
        void demand.client.getModelsStatus(null, scope, controller.signal, observed).then(statuses => {
            if (progress !== request || controller.signal.aborted || !targetIsCurrent()) return;
            progress = null;
            const updates = new Map(statuses.map(model => [model.packId, model]));
            const changed = observed.some(previous => {
                const current = updates.get(previous.packId);
                return current && hasDaemonVoiceInferenceInstallChanged(previous, current);
            });
            if (changed) {
                publish({ ...snapshot, statuses: snapshot.statuses.map(model => updates.get(model.packId) ?? model) });
            } else {
                publish({ ...snapshot, errorCode: 'internal_error' });
            }
        }).catch((error: unknown) => {
            if (progress !== request || controller.signal.aborted || !targetIsCurrent()) return;
            progress = null;
            publish({ ...snapshot, ...readDaemonVoiceModelCatalogFailure(error) });
        }).finally(() => retirement.dispose());
    }
    function publishFullInventory(statuses: readonly DaemonVoiceInferenceModelStatus[]) {
        publish({ statuses, errorCode: null, loading: false, stale: false, lastObservedAtMs: Date.now() });
    }
    function startInventory(client: CatalogClient, follow: DaemonVoiceInferenceClient['followModelInventory']) {
        const controller = new AbortController();
        type InitialInventory = readonly DaemonVoiceInferenceModelStatus[] | null;
        let settleInitial!: (statuses: InitialInventory) => void;
        const initial = new Promise<InitialInventory>((resolve) => {
            settleInitial = resolve;
        });
        const request = { controller, initial, received: false };
        inventory = request;
        const account = target.account ?? captureActiveServerAccountScopeCurrentness();
        const retirement = account.onRetire(() => controller.abort());
        const current = () => inventory === request && !controller.signal.aborted && targetIsCurrent();
        controller.signal.addEventListener('abort', () => settleInitial(null), { once: true });
        // Keep the settled refusal and its unavailable rows visible until the Machine answers.
        if (!snapshot.errorCode) publish({ ...snapshot, loading: snapshot.statuses.length === 0 });
        const scope = target.machineId ? { machineId: target.machineId } : undefined;
        void follow.call(client, scope, controller.signal, update => {
            if (!current()) return;
            if (update.kind === 'change') {
                if (!request.received) throw createDaemonVoiceInferenceClientError('internal_error');
                publish({ ...snapshot, statuses: mergeModelStatuses(update.models) });
                return;
            }
            request.received = true;
            publishFullInventory(update.models);
            settleInitial(update.models);
        }).then(statuses => {
            if (!current()) return;
            if (request.received) throw createDaemonVoiceInferenceClientError('machine_unreachable');
            // Older answering daemons return the regular finite status result.
            finiteInventory = true;
            settleInitial(statuses);
            publishFullInventory(statuses);
        }).catch((error: unknown) => {
            if (!current()) return;
            clearInventory();
            publish({ ...snapshot, ...readDaemonVoiceModelCatalogFailure(error), loading: false });
        }).finally(() => {
            settleInitial(null);
            retirement.dispose();
        });
    }
    function mergeModelStatuses(models: readonly DaemonVoiceInferenceModelStatus[]) {
        return [...new Map([...snapshot.statuses, ...models]
            .map(status => [resolveCanonicalModelPackId(status.packId), status])).values()];
    }
    function hasLiveInventory() {
        return inventory?.received === true && targetIsCurrent();
    }
    const publish = (next: DaemonVoiceModelCatalogObservationState) => {
        if (snapshot.statuses !== next.statuses) {
            next = { ...next, statuses: retainKeyedRows(snapshot.statuses, next.statuses, status => resolveCanonicalModelPackId(status.packId)) };
        }
        if (snapshot.statuses === next.statuses && snapshot.errorCode === next.errorCode
            && snapshot.message === next.message && (snapshot.failureCause === next.failureCause || sameStrictJsonValue(snapshot.failureCause, next.failureCause, { omitUndefinedObjectMembers: true }))
            && snapshot.loading === next.loading && snapshot.stale === next.stale
            && snapshot.lastObservedAtMs === next.lastObservedAtMs) return;
        snapshot = next;
        scheduleInstallProgress();
        for (const listener of listeners) listener();
    };
    const targetIsCurrent = () => (target.account ?? captureActiveServerAccountScopeCurrentness()).isCurrent()
        && (!target.account || !target.machineId || target.revision === undefined
            || getMachineContributionRegistryProjectionRevision({
                machineId: target.machineId, serverId: target.account.scope.serverId,
            }) === target.revision);
    const join = async (reading: Reading, signal?: AbortSignal) => {
        const reader = Symbol();
        reading.readers.add(reader);
        try {
            return await createAbortRacer(signal).race(reading.promise);
        } finally {
            reading.readers.delete(reader);
            if (reading.readers.size === 0 && pending === reading) {
                pending = null;
                requestSequence += 1;
                reading.controller.abort();
                publish({ ...snapshot, loading: false, stale: snapshot.stale || reading.query === 'null' });
            }
        }
    };
    const read = async (input: Readonly<{
        client: CatalogClient;
        packIds?: readonly string[];
        requireNewObservation?: boolean;
        isCurrent?: () => boolean;
        signal?: AbortSignal;
    }>): Promise<readonly DaemonVoiceInferenceModelStatus[] | null> => {
        const query = JSON.stringify(input.packIds ?? null);
        input.signal?.throwIfAborted();
        if (!input.requireNewObservation && pending?.query === query) return join(pending, input.signal);
        const account = target.account ?? captureActiveServerAccountScopeCurrentness();
        const current = () => account.isCurrent() && targetIsCurrent();
        if (!current() || input.isCurrent?.() === false) return null;
        const sequence = ++requestSequence;
        pending?.controller.abort();
        clearInstallProgress();
        const controller = new AbortController();
        const retirement = account.onRetire(() => controller.abort());
        publish({ ...snapshot, loading: snapshot.statuses.length === 0 });
        const scope = target.machineId ? { machineId: target.machineId } : undefined;
        const request = Promise.resolve().then(async () => {
            // One batched read: the daemon answers an unscoped status with every
            // published catalog pack beside discovered ones, for every task.
            const statuses = await input.client.getModelsStatus(input.packIds ?? null, scope, controller.signal);
            if (sequence !== requestSequence || !current()) return null;
            if (hasLiveInventory()) return statuses;
            // A partial check replaces only queried packs. It cannot certify
            // missing packs or resurrect rows withdrawn by an invalidation.
            const queried = new Set(input.packIds?.map(resolveCanonicalModelPackId));
            const retained = input.packIds
                ? snapshot.statuses.filter(status => !queried.has(resolveCanonicalModelPackId(status.packId))) : [];
            if (input.packIds) {
                const observed = [...new Map([...retained, ...statuses].map(status => [status.packId, status])).values()];
                publish({ ...snapshot, statuses: observed, errorCode: null, message: undefined, failureCause: undefined, loading: false });
            } else {
                publishFullInventory(statuses);
            }
            return statuses;
        }).catch((error: unknown) => {
            if (sequence === requestSequence && current() && !controller.signal.aborted && !hasLiveInventory()) {
                publish({ ...snapshot, ...readDaemonVoiceModelCatalogFailure(error), loading: false, stale: snapshot.stale || !input.packIds });
            }
            if (controller.signal.aborted) return null;
            throw error;
        }).finally(() => {
            retirement.dispose();
            if (pending?.promise === request) {
                pending = null;
                scheduleInstallProgress();
            }
        });
        pending = { query, promise: request, controller, readers: new Set() };
        return await join(pending, input.signal);
    };
    return {
        getSnapshot: () => snapshot,
        hasLiveInventory,
        refreshInventory: () => {
            clearInventory();
            finiteInventory = false;
            publish({ ...snapshot, errorCode: null, message: undefined, failureCause: undefined });
            scheduleInstallProgress();
            return inventory?.initial;
        },
        watchInstallProgress: (input: InstallProgressDemand) => {
            const demand = { ...input };
            // A new view can recover an unavailable RPC while another view is still open.
            const retryInventory = demand.client.followModelInventory !== undefined
                && (snapshot.errorCode === 'runtime_unavailable'
                    || ![...progressDemands].some(item => item.client.followModelInventory));
            if (progressDemands.size === 0) {
                visibility?.addEventListener('visibilitychange', onVisibilityChange);
            }
            progressDemands.add(demand);
            scheduleInstallProgress(retryInventory);
            return () => {
                progressDemands.delete(demand);
                if (progressDemands.size === 0) {
                    visibility?.removeEventListener('visibilitychange', onVisibilityChange);
                }
                scheduleInstallProgress();
            };
        },
        trackInstall: async <T>(packId: string, run: () => Promise<T>): Promise<T> => {
            const install = { packId: resolveCanonicalModelPackId(packId) };
            activeInstalls.add(install);
            scheduleInstallProgress();
            try {
                return await run();
            } finally {
                activeInstalls.delete(install);
                scheduleInstallProgress();
            }
        },
        /** A model returned by the Machine can update this observation directly. */
        observeModels: (models: readonly DaemonVoiceInferenceModelStatus[]) => {
            if (!targetIsCurrent() || models.length === 0) return false;
            if (hasLiveInventory()) return true;
            // Withdraw reads that began before the Machine returned these rows.
            requestSequence += 1;
            pending?.controller.abort();
            pending = null;
            const statuses = mergeModelStatuses(models);
            publish({ ...snapshot, statuses, errorCode: null, message: undefined, failureCause: undefined, loading: false });
            return true;
        },
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        publish,
        read,
        invalidate: () => {
            clearInventory();
            finiteInventory = false;
            requestSequence += 1;
            pending?.controller.abort();
            pending = null;
            publish(EMPTY_OBSERVATION);
            scheduleInstallProgress();
        },
    };
}

const observations = new WeakMap<ActiveServerAccountScopeLifetime, Map<string, Readonly<{
    revision: number;
    observation: ReturnType<typeof createDaemonVoiceModelCatalogObservation>;
}>>>();

export function getDaemonVoiceModelCatalogObservation(account: ActiveServerAccountScopeLifetime, machineId: string,
    revision = getMachineContributionRegistryProjectionRevision({ machineId, serverId: account.scope.serverId })) {
    let machines = observations.get(account);
    if (!machines) { machines = new Map(); observations.set(account, machines); }
    const previous = machines.get(machineId);
    if (previous?.revision === revision) return previous.observation;
    const observation = createDaemonVoiceModelCatalogObservation({ account, machineId, revision });
    machines.set(machineId, { revision, observation });
    return observation;
}

export function captureDaemonVoiceModelCatalogObservation(
    machineId: string | null,
    account = captureActiveServerAccountScopeLifetime(),
) {
    const observation = account && machineId ? getDaemonVoiceModelCatalogObservation(account, machineId)
        : createDaemonVoiceModelCatalogObservation({ account, machineId });
    return {
        ...observation,
        invalidate: () => {
            observation.invalidate();
            // Mutations change this Machine's files even if its daemon revision
            // changed during consent. Never recapture a different Account here.
            if (account?.isCurrent() && machineId) {
                const current = getDaemonVoiceModelCatalogObservation(account, machineId);
                if (current !== observation) current.invalidate();
            }
        },
    };
}

/** Observe the existing Account/Machine inventory without requesting it. */
export function useDaemonVoiceModelCatalogObservation(
    account: ActiveServerAccountScopeLifetime | null,
    machineId: string | null,
    serverId: string | null,
    isolated = false,
) {
    const subscribeRevision = React.useCallback((listener: () => void) => machineId
        ? subscribeMachineContributionRegistryProjectionInvalidation({ machineId, serverId }, listener)
        : () => {}, [machineId, serverId]);
    const readRevision = React.useCallback(() => machineId
        ? getMachineContributionRegistryProjectionRevision({ machineId, serverId }) : 0, [machineId, serverId]);
    const revision = React.useSyncExternalStore(subscribeRevision, readRevision, readRevision);
    const observation = React.useMemo(() => account && machineId && !isolated
        ? getDaemonVoiceModelCatalogObservation(account, machineId, revision)
        : createDaemonVoiceModelCatalogObservation({ account, machineId, revision }),
    [account, machineId, revision, isolated]);
    const observed = React.useSyncExternalStore(observation.subscribe, observation.getSnapshot, observation.getSnapshot);
    return { observation, observed };
}
