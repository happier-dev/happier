import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { RetentionCapabilitiesV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';

type RetentionPolicyMachine = Pick<ManagedMachineV1, 'controller' | 'retention' | 'submittedNativeEffect' | 'desired' | 'creationScopeRetention'>;

/** Why the scheduler ends a retention wait whose computer is off already: the wait is met, not withdrawn. */
export const MANAGED_MACHINE_POLICY_RETENTION_SATISFIED_ABORT = Object.freeze({
    kind: 'managed_machine_policy_abort',
    reasonCode: 'retention_satisfied',
    outcome: 'satisfied',
} as const);

/** Home's archived Session scope ends an unenrolled Fresh target's use. */
export function hasEndedBoundSessionDeletion(machine: RetentionPolicyMachine & Pick<ManagedMachineV1, 'acquisitionMode'>): boolean {
    return machine.acquisitionMode === 'resource-bound' && machine.creationScopeRetention?.source?.kind === 'session'
        && machine.creationScopeRetention.endedAt !== undefined && machine.creationScopeRetention.effect === 'delete'
        && machine.retention.kind === 'unused' && machine.retention.effect === 'delete' && machine.retention.afterMs === 0;
}

/** Native OS boundary; unavailable preparation preserves the existing provider API path. */
export type ManagedGuestLocalStop = Readonly<{
    prepare(effect: NonNullable<RetentionCapabilitiesV1['guestLocalStop']>, signal?: AbortSignal):
        Promise<(() => Promise<void>) | null>;
}>;

/** Home's admitted continuation may finish through native Stop or provider-native Suspend. */
export function hasSubmittedManagedRetentionEffect(machine: RetentionPolicyMachine, continuationRequestId?: string): boolean {
    return machine.retention.kind !== 'until-delete' && machine.retention.effect === 'stop'
        && continuationRequestId !== undefined && machine.submittedNativeEffect?.requestId === continuationRequestId
        && (machine.desired === 'stop' || machine.desired === 'suspend')
        && machine.submittedNativeEffect?.intent === machine.desired;
}

/** Home policy custody may continue; explicit power-down retains its separate owner. */
export function canPrepareManagedRetentionPolicy(machine: RetentionPolicyMachine, continuationRequestId?: string): boolean {
    if (machine.desired === 'delete' || machine.submittedNativeEffect?.intent === 'delete') return false;
    if (hasSubmittedManagedRetentionEffect(machine, continuationRequestId)) return true;
    // A source-ended Delete is the explicit retained choice even if the guest
    // was manually parked. Pending native work keeps its existing owner.
    if (!machine.submittedNativeEffect && machine.creationScopeRetention?.endedAt !== undefined
        && machine.creationScopeRetention.effect === 'delete') return true;
    // Without a controller nobody else finishes a Stop its App left undone.
    return !machine.submittedNativeEffect
        && (continuationRequestId !== undefined || !machine.controller
            || machine.desired !== 'stop' && machine.desired !== 'suspend');
}
