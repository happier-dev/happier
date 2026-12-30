import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { MachinePoolViewV1 } from '@happier-dev/protocol/machines/pools/v1';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';
import type { StoreGet, StoreSet } from './_shared';

/**
 * The server's stable creation order (`createdAt`, then ID) is canonical for this version, so every
 * store path keeps incoming order, updates an existing row in place and appends a new one. Rows must
 * not move under the user as a side effect of a refresh or a rename.
 */
export type MachinePoolListStatus = 'idle' | 'loading' | 'signedOut' | 'error';
export type MachinePoolMutationScope = Readonly<{ sourceServerId: string; sourceAccountId: string }>;
export type MachinePoolReplaceScope = MachinePoolMutationScope & Readonly<{
    /** The exact list observed before this refresh started, for three-way stale-response merging. */
    baseline?: readonly MachinePoolViewV1[];
    /** Support observed on this Home's definition list. */
    loadLimitsSupported?: boolean;
}>;
export type MachinePoolsDomain = {
    machinePoolListByServerId: Record<string, MachinePoolViewV1[] | null>;
    machinePoolListStatusByServerId: Record<string, MachinePoolListStatus>;
    /** Account identity that owns each in-memory Home projection. Never render rows across a change. */
    machinePoolAccountIdByServerId: Record<string, string>;
    machinePoolLoadLimitsSupportedByServerId: Partial<Record<string, boolean>>;
    beginMachinePoolAccountScope: (serverId: string, accountId: string) => void;
    replaceMachinePools: (pools: readonly MachinePoolViewV1[], scope: MachinePoolReplaceScope) => void;
    patchMachinePool: (pool: MachinePoolViewV1, scope: MachinePoolMutationScope) => void;
    removeMachinePool: (poolId: string, scope: MachinePoolMutationScope) => void;
    setMachinePoolListStatus: (serverId: string, status: MachinePoolListStatus) => void;
    clearMachinePoolsForServer: (serverId: string) => void;
};
const normalizeServerId = (value: string) => value.trim();
const normalizeAccountId = (value: string) => value.trim();
const samePoolView = (a: MachinePoolViewV1, b: MachinePoolViewV1) => (
    a.pool.id === b.pool.id
    && a.pool.revision === b.pool.revision
    && a.pool.name === b.pool.name
    && a.pool.description === b.pool.description
    && a.pool.maximumCpuBusyPercent === b.pool.maximumCpuBusyPercent
    && a.pool.minimumFreeMemoryPercent === b.pool.minimumFreeMemoryPercent
    && sameStrictJsonValue(a.pool.members, b.pool.members)
    && a.availability.state === b.availability.state
    && (a.availability.state !== 'known' || (
        b.availability.state === 'known'
        && a.availability.connectedCount === b.availability.connectedCount
        && a.availability.enabledCount === b.availability.enabledCount
    ))
);

