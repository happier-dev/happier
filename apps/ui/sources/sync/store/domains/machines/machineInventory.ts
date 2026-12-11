import type { Machine } from '@/sync/domains/state/storageTypes';
import { isMachineVisibleForSelection, isManagedControllerCandidate } from '@/sync/domains/machines/identity/filterVisibleMachines';

const EMPTY_CONTROLLER_IDS: ReadonlySet<string> = new Set();
const controllerIdsByInventory = new WeakMap<readonly Machine[], ReadonlySet<string>>();
const isControllerInInventory = (machine: Machine) => isMachineVisibleForSelection(machine) && isManagedControllerCandidate(machine);

function indexControllerIds(machines: readonly Machine[]): ReadonlySet<string> {
    const ids = new Set<string>();
    for (const machine of machines) if (isControllerInInventory(machine)) ids.add(machine.id);
    return ids.size === 0 ? EMPTY_CONTROLLER_IDS : ids;
}

/** Membership for launch consumers, advanced with the inventory's admitted row changes. */
export function readManagedControllerCandidateIds(machines: readonly Machine[] | null): ReadonlySet<string> {
    if (!machines) return EMPTY_CONTROLLER_IDS;
    let ids = controllerIdsByInventory.get(machines);
    if (!ids) { ids = indexControllerIds(machines); controllerIdsByInventory.set(machines, ids); }
    return ids;
}

function carryControllerIds(current: Machine[] | null | undefined, next: Machine[], incoming: readonly Machine[], replace: boolean) {
    const previous = current && controllerIdsByInventory.get(current);
    if (!previous) return;
    if (replace) {
        const ids = indexControllerIds(next);
        controllerIdsByInventory.set(next, ids.size === previous.size && [...ids].every(id => previous.has(id)) ? previous : ids);
        return;
    }
    let updated: Set<string> | undefined;
    for (const machine of incoming) {
        const included = isControllerInInventory(machine);
        if (included === (updated ?? previous).has(machine.id)) continue;
        updated ??= new Set(previous);
        if (included) updated.add(machine.id);
        else updated.delete(machine.id);
    }
    controllerIdsByInventory.set(next, updated ?? previous);
}

/** Keyed and ordered views of the same admitted Home inventory. */
export function indexMachineInventory(machines: readonly Machine[] | null | undefined): Record<string, Machine> {
    const byId: Record<string, Machine> = {};
    for (const machine of machines ?? []) byId[machine.id] = machine;
    return byId;
}

/** One walk of a replaced list: its keyed rows, and whether it keeps the previous list's rows in the same order. */
export function indexMachineInventoryAgainst(
    machines: readonly Machine[],
    previous: readonly Machine[] | null | undefined,
): Readonly<{ byId: Record<string, Machine>; sameMembership: boolean }> {
    const byId: Record<string, Machine> = {};
    let sameMembership = previous?.length === machines.length;
    for (let index = 0; index < machines.length; index++) {
        const machine = machines[index]!;
        byId[machine.id] = machine;
        if (sameMembership && previous![index]!.id !== machine.id) sameMembership = false;
    }
    return { byId, sameMembership };
}

export function mergeMachineInventory(
    current: Machine[] | null | undefined,
    currentById: Record<string, Machine>,
    incoming: Machine[],
    replace: boolean,
): Readonly<{ machines: Machine[]; byId: Record<string, Machine>; sameMembership?: true }> {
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
            carryControllerIds(current, machines, incoming, false);
            return { machines, byId, sameMembership: true };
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
    carryControllerIds(current, machines, incoming, replace);
    return { machines, byId: indexMachineInventory(machines) };
}
