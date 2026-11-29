import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

type CurrentManagedMachineInventoryReader = (
    scope: ServerAccountScope,
    homeId: string,
) => readonly ManagedMachineV1[] | undefined;

let currentReader: CurrentManagedMachineInventoryReader | null = null;

/**
 * Registered by `useManagedMachineInventory` when loaded so lightweight consumers
 * can passively consult an already-admitted current inventory without pulling the
 * front-door action executor graph into their module tree.
 */
export function registerCurrentManagedMachineInventoryReader(reader: CurrentManagedMachineInventoryReader): void {
    currentReader = reader;
}

export function readCurrentManagedMachineInventoryMachines(
    scope: ServerAccountScope,
    homeId: string,
): readonly ManagedMachineV1[] | undefined {
    return currentReader ? currentReader(scope, homeId) : undefined;
}
