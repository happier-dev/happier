import type { WorkflowDefinitionSavedByV1 } from './workflowDefinitionV1.js';

/**
 * Whether the owner or their own Agent saved these versions. Somebody else with access may have changed a shared Workflow,
 * so a missing name counts as somebody else's.
 */
export function isWorkflowVersionOfOwnerV1(
  savedBy: Iterable<WorkflowDefinitionSavedByV1 | null | undefined>,
  ownerAccountId: string | null | undefined,
): boolean {
  return Boolean(ownerAccountId) && [...savedBy].every(saved => saved?.accountId === ownerAccountId);
}
