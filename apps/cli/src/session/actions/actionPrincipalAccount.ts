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
  'externalActionExecutionAuthorization' | 'runtimeAccountId' | 'actionCaller' | 'actionRequestAttributionV1'> | undefined) {
  if (context?.actionCaller?.kind !== 'session') return null;
  const principalAccountId = readActionPrincipalAccountId(context);
  if (principalAccountId && context?.actionRequestAttributionV1?.requester?.accountId === principalAccountId) return null;
  return {
    ok: false as const, errorCode: 'client_not_available',
    error: 'This acts in the Session owner\u2019s open Happier app, so it runs only for a message the Session owner sent. Ask the Session owner to send this request.',
  };
}
