import type { MachineResourcesPolicyRuntime } from '@/daemon/resources/machineResourcesPolicy';

export function readStoragePolicy(resourcesPolicy: Pick<MachineResourcesPolicyRuntime, 'read'>) {
    const snapshot = resourcesPolicy.read();
    return snapshot.status === 'ready' ? snapshot.policy.storage : undefined;
}

/** A missing policy never supplies defaults for Storage decisions or effects. */
export function storagePolicyUnavailableError(): Error {
    return Object.assign(new Error('Storage policy is unavailable'), { code: 'policy_unavailable' as const });
}
