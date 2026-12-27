import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { isManagedOpaquePresetMachineV1, readManagedBootstrapReasonV1, type ManagedMachineReadSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { ProviderObservationV1 } from '@happier-dev/protocol/machines/managed/managedResourceDependencyV1';

/**
 * Enrollment can precede bootstrap completion; its producer retains the bootstrap failure after enrollment.
 * A sealed preset row carries no reason, so it never answers here.
 */
export function readManagedMachineBootstrapObservation(machine: ManagedMachineReadSnapshotV1): ProviderObservationV1 | undefined {
    const observation = isManagedOpaquePresetMachineV1(machine) ? undefined : machine.observation;
    return readManagedBootstrapReasonV1(observation?.reason) ? observation : undefined;
}

export function isManagedMachineBootstrapIncomplete(machine: ManagedMachineReadSnapshotV1): boolean {
    return readManagedMachineBootstrapObservation(machine) !== undefined;
}

/** The note written before an install, on a computer that is connected: it is not a check that failed. */
export function isManagedInstallNotedOnConnectedGuest(machine: ManagedMachineReadSnapshotV1, guestOnline: boolean | undefined): boolean {
    if (guestOnline !== true || isManagedOpaquePresetMachineV1(machine)) return false;
    const reason = readManagedBootstrapReasonV1(machine.observation?.reason);
    return reason?.step === 'bootstrap' && reason.code === 'incomplete';
}

/** Waiting for idle has not submitted the retention effect. Activity keeps this operation's receipt. */
export function isManagedMachineRetentionWaitOperation(snapshot: ActionOperationSnapshotV1): boolean {
    return snapshot.actionId === 'machines.managed.power.set' && snapshot.progress?.kind === 'phase'
        && ['managed.intent.waiting-idle', 'managed.intent.busy', 'managed.intent.activity-unknown'].includes(snapshot.progress.phase);
}

export { managedMachineOperationMatchesResource, readManagedInstallationPromptSnapshot } from '@happier-dev/protocol/machines/managed/installationPrompt';
