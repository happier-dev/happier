import { EXECUTION_RUN_ENSURE_OR_START_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1, isAgentCurrentSessionPermissionActionIdV1, isWorkflowReviewSessionScopeAction, SESSION_OPEN_ACTION_ID_V1, SESSION_TURN_CANCEL_ACTION_ID_V1, type ActionId } from '../actionIds.js';
import type { ActionSpec } from '../specs/definition.js';
import { isOriginlessPrivateAccountWorkflowInvocationV1 } from '../invocationAuthority.js';
import { isSessionStateFieldActionId } from '../sessionStateFieldActions.js';
import { isUnapprovedWorkForAnotherPersonV1, readAccountChangeRefusalV1 } from '../actionRequestAttributionV1.js';
import { normalizeSessionTargetV1, type SessionTargetV1 } from '../sessionTargetV1.js';
import { readRecord } from '../../inputs/inputRecords.js';
import type { ActionContextualDefaults } from '../contextualDefaults.js';
import { resolveActionAgentStartContextV1 } from './agentStartAdmission.js';
import { readActionCallerLedSubtreeSessionIds } from './sessionLedSubtree.js';
import type { ActionExecuteFailure, ActionExecutorContext, ActionExecutorDeps } from './types.js';
import type { ActionCurrentSessionScopeFailureDetailsV1 } from '../actionExecutionResult.js';
import type { AgentStartContextV1 } from '../../account/settings/admitAgentStartV1.js';
import { isWorkflowSessionScopeTargetV1 } from '../../workflows/workflowSessionScopeV1.js';
import { resolveActionWorkflowSessionScopeV1 } from './workflowSessionScope.js';
import { areServerProfileIdentifiersEquivalent } from '../../features/payload/capabilities/serverIdentityCapabilities.js';
import { SessionInputSourceSessionV1Schema } from '../../sessions/messages/sessionInputAdmission.js';
import { DiscussionDetailsResultV1Schema, DiscussionReadResultV1Schema } from '../../discussions/actions.js';
import { isSessionBoardActionIdV1 } from '../../sessions/board/actionIds.js';
import { isHeadlessSessionOpenResumeInputV1 } from '../sessionOpenDestination.js';
import { VOICE_CONVERSATION_LIST_ACTION_ID_V1 } from '../voiceConversationActionIdsV1.js';

/** An addressed source read consumes current Discussion disclosure admission, never its anchor alone. */
async function admitsAddressedDiscussionSourceRead(
  actionId: ActionId,
  input: Readonly<Record<string, unknown>>,
  context: ActionExecutorContext,
  discussionAction: ActionExecutorDeps['discussionAction'],
): Promise<boolean> {
  if (actionId !== 'session.transcript.get' || !discussionAction
    || context.actionCaller?.kind !== 'session') return false;
  const source = SessionInputSourceSessionV1Schema.safeParse(context.sessionInputSource);
  if (!source.success || !source.data.sourceInputId || !source.data.discussionAddressing
    || source.data.sourceSessionId !== context.defaultSessionId
    || source.data.sourceSessionId !== context.actionCaller.sessionId
    || source.data.discussionAddressing.participantSessionId !== source.data.sourceSessionId) return false;
  const addressing = source.data.discussionAddressing;
  const sameHome = (serverId: string) => areServerProfileIdentifiersEquivalent(serverId, context.serverId,
    id => id === context.serverId || id === context.serverIdentityId ? context.serverIdentityId : null);
  try {
    const details = DiscussionDetailsResultV1Schema.safeParse(await discussionAction({ actionId: 'discussion.get',
      input: { discussionId: addressing.discussionId }, context, ...(context.signal ? { signal: context.signal } : {}) }));
    if (!details.success || !sameHome(details.data.serverId) || details.data.discussion.id !== addressing.discussionId) return false;
    const anchor = details.data.discussion.anchor;
    // The admitted ordinary Session grant covers its transcript, not only the
    // quoted message. A Session-only navigation anchor still supplies no source authority.
    if (anchor?.kind !== 'session' || anchor.sessionId !== input.sessionId || !anchor.messageId) return false;
    // The exact question read rechecks grants, keys and the complete source →
    // runtime audience at the existing server owner. A metadata link is not proof.
    const read = DiscussionReadResultV1Schema.safeParse(await discussionAction({ actionId: 'discussion.read',
      input: { discussionId: addressing.discussionId, messageId: addressing.messageId, throughSeq: addressing.throughSeq },
      context, ...(context.signal ? { signal: context.signal } : {}) }));
    return read.success && sameHome(read.data.serverId) && read.data.discussionId === addressing.discussionId
      && !read.data.incomplete && read.data.messageSeq <= addressing.throughSeq && read.data.messages.length === 1
      && read.data.messages[0]?.id === addressing.messageId && read.data.messages[0].seq <= addressing.throughSeq
      && read.data.messages[0].content !== null;
  } catch { return false; }
}

