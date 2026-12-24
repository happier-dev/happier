import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { startAttendedMachineTask, waitForAttendedMachineTask } from '../adminAccess/attendedMachineTask';
import { checkElevatedMachineSecurity, type MachineElevationDependencies } from '../adminAccess/runElevatedEffect';
import type { NativeMachineSecurityObservation } from '../security/observeNativeMachineSecurity';

export async function checkMachineSecurityAsAdministrator(input: Readonly<{
  homeId: string;
  admission: NonNullable<RpcActionExecutorContext['machineAdmission']>;
  context: RpcActionExecutorContext;
  elevation: MachineElevationDependencies;
  signal: AbortSignal;
}>): Promise<{ ok: true; host: NativeMachineSecurityObservation } | ActionExecuteFailure> {
  const { admission, context, elevation, homeId, signal } = input;
  const { machineId } = admission;
  const operationId = context.operationAcceptance?.operationId ?? context.actionRequestId;
  const fail = (code: string, details?: unknown): ActionExecuteFailure => ({ ok: false, errorCode: code, error: code,
    ...(details === undefined ? {} : { details }) });
  if (!operationId) return fail('machine_setup_operation_unavailable');
  if (signal.aborted) return fail('cancelled');

  type CheckResult = Awaited<ReturnType<typeof checkElevatedMachineSecurity>>;
  let result: CheckResult | undefined;
  const task = await startAttendedMachineTask({ taskKind: 'machine.setup.plan.v1', homeId, admission, operationId,
    ownerUpdate: context.operationOwnerUpdate, verifyCurrent: elevation.verifyCurrent,
    run: async (taskContext, attendance) => {
      result = await checkElevatedMachineSecurity({ machineId, operationId,
        signal: taskContext.signal ? AbortSignal.any([signal, taskContext.signal]) : signal,
      }, { ...elevation, ...attendance, emit: taskContext.emit });
      return { operationId };
    } });
  const settled = await waitForAttendedMachineTask(task, signal);
  if (result?.outcome === 'checked') return { ok: true, host: result.security };
  if (result?.outcome === 'not_applied') return fail(result.reasonCode, result);
  if (result?.outcome === 'needs_attendance') return fail('needs_attendance', result);
  if (result?.outcome === 'outcome_unknown') return fail('outcome_unknown', result);
  return settled.ok ? fail('machine_setup_operation_unavailable') : fail(settled.error.code);
}
