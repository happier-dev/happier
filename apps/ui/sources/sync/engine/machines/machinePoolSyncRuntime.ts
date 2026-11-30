import * as React from 'react';

import { fireAndForget } from '@/utils/system/fireAndForget';
import { readMachineActivity } from '@/sync/domains/machines/machineActivity';
import { resolveServerScopedMachines } from '@/sync/domains/machines/resolveServerScopedMachines';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage, useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

import {
    invalidateMachinePoolProjection,
    observeMachinePoolProjection,
    refreshMachinePoolProjection,
    resetMachinePoolProjectionForTests,
} from './machinePoolProjection';

export { invalidateMachinePoolProjection } from './machinePoolProjection';

type CanonicalMachinePoolLifecycleSnapshot = Readonly<{
    structuralKey: string;
    memberActivityById: ReadonlyMap<string, boolean>;
    token: string;
}>;

const structuralRevisionByServerId = new Map<string, string>();
const poolMemberActivityByServerId = new Map<string, ReadonlyMap<string, boolean>>();

/** Reads the canonical store-owned Machine inventory for one Home so heterogeneous UI callers never drift. */
export function readCanonicalMachinePoolMachines(serverId: string): readonly Machine[] {
    const state = storage.getState();
    const resolved = resolveServerScopedMachines({
        serverId,
        activeServerId: getActiveServerSnapshot().serverId,
        activeMachines: Object.values(state.machines),
        machineListByServerId: state.machineListByServerId,
        machineListStatusByServerId: state.machineListStatusByServerId,
    });
    return resolved ?? [];
}

/**
 * Computes the canonical per-Home lifecycle snapshot from store state:
 * - Structural membership/kind/revocation/replacement for every Machine in the Home.
 * - `active` liveness gated strictly to members of already-hydrated Pools.
 */
export function readCanonicalMachinePoolLifecycleSnapshot(serverId: string): CanonicalMachinePoolLifecycleSnapshot {
    const state = storage.getState();
    const machines = [...readCanonicalMachinePoolMachines(serverId)].sort((left, right) => left.id.localeCompare(right.id));
    const pools = state.machinePoolListByServerId[serverId];
    const poolMemberIds = Array.isArray(pools)
        ? new Set(pools.flatMap((view) => view.pool.members.map((member) => member.machineId)))
        : null;
    const structuralParts: string[] = [];
    const memberActivityParts: string[] = [];
    const memberActivityById = new Map<string, boolean>();
    for (const machine of machines) {
        structuralParts.push([
            machine.id,
            machine.kind ?? '',
            machine.revokedAt ?? '',
            machine.replacedByMachineId ?? '',
        ].join(':'));
        if (poolMemberIds?.has(machine.id)) {
            const active = readMachineActivity(machine).active;
            memberActivityById.set(machine.id, active);
            memberActivityParts.push(`${machine.id}:${active ? '1' : '0'}`);
        }
    }
    const structuralKey = structuralParts.join('|');
    const token = `${structuralKey}#${memberActivityParts.join('|')}`;
    return { structuralKey, memberActivityById, token };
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
    const releases = serverIds.map(observeMachinePoolProjection);
    return () => {
        for (const release of releases) release();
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
        machineRevisionKey: string;
        transportEnabled: boolean;
        needsHydration: boolean;
    }>[],
): void {
    const accountLifetime = useActiveServerAccountScopeLifetime();
    const previousAccountLifetime = React.useRef(accountLifetime);
    const demandsKey = React.useMemo(() => JSON.stringify(
        [...new Map(demandsRaw
            .map((demand) => [
                demand.serverId.trim(),
                [demand.machineRevisionKey, demand.transportEnabled, demand.needsHydration] as const,
            ] as const)
            .filter(([serverId]) => Boolean(serverId))).entries()]
            .sort(([left], [right]) => left.localeCompare(right)),
    ), [demandsRaw]);
    const demands = React.useMemo(
        () => JSON.parse(demandsKey) as Array<[
            serverId: string,
            demand: [machineRevisionKey: string, transportEnabled: boolean, needsHydration: boolean],
        ]>,
        [demandsKey],
    );
    const serverIdsKey = React.useMemo(() => demands.map(([serverId]) => serverId).join('\u0000'), [demands]);

    React.useEffect(() => {
        const serverIds = serverIdsKey ? serverIdsKey.split('\u0000') : [];
        return registerMachinePoolProjectionDemand(serverIds);
    }, [serverIdsKey]);

    React.useEffect(() => {
        const accountChanged = previousAccountLifetime.current !== accountLifetime;
        previousAccountLifetime.current = accountLifetime;
        for (const [serverId, [_machineRevisionKey, transportEnabled, needsHydration]] of demands) {
            const canonical = readCanonicalMachinePoolLifecycleSnapshot(serverId);
            if (!transportEnabled) {
                // Retain the observed Machine lifecycle revision while transport is disabled.
                // When a Home later advertises Pools, the Home-change loader owns the first read.
                structuralRevisionByServerId.set(serverId, canonical.structuralKey);
                poolMemberActivityByServerId.set(serverId, canonical.memberActivityById);
                continue;
            }
            const previousStructural = structuralRevisionByServerId.get(serverId);
            const structuralChanged = previousStructural !== undefined && previousStructural !== canonical.structuralKey;
            const previousMemberActivity = poolMemberActivityByServerId.get(serverId);
            const memberActivityChanged = didPoolMemberActivityFlip(previousMemberActivity, canonical.memberActivityById);
            structuralRevisionByServerId.set(serverId, canonical.structuralKey);
            poolMemberActivityByServerId.set(serverId, canonical.memberActivityById);
            const revisionChanged = structuralChanged || memberActivityChanged;
            // Startup can begin a read before the active Account mounts. Its custody refusal
            // leaves no answer; renew that demand through the same trailing-read owner.
            const accountChangedForHome = accountChanged && accountLifetime?.isCurrent() === true
                && areServerProfileIdentifiersEquivalent(serverId, accountLifetime.scope.serverId);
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
    structuralRevisionByServerId.clear();
    poolMemberActivityByServerId.clear();
}
