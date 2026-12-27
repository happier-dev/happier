import type { MachineAdminAccessSetInputV1Schema } from '@happier-dev/protocol/actions/specs/machine/adminAccess';
import { MachineAdminAccessMutationResultV1Schema, MachineAdminAccessFieldV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/adminAccessActionIdsV1';
import { resolveManagedMachineEnrollmentAdminAccessV1, resolveManagedMachineEnrollmentAgentIsolationV1,
    type ManagedMachineFullV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedMachineControllerError } from './controllerErrors.js';
import { applyManagedMachineEnrollmentIsolation, type ManagedEnrollmentIsolationRequest } from './enrollmentIsolation.js';

export type ManagedEnrollmentPolicyRequest = ManagedEnrollmentIsolationRequest | Readonly<{
    actionId: typeof MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1;
    input: ReturnType<typeof MachineAdminAccessSetInputV1Schema.parse>;
}>;

/** Carries the owner's policy stage without changing the refusal returned to the caller. */
export class ManagedEnrollmentPolicyRefusal extends Error {
    constructor(readonly refusal: unknown) {
        super('Managed enrollment policy refused', { cause: refusal });
    }
}

/** Apply the admitted creation policy on the enrolled guest through its ordinary policy Actions. */
export async function applyManagedMachineEnrollmentPolicies(input: Parameters<typeof applyEnrollmentPolicies>[0]): Promise<void> {
    try {
        await applyEnrollmentPolicies(input);
    } catch (error) {
        throw new ManagedEnrollmentPolicyRefusal(error);
    }
}

async function applyEnrollmentPolicies({ machine, resumeCreation, dispatch, dispatchProgress }: Readonly<{
    machine: ManagedMachineFullV1;
    resumeCreation?: boolean;
    dispatch: (request: ManagedEnrollmentPolicyRequest) => Promise<ActionExecuteResult>;
    dispatchProgress?: (action: ManagedEnrollmentPolicyRequest['actionId']) => void;
}>): Promise<void> {
    const administrator = resolveManagedMachineEnrollmentAdminAccessV1(machine.enrollmentIdentity);
    if (administrator) {
        if (!machine.enrolledMachineId) throw new ManagedMachineControllerError('enrollment_retired');
        const target = { serverId: machine.homeId, machineId: machine.enrolledMachineId };
        const actionId = MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1;
        dispatchProgress?.(actionId);
        // Retry only initializes the original policy over None.
        const execution = await dispatch({ actionId, input: { ...target, expectedMetadataVersion: 0,
            expectedAdminAccess: { version: 1, mode: 'none' }, adminAccess: administrator,
            comparison: resumeCreation ? 'initial' : 'field' } });
        if (!execution.ok) throw ManagedMachineControllerError.fromActionFailure(execution, actionId);
        const result = MachineAdminAccessMutationResultV1Schema.safeParse(execution.result);
        if (!result.success || result.data.status === 'outcomeUnknown') {
            throw ManagedMachineControllerError.fromChildResultFailure(actionId, 'action_outcome_unknown',
                result.success ? 'action_outcome_unknown' : 'invalid_action_output');
        }
        // On Retry a conflict is a choice its person saved meanwhile. It stands, and the creation is still finished.
        if (!(resumeCreation && result.data.status === 'conflict') && (!['applied', 'satisfied', 'unchanged'].includes(result.data.status)
            || !('policy' in result.data) || !MachineAdminAccessFieldV1.equal(result.data.policy, administrator))) {
            throw new ManagedMachineControllerError('administrator_policy_unconfirmed');
        }
    }
    await applyManagedMachineEnrollmentIsolationPolicy({ machine, dispatch, dispatchProgress });
}

/** The isolation half alone, for a computer that applies its own: its Home already recorded its administrator access. */
export async function applyManagedMachineEnrollmentIsolationPolicy({ machine, dispatch, dispatchProgress }: Readonly<{
    machine: Pick<ManagedMachineFullV1, 'homeId' | 'enrolledMachineId' | 'enrollmentIdentity'>;
    dispatch: (request: ManagedEnrollmentIsolationRequest) => Promise<ActionExecuteResult>;
    dispatchProgress?: (action: ManagedEnrollmentIsolationRequest['actionId']) => void;
}>): Promise<void> {
    const policy = resolveManagedMachineEnrollmentAgentIsolationV1(machine.enrollmentIdentity);
    if (!policy) return;
    if (!machine.enrolledMachineId) throw new ManagedMachineControllerError('enrollment_retired');
    const target = { serverId: machine.homeId, machineId: machine.enrolledMachineId };
    try {
        await applyManagedMachineEnrollmentIsolation({ target, policy, dispatch: async request => {
            dispatchProgress?.(request.actionId);
            const execution = await dispatch(request);
            if (!execution.ok) throw ManagedMachineControllerError.fromActionFailure(execution, request.actionId);
            return execution.result;
        } });
    } catch (error) {
        // The enrolled daemon publishes this optional capability's refusal on
        // its Machine. Authentication, admission and unknown failures still fail.
        if (!(error instanceof ManagedMachineControllerError) || error.details?.kind !== 'managedAgentIsolation'
            || error.details.phase !== 'machines.agentIsolation.preview') throw error;
    }
}
