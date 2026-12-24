import type { ActionExecuteFailure, ActionExecutorContext, ActionId } from '@happier-dev/protocol';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';

/** Nothing the person chose is known here, so the defaults would decide in their place. */
export const UNREAD_ACCOUNT_SETTINGS_FAILURE: ActionExecuteFailure = Object.freeze({ ok: false, errorCode: 'server_unreachable',
  error: "Your settings couldn't be read from the Home. Try again when it answers." });

/** A change that still has to be decided here needs the person's choices: read now, or a stored copy. */
export function needsKnownAccountSettings(actionId: ActionId, context: Pick<ActionExecutorContext, 'bypassApprovals'> | undefined): boolean {
  if (context?.bypassApprovals) return false;
  // A plugin's own Action has no built-in definition, so it counts as a change here, as it does through `action.invoke`.
  const spec = findActionSpec(actionId);
  // Answering an Ask is the decision itself (`control`); the policy never asks about it.
  return spec?.sideEffectClass !== 'read' && spec?.sideEffectClass !== 'none' && !spec?.allowsUnreadSettings && !spec?.approvalPolicy?.control;
}
