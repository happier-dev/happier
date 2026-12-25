import { readAccountChangeRefusalV1, readCommitNameRefusalV1, readHostingAccountRefusalV1 } from '../actionRequestAttributionV1.js';
import { takesScmPersonNameV1, writesScmPersonNameV1, type ActionId } from '../actionIds.js';
import type { ActionExecutorContext, ActionExecutorDeps } from './types.js';
import { getActionSpec } from '../actionSpecs.js';
import { readsAccountContentV1 } from './accountReads.js';
import { isScmHostingCredentialRpcMethod } from '../scmGitActionSpecs.js';
import { isScmHostingOperationRootActionV1 } from '../scmHostingActionIdsV1.js';

/** Why another person's work is refused this Action: it signs in at a hosting service, writes a name into a commit, or changes the Account. */
function readOtherPersonLimitV1(actionId: ActionId, input: unknown): typeof readAccountChangeRefusalV1 | null {
  if (isScmHostingCredentialRpcMethod(actionId) || isScmHostingOperationRootActionV1(actionId)) return readHostingAccountRefusalV1;
  if (writesScmPersonNameV1(actionId, input)) return readCommitNameRefusalV1;
  const { changesAccount } = getActionSpec(actionId);
  return (typeof changesAccount === 'function' ? changesAccount(input) : changesAccount) ? readAccountChangeRefusalV1 : null;
}

/** Whether another person's work is refused this Action. */
export function isRefusedForAnotherPersonV1(actionId: ActionId, input: unknown): boolean {
  return readOtherPersonLimitV1(actionId, input) !== null;
}

/** The refusal another person's work gets for this Action: it would sign in at a hosting service, sign a commit, or its own `changesAccount` answer. */
export function readActionAccountChangeRefusalV1(actionId: ActionId, input: unknown,
  context: (Parameters<typeof readAccountChangeRefusalV1>[0] & Pick<ActionExecutorContext, 'admittedWorkflowStepStart'>) | undefined): ReturnType<typeof readAccountChangeRefusalV1> {
  // The Run already fixed what this step starts with; its author, not whoever ran it, chose that.
  if (context?.admittedWorkflowStepStart === actionId) return null;
  return readOtherPersonLimitV1(actionId, input)?.(context) ?? null;
}

/** Another person's commit from their turn: the request says which message of whom asked, the Machine opens its name. Null: this Action doesn't take one. */
export async function nameRequesterCommitV1(actionId: ActionId, input: unknown, context: ActionExecutorContext,
  hasGitIdentity: ActionExecutorDeps['hasRequesterGitIdentity']): Promise<Readonly<{ input: unknown }> | NonNullable<ReturnType<typeof readCommitNameRefusalV1>> | null> {
  const refusal = takesScmPersonNameV1(actionId, input) ? readCommitNameRefusalV1(context) : null;
  const cause = context.actionRequestAttributionV1;
  const accountId = cause?.requester?.accountId;
  if (!refusal || !accountId) return refusal;
  const turn = context.defaultSessionId ? { sessionId: context.defaultSessionId, accountId, messageId: cause.requestRef } : null;
  if (!turn || !await hasGitIdentity?.(turn, context.signal)) return { ...refusal,
    error: 'This writes a commit or stash, which carries a person\u2019s name, and Happier has none for you. The changes stay in the files. Set your name and email under Settings, Source control, Git identity, then send your message again.' };
  const { gitIdentity: _authored, ...rest } = input !== null && typeof input === 'object' ? input as Record<string, unknown> : {};
  return { input: { ...rest, gitIdentityOfTurn: turn } };
}

/** The same refusal for a read that answers with the Account's own content from outside this Session. */
export function readActionAccountReadRefusalV1(actionId: ActionId, input: unknown, context: ActionExecutorContext): ReturnType<typeof readAccountChangeRefusalV1> {
  const refusal = readAccountChangeRefusalV1(context);
  return refusal && readsAccountContentV1(actionId, input, context) ? refusal : null;
}
