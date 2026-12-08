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
import type { MachineAgentUpdateFact } from '@/agents/machineAgents/useMachineAgents';

import { buildMachineUpdateGroups } from './buildMachineUpdateGroups';
import type { UpdateItem } from './items/updateItem';
import { useMachinesCapabilitySnapshots } from './machineCapabilitySnapshots';
import { refreshMachineUpdateFacts, runMachineItemUpdate, useMachineUpdateRuns } from './machineUpdateRuns';
import { registerUpdatesActionOwner, type UpdatesActionOwner } from './updatesActionRuntime';
import { useInstalledUpdates } from './useInstalledUpdates';

const EMPTY_AGENTS_MAP: ReadonlyMap<string, readonly MachineAgentUpdateFact[]> = new Map();
const EMPTY_INSTALLABLES: readonly [] = Object.freeze([]);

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
}>;

/**
 * Narrow single-machine updates rows for Machine → Security (`MachineSecuritySection`):
 * Happier CLI row (`machines.cli.update`) and Store-installed rows for this Machine only.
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
    const { execute: executeAction, isCurrent } = execution;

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

    const runs = useMachineUpdateRuns(updateScope);
    const snapshots = useMachinesCapabilitySnapshots(serverId, machineIds, activeHomeScope?.accountId);

    const { groups, remotes } = React.useMemo(() => {
        const built = buildMachineUpdateGroups({
            accountScope: updateScope,
            storeUpdates: installed.view,
            machines,
            thisMachineId: null,
            thisComputerItem: null,
            runs,
            machineAgents: EMPTY_AGENTS_MAP,
            snapshots,
            installables: EMPTY_INSTALLABLES,
        });
        return { groups: built.groups, remotes: built.remotes };
    }, [installed.view, machines, runs, snapshots, updateScope]);

    const lastUpdateSignature = remotes[0]?.lastUpdateSignature;
    const executeItem = React.useCallback(async (item: UpdateItem) => {
        if (item.subject.kind !== 'happier-cli') return;
        if (!item.machineId || !updateScope) return;
        await runMachineItemUpdate(item, { scope: updateScope, lastUpdateSignature });
    }, [lastUpdateSignature, updateScope]);

    const runItem = React.useCallback(async (item: UpdateItem) => {
        if (item.action.kind !== 'run' || item.subject.kind !== 'happier-cli') return;
        await executeAction('machines.cli.update', { target: { kind: 'machine', machineId: item.machineId } });
    }, [executeAction]);

    const check = React.useCallback(async () => {
        if (!updateScope || !isCurrent()) return;
        await Promise.allSettled([
            installed.checkNow(),
            refreshMachineUpdateFacts(serverId, machineId, { accountScope: updateScope }),
        ]);
    }, [installed.checkNow, isCurrent, machineId, serverId, updateScope]);

    const actionOwner = React.useRef<UpdatesActionOwner>({ scope: updateScope, groups, check, executeItem });
    actionOwner.current = { scope: updateScope, groups, check, executeItem };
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

    const group = groups.find((candidate) => candidate.machineId === machineId);
    const item = group?.items.find((candidate) => candidate.subject.kind === 'happier-cli') ?? null;
    const storeItems = group?.storeItems ?? null;

    const happier = React.useMemo(
        () => (item ? { item, onRun: (next: UpdateItem) => { void runItem(next); }, sessionsRunning } : null),
        [item, runItem, sessionsRunning],
    );
    const store = React.useMemo(
        () => (storeItems && storeItems.length > 0 ? { items: storeItems, host } : null),
        [host, storeItems],
    );
    return { happier, store };
}
