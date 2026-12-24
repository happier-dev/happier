import * as React from 'react';
import { machinePoolComputersV1 } from '@happier-dev/protocol/machines/pools/machinePoolPlacement';

import { fireAndForget } from '@/utils/system/fireAndForget';
import { createOrderedPresenceProjection, type PresenceInventoryReplacement } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { readMachineActivity } from '@/sync/domains/machines/machineActivity';
import { resolveServerScopedMachines } from '@/sync/domains/machines/resolveServerScopedMachines';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage, useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { areServerProfileIdentifiersEquivalent, captureServerProfileScopeResolver, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

import {
    invalidateMachinePoolProjection,
    observeMachinePoolProjection,
    refreshMachinePoolProjection,
    resetMachinePoolProjectionForTests,
} from './machinePoolProjection';

export { invalidateMachinePoolProjection } from './machinePoolProjection';

type CanonicalMachinePoolLifecycleSnapshot = Readonly<{
    structuralKey: string;
    structuralFactsById: ReadonlyMap<string, string>;
    settledPoolMemberIds: ReadonlySet<string> | null;
    memberActivityById: ReadonlyMap<string, boolean>;
}>;

const lifecycleByServerId = new Map<string, CanonicalMachinePoolLifecycleSnapshot>();
const demandCountByServerId = new Map<string, number>();

/** Reads the canonical store-owned Machine inventory for one Home so heterogeneous UI callers never drift. */
export function readCanonicalMachinePoolMachines(serverId: string): readonly Machine[] {
    const state = storage.getState();
    const resolved = resolveServerScopedMachines({
        serverId,
        activeServerId: getActiveServerSnapshot().serverId,
        get activeMachines() { return Object.values(state.machines); },
        machineListByServerId: state.machineListByServerId,
        machineListStatusByServerId: state.machineListStatusByServerId,
    });
    return resolved ?? [];
}

type PoolMachineFacts = Readonly<{ id: string; structure: string; active?: boolean }>;

function createMachinePoolLifecycleReader(serverId: string) {
    let memberIds: ReadonlySet<string> | null;
    let settled: ReadonlySet<string> | null;
    let previousRows: readonly PoolMachineFacts[] | undefined;
    let snapshot: CanonicalMachinePoolLifecycleSnapshot;
    const readRows = createOrderedPresenceProjection<PoolMachineFacts>(() => readCanonicalMachinePoolMachines(serverId), [],
        (machine, previous) => {
            const row = machine!;
            const structure = [row.kind ?? '', row.revokedAt ?? '', row.replacedByMachineId ?? ''].join(':');
            const active = memberIds?.has(row.id) ? readMachineActivity(row).active : undefined;
            return previous?.id === row.id && previous.structure === structure && previous.active === active
                ? previous : { id: row.id, structure, active };
        });
    return (...args: Parameters<typeof readRows>) => {
        const [, changed] = args;
        if (!changed) {
            const state = storage.getState();
            const pools = state.machinePoolListByServerId[serverId];
            memberIds = Array.isArray(pools)
                ? new Set(pools.flatMap(view => machinePoolComputersV1(view.pool.members).map(member => member.machineId))) : null;
            settled = state.machinePoolListStatusByServerId[serverId] === 'idle' ? memberIds : null;
        }
        const rows = readRows(...args);
        if (previousRows === rows && snapshot.settledPoolMemberIds === settled) return snapshot;
        previousRows = rows;
        const ordered = [...rows].sort((left, right) => left.id.localeCompare(right.id));
        const structuralFactsById = new Map(ordered.map(row => [row.id, row.structure] as const));
        const memberActivityById = new Map(ordered.flatMap(row => row.active === undefined ? [] : [[row.id, row.active] as const]));
        const structuralKey = ordered.map(row => `${row.id}:${row.structure}`).join('|');
        snapshot = { structuralKey, structuralFactsById, settledPoolMemberIds: settled, memberActivityById };
        return snapshot;
    };
}

export function createMachinePoolLifecycleReaders(serverIds: readonly string[]) {
    const readers = serverIds.map(createMachinePoolLifecycleReader);
    let snapshots: readonly CanonicalMachinePoolLifecycleSnapshot[] = [];
    return (nowMs: number, changed?: ReadonlySet<Machine>, _inputs?: readonly unknown[], replacement?: PresenceInventoryReplacement<Machine>) => {
        const resolveScopeId = captureServerProfileScopeResolver();
        snapshots = readers.map((read, index) => replacement
            && !areServerProfileIdentifiersEquivalent(serverIds[index], replacement.serverId, resolveScopeId)
            ? snapshots[index]! : read(nowMs, changed, undefined, replacement));
        return snapshots;
    };
}

function didPoolMemberStructureChange(
    previous: CanonicalMachinePoolLifecycleSnapshot,
    next: CanonicalMachinePoolLifecycleSnapshot,
): boolean {
    // Initial cold hydration from an empty local Machine inventory is not a structural
    // mutation of an already-observed Machine.
    if (previous.structuralFactsById.size === 0) return false;
    // Before the Pool answer settles, any Machine could be in an in-flight response.
    if (!next.settledPoolMemberIds) return previous.structuralKey !== next.structuralKey;
    for (const machineId of next.settledPoolMemberIds) {
        if (previous.structuralFactsById.get(machineId) !== next.structuralFactsById.get(machineId)) {
            return true;
        }
    }
    return false;
}

function didPoolMemberActivityFlip(
    previous: ReadonlyMap<string, boolean> | undefined,
    next: ReadonlyMap<string, boolean>,
): boolean {
    if (!previous || previous.size === 0 || next.size === 0) return false;
    for (const [machineId, active] of next) {
        if (previous.has(machineId) && previous.get(machineId) !== active) {
            return true;
        }
    }
    return false;
}

function registerMachinePoolProjectionDemand(serverIds: readonly string[]): () => void {
    for (const serverId of serverIds) {
        demandCountByServerId.set(serverId, (demandCountByServerId.get(serverId) ?? 0) + 1);
    }
    const releases = serverIds.map(observeMachinePoolProjection);
    let active = true;
    return () => {
        if (!active) return;
        active = false;
        for (const release of releases) release();
        for (const serverId of serverIds) {
            const next = (demandCountByServerId.get(serverId) ?? 0) - 1;
            if (next <= 0) {
                demandCountByServerId.delete(serverId);
                lifecycleByServerId.delete(serverId);
            } else {
                demandCountByServerId.set(serverId, next);
            }
        }
    };
}

/**
 * Keeps the reconstructible Pool projection current through the shared Account-scoped snapshot
 * lifecycle. Machine snapshot changes invalidate availability through that same single-flight
 * owner; no Pool-local socket, polling loop, cursor or competing currentness engine is created.
 */
export function useMachinePoolProjectionSync(
    demandsRaw: readonly Readonly<{
        serverId: string;
        machineLifecycle: CanonicalMachinePoolLifecycleSnapshot;
        transportEnabled: boolean;
        needsHydration: boolean;
    }>[],
): void {
    const accountLifetime = useActiveServerAccountScopeLifetime();
    const previousAccountLifetime = React.useRef(accountLifetime);
    const demands = React.useMemo(() => [...new Map(demandsRaw
        .filter(demand => Boolean(demand.serverId.trim()))
        .map(demand => { const serverId = demand.serverId.trim(); return [serverId, { ...demand, serverId }] as const; })).values()],
    [demandsRaw]);
    const serverIdsKey = React.useMemo(() => demands.map(demand => demand.serverId).sort().join('\u0000'), [demands]);

    React.useEffect(() => {
        const serverIds = serverIdsKey ? serverIdsKey.split('\u0000') : [];
        return registerMachinePoolProjectionDemand(serverIds);
    }, [serverIdsKey]);

    React.useEffect(() => {
        const accountChanged = previousAccountLifetime.current !== accountLifetime;
        previousAccountLifetime.current = accountLifetime;
        for (const { serverId, machineLifecycle: canonical, transportEnabled, needsHydration } of demands) {
            const previous = lifecycleByServerId.get(serverId);
            // Keep the observed lifecycle even with transport disabled. The Home-change
            // loader owns the first read when that Home later advertises Pools.
            lifecycleByServerId.set(serverId, canonical);
            if (!transportEnabled) continue;
            const structuralChanged = previous !== undefined && didPoolMemberStructureChange(previous, canonical);
            const memberActivityChanged = didPoolMemberActivityFlip(previous?.memberActivityById, canonical.memberActivityById);
            const revisionChanged = structuralChanged || memberActivityChanged;
            // Startup can begin a read before the active Account mounts. Its custody refusal
            // leaves no answer; renew that demand through the same trailing-read owner unless
            // this Home already holds a settled answer for the exact active Account.
            const scopeId = resolveServerProfileScopeIdForIdentifier(serverId) || serverId;
            const poolState = storage.getState();
            const alreadyHydratedForAccount = poolState.machinePoolListStatusByServerId[scopeId] === 'idle'
                && poolState.machinePoolAccountIdByServerId[scopeId] === accountLifetime?.scope.accountId;
            const accountChangedForHome = accountChanged && accountLifetime?.isCurrent() === true
                && areServerProfileIdentifiersEquivalent(serverId, accountLifetime.scope.serverId)
                && !alreadyHydratedForAccount;
            if (revisionChanged || accountChangedForHome) {
                fireAndForget(invalidateMachinePoolProjection(serverId), { tag: 'machinePools.projectionRefresh' });
            } else if (needsHydration) {
                fireAndForget(refreshMachinePoolProjection(serverId), { tag: 'machinePools.projectionHydration' });
            }
        }
    }, [accountLifetime, demands]);
}

export function resetMachinePoolSyncRuntimeForTests(): void {
    resetMachinePoolProjectionForTests();
    lifecycleByServerId.clear();
    demandCountByServerId.clear();
}
