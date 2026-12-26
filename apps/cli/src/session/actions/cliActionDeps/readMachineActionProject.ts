import type { ActionExecutorContext } from '@happier-dev/protocol';

/** The enrolled step's Project was opened on this Machine. Its signed target only names the Machine. */
export function readMachineActionProject(context: ActionExecutorContext) {
  const target = context.externalActionTarget;
  if (target?.kind !== 'machine') return undefined;
  const signed = context.externalActionExecutionAuthorization?.binding;
  const project = signed && 'authentication' in signed && signed.enrolledWorkflowRunStep
    ? context.workflowStartProject
    : target.project;
  return project?.machineId === target.machineId ? project : undefined;
}
