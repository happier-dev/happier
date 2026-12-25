import type { WorkflowDefinitionSavedByV1 } from './workflowDefinitionV1.js';

/**
 * Whether the owner or their own Agent saved these versions. Somebody else with access may have changed a shared Workflow,
 * so a missing name counts as somebody else's. `by: 'person'` leaves out what the Agent saved: only the owner's own choice counts.
 */
export function isWorkflowVersionOfOwnerV1(
  savedBy: Iterable<WorkflowDefinitionSavedByV1 | null | undefined>,
  ownerAccountId: string | null | undefined,
  by?: 'person',
): boolean {
  return Boolean(ownerAccountId) && [...savedBy].every(saved => saved?.accountId === ownerAccountId && (!by || saved?.kind === by));
}
