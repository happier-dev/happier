import { MachineAdminAccessMutationResultV1Schema, MachineAdminAccessFieldV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveManagedMachineEnrollmentAdminAccessV1, type ManagedMachineFullV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { dispatchManagedMachineAdminAccess, dispatchLocalManagedMachineAdminAccess } from '@/api/externalActionExecutionAuthorization';
import type { ManagedMachineAcquisitionDriverInput, ManagedMachineExecutionOptions } from './acquire';
import { ManagedMachineControllerError } from './controllerErrors';
import { resolveManagedCreationChildMaterial } from './creationChildMaterial';
import { initializeManagedMachineEnrollmentIsolation } from './enrollmentIsolation';

/** One signed creation child on the exact enrolled guest: remote continuation or the original local host path. */
async function dispatchEnrollmentPolicyChild<TInput extends Readonly<{ machineId: string }>>(input: ManagedMachineAcquisitionDriverInput,
    machine: ManagedMachineFullV1, options: ManagedMachineExecutionOptions, request: TInput,
    dispatch: Readonly<{
        remote: (params: Omit<Parameters<typeof dispatchManagedMachineAdminAccess>[0], 'input'> & Readonly<{ input: TInput }>) => Promise<ActionExecuteResult>;
        local: (params: Omit<Parameters<typeof dispatchLocalManagedMachineAdminAccess>[0], 'input'> & Readonly<{ input: TInput }>) => Promise<ActionExecuteResult>;
    }>): Promise<ActionExecuteResult> {
    const context = options.context;
    if (!context || !machine.enrolledMachineId) throw new ManagedMachineControllerError('enrollment_retired');
    const continuation = { managedId: machine.id, creationRequestId: options.requestId, expectedIntentRevision: machine.intentRevision };
    const authorization = context.externalActionExecutionAuthorization;
    if (authorization) {
        if (!input.externalActionMachineRequestPrivateKey || authorization.binding.machineId !== input.controller.machineId
            || authorization.binding.installationId !== input.controller.installationId
            || authorization.binding.serverIdentityId !== machine.homeId) throw new ManagedMachineControllerError('admission_unavailable');
        const material = await resolveManagedCreationChildMaterial(authorization, machine.homeId, options.signal);
        return dispatch.remote({ input: request, serverId: context.serverId ?? machine.homeId, homeTarget: input.homeTarget,
            observeRecordedApprovalExecution: input.observeRecordedApprovalExecution,
            context, continuation, authorization, authority: context.authority,
            installationId: input.controller.installationId, privateKey: input.externalActionMachineRequestPrivateKey,
            serverHttpBaseUrl: input.serverUrl, ...(material ? { material } : {}), signal: options.signal });
    }
    return dispatch.local({ input: request, homeId: machine.homeId, context,
        observeRecordedApprovalExecution: input.observeRecordedApprovalExecution, managedContinuation: continuation,
        credentials: input.credentials, custodianAccountId: machine.custodianAccountId, serverHttpBaseUrl: input.serverUrl,
        isCurrent: async () => !options.signal?.aborted });
}

async function recordEnrollmentAdministratorAccess(input: ManagedMachineAcquisitionDriverInput, machine: ManagedMachineFullV1,
    options: ManagedMachineExecutionOptions, comparison: 'field' | 'initial'): Promise<void> {
    const policy = resolveManagedMachineEnrollmentAdminAccessV1(machine.enrollmentIdentity);
    if (!policy) return;
    options.context?.operationProgress?.update({ phase: 'machines.setup.adminAccess.set', label: 'Configuring administrator access' });
    if (!options.context || !machine.enrolledMachineId) throw new ManagedMachineControllerError('enrollment_retired');
    // Recovery requires an initial-only comparison, so an older guest
    // rejects it before reaching the CAS. Its signed continuation still
    // refers to the original creation even if Retry has a new request ID.
    const request = { serverId: machine.homeId, machineId: machine.enrolledMachineId, expectedMetadataVersion: 0,
        expectedAdminAccess: { version: 1 as const, mode: 'none' as const }, adminAccess: policy, comparison };
    const execution = await dispatchEnrollmentPolicyChild(input, machine, options, request,
        { remote: dispatchManagedMachineAdminAccess, local: dispatchLocalManagedMachineAdminAccess });
    if (!execution.ok) throw ManagedMachineControllerError.fromActionFailure(execution, 'machines.setup.adminAccess.set');
    const result = MachineAdminAccessMutationResultV1Schema.safeParse(execution.result);
    if (!result.success || result.data.status === 'outcomeUnknown') {
        throw ManagedMachineControllerError.fromChildResultFailure('machines.setup.adminAccess.set', 'action_outcome_unknown',
            result.success ? 'action_outcome_unknown' : 'invalid_action_output');
    }
    if (!['applied', 'satisfied', 'unchanged'].includes(result.data.status)
        || !('policy' in result.data) || !MachineAdminAccessFieldV1.equal(result.data.policy, policy)) {
        throw new ManagedMachineControllerError('administrator_policy_unconfirmed');
    }
}

export async function initializeManagedMachineEnrollmentPolicies(input: ManagedMachineAcquisitionDriverInput,
    machine: ManagedMachineFullV1, options: ManagedMachineExecutionOptions, resumeCreation?: boolean): Promise<void> {
    await recordEnrollmentAdministratorAccess(input, machine, options, resumeCreation ? 'initial' : 'field');
    await initializeManagedMachineEnrollmentIsolation(machine, input, options);
}
