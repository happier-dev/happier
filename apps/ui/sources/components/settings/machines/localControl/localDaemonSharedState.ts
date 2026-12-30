import type { SystemTaskResult, SystemTaskSpec } from '@happier-dev/protocol/system/tasks/spec';

import { waitForSystemTaskResult } from '@/components/systemTasks/createSystemTaskRunner';
import type { SystemTaskRunner } from '@/components/systemTasks/types';
import { isSystemTaskBridgeUnavailableError, readSystemTaskStartErrorMessage } from '@/components/systemTasks/systemTaskStartError';
import {
    buildLocalDaemonServiceSystemTaskSpec,
    type LocalDaemonServiceScope,
} from '@/components/systemTasks/specs/localControl/buildLocalDaemonServiceSystemTaskSpec';
import { retainIfEqual } from '@/sync/domains/state/structuralSharing';
import { t } from '@/text';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent, subscribeActiveServer } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { buildUpdateItemId } from '@/updates/items/updateItem';
import { recordUpdateCompleted } from '@/updates/updateCompletions';
import type { LocalDaemonStatusData } from './useLocalDaemonControl';
import { createThisComputerSetupPromptContinuation } from '@/components/systemTasks/useThisComputerSetupTask';
import type { SystemTaskAuthRequestApproval } from '@/components/systemTasks/approveSystemTaskAuthRequestPrompt';
import { resolveSystemTaskFailureMessage } from '@/components/systemTasks/resolveSystemTaskFailureMessage';
import { readThisComputerSetupScope } from '@/components/systemTasks/thisComputerSetup/thisComputerSetupScope';
import { throwIfAborted } from '@/utils/runtime/abortSignals';

/**
 * S-10 — the state every surface describing this computer shares, per system-task runner: the
 * last status the CLI reported, and the ONE `cli.update.v1` run (Settings › This computer,
 * Settings › Updates and any other entry observe the same task id and the same in-flight guard,
 * so a second press anywhere starts nothing). Status reads coalesce for the same native address and
 * the shared snapshot only exposes status for the focused Home. Mutation
 * exclusion across processes stays the install owner's (`cli_update_in_progress`).
 */
export type LocalDaemonSharedState<TStatus> = Readonly<{
    status: TStatus | null;
    serviceStart: Readonly<{ taskId: string; scope: ServerAccountScope }> | null;
    setup: Readonly<{
        taskId: string | null;
        rereading: boolean;
        errorMessage: string | null;
        scope: Readonly<{ serverId: string | null; serverUrl: string; accountId: string | null }> | null;
    }>;
    cliUpdate: Readonly<{
        taskId: string | null;
        starting: boolean;
        /** Why the last update could not start or did not finish, as one sentence; `null` otherwise. */
        errorMessage: string | null;
        /** The re-read after a finished update (or after another update already running) is in flight. */
        rereading: boolean;
    }>;
}>;

type InFlightLocalDaemonStatusRead = {
    readonly taskIdPromise: Promise<string>;
    readonly resultPromise: Promise<SystemTaskResult>;
    waiters: number;
};

type Store<TStatus> = {
    state: LocalDaemonSharedState<TStatus>;
    pendingState: LocalDaemonSharedState<TStatus>;
    statusKey: string | null;
    unsubscribeHome: (() => void) | null;
    listeners: Set<() => void>;
    inFlightStatusReads: Map<string, InFlightLocalDaemonStatusRead>;
};

const storesByRunner = new WeakMap<SystemTaskRunner, Store<unknown>>();

function resolveStore<TStatus>(runner: SystemTaskRunner): Store<TStatus> {
    const existing = storesByRunner.get(runner);
    if (existing) return existing as Store<TStatus>;
    const pendingState: LocalDaemonSharedState<unknown> = {
        status: null, serviceStart: null, setup: { taskId: null, rereading: false, errorMessage: null, scope: null },
        cliUpdate: { taskId: null, starting: false, errorMessage: null, rereading: false },
    };
    const created: Store<unknown> = {
        state: pendingState,
        pendingState,
        statusKey: null,
        unsubscribeHome: null,
        listeners: new Set(),
        inFlightStatusReads: new Map(),
    };
    storesByRunner.set(runner, created);
    return created as Store<TStatus>;
}

