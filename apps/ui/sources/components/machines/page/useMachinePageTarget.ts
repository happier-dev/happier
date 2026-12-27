import * as React from 'react';
import { Platform } from 'react-native';

import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { useDestinationVisibilitySignal } from '@/components/appShell/workspace/destinationInstanceContext';
import { storage } from '@/sync/domains/state/storageStore';
import type { StorageState } from '@/sync/store/types';
import { isMachineVisibleForSelection } from '@/sync/domains/machines/identity/filterVisibleMachines';
import { useMachineListForServer, useServerScopedMachinePresentation } from '@/sync/store/hooks';
import { readMachineInventoryReplacement } from '@/sync/store/domains/machines';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { areServerProfileIdentifiersEquivalent, getActiveServerId, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { setActiveServerAndSwitch } from '@/sync/domains/server/activeServerSwitch';
import { resolveRoutineServerSelectionScope } from '@/sync/domains/server/selection/serverSelectionScope';
import { sync } from '@/sync/sync';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { getMachineSentenceName, isMachineDisplayNamePending, resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { useManagedEnrolledMachine } from '@/components/settings/machines/managed/ManagedMachineSections';
import { useMachineLastSeenSnapshotOnOpen } from '@/hooks/machine/useMachineLastSeenOnOpen';

/** The Home that lists this machine: the focused Home first, else the first Home that has it. */
function resolveListedMachineHome(state: StorageState, activeServerId: string, machineId: string): string {
    if (!machineId) return '';
    const lists = state.machineListByServerId;
    const containsMachine = (serverId: string) => {
        const list = lists[serverId];
        if (!Array.isArray(list)) return false;
        const index = state.machineRecordsByServerId[serverId];
        const machine = index ? index[machineId] : list.find(row => row.id === machineId);
        return Boolean(machine && isMachineVisibleForSelection(machine));
    };
    if (containsMachine(activeServerId)) return activeServerId;
    return Object.keys(lists).find(id => id !== activeServerId && containsMachine(id)) ?? '';
}

const noopServerIdSubscribe = () => () => {};
const readEmptyServerId = () => '';
const EMPTY_LAST_SEEN_TARGETS: readonly { serverId: string; machineId: string }[] = [];

/**
 * The page's Home and on-screen name, read as strings from the machine inventory: another
 * Machine's daemon publication (each live resource sample) replaces the inventory lists but not
 * these facts, so the page stays quiet.
 */
function useMachinePageNaming(input: Readonly<{ activeServerId: string; requestedServerId: string; machineId: string; language: string }>): Readonly<{
    serverId: string;
    /** The same name the lists show, told apart when another machine shares it; `null` while the Home does not list it. */
    listedName: string | null;
    managedName: string | undefined;
    managedEnrolled: ReturnType<typeof useManagedEnrolledMachine>;
}> {
    const { activeServerId, requestedServerId, machineId, language } = input;
    const selectServerId = React.useMemo(() => {
        if (requestedServerId) return readEmptyServerId;
        let lastLists: StorageState['machineListByServerId'] | undefined;
        let serverId = '';
        let lastRecords: StorageState['machineRecordsByServerId'] | undefined;
        return () => {
            const state = storage.getState();
            const { machineListByServerId: lists, machineRecordsByServerId: records } = state;
            if (lists === lastLists && records === lastRecords) return serverId;
            const receipt = lastRecords && readMachineInventoryReplacement(records, lastRecords);
            lastLists = lists;
            lastRecords = records;
            // Each exact receipt preserves membership, including selection visibility.
            if (!receipt) serverId = resolveListedMachineHome(state, activeServerId, machineId.trim());
            return serverId;
        };
    }, [activeServerId, machineId, requestedServerId]);
    const subscribeServerId = React.useCallback((listener: () => void) => (
        storage.subscribe(listener, { machineListByServerId: true, machineRecordsByServerId: true })
    ), []);
    const listedServerId = React.useSyncExternalStore(
        requestedServerId ? noopServerIdSubscribe : subscribeServerId,
        selectServerId,
        selectServerId,
    );
    const serverId = requestedServerId || listedServerId || activeServerId;
    const managedEnrolled = useManagedEnrolledMachine({ serverId, enrolledMachineId: machineId || undefined });
    const managedName = managedEnrolled.machine?.launch?.name;
    const machines = useMachineListForServer(serverId, true, true, 'name');
    const listedName = React.useMemo(() => {
        void language;
        if (!machines?.some(candidate => candidate.id === machineId)) return null;
        return resolveMachineDisplayNames(machines.map(candidate => candidate.id === machineId
            ? { ...candidate, managedName } : candidate)).get(machineId) ?? null;
    }, [machines, machineId, language, managedName]);
    return { serverId, listedName, managedName, managedEnrolled };
}

export type MachinePageTarget = Readonly<{
    machineId: string;
    /** The `serverId` the route names, when it names one. */
    requestedServerId: string;
    /** The Home the page reads the machine from. */
    serverId: string;
    activeServerId: string;
    machine: Machine | null;
    /** Fresh last-active observation captured once for this page opening. */
    lastSeenAtOnOpen?: number | null;
    machineName: string;
    /** The name inside page sentences: "this machine" while the machine's details are locked or loading. */
    machineSentenceName: string;
    /**
     * The page has no name to show yet: the Machine is still loading, or its details have not opened and this device
     * never knew its name (`isMachineDisplayNamePending`). The page holds its identity's places and lands its body once
     * this settles; a name seen once stays shown while details reopen. Absent means settled.
     */
    namePending?: boolean;
    /** The page is focusing the Home its link names. */
    isServerSwitching: boolean;
    /** The addressed Machine row is being read. */
    isHydratingMachine: boolean;
    /** The focused Home is the one the route names, so machine RPCs reach the right daemon. */
    switchReady: boolean;
    /** Shared managed-enrollment observation so `MachinePageScreen` does not subscribe twice. */
    managedEnrolled?: ReturnType<typeof useManagedEnrolledMachine>;
}>;

/**
 * The machine a Machines page (or one of its sub-pages) is about, from the route: which Home it
 * belongs to, focusing that Home when the link names another, and reading its row
 * when the machine is not known yet. Every page of one machine resolves it the same way.
 */
export function useMachinePageTarget(
    view: 'facts' | 'full' = 'full',
    options?: Readonly<{ captureLastSeenOnOpen?: boolean }>,
): MachinePageTarget {
    const language = usePreferredLanguage();
    const visibility = useDestinationVisibilitySignal();
    const params = useLocalSearchParams<{ id: string; serverId?: string }>();
    const machineId = typeof params.id === 'string' ? params.id : '';
    const activeServerId = getActiveServerId();
    const requestedServerId = typeof params.serverId === 'string' ? params.serverId.trim() : '';
    const naming = useMachinePageNaming({ activeServerId, requestedServerId, machineId, language });
    const serverId = naming.serverId;
    // The Home that lists the machine owns its row, whether or not that Home is the focused one.
    const machine = useServerScopedMachinePresentation(serverId, machineId, view);
    const captureLastSeenOnOpen = options?.captureLastSeenOnOpen === true;
    const hasMachine = Boolean(machine);
    const lastSeenTargets = React.useMemo(
        () => captureLastSeenOnOpen && hasMachine ? [{ serverId, machineId }] : EMPTY_LAST_SEEN_TARGETS,
        [captureLastSeenOnOpen, hasMachine, machineId, serverId],
    );
    const lastSeenOnOpen = useMachineLastSeenSnapshotOnOpen(lastSeenTargets);
    const lastSeenAtOnOpen = lastSeenOnOpen.get(resolveServerProfileScopeIdForIdentifier(serverId))?.get(machineId) ?? machine?.activeAt ?? null;
    const [isServerSwitching, setIsServerSwitching] = React.useState(false);
    const [isHydratingMachine, setIsHydratingMachine] = React.useState(() => Boolean(machineId) && !machine);
    const needsExactRead = !machine || machine.offlineDaemonStateOmitted === true;

    React.useEffect(() => {
        if (!requestedServerId) return;
        if (areServerProfileIdentifiersEquivalent(getActiveServerId(), requestedServerId)) return;
        let cancelled = false;
        setIsServerSwitching(true);
        fireAndForget((async () => {
            try {
                const result = await setActiveServerAndSwitch({
                    serverId: requestedServerId,
                    scope: resolveRoutineServerSelectionScope(Platform.OS, isDesktopHost()),
                });
                if (!cancelled && result === 'blocked') setIsHydratingMachine(false);
            } finally {
                if (!cancelled) setIsServerSwitching(false);
            }
        })(), { tag: 'MachinePage.switchServer' });
        return () => {
            cancelled = true;
        };
    }, [requestedServerId]);

    React.useEffect(() => {
        if (!machineId || !needsExactRead || isServerSwitching) return;
        let requested = false;
        let cancelled = false;
        const hydrateWhenVisible = () => {
            if (requested || !visibility.get()) return;
            // Resolve the addressed row only after its Home is focused.
            if (requestedServerId && !areServerProfileIdentifiersEquivalent(getActiveServerId(), requestedServerId)) return;
            requested = true;
            setIsHydratingMachine(true);
            fireAndForget((async () => {
                try {
                    await sync.refreshMachines({ serverId, machineId });
                } finally {
                    if (!cancelled) setIsHydratingMachine(false);
                }
            })(), { tag: 'MachinePage.hydrateMachine' });
        };
        const unsubscribe = visibility.subscribe(hydrateWhenVisible);
        hydrateWhenVisible();
        return () => {
            cancelled = true;
            unsubscribe();
        };
    }, [isServerSwitching, machineId, needsExactRead, requestedServerId, serverId, visibility]);

    React.useEffect(() => {
        if (machine && isHydratingMachine) setIsHydratingMachine(false);
    }, [isHydratingMachine, machine]);

    const machineName = React.useMemo(() => {
        if (!machine) return t('machine.unknownMachine');
        // The same name the lists show, told apart when another machine shares it; a machine its Home
        // does not list (yet) is named on its own.
        return naming.listedName ?? resolveMachineDisplayNames([{ ...machine, managedName: naming.managedName }]).get(machine.id) ?? t('machine.unknownMachine');
    }, [language, machine, naming.listedName, naming.managedName]);
    const machineSentenceName = React.useMemo(() => getMachineSentenceName(machine && { ...machine, managedName: naming.managedName }, machineName),
        [language, machine, machineName, naming.managedName]);
    const namePending = machine ? isMachineDisplayNamePending({ ...machine, managedName: naming.managedName }) : isHydratingMachine;
    const switchReady = Boolean(machineId) && !isServerSwitching
        && (!requestedServerId || areServerProfileIdentifiersEquivalent(requestedServerId, activeServerId));

    return React.useMemo(() => ({
        machineId,
        requestedServerId,
        serverId,
        activeServerId,
        machine,
        lastSeenAtOnOpen,
        machineName,
        machineSentenceName,
        namePending,
        isServerSwitching,
        isHydratingMachine,
        switchReady,
        managedEnrolled: naming.managedEnrolled,
    }), [activeServerId, isHydratingMachine, isServerSwitching, machine, lastSeenAtOnOpen, machineId, machineName, machineSentenceName,
        namePending, naming.managedEnrolled, requestedServerId, serverId, switchReady]);
}
