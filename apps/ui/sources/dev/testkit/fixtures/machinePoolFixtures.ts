import type { MachinePoolPrivateViewV1, MachinePoolViewV1 } from '@happier-dev/protocol/machines/pools/v1';

/** The Pool as the person reads it, after the Home's opaque private view has been opened. */
export function createMachinePoolViewFixture(overrides: Readonly<{ id?: string; name?: string; revision?: number; memberMachineIds?: readonly string[] }> = {}): MachinePoolViewV1 {
    const memberMachineIds = overrides.memberMachineIds ?? [];
    return {
        pool: { id: overrides.id ?? '00000000-0000-4000-8000-000000000001', name: overrides.name ?? 'Development',
            description: null, revision: overrides.revision ?? 1, createdAt: 1, updatedAt: overrides.revision ?? 1,
            members: memberMachineIds.map(machineId => ({ machineId, priorityTier: 0, enabled: true, state: 'connected' as const })) },
        availability: { state: 'known', connectedCount: memberMachineIds.length, enabledCount: memberMachineIds.length },
    };
}

/** The same Pool as the Home sends it: the name is a sealed private label the client opens. */
export function createMachinePoolPrivateViewFixture(view: MachinePoolViewV1): MachinePoolPrivateViewV1 {
    return {
        ...view,
        pool: { ...view.pool,
            name: { kind: 'available', label: { content: { t: 'plain', v: view.pool.name }, recipientEnvelope: null } } },
    } as MachinePoolPrivateViewV1;
}