/**
 * Coalesces concurrent `daemon.service.status.v1` reads per `(runner, scope)` so multiple
 * simultaneous UI mounts share one OS-service + HTTP control probe instead of launching duplicates.
 */
export function startCoalescedLocalDaemonStatusRead(
    runner: SystemTaskRunner,
    scope?: LocalDaemonServiceScope,
): Readonly<{
    key: string;
    taskIdPromise: Promise<string>;
    resultPromise: Promise<SystemTaskResult>;
    release: (aborted?: boolean) => Promise<void>;
}> {
    const store = resolveStore(runner);
    const spec = buildLocalDaemonServiceSystemTaskSpec('daemon.service.status.v1', scope);
    const key = JSON.stringify(spec.params ?? null);
    let entry = store.inFlightStatusReads.get(key);
    if (!entry) {
        const taskIdPromise = runner.start(spec);
        const resultPromise = taskIdPromise.then((taskId) => waitForSystemTaskResult(runner, taskId));
        const created: InFlightLocalDaemonStatusRead = { taskIdPromise, resultPromise, waiters: 0 };
        store.inFlightStatusReads.set(key, created);
        const cleanup = () => {
            if (store.inFlightStatusReads.get(key) === created) {
                store.inFlightStatusReads.delete(key);
            }
        };
        void resultPromise.then(cleanup, cleanup);
        entry = created;
    }
    entry.waiters += 1;
    let released = false;
    const currentEntry = entry;
    return {
        key,
        taskIdPromise: currentEntry.taskIdPromise,
        resultPromise: currentEntry.resultPromise,
        release: async (aborted = false) => {
            if (released) return;
            released = true;
            currentEntry.waiters = Math.max(0, currentEntry.waiters - 1);
            if (aborted && currentEntry.waiters === 0) {
                if (store.inFlightStatusReads.get(key) === currentEntry) {
                    store.inFlightStatusReads.delete(key);
                }
                const taskId = await currentEntry.taskIdPromise.catch(() => null);
                if (taskId) await runner.cancel(taskId).catch(() => {});
            }
        },
    };
}

function update<TStatus>(runner: SystemTaskRunner, next: (state: LocalDaemonSharedState<TStatus>) => LocalDaemonSharedState<TStatus>): void {
    const store = resolveStore<TStatus>(runner);
    const replaced = next(store.state);
    if (replaced === store.state) return;
    store.state = replaced;
    store.pendingState = retainIfEqual(store.pendingState, { ...replaced, status: null });
    for (const listener of store.listeners) listener();
}

export function subscribeLocalDaemonSharedState(runner: SystemTaskRunner, listener: () => void): () => void {
    const store = resolveStore(runner);
    if (!store.unsubscribeHome) {
        store.unsubscribeHome = subscribeActiveServer(() => {
            for (const notify of store.listeners) notify();
        });
    }
    store.listeners.add(listener);
    return () => {
        store.listeners.delete(listener);
        if (store.listeners.size === 0) {
            store.unsubscribeHome?.();
            store.unsubscribeHome = null;
        }
    };
}

function readActiveStatusKey(): string {
    return JSON.stringify(buildLocalDaemonServiceSystemTaskSpec('daemon.service.status.v1').params ?? null);
}

/** Undefined means this Home has yet to finish a read; null means the read failed. */
export function readPublishedLocalDaemonStatus<TStatus>(runner: SystemTaskRunner): TStatus | null | undefined {
    const store = resolveStore<TStatus>(runner);
    return store.statusKey === readActiveStatusKey() ? store.state.status : undefined;
}

