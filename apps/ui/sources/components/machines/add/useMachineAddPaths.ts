import * as React from 'react';
import { Platform } from 'react-native';
import { getOptionalNativeSshAvailability } from '@/platform/optionalSshNative';

import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useMachineListForServerSelection } from '@/sync/domains/state/storage';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { resolveSetupSurfacePolicy } from '@/sync/domains/server/setup/setupSurfacePolicy';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { isWebMobileHost } from '@/utils/platform/webMobileHeuristics';
import { getSystemTasksRunner } from '@/components/systemTasks/systemTasksRuntime';
import type { SystemTaskRunner } from '@/components/systemTasks/types';
import {
    readLocalDaemonSharedState,
    subscribeLocalDaemonSharedState,
} from '@/components/settings/machines/localControl/localDaemonSharedState';
import type { LocalDaemonStatusData } from '@/components/settings/machines/localControl/useLocalDaemonControl';
import { isThisComputerMachineOfHome, resolveMachineAddPaths, type MachineAddDevice, type MachineAddPath } from './machineAddPaths';

/** Classify the install host once; mobile browsers copy SSH commands rather than running native tasks. */
export function readMachineAddDevice(): MachineAddDevice {
    if (isDesktopHost()) return 'desktop';
    if (Platform.OS !== 'web') return 'phone';
    return isWebMobileHost() ? 'mobileBrowser' : 'browser';
}

/**
 * This computer's machine id as its local daemon reports it (`null` before it has one). Reads the
 * canonical status projection; it does not start another daemon status task.
 * An idle consumer neither creates the default task runner nor observes its status.
 */
export function useThisComputerMachineId(taskRunner?: SystemTaskRunner, enabled = true): string | null {
    return useReportedThisComputerMachineId(taskRunner, enabled, null) ?? null;
}

/** An enabled observer can distinguish an unread daemon status from a completed read without a registration. */
export function useThisComputerMachineIdentity(enabled: boolean): string | null | undefined {
    return useReportedThisComputerMachineId(undefined, enabled, undefined);
}

function useReportedThisComputerMachineId(
    taskRunner: SystemTaskRunner | undefined,
    enabled: boolean,
    unread: null | undefined,
): string | null | undefined {
    const runner = enabled ? taskRunner ?? getSystemTasksRunner() : null;
    const subscribe = React.useCallback((listener: () => void) => runner ? subscribeLocalDaemonSharedState(runner, listener) : () => {}, [runner]);
    const read = React.useCallback(() => {
        if (!runner) return null;
        const { status } = readLocalDaemonSharedState<LocalDaemonStatusData>(runner);
        return status === null ? unread : status.machineId;
    }, [runner, unread]);
    return React.useSyncExternalStore(subscribe, read, read);
}

/** Reads the canonical status projection; it does not start another daemon status task. */
export function useMachineAddPaths(serverId?: string, taskRunner?: SystemTaskRunner): readonly MachineAddPath[] {
    const activeServer = useActiveServerSnapshot();
    const thisMachineId = useThisComputerMachineId(taskRunner);
    const device = readMachineAddDevice();
    const nativeSshAvailable = device === 'phone' && getOptionalNativeSshAvailability().available === true;
    const policy = React.useMemo(() => resolveSetupSurfacePolicy().machine, []);
    const selectJoined = React.useCallback((machines: readonly Machine[]) => isThisComputerMachineOfHome(thisMachineId, machines), [thisMachineId]);
    const joined = useMachineListForServerSelection(serverId ?? activeServer.serverId, selectJoined);
    return React.useMemo(() => resolveMachineAddPaths({
        device, thisComputerJoined: joined, thisComputerMachineId: joined ? thisMachineId : null, nativeSshAvailable, policy,
    }), [device, joined, nativeSshAvailable, policy, thisMachineId]);
}
