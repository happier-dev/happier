import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import type { Session } from '@/sync/domains/state/storageTypes';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';

export type ActiveSessionMachineState = Readonly<{
    activeSessionCountsByMachineId: ReadonlyMap<string, number>;
    activeSessionMachinesById: Readonly<Record<string, true | undefined>>;
}>;

export const EMPTY_ACTIVE_SESSION_MACHINES: ActiveSessionMachineState = {
    activeSessionCountsByMachineId: new Map(),
    activeSessionMachinesById: Object.freeze({}),
};

type SessionRecords = Readonly<Record<string, Session>>;
type PlacementState = ActiveSessionMachineState & Readonly<{ sessions: SessionRecords }>;

/** Publish hydrated Session placement once, against the final admitted state of each changed Session. */
export function reconcileActiveSessionMachines(
    previous: PlacementState,
    sessions: SessionRecords,
    changedSessionIds?: Iterable<string>,
): ActiveSessionMachineState {
    const { activeSessionCountsByMachineId, activeSessionMachinesById } = previous;
    const stable = { activeSessionCountsByMachineId, activeSessionMachinesById };
    if (sessions === previous.sessions) return stable;
    const ids = changedSessionIds ?? new Set([...Object.keys(previous.sessions), ...Object.keys(sessions)]);
    const changes = new Map<string, number>();
    for (const id of ids) {
        const before = previous.sessions[id];
        const after = sessions[id];
        if (before?.active === after?.active && before?.metadata === after?.metadata) continue;
        const oldMachine = before?.active ? resolveSessionMachineId(before.metadata) : null;
        const newMachine = after?.active ? resolveSessionMachineId(after.metadata) : null;
        if (oldMachine === newMachine) continue;
        if (oldMachine) changes.set(oldMachine, (changes.get(oldMachine) ?? 0) - 1);
        if (newMachine) changes.set(newMachine, (changes.get(newMachine) ?? 0) + 1);
    }

    let counts: Map<string, number> | undefined;
    let members: Record<string, true | undefined> | undefined;
    const changedMachineIds: string[] = [];
    for (const [machineId, change] of changes) {
        if (change === 0) continue;
        const before = activeSessionCountsByMachineId.get(machineId) ?? 0;
        const after = before + change;
        counts ??= new Map(activeSessionCountsByMachineId);
        if (after > 0) counts.set(machineId, after);
        else counts.delete(machineId);
        if ((before > 0) === (after > 0)) continue;
        if (!members) {
            members = { ...activeSessionMachinesById };
            Object.setPrototypeOf(members, null);
        }
        if (after > 0) members[machineId] = true;
        else delete members[machineId];
        changedMachineIds.push(machineId);
    }
    return {
        activeSessionCountsByMachineId: counts ?? activeSessionCountsByMachineId,
        activeSessionMachinesById: members
            ? markChangedStorageKeys(members, activeSessionMachinesById, changedMachineIds) : activeSessionMachinesById,
    };
}