export function readLocalDaemonSharedState<TStatus>(runner: SystemTaskRunner): LocalDaemonSharedState<TStatus> {
    const store = resolveStore<TStatus>(runner);
    if (store.state.status === null) return store.state;
    return store.statusKey === readActiveStatusKey() ? store.state : store.pendingState;
}

/** Pass `readKey` for a read of whichever Home was focused. A caller that has checked its own Home and Account omits it. */
export function publishLocalDaemonStatus<TStatus>(runner: SystemTaskRunner, status: TStatus | null, readKey?: string): void {
    const activeKey = readActiveStatusKey();
    if (readKey !== undefined && readKey !== activeKey) return;
    const store = resolveStore<TStatus>(runner);
    const sameScope = store.statusKey === activeKey;
    store.statusKey = activeKey;
    update<TStatus>(runner, (state) => {
        const retained = sameScope && status === null ? state.status : retainIfEqual(state.status, status);
        return sameScope && state.status === retained ? state : { ...state, status: retained };
    });
}

/** The admitted native Action publishes its task for progress/cancel observers. */
export function publishLocalDaemonServiceStartTask(runner: SystemTaskRunner, taskId: string, scope: ServerAccountScope): void {
    update(runner, state => state.serviceStart?.taskId === taskId ? state : { ...state, serviceStart: { taskId, scope } });
}

/** Observe the runner's admitted setup; its outcome and scoped readback outlive Settings. */
export function adoptLocalComputerSetup<TStatus>(
    runner: SystemTaskRunner,
    taskId: string,
    spec: SystemTaskSpec,
    approval: SystemTaskAuthRequestApproval,
    parseStatus: (result: SystemTaskResult) => TStatus | null,
): void {
    if (readLocalDaemonSharedState(runner).setup.taskId === taskId) return;
    const params = spec.params;
    const scope = { serverId: approval.serverId ?? null, serverUrl: approval.expectedRelayUrl,
        accountId: params !== null && typeof params === 'object' && !Array.isArray(params)
            && 'activeAccountId' in params && typeof params.activeAccountId === 'string' ? params.activeAccountId : null };
    const statusScope = {
        relayUrl: params !== null && typeof params === 'object' && !Array.isArray(params)
            && 'activeRelayUrl' in params && typeof params.activeRelayUrl === 'string' ? params.activeRelayUrl : scope.serverUrl,
        serverIdentityId: params !== null && typeof params === 'object' && !Array.isArray(params)
            && 'activeServerIdentityId' in params && typeof params.activeServerIdentityId === 'string' ? params.activeServerIdentityId : null,
    };
    const setSetup = (patch: Partial<LocalDaemonSharedState<TStatus>['setup']>) =>
        update<TStatus>(runner, (state) => ({ ...state, setup: { ...state.setup, ...patch } }));
    setSetup({ taskId, rereading: false, errorMessage: null, scope });
    const setRun = (patch: Partial<LocalDaemonSharedState<TStatus>['setup']>) =>
        update<TStatus>(runner, (state) => state.setup.taskId === taskId
            ? { ...state, setup: { ...state.setup, ...patch } } : state);
    void (async () => {
        const result = await waitForSystemTaskResult(runner, taskId);
        if (!result.ok) {
            setRun({ errorMessage: resolveSystemTaskFailureMessage(result.error) ?? result.error.message });
            return;
        }
        setRun({ rereading: true });
        const statusTaskId = await runner.start(buildLocalDaemonServiceSystemTaskSpec('daemon.service.status.v1', statusScope));
        const statusResult = await waitForSystemTaskResult(runner, statusTaskId);
        const status = parseStatus(statusResult);
        const activeScope = getActiveServerAccountScope();
        if (status && activeScope && areServerProfileIdentifiersEquivalent(activeScope.serverId, scope.serverId)
            && (scope.accountId === null || activeScope.accountId === scope.accountId)) publishLocalDaemonStatus(runner, status);
        if (!status) setRun({ errorMessage: statusResult.ok ? t('settings.systemTaskStartFailed') : statusResult.error.message });
    })().catch((error: unknown) => {
        setRun({ errorMessage: readSystemTaskStartErrorMessage(error) ?? t('settings.systemTaskStartFailed') });
    }).finally(() => {
        setRun({ rereading: false });
    });
}