export function createMachinePoolsDomain<S extends MachinePoolsDomain>({ set }: { set: StoreSet<S>; get: StoreGet<S> }): MachinePoolsDomain {
    return {
        machinePoolListByServerId: {}, machinePoolListStatusByServerId: {}, machinePoolAccountIdByServerId: {},
        machinePoolLoadLimitsSupportedByServerId: {},
        beginMachinePoolAccountScope: (serverIdRaw, accountIdRaw) => set((state) => {
            const serverId = normalizeServerId(serverIdRaw);
            const accountId = normalizeAccountId(accountIdRaw);
            if (!serverId || !accountId) return state;
            const currentAccountId = state.machinePoolAccountIdByServerId[serverId];
            if (currentAccountId === accountId) return state;
            const nextAccounts = markChangedStorageKeys(
                { ...state.machinePoolAccountIdByServerId, [serverId]: accountId },
                state.machinePoolAccountIdByServerId,
                [serverId],
            );
            const hasUnscopedProjection = serverId in state.machinePoolListByServerId
                || serverId in state.machinePoolListStatusByServerId
                || serverId in state.machinePoolLoadLimitsSupportedByServerId;
            if (!currentAccountId && !hasUnscopedProjection) {
                return { machinePoolAccountIdByServerId: nextAccounts } as Partial<S>;
            }
            const nextPools = { ...state.machinePoolListByServerId };
            const nextStatuses = { ...state.machinePoolListStatusByServerId };
            delete nextPools[serverId];
            delete nextStatuses[serverId];
            const nextSupport = { ...state.machinePoolLoadLimitsSupportedByServerId };
            delete nextSupport[serverId];
            return {
                machinePoolListByServerId: markChangedStorageKeys(nextPools, state.machinePoolListByServerId, [serverId]),
                machinePoolListStatusByServerId: markChangedStorageKeys(nextStatuses, state.machinePoolListStatusByServerId, [serverId]),
                machinePoolLoadLimitsSupportedByServerId: markChangedStorageKeys(
                    nextSupport, state.machinePoolLoadLimitsSupportedByServerId, [serverId],
                ),
                machinePoolAccountIdByServerId: nextAccounts,
            } as Partial<S>;
        }),
        replaceMachinePools: (incoming, scope) => set((state) => {
            const serverId = normalizeServerId(scope.sourceServerId);
            const accountId = normalizeAccountId(scope.sourceAccountId);
            if (!serverId || !accountId || state.machinePoolAccountIdByServerId[serverId] !== accountId) return state;
            const current = state.machinePoolListByServerId[serverId];
            let next = incoming.slice();
            if (scope.baseline && current) {
                const baselineById = new Map(scope.baseline.map((item) => [item.pool.id, item]));
                const currentById = new Map(current.map((item) => [item.pool.id, item]));
                const incomingIds = new Set(incoming.map((item) => item.pool.id));
                next = incoming.flatMap((item) => {
                    const baseline = baselineById.get(item.pool.id);
                    const local = currentById.get(item.pool.id);
                    if (baseline && !local) return [];
                    if (baseline && local && local.pool.revision > baseline.pool.revision && item.pool.revision < local.pool.revision) return [local];
                    return [item];
                });
                for (const local of current) {
                    if (incomingIds.has(local.pool.id)) continue;
                    const baseline = baselineById.get(local.pool.id);
                    if (!baseline || local.pool.revision > baseline.pool.revision) next.push(local);
                }
            }
            if (current) {
                const currentById = new Map(current.map((item) => [item.pool.id, item]));
                next = next.map((item) => {
                    const previous = currentById.get(item.pool.id);
                    return previous && samePoolView(previous, item) ? previous : item;
                });
            }
            const stable = Array.isArray(current) && current.length === next.length && current.every((item, index) => item === next[index]);
            const machinePoolListByServerId = stable
                ? state.machinePoolListByServerId
                : markChangedStorageKeys(
                    { ...state.machinePoolListByServerId, [serverId]: next },
                    state.machinePoolListByServerId,
                    [serverId],
                );
            const machinePoolListStatusByServerId = state.machinePoolListStatusByServerId[serverId] === 'idle'
                ? state.machinePoolListStatusByServerId
                : markChangedStorageKeys(
                    { ...state.machinePoolListStatusByServerId, [serverId]: 'idle' as const },
                    state.machinePoolListStatusByServerId,
                    [serverId],
                );
            const support = scope.loadLimitsSupported;
            const machinePoolLoadLimitsSupportedByServerId = support === undefined
                || support === state.machinePoolLoadLimitsSupportedByServerId[serverId]
                ? state.machinePoolLoadLimitsSupportedByServerId
                : markChangedStorageKeys(
                    { ...state.machinePoolLoadLimitsSupportedByServerId, [serverId]: support },
                    state.machinePoolLoadLimitsSupportedByServerId, [serverId],
                );
            if (machinePoolListByServerId === state.machinePoolListByServerId
                && machinePoolListStatusByServerId === state.machinePoolListStatusByServerId
                && machinePoolLoadLimitsSupportedByServerId === state.machinePoolLoadLimitsSupportedByServerId) return state;
            return { machinePoolListByServerId, machinePoolListStatusByServerId, machinePoolLoadLimitsSupportedByServerId } as Partial<S>;
        }),
        patchMachinePool: (incoming, scope) => set((state) => {
            const serverId = normalizeServerId(scope.sourceServerId);
            const accountId = normalizeAccountId(scope.sourceAccountId);
            if (!serverId || !accountId || state.machinePoolAccountIdByServerId[serverId] !== accountId) return state;
            const current = state.machinePoolListByServerId[serverId] ?? []; const index = current.findIndex((item) => item.pool.id === incoming.pool.id);
            if (index >= 0 && current[index]!.pool.revision > incoming.pool.revision) return state;
            if (index >= 0 && samePoolView(current[index]!, incoming)) return state;
            const next = current.slice(); if (index >= 0) next[index] = incoming; else next.push(incoming);
            return {
                machinePoolListByServerId: markChangedStorageKeys(
                    { ...state.machinePoolListByServerId, [serverId]: next },
                    state.machinePoolListByServerId,
                    [serverId],
                ),
            } as Partial<S>;
        }),
        removeMachinePool: (poolId, scope) => set((state) => {
            const serverId = normalizeServerId(scope.sourceServerId);
            const accountId = normalizeAccountId(scope.sourceAccountId);
            if (!serverId || !accountId || state.machinePoolAccountIdByServerId[serverId] !== accountId) return state;
            const current = state.machinePoolListByServerId[serverId];
            if (!serverId || !current?.some((item) => item.pool.id === poolId)) return state;
            return {
                machinePoolListByServerId: markChangedStorageKeys(
                    { ...state.machinePoolListByServerId, [serverId]: current.filter((item) => item.pool.id !== poolId) },
                    state.machinePoolListByServerId,
                    [serverId],
                ),
            } as Partial<S>;
        }),
        setMachinePoolListStatus: (serverIdRaw, status) => set((state) => {
            const serverId = normalizeServerId(serverIdRaw); if (!serverId || state.machinePoolListStatusByServerId[serverId] === status) return state;
            return {
                machinePoolListStatusByServerId: markChangedStorageKeys(
                    { ...state.machinePoolListStatusByServerId, [serverId]: status },
                    state.machinePoolListStatusByServerId,
                    [serverId],
                ),
            } as Partial<S>;
        }),
        clearMachinePoolsForServer: (serverIdRaw) => set((state) => {
            const serverId = normalizeServerId(serverIdRaw);
            if (!serverId || (!(serverId in state.machinePoolListByServerId) && !(serverId in state.machinePoolListStatusByServerId) && !(serverId in state.machinePoolAccountIdByServerId)
                && !(serverId in state.machinePoolLoadLimitsSupportedByServerId))) return state;
            const nextPools = { ...state.machinePoolListByServerId };
            const nextStatuses = { ...state.machinePoolListStatusByServerId };
            const nextAccounts = { ...state.machinePoolAccountIdByServerId };
            delete nextPools[serverId];
            delete nextStatuses[serverId];
            const nextSupport = { ...state.machinePoolLoadLimitsSupportedByServerId };
            delete nextSupport[serverId];
            delete nextAccounts[serverId];
            return {
                machinePoolListByServerId: markChangedStorageKeys(nextPools, state.machinePoolListByServerId, [serverId]),
                machinePoolListStatusByServerId: markChangedStorageKeys(nextStatuses, state.machinePoolListStatusByServerId, [serverId]),
                machinePoolLoadLimitsSupportedByServerId: markChangedStorageKeys(
                    nextSupport, state.machinePoolLoadLimitsSupportedByServerId, [serverId],
                ),
                machinePoolAccountIdByServerId: markChangedStorageKeys(nextAccounts, state.machinePoolAccountIdByServerId, [serverId]),
            } as Partial<S>;
        }),
    };
}
