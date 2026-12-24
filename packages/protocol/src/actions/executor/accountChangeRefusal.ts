import { readAccountChangeRefusalV1, readCommitNameRefusalV1, readHostingAccountRefusalV1 } from '../actionRequestAttributionV1.js';
import { writesScmPersonNameV1, type ActionId } from '../actionIds.js';
import type { ActionExecutorContext } from './types.js';
import { getActionSpec } from '../actionSpecs.js';
import { readsAccountContentV1 } from './accountReads.js';
import { isScmHostingCredentialRpcMethod } from '../scmGitActionSpecs.js';
import { isScmHostingOperationRootActionV1 } from '../scmHostingActionIdsV1.js';

/** The refusal another person's work gets for this Action: it would sign in at a hosting service, sign a commit, or its own `changesAccount` answer. */
export function readActionAccountChangeRefusalV1(actionId: ActionId, input: unknown,
  context: (Parameters<typeof readAccountChangeRefusalV1>[0] & Pick<ActionExecutorContext, 'admittedWorkflowStepStart'>) | undefined): ReturnType<typeof readAccountChangeRefusalV1> {
  // The Run already fixed what this step starts with; its author, not whoever ran it, chose that.
  if (context?.admittedWorkflowStepStart === actionId) return null;
  if (isScmHostingCredentialRpcMethod(actionId) || isScmHostingOperationRootActionV1(actionId)) return readHostingAccountRefusalV1(context);
  if (writesScmPersonNameV1(actionId, input)) return readCommitNameRefusalV1(context);
  const { changesAccount } = getActionSpec(actionId);
  return (typeof changesAccount === 'function' ? changesAccount(input) : changesAccount) ? readAccountChangeRefusalV1(context) : null;
}

/** The same refusal for a read that answers with the Account's own content from outside this Session. */
export function readActionAccountReadRefusalV1(actionId: ActionId, input: unknown, context: ActionExecutorContext): ReturnType<typeof readAccountChangeRefusalV1> {
  const refusal = readAccountChangeRefusalV1(context);
  return refusal && readsAccountContentV1(actionId, input, context) ? refusal : null;
}
