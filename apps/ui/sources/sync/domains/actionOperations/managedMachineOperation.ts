import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { isManagedOpaquePresetMachineV1, type ManagedMachineReadSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { ProviderObservationV1 } from '@happier-dev/protocol/machines/managed/managedResourceDependencyV1';

/**
 * Enrollment can precede bootstrap completion; its producer retains bootstrap.<failure code> after failure.
 * A sealed preset row carries no reason, so it never answers here.
 */
export function readManagedMachineBootstrapObservation(machine: ManagedMachineReadSnapshotV1): ProviderObservationV1 | undefined {
    const observation = isManagedOpaquePresetMachineV1(machine) ? undefined : machine.observation;
    return observation?.reason?.startsWith('bootstrap.') ? observation : undefined;
}

export function isManagedMachineBootstrapIncomplete(machine: ManagedMachineReadSnapshotV1): boolean {
    return readManagedMachineBootstrapObservation(machine) !== undefined;
}

/** The note written before an install, on a computer that is connected: it is not a check that failed. */
export function isManagedInstallNotedOnConnectedGuest(machine: ManagedMachineReadSnapshotV1, guestOnline: boolean | undefined): boolean {
    return guestOnline === true && readManagedMachineBootstrapObservation(machine)?.reason === 'bootstrap.incomplete';
}

/** Waiting for idle has not submitted the retention effect. Activity keeps this operation's receipt. */
export function isManagedMachineRetentionWaitOperation(snapshot: ActionOperationSnapshotV1): boolean {
    return snapshot.actionId === 'machines.managed.power.set' && snapshot.progress?.kind === 'phase'
        && ['managed.intent.waiting-idle', 'managed.intent.busy', 'managed.intent.activity-unknown'].includes(snapshot.progress.phase);
}

export { managedMachineOperationMatchesResource, readManagedInstallationPromptSnapshot } from '@happier-dev/protocol/machines/managed/installationPrompt';
