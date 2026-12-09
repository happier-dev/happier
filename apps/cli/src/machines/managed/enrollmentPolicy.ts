import { applyManagedMachineEnrollmentPolicies } from '@happier-dev/cli-common/machines/managed';
import { MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/adminAccessActionIdsV1';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ManagedMachineFullV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { dispatchManagedMachineAdminAccess, dispatchLocalManagedMachineAdminAccess } from '@/api/externalActionExecutionAuthorization';
import type { ManagedMachineAcquisitionDriverInput, ManagedMachineExecutionOptions } from './acquire';
import { ManagedMachineControllerError } from './controllerErrors';
import { resolveManagedCreationChildMaterial } from './creationChildMaterial';
import { dispatchManagedMachineEnrollmentIsolation } from './enrollmentIsolation';

export type ManagedEnrollmentPolicyHost = Pick<ManagedMachineAcquisitionDriverInput,
    'credentials' | 'serverUrl' | 'homeTarget' | 'externalActionMachineRequestPrivateKey' | 'observeRecordedApprovalExecution'>
    & Partial<Pick<ManagedMachineAcquisitionDriverInput, 'controller'>>;

/** One signed creation child on the exact enrolled guest: remote continuation or the original local host path. */
async function dispatchEnrollmentPolicyChild<TInput extends Readonly<{ machineId: string }>>(input: ManagedEnrollmentPolicyHost,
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
        const controller = input.controller;
        if (!input.externalActionMachineRequestPrivateKey || !controller || authorization.binding.machineId !== controller.machineId
            || authorization.binding.installationId !== controller.installationId
            || authorization.binding.serverIdentityId !== machine.homeId) throw new ManagedMachineControllerError('admission_unavailable');
        const encryption = await resolveManagedCreationChildMaterial(authorization, machine.homeId, options.signal);
        return dispatch.remote({ input: request, serverId: context.serverId ?? machine.homeId, homeTarget: input.homeTarget,
            observeRecordedApprovalExecution: input.observeRecordedApprovalExecution,
            context, continuation, authorization, authority: context.authority,
            installationId: controller.installationId, privateKey: input.externalActionMachineRequestPrivateKey,
            serverHttpBaseUrl: input.serverUrl, ...(encryption ? { encryption } : {}), signal: options.signal });
    }
    return dispatch.local({ input: request, homeId: machine.homeId, context,
        observeRecordedApprovalExecution: input.observeRecordedApprovalExecution, managedContinuation: continuation,
        credentials: input.credentials, custodianAccountId: machine.custodianAccountId, serverHttpBaseUrl: input.serverUrl,
        isCurrent: async () => !options.signal?.aborted });
}

export async function initializeManagedMachineEnrollmentPolicies(input: ManagedEnrollmentPolicyHost,
    machine: ManagedMachineFullV1, options: Pick<ManagedMachineExecutionOptions, 'context' | 'requestId' | 'signal'>,
    resumeCreation?: boolean): Promise<void> {
    await applyManagedMachineEnrollmentPolicies({ machine, resumeCreation,
        dispatchProgress: actionId => options.context?.operationProgress?.update({ phase: actionId, label:
            actionId === MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1 ? 'Configuring administrator access'
                : actionId === 'machines.agentIsolation.preview' ? 'Reviewing Agent isolation' : 'Configuring Agent isolation' }),
        dispatch: request => request.actionId === MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1
            ? dispatchEnrollmentPolicyChild(input, machine, options, request.input,
                { remote: dispatchManagedMachineAdminAccess, local: dispatchLocalManagedMachineAdminAccess })
            : dispatchManagedMachineEnrollmentIsolation(machine, input, options, request),
    });
}
