import { SESSION_INPUT_HANDOFF_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, type ActionId } from '../../actionIds.js';
import { projectActionExecuteFailure, type ActionExecuteResult } from '../../actionExecutionResult.js';
import type { ActionExecutorContext, ActionExecutorDeps } from '../types.js';
import { completeActionResult } from '../resultProjection.js';
import { resolveActionSessionAddress, resolveActionSessionTargets } from '../sessionTargets.js';
import { projectSessionReferenceFailure } from '../sessionScope.js';
import { runSessionInputHandoffV1, resolveSessionInputHandoffSelectionV1,
  type SessionInputHandoffEffectV1 } from '../../../sessions/messages/runSessionInputHandoffV1.js';
import { SessionInputHandoffInputV1Schema, type SessionInputHandoffInputV1 } from '../../../sessions/messages/sessionInputHandoffV1.js';
import type { ActionSessionAddressV1 } from '../../sessionAddressV1.js';

/** Host-only handoff intent for the ordinary Send child. */
export const sessionInputHandoffSend = Symbol('sessionInputHandoffSend');

/** The one existing Session a Send, or a handoff that names it, writes to; a press can mark only that Send. */
export function readPressedSessionDestinationV1(actionId: ActionId, input: unknown): string | undefined {
  if (!input || typeof input !== 'object') return undefined;
  if (actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1) {
    return 'sessionId' in input && typeof input.sessionId === 'string' ? input.sessionId : undefined;
  }
  if (actionId !== SESSION_INPUT_HANDOFF_ACTION_ID_V1) return undefined;
  const choice = SessionInputHandoffInputV1Schema.safeParse(input).data?.sessionChoice;
  const session = choice?.kind === 'existing' ? choice.session : undefined;
  return typeof session === 'string' ? session
    : session && 'addresses' in session && session.addresses.length === 1 ? session.addresses[0]?.sessionId : undefined;
}

/** The Session owner orchestrates ordinary child Actions; it never inherits their consent. */
export async function executeSessionInputHandoffV1(args: Readonly<{
  input: SessionInputHandoffInputV1;
  context: ActionExecutorContext;
  deps: ActionExecutorDeps;
  executeChild(actionId: ActionId, input: unknown, context: ActionExecutorContext): Promise<ActionExecuteResult>;
}>): Promise<ActionExecuteResult> {
  const { input, context, deps } = args;
  const compose = deps.sessionInputHandoffCompose;
  const nativeAuthor = deps.sessionInputHandoffAuthor;
  const prepareMedia = deps.sessionInputHandoffPrepareMedia;
  const selected = resolveSessionInputHandoffSelectionV1(input);
  let resolvedSession: ActionSessionAddressV1 | undefined;
  if (selected.destination?.kind === 'existing') {
    const sessionId = selected.destination.session;
    const resolved = await resolveActionSessionTargets(deps, {
      actionId: SESSION_INPUT_HANDOFF_ACTION_ID_V1, input: { sessionId },
      declaration: { field: 'sessionId', cardinality: 'one' }, context,
    });
    if (resolved && 'ok' in resolved) return resolved;
    if (resolved) resolvedSession = resolved.targets[0];
    else {
      const address = await resolveActionSessionAddress(deps, { sessionId }, context, SESSION_INPUT_HANDOFF_ACTION_ID_V1);
      if (address.kind !== 'unique') return projectSessionReferenceFailure(address);
      resolvedSession = address.address;
    }
  }
  // Existing child request identities are bounded and stable for this authored intent.
  // They also keep a retried create/send on the native owners' dedupe path.
  const childContext = { ...context, actionRequestId: input.idempotencyKey };
  const child = async <T>(actionId: ActionId, value: unknown, childCaller: ActionExecutorContext = childContext): Promise<SessionInputHandoffEffectV1<T>> => {
    const result = await args.executeChild(actionId, value, childCaller);
    if (!result.ok) return projectActionExecuteFailure(result);
    // Native Action outputs have already been validated by their canonical owner.
    return result as SessionInputHandoffEffectV1<T>;
  };
  return completeActionResult(await runSessionInputHandoffV1(input, {
    send: ({ session, input: content, idempotencyKey }) => {
      const sendContext = { ...childContext, serverId: session.serverId, [sessionInputHandoffSend]: true };
      return child(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
        sessionId: session.sessionId, message: content.text,
        ...(context.actionCaller?.kind === 'plugin' ? { idempotencyKey } : {}),
        ...(content.attachments?.length ? { attachments: content.attachments } : {}),
        ...(content.forgeEvidence ? { forgeEvidence: content.forgeEvidence } : {}),
      }, sendContext);
    },
    spawn: value => child('session.spawn_new', value),
    ...(prepareMedia ? { prepareMedia: source => prepareMedia({ source, context }) } : {}),
    author: async (seed, content, _signal, media) => {
      const composerSeed = { ...seed, prompt: content.text };
      if (!media) return child('session.authoring.open', { seed: {
        ...composerSeed,
        ...(content.attachments?.length ? { attachments: content.attachments } : {}),
        ...(content.forgeEvidence ? { forgeEvidence: content.forgeEvidence } : {}),
      } });
      if (!nativeAuthor) return { ok: false, errorCode: 'composerUnavailable', error: 'composerUnavailable' };
      // The parent already admitted native draft presentation with this private media occurrence.
      // A portable child request could not carry its custody through an approval replay.
      const result = await nativeAuthor({ input: { seed: composerSeed }, context, media });
      return 'ok' in result ? result : { ok: true, result };
    },
    ...(compose ? { compose: async (session, content, _signal, media) => {
      const result = await compose({ session, input: content, context, media });
      return typeof result === 'string' ? { ok: true as const, result } : result;
    } } : {}),
  }, { ...(resolvedSession ? { resolvedSession } : {}), ...(context.signal ? { signal: context.signal } : {}) }));
}
