import * as React from 'react';
import type { ManagedMachineReadSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';

import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { useServerScopedMachine } from '@/sync/domains/state/storage';
import type { FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { useManagedStartNowMs } from './useManagedMachineStart';
import {
    useManagedMachineInventory,
    type ManagedMachineInventoryEntry,
} from './useManagedMachineInventory';

const selectMachineConfirmedUnmanaged = (
    machine: Readonly<{ managedMachineRef?: unknown; managedInputRuntime?: unknown }> | null,
): boolean => machine?.managedMachineRef === null && !machine.managedInputRuntime;

export type ManagedEnrolledMachine = {
    serverId: string;
    inventory: ReturnType<typeof useManagedMachineInventory>;
    entry: ManagedMachineInventoryEntry | undefined;
    machine: ManagedMachineReadSnapshotV1 | undefined;
    executeAction: FrontDoorActionExecute;
    deny: () => void;
};

/**
 * The enrolled association, derived from the same admitted managed inventory, never a Machine-side
 * copy. A Machine page reads it once and gives it to both its header and its managed sections.
 */
export function useManagedEnrolledMachine(
    props: Readonly<{ enrolledMachineId: string | undefined; serverId: string; executeAction?: FrontDoorActionExecute }>,
): ManagedEnrolledMachine {
    const serverId = resolveServerProfileScopeIdForIdentifier(props.serverId) || props.serverId;
    const confirmedUnmanaged = useServerScopedMachine(serverId, props.enrolledMachineId ?? '', selectMachineConfirmedUnmanaged);
    const enrolledMachineId = confirmedUnmanaged ? undefined : props.enrolledMachineId;
    const serverIds = React.useMemo(() => serverId && enrolledMachineId ? [serverId] : [], [serverId, enrolledMachineId]);
    const inventory = useManagedMachineInventory(serverIds, undefined, props.executeAction, false, enrolledMachineId);
    const executeAction = inventory.executeAction;
    const entry = inventory.entries[serverId];
    const entryRef = React.useRef(entry);
    entryRef.current = entry;
    const [denial, setDenial] = React.useState<ManagedMachineInventoryEntry | null>(null);
    const found = enrolledMachineId ? inventory.machinesByEnrolledMachineIdByServerId[serverId]?.[enrolledMachineId] : undefined;
    const machine = !found || entry?.status === 'denied' || (denial && (entry?.status !== 'ready' || denial === entry)) ? undefined : found;
    // A start nobody answered stops reading as Starting on this page when its time is up.
    useManagedStartNowMs(machine);
    const deny = React.useCallback(() => setDenial(entryRef.current ?? null), []);
    return { serverId, inventory, entry, machine, executeAction, deny };
}
