import { readMachinePresenceRevision, subscribeMachinePresenceRevision } from '@/sync/domains/machines/machineActivity';
import { readMachineRequestReachabilityRevision, subscribeMachineRequestReachability } from '@/sync/domains/machines/reachability/machineReachability';
import type { SessionMachineReachability } from '@/sync/domains/machines/reachability/resolveSessionMachineReachability';
import { hasPendingRequestMachineReachability, readPendingRequestMachineReachability } from '@/sync/domains/session/pending/readPendingRequestMachineReachability';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import type { StorageState } from '@/sync/store/types';
import type { ActivityAttentionSource } from './activityAttentionSourceTypes';
import { createActivitySourceAddressTable } from './activitySourceSessionAddresses';
import { collectSourceSessions, type ActivitySourceSessionEntry } from './buildActivityOverviewFromSource';

export type ActivityRequestMachineReachability = readonly [
    ReadonlyMap<string, SessionMachineReachability>,
    ReadonlyMap<string, SessionMachineReachability>,
];

export function readActivityRequestMachineInputs(state: StorageState) {
    return [state.machines, state.machineListByServerId, state.machineRecordsByServerId, state.machineListStatusByServerId,
        state.profileScope, readMachinePresenceRevision(), readMachineRequestReachabilityRevision()] as const;
}

export function areActivityRequestMachineInputsEqual(
    left: ReturnType<typeof readActivityRequestMachineInputs>,
    right: ReturnType<typeof readActivityRequestMachineInputs>,
): boolean {
    return left.every((value, index) => value === right[index]);
}

export function subscribeActivityRequestMachineReachability(listener: () => void): () => void {
    const stopPresence = subscribeMachinePresenceRevision(listener);
    const stopRequests = subscribeMachineRequestReachability(listener);
    return () => { stopPresence(); stopRequests(); };
}

function createRequestTable(preferList: boolean) {
    return createActivitySourceAddressTable<ActivitySourceSessionEntry>({
        includeWarmSourceWhenNotReady: true,
        classify(source, addresses) {
            const entries = new Map<string, ActivitySourceSessionEntry>();
            for (const entry of collectSourceSessions(source, true, preferList, addresses)) {
                if (hasPendingRequestMachineReachability(entry.session)) entries.set(sessionAddressKey(entry.address), entry);
            }
            return entries;
        },
        isSame: (left, right) => left.session === right.session,
    });
}

/** Machine writes visit just the inactive requests named by the Home. The source publishes only changed results. */
export function createActivityRequestMachineReachabilitySelector() {
    let tables: readonly [ReturnType<typeof createRequestTable>, ReturnType<typeof createRequestTable>] | undefined;
    let previousScopes: ActivityAttentionSource['audienceScopes'];
    let previousInputs: ReturnType<typeof readActivityRequestMachineInputs> | undefined;
    let published: ActivityRequestMachineReachability | undefined;
    return (source: ActivityAttentionSource, state: StorageState, nowMs = Date.now()): ActivityRequestMachineReachability | undefined => {
        const inputs = readActivityRequestMachineInputs(state);
        const machinesChanged = !previousInputs || !areActivityRequestMachineInputsEqual(previousInputs, inputs);
        const scopesChanged = previousScopes !== source.audienceScopes;
        previousScopes = source.audienceScopes;
        if (machinesChanged) {
            previousInputs = inputs;
            const [machines, lists, records] = inputs;
            if ([machines, lists, records].some(collection => collection && Object.keys(collection).length !== 0)) {
                tables ??= [createRequestTable(false), createRequestTable(true)];
            } else {
                tables = undefined;
                published = undefined;
            }
        }
        const currentTables = tables;
        if (!currentTables) return undefined;
        const read = (index: 0 | 1) => {
            const table = currentTables[index];
            const changed = table.update(source, state);
            const previous = published?.[index];
            if (previous && !changed && !machinesChanged && !scopesChanged) return previous;
            const next = new Map<string, SessionMachineReachability>();
            for (const [key, { address, session }] of table.entries()) {
                const scope = source.audienceScopes?.get(address.serverId)
                    ?? (state.profileScope?.serverId === address.serverId ? state.profileScope : null);
                const reachability = readPendingRequestMachineReachability(state, session, address.serverId, scope, nowMs);
                if (reachability && reachability !== 'unknown') next.set(key, reachability);
            }
            if (previous?.size === next.size && [...next].every(([key, value]) => previous.get(key) === value)) return previous;
            return next;
        };
        const detail = read(0);
        const list = read(1);
        if (detail.size === 0 && list.size === 0) published = undefined;
        else if (detail !== published?.[0] || list !== published?.[1]) published = [detail, list];
        return published;
    };
}
