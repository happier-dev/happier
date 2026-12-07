import { projectRetainedManagedCredentialSelectionsV1, type ManagedMachineFullV1, type ManagedControllerV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { isMachineReachable, type MachineReachabilityScope } from '@/sync/domains/machines/reachability/machineReachability';
import { createManagedProvisionerClient, projectManagedProvisionerCheckFailure, type ManagedProvisionerFailure } from './managedProvisionerClient';

export type ManagedMachineMoveCandidate = Readonly<{ controller: ManagedControllerV1; reachable: boolean; failure?: ManagedProvisionerFailure }>;

export function currentManagedMoveController(machine: Machine | undefined, custodianAccountId: string,
    scope: MachineReachabilityScope | null | undefined): ManagedControllerV1 | null {
    if (!machine?.installationId || machine.revokedAt || machine.replacedByMachineId || machine.replacedAt
        || machine.access?.accessState !== 'ready' || machine.access.role !== 'manage'
        || machine.access.custodian.accountId !== custodianAccountId || !isMachineReachable(scope, machine)) return null;
    return { machineId: machine.id, installationId: machine.installationId };
}

export function currentManagedMoveDestination(row: Machine | undefined, machine: ManagedMachineFullV1,
    scope: MachineReachabilityScope | null | undefined): ManagedControllerV1 | null {
    const controller = currentManagedMoveController(row, machine.custodianAccountId, scope);
    return controller && !sameStrictJsonValue(controller, machine.controller) ? controller : null;
}

/** Probe only the destination the person chose to check. Presence alone can't qualify a Move. */
export async function readManagedMachineMoveCandidate(input: Readonly<{
    machine: ManagedMachineFullV1;
    controller: ManagedControllerV1;
    binding: ServerCredentialAccountScopeBinding;
    signal: AbortSignal;
    onApprovalPending: (approval: ActionApprovalRegistration) => void;
}>): Promise<ManagedMachineMoveCandidate> {
    const { machine, controller, binding, signal } = input;
    const current = () => !signal.aborted && binding.isCurrent();
    const unavailable = { controller, reachable: false };
    if (!current() || !machine.launch.credentials?.length) return unavailable;
    const client = createManagedProvisionerClient(binding.scope, machine.homeId);
    const options = { signal, onApprovalPending: input.onApprovalPending };
    const target = { homeId: machine.homeId, controller, contribution: machine.launch.provider };
    // The exact credential check does not qualify the retained schema or cloud placement.
    const catalog = await client.read('machines.provisioners.list', target, options);
    if (!current()) return unavailable;
    if (catalog.kind === 'failed') return { ...unavailable, failure: catalog };
    const compatible = catalog.value.provisioners.some(candidate => sameStrictJsonValue(candidate.contribution, machine.launch.provider)
        && candidate.descriptor.schemaVersion === machine.launch.schemaVersion && candidate.descriptor.billing.location === 'cloud');
    if (!compatible) return unavailable;
    const checked = await client.readCheck({ ...target,
        credentials: projectRetainedManagedCredentialSelectionsV1(machine.launch.credentials) }, options);
    if (!current()) return unavailable;
    if (checked.kind === 'failed') return { ...unavailable, failure: checked };
    if (checked.value.available) return { controller, reachable: true };
    return { ...unavailable, failure: projectManagedProvisionerCheckFailure(checked.value) ?? undefined };
}
