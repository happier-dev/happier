import * as React from 'react';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useStoreUpdateRowHost, type StoreUpdateRowFacts, type StoreUpdateRowHost } from '@/components/store/updates/StoreUpdateRow';
import type { StoreUpdateEntry } from '@/components/store/updates/storeUpdatesModel';
import { selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { useServerScopedMachinePresentation } from '@/sync/store/hooks';
import { useSessionActiveOnMachine } from '@/sync/store/sessionActiveMachineHooks';
import { useOptionalScreenIsFocused } from '@/utils/navigation/useOptionalScreenIsFocused';

import type { MachineAppsAndTools } from './buildMachineUpdateGroups';
import type { UpdateItem } from './items/updateItem';
import { runNativeMachineUpdate } from './runNativeMachineUpdate';
import { registerUpdatesActionOwner, type UpdatesActionOwner } from './updatesActionRuntime';
import { useInstalledUpdates, useScopedMachineStoreUpdates } from './useInstalledUpdates';
import { useMachineAppsAndToolsGroups } from './useMachineAppsAndToolsGroups';

export type MachineUpdatesRowFacts = Readonly<{
    happier: Readonly<{
        item: UpdateItem;
        onRun: (item: UpdateItem) => void;
        sessionsRunning: boolean;
    }> | null;
    store: Readonly<{
        items: readonly StoreUpdateEntry[];
        host: StoreUpdateRowHost;
    }> | null;
    appsAndTools: Readonly<{
        group: MachineAppsAndTools;
        onRun: (item: UpdateItem) => void;
    }> | null;
}>;

/**
 * Narrow single-machine updates rows for Machine → Security (`MachineSecuritySection`):
 * Happier CLI row (`machines.cli.update`) and the fleet’s Apps & tools rows for this Machine.
 * Never mounts fleet-wide `useUpdatesContentModel` (`useAppUpdateStatus`, `useThisComputerCliUpdate`,
 * `useActiveMachineFacts`, `useReleaseNotes*`, `useMachineUpdateFactsBackground`, or global session scans).
 */
export function useMachineUpdatesRowFacts(input: Readonly<{
    serverId: string;
    machineId: string;
}>): MachineUpdatesRowFacts {
    const { serverId, machineId } = input;
    const machine = useServerScopedMachinePresentation(serverId, machineId, 'facts');
    const machines = React.useMemo(() => (machine ? [machine] : []), [machine]);
    const machineIds = React.useMemo(() => (machine ? [machine.id] : []), [machine]);

    const activeScope = useActiveServerAccountScope();
    const activeHomeScope = selectActiveServerAccountScopeForServer(activeScope, serverId);
    const execution = useMountedActionExecution(serverId);
    const updateScope = execution.ready && activeHomeScope?.accountId === execution.binding?.scope.accountId
        ? execution.binding?.scope ?? null
        : null;
    const { execute: executeAction } = execution;

    const installedQuery = React.useMemo(
        () => ({ scope: activeHomeScope, machine: { serverIdentityId: serverId, machineId }, projectKey: null }),
        [activeHomeScope, machineId, serverId],
    );
    const installedTarget = React.useMemo(
        () => ({ kind: 'machine' as const, machineId }),
        [machineId],
    );
    const layoutPresented = useLayoutPresentationActive();
    const screenFocused = useOptionalScreenIsFocused() !== false;
    const installed = useInstalledUpdates(installedQuery, layoutPresented && screenFocused, installedTarget);
    const storeUpdates = useScopedMachineStoreUpdates(installed);
    const groups = useMachineAppsAndToolsGroups({
        serverId, machines, machineIds, accountScope: updateScope, binding: execution.binding,
        observationAccountId: activeHomeScope?.accountId, storeUpdates,
    });
    const runItem = React.useCallback((item: UpdateItem) => {
        if (item.action.kind !== 'run') return;
        if (item.subject.kind === 'happier-cli') {
            void executeAction('machines.cli.update', { target: { kind: 'machine', machineId: item.machineId } });
        } else {
            void runNativeMachineUpdate(item, executeAction);
        }
    }, [executeAction]);

    const actionOwner = React.useRef<UpdatesActionOwner>({ scope: updateScope, machineOnly: true, groups });
    actionOwner.current = { scope: updateScope, machineOnly: true, groups };
    React.useEffect(() => registerUpdatesActionOwner(() => actionOwner.current), []);

    const sessionsRunning = useSessionActiveOnMachine(machineId);

    const { execute: storeExecute, getSignal: storeGetSignal, ready: storeReady } = installed.execution;
    const storeApplied = installed.browserExtension.continuation;
    const storeRows = React.useMemo<StoreUpdateRowFacts>(() => ({
        input: installedQuery,
        execute: storeExecute,
        getSignal: storeGetSignal,
        ready: storeReady,
        onApplied: storeApplied,
    }), [installedQuery, storeApplied, storeExecute, storeGetSignal, storeReady]);
    const host = useStoreUpdateRowHost(storeRows);

    const group = groups.find(candidate => candidate.machineId === machineId);
    const item = group?.items.find(candidate => candidate.subject.kind === 'happier-cli') ?? null;
    const storeItems = group?.storeItems ?? null;
    const appsAndTools = group?.appsAndTools;
    const happier = React.useMemo(
        () => (item ? { item, onRun: runItem, sessionsRunning } : null),
        [item, runItem, sessionsRunning],
    );
    const store = React.useMemo(
        () => (storeItems && storeItems.length > 0 ? { items: storeItems, host } : null),
        [host, storeItems],
    );
    return { happier, store, appsAndTools: appsAndTools ? { group: appsAndTools, onRun: runItem } : null };
}
