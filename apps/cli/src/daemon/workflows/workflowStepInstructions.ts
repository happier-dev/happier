import { EXECUTION_RUN_TASK_INSTRUCTIONS_MAX_CHARS } from '@happier-dev/protocol/execution/runs/startRequest';
import { renderSessionRoleBlockV1 } from '@happier-dev/protocol/prompts/roles/renderSessionRoleBlockV1';
import type { WorkflowAcceptedAuthorizationV1, WorkflowMaterializedLeafV1 } from '@happier-dev/protocol/workflows';
import type { MaterializedWorkflowStepInput } from './input';
import { describeWorkflowCallerLimits } from './workflowActionContext';

export function renderWorkflowRoleInstructions(
  role: WorkflowMaterializedLeafV1['role'],
  authorization: WorkflowAcceptedAuthorizationV1,
  writesIntoExistingSession = false,
): string | undefined {
  const limits = writesIntoExistingSession ? undefined : describeWorkflowCallerLimits(authorization);
  return [role && renderSessionRoleBlockV1({ role, source: 'workflow_step', originKind: 'run_step' }), limits]
    .filter(Boolean).join('\n\n') || undefined;
}

export function withWorkflowRoleInstructions(text: string, roleInstructions?: string): string {
  return roleInstructions ? `${roleInstructions}\n\n${text}` : text;
}

export function renderWorkflowRunStartInstructions(
  input: MaterializedWorkflowStepInput,
  roleInstructions?: string,
  requiredSuffix?: string,
): string | null {
  const render = (text: string) => {
    const prompt = withWorkflowRoleInstructions(text, roleInstructions);
    return requiredSuffix ? `${prompt}\n\n${requiredSuffix}` : prompt;
  };
  const text = input.renderedText ?? render(input.text);
  const characters = text.trim().length;
  if (characters <= EXECUTION_RUN_TASK_INSTRUCTIONS_MAX_CHARS) return text;
  if (input.renderedText !== undefined) return null;
  const requiredCharacters = characters - input.text.trim().length;
  const compacted = input.compactForInstructions?.(EXECUTION_RUN_TASK_INSTRUCTIONS_MAX_CHARS - requiredCharacters);
  return compacted == null ? null : render(compacted);
}