export { ActionCurrentSessionScopeFailureDetailsV1Schema, type ActionCurrentSessionScopeFailureDetailsV1 } from '../actionExecutionResult.js';

export function isAutonomousSessionListSurface(surface: unknown): boolean {
  return surface === 'agent' || surface === 'mcp' || surface === 'plugin';
}

/** Selects Home's requester Session corpus for Account-backed Agent Actions. */
export function usesRequesterSessionCorpus(context: ActionExecutorContext, requestedRoot?: unknown): boolean {
  if (context.surface !== 'agent' || context.sessionListAccess !== undefined) return false;
  // Normalizing a Session caller to the Agent surface preserves its host's corpus.
  const caller = context.actionCaller;
  if (caller?.kind !== 'workflowRun') return true;
  // The Workflow step names the exact root Session. Home checks access to it for this Account.
  return typeof requestedRoot === 'string' && requestedRoot.trim().length > 0
    && isOriginlessPrivateAccountWorkflowInvocationV1(context);
}

/** Input fields that address a Happier Session. Browser, provider and imported sessions carry their own field names. */
const sessionField = /^(?!browser|remote|native|control|vendor|external|expected|(?:commit|chat)?[Pp]rovider)(?:session|boundSession|lifetimeSession|sourceSession|targetSession|[A-Za-z]*[Ss]ession(?:Ids?|Ref))$/u;

/** The exact Sessions this input names; null when it asks for Sessions by relation or search instead. */
export function readNamedSessionIds(input: unknown, named = new Set<string>(), addressed = false): ReadonlySet<string> | null {
  if (typeof input === 'string') {
    if (addressed && input.trim()) {
      let target: SessionTargetV1;
      try { target = normalizeSessionTargetV1(input); } catch { return null; }
      if (typeof target === 'string') named.add(target);
      else if (target.selector !== 'self' && target.selector !== 'workers') return null;
    }
    return named;
  }
  if (!input || typeof input !== 'object') return named;
  if (Array.isArray(input)) return input.every(item => readNamedSessionIds(item, named, addressed)) ? named : null;
  const selector = addressed && 'selector' in input ? input.selector : undefined;
  if (selector !== undefined && selector !== 'self' && selector !== 'workers' && selector !== 'sessions') return null;
  return Object.entries(input).every(([field, value]) => readNamedSessionIds(value, named,
    sessionField.test(field) || (selector !== undefined && field === 'of'))) ? named : null;
}

const startsRun = (actionId: ActionId) => actionId === EXECUTION_RUN_START_ACTION_ID_V1 || actionId === EXECUTION_RUN_ENSURE_OR_START_ACTION_ID_V1;

/** The same answer for a record whose own Session its owner has just read. One without a Session is the Account's. */
export async function readOtherPersonRecordRefusal(
  sessionId: string | null | undefined,
  context: ActionExecutorContext,
  deps: Parameters<typeof resolveOtherPersonSessionScopeFailure>[3],
): Promise<ActionExecuteFailure | null> {
  const refusal = readAccountChangeRefusalV1(context);
  if (!refusal || !sessionId) return refusal;
  return await resolveOtherPersonSessionScopeFailure('session.status.get', { sessionId }, context, deps);
}

