import type { MachineSudoPasswordPromptV1 } from '../../machines/adminAccessV1.js';
import type { ActionOperationSnapshotV1, ManagedMachineBootstrapPromptV1 } from './v1.js';

export type ActionOperationSudoQuestionV1 = Readonly<{
  id: string;
  taskKind: 'machine.setup.plan.v1' | 'machine.setup.apply.v1' | 'machine.setup.remove.v1' | 'machine.reboot.v1';
  prompt: MachineSudoPasswordPromptV1;
}>;
export type ActionOperationTaskQuestionV1 = ActionOperationSudoQuestionV1 | Readonly<{
  id: string;
  taskKind: 'remote.ssh.bootstrapMachine.v1';
  prompt: Extract<ManagedMachineBootstrapPromptV1, { kind: 'ssh.trustHost' | 'ssh.replaceHostKey' }>;
}>;

/** Whether this operation waits for its person: a decision about reviewed steps, or an answer to its task's question. */
export function readActionOperationInterventionV1(snapshot: ActionOperationSnapshotV1): 'review' | 'attendance' | null {
  if (snapshot.state !== 'accepted' && snapshot.state !== 'running') return null;
  if (snapshot.setupReview || snapshot.observation?.kind === 'review_required') return 'review';
  return readActionOperationTaskQuestionV1(snapshot) ? 'attendance' : null;
}

/** The operation publishes only the finite task's current, nonsecret question identity. */
export function readActionOperationTaskQuestionV1(snapshot: ActionOperationSnapshotV1): ActionOperationTaskQuestionV1 | null {
  if (snapshot.state !== 'accepted' && snapshot.state !== 'running') return null;
  const domain = snapshot.domainRef;
  if ((domain?.kind === 'machineSetup' || domain?.kind === 'machineReboot')
    && domain.machineId === snapshot.scope.machineId) {
    const task = domain.kind === 'machineSetup' ? domain.setupTask : domain.task;
    return task?.prompt ? { id: task.id, taskKind: task.taskKind, prompt: task.prompt } : null;
  }
  const bootstrapTask = domain?.kind === 'managedMachine' ? domain.bootstrapTask
    : domain?.kind === 'systemTask' ? domain : undefined;
  const prompt = bootstrapTask?.prompt;
  if (!bootstrapTask || (prompt?.kind !== 'ssh.trustHost' && prompt?.kind !== 'ssh.replaceHostKey')) return null;
  return { id: bootstrapTask.id, taskKind: bootstrapTask.taskKind, prompt };
}
