import { subscribeMachineActivity } from '@/sync/domains/machines/machineActivity';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storage';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { subscribeMachineUpdates } from '@/sync/store/domains/machines';

/** Calls back when this Machine's row or its presence changes, also when another row takes its place. */
export function observeServerScopedMachine(serverId: string, machineId: string, changed: () => void): Readonly<{
    read: () => Machine | null;
    stop: () => void;
}> {
    const read = () => resolveServerScopedMachine(storage.getState(), serverId, machineId);
    let current: Machine | null = null;
    let stopActivity: (() => void) | undefined;
    const follow = () => {
        const next = read();
        if (next === current) return;
        stopActivity?.();
        current = next;
        stopActivity = next ? subscribeMachineActivity(next, changed) : undefined;
    };
    const stopUpdates = subscribeMachineUpdates((updatedServerId, ids) => {
        if (!areServerProfileIdentifiersEquivalent(updatedServerId, serverId) || !ids.includes(machineId)) return;
        follow();
        changed();
    });
    follow();
    return { read, stop: () => { stopUpdates(); stopActivity?.(); } };
}
