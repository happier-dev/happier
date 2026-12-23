import { readAccountChangeRefusalV1 } from '../actionRequestAttributionV1.js';
import type { ActionId } from '../actionIds.js';
import { getActionSpec } from '../actionSpecs.js';

/** The refusal another person's work gets for this Action, read from its own `changesAccount` answer. */
export function readActionAccountChangeRefusalV1(actionId: ActionId, input: unknown,
  context: Parameters<typeof readAccountChangeRefusalV1>[0]): ReturnType<typeof readAccountChangeRefusalV1> {
  const { changesAccount } = getActionSpec(actionId);
  return (typeof changesAccount === 'function' ? changesAccount(input) : changesAccount) ? readAccountChangeRefusalV1(context) : null;
}