/** The Session this work belongs to; a Workflow's is the one that started it. */
export function readOwnSessionId(context: ActionExecutorContext): string {
  const starter = context.actionCaller?.kind === 'workflowRun' ? context.actionCaller.authorization?.principal : undefined;
  return (starter?.kind === 'session' ? starter.sessionId : context.defaultSessionId)?.trim() ?? '';
}

/** Work another person asked for stays in this Session and the ones it leads; the Account's other Sessions are its owner's. */
export async function resolveOtherPersonSessionScopeFailure(
  actionId: ActionId,
  input: unknown,
  context: ActionExecutorContext,
  deps: Pick<ActionExecutorDeps, 'resolveAgentStartContext' | 'sessionList' | 'sessionRead' | 'discussionAction'>,
): Promise<ActionExecuteFailure | null> {
  const refusal = readAccountChangeRefusalV1(context);
  if (!refusal) return null;
  // The trusted Run observer scopes this narrow read to the admitted Run and its requester.
  if (actionId === 'execution.run.list' && context.sessionAroundRunOptions && context.runtimeRunId) return null;
  const workflow = context.actionCaller?.kind === 'workflowRun' ? context.actionCaller : undefined;
  // The admitted Review corpus is this step's scope and is checked where its Sessions are resolved.
  if (workflow && isWorkflowReviewSessionScopeAction(actionId)) return null;
  const ownSessionId = readOwnSessionId(context);
  const fields = readRecord(input);
  // A detached Run belongs to no Session. A Workflow reads the ones its own steps started.
  if (!workflow && actionId.startsWith('execution.run.') && !startsRun(actionId) && (fields.sessionId === null || readRecord(fields.target).kind === 'detached')) return refusal;
  // A title can match any Session, and a wrapped Action's own operands are checked once they are resolved.
  if (actionId === SESSION_OPEN_ACTION_ID_V1 && typeof fields.sessionTitle === 'string') return refusal;
  const named = readNamedSessionIds(actionId === 'action.invoke' ? { ...fields, input: undefined }
    : actionId === 'session.targets.resolve' ? { sessionId: fields.target } : input);
  if (!named) return refusal;
  const origin = context.actionRequestAttributionV1?.origin;
  const answered = (actionId === 'session.message.send' || actionId === 'session.message.reply') && origin?.kind === 'session'
    ? origin.session.sessionId : undefined;
  const others = [...named].filter(sessionId => sessionId !== ownSessionId && sessionId !== answered);
  if (!others.length) return null;
  if (!ownSessionId) return refusal;
  const led = await readActionCallerLedSubtreeSessionIds(deps, { ...context, defaultSessionId: ownSessionId }, undefined, others);
  if (context.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
  if (!led) return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
    details: { cause: 'subtree_observation_unavailable', retryable: true } };
  if (others.every(sessionId => led.has(sessionId))) return null;
  return await admitsAddressedDiscussionSourceRead(actionId, fields, context, deps.discussionAction) ? null : refusal;
}

/** Lifecycle Actions that retain the caller identity for Stop and Archive policy. */
export function isLedSubtreeSessionLifecycleActionId(actionId: string): actionId is 'session.stop' | 'session.archive' | 'session.unarchive' {
  return actionId === 'session.stop' || actionId === 'session.archive' || actionId === 'session.unarchive';
}

/** A headless `session.open` Resume (the spec's one definition). It drives the Session's own Machine. */
export function isHeadlessSessionResumeInputV1(actionId: string, input: unknown): boolean {
  return actionId === SESSION_OPEN_ACTION_ID_V1 && isHeadlessSessionOpenResumeInputV1(input);
}