/** Admission belongs to the runner, including Home/checklist starts and pending native launch. */
export async function startLocalComputerSetup<TStatus>(
    runner: SystemTaskRunner,
    spec: SystemTaskSpec,
    approval: SystemTaskAuthRequestApproval,
    parseStatus: (result: SystemTaskResult) => TStatus | null,
): Promise<string> {
    try {
        const taskId = await runner.start(spec, createThisComputerSetupPromptContinuation(approval, spec));
        adoptLocalComputerSetup(runner, taskId, runner.getTaskSpec?.(taskId) ?? spec, approval, parseStatus);
        return taskId;
    } catch (error) {
        const scope = readThisComputerSetupScope(spec);
        if (!runner.getActiveSetupTask()) update<TStatus>(runner, (state) => ({ ...state, setup: {
            taskId: null, rereading: false,
            scope: { serverId: approval.serverId ?? null, serverUrl: approval.expectedRelayUrl, accountId: scope?.expectedAccountId ?? null },
            errorMessage: isSystemTaskBridgeUnavailableError(error) ? t('settings.systemTaskBridgeUnavailable')
                : (readSystemTaskStartErrorMessage(error) ?? t('settings.systemTaskStartFailed')),
        } }));
        throw error;
    }
}

/**
 * K5 — why `cli.update.v1` did not finish, in the one sentence a row shows. `cli_update_in_progress`
 * is not a failure (another update holds the install lock) and never reaches here.
 */
export function describeCliUpdateFailure(failure: Readonly<{ code?: string | null }>): string {
    switch (failure.code) {
        case 'cli_not_managed':
            return t('updates.row.cliNotManaged');
        case 'cli_update_rolled_back':
            return t('updates.row.rolledBackLocal');
        case 'cli_update_smoke_failed':
            return t('updates.row.smokeFailed');
        default:
            return t('updates.row.failedGeneric');
    }
}

function isRunInFlight(runner: SystemTaskRunner, cliUpdate: LocalDaemonSharedState<unknown>['cliUpdate']): boolean {
    if (cliUpdate.starting || cliUpdate.rereading) return true;
    if (!cliUpdate.taskId) return false;
    const snapshot = runner.getSnapshot(cliUpdate.taskId);
    return snapshot != null && snapshot.result == null;
}

export function isLocalCliUpdateRunning(runner: SystemTaskRunner): boolean {
    return isRunInFlight(runner, readLocalDaemonSharedState(runner).cliUpdate);
}

/**
 * Cancels the running service start of this Home's Account, or the one managed-CLI update, that the
 * Settings progress shows. Another Home's start is never a candidate. Returns the canceled task id.
 */
export async function cancelLocalDaemonServiceProgress(runner: SystemTaskRunner, scope: ServerAccountScope,
    taskId?: string): Promise<string | null> {
    const state = readLocalDaemonSharedState(runner);
    const running = (id: string | null | undefined) => {
        const snapshot = id ? runner.getSnapshot(id) : null;
        return snapshot != null && snapshot.result == null;
    };
    const start = state.serviceStart && state.serviceStart.scope.accountId === scope.accountId
        && areServerProfileIdentifiersEquivalent(state.serviceStart.scope.serverId, scope.serverId) ? state.serviceStart.taskId : null;
    const candidates = [start, state.cliUpdate.taskId].filter((id): id is string => running(id));
    const target = taskId === undefined ? candidates[0] : candidates.find(id => id === taskId);
    if (!target) return null;
    await runner.cancel(target);
    return target;
}

/**
 * Starts the one update of this computer's managed CLI. Success is re-read, never inferred from the
 * exit code: after the run (or when another update already held the lock) the status is read once
 * and published to every surface through `parseStatus`.
 */
