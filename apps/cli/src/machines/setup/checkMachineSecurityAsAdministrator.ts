import { MachineSudoPasswordPromptV1Schema, type MachineSudoPasswordPromptV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { getLiveSystemTasksRunnerAdapter } from '@/capabilities/systemTasks/liveSystemTasksRunner';
import { assertMachineSystemTaskResponseCurrent } from '@/capabilities/service';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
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
  const { machineId, installationId } = admission;
  const operationId = context.operationAcceptance?.operationId ?? context.actionRequestId;
  const fail = (code: string, details?: unknown): ActionExecuteFailure => ({ ok: false, errorCode: code, error: code,
    ...(details === undefined ? {} : { details }) });
  if (!operationId) return fail('machine_setup_operation_unavailable');
  if (signal.aborted) return fail('cancelled');

  const taskKind = 'machine.setup.plan.v1';
  const tasks = getLiveSystemTasksRunnerAdapter();
  type CheckResult = Awaited<ReturnType<typeof checkElevatedMachineSecurity>>;
  let result: CheckResult | undefined;
  const publishTask = (id: string, prompt?: MachineSudoPasswordPromptV1) => {
    context.operationOwnerUpdate?.update({ domainRef: { kind: 'machineSetup', serverId: homeId, machineId,
      setupTask: { id, taskKind, ...(prompt ? { prompt } : {}) } } });
  };
  const task = await tasks.startAdmitted({ run: async taskContext => {
    result = await checkElevatedMachineSecurity({ machineId, operationId,
      signal: taskContext.signal ? AbortSignal.any([signal, taskContext.signal]) : signal,
    }, { ...elevation, emit: taskContext.emit, prompt: question => taskContext.prompt({
      ...question, validateResponse: async authorization => {
        await assertMachineSystemTaskResponseCurrent(authorization, { admission, verifyCurrent: elevation.verifyCurrent });
        await question.validateResponse?.(authorization);
      },
    }) });
    return { operationId };
  } }, taskKind, {
    started: task => publishTask(task.taskId),
    prompt: (task, question) => {
      const data = question?.data;
      const prompt = question?.kind === 'sudo.password' && data && typeof data === 'object'
        && 'machineId' in data && data.machineId === machineId
        && 'installationId' in data && data.installationId === installationId
        && 'operationId' in data && data.operationId === operationId
        ? MachineSudoPasswordPromptV1Schema.safeParse({ kind: question.kind,
          adminUsername: 'administratorUsername' in data ? data.administratorUsername : undefined }) : undefined;
      publishTask(task.taskId, prompt?.success ? prompt.data : undefined);
    },
  });
  const cancel = () => { void tasks.cancel(task); };
  signal.addEventListener('abort', cancel, { once: true });
  if (signal.aborted) cancel();
  try {
    const settled = await tasks.wait(task);
    if (result?.outcome === 'checked') return { ok: true, host: result.security };
    if (result?.outcome === 'not_applied') return fail(result.reasonCode, result);
    if (result?.outcome === 'needs_attendance') return fail('needs_attendance', result);
    if (result?.outcome === 'outcome_unknown') return fail('outcome_unknown', result);
    return settled.ok ? fail('machine_setup_operation_unavailable') : fail(settled.error.code);
  } finally { signal.removeEventListener('abort', cancel); }
}
