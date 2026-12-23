import { hasSameMachineDisplayNameSource } from '@/utils/sessions/machineDisplayNames';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { linkMachineActivity } from '@/sync/domains/machines/machineActivity';
import { isMachineVisibleForLaunchSelection, selectVisibleMachineInventory } from '@/sync/domains/machines/identity/filterVisibleMachines';
import { resolveServerScopedMachineInventoryKeys } from '@/sync/domains/machines/resolveServerScopedMachines';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { areMachineFactsEqual, areMachineLaunchInputsEqual } from './domains/areStoredMachinesEqual';
import { readMachineInventoryListReplacement } from './domains/machines';
import { compareVisibleMachineOrder, resolveMachinesForActiveServerFromState, resolveVisibleMachinesForActiveServerFromState } from './domains/machines/resolveMachinesForActiveServerFromState';
import type { StorageState } from './types';

export type MachineInventoryPresentationPurpose = 'facts' | 'launch' | 'name' | 'fleet';
type Lists = Record<string, Machine[] | null>;
type ProjectedInventory = Readonly<{
    input: readonly Machine[];
    value: Machine[];
    indexById: ReadonlyMap<string, number>;
}>;
const areExactMachineFactsEqual = (previous: Machine, next: Machine): boolean => areMachineFactsEqual(previous, next, false);

/** Fleet rows use names, presence and a mark. Cards and meters observe their own exact content. */
function areFleetPresentationFactsEqual(previous: Machine, next: Machine): boolean {
    return hasSameMachineDisplayNameSource(previous, next)
        && isMachineVisibleForLaunchSelection(previous) === isMachineVisibleForLaunchSelection(next)
        && previous.presenceProtocolVersion === next.presenceProtocolVersion
        && previous.managedInputRuntime?.state === next.managedInputRuntime?.state
        && previous.availability?.kind === next.availability?.kind
        && Boolean(previous.metadata) === Boolean(next.metadata)
        && previous.metadata?.platform === next.metadata?.platform;
}

function retainPresentationRow(previous: Machine | null | undefined, next: Machine, equal: (previous: Machine, next: Machine) => boolean): Machine {
    if (!previous || previous.id !== next.id || !equal(previous, next)) return next;
    if (previous !== next) linkMachineActivity(next, previous);
    return previous;
}

function createProjection(equal: (previous: Machine, next: Machine) => boolean) {
    const rows = new WeakMap<Machine, Machine>();
    const lists = new WeakMap<readonly Machine[], ProjectedInventory>();
    const homes = new Map<string, ProjectedInventory | null>();
    let all: { input: Lists; value: Lists } | undefined;
    let active: ProjectedInventory | undefined;

    const projectRow = (machine: Machine, previous: Machine | undefined) => {
        const cached = rows.get(machine);
        if (cached) return cached;
        const value = retainPresentationRow(previous, machine, equal);
        rows.set(machine, value);
        return value;
    };
    const replace = (input: readonly Machine[], previous: ProjectedInventory | null | undefined, keepOrder = false): ProjectedInventory | undefined => {
        if (!previous) return undefined;
        if (input === previous.input) return previous;
        const receipt = readMachineInventoryListReplacement(input, previous.input);
        if (!receipt || (keepOrder && receipt.rows.some(({ previous, current }) => compareVisibleMachineOrder(previous, current) !== 0))) return undefined;
        let value = previous.value;
        for (const { current } of receipt.rows) {
            const index = previous.indexById.get(current.id);
            if (index === undefined) continue;
            const row = projectRow(current, previous.value[index]);
            if (row === previous.value[index]) continue;
            if (value === previous.value) value = value.slice();
            value[index] = row;
        }
        return { input, value, indexById: previous.indexById };
    };
    const project = (input: readonly Machine[], visible: readonly Machine[], previous?: ProjectedInventory | null): ProjectedInventory => {
        const indexById = new Map<string, number>();
        const next = visible.map((machine, index) => {
            indexById.set(machine.id, index);
            return projectRow(machine, previous?.value[index]);
        });
        const held = previous?.value;
        const value = held && held.length === next.length && next.every((machine, index) => machine === held[index])
            ? held : visible === input && next.every((machine, index) => machine === input[index]) ? input as Machine[] : next;
        return { input, value, indexById };
    };
    const home = (key: string, input: readonly Machine[] | null): Machine[] | null => {
        const previous = homes.get(key);
        const next = input ? lists.get(input) ?? replace(input, previous) ?? project(input, selectVisibleMachineInventory(input), previous) : null;
        if (input && next) lists.set(input, next);
        homes.set(key, next);
        return next?.value ?? null;
    };
    return {
        home,
        all(input: Lists): Lists {
            if (all?.input === input) return all.value;
            const entries = Object.entries(input).map(([key, machines]) => [key, home(key, machines)] as const);
            const previous = all?.value;
            const value = previous && entries.length === Object.keys(previous).length
                && entries.every(([key, machines]) => Object.hasOwn(previous, key) && previous[key] === machines)
                ? previous : Object.fromEntries(entries);
            for (const key of homes.keys()) if (!Object.hasOwn(input, key)) homes.delete(key);
            all = { input, value };
            return value;
        },
        active(state: StorageState): Machine[] {
            const input = resolveMachinesForActiveServerFromState(state);
            active = replace(input, active, true) ?? project(input, resolveVisibleMachinesForActiveServerFromState(state), active);
            return active.value;
        },
    };
}

