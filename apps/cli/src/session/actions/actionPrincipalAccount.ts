import type { ActionExecutorContext } from '@happier-dev/protocol';

/** The Account an executing Action acts for: its admitted binding, else its runtime Account. */
export function readActionPrincipalAccountId(context: Pick<ActionExecutorContext,
  'externalActionExecutionAuthorization' | 'runtimeAccountId'> | undefined): string | undefined {
  return context?.externalActionExecutionAuthorization?.binding.accountId ?? context?.runtimeAccountId ?? undefined;
}

type ClientActionRequesterContext = Pick<ActionExecutorContext,
  'externalActionExecutionAuthorization' | 'runtimeAccountId' | 'actionCaller' | 'actionRequestAttributionV1' | 'nativeRealtimeInput'>
  & Readonly<{ presentUserApproval?: Pick<NonNullable<ActionExecutorContext['presentUserApproval']>, 'decidingAccountId'> }>;

const OWNER_TURN_ONLY = {
  ok: false as const, errorCode: 'client_not_available',
  error: 'This acts in the Session owner\u2019s open Happier app, so it runs only for a message the Session owner sent. Ask the Session owner to send this request.',
};

const OWNER_SETTING_ONLY = {
  ok: false as const, errorCode: 'permission_denied',
  error: 'Only the Session owner can change their Happier settings or this Session\u2019s permission mode, agent mode or approval profile. A mode chosen with a message applies to that message only.',
};

/**
 * Work that names another person, such as their turn or a Workflow it started, and that the Session owner
 * didn't approve. Work that names nobody stays the Session owner's here.
 */
function isUnapprovedWorkForAnotherPerson(context: ClientActionRequesterContext | undefined): boolean {
  const requesterAccountId = context?.actionCaller?.kind === 'host' ? undefined : context?.actionRequestAttributionV1?.requester?.accountId;
  const principalAccountId = readActionPrincipalAccountId(context);
  if (!requesterAccountId || requesterAccountId === principalAccountId) return false;
  return !principalAccountId || context?.presentUserApproval?.decidingAccountId !== principalAccountId;
}

/** Another person's work reaches nothing in the Session owner's open App. */
export function readContributorClientActionRefusal(context: ClientActionRequesterContext | undefined) {
  return isUnapprovedWorkForAnotherPerson(context) ? OWNER_TURN_ONLY : null;
}

/**
 * The owner's Account settings, and the modes and approval profile saved on a Session, decide how the owner's
 * later work runs and how much it asks, so another person's work never changes them.
 */
export function readContributorOwnerSettingRefusal(context: ClientActionRequesterContext | undefined) {
  return isUnapprovedWorkForAnotherPerson(context) ? OWNER_SETTING_ONLY : null;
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
