import { validateWorkflowDefinition } from '../workflows/workflowValidationV1.js';
import type { RegistryWorkflowPublicationV1 } from './registryWorkflowPublicationV1.js';

/** Whether the frozen Workflow can be added as-is or finished in one recipient draft. */
export function readRegistryWorkflowSetupV1(payload: RegistryWorkflowPublicationV1): 'ready' | 'draft' | 'unavailable' {
  // The receiving editor can complete the root only. Every child must already be usable.
  if (payload.members?.some(member => !validateWorkflowDefinition(member.definition).valid)) return 'unavailable';
  return validateWorkflowDefinition(payload.definition).valid ? 'ready' : 'draft';
}
