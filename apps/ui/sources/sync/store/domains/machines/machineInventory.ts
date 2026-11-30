import type { Machine } from '@/sync/domains/state/storageTypes';

/** Keyed and ordered views of the same admitted Home inventory. */
export function indexMachineInventory(machines: readonly Machine[] | null | undefined): Record<string, Machine> {
    const byId: Record<string, Machine> = {};
    for (const machine of machines ?? []) byId[machine.id] = machine;
    return byId;
}

export function mergeMachineInventory(
    current: Machine[] | null | undefined,
    currentById: Record<string, Machine>,
    incoming: Machine[],
    replace: boolean,
): Readonly<{ machines: Machine[]; byId: Record<string, Machine> }> {
    if (!replace && Array.isArray(current)) {
        if (incoming.length === 0) return { machines: current, byId: currentById };
        let anyNew = false;
        let anyChanged = false;
        for (const machine of incoming) {
            const existing = currentById[machine.id];
            if (existing === undefined) {
                anyNew = true;
                anyChanged = true;
            } else if (existing !== machine) {
                anyChanged = true;
            }
        }
        if (!anyChanged) return { machines: current, byId: currentById };
        if (!anyNew) {
            const byId: Record<string, Machine> = { ...currentById };
            for (const machine of incoming) byId[machine.id] = machine;
            const machines = current.map((machine) => byId[machine.id]!);
            return { machines, byId };
        }
    }
    const mergedById = new Map<string, Machine>();
    if (!replace) for (const machine of current ?? []) mergedById.set(machine.id, currentById[machine.id]);
    for (const machine of incoming) mergedById.set(machine.id, machine);
    const machines = Array.from(mergedById.values());
    if (Array.isArray(current) && current.length === machines.length
        && current.every((machine, index) => machine === machines[index])) {
        return { machines: current, byId: currentById };
    }
    return { machines, byId: indexMachineInventory(machines) };
}
