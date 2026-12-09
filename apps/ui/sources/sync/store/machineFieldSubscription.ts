import { getActiveServerSnapshot, subscribeActiveServer } from '@/sync/domains/server/serverRuntime';
import { areServerProfileIdentifiersEquivalent, captureServerProfileScopeResolver, subscribeServerProfiles } from '@/sync/domains/server/serverProfiles';
import { serverScopedMachineSubscription, subscribeServerScopedMachineTargets } from '@/sync/domains/machines/resolveServerScopedMachine';
import { resolveServerScopedMachineInventoryKeys } from '@/sync/domains/machines/resolveServerScopedMachines';
import { subscribeStoragePaths } from '@/sync/domains/state/storageSubscriptions';
import type { ScopedStorage } from '@/sync/domains/state/scopedStorage';
import { hasSameMachineDisplayNameSource } from '@/utils/sessions/machineDisplayNames';
import { readMachineInventoryReplacement } from './domains/machines';

export type ServerScopedMachineRecordTarget = Readonly<{ serverId?: string | null; machineId: string }>;

/** Record readers skip unrelated indexed replacements before resolving rows. Structural inputs still wake them. */
export function subscribeServerScopedMachineRecords(
    store: Pick<ScopedStorage, 'subscribe'> & Partial<Pick<ScopedStorage, 'getState'>>,
    targets: readonly ServerScopedMachineRecordTarget[],
    listener: () => void,
    observeInventoryNames = false,
): () => void {
    const records = targets.filter(target => target.machineId.trim());
    if (records.length === 0) return () => {};

    if (!observeInventoryNames && typeof store.getState === 'function') {
        return subscribeServerScopedMachineTargets(
            store.getState,
            records,
            listener,
            { includeProfileScope: true },
        );
    }

    let activeHome: string;
    let resolveScopeId: ReturnType<typeof captureServerProfileScopeResolver>;
    let idsByHome: Map<string, Set<string>>;
    const bindTargets = () => {
        resolveScopeId = captureServerProfileScopeResolver();
        activeHome = resolveScopeId(getActiveServerSnapshot().serverId);
        idsByHome = new Map();
        for (const target of records) {
            const home = resolveScopeId(target.serverId) || activeHome;
            let ids = idsByHome.get(home);
            if (!ids) idsByHome.set(home, ids = new Set());
            ids.add(target.machineId.trim());
        }
    };
    bindTargets();
    const stopStore = store.subscribe((state, previous) => {
        const replacement = readMachineInventoryReplacement(state.machineRecordsByServerId, previous.machineRecordsByServerId);
        if (replacement && state.machineListStatusByServerId === previous.machineListStatusByServerId
            && state.profileScope === previous.profileScope) {
            const ids = idsByHome.get(resolveScopeId(replacement.serverId));
            if (!ids || !replacement.rows.some(({ previous, current }) => ids.has(current.id)
                || (observeInventoryNames && !hasSameMachineDisplayNameSource(previous, current)))) {
                const activeIds = idsByHome.get(activeHome);
                // A census can also change the active fallback outside the replaced scoped records.
                if (!activeIds || state.machines === previous.machines) return;
                for (const id of activeIds) {
                    if (state.machines[id] === previous.machines[id]) continue;
                    listener();
                    return;
                }
                return;
            }
        }
        listener();
    }, { ...serverScopedMachineSubscription(records.map(record => record.machineId)), profileScope: true });
    const rebind = () => { bindTargets(); listener(); };
    const stopHome = subscribeActiveServer(rebind);
    const stopProfiles = subscribeServerProfiles(rebind);
    return () => { stopStore(); stopHome(); stopProfiles(); };
}

/** Subscribe to admitted field identity and the existing Machine availability inputs. */
export function subscribeMachineField(
    store: Pick<ScopedStorage, 'getState'>,
    target: Readonly<{ machineId: string; serverId: string | null; section: string; field: PropertyKey }>,
    listener: () => void,
): () => void {
    return subscribeMachineFields(store, {
        machineIds: [target.machineId], serverId: target.serverId,
        fields: [{ section: target.section, field: target.field }],
    }, listener);
}

/** Several admitted fields share one notification, Home binding and availability subscription. */
export function subscribeMachineFields(
    store: Pick<ScopedStorage, 'getState'>,
    target: Readonly<{ machineIds: readonly string[]; serverId: string | null;
        fields: readonly Readonly<{ section: string; field: PropertyKey }>[] }>,
    listener: () => void,
): () => void {
    const bind = () => {
        const state = store.getState();
        const activeServerId = getActiveServerSnapshot().serverId;
        const keys = target.serverId ? resolveServerScopedMachineInventoryKeys({
            serverId: target.serverId, machineListByServerId: state.machineListByServerId,
        }) : [];
        const records = target.machineIds.flatMap(machineId => {
            const paths: PropertyKey[][] = keys.map(key => ['state', 'machineRecordsByServerId', key, machineId]);
            if (!target.serverId || areServerProfileIdentifiersEquivalent(target.serverId, activeServerId)) {
                paths.push(['state', 'machines', machineId]);
            }
            return paths;
        });
        const paths = records.flatMap(record => [
            ...target.fields.map(({ section, field }) => [...record, section, field]),
            [...record, 'revokedAt'],
            [...record, 'availability', 'kind'],
            [...record, 'access', 'accessState'],
        ]);
        paths.push(['state', 'profileScope']);
        for (const key of keys) paths.push(['state', 'machineListStatusByServerId', key]);
        return subscribeStoragePaths(paths, event => { if (event.kind === 'state') listener(); });
    };
    let stop = bind();
    const rebind = () => { stop(); stop = bind(); listener(); };
    const stopHome = target.serverId ? subscribeActiveServer(rebind) : () => {};
    const stopProfiles = target.serverId ? subscribeServerProfiles(rebind) : () => {};
    return () => { stop(); stopHome(); stopProfiles(); };
}
