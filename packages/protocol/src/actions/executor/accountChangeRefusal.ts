import { readAccountChangeRefusalV1 } from '../actionRequestAttributionV1.js';
import type { ActionId } from '../actionIds.js';
import type { ActionExecutorContext } from './types.js';
import { getActionSpec } from '../actionSpecs.js';

/** The refusal another person's work gets for this Action, read from its own `changesAccount` answer. */
export function readActionAccountChangeRefusalV1(actionId: ActionId, input: unknown,
  context: (Parameters<typeof readAccountChangeRefusalV1>[0] & Pick<ActionExecutorContext, 'admittedWorkflowStepStart'>) | undefined): ReturnType<typeof readAccountChangeRefusalV1> {
  // The Run already fixed what this step starts with; its author, not whoever ran it, chose that.
  if (context?.admittedWorkflowStepStart === actionId) return null;
  const { changesAccount } = getActionSpec(actionId);
  return (typeof changesAccount === 'function' ? changesAccount(input) : changesAccount) ? readAccountChangeRefusalV1(context) : null;
}
