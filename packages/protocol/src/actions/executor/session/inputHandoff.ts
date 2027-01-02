import { SESSION_INPUT_HANDOFF_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, type ActionId } from '../../actionIds.js';
import { projectActionExecuteFailure, type ActionExecuteFailure, type ActionExecuteResult } from '../../actionExecutionResult.js';
import { readMachineAvailabilityDiagnosticV1 } from '../../../machines/machineAccessV1.js';
import type { ActionHomeEquivalence } from '../coreInvocation.js';
import type { ActionExecutorContext, ActionExecutorDeps } from '../types.js';
import { completeActionResult } from '../resultProjection.js';
import { resolveActionSessionAddress, resolveActionSessionTargets } from '../sessionTargets.js';
import { projectSessionReferenceFailure } from '../sessionScope.js';
import { runSessionInputHandoffV1, resolveSessionInputHandoffSelectionV1,
  type SessionInputHandoffEffectV1 } from '../../../sessions/messages/runSessionInputHandoffV1.js';
import type { SessionInputHandoffInputV1 } from '../../../sessions/messages/sessionInputHandoffV1.js';
import type { ActionSessionAddressV1 } from '../../sessionAddressV1.js';
import { createConfirmedSessionSendClaimV1, isPresentUserHostInvocation } from '../../invocationAuthority.js';

/** Host-only handoff intent for the ordinary Send child. */
export const sessionInputEnqueue = Symbol('sessionInputEnqueue');

/** A handoff can carry an exact pre-effect refusal in its existing Action failure arm. */
export function isSessionInputHandoffOfflineRefusal(
  context: ActionExecutorContext | undefined,
  failure: Pick<ActionExecuteFailure, 'errorCode' | 'details'>,
): boolean {
  return context !== undefined && sessionInputEnqueue in context && context[sessionInputEnqueue] === 'handoff'
    && failure.errorCode === 'target_unavailable'
    && readMachineAvailabilityDiagnosticV1(failure.details)?.reason === 'machine_offline';
}

/** The Session owner orchestrates ordinary child Actions; it never inherits their consent. */
export async function executeSessionInputHandoffV1(args: Readonly<{
  input: SessionInputHandoffInputV1;
  context: ActionExecutorContext;
  deps: ActionExecutorDeps;
  sameHome: ActionHomeEquivalence;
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
  // An approval runs here as the person, yet the reviewed input keeps its requesting plugin.
  const reviewedPluginCaller = context.approvedActionReplay?.personDecision && isPresentUserHostInvocation(context)
    && context.approvedActionReplay.origin?.caller?.kind === 'plugin' ? context.approvedActionReplay.origin.caller : undefined;
  return completeActionResult(await runSessionInputHandoffV1(input, {
    send: ({ session, input: content, idempotencyKey }) => {
      let sendContext = { ...childContext, serverId: session.serverId, [sessionInputEnqueue]: 'handoff' as const };
      if (resolvedSession && content.attachments?.length && reviewedPluginCaller) {
        // The person reviewed the handoff input, which must name one exact Session and Home.
        const claim = createConfirmedSessionSendClaimV1(resolvedSession, args.sameHome);
        const presentUserSessionSend = claim(SESSION_INPUT_HANDOFF_ACTION_ID_V1, input, undefined);
        if (presentUserSessionSend) {
          sendContext = { ...sendContext, actionCaller: reviewedPluginCaller, authority: 'account_automation',
            surface: 'plugin', presentUserSessionSend };
        }
      }
      return child(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
        sessionId: session.sessionId, message: content.text,
        ...(sendContext.actionCaller?.kind === 'plugin' ? { idempotencyKey } : {}),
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
      } }, reviewedPluginCaller ? { ...childContext, actionCaller: reviewedPluginCaller } : childContext);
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
