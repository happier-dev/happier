import type { ActionExecuteResult } from '@happier-dev/protocol';
import type { ManagedEnrollmentIsolationRequest } from '@happier-dev/cli-common/machines/managed';
import type { ManagedMachineFullV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { dispatchManagedMachineAgentIsolation, dispatchLocalManagedMachineAgentIsolation } from '@/api/externalActionExecutionAuthorization';
import type { ManagedMachineExecutionOptions } from './acquire';
import { ManagedMachineControllerError } from './controllerErrors';
import { resolveManagedCreationChildMaterial } from './creationChildMaterial';
import type { ManagedEnrollmentPolicyHost } from './enrollmentPolicy';

export async function dispatchManagedMachineEnrollmentIsolation(machine: ManagedMachineFullV1,
    input: ManagedEnrollmentPolicyHost, options: Pick<ManagedMachineExecutionOptions, 'context' | 'requestId' | 'signal'>,
    request: ManagedEnrollmentIsolationRequest): Promise<ActionExecuteResult> {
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
        return dispatchManagedMachineAgentIsolation({ ...request,
            observeRecordedApprovalExecution: input.observeRecordedApprovalExecution,
            serverId: context.serverId ?? machine.homeId, homeTarget: input.homeTarget, context, continuation,
            authorization, authority: context.authority, installationId: controller.installationId,
            privateKey: input.externalActionMachineRequestPrivateKey, serverHttpBaseUrl: input.serverUrl,
            ...(encryption ? { encryption } : {}), signal: options.signal });
    }
    return dispatchLocalManagedMachineAgentIsolation({ ...request, homeId: machine.homeId, context,
        observeRecordedApprovalExecution: input.observeRecordedApprovalExecution,
        managedContinuation: continuation, credentials: input.credentials, custodianAccountId: machine.custodianAccountId,
        serverHttpBaseUrl: input.serverUrl, isCurrent: async () => !options.signal?.aborted });
}
