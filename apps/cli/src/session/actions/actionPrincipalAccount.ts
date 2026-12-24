import type { ActionExecutorContext } from '@happier-dev/protocol';
import { isUnapprovedWorkForAnotherPersonV1, readActionPrincipalAccountIdV1 as readActionPrincipalAccountId } from '@happier-dev/protocol/actions/actionRequestAttributionV1';

export { readActionPrincipalAccountId };

type ClientActionRequesterContext = Pick<ActionExecutorContext,
  'externalActionExecutionAuthorization' | 'runtimeAccountId' | 'actionCaller' | 'actionRequestAttributionV1' | 'nativeRealtimeInput'>
  & Readonly<{ presentUserApproval?: Pick<NonNullable<ActionExecutorContext['presentUserApproval']>, 'decidingAccountId'> }>;

const OWNER_TURN_ONLY = {
  ok: false as const, errorCode: 'client_not_available',
  error: 'This acts in the Session owner\u2019s open Happier app, so it runs only for a message the Session owner sent. Ask the Session owner to send this request. An ordinary message in the Session is enough.',
};

/** Another person's work reaches nothing in the Session owner's open App. */
export function readContributorClientActionRefusal(context: ClientActionRequesterContext | undefined) {
  return isUnapprovedWorkForAnotherPersonV1(context) ? OWNER_TURN_ONLY : null;
}

/**
 * An agent acts in a person's open App only on that person's own turn. In a shared Session a
 * contributor's message drives the same agent, under the same Account; the admitted turn names who sent it.
 */
export function readClientActionRequesterRefusal(context: ClientActionRequesterContext | undefined) {
  if (context?.actionCaller?.kind !== 'session') return null;
  const principalAccountId = readActionPrincipalAccountId(context);
  if (principalAccountId && context?.actionRequestAttributionV1?.requester?.accountId === principalAccountId) return null;
  // While voice is open, a turn that names nobody may be the owner's speech or a goal someone else set.
  if (context.nativeRealtimeInput && !context.actionRequestAttributionV1?.requester) return {
    ok: false as const, errorCode: 'client_not_available',
    error: 'Voice can\u2019t do this yet: the agent doesn\u2019t report whether the Session owner\u2019s speech started this turn, and this acts in their open Happier app. Ask the Session owner to type the request as a message in this Session.',
  };
  return OWNER_TURN_ONLY;
}
