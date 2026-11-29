import * as React from 'react';
import { ManagedMachineActionOutputSchemasV1, unwrapManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { buildManagedInstallationRetryInput } from '@/components/settings/machines/managed/managedCreationPresentation';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useStoreUpdateRowHost, type StoreUpdateRowFacts, type StoreUpdateRowHost } from '@/components/store/updates/StoreUpdateRow';
import type { StoreUpdateEntry } from '@/components/store/updates/storeUpdatesModel';
import { selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { getStorage } from '@/sync/domains/state/storageStore';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { useServerScopedMachinePresentation } from '@/sync/store/hooks';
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
 * Narrow boolean subscription for whether this single Machine has any active session.
 * Subscribes only to `{ sessions: true }` so unrelated store writes (machines, settings, messages)
 * never run the selector, and unrelated session updates never re-render the Security tab.
 */
function useMachineHasRunningSession(machineId: string): boolean {
    const store = getStorage();
    const subscribe = React.useCallback(
        (listener: () => void) => store.subscribe(listener, { sessions: true }),
        [store],
    );
    const getSnapshot = React.useCallback(() => {
        const sessions = store.getState().sessions;
        for (const key in sessions) {
            const session = sessions[key];
            if (session?.active && resolveSessionMachineId(session.metadata ?? null) === machineId) {
                return true;
            }
        }
        return false;
    }, [machineId, store]);
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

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

    const runs = useMachineUpdateRuns(serverId);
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
        const managedRef = machine?.managedMachineRef ?? null;
        if (managedRef) {
            const read = await executeAction('machines.managed.get', managedRef);
            requireActionSuccess(read, 'machines.managed.get');
            const managedMachine = unwrapManagedMachineReadV1(
                ManagedMachineActionOutputSchemasV1['machines.managed.get'].parse(read.result),
            );
            const updated = await executeAction(
                'machines.managed.bootstrap.retry',
                buildManagedInstallationRetryInput(managedMachine),
            );
            requireActionSuccess(updated, 'machines.managed.bootstrap.retry');
            return;
        }
        if (!item.machineId || !updateScope) return;
        await runMachineItemUpdate(item, { scope: updateScope, lastUpdateSignature });
    }, [executeAction, lastUpdateSignature, machine?.managedMachineRef, updateScope]);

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

    const sessionsRunning = useMachineHasRunningSession(machineId);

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
