import { getActiveServerSnapshot, subscribeActiveServer } from '@/sync/domains/server/serverRuntime';
import {
    areServerProfileIdentifiersEquivalent,
    captureServerProfileScopeResolver,
    getServerProfileById,
    getServerProfileLegacyServerIds,
    subscribeServerProfiles,
} from '@/sync/domains/server/serverProfiles';
import { readMachineInventoryRowReadiness, resolveExactServerScopedMachine, resolveServerScopedMachineInventoryKeys } from '@/sync/domains/machines/resolveServerScopedMachines';
import { subscribeStoragePaths, type StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import type { Machine } from '@/sync/domains/state/storageTypes';

type ServerScopedMachineState = Readonly<{
    machines: Readonly<Record<string, Machine | undefined>>;
    machineListByServerId?: Readonly<Record<string, readonly Machine[] | null | undefined>>;
    machineRecordsByServerId?: Readonly<Record<string, Readonly<Record<string, Machine | undefined>> | undefined>>;
    machineListStatusByServerId?: Readonly<Record<string, 'idle' | 'loading' | 'signedOut' | 'error' | undefined>>;
}>;

export type ServerScopedMachineTarget = Readonly<{ serverId?: string | null; machineId: string }>;

/** Subscribe to the exact active rows and the scoped inventory inputs used by the resolver. */
export function serverScopedMachineSubscription(machineIds: readonly string[]): StorageSubscriptionScope {
    return { machines: machineIds.map(id => id.trim()), machineListByServerId: true,
        machineRecordsByServerId: true, machineListStatusByServerId: true };
}

function collectCandidateServerKeysForTarget(
    state: ServerScopedMachineState,
    serverId: string,
    resolveScopeId: ReturnType<typeof captureServerProfileScopeResolver>,
): readonly string[] {
    const keys = new Set<string>();
    if (!serverId) return [];
    keys.add(serverId);
    const canonical = resolveScopeId(serverId);
    if (canonical) keys.add(canonical);
    const profile = getServerProfileById(serverId) ?? (canonical ? getServerProfileById(canonical) : null);
    if (profile) {
        if (profile.id) keys.add(profile.id);
        if (profile.serverIdentityId) keys.add(profile.serverIdentityId);
        for (const legacyId of getServerProfileLegacyServerIds(profile.id)) {
            if (legacyId) keys.add(legacyId);
        }
    }
    for (const existingKey of resolveServerScopedMachineInventoryKeys({
        serverId,
        machineListByServerId: state.machineListByServerId ?? {},
    }, resolveScopeId)) {
        if (existingKey) keys.add(existingKey);
    }
    return [...keys];
}

/**
 * Key-scoped subscription for exact `(serverId, machineId)` rows. Routes through the storage path
 * trie (`machineRecordsByServerId[home][machineId]` + `machines[machineId]`) so updating one
 * machine in a multi-machine fleet wakes only subscribers of that machine (`O(1)` vs `O(M)`).
 */
export function subscribeServerScopedMachineTargets(
    getState: () => ServerScopedMachineState,
    targets: readonly ServerScopedMachineTarget[],
    listener: () => void,
    options?: Readonly<{ includeProfileScope?: boolean }>,
): () => void {
    const normalizedTargets = targets
        .map((target) => ({
            serverId: typeof target.serverId === 'string' ? target.serverId.trim() : '',
            machineId: typeof target.machineId === 'string' ? target.machineId.trim() : '',
        }))
        .filter((target) => target.machineId.length > 0);
    if (normalizedTargets.length === 0) return () => {};

    const bind = () => {
        const state = getState();
        const activeServerId = getActiveServerSnapshot().serverId;
        const resolveScopeId = captureServerProfileScopeResolver();
        const paths: PropertyKey[][] = [];
        const seen = new Set<string>();
        const addPath = (path: PropertyKey[]) => {
            const key = path.join('\0');
            if (seen.has(key)) return;
            seen.add(key);
            paths.push(path);
        };
        for (const target of normalizedTargets) {
            const effectiveServerId = target.serverId || activeServerId;
            const serverKeys = collectCandidateServerKeysForTarget(state, effectiveServerId, resolveScopeId);
            for (const serverKey of serverKeys) {
                addPath(['state', 'machineRecordsByServerId', serverKey, target.machineId]);
                addPath(['state', 'machineListStatusByServerId', serverKey]);
            }
            if (!target.serverId
                || (activeServerId.length > 0 && areServerProfileIdentifiersEquivalent(effectiveServerId, activeServerId, resolveScopeId))) {
                addPath(['state', 'machines', target.machineId]);
            }
        }
        if (options?.includeProfileScope) {
            addPath(['state', 'profileScope']);
        }
        return subscribeStoragePaths(paths, (event) => {
            if (event.kind === 'state') listener();
        });
    };

    let stop = bind();
    const rebind = () => {
        stop();
        stop = bind();
        listener();
    };
    const stopHome = subscribeActiveServer(rebind);
    const stopProfiles = subscribeServerProfiles(rebind);
    return () => {
        stop();
        stopHome();
        stopProfiles();
    };
}

/** Subscribe only when one selected Machine crosses from unavailable content to readable content. */
export function subscribeServerScopedMachineReadableTransitions(
    getState: () => ServerScopedMachineState,
    targets: readonly ServerScopedMachineTarget[],
    listener: () => void,
    options?: Readonly<{ includeProfileScope?: boolean }>,
): () => void {
    const readReadable = () => targets.map(target => {
        const machine = resolveServerScopedMachine(getState(), target.serverId, target.machineId);
        return machine !== null && readMachineInventoryRowReadiness(machine) === 'available';
    });
    let previous = readReadable();
    const onChanged = () => {
        const next = readReadable();
        const becameReadable = next.some((readable, index) => readable && !previous[index]);
        previous = next;
        if (becameReadable) listener();
    };
    const stop = subscribeServerScopedMachineTargets(getState, targets, onChanged, options);
    return () => {
        stop();
    };
}

export function resolveServerScopedMachine(
    state: ServerScopedMachineState,
    serverId: string | null | undefined,
    machineId: string,
): Machine | null {
    const normalizedMachineId = typeof machineId === 'string' ? machineId.trim() : '';
    if (!normalizedMachineId) return null;

    const activeServerId = getActiveServerSnapshot().serverId;
    const normalizedServerId = (typeof serverId === 'string' ? serverId.trim() : '') || activeServerId;
    if (normalizedServerId.length > 0) {
        let activeMachines: Machine[] | undefined;
        return resolveExactServerScopedMachine({
            serverId: normalizedServerId,
            machineId: normalizedMachineId,
            activeServerId,
            // Settled scoped inventories are authoritative. Only project the active map if
            // the canonical inventory resolver actually needs its loading-state fallback.
            get activeMachines() {
                return activeMachines ??= Object.values(state.machines).filter((machine): machine is Machine => Boolean(machine));
            },
            machineListByServerId: state.machineListByServerId ?? {},
            machineRecordsByServerId: state.machineRecordsByServerId,
            activeMachineRecords: state.machines,
            machineListStatusByServerId: state.machineListStatusByServerId,
        });
    }

    return state.machines[normalizedMachineId] ?? null;
}
