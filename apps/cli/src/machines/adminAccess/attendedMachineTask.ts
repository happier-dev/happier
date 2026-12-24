import type { InteractiveSystemTaskContext } from '@happier-dev/cli-common/systemTasks/interactiveTaskKinds';
import { MachineSudoPasswordPromptV1Schema, type MachineSudoPasswordPromptV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { assertMachineSystemTaskResponseCurrent } from '@/capabilities/service';
import { getLiveSystemTasksRunnerAdapter } from '@/capabilities/systemTasks/liveSystemTasksRunner';
import type { MachineElevationDependencies } from './runElevatedEffect';

type LocalActionContext = NonNullable<RpcHandlerContext['localActionContext']>;
type AdmittedTask = Parameters<ReturnType<typeof getLiveSystemTasksRunnerAdapter>['startAdmitted']>[0];

/** The administrator's answer to the elevation owner's password question. */
export type MachineAttendance = Readonly<{ prompt: NonNullable<MachineElevationDependencies['prompt']> }>;

/**
 * Runs one admitted Machine operation's elevated work as its System Task: the operation shows the
 * administrator-password question while the work waits, and only a currently admitted manager answers it.
 */
export function startAttendedMachineTask(input: Readonly<{
  taskKind: 'machine.setup.apply.v1' | 'machine.setup.plan.v1';
  homeId: string;
  admission: NonNullable<RpcHandlerContext['machineAdmission']>;
  operationId: string;
  ownerUpdate: LocalActionContext['operationOwnerUpdate'];
  verifyCurrent(): Promise<boolean>;
  run(context: InteractiveSystemTaskContext, attendance: MachineAttendance): ReturnType<AdmittedTask['run']>;
}>) {
  const { admission, homeId, operationId, ownerUpdate, taskKind } = input;
  const { machineId, installationId } = admission;
  const publishTask = (task: Readonly<{ taskId: string }>, prompt?: MachineSudoPasswordPromptV1) => {
    ownerUpdate?.update({ domainRef: { kind: 'machineSetup', serverId: homeId, machineId,
      setupTask: { id: task.taskId, taskKind, ...(prompt ? { prompt } : {}) } } });
  };
  return getLiveSystemTasksRunnerAdapter().startAdmitted({ run: context => input.run(context, {
    prompt: question => context.prompt({ ...question, validateResponse: async authorization => {
      await assertMachineSystemTaskResponseCurrent(authorization, { admission, verifyCurrent: input.verifyCurrent });
      await question.validateResponse?.(authorization);
    } }),
  }) }, taskKind, { started: task => publishTask(task), prompt: (task, question) => {
    const data = question?.data;
    const prompt = question?.kind === 'sudo.password' && data && typeof data === 'object' && !Array.isArray(data)
      && 'machineId' in data && data.machineId === machineId
      && 'installationId' in data && data.installationId === installationId
      && 'operationId' in data && data.operationId === operationId
      ? MachineSudoPasswordPromptV1Schema.safeParse({ kind: question.kind,
          adminUsername: 'administratorUsername' in data ? data.administratorUsername : undefined }) : null;
    publishTask(task, prompt?.success ? prompt.data : undefined);
  } });
}

/** Waits for the task and withdraws it with the operation that owns it. */
export async function waitForAttendedMachineTask(task: Readonly<{ taskId: string }>, signal: AbortSignal) {
  const tasks = getLiveSystemTasksRunnerAdapter();
  const cancel = () => { void tasks.cancel(task); };
  signal.addEventListener('abort', cancel, { once: true });
  if (signal.aborted) cancel();
  try { return await tasks.wait(task); }
  finally { signal.removeEventListener('abort', cancel); }
}
