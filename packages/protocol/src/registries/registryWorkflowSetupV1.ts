import { validateWorkflowDefinition } from '../workflows/workflowValidationV1.js';
import type { RegistryWorkflowPublicationV1 } from './registryWorkflowPublicationV1.js';

/** Whether the frozen Workflow can be added as-is or finished in one recipient draft. */
export function readRegistryWorkflowSetupV1(payload: RegistryWorkflowPublicationV1): 'ready' | 'draft' | 'unavailable' {
  if (validateWorkflowDefinition(payload.definition).valid
      && !(payload.members ?? []).some(member => !validateWorkflowDefinition(member.definition).valid)) return 'ready';
  return payload.members?.length || payload.prompts?.length ? 'unavailable' : 'draft';
}
