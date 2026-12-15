import { MachineAgentIsolationPreviewResultV1Schema, MachineAgentIsolationSetResultV1Schema, agentIsolationMetadataFieldV1, projectMachineAgentIsolationUnavailableStatusV1, type MachineAgentIsolationPreviewInputV1, type MachineAgentIsolationSetInputV1 } from '@happier-dev/protocol/machines/agentIsolationV1';
import type { resolveManagedMachineEnrollmentAgentIsolationV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedMachineControllerError } from './controllerErrors.js';

export type ManagedEnrollmentIsolationRequest = Readonly<
    { actionId: 'machines.agentIsolation.preview'; input: MachineAgentIsolationPreviewInputV1 }
    | { actionId: 'machines.agentIsolation.set'; input: MachineAgentIsolationSetInputV1 }>;

/** Both hosts derive the set operand from the same guest policy preview. */
export async function applyManagedMachineEnrollmentIsolation(params: Readonly<{
    target: Pick<MachineAgentIsolationPreviewInputV1, 'serverId' | 'machineId'>;
    policy: NonNullable<ReturnType<typeof resolveManagedMachineEnrollmentAgentIsolationV1>>;
    dispatch: (request: ManagedEnrollmentIsolationRequest) => Promise<unknown>;
}>): Promise<void> {
    const { target, policy, dispatch } = params;
    const preview = MachineAgentIsolationPreviewResultV1Schema.safeParse(await dispatch({ actionId: 'machines.agentIsolation.preview',
        input: { ...target, ...policy } }));
    if (!preview.success) {
        throw ManagedMachineControllerError.fromChildResultFailure('machines.agentIsolation.preview', 'action_outcome_unknown', 'invalid_action_output');
    }
    if (preview.data.kind === 'unavailable') throw new ManagedMachineControllerError(preview.data.status.code, undefined, {
        kind: 'managedAgentIsolation', phase: 'machines.agentIsolation.preview',
        status: projectMachineAgentIsolationUnavailableStatusV1(preview.data),
    });
    // Enrollment owns policy, not native readiness. In particular, a retained
    // per-person policy does not depend on the global shared-user probe after
    // a CLI update. Member admission owns native preparation and repair.
    if (agentIsolationMetadataFieldV1.equal(preview.data.policy, policy)) return;
    const result = MachineAgentIsolationSetResultV1Schema.safeParse(await dispatch({ actionId: 'machines.agentIsolation.set', input: {
        ...target, ...policy, expectedMetadataVersion: preview.data.metadataVersion,
        expectedPolicy: preview.data.policy, expectedPlanDigest: preview.data.plan.planDigest,
    } }));
    if (!result.success) {
        throw ManagedMachineControllerError.fromChildResultFailure('machines.agentIsolation.set', 'action_outcome_unknown', 'invalid_action_output');
    }
    if (result.data.kind === 'failed') throw ManagedMachineControllerError.fromChildResultFailure('machines.agentIsolation.set', result.data.code, result.data.status?.code);
    if (result.data.kind === 'plan_changed' || result.data.kind === 'conflict') {
        const current = result.data.kind === 'plan_changed' ? result.data.current : result.data;
        throw new ManagedMachineControllerError(result.data.kind, undefined, {
            kind: 'managedAgentIsolation', phase: 'machines.agentIsolation.set', code: result.data.kind,
            expectedMetadataVersion: preview.data.metadataVersion, metadataVersion: current.metadataVersion,
            expectedPolicy: preview.data.policy, policy: current.policy,
        });
    }
    // Applying is not effective. The runtime owner still refuses first Agent
    // admission until its own native readiness and replacement have settled.
}
