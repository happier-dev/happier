import { prepareEditableWorkflowDefinitionV1 } from '../workflows/workflowDefinitionRunWhenV1.js';
import type { WorkflowDefinitionV1 } from '../workflows/workflowV1.js';
import { validateWorkflowDefinition } from '../workflows/workflowValidationV1.js';
import type { RegistryWorkflowPublicationV1 } from './registryWorkflowPublicationV1.js';

type RegistryWorkflowSetup = 'ready' | 'draft' | 'unavailable'
  | NonNullable<ReturnType<typeof prepareEditableWorkflowDefinitionV1>['editability']>;

/** Whether the frozen Workflow can be added as-is or finished in one recipient draft. */
export function readRegistryWorkflowSetupV1(
  payload: RegistryWorkflowPublicationV1,
  recipientDefinition?: WorkflowDefinitionV1,
): RegistryWorkflowSetup {
  const root = prepareEditableWorkflowDefinitionV1(payload.definition);
  if (root.editability) return root.editability;

  // The receiving editor can complete the root only. Every child must already be usable.
  let memberNeedsSetup = false;
  for (const member of payload.members ?? []) {
    const prepared = prepareEditableWorkflowDefinitionV1(member.definition);
    if (prepared.editability) return prepared.editability;
    if (!validateWorkflowDefinition(prepared.definition).valid) memberNeedsSetup = true;
  }
  const recipient = recipientDefinition !== undefined && recipientDefinition !== payload.definition
    ? prepareEditableWorkflowDefinitionV1(recipientDefinition) : root;
  if (recipient.editability) return recipient.editability;
  if (memberNeedsSetup) return 'unavailable';
  return validateWorkflowDefinition(recipient.definition).valid ? 'ready' : 'draft';
}