function createProjections() {
    return {
        facts: createProjection(areMachineFactsEqual),
        launch: createProjection(areMachineLaunchInputsEqual),
        name: createProjection(hasSameMachineDisplayNameSource),
        fleet: createProjection(areFleetPresentationFactsEqual),
    };
}

function createOwner() {
    let serverId: string | undefined;
    let accountId: string | undefined;
    let projections = createProjections();
    const projection = (state: StorageState, purpose: MachineInventoryPresentationPurpose) => {
        const scope = state.profileScope;
        if (serverId !== scope?.serverId || accountId !== scope?.accountId) {
            serverId = scope?.serverId;
            accountId = scope?.accountId;
            projections = createProjections();
        }
        return projections[purpose];
    };
    return {
        createFactsSelection(serverId: string | null | undefined, machineId: string) {
            let lastProjection: ReturnType<typeof createProjection> | undefined;
            let input: Machine | null = null;
            let value: Machine | null = null;
            return (state: StorageState) => {
                const currentProjection = projection(state, 'facts');
                if (lastProjection !== currentProjection) {
                    lastProjection = currentProjection;
                    input = value = null;
                }
                const next = resolveServerScopedMachine(state, serverId, machineId);
                if (next !== input) {
                    input = next;
                    value = next ? retainPresentationRow(value, next, areExactMachineFactsEqual) : null;
                }
                return value;
            };
        },
        lists(state: StorageState, purpose: MachineInventoryPresentationPurpose): Lists {
            return projection(state, purpose).all(state.machineListByServerId);
        },
        home(state: StorageState, serverId: string, purpose: MachineInventoryPresentationPurpose): Machine[] | null {
            const selected = projection(state, purpose);
            const inventory = state.machineListByServerId;
            for (const key of resolveServerScopedMachineInventoryKeys({ serverId, machineListByServerId: inventory })) {
                const machines = inventory[key];
                if (machines) return selected.home(key, machines);
            }
            return null;
        },
        active(state: StorageState, purpose: MachineInventoryPresentationPurpose): Machine[] {
            const selected = projection(state, purpose);
            return selected.active(state);
        },
        scopedNames(state: StorageState, serverIds: readonly string[]): Record<string, Machine[] | null> {
            const selected = projection(state, 'name');
            return Object.fromEntries(serverIds.map(serverId => [serverId,
                selected.home(serverId, resolveMachinesForActiveServerFromState(state, { serverId })),
            ] as const));
        },
    };
}

const owners = new WeakMap<object, ReturnType<typeof createOwner>>();

/** One per-store presentation owner; consumers only hold its snapshots while hidden. Raw inventory remains live. */
export function machineInventoryPresentation(store: object): ReturnType<typeof createOwner> {
    let owner = owners.get(store);
    if (!owner) { owner = createOwner(); owners.set(store, owner); }
    return owner;
}