/**
 * A plugin surface is a presentation, not an origin.
 *
 * The mounted dispatcher stamps list-only read scope while retaining the
 * plugin's automation authority. Autonomous plugin Actions do not inherit this
 * scope and stay bound to their host-admitted current-Session corpus.
 */
function hasMountedUiPluginOrigin(context: ActionExecutorContext | undefined): boolean {
  if (context?.surface !== 'plugin' || context.sessionListAccess !== 'mounted_ui') return false;
  const caller = context.actionCaller;
  return caller?.kind === 'plugin'
    && (caller.contributionLocalId?.trim() ?? '').length > 0;
}

export function resolveVoiceConversationListSessionScopeFailure(
  actionId: string,
  input: unknown,
  context: Pick<ActionExecutorContext, 'sessionListAccess' | 'defaultSessionId' | 'actionCaller'> | undefined,
): ActionExecuteFailure | null {
  if (actionId !== VOICE_CONVERSATION_LIST_ACTION_ID_V1) return null;
  const sessionId = readRecord(readRecord(input).conversationSessionAddress).sessionId;
  const callerSessionId = context?.actionCaller?.kind === 'session' ? context.actionCaller.sessionId : context?.defaultSessionId;
  if (context?.sessionListAccess === 'unavailable'
    || ((context?.sessionListAccess === 'current_session' || context?.sessionListAccess === 'led_subtree')
      && (!callerSessionId || sessionId !== callerSessionId))) {
    return { ok: false, errorCode: 'session_unavailable', error: 'session_unavailable' };
  }
  return null;
}