export type CliUpdateStartContext = Readonly<{
    scope: ServerAccountScope;
    spec: SystemTaskSpec;
    machineId: string | null;
    signal?: AbortSignal;
    isCurrent?: () => boolean;
}>;

export async function startLocalCliUpdate(
    runner: SystemTaskRunner,
    parseStatus: (result: SystemTaskResult) => LocalDaemonStatusData | null,
    context?: CliUpdateStartContext,
): Promise<SystemTaskResult | null> {
    throwIfAborted(context?.signal);
    if (runner.mode === 'unavailable' || isLocalCliUpdateRunning(runner) || context?.isCurrent?.() === false) return null;
    // Completion belongs to the initiating account, not whichever surface later observes it.
    const scope = context?.scope ?? getActiveServerAccountScope();
    const machineId = context ? context.machineId : readLocalDaemonSharedState<LocalDaemonStatusData>(runner).status?.machineId;
    const spec = context?.spec ?? buildLocalDaemonServiceSystemTaskSpec('cli.update.v1');
    const setCli = (patch: Partial<LocalDaemonSharedState<LocalDaemonStatusData>['cliUpdate']>) =>
        update<LocalDaemonStatusData>(runner, (state) => ({ ...state, cliUpdate: { ...state.cliUpdate, ...patch } }));

    setCli({ starting: true, errorMessage: null });
    let taskId: string;
    try {
        taskId = await runner.start(spec);
    } catch (error) {
        setCli({
            starting: false,
            errorMessage: isSystemTaskBridgeUnavailableError(error)
                ? t('settings.systemTaskBridgeUnavailable')
                : (readSystemTaskStartErrorMessage(error) ?? t('settings.systemTaskStartFailed')),
        });
        if (context?.signal?.aborted) throw error;
        return null;
    }
    setCli({ taskId, starting: false });

    const result = await waitForSystemTaskResult(runner, taskId, { signal: context?.signal }).catch(async (error: unknown) => {
        if (context?.signal?.aborted) { await runner.cancel(taskId); throw error; }
        return null;
    });
    const failureCode = result && !result.ok && typeof result.error?.code === 'string' ? result.error.code : null;
    const inProgressElsewhere = failureCode === 'cli_update_in_progress';
    if (result && !result.ok && !inProgressElsewhere) {
        setCli({ errorMessage: describeCliUpdateFailure({ code: failureCode }) });
        return result;
    }
    if (!result) {
        setCli({ errorMessage: t('updates.row.failedGeneric') });
        return null;
    }

    let refreshedMachineId: string | null = null;
    setCli({ rereading: true });
    try {
        throwIfAborted(context?.signal);
        if (context?.isCurrent?.() === false) return result;
        const statusTaskId = await runner.start({ ...spec, kind: 'daemon.service.status.v1' });
        const statusResult = await waitForSystemTaskResult(runner, statusTaskId, { signal: context?.signal }).catch(async (error: unknown) => {
            if (context?.signal?.aborted) await runner.cancel(statusTaskId);
            throw error;
        });
        const status = parseStatus(statusResult);
        const activeScope = getActiveServerAccountScope();
        if (status && context?.isCurrent?.() !== false && (!scope || (activeScope?.serverId === scope.serverId && activeScope.accountId === scope.accountId))) {
            refreshedMachineId = status.machineId;
            publishLocalDaemonStatus(runner, status, scope ? undefined : JSON.stringify(spec.params ?? null));
        }
    } catch (error) {
        if (context?.signal?.aborted) throw error;
        console.warn('Failed to re-read this computer after a CLI update:', error);
    } finally {
        if (result.ok && scope) {
            recordUpdateCompleted(scope, buildUpdateItemId(machineId ?? refreshedMachineId ?? 'this-computer', { kind: 'happier-cli' }));
        }
        setCli({ rereading: false });
    }
    return result;
}
