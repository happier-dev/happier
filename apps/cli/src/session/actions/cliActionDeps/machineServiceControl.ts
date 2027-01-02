import type { ActionExecutorContext, ActionExecutorDeps, ActionExecuteFailure } from '@happier-dev/protocol/actions';
import type { CliMachineActionCall } from './machineTransport';
import { controlNativeServiceForHost } from '@/daemon/local/services/launch/nativeServiceControl';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { MACHINE_SERVICE_CONTROL_ACTION_ID } from '@happier-dev/protocol/local/services/actionIdsV1';

/** The Action consumes the mounted service authority; native effects stay on its handle. */
export function createMachineServiceControlAction(input: Readonly<{
  directMachineId?: string;
  serverId: string;
  callMachineAction: CliMachineActionCall;
  admit(serverId: string, context: ActionExecutorContext, machineId: string, method: string): Promise<ActionExecuteFailure | null>;
  assertCurrent(context: ActionExecutorContext, machineId: string): Promise<void>;
  canControlEnvironment(serverId: string, environmentId: string, context: ActionExecutorContext): Promise<true | ActionExecuteFailure>;
}>): NonNullable<ActionExecutorDeps['machineServiceControl']> {
  return async ({ input: request, context, signal, approvalScope }) => {
    const denied = await input.admit(request.serverId, context, request.machineId, RPC_METHODS.MACHINES_SERVICE_CONTROL);
    if (denied) return denied;
    if (input.directMachineId !== request.machineId) return input.callMachineAction({
      machineId: request.machineId, serverId: request.serverId, method: RPC_METHODS.MACHINES_SERVICE_CONTROL,
      request, authority: context.authority, context, effectActionId: MACHINE_SERVICE_CONTROL_ACTION_ID, exactMachine: true,
      timeoutMs: null, ...(signal ? { signal } : {}),
    });
    if (!approvalScope) return { ok: false, errorCode: 'service_admission_unavailable', error: 'service_admission_unavailable' };
    const { withMachineServiceControlTarget } = await import('@/daemon/local/services/launch/machineServiceTarget');
    return withMachineServiceControlTarget({ request, machineId: input.directMachineId, serverId: input.serverId,
      approvalScope, ...(signal ? { signal } : {}), assertCurrent: () => input.assertCurrent(context, request.machineId) }, async handle => {
      if (handle.kind === 'environment') {
        const admitted = await input.canControlEnvironment(request.serverId, handle.environmentId, context);
        if (admitted !== true) return admitted;
      }
      if (!handle.controlNative || handle.kind === 'adopted' && !handle.capabilities[request.operation]) {
        return { kind: 'unsupported', reason: 'unsupported' };
      }
      const acceptance = context.operationAcceptance;
      if (!acceptance || acceptance.actionId !== MACHINE_SERVICE_CONTROL_ACTION_ID) {
        return { ok: false, errorCode: 'service_operation_unavailable', error: 'service_operation_unavailable',
          details: { reason: 'service_operation_admission_unavailable', remedy: 'reconnect_machine', retryable: true },
          failureCause: { phase: 'service.control.admission', errorClass: 'Error',
            errorCode: 'service_operation_admission_unavailable', httpStatus: null } };
      }
      await input.assertCurrent(context, request.machineId);
      return controlNativeServiceForHost({ handle, operation: request.operation, operationId: acceptance.operationId,
        context, ...(signal ? { signal } : {}) });
    });
  };
}
