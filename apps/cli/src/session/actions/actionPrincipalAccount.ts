import type { ActionExecutorContext } from '@happier-dev/protocol';

/** The Account an executing Action acts for: its admitted binding, else its runtime Account. */
export function readActionPrincipalAccountId(context: Pick<ActionExecutorContext,
  'externalActionExecutionAuthorization' | 'runtimeAccountId'> | undefined): string | undefined {
  return context?.externalActionExecutionAuthorization?.binding.accountId ?? context?.runtimeAccountId ?? undefined;
}

/**
 * An agent acts in a person's open App only on that person's own turn. In a shared Session a
 * contributor's message drives the same agent, under the same Account; the admitted turn names who sent it.
 */
export function readClientActionRequesterRefusal(context: Pick<ActionExecutorContext,
  'externalActionExecutionAuthorization' | 'runtimeAccountId' | 'actionCaller' | 'actionRequestAttributionV1' | 'nativeRealtimeInput'> | undefined) {
  if (context?.actionCaller?.kind !== 'session') return null;
  const principalAccountId = readActionPrincipalAccountId(context);
  if (principalAccountId && context?.actionRequestAttributionV1?.requester?.accountId === principalAccountId) return null;
  // While voice is open, a turn that names nobody may be the owner's speech or a goal someone else set.
  if (context.nativeRealtimeInput && !context.actionRequestAttributionV1?.requester) return {
    ok: false as const, errorCode: 'client_not_available',
    error: 'Voice can\u2019t do this yet: the agent doesn\u2019t report whether the Session owner\u2019s speech started this turn, and this acts in their open Happier app. Ask the Session owner to type the request as a message in this Session.',
  };
  return {
    ok: false as const, errorCode: 'client_not_available',
    error: 'This acts in the Session owner\u2019s open Happier app, so it runs only for a message the Session owner sent. Ask the Session owner to send this request.',
  };
}
