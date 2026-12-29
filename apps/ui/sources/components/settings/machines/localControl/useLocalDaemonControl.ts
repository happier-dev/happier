import * as React from 'react';
import type { SystemTaskResult } from '@happier-dev/protocol/system/tasks/spec';

import { getSystemTasksRunner as getDefaultSystemTaskRunner } from '@/components/systemTasks/systemTasksRuntime';
import { useSystemTaskSnapshot } from '@/components/systemTasks/useSystemTaskSnapshot';
import type { SystemTaskRunner } from '@/components/systemTasks/types';
import { isSystemTaskBridgeUnavailableError, readSystemTaskStartErrorMessage } from '@/components/systemTasks/systemTaskStartError';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { t } from '@/text';

import type { LocalDaemonServiceScope } from '@/components/systemTasks/specs/localControl/buildLocalDaemonServiceSystemTaskSpec';
import {
    adoptLocalComputerSetup,
    publishLocalDaemonStatus,
    readLocalDaemonSharedState,
    startCoalescedLocalDaemonStatusRead,
    subscribeLocalDaemonSharedState,
    type LocalDaemonSharedState,
} from './localDaemonSharedState';
import { useThisComputerSetupTask } from '@/components/systemTasks/useThisComputerSetupTask';
import { matchesThisComputerSetupScope } from '@/components/systemTasks/thisComputerSetup/thisComputerSetupScope';
import { useAppAccountIdentity } from './useThisComputerConnection';
import { isDaemonOnActiveRelay } from '@/sync/domains/server/relayDrift/relayDriftModel';
import { readThisComputerServiceRows, type ThisComputerServiceRow } from '@/sync/domains/server/relayDrift/thisComputerConnection';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { MACHINE_ADD_LOCAL_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { LOCAL_DAEMON_SERVICE_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/localDaemonService';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent, getActiveServerSnapshot } from '@/sync/domains/server/serverProfiles';

export type LocalCliUpdateStatus = Readonly<{
    currentVersion: string;
    latestVersion: string | null;
    updateAvailable: boolean;
    /** The resolved CLI is the one this app installed and may update in place. */
    managed: boolean;
    /** Where a CLI the app did not install came from (its resolved path), when reported. */
    origin: string | null;
}>;

/**
 * R12: who manages this computer's `happier` command line, and the CLI that is not the managed one
 * (the kept CLI, or an old copy still on the search path). Absent from daemons that predate R12.
 */
export type LocalCliChoiceFacts = Readonly<{
    mode: 'managed' | 'own' | null;
    otherCli: Readonly<{
        command: string;
        origin: 'npm' | 'brew' | 'unknown';
        /** Shown and copyable, never run. */
        removalCommand: string | null;
        updateCommand: string | null;
    }> | null;
}>;

export type LocalDaemonStatusData = Readonly<{
    serviceTargetMode?: ThisComputerServiceRow['serviceTargetMode'] | null;
    serviceServerId?: string | null;
    serviceInstalled: boolean;
    daemonRunning: boolean;
    needsAuth: boolean;
    machineId: string | null;
    daemonServerUrl?: string | null;
    daemonComparableKey?: string | null;
    daemonAccountId?: string | null;
    /** Readable label of the account the relay validated for this daemon (K4), when reported. */
    daemonAccountLabel?: string | null;
    daemonMachineRegistered?: boolean | null;
    /** The CLI's cached update check (K4); `null` when the CLI does not report one. */
    cliUpdate?: LocalCliUpdateStatus | null;
    /** R12's one-CLI answer; `null` when the daemon does not report it. */
    cliChoice?: LocalCliChoiceFacts | null;
    /** R16 — every background service on this computer, one per Home; `null` when not reported. */
    serviceRows?: readonly ThisComputerServiceRow[] | null;
    /** `false` when some service could not be read (it is still listed, as needing attention). */
    serviceRowsComplete?: boolean | null;
    /**
     * The one login-start setting (A13-02, N-16): the common mode of every desktop-managed service
     * on this computer, whatever Home the read is scoped to. `null` = unknown or mixed, never a mode.
     */
    serviceAutostart?: DesktopServiceAutostartMode | null;
    /** Presence in the full managed inventory, before serving-row selection; `null` is unproved. */
    managedServiceInstalled?: boolean | null;
    /**
     * How many desktop-managed services are running, from the full inventory (a default and a pin
     * can share one relay row); `null` when any managed service is unreadable.
     */
    runningManagedServiceCount?: number | null;
}>;

/** Whether this computer's background services start at login (`at-login`) or only on demand. */
export type DesktopServiceAutostartMode = 'at-login' | 'on-demand';

/**
 * A11-08 — the exact command that updates the command line the person kept ("Keep my own"), when
 * this computer knows where it came from; `null` otherwise (Happier's own CLI updates in place).
 */
export function readKeptCliUpdateCommand(status: LocalDaemonStatusData | null): string | null {
    return status?.cliChoice?.mode === 'own' ? status.cliChoice.otherCli?.updateCommand ?? null : null;
}

function readAutostartMode(value: unknown): DesktopServiceAutostartMode | null {
    return value === 'at-login' || value === 'on-demand' ? value : null;
}

function readNonEmptyString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readCliUpdateStatus(value: unknown): LocalCliUpdateStatus | null {
    if (!value || typeof value !== 'object') return null;
    const record = value as Record<string, unknown>;
    const currentVersion = readNonEmptyString(record.currentVersion);
    if (!currentVersion) return null;
    return {
        currentVersion,
        latestVersion: readNonEmptyString(record.latestVersion),
        updateAvailable: record.updateAvailable === true,
        managed: record.managed === true,
        origin: readNonEmptyString(record.origin),
    };
}

function readCliChoiceFacts(value: unknown): LocalCliChoiceFacts | null {
    if (!value || typeof value !== 'object') return null;
    const record = value as Record<string, unknown>;
    const mode = record.mode === 'managed' || record.mode === 'own' ? record.mode : null;
    const other = record.otherCli && typeof record.otherCli === 'object' ? record.otherCli as Record<string, unknown> : null;
    const command = readNonEmptyString(other?.command);
    return {
        mode,
        otherCli: other && command
            ? {
                command,
                origin: other.origin === 'npm' || other.origin === 'brew' ? other.origin : 'unknown',
                removalCommand: readNonEmptyString(other.removalCommand),
                updateCommand: readNonEmptyString(other.updateCommand),
            }
            : null,
    };
}

export function readLocalDaemonStatusData(result: SystemTaskResult | null): LocalDaemonStatusData | null {
    if (!result?.ok) {
        return null;
    }

    const data = result.data as Record<string, unknown> | undefined;
    if (!data) {
        return null;
    }

    return {
        serviceTargetMode: data.serviceTargetMode === 'pinned' || data.serviceTargetMode === 'default-following' ? data.serviceTargetMode : null,
        serviceServerId: readNonEmptyString(data.serviceServerId),
        serviceInstalled: data.serviceInstalled === true,
        daemonRunning: data.daemonRunning === true,
        needsAuth: data.needsAuth === true,
        machineId: typeof data.machineId === 'string' && data.machineId.trim().length > 0 ? data.machineId.trim() : null,
        daemonServerUrl: typeof data.daemonServerUrl === 'string' && data.daemonServerUrl.trim().length > 0 ? data.daemonServerUrl.trim() : null,
        daemonComparableKey: typeof data.daemonComparableKey === 'string' && data.daemonComparableKey.trim().length > 0 ? data.daemonComparableKey.trim() : null,
        daemonAccountId: typeof data.daemonAccountId === 'string' && data.daemonAccountId.trim().length > 0 ? data.daemonAccountId.trim() : null,
        daemonAccountLabel: readNonEmptyString(data.daemonAccountLabel),
        daemonMachineRegistered: typeof data.daemonMachineRegistered === 'boolean' ? data.daemonMachineRegistered : null,
        cliUpdate: readCliUpdateStatus(data.cliUpdate),
        cliChoice: readCliChoiceFacts(data.cliChoice),
        serviceRows: readThisComputerServiceRows(data.serviceRows),
        serviceRowsComplete: typeof data.serviceRowsComplete === 'boolean' ? data.serviceRowsComplete : null,
        serviceAutostart: readAutostartMode(data.serviceAutostart),
        managedServiceInstalled: typeof data.managedServiceInstalled === 'boolean' ? data.managedServiceInstalled : null,
        runningManagedServiceCount: typeof data.runningManagedServiceCount === 'number'
            && Number.isInteger(data.runningManagedServiceCount) && data.runningManagedServiceCount >= 0
            ? data.runningManagedServiceCount
            : null,
    };
}

type LocalDaemonStatusRefreshOptions = Readonly<{
    scope?: LocalDaemonServiceScope;
    signal?: AbortSignal;
    isCurrent?: () => boolean;
}>;

/** Publishes a follow-up status read without replacing the outcome of the service operation. */
export async function refreshLocalDaemonStatus(runner: SystemTaskRunner, options: LocalDaemonStatusRefreshOptions = {}): Promise<void> {
    try {
        await readAndPublishLocalDaemonStatus(runner, options);
    } catch (error) {
        if (!options.signal?.aborted) {
            console.warn('Failed to refresh this computer:', error instanceof Error ? error.name : typeof error);
        }
    }
}

async function readAndPublishLocalDaemonStatus(runner: SystemTaskRunner, options: LocalDaemonStatusRefreshOptions): Promise<void> {
    if (runner.mode === 'unavailable') return;
    throwIfAborted(options.signal);
    if (options.isCurrent?.() === false) return;
    const read = startCoalescedLocalDaemonStatusRead(runner, options.scope);
    let result: SystemTaskResult;
    try {
        if (options.signal) {
            const signal = options.signal;
            result = await new Promise<SystemTaskResult>((resolve, reject) => {
                if (signal.aborted) {
                    reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
                    return;
                }
                const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
                signal.addEventListener('abort', onAbort, { once: true });
                read.resultPromise.then(
                    (value) => { signal.removeEventListener('abort', onAbort); resolve(value); },
                    (error) => { signal.removeEventListener('abort', onAbort); reject(error); },
                );
            });
        } else {
            result = await read.resultPromise;
        }
    } catch (error: unknown) {
        await read.release(options.signal?.aborted === true);
        throw error;
    }
    await read.release(false);
    const status = readLocalDaemonStatusData(result);
    throwIfAborted(options.signal);
    if (options.isCurrent?.() === false) return;
    publishLocalDaemonStatus(runner, status, options.isCurrent ? undefined : read.key);
}

function readErrorMessage(result: SystemTaskResult): string | null {
    if (result.ok) {
        return null;
    }
    const message = typeof result.error?.message === 'string' ? result.error.message.trim() : '';
    return message || null;
}

export function useLocalDaemonControl(options: Readonly<{
    runner?: SystemTaskRunner;
    /** Read status when a surface starts consuming local-computer facts; retained tasks keep running. */
    enabled?: boolean;
}> = {}) {
    const runner = options.runner ?? getDefaultSystemTaskRunner();
    const activeServerSnapshot = useActiveServerSnapshot();
    // A11-06: repair and setup of the app's Home pair this computer for the app's own account.
    const { accountId: appAccountId } = useAppAccountIdentity();
    const setupApproval = React.useMemo(() => ({ expectedRelayUrl: activeServerSnapshot.serverUrl,
        ...(activeServerSnapshot.serverId ? { serverId: activeServerSnapshot.serverId } : {}),
        ...(appAccountId ? { expectedAccountId: appAccountId } : {}),
    }), [activeServerSnapshot.serverId, activeServerSnapshot.serverUrl, appAccountId]);
    const setupTask = useThisComputerSetupTask({ runner, authRequestApproval: setupApproval });
    const [bridgeUnavailable, setBridgeUnavailable] = React.useState(false);
    const isUnavailable = runner.mode === 'unavailable' || bridgeUnavailable;
    const [statusTask, setStatusTask] = React.useState<Readonly<{ taskId: string; homeGeneration: number }> | null>(null);
    const executeAction = React.useMemo(() => createFrontDoorActionExecute(undefined, { homeRuntimeRunner: runner }), [runner]);
    // One status and one CLI-update run for every surface describing this computer (S-10).
    const subscribeShared = React.useCallback((listener: () => void) => subscribeLocalDaemonSharedState(runner, listener), [runner]);
    const readShared = React.useCallback(() => readLocalDaemonSharedState<LocalDaemonStatusData>(runner), [runner]);
    const shared: LocalDaemonSharedState<LocalDaemonStatusData> = React.useSyncExternalStore(subscribeShared, readShared, readShared);
    const lastStatus = shared.status;
    const [lastErrorMessage, setLastErrorMessage] = React.useState<string | null>(null);
    const autoRefreshRequestedHome = React.useRef<number | null>(null);

    const statusSnapshot = useSystemTaskSnapshot(runner,
        statusTask?.homeGeneration === activeServerSnapshot.generation ? statusTask.taskId : null);
    const activeScope = getActiveServerAccountScope();
    const startTaskId = activeScope && shared.serviceStart
        && activeScope.accountId === shared.serviceStart.scope.accountId
        && areServerProfileIdentifiersEquivalent(activeScope.serverId, shared.serviceStart.scope.serverId)
        ? shared.serviceStart.taskId : null;
    const startSnapshot = useSystemTaskSnapshot(runner, startTaskId);
    const setupIsScoped = shared.setup.scope?.serverUrl === activeServerSnapshot.serverUrl
        && shared.setup.scope?.serverId === (activeServerSnapshot.serverId ?? null)
        && shared.setup.scope?.accountId === (appAccountId ?? null);
    const setupTaskId = setupTask.activeTaskId ?? shared.setup.taskId;
    const retainedSetupSnapshot = useSystemTaskSnapshot(runner, setupTask.activeTaskId ? null : shared.setup.taskId);
    const setupSnapshot = matchesThisComputerSetupScope(runner.getTaskSpec?.(setupTaskId ?? '') ?? null, setupApproval)
        ? setupTask.activeTaskSnapshot ?? retainedSetupSnapshot : null;
    const commandLineSnapshot = runner.getTaskSpec?.(setupTaskId ?? '')?.kind === 'setup.thisComputer.v1' ? setupSnapshot : null;
    const repairSnapshot = commandLineSnapshot ? null : setupSnapshot;
    const cliUpdateSnapshot = useSystemTaskSnapshot(runner, shared.cliUpdate.taskId);

    React.useEffect(() => {
        const taskId = setupTask.activeTaskId;
        const spec = taskId ? runner.getTaskSpec?.(taskId) : null;
        if (taskId && spec) adoptLocalComputerSetup(runner, taskId, spec, setupApproval, readLocalDaemonStatusData);
    }, [runner, setupTask.activeTaskId, setupApproval]);

    /**
     * Read native status for the caller. Personal Home bootstrap consumes its own result directly.
     * The active Home's initial read and the scoped Refresh Action publish their own results.
     * A failed native task rejects with its code so bootstrap can distinguish failure from absence.
     */
    const readStatus = React.useCallback(async (
        scope?: LocalDaemonServiceScope,
        publish = false,
    ): Promise<LocalDaemonStatusData | null> => {
        if (isUnavailable) {
            return null;
        }
        let result: SystemTaskResult;
        const homeGeneration = getActiveServerSnapshot().generation;
        const read = startCoalescedLocalDaemonStatusRead(runner, scope);
        try {
            const taskId = await read.taskIdPromise;
            if (homeGeneration === getActiveServerSnapshot().generation) {
                setBridgeUnavailable(false);
                setLastErrorMessage(null);
                setStatusTask({ taskId, homeGeneration });
            }
            result = await read.resultPromise;
        } catch (error) {
            if (publish && homeGeneration !== getActiveServerSnapshot().generation) return null;
            if (publish) publishLocalDaemonStatus(runner, null, read.key);
            const message = readSystemTaskStartErrorMessage(error);
            const unavailable = isSystemTaskBridgeUnavailableError(error);
            setBridgeUnavailable(unavailable);
            setLastErrorMessage(unavailable
                ? t('settings.systemTaskBridgeUnavailable')
                : (message ?? t('settings.systemTaskStartFailed')));
            return null;
        } finally {
            void read.release(false);
        }
        const nextStatus = readLocalDaemonStatusData(result);
        if (publish && homeGeneration !== getActiveServerSnapshot().generation) return null;
        if (publish) publishLocalDaemonStatus(runner, nextStatus, read.key);
        if (nextStatus) {
            setLastErrorMessage(null);
            return nextStatus;
        }
        const message = readErrorMessage(result) ?? t('settings.systemTaskStartFailed');
        setLastErrorMessage(message);
        throw Object.assign(new Error(message), {
            code: !result.ok && typeof result.error?.code === 'string' ? result.error.code : 'daemon_status_failed',
        });
    }, [isUnavailable, runner]);

    const runAction = React.useCallback(async (
        actionId: 'machines.local.service.status' | 'machines.local.service.start' | 'machines.local.service.restart' | 'machines.local.service.update' | 'machines.add.local.start',
        input: Readonly<{ reconsiderCli?: boolean; purpose?: 'relay_repair' }> = {},
    ): Promise<string | null> => {
        if (isUnavailable) {
            return null;
        }
        try {
            const serverId = activeServerSnapshot.serverId;
            const result = await executeAction(actionId, { serverId, ...input }, {
                surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId,
                ...(appAccountId ? { expectedAccountId: appAccountId } : {}),
            });
            requireActionSuccess(result);
            setBridgeUnavailable(false);
            setLastErrorMessage(null);
            // Each admitted Action validates its task-bearing output before returning.
            return (result.result as Readonly<{ taskId: string }>).taskId;
        } catch (error) {
            const message = readSystemTaskStartErrorMessage(error);
            const unavailable = isSystemTaskBridgeUnavailableError(error);
            setBridgeUnavailable(unavailable);
            setLastErrorMessage(unavailable
                ? t('settings.systemTaskBridgeUnavailable')
                : (message ?? t('settings.systemTaskStartFailed')));
            return null;
        }
    }, [activeServerSnapshot.serverId, appAccountId, executeAction, isUnavailable]);

    const refreshStatus = React.useCallback(() => runAction('machines.local.service.status'), [runAction]);

    const startDaemonService = React.useCallback(async () => {
        await runAction('machines.local.service.start');
    }, [runAction]);

    const restartDaemonService = React.useCallback(() => runAction('machines.local.service.restart'), [runAction]);

    /**
     * R17: one update of the managed CLI through the CLI's own acquisition owner (`cli.update.v1`),
     * shared by every surface that offers it; the result is re-read and published to all of them.
     */
    const updateCli = React.useCallback(async () => {
        await runAction('machines.local.service.update');
    }, [runAction]);

    const repairBackgroundService = React.useCallback(async () => {
        return runAction('machines.add.local.start', { purpose: 'relay_repair' });
    }, [runAction]);

    /**
     * R12 "Change who manages the command line": the ordinary setup run, asked to put the one-CLI
     * question again. The setup task owner answers its prompts (the question, service consent,
     * pairing); the answer converges the background service onto the chosen CLI.
     */
    const changeCommandLine = React.useCallback(async () => {
        return runAction('machines.add.local.start', { reconsiderCli: true });
    }, [runAction]);

    React.useEffect(() => {
        if (options.enabled === false || isUnavailable) {
            return;
        }
        if (autoRefreshRequestedHome.current === activeServerSnapshot.generation) return;
        autoRefreshRequestedHome.current = activeServerSnapshot.generation;
        void readStatus(undefined, true).catch(() => {});
    }, [activeServerSnapshot.generation, options.enabled, isUnavailable, readStatus]);

    const cliUpdateRunning = shared.cliUpdate.starting
        || shared.cliUpdate.rereading
        || (cliUpdateSnapshot != null && cliUpdateSnapshot.result == null);
    const activeTask = React.useMemo(() => {
        if (repairSnapshot && repairSnapshot.result == null) {
            return { snapshot: repairSnapshot, title: t('machine.repairBackgroundServiceProgressTitle'), actionId: MACHINE_ADD_LOCAL_CANCEL_ACTION_ID_V1 };
        }
        if (commandLineSnapshot && commandLineSnapshot.result == null) {
            return { snapshot: commandLineSnapshot, title: t('machine.thisComputer.cliChoice.change'), actionId: MACHINE_ADD_LOCAL_CANCEL_ACTION_ID_V1 };
        }
        if (startSnapshot && startSnapshot.result == null) {
            return { snapshot: startSnapshot, title: t('machine.daemon'), actionId: LOCAL_DAEMON_SERVICE_CANCEL_ACTION_ID_V1 };
        }
        if (cliUpdateSnapshot && cliUpdateSnapshot.result == null) {
            return { snapshot: cliUpdateSnapshot, title: t('machine.thisComputer.cli.progressTitle'), actionId: LOCAL_DAEMON_SERVICE_CANCEL_ACTION_ID_V1 };
        }
        return null;
    }, [cliUpdateSnapshot, commandLineSnapshot, repairSnapshot, startSnapshot]);

    const isBusy = runner.getActiveSetupTask() !== null || shared.setup.rereading
        || activeTask !== null || cliUpdateRunning;
    const selectedService = lastStatus?.serviceRows?.find(row => {
        if (row.serviceTargetMode !== lastStatus.serviceTargetMode) return false;
        if (row.serviceTargetMode === 'pinned') return Boolean(lastStatus.serviceServerId && row.serviceServerId === lastStatus.serviceServerId);
        return isDaemonOnActiveRelay({
            activeRelayUrl: activeServerSnapshot.serverUrl,
            activeLocalRelayUrl: activeServerSnapshot.activeLocalRelayUrl,
            daemonRelayUrl: row.relayUrl,
        }) === true;
    });
    const canStart = !isUnavailable && !isBusy && (lastStatus?.serviceRows
        ? selectedService?.actions.includes('start') === true
        // Older task runners do not report the service inventory.
        : lastStatus?.serviceInstalled === true && lastStatus.daemonRunning !== true && lastStatus.needsAuth !== true);
    const canRepair = !isUnavailable && !isBusy && Boolean(activeServerSnapshot.serverUrl);
    const canUpdateCli = !isUnavailable && !isBusy
        && lastStatus?.cliUpdate?.managed === true
        && lastStatus.cliUpdate.updateAvailable === true;
    const showInstallBackgroundService = runner.mode === 'tauri' && lastStatus?.serviceInstalled === false;
    const canInstall = runner.mode === 'tauri'
        && !isUnavailable
        && !isBusy
        && lastStatus?.serviceInstalled === false
        && Boolean(activeServerSnapshot.serverUrl);

    return {
        activeRelayUrl: activeServerSnapshot.serverUrl,
        activeTaskSnapshot: activeTask?.snapshot ?? null,
        statusTaskSnapshot: statusSnapshot,
        activeTaskTitle: activeTask?.title ?? null,
        canInstall,
        canRepair,
        canStart,
        canUpdateCli,
        /** The shared CLI update is in flight (started here or on another surface). */
        cliUpdateRunning,
        /** Why the last shared CLI update did not finish, as one sentence (K5 codes). */
        cliUpdateErrorMessage: shared.cliUpdate.errorMessage,
        lastErrorMessage: setupIsScoped ? shared.setup.errorMessage ?? lastErrorMessage : lastErrorMessage,
        showInstallBackgroundService,
        readStatus,
        refreshStatus,
        /** R12: shown only when another command line exists beside the managed one. */
        canChangeCommandLine: canRepair && lastStatus?.cliChoice?.otherCli != null,
        changeCommandLine,
        installBackgroundService: repairBackgroundService,
        repairBackgroundService,
        startDaemonService,
        restartDaemonService,
        failedRestartSnapshot: startSnapshot?.result?.ok === false
            && runner.getTaskSpec?.(startSnapshot.taskId)?.kind === 'daemon.service.restart.v1' ? startSnapshot : null,
        updateCli,
        status: lastStatus,
        isBusy,
        isUnavailable,
        cancel: React.useCallback(() => {
            if (!activeTask) return;
            const serverId = activeServerSnapshot.serverId;
            const { actionId, snapshot: { taskId } } = activeTask;
            const input = actionId === MACHINE_ADD_LOCAL_CANCEL_ACTION_ID_V1 ? { taskId } : { serverId, taskId };
            void executeAction(actionId, input, {
                surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId,
                ...(appAccountId ? { expectedAccountId: appAccountId } : {}),
            }).then(result => requireActionSuccess(result)).catch((error: unknown) => {
                setLastErrorMessage(readSystemTaskStartErrorMessage(error) ?? t('settings.systemTaskStartFailed'));
            });
        }, [activeServerSnapshot.serverId, activeTask, appAccountId, executeAction]),
    };
}