/** Shared admission for hosts that cannot supply an authorized Session-list corpus. */
export function resolveActionSessionListAccessFailure(
  actionId: ActionId,
  context: ActionExecutorContext | undefined,
  input?: unknown,
): ActionExecuteFailure | null {
  if (actionId !== 'session.list') return null;
  if (readRecord(input).project === 'current') {
    if (context?.sessionListAccess !== undefined || context && isUnapprovedWorkForAnotherPersonV1(context)) {
      return { ok: false, errorCode: 'session_list_project_filter_unsupported', error: 'session_list_project_filter_unsupported' };
    }
    if (context?.actionCaller?.kind !== 'session' || !context.actionCaller.sessionId.trim()) {
      return { ok: false, errorCode: 'session_list_project_caller_required', error: 'session_list_project_caller_required' };
    }
    return null;
  }
  if (!isAutonomousSessionListSurface(context?.surface)) return null;
  if (hasMountedUiPluginOrigin(context)) return null;
  if (context?.actionCaller?.kind === 'workflowRun') {
    const request = readRecord(input);
    if (usesRequesterSessionCorpus(context, request.underSessionId ?? readRecord(request.query).underSessionId)) return null;
  }
  // A connected assistant, or an MCP client that uses this computer's own sign-in, lists for its Account.
  // Home admits the read and narrows it to a restricted key's Sessions.
  if (context?.surface === 'mcp' && (context.actionCaller?.kind ?? 'host') === 'host'
    && context.sessionListAccess === undefined) return null;

  if (readRecord(input).around !== undefined && context?.runtimeRunId
    && context.authority === 'account_automation' && context.sessionListAccess !== 'unavailable'
    && (context.surface === 'agent' || context.surface === 'plugin')) return null;
  const defaultSessionId = context?.defaultSessionId?.trim() ?? '';
  return context?.sessionListAccess !== 'unavailable'
    && defaultSessionId.length > 0
    && (context?.sessionListAccess === 'current_session'
      || context?.sessionListAccess === 'led_subtree'
      || context?.surface === 'agent')
    ? null
    : { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.list' };
}

/**
 * Enforces the host's admitted current-Session corpus for Action declarations
 * whose `sessionId` is contextually bound to that Session. Contextual defaults
 * also select a target for Account-backed Agent Actions. The requester’s existing
 * Session access governs reads and mutations. An Agent can answer permissions and
 * change permission mode or approval reviewer only in its current Session.
 * Lifecycle Actions and headless Resume retain the verified caller for Stop policy.
 * Restricted runtimes and autonomous MCP/plugin surfaces use the host's declared
 * corpus. Workflow Review uses its admitted Review corpus, and other Workflow
 * Actions use the starter's scope.
 */
export async function resolveActionCurrentSessionScopeFailure(
  actionId: ActionId,
  input: unknown,
  context: ActionExecutorContext | undefined,
  contextualDefaults: ActionContextualDefaults | undefined,
  deps: Pick<ActionExecutorDeps, 'resolveAgentStartContext' | 'sessionList' | 'sessionRead' | 'workflowAction' | 'resolveSessionReference' | 'resolveServerProfileScopeId' | 'discussionAction'>,
  retainCallerContext?: (resolved: AgentStartContextV1) => void,
  /** Dispatch wrappers supply the resolved Action's current effect facts. */
  scopeSideEffectClass?: ActionSpec['sideEffectClass'],
  workflowSessionScope?: Awaited<ReturnType<typeof resolveActionWorkflowSessionScopeV1>>,
): Promise<ActionExecuteFailure | null> {
  if (contextualDefaults?.sessionId !== 'current_session') return null;
  // Agent-originated cross-Session message delivery is authorized by the
  // Message Action owner, which requires a host-stamped active-turn source and
  // causal permission authority. Do not preempt that stronger domain check
  // with the generic contextual-default guard. External MCP/plugin surfaces
  // remain bound when their host declares current-Session-only list access.
  if (actionId === 'session.message.send' && context?.surface === 'agent') return null;
  if (!context) return null;
  const workflow = context.actionCaller?.kind === 'workflowRun' ? context.actionCaller : undefined;
  const reviewScope = workflow && (workflowSessionScope !== undefined || isWorkflowReviewSessionScopeAction(actionId));
  const starter = reviewScope ? undefined : workflow?.authorization?.principal;
  if (starter?.kind === 'host' || starter?.kind === 'api') return null;
  const surface = starter?.kind === 'plugin' ? 'plugin' : context.surface;
  if (!isAutonomousSessionListSurface(surface)) return null;
  const sessionListAccess = context.sessionListAccess
    ?? (starter?.kind === 'plugin' && context.defaultSessionId ? 'current_session' : undefined);
  if (surface !== 'agent' && sessionListAccess !== 'current_session'
    && sessionListAccess !== 'led_subtree' && sessionListAccess !== 'unavailable') return null;

  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const inputRecord = input as Readonly<Record<string, unknown>>;
  const ledLifecycleAction = isLedSubtreeSessionLifecycleActionId(actionId);
  const headlessResume = isHeadlessSessionResumeInputV1(actionId, inputRecord);
  if (!Object.prototype.hasOwnProperty.call(inputRecord, 'sessionId')) return null;
  if (typeof inputRecord.sessionId !== 'string') return null;

  const starterSessionId = starter?.kind === 'session' ? starter.sessionId : undefined;
  const defaultSessionId = (starterSessionId ?? context.defaultSessionId)?.trim() ?? '';
  const refuse = (cause: ActionCurrentSessionScopeFailureDetailsV1['cause']): ActionExecuteFailure => ({
    ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}`, details: { cause },
  });
  const targetSessionId = inputRecord.sessionId.trim();
  if (targetSessionId === defaultSessionId && defaultSessionId) {
    // Own-Session scope needs no subtree lookup, but Stop still classifies
    // the verified author, including when Archive delegates an active Stop.
    if (ledLifecycleAction && context.actionCaller?.kind === 'session') {
      const resolved = await resolveActionAgentStartContextV1(deps, context, undefined, { purpose: 'session_scope' });
      if (resolved && !('ok' in resolved) && resolved.caller.kind === 'session' && resolved.caller.sessionId === defaultSessionId) retainCallerContext?.(resolved);
    }
    return null;
  }
  if (reviewScope || (workflow && !starter)) {
    // Accepted admission witnesses and the exact invocation frame own this
    // corpus. A typed field alone, including one in a sibling, grants nothing.
    const scope = workflowSessionScope === undefined
      ? await resolveActionWorkflowSessionScopeV1(actionId, context, deps) : workflowSessionScope;
    if (context.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
    if (!scope) return refuse('session_scope_unavailable');
    if (!isWorkflowSessionScopeTargetV1({ scope, sessionId: targetSessionId })) return refuse('action_scope_restricted');
    if (typeof inputRecord.serverId === 'string') {
      const requestedServerId = inputRecord.serverId;
      const sameHome = (left: string, right: string | null | undefined) => areServerProfileIdentifiersEquivalent(left, right,
        identifier => identifier === context.serverId && context.serverIdentityId ? context.serverIdentityId
          : identifier === context.serverIdentityId ? context.serverIdentityId : deps.resolveServerProfileScopeId?.(identifier));
      if (!scope.sessions.some(address => address.sessionId === targetSessionId && sameHome(requestedServerId, address.serverId))) {
        return refuse('action_scope_restricted');
      }
    }
    return null;
  }
  // Compact's contextual safety admission owns own-versus-other approval.
  // A current-Session default is selection, not a restriction on this control.
  if (actionId === 'session.compact' && surface === 'agent') return null;
  const requesterCorpus = usesRequesterSessionCorpus(context);
  if (requesterCorpus && defaultSessionId && !ledLifecycleAction && !headlessResume) {
    return isAgentCurrentSessionPermissionActionIdV1(actionId) ? refuse('action_scope_restricted') : null;
  }
  // Own-Session destinations already passed above. Copy may read any authorized
  // source. Led-subtree reads do not expand the caller's Board write scope.
  if (isSessionBoardActionIdV1(actionId) && inputRecord.copySource !== undefined) {
    return sessionListAccess === 'current_session' || sessionListAccess === 'led_subtree'
      ? refuse('current_session_only') : null;
  }
  if (!defaultSessionId) {
    return refuse('default_session_unavailable');
  }

  const sideEffectClass = scopeSideEffectClass ?? (await import('../actionSpecs.js')).getActionSpec(actionId).sideEffectClass;
  if (sessionListAccess === 'current_session' && sideEffectClass !== 'read') {
    return refuse('current_session_only');
  }
  if (sessionListAccess === 'unavailable') return refuse('session_scope_unavailable');
  // Host-declared corpora admit the registered lifecycle and state effects.
  if (sideEffectClass !== 'read' && !isSessionStateFieldActionId(actionId)
    && !ledLifecycleAction && actionId !== SESSION_TURN_CANCEL_ACTION_ID_V1 && !headlessResume) {
    return refuse('action_scope_restricted');
  }
  if (!starterSessionId) {
    const resolved = await resolveActionAgentStartContextV1(deps, context, undefined, { purpose: 'session_scope' });
    if (!resolved || 'ok' in resolved) return refuse('caller_context_unavailable');
    if (resolved.caller.kind !== 'session' || resolved.caller.sessionId !== defaultSessionId) return refuse('caller_identity_mismatch');
    // Retain identity facts only within the execution owner's current invocation.
    if (ledLifecycleAction || headlessResume) retainCallerContext?.(resolved);
  }
  if (!requesterCorpus && await admitsAddressedDiscussionSourceRead(actionId, inputRecord, context, deps.discussionAction)) return null;
  if (context.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
  if (requesterCorpus) return null;
  const scopeContext = starterSessionId ? { ...context, defaultSessionId } : context;
  // Observe membership through the same canonical reader used by start
  // admission, retaining failure separately from a successful empty subtree.
  const ids = await readActionCallerLedSubtreeSessionIds(deps, scopeContext, undefined, [targetSessionId]);
  if (context.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
  if (!ids) return ledLifecycleAction
    ? { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
      details: { cause: 'subtree_observation_unavailable', retryable: true } }
    : refuse('subtree_observation_unavailable');
  return ids.has(targetSessionId) ? null : refuse('target_outside_led_subtree');
}
