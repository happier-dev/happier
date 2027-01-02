import { buildAgentRequestSemanticSummary, isAnsweredOnlyInAppForm } from '@happier-dev/protocol/activity/agentRequestSummary';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { CurrentUiContextCommandInvokeInputSchema, CurrentUiContextReadInputSchema, getActionSpec, isVoiceSdkSafeActionSpec, listVoiceToolActionSpecs } from '@happier-dev/protocol/actions/actionSpecs';
import { SETTINGS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/settingsDeclarationActionIdsV1';
import { VOICE_END_ACTION_ID_V1, VOICE_QUESTION_REVIEW_ACTION_ID_V1, VOICE_WATCH_STOP_ACTION_ID_V1 } from '@happier-dev/protocol/actions/voiceConversationActionIdsV1';
import { PluginContributionIdentityV1Schema } from '@happier-dev/protocol/plugins/contribution-identity';
import { readSessionReplyTimeoutFailureDetailsV1, SessionMessageSendActionResultV1Schema, type SessionMessageSendResultV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { ACTION_ID_FAMILIES_V1, APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, APPROVAL_REQUEST_GET_ACTION_ID_V1, COMPUTER_CAPTURE_ACTION_ID, COMPUTER_INPUT_ACTION_ID, COMPUTER_RECORDING_ACTION_IDS_V1, CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, CURRENT_UI_CONTEXT_READ_ACTION_ID, CURRENT_UI_CONTEXT_REVEAL_ACTION_ID, SESSION_ACTIVITY_GET_ACTION_ID_V1, SESSION_LIST_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_OPEN_ACTION_ID_V1, SESSION_USER_ACTION_ANSWER_ACTION_ID_V1, isComputerVoiceShareActionId, isCurrentUiContextActionId, isScmActionIdV1, type ActionId, type ComputerVoiceShareActionId } from '@happier-dev/protocol/actions/actionIds';
import { EXECUTION_RUN_ID_INPUT_OPTIONS_SOURCE_ID } from '@happier-dev/protocol/inputs/inputTypes';
import type { PublicActionResultById } from '@happier-dev/protocol/actions/actionSpecs';
import { MemorySearchResultV1Schema } from '@happier-dev/protocol/memory/memorySearch';
import { VoiceHeldItemV1Schema } from '@happier-dev/protocol/actions/specs/session/messages';
import { isBrowserVoiceActionIdV1, readBrowserVoiceActionBindingV1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { ComputerActionResultV1Schema } from '@happier-dev/protocol/computer/v1';
import { deriveActionChildRequestIdV1 } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { readSessionMemoryEnabledV1 } from '@happier-dev/protocol/sessions/context/sessionContextV1';
import type { VoiceAgentHandle } from '@/voice/agent/types';
import { executeCurrentUiContextAction, projectCurrentUiContextActionOutcome, readCurrentUiContextActionReader } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import { actionInputIssueFailure, actionInputValidationFailure } from '@happier-dev/protocol/actions/executor/actionInputValidation';
import { projectSessionReferenceFailure, voiceSendAskWhichSession } from '@happier-dev/protocol/actions/executor/sessionScope';
import type { projectSessionSpawnNewActionResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import type { SessionExecutionTargetV1 } from '@happier-dev/protocol/sessions/creation/sessionExecutionTargetV1';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { resolveSessionProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import {
  PluginUiJsonValueV1Schema,
  type PluginUiJsonValueV1,
} from '@happier-dev/protocol/plugins/ui';

import { sync } from '@/sync/sync';
import { storage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { readCurrentProjectAccountRows, readProjectAccountWorkspaceRefs } from '@/sync/domains/workspaces/projectAccountRows';
import { admitProjectWorkspaceCensusForSubject } from '@/sync/domains/workspaces/projectWorkspaceCensusAdmission';
import { workspaceRefResolutionContextV1 } from '@/sync/domains/workspaces/workspaceRefs';
import { pendingRequestOccurrenceFacts } from '@happier-dev/session-core/pending';
import { readStoredSessionMessagesForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { readStoredSessionMessages } from "@happier-dev/session-core/messages";
import {
  listPendingSessionRequests,
  type SessionPendingRequest,
} from '@/sync/domains/session/pending/listPendingSessionRequests';
import {
  resolveSessionListLookupSessionServerScopeFromState,
} from '@/sync/domains/session/listing/sessionListLookupState';
import {
  createFrontDoorActionExecute,
  requireActionSuccess,
} from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { randomUUID } from '@/platform/randomUUID';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { areServerProfileIdentifiersEquivalent, getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { readUsableHomeServerIds } from '@/sync/domains/scope/usableHomeServerIds';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getSessionListQueryHomeAvailability } from '@/sync/domains/session/listing/sessionListQueryRuntime';
import { resolveHomeListDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { resolvePreferredServerIdForSessionId } from '@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId';
import { resolveAskUserQuestionDecisionAnswers } from '@/voice/requests/resolveAskUserQuestionDecisionAnswers';
import { areSessionAddressesEqual, normalizeSessionAddress, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { VoiceSessionBinding } from '@/voice/binding/voiceConversationBindingTypes';
import { isVoiceConversationSystemSessionMetadata } from '@happier-dev/protocol/voice/sessionBinding';
import { readVoiceSessionOwnerMetadataFromState } from '@/voice/shared/readVoiceSessionOwnerMetadata';
import { resolveVoiceContextSessionFromState } from '@/voice/context/resolveVoiceContextSession';
import { resolveVoiceActionSessionReferenceFromAdmittedCorpus } from './actionImpl/resolveVoiceActionSessionReference';
import { normalizeVoiceSessionLookupTitle } from './actionImpl/sessionReference';
import type { VoiceCurrentUiContext, VoiceCurrentUiToolPort } from './currentUiContextToolPort';
import { resolveVoiceActionExecution, resolveVoiceExecutionSpec, VOICE_ACTION_EXECUTE_TOOL_NAME } from './voiceActionExecution';
import { isVoiceActionAvailableInState } from './resolveDisabledVoiceActionIds';
import { jsonError, jsonOk, serializeVoiceActionExecuteResult, voiceToolDiscoveryResultByteBudget, type VoiceSpawnObservedSession } from './voiceActionResult';
import { announceVoiceApprovalTap, announceVoiceReplyAwaited, executeSpokenAction, includeBrowserReview, isVoiceApprovalLookup, withSpokenActionAuthority, type SpokenActionTurnOrigin } from './executeSpokenAction';
import type { ShownApprovalRequest } from '@/sync/ops/actions/targetActionApprovalReplay';
import { voiceHooks } from '@/voice/context/voiceHooks';
import { createVoiceSpokenDecisionLedger, isVoiceActionApprovalPending, isVoiceShareUseApprovalId, readLocalVoiceSpokenDecisionLedger, recordVoiceSpokenDecisionRequestsFromResult, resolveVoiceSpokenDecisionRequestKey, type VoiceSpokenDecisionLedger } from '@/sync/ops/actions/voiceActionApprovalAuthority';
import { placeMemoryHits } from './actionImpl/placeMemoryHits';
import { bindVoiceSessionSpawnInput } from './actionImpl/bindSessionSpawnInput';
import { readVoiceSpawnAlternative } from './actionImpl/sessionSpawnAlternative';
import { readSessionSpawnNewFailure } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import type { VoiceHostTextPlayback } from '@happier-dev/plugin-sdk/voice/client';
import { VOICE_AGENT_SELECTION_UNAVAILABLE_ERROR_CODE } from '@/voice/agent/projectVoiceConfiguredAgentTarget';
import { classifyVoiceMachineError, type VoiceMachineError } from '@/voice/runtime/machine/voiceMachineError';
import type { AttachImage } from './realtimeToolBarrier';
import { captureVisualTools, readAdmittedVisualTurn } from '@/voice/visual/voiceVisualTurn';
import { isVoiceBrowserReviewId } from '@/voice/visual/voiceBrowserWork';
import type { AskVoiceApproval } from '@/voice/visual/voiceWaitingRequest';
import { getRegisteredVoiceVisualFeature, getVoiceSessionAttemptId } from '@/voice/session/voiceSessionStore';
import { readVoicePrivacySettings } from '@/sync/domains/settings/readVoicePrivacySettings';
import { getVoiceContextFormatterPrefs, selectVoiceCanApproveRequests } from '@/voice/context/voiceContextPrefs';
import { ANSWER_USER_ACTION_IN_APP, formatUserActionRequest } from '@/voice/context/contextFormatters';
import { resolveVoiceSessionLabel } from '@/voice/context/resolveVoiceSessionLabel';
import { t } from '@/text';

export { serializeVoiceActionExecuteResult } from './voiceActionResult';
export { admitVoiceVisualTurn, finishVoiceVisualTurn } from '@/voice/visual/voiceVisualTurn';

type AgentRequestKind = SessionPendingRequest['kind'];
type PendingVoiceRequest = Readonly<{
  requestId: string;
  toolName: string;
  requestKind: AgentRequestKind;
}>;

export type VoiceToolEffectClass = 'read_only' | 'mutation' | 'external';

export type VoiceToolInvocationContext = Readonly<{
  signal?: AbortSignal;
  /** The person stopped this reply: a request still waiting for them is taken back, an effect already sent goes on. */
  stopSignal?: AbortSignal;
  effectId?: string;
  callId?: string;
  /** Host-captured Home scope; never accepted from tool arguments. */
  serverId?: string | null;
  /** Origin captured by the host turn runner; never accepted from tool arguments. */
  turnOrigin?: SpokenActionTurnOrigin;
  /** Host-captured monotonic person turn sequence for spoken decision proof. */
  personTurnSeq?: number;
  /** This result can be delivered, but the prepared answer cannot start further effects. */
  stopFurtherEffects?: () => void;
  /** No model tool result carries this decision, so the waiting request reports its settlement. */
  reportApprovalSettlement?: true;
  /** The result is delivered to the model while the existing answer owns speech. */
  delegateOutcomeSpeech?: () => void;
  /** Registers a host observer for the approval result as disclosed to the model. */
  onApprovalLookupDelivery?: (observe: (result: unknown) => void) => void;
  endInReply?: boolean;
  onSessionReplyAwaited?: (target: SessionAddress) => void;
  deferredReplyStopSignal?: AbortSignal;
  attachImage?: AttachImage;
  /** The caller shows and settles an approval itself, so it does not wait with the call. */
  approvalStaysWithCaller?: true;
}>;

export type VoiceToolHandler = (parameters: unknown, context?: VoiceToolInvocationContext) => Promise<string>;

function normalizeId(raw: unknown): string {
  return String(raw ?? '').trim();
}

function resolveVoiceActionRequestId(context: VoiceToolInvocationContext | undefined): string | null {
  return normalizeId(context?.effectId) || normalizeId(context?.callId) || null;
}

function asPlainObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function resolveBoundMemoryProject(state: ReturnType<typeof storage.getState>, address: SessionAddress) {
  const session = resolveVoiceContextSessionFromState(address, state);
  if (!session) return null;
  const rows = readCurrentProjectAccountRows(state);
  const census = admitProjectWorkspaceCensusForSubject({
    subject: { kind: 'session', ownerAccountId: session.ownerAccountId, access: session.access, accessLevel: session.accessLevel },
    rowServerId: address.serverId, censusServerId: rows?.scope.serverId, viewerAccountId: rows?.scope.accountId,
    workspaceRefs: readProjectAccountWorkspaceRefs(state), sessionProjectKeyResolver: rows?.sessionProjectKeyResolver,
  });
  const metadata = census.workspaceRefs && readVoiceSessionOwnerMetadataFromState(state, address);
  if (!metadata) return null;
  const lookup = { ...metadata, machineId: resolveSessionMachineId(metadata) };
  const project = census.sessionProjectKeyResolver
    ? census.sessionProjectKeyResolver(lookup, address.serverId)
    : resolveSessionProjectKeyV1(lookup, address.serverId, census.workspaceRefs, workspaceRefResolutionContextV1());
  return project.kind === 'resolved' ? project.projectKey : null;
}

type VoiceActionInvocationInput = Readonly<{
  action: ReturnType<typeof PluginContributionIdentityV1Schema.parse>;
  input?: PluginUiJsonValueV1;
}>;

/**
 * ActionSpec deliberately exposes a heterogeneous input-schema union, so its
 * successful parse data is `unknown` at this boundary. Re-narrow the already
 * validated value through the canonical field schemas instead of giving the
 * Voice effect bridge an unchecked local cast.
 */
function readVoiceActionInvocationInput(value: unknown): VoiceActionInvocationInput | null {
  const record = asPlainObject(value);
  if (!record) return null;
  const action = PluginContributionIdentityV1Schema.safeParse(record.action);
  if (!action.success) return null;
  if (record.input === undefined) return { action: action.data };
  const input = PluginUiJsonValueV1Schema.safeParse(record.input);
  return input.success ? { action: action.data, input: input.data } : null;
}


function asSession(value: unknown): Session | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Session
    : null;
}

function toPendingVoiceRequest(request: SessionPendingRequest): PendingVoiceRequest {
  return {
    requestId: request.id,
    toolName: request.tool,
    requestKind: request.kind,
  };
}

function readPendingVoiceSession(sessionId: string, address?: SessionAddress | null): Session | null {
  const state = storage.getState();
  const local = state.sessions[sessionId];
  if (!address) return local ?? null;
  if (local && areServerProfileIdentifiersEquivalent(local.serverId ?? getActiveServerSnapshot().serverId, address.serverId)) return local;
  return resolveVoiceContextSessionFromState(address, state);
}

function getPendingRequestsForSession(sessionId: string, session: unknown, address?: SessionAddress | null): PendingVoiceRequest[] {
  const state = storage.getState();
  const messages = address ? readStoredSessionMessagesForAddress(state, address) : readStoredSessionMessages(state, sessionId);
  const candidateSession = asSession(session);
  if (!candidateSession) {
    return [];
  }

  return listPendingSessionRequests(candidateSession, messages).map(toPendingVoiceRequest);
}

function listMatchingPendingRequestsAcrossSessions(
  kind: AgentRequestKind,
  explicitRequestId: unknown,
): Array<Readonly<{ sessionId: string; requestId: string }>> {
  const explicit = normalizeId(explicitRequestId);
  const sessions = (storage.getState() as any)?.sessions ?? {};
  const matches: Array<Readonly<{ sessionId: string; requestId: string }>> = [];

  for (const [sessionId, session] of Object.entries(sessions)) {
    const normalizedSessionId = normalizeId(sessionId);
    if (!normalizedSessionId) continue;
    const requests = getPendingRequestsForSession(normalizedSessionId, session).filter((request) => request.requestKind === kind);
    for (const request of requests) {
      if (explicit && request.requestId !== explicit) continue;
      matches.push({ sessionId: normalizedSessionId, requestId: request.requestId });
    }
  }

  return matches.filter((entry) => entry.sessionId.length > 0);
}

const ACTION_INVOKE_ACTION_ID: ActionId = 'action.invoke';

const CURRENT_UI_CONTEXT_READ_TOOL_NAME = String(
  getActionSpec(CURRENT_UI_CONTEXT_READ_ACTION_ID).bindings?.voiceClientToolName ?? '',
).trim();
const CURRENT_UI_CONTEXT_COMMAND_INVOKE_TOOL_NAME = String(
  getActionSpec(CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID).bindings?.voiceClientToolName ?? '',
).trim();
const ACTION_INVOKE_TOOL_NAME = String(
  getActionSpec(ACTION_INVOKE_ACTION_ID).bindings?.voiceClientToolName ?? '',
).trim();

export function hasRequiredVoiceCurrentUiPort(actionId: ActionId, port: VoiceCurrentUiToolPort | undefined): boolean {
  if (!isCurrentUiContextActionId(actionId)) return true;
  if (!port) return false;
  return actionId !== CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID || typeof port.invokeCurrentUiCommand === 'function';
}

function classifyVoiceEffect(sideEffectClass: NonNullable<ReturnType<typeof resolveVoiceExecutionSpec>>['sideEffectClass'] | undefined): VoiceToolEffectClass {
  if (!sideEffectClass) return 'external';
  if (sideEffectClass === 'none' || sideEffectClass === 'read') return 'read_only';
  if (sideEffectClass === 'external') return 'external';
  return 'mutation';
}

export function resolveVoiceToolEffectClass(toolName: string, parameters?: unknown): VoiceToolEffectClass {
  return classifyVoiceEffect(resolveVoiceExecutionSpec(toolName, parameters)?.sideEffectClass);
}

/** Stopped, declined, or a call Voice can correct from the named fields. */
const COMPUTER_INPUT_ANSWERS_WITH_THEIR_OWN_WORDS: ReadonlySet<string> = new Set(['tool_cancelled', 'approval_rejected', 'invalid_tool_call', 'invalid_parameters', 'share_use_required']);

/** Marks that did not reach the picture are a refusal Voice says as such, never a success it can mistake for a drawing. */
function explainRefusedDrawing(result: ActionExecuteResult, input: Readonly<Record<string, unknown>> | null): ActionExecuteResult {
  const drawing = result.ok ? asPlainObject(result.result) : null;
  const missing = drawing?.status === 'unavailable';
  if (result.ok && !missing) return result;
  const operations = input?.operations;
  const takesMarksAway = input?.reset === true || (Array.isArray(operations) && operations.length > 0
    && operations.every(operation => ['mark.remove', 'reset'].includes(String(asPlainObject(operation)?.kind))));
  return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', ...(result.ok ? {} : result), details: {
    ...(result.ok ? {} : asPlainObject(result.details)),
    explanation: drawing?.reason === 'annotation.personMarks'
      ? "Part of that picture is hidden by your marks, so I didn't draw on it."
      : missing && takesMarksAway ? "There was nothing to take away: my marks went when a newer picture replaced the one they were on."
      : missing ? "I didn't draw anything: that picture is no longer the one on show, so I need to look again."
      : "I didn't draw anything on the picture.",
  } };
}

/** What the person hears when a press or typing was refused: a bare code was told as done. Earlier steps may have been sent. */
function formatVoiceComputerInputRefusal(code: string): string {
  if (code === 'human_interrupted') return "I stopped, because you have control. Anything I had already pressed or typed is still there. Say \"continue\" to hand it back to me.";
  if (code === 'observation_required' || code === 'stale_capture') return "That step didn't happen. The window may have changed, so I need a new picture of it first.";
  return "That didn't work. I can't say that anything was pressed or typed.";
}

export function createVoiceToolHandlers(
  deps: Readonly<{
    /**
     * The host's Session resolver. It may acquire the authorized corpus, so the
     * result is awaited here; a host that already holds the answer may return it
     * directly rather than being forced to wrap it.
     */
    resolveSessionId: (explicitSessionId?: string | null) => string | null | Promise<string | null>;
    currentSessionAddress?: SessionAddress | null;
    /** Read the working binding at call time when the handler outlives a target selection. */
    resolveCurrentSessionAddress?: () => Promise<SessionAddress | null>;
    /** Host-owned conversation identity; Session metadata owns its carrier role. */
    voiceSessionBinding?: VoiceSessionBinding | null;
    /** Admitted conversation Home when global Voice has no coding Session. */
    currentServerId?: string | null;
    /** Start-admitted execution context; explicit tool operands still take precedence. */
    currentExecutionTarget?: SessionExecutionTargetV1 | null;
    currentUiContext?: VoiceCurrentUiToolPort;
    /** Reads the existing handle after first-turn Run initialization; never starts a Run. */
    readVoiceAgentHandle?: () => VoiceAgentHandle | undefined;
    /** Undefined uses Local's host-owned tool-result playback. */
    playHostText?: VoiceHostTextPlayback;
    /** Carry the approval owner's exact scope into the caller's continuation. */
    onPendingApproval?: (input: Readonly<{ artifactId: string; scope: ServerAccountScope }>) => void;
    /** Present a setup refusal through the connected attempt's existing recovery owner. */
    onSetupRequired?: (error: VoiceMachineError) => void;
    /** Conversation-scoped host ledger binding spoken approval/permission decisions to a follow-up person turn. */
    decisionLedger?: VoiceSpokenDecisionLedger;
  }>,
): Readonly<Record<string, VoiceToolHandler>> {
  const defaultDecisionLedger = deps.decisionLedger ?? createVoiceSpokenDecisionLedger();
  const resolveDecisionLedger = (): VoiceSpokenDecisionLedger => (
    deps.decisionLedger
    ?? readLocalVoiceSpokenDecisionLedger(deps.readVoiceAgentHandle?.())
    ?? defaultDecisionLedger
  );
  const conversationAddress = deps.voiceSessionBinding?.conversationSessionAddress;
  const carrierAddress = conversationAddress && isVoiceConversationSystemSessionMetadata(
    readVoiceSessionOwnerMetadataFromState(storage.getState(), conversationAddress),
  ) ? conversationAddress : null;
  const resolveSessionIdOrError = async (
    explicitSessionId?: string | null,
  ): Promise<{ ok: true; sessionId: string } | { ok: false; error: string }> => {
    const sessionId = explicitSessionId || !deps.resolveCurrentSessionAddress
      ? await deps.resolveSessionId(explicitSessionId) : (await deps.resolveCurrentSessionAddress())?.sessionId;
    if (!sessionId) return { ok: false, error: 'error (no active session)' };
    return { ok: true, sessionId };
  };

  const selectPendingRequestId = (
    sessionId: string,
    session: unknown,
    kind: AgentRequestKind,
    explicitRequestId: unknown,
    address?: SessionAddress | null,
  ): { ok: true; requestId: string } | { ok: false; errorCode: string; payload?: Record<string, unknown> } => {
    const requests = getPendingRequestsForSession(sessionId, session, address).filter((request) => request.requestKind === kind);
    const explicit = normalizeId(explicitRequestId);
    if (explicit) {
      const exists = requests.some((request) => request.requestId === explicit);
      if (!exists) {
        return { ok: false, errorCode: 'permission_request_not_found', payload: { requestId: explicit } };
      }
      return { ok: true, requestId: explicit };
    }
    if (requests.length === 1) {
      return { ok: true, requestId: requests[0]!.requestId };
    }
    if (requests.length > 1) {
      return {
        ok: false,
        errorCode: kind === 'user_action' ? 'multiple_user_action_requests' : 'multiple_permission_requests',
        payload: { requestIds: requests.map((request) => request.requestId) },
      };
    }
    return { ok: false, errorCode: 'no_permission_request' };
  };

  const resolvePendingRequestRecord = (
    sessionId: string,
    session: unknown,
    kind: AgentRequestKind,
    requestId: string,
    address?: SessionAddress | null,
  ) => {
    const candidateSession = asSession(session);
    if (!candidateSession) return null;
    const state = storage.getState();
    const messages = address ? readStoredSessionMessagesForAddress(state, address) : readStoredSessionMessages(state, sessionId);
    return listPendingSessionRequests(candidateSession, messages)
      .find((request) => request.kind === kind && request.id === requestId) ?? null;
  };

  const resolvePendingRequestSession = async (
    resolvedSessionId: string,
    kind: AgentRequestKind,
    explicitRequestId: unknown,
    opts?: Readonly<{ explicitSessionIdProvided?: boolean; address?: SessionAddress | null }>,
  ): Promise<
    | { ok: true; sessionId: string; requestId: string }
    | { ok: false; errorCode: string; payload?: Record<string, unknown> }
  > => {
    const address = opts?.address;
    const readSession = () => readPendingVoiceSession(resolvedSessionId, address);
    const selected = selectPendingRequestId(resolvedSessionId, readSession(), kind, explicitRequestId, address);
    if (selected.ok) {
      return { ok: true, sessionId: resolvedSessionId, requestId: selected.requestId };
    }

    let notFound: Exclude<typeof selected, { ok: true }> = selected;
    if (selected.errorCode === 'no_permission_request') {
      const ensureVisible = (sync as any).ensureSessionVisibleForMessageRoute;
      const refreshSessionMessages = (sync as any).refreshSessionMessages;
      await Promise.all([
        typeof ensureVisible === 'function'
          ? Promise.resolve(ensureVisible(resolvedSessionId, { forceRefresh: true, ...(address ? { serverId: address.serverId } : {}) })).catch(() => {})
          : undefined,
        typeof refreshSessionMessages === 'function'
          // The person waits for this answer; an unreadable transcript keeps retrying behind it.
          ? Promise.resolve(refreshSessionMessages(resolvedSessionId, { settleOnFirstAttempt: true, ...(address ? { serverId: address.serverId } : {}) })).catch(() => {
              notFound = { ok: false, errorCode: 'session_unavailable' };
            })
          : undefined,
      ]);
      const refreshedSelected = selectPendingRequestId(resolvedSessionId, readSession(), kind, explicitRequestId, address);
      if (refreshedSelected.ok) {
        return { ok: true, sessionId: resolvedSessionId, requestId: refreshedSelected.requestId };
      }
      if (refreshedSelected.errorCode !== 'no_permission_request') {
        return refreshedSelected;
      }
    }

    if (opts?.explicitSessionIdProvided === true || selected.errorCode !== 'no_permission_request') {
      return notFound;
    }

    const matches = listMatchingPendingRequestsAcrossSessions(kind, explicitRequestId);
    if (matches.length === 0) {
      return notFound;
    }

    return {
      ok: false,
      errorCode: 'request_not_in_current_session',
      payload: { sessionIds: Array.from(new Set(matches.map((entry) => entry.sessionId))) },
    };
  };

  const readSendRecipientTitle = (target: SessionAddress) => resolveVoiceSessionLabel(target,
    getVoiceContextFormatterPrefs({ settings: storage.getState().settings }), { fallbackLabel: '' });
  const readSendWaitingBehindBlockedMessage = (target: SessionAddress, input: Record<string, unknown> | null) => {
    const requestedAction = asPlainObject(input?.requestedAction)?.kind;
    if (input?.recipient !== undefined
      || (requestedAction !== undefined && requestedAction !== 'enqueue' && requestedAction !== 'steer_if_active')) {
      return false;
    }
    const state = storage.getState();
    const projectedCount = resolveVoiceContextSessionFromState(target, state)?.pendingBlockedCount;
    if (projectedCount !== undefined) return projectedCount > 0;
    // A compact row can omit this fact while the active Home's loaded Session has it.
    const session = state.sessions[target.sessionId];
    return areServerProfileIdentifiersEquivalent(session?.serverId ?? getActiveServerSnapshot().serverId, target.serverId)
      && (session?.pendingBlockedCount ?? 0) > 0;
  };
  const playHostText = deps.playHostText;
  const actionExecuteOptions = {
    admittedVoiceBinding: {
      sessionAddress: deps.resolveCurrentSessionAddress ?? deps.currentSessionAddress ?? null,
      ...(deps.readVoiceAgentHandle ? {
        readInvocation: () => deps.readVoiceAgentHandle?.()?.actionInvocation,
      } : {}),
    },
    onPendingApproval: deps.onPendingApproval,
    ...(deps.playHostText ? { onBlockingApprovalPending: ({ voiceApprovalGuidance, signal }) =>
      announceVoiceApprovalTap(voiceApprovalGuidance, deps.playHostText, signal) } : {}),
    trackSessionMessageSend: voiceHooks.trackSessionMessageSend,
    admitSessionMessageTarget: ({ serverId, sessionId }) => {
      return areSessionAddressesEqual(
        carrierAddress,
        normalizeSessionAddress(serverId, sessionId),
      ) ? { ok: false, errorCode: 'voice_conversation_target_forbidden',
        error: 'This Voice conversation cannot receive coding requests. Choose a coding Session.' } : null;
    },
    resolveSessionReference: ({ sessionId, sessionTitle, context, signal }) =>
      resolveVoiceActionSessionReferenceFromAdmittedCorpus({ sessionId, sessionTitle, serverId: context.serverId, signal }),
    resolveServerIdForSessionId: (sessionId: string) => resolvePreferredServerIdForSessionId(sessionId) ?? null,
    resolveServerNameForSessionId: (sessionId: string) => resolveSessionListLookupSessionServerScopeFromState(storage.getState(), sessionId)?.serverName ?? null,
    listContributedActionDefinitions: selection => (
      readInvocationUiContext()?.listCurrentContributedActionDefinitions?.(undefined, selection) ?? []
    ),
    readContributedActionSchemas: async (id, signal) => (
      await readInvocationUiContext()?.readCurrentContributedActionSchemas?.(id, signal) ?? null
    ),
    uiCurrentContextAction: async request => {
      const port = readInvocationUiContext();
      return executeCurrentUiContextAction(request, { execute: actionExecute, context: request.context }, port ?? null, 'voice');
    },
    // Runtime/privacy only: the executor owns effective profiled Actions settings.
    isActionEnabled: actionId => (deps.readVoiceAgentHandle || hasRequiredVoiceCurrentUiPort(actionId, deps.currentUiContext))
      && isVoiceActionAvailableInState(storage.getState(), actionId),
    readSessionMemoryEnabled: context => {
      const target = normalizeSessionAddress(context.serverId, context.defaultSessionId);
      return target ? readSessionMemoryEnabledV1(readVoiceSessionOwnerMetadataFromState(storage.getState(), target)) : undefined;
    },
  } satisfies NonNullable<Parameters<typeof createFrontDoorActionExecute>[1]>;
  const actionExecute = createFrontDoorActionExecute(undefined, actionExecuteOptions);

  function readToolAccountScope(ctx: VoiceToolInvocationContext | undefined) {
    const scope = deps.readVoiceAgentHandle?.()?.accountLifetime.scope ?? storage.getState().profileScope;
    const serverId = ctx?.serverId ?? deps.currentServerId;
    return scope && (!serverId || areServerProfileIdentifiersEquivalent(serverId, scope.serverId)) ? scope : null;
  }

  async function readTurnVisualTools(ctx: VoiceToolInvocationContext | undefined) {
    if (!ctx?.personTurnSeq || ctx.signal?.aborted) return null;
    const seq = ctx.personTurnSeq;
    const ledger = resolveDecisionLedger();
    if (seq !== ledger.currentPersonTurnSeq()) return null;
    const held = await readAdmittedVisualTurn(ledger, seq);
    const serverId = ctx.serverId ?? deps.currentServerId;
    return held && !ctx.signal?.aborted && (!serverId || areServerProfileIdentifiersEquivalent(serverId, held.scope.serverId)) ? held : null;
  }

  const execute = async (
    actionId: ActionId,
    parameters: unknown,
    ctx?: VoiceToolInvocationContext,
    canonicalResult = false,
    invocationExecute = actionExecute,
  ): Promise<string> => {
    if (actionId === VOICE_QUESTION_REVIEW_ACTION_ID_V1) {
      if (!canonicalResult && !isVoiceActionAvailableInState(storage.getState(), actionId)) return jsonError('action_unavailable');
      const { reviewVoiceQuestions } = await import('./reviewVoiceQuestions');
      const result = await reviewVoiceQuestions({
        parameters, context: ctx, ledger: resolveDecisionLedger(), scope: readToolAccountScope(ctx),
        execute: invocationExecute, actionRequestId: resolveVoiceActionRequestId(ctx) ?? undefined,
      });
      return serializeVoiceActionExecuteResult(actionId, result, { canonicalResult });
    }
    let voiceCallAttemptId: string | null = null;
    if (actionId === VOICE_END_ACTION_ID_V1 || actionId === VOICE_WATCH_STOP_ACTION_ID_V1) {
      if (ctx?.signal?.aborted) return jsonError('tool_cancelled');
      if (actionId === VOICE_END_ACTION_ID_V1 && ctx?.turnOrigin !== 'person') return jsonError('voice_tool_requires_user_input');
      voiceCallAttemptId = getVoiceSessionAttemptId();
      if (!voiceCallAttemptId) return jsonError('stale_voice_attempt');
    }
    let input = asPlainObject(parameters ?? {});
    if (isBrowserVoiceActionIdV1(actionId)) {
      if (ctx?.signal?.aborted) return jsonError('tool_cancelled');
      const held = await readTurnVisualTools(ctx);
      const source = held?.browser && ctx?.attachImage && readBrowserVoiceActionBindingV1(actionId)?.kind === 'snapshot'
        ? held.feature.readMarkedBrowserObservation(held.browser) : null;
      const execute = held?.feature.bindMountedBrowserTools(held.browser, invocationExecute, { onPageChanged: ctx?.stopFurtherEffects });
      const requestId = resolveVoiceActionRequestId(ctx);
      let result = execute ? await execute(actionId, parameters,
        requestId ?? (classifyVoiceEffect(getActionSpec(actionId).sideEffectClass) === 'read_only'
          ? randomUUID() : ''), ctx?.signal, ctx?.stopSignal)
        : { ok: false as const, errorCode: 'target_unavailable', error: 'target_unavailable' };
      if (!result.ok && result.errorCode === 'share_use_required' && held?.browser && ctx?.turnOrigin === 'person' && requestId) {
        result = await held.feature.offerShareUse(held.browser, { actionId, input: parameters, ledger: resolveDecisionLedger(),
          signal: ctx.signal, stopSignal: ctx.stopSignal }) ?? result;
      }
      if (result.ok && source && ctx?.attachImage && !ctx.stopSignal?.aborted && asPlainObject(result.result)?.status === 'succeeded') {
        try {
          const image = await source.readImage(ctx.signal ?? source.signal);
          if (image && !('status' in image) && !ctx.signal?.aborted && !ctx.stopSignal?.aborted && source.isCurrent?.() !== false) {
            ctx.attachImage(image, source.signal, () => !ctx.stopSignal?.aborted && source.isCurrent?.() !== false);
          }
        } catch (error) {
          fireAndForget(Promise.reject(error), { tag: 'VoiceConversation.browserObservation', logError: false });
        }
      }
      if (result.ok && result.voiceApprovalGuidance === 'spoken_decision' && !isVoiceBrowserReviewId(asPlainObject(result.result)?.artifactId)) {
        recordVoiceSpokenDecisionRequestsFromResult(resolveDecisionLedger(), actionId, result);
      }
      return serializeVoiceActionExecuteResult(actionId, result, { canonicalResult });
    }
    const computer = isComputerVoiceShareActionId(actionId);
    if (computer || (ACTION_ID_FAMILIES_V1.media_annotation as readonly ActionId[]).includes(actionId)) {
      const scopeForAnnotation = computer ? null : readToolAccountScope(ctx);
      const held = await (computer ? readTurnVisualTools(ctx) : scopeForAnnotation && captureVisualTools(scopeForAnnotation));
      const format = (result: ActionExecuteResult) => serializeVoiceActionExecuteResult(actionId, result, { canonicalResult });
      if (!held) {
        return format({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' });
      }
      const { feature, scope } = held;
      if (!computer) {
        // One check against the schema Voice was given; the scope of the shared picture is bound here.
        const operands = getActionSpec(actionId).surfaceBindings?.voice?.inputSchema?.safeParse(input);
        const result = operands?.success === false ? actionInputValidationFailure(operands.error)
          : await executeSpokenAction(invocationExecute, actionId, { ...input, scope }, {
            surface: 'voice', voiceActionTransport: 'mounted_client', authority: 'account_automation',
            defaultSessionId: null, serverId: scope.serverId, expectedAccountId: scope.accountId,
            actionRequestId: resolveVoiceActionRequestId(ctx) ?? undefined, signal: ctx?.signal,
          }, ctx?.turnOrigin, deps.playHostText);
        return format(actionId === 'media.annotation.apply' ? explainRefusedDrawing(result, input) : result);
      }
      const requestId = resolveVoiceActionRequestId(ctx);
      const decisionTurn = { ledger: resolveDecisionLedger(), personTurnSeq: ctx?.personTurnSeq };
      const share = held.computer;
      const stopsRecording = actionId === COMPUTER_RECORDING_ACTION_IDS_V1.stop;
      const recording = stopsRecording ? feature.readComputerRecording(share ?? null) : null;
      const runComputer = (id: ComputerVoiceShareActionId, operands: Readonly<Record<string, unknown>>, refresh = false) => {
        const recordingStart = id === COMPUTER_RECORDING_ACTION_IDS_V1.start;
        const actionRequestId = requestId && refresh ? deriveActionChildRequestIdV1({
          parentActionId: actionId, childActionId: id, parentRequestId: requestId, position: 0,
        }) : requestId ?? (recordingStart ? randomUUID() : undefined);
        const run = (callSignal: AbortSignal | undefined, ask?: AskVoiceApproval, onAnswered = () => {}) =>
          feature.executeComputerAction(id, operands, scope, async (boundOperands, { account, machineId, signal }) => {
            const dispatch = (dispatchSignal?: AbortSignal) => executeSpokenAction(invocationExecute, id, boundOperands, {
              surface: 'voice', voiceActionTransport: 'mounted_client', authority: 'account_automation',
              defaultSessionId: null, serverId: account.serverId, expectedAccountId: account.accountId,
              externalActionTarget: { kind: 'machine', machineId }, actionRequestId, signal: dispatchSignal,
            }, ctx?.turnOrigin, deps.playHostText, decisionTurn);
            // Once sent, Stop belongs to the recording. A departing share joins its answer.
            const result = id === COMPUTER_RECORDING_ACTION_IDS_V1.stop && recording && share
              ? await feature.joinComputerRecordingStop(share, recording, dispatch)
              : await dispatch(ask && recordingStart ? undefined : signal);
            if (!ask || !share || !actionRequestId) return result;
            // A start that was sent is always followed to its answer: a call that ended meanwhile still has a recording to stop.
            const [{ settleAskedAction }, { readSpokenApprovalQuestion }] = await Promise.all([
              import('@/voice/visual/voiceWaitingRequest'), import('@/voice/context/spokenApprovalQuestion')]);
            const { settings } = storage.getState();
            const started = await settleAskedAction({ result, actionId: id, requestId: actionRequestId, scope: account,
              ask, onAnswered, decisionLedger: decisionTurn.ledger,
              ...(selectVoiceCanApproveRequests(settings) ? { readSpokenQuestion: (artifactId, reading) =>
                readSpokenApprovalQuestion({ artifactId, account: reading, input: operands, prefs: readVoicePrivacySettings(settings) }) } : {}) });
            if (recordingStart && started.ok) feature.followComputerRecording(share, started.result, operands.durationMs);
            return started;
          }, callSignal, share, refresh);
        // How input ended, for the card. Taken back, it is no failure to show.
        const settleInput = (result: ActionExecuteResult) => {
          const sent = result.ok && id === COMPUTER_INPUT_ACTION_ID ? ComputerActionResultV1Schema.safeParse(result.result) : null;
          if (share && sent?.success) feature.publishComputerControlResult(share, { ok: true, value: sent.data });
          else if (share && !result.ok && id === COMPUTER_INPUT_ACTION_ID && result.errorCode !== 'share_use_required') {
            feature.publishComputerControlResult(share, { ok: false, code: result.errorCode, actionFailure: result });
          }
          return result;
        };
        // Requests for the picture after input use the same waiting card. Ending a recording asks nobody.
        return share && actionRequestId && id !== COMPUTER_RECORDING_ACTION_IDS_V1.stop
          ? feature.waitingRequests.follow({ actionId: id, input: operands, signal: ctx?.signal, stopSignal: ctx?.stopSignal,
            subject: share.signal, cardKey: id, run: async ({ signal, ask, isWanted, onSending }) => {
              const result = await run(signal, ask, onSending);
              return result.ok || isWanted() ? settleInput(result) : result;
            } })
          : run(ctx?.signal).then(settleInput);
      };
      if (stopsRecording && !recording) {
        return format({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' });
      }
      const result = await runComputer(actionId, recording ? { recordingId: recording.recordingId } : input ?? {});
      if (!result.ok && result.errorCode === 'share_use_required' && held.computer && ctx?.turnOrigin === 'person' && resolveVoiceActionRequestId(ctx)) {
        const asked = await held.feature.offerShareUse(held.computer, { actionId, input, ledger: resolveDecisionLedger(),
          signal: ctx.signal, stopSignal: ctx.stopSignal });
        if (asked) {
          if (asked.ok && asked.voiceApprovalGuidance === 'spoken_decision') {
            recordVoiceSpokenDecisionRequestsFromResult(resolveDecisionLedger(), actionId, asked);
          }
          return format(asked);
        }
      }
      if (stopsRecording && share && result.ok) feature.followComputerRecording(share, result.result);
      const settlement = result.ok && actionId === COMPUTER_INPUT_ACTION_ID ? ComputerActionResultV1Schema.safeParse(result.result) : null;
      const refusedInput = actionId !== COMPUTER_INPUT_ACTION_ID ? null
        : !result.ok ? result.errorCode : settlement?.success && settlement.data.status === 'failed' ? settlement.data.code : null;
      if (refusedInput && !COMPUTER_INPUT_ANSWERS_WITH_THEIR_OWN_WORDS.has(refusedInput)) {
        return format({ ok: false, errorCode: refusedInput, error: refusedInput, ...(result.ok ? {} : result), details: {
          ...(result.ok ? {} : asPlainObject(result.details)),
          explanation: formatVoiceComputerInputRefusal(refusedInput),
        } });
      }
      if (!result.ok || !held.computer) return format(result);
      const capture = actionId === COMPUTER_CAPTURE_ACTION_ID;
      const sentInput = settlement?.success && (settlement.data.status === 'dispatched' || settlement.data.status === 'verified');
      const value = asPlainObject(result.result);
      if (!value || (!sentInput && !(capture && value.status === 'captured'))) return format(result);
      try {
        const fresh = sentInput ? await runComputer(COMPUTER_CAPTURE_ACTION_ID, {}, true) : result;
        // The input was sent. A picture that would ask first is left out; looking again asks with its own card.
        const pendingPicture = sentInput && fresh.ok ? asPlainObject(fresh.result)?.artifactId : null;
        if (typeof pendingPicture === 'string') await feature.waitingRequests.withdraw(pendingPicture);
        if (!ctx?.attachImage) return format({ ...result, result: { ...value, imageStatus: 'unsupported' } });
        const receipt = fresh.ok ? asPlainObject(fresh.result) : null;
        const captureId = receipt?.status === 'captured' && typeof receipt.captureId === 'string' ? receipt.captureId : null;
        const source = captureId && feature.readHeldComputerObservation('Shared visual source', undefined, false, {
          selection: held.computer, captureId,
        });
        const image = source && await source.readImage(ctx.signal ?? source.signal);
        if (image && !('status' in image) && source && !ctx.signal?.aborted && source.isCurrent?.() !== false) {
          ctx.attachImage(image, source.signal, source.isCurrent);
          return format(sentInput ? { ...result, result: { ...value, observation: receipt,
            check: 'Report whether the input was dispatched or a property was verified. If a picture is available, describe what it shows. Say what you could not confirm. A click alone does not confirm that the application saved.',
          } } : result);
        }
      } catch (error) {
        fireAndForget(Promise.reject(error), { tag: 'VoiceConversation.computerObservation', logError: false });
      }
      return format({ ...result, result: { ...value, imageStatus: ctx?.attachImage ? 'unavailable' : 'unsupported',
        ...(sentInput ? { check: 'Report whether the input was dispatched or a property was verified. Say what you could not confirm. A click alone does not confirm that the application saved.' } : {}) } });
    }
    const currentAddress = deps.resolveCurrentSessionAddress ? await deps.resolveCurrentSessionAddress()
      : deps.currentSessionAddress ?? null;
    const sends = actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1;
    const sendTurn = sends && ctx?.personTurnSeq !== undefined
      ? { ledger: resolveDecisionLedger(), seq: ctx.personTurnSeq } : undefined;
    const refuseRecipient = (refusal: ActionExecuteFailure, sessionTitle?: string) => {
      if (sendTurn) {
        sendTurn.ledger.recordSendRecipientAskedTurn({ personTurnSeq: sendTurn.seq, sessionTitle });
      }
      return serializeVoiceActionExecuteResult(actionId, refusal, { canonicalResult });
    };
    const askedTurn = sendTurn?.ledger.readSendRecipientAskedTurn();
    if (sendTurn && askedTurn?.personTurnSeq === sendTurn.seq) {
      return serializeVoiceActionExecuteResult(actionId, {
        ok: false, errorCode: 'voice_tool_requires_user_input', error: 'voice_tool_requires_user_input',
        details: { nextStep: 'This message was not sent. Follow the earlier refusal’s next step and wait for the person’s answer before sending. Earlier messages in this turn keep their own results.' },
      }, { canonicalResult });
    }
    const hasTitle = input?.sessionTitle !== undefined && input.sessionTitle !== null;
    if (sends || (actionId === SESSION_OPEN_ACTION_ID_V1 && input?.sessionTitle !== undefined)) {
      const spec = getActionSpec(actionId);
      const parsed = (spec.surfaceBindings?.voice?.inputSchema ?? spec.inputSchema).safeParse(input);
      if (!parsed.success) {
        return serializeVoiceActionExecuteResult(actionId, actionInputValidationFailure(parsed.error), { canonicalResult });
      }
    }
    const humanReturn = sends && input?.reply === 'return';
    const boundAddress = humanReturn ? currentAddress : null;
    if (humanReturn) {
      if (ctx?.signal?.aborted) return jsonError('tool_cancelled', 'tool_cancelled');
      // Tool arguments cannot select their own human source or supply authority.
      // The existing person approval owns admission of this captured operand.
      if (Object.prototype.hasOwnProperty.call(input, 'returnToSessionId')) {
        return serializeVoiceActionExecuteResult(actionId, actionInputIssueFailure({
          code: 'custom', path: ['returnToSessionId'],
        }));
      }
      if (!boundAddress) return jsonError('session_not_selected', 'session_not_selected', {
        details: { explanation: t('voiceSurface.returnWithoutSession') },
      });
      if (ctx?.serverId && !areServerProfileIdentifiersEquivalent(ctx.serverId, boundAddress.serverId)) {
        return jsonError('server_target_mismatch', 'server_target_mismatch');
      }
    }
    const opensOrSends = sends || actionId === SESSION_OPEN_ACTION_ID_V1;
    let resolvedAddress: SessionAddress | null = null;
    const recipientId = input?.sessionId;
    const hasSelector = recipientId !== undefined && typeof recipientId !== 'string';
    const invalidRecipient = hasTitle ? hasSelector : input?.serverId !== undefined || recipientId !== undefined;
    if (sends && invalidRecipient) {
      return refuseRecipient({
        ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters',
        details: { nextStep: voiceSendAskWhichSession },
      });
    }
    if (opensOrSends && hasTitle && input) {
      const sessionTitle = normalizeId(input.sessionTitle);
      const normalizedTitle = normalizeVoiceSessionLookupTitle(sessionTitle);
      const requestedServerId = normalizeId(input.serverId);
      const sessionId = typeof input.sessionId === 'string' ? input.sessionId : undefined;
      // A choice can narrow a lookup after Voice asked about this same name.
      const answersAskedName = normalizedTitle !== null && askedTurn?.sessionTitle === normalizedTitle;
      const ignoreAddress = sendTurn !== undefined && !answersAskedName && sessionId !== undefined;
      const resolution = await resolveVoiceActionSessionReferenceFromAdmittedCorpus({
        sessionTitle,
        sessionId: ignoreAddress ? undefined : sessionId,
        serverId: ignoreAddress ? undefined : requestedServerId || undefined,
        signal: ctx?.signal,
      });
      if (ctx?.signal?.aborted) return jsonError('tool_cancelled');
      if (resolution.kind !== 'unique') {
        const refusal = projectSessionReferenceFailure(resolution, { voiceSend: sends });
        return sends
          ? refuseRecipient(refusal, resolution.kind === 'ambiguous' || resolution.kind === 'incomplete'
            ? normalizedTitle ?? undefined : undefined)
          : serializeVoiceActionExecuteResult(actionId, refusal, { canonicalResult });
      }
      if (sends && sessionId && (sessionId !== resolution.address.sessionId
        || (requestedServerId && !areServerProfileIdentifiersEquivalent(requestedServerId, resolution.address.serverId)))) {
        return refuseRecipient(projectSessionReferenceFailure({ kind: 'mismatch' }, { voiceSend: true }));
      }
      if (boundAddress && !areServerProfileIdentifiersEquivalent(boundAddress.serverId, resolution.address.serverId)) {
        return refuseRecipient({
          ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch',
          details: { nextStep: 'This message was not sent. A later answer cannot come back from another Home. Offer to send without an answer or wait here for the answer.' },
        }, normalizedTitle ?? undefined);
      }
      if (sendTurn && sendTurn.ledger.readSendRecipientAskedTurn() === askedTurn) {
        sendTurn.ledger.recordSendRecipientAskedTurn(undefined);
      }
      const { sessionTitle: _title, ...operands } = input;
      if (sends) delete operands.serverId;
      input = { ...operands, sessionId: resolution.address.sessionId };
      parameters = input;
      resolvedAddress = resolution.address;
    } else if (sends && input) {
      const { sessionTitle: _openSession, ...operands } = input;
      input = operands;
      parameters = input;
    }
    const listsSessions = actionId === SESSION_LIST_ACTION_ID_V1;
    const boundHomeId = listsSessions
      ? ctx?.serverId ?? currentAddress?.serverId ?? deps.currentServerId ?? getActiveServerSnapshot().serverId
      : undefined;
    let requestedHomeId: string | undefined;
    if ((listsSessions || actionId === SESSION_ACTIVITY_GET_ACTION_ID_V1) && input?.serverId !== undefined) {
      const spec = getActionSpec(actionId);
      const parsed = (spec.surfaceBindings?.voice?.inputSchema ?? spec.inputSchema).safeParse(input);
      if (!parsed.success) {
        return serializeVoiceActionExecuteResult(actionId, actionInputValidationFailure(parsed.error), { canonicalResult });
      }
      const { serverId: requestedHome, ...operands } = input;
      requestedHomeId = normalizeId(requestedHome) || undefined;
      input = operands;
      parameters = input;
    }
    const hasNaturalSessionReference = Boolean(
      normalizeId(input?.sessionId) || normalizeId(input?.sessionTitle),
    );
    const capturedTargetServerId = normalizeId(input?.sessionId)
      && normalizeId(input?.sessionId) === normalizeId(currentAddress?.sessionId)
      ? currentAddress?.serverId
      : null;
    const defaultTarget = input && input.sessionId === undefined && !hasNaturalSessionReference
      && getActionSpec(actionId).sessionTarget?.field === 'sessionId' ? currentAddress : null;
    const isGit = isScmActionIdV1(actionId) && !!getActionSpec(actionId).bindings?.voiceActionById;
    // The Session named for a Git Action is where it runs, exactly like the Session of a call that has one.
    const gitSessionId = isGit && !getActionSpec(actionId).sessionTarget ? normalizeId(input?.sessionId) || null : null;
    const memoryQuery = actionId === 'memory.search' ? asPlainObject(input?.query) : null;
    const actionRequestId = resolveVoiceActionRequestId(ctx);
    const decidesApproval = actionId === APPROVAL_REQUEST_DECIDE_ACTION_ID_V1;
    const isShareUse = decidesApproval && isVoiceShareUseApprovalId(input?.artifactId);
    const readsApproval = actionId === APPROVAL_REQUEST_GET_ACTION_ID_V1;
    const lookupLedger = ctx?.onApprovalLookupDelivery && isVoiceApprovalLookup(actionId) ? resolveDecisionLedger() : undefined;
    const lookupTurn = lookupLedger?.currentPersonTurnSeq();
    const waitingRequests = readsApproval || (actionRequestId && (!ctx?.approvalStaysWithCaller || decidesApproval))
      ? (await getRegisteredVoiceVisualFeature())?.waitingRequests : undefined;
    const approvalScope = decidesApproval ? waitingRequests?.read().find(card => card.artifactId === input?.artifactId)?.scope : undefined;
    const explicitOpenHome = actionId === SESSION_OPEN_ACTION_ID_V1
      ? getActionSpec(actionId).invocationServerIdForInput?.(parameters) : null;
    const serverId = approvalScope?.serverId ?? boundAddress?.serverId ?? resolvedAddress?.serverId ?? explicitOpenHome ?? requestedHomeId
      ?? boundHomeId ?? defaultTarget?.serverId
      ?? ctx?.serverId ?? (normalizeId(input?.sessionTitle) ? null : capturedTargetServerId) ?? (
      !hasNaturalSessionReference ? currentAddress?.serverId ?? deps.currentServerId : null
    )
      ?? (sends ? getActionSpec(actionId).invocationServerIdForInput?.(parameters) : null)
      ?? ((opensOrSends || isGit) && typeof input?.sessionId === 'string'
        ? resolvePreferredServerIdForSessionId(input.sessionId.trim()) ?? null : null);
    let actionInput = boundAddress ? { ...input, returnToSessionId: boundAddress.sessionId }
      : defaultTarget ? { ...input, sessionId: defaultTarget.sessionId } : parameters;
    if (memoryQuery && memoryQuery.scope === undefined) {
      const projectRef = currentAddress
        && (!ctx?.serverId || areServerProfileIdentifiersEquivalent(ctx.serverId, currentAddress.serverId))
        ? resolveBoundMemoryProject(storage.getState(), currentAddress) : null;
      // No Project to search in, so nothing narrows the search.
      actionInput = { ...input, query: { ...memoryQuery, scope: projectRef ? { type: 'project', projectRef } : { type: 'global' } } };
    }
    if (actionId === SETTINGS_LIST_ACTION_ID_V1 && input) {
      const budget = voiceToolDiscoveryResultByteBudget(ctx?.callId);
      actionInput = { ...input, maxBytes: input.maxBytes === undefined ? budget
        : typeof input.maxBytes === 'number' ? Math.min(input.maxBytes, budget) : input.maxBytes };
    }
    if (actionId === 'agents.backends.list' && input && input.machineId === undefined
      && deps.currentExecutionTarget && serverId
      && areServerProfileIdentifiersEquivalent(serverId, deps.currentExecutionTarget.serverId)) {
      actionInput = { ...input, machineId: deps.currentExecutionTarget.machineId };
    }
    // A start that names no place runs on the computer of this call, in a private folder; a Project has its own default.
    if (actionId === 'session.spawn_new' && input
      && input.projectContext === undefined && input.sessionPlacement === undefined
      && input.managedTargetPlacement === undefined && input.managedCreation === undefined) {
      // A Preset, a Crew or another Session can bring its own folder.
      const bringsFolder = [input.directory, input.checkoutCreationDraft, input.profileId, input.crewId, input.crewRowId, input.sourceContext]
        .some(value => value != null);
      actionInput = { ...input,
        ...(deps.currentExecutionTarget && input.executionTarget === undefined ? { executionTarget: deps.currentExecutionTarget } : {}),
        ...(bringsFolder ? {} : { directory: { kind: 'managed' } }) };
    }
    const heldItem = actionId === 'session.message.send' && input?.heldItem !== undefined
      ? VoiceHeldItemV1Schema.safeParse(input.heldItem) : null;
    const visual = heldItem?.success ? await readTurnVisualTools(ctx) : null;
    if (heldItem) {
      if (!heldItem.success) return serializeVoiceActionExecuteResult(actionId, actionInputIssueFailure({ code: 'custom', path: ['heldItem'] }), { canonicalResult });
      const { heldItem: _heldItem, ...message } = asPlainObject(actionInput) ?? {};
      actionInput = message;
    }
    let spawnAgentTarget: AgentExecutionTargetV1 | undefined;
    let spawnSelection: Parameters<typeof readVoiceSpawnAlternative>[0] | undefined;
    if (actionId === 'session.spawn_new') {
      const bound = await bindVoiceSessionSpawnInput(actionInput);
      if (!bound.ok) {
        return serializeVoiceActionExecuteResult(actionId, bound, { canonicalResult });
      }
      actionInput = bound.input;
      spawnAgentTarget = bound.input.agentTarget;
      spawnSelection = bound.input;
    }
    // Git runs in the repository of the Session. A folder named here is made up, and the question would show it.
    if (isGit) {
      const { cwd: _cwd, ...request } = asPlainObject(actionInput) ?? {};
      if (gitSessionId) delete request.sessionId;
      actionInput = request;
    }
    const defaultSessionId = gitSessionId ?? currentAddress?.sessionId ?? (deps.resolveCurrentSessionAddress ? null : await deps.resolveSessionId(null));
    const actionSessionAddress = opensOrSends
      ? resolvedAddress ?? normalizeSessionAddress(serverId, normalizeId(asPlainObject(actionInput)?.sessionId) || defaultSessionId)
      : null;
    // Without a Session these are the Runs of all of them: the one list the Run forms choose from.
    const isRunAction = (ACTION_ID_FAMILIES_V1.execution_run_control as readonly ActionId[]).includes(actionId) && !normalizeId(input?.sessionId);
    const allRuns = actionId === 'execution.run.list' && isRunAction;
    const allRunsInput = { actionId: 'execution.run.list', fieldPath: 'sessionId', optionsSourceId: EXECUTION_RUN_ID_INPUT_OPTIONS_SOURCE_ID };
    const readRunChoices = (result: ActionExecuteResult) => result.ok
      ? result.result as PublicActionResultById['action.options.resolve'] : undefined;
    // That list also knows where a Run named by its id alone is, which no words of the person say.
    const namedRunId = isRunAction ? normalizeId(input?.runId) : null;
    const namedRun = namedRunId ? readRunChoices(await actionExecute('action.options.resolve', allRunsInput, { surface: 'voice', defaultSessionId: null,
      ...(serverId ? { serverId } : {}), ...(ctx?.signal ? { signal: ctx.signal } : {}) }))?.executionRunDetails?.find(run => run.runId === namedRunId) : undefined;
    if (namedRun) actionInput = { ...asPlainObject(actionInput), sessionId: namedRun.sessionId ?? null };
    const handle = deps.readVoiceAgentHandle?.();
    const presentHomes = boundHomeId !== undefined && (!handle?.actionInvocation || handle.actionInvocation.caller.kind === 'host');
    // Start the App’s credential projection while the Home reads its page.
    if (presentHomes) readUsableHomeServerIds();

    const runScope = handle?.accountLifetime.scope;
    const runOnAnotherHome = serverId && runScope && !areServerProfileIdentifiersEquivalent(serverId, runScope.serverId)
      && (opensOrSends || requestedHomeId !== undefined) && handle?.actionInvocation?.caller.kind === 'host';
    const expectedAccountId = approvalScope?.accountId ?? (runOnAnotherHome ? undefined : runScope?.accountId);
    const announceReplyAwaited = playHostText && sends && input?.reply === 'wait'
      ? (target: SessionAddress, signal?: AbortSignal) => announceVoiceReplyAwaited(playHostText,
        readSendWaitingBehindBlockedMessage(target, input)
          ? { waitingBehindBlockedMessage: true }
          : { title: readSendRecipientTitle(target) }, signal)
      : undefined;
    const onSessionReplyAwaited = ctx?.onSessionReplyAwaited || announceReplyAwaited
      ? (target: SessionAddress, signal?: AbortSignal) => {
        ctx?.onSessionReplyAwaited?.(target);
        announceReplyAwaited?.(target, signal);
      }
      : undefined;
    const trackSessionMessageSend: typeof voiceHooks.trackSessionMessageSend = (address, account) =>
      voiceHooks.trackSessionMessageSend(address, account, ctx?.deferredReplyStopSignal);
    const decisionKey = decidesApproval ? resolveVoiceSpokenDecisionRequestKey(actionId, actionInput) : null;
    const shownApprovalRequest = decisionKey
      ? resolveDecisionLedger().readShownApprovalRequest(decisionKey) ?? waitingRequests?.readShownApprovalRequest(input?.artifactId)
      : undefined;
    let lookedUpApprovalRequest: ShownApprovalRequest | undefined;
    const onApprovalRequestRead = readsApproval
      ? (request: ShownApprovalRequest) => { lookedUpApprovalRequest = request; }
      : undefined;
    const executeForInvocation = onSessionReplyAwaited || shownApprovalRequest || onApprovalRequestRead ? createFrontDoorActionExecute(undefined, {
      ...actionExecuteOptions,
      ...(onSessionReplyAwaited ? { onSessionReplyAwaited, trackSessionMessageSend } : {}),
      ...(shownApprovalRequest ? { shownApprovalRequest } : {}),
      ...(onApprovalRequestRead ? { onApprovalRequestRead } : {}),
    }) : invocationExecute;
    const invoke = (sendExecute = executeForInvocation, signal = ctx?.signal) => executeSpokenAction(sendExecute, allRuns ? 'action.options.resolve' : actionId, allRuns
      ? allRunsInput : actionInput, {
        surface: 'voice',
        // A send's Voice operands have already been validated and bound to the native Action input.
        ...(sends ? {} : { voiceActionTransport: 'mounted_client' as const }),
        ...(actionId === 'session.spawn_new' ? { onSessionCreationPrepared: (selection: Parameters<typeof readVoiceSpawnAlternative>[0]) => {
          spawnAgentTarget = selection.agentTarget;
          spawnSelection = selection;
        } } : {}),
        ...(expectedAccountId ? { expectedAccountId } : {}),
        ...(voiceCallAttemptId ? { voiceCallAttemptId } : {}),
        defaultSessionId: allRuns ? null : defaultSessionId,
        ...(namedRun?.machineId ? { executionRunTargetMachineId: namedRun.machineId } : {}),
        ...(serverId ? { serverId } : {}),
        ...(actionRequestId ? { actionRequestId } : {}),
        ...(signal ? { signal } : {}),
      }, ctx?.turnOrigin, deps.playHostText, { ledger: resolveDecisionLedger(), personTurnSeq: ctx?.personTurnSeq,
        ...(heldItem ? { reviewOnCard: true } : {}), ...(waitingRequests || ctx?.approvalStaysWithCaller ? {} : { unasked: true }) }, decidesApproval ? {
        ...ctx,
        onApprovalDecision(disposition, answer) {
          if (ctx?.reportApprovalSettlement) return;
          const tells = disposition !== 'conflict' && waitingRequests?.decided(input?.artifactId, answer, ctx?.stopSignal);
          if (!isShareUse && !tells && disposition !== 'new') ctx?.delegateOutcomeSpeech?.();
        },
      } : ctx);
    const nameTimedOutRecipient = <Result extends ActionExecuteResult>(result: Result): Result => {
      const timeout = result.ok ? undefined : readSessionReplyTimeoutFailureDetailsV1(result);
      const target = timeout?.inputMessageRef?.session ?? actionSessionAddress;
      const title = timeout && target ? readSendRecipientTitle(target) : '';
      return title && !result.ok ? { ...result, details: { ...asPlainObject(result.details), title } } : result;
    };
    let res: Awaited<ReturnType<typeof invoke>>;
    try {
      if (!heldItem?.success && waitingRequests && decidesApproval
        && (!ctx?.approvalStaysWithCaller || waitingRequests.readAsked(input?.artifactId))) {
        let title: string | null = null;
        if (!isShareUse && (input?.decision === 'reject' || input?.decision === 'cancel')) {
          // A no counts at once, so Voice names what it left and a misheard one is noticed. A decided request no longer holds what it was about.
          const [{ readShortApprovalQuestion }, { resolveDefaultActionInvocationServerId }] = await Promise.all([
            import('@/voice/context/spokenApprovalQuestion'), import('@/sync/ops/actions/defaultActionExecutor'),
          ]);
          const decidedOn = resolveDefaultActionInvocationServerId(actionId, actionInput, { surface: 'voice', defaultSessionId, serverId },
            actionExecuteOptions.resolveServerIdForSessionId);
          if (decidedOn) title = await readShortApprovalQuestion(String(input.artifactId), decidedOn, readVoicePrivacySettings(storage.getState().settings));
        }
        res = await invoke();
        if (isShareUse && res.ok && !isVoiceActionApprovalPending(res.result)) ctx?.stopFurtherEffects?.();
        if (title && res.ok) res = { ...res, result: { ...asPlainObject(res.result), title } };
      } else if (!heldItem?.success && waitingRequests && actionRequestId && !ctx?.approvalStaysWithCaller) {
        const gitTargetSessionId = isGit ? normalizeId(asPlainObject(actionInput)?.sessionId) || defaultSessionId : null;
        const gitTarget = gitTargetSessionId
          ? normalizeSessionAddress(serverId ?? actionExecuteOptions.resolveServerIdForSessionId(gitTargetSessionId), gitTargetSessionId)
          : null;
        res = await waitingRequests.follow({ actionId, input: actionInput, target: actionSessionAddress ?? gitTarget,
          signal: ctx?.signal, stopSignal: ctx?.stopSignal,
          cardKey: actionRequestId, once: true, run: async ({ signal, ask, isWanted, onSending, onSessionReplyAwaited }) => {
            const result = await invoke(undefined, signal);
            if (result.voiceApprovalGuidance === undefined || !isVoiceActionApprovalPending(result.ok ? result.result : null)) return result;
            const [{ settleAskedAction }, { resolveDefaultActionInvocationServerId }, { readSpokenApprovalQuestion }] = await Promise.all([
              import('@/voice/visual/voiceWaitingRequest'), import('@/sync/ops/actions/defaultActionExecutor'), import('@/voice/context/spokenApprovalQuestion'),
            ]);
            // The Home that ran the Action holds its request.
            const askedOn = resolveDefaultActionInvocationServerId(actionId, actionInput, { surface: 'voice', defaultSessionId, serverId },
              actionExecuteOptions.resolveServerIdForSessionId);
            const onAnswered = () => {
              onSending();
              // The approved message's answer comes back here, so its Session isn't reported as finished besides.
              if (sends && input?.reply === 'wait' && actionSessionAddress) onSessionReplyAwaited(actionSessionAddress);
            };
            return askedOn ? settleAskedAction({ result, actionId, requestId: actionRequestId, scope: { serverId: askedOn },
              ask, onAnswered, decisionLedger: resolveDecisionLedger(),
              onSettled: (settled, account) => {
                if (!sends || !actionSessionAddress) return settled;
                // The Machine sent the approved message, so the App notes here which answer is still owed.
                if (isWanted() && asPlainObject(input?.recipient)?.kind !== 'execution_run') {
                  trackSessionMessageSend(actionSessionAddress, account)(settled);
                }
                return nameTimedOutRecipient(settled);
              },
              ...(result.voiceApprovalGuidance === 'spoken_decision' ? { readSpokenQuestion: (artifactId, account) => readSpokenApprovalQuestion({
                artifactId, account, input: actionInput, prefs: readVoicePrivacySettings(storage.getState().settings) }) } : {}) }) : result;
          } });
      } else if (!heldItem?.success) res = await invoke();
      else if (!visual?.computer) res = { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', details: { reason: 'held_item_unavailable' } };
      else {
        const share = visual.computer;
        const message = asPlainObject(actionInput) ?? {};
        const sessionId = normalizeId(message.sessionId);
        res = await visual.feature.waitingRequests.follow({ actionId, input: actionInput, target: actionSessionAddress,
          signal: ctx?.signal, stopSignal: ctx?.stopSignal,
          subject: share.signal, cardKey: JSON.stringify([actionId, actionSessionAddress, heldItem.data]),
          onSessionReplyAwaited: ctx?.onSessionReplyAwaited,
          run: async ({ signal, ask, isWanted, onSending, onSessionReplyAwaited }) => {
            const { prepareHeldItemSend } = await import('@/voice/visual/heldItemSend');
            const held = await prepareHeldItemSend({ share, item: heldItem.data, message: String(message.message ?? ''), sessionId, signal, isWanted, onSending });
            return held.ok ? nameTimedOutRecipient(await invoke(createFrontDoorActionExecute(undefined, { ...actionExecuteOptions, trackSessionMessageSend,
              onSessionReplyAwaited: (target, signal) => {
                onSessionReplyAwaited(target);
                announceReplyAwaited?.(target, signal);
              }, ...held.options,
              onBlockingApprovalPending: ({ artifactId, scope }) => { ask(artifactId, scope); } }), signal)) : held;
          } });
      }
    } catch (error) {
      // An aborted invocation that throws supplied no completed disposition.
      // Present its cancellation as a tool result; unrelated failures still
      // propagate to their owner.
      if (ctx?.signal?.aborted) return jsonError('tool_cancelled', 'tool_cancelled');
      throw error;
    }
    let executedPayload: Record<string, unknown> | undefined;
    if (actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 && res.ok) {
      const delivery = SessionMessageSendActionResultV1Schema.safeParse(res.result).data;
      const arrived = ({ status }: SessionMessageSendResultV1) => status === 'accepted' || status === 'alreadyAccepted'
        || status === 'held' || status === 'replied';
      if (delivery && 'kind' in delivery) {
        if (!delivery.results.every(({ result }) => result.ok && arrived(result.result))) ctx?.stopFurtherEffects?.();
      } else if (delivery) {
        if (input?.sessionId === undefined && arrived(delivery) && sendTurn
          && sendTurn.ledger.readSendRecipientAskedTurn() === askedTurn) {
          sendTurn.ledger.recordSendRecipientAskedTurn(undefined);
        }
        if (!arrived(delivery)) ctx?.stopFurtherEffects?.();
        else if (delivery.status !== 'held') {
          const receipt = delivery.status === 'replied' ? delivery.inputMessageRef?.session : undefined;
          const target = receipt ?? actionSessionAddress;
          if (target) {
            const title = readSendRecipientTitle(target);
            const waitingBehindBlockedMessage = delivery.status === 'accepted' && input?.reply !== 'wait'
              && readSendWaitingBehindBlockedMessage(target, input);
            if (title || waitingBehindBlockedMessage) {
              executedPayload = { ...delivery, ...(title ? { title } : {}),
                ...(waitingBehindBlockedMessage ? { waitingBehindBlockedMessage } : {}) };
            }
          }
        }
      }
    }
    if (actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 && !heldItem?.success) res = nameTimedOutRecipient(res);
    if (isVoiceApprovalLookup(actionId)) {
      res = await includeBrowserReview(actionId, actionInput, res);
      if (res.ok && lookupLedger) {
        const guidance = res.voiceApprovalGuidance;
        ctx?.onApprovalLookupDelivery?.(delivered => {
          const output = asPlainObject(delivered);
          if (output?.ok !== true || lookupLedger.currentPersonTurnSeq() !== lookupTurn) return;
          const body = asPlainObject(output.result) ?? output;
          if (readsApproval) {
            if (guidance !== 'spoken_decision' || asPlainObject(body.request)?.status !== 'open') return;
            if (isVoiceBrowserReviewId(body.artifactId)) {
              lookupLedger.recordApprovalLookup(`approval:${body.artifactId}`);
              return;
            }
          }
          const announced = lookedUpApprovalRequest && waitingRequests?.readShownApprovalRequest(lookedUpApprovalRequest.artifactId);
          recordVoiceSpokenDecisionRequestsFromResult(lookupLedger, actionId, { ok: true, result: body }, lookedUpApprovalRequest, announced);
        });
      }
    }
    if (!res.ok && actionId === 'session.spawn_new' && res.errorCode === VOICE_AGENT_SELECTION_UNAVAILABLE_ERROR_CODE) {
      const error = classifyVoiceMachineError(Object.assign(new Error(res.errorCode), { code: res.errorCode }));
      if (!ctx?.signal?.aborted) deps.onSetupRequired?.(error);
      res = { ...res, errorCode: error.kind,
        details: { reason: error.reason, recoveryAction: error.recoveryAction } };
    }
    // Preserve the canonical effect disposition after dispatch. Reads remain
    // delivery-cancellable; effects may already have committed or be pending.
    if (ctx?.signal?.aborted && (
      isVoiceSdkSafeActionSpec(getActionSpec(actionId))
      || (!res.ok && res.errorCode === 'cancelled')
    )) {
      return jsonError('tool_cancelled', 'tool_cancelled');
    }
    const choices = allRuns ? readRunChoices(res) : undefined;
    const listed = choices?.executionRunDetails?.filter(run => input?.status === undefined || run.status === input.status);
    if (listed && res.ok) {
      res = { ...res, result: { ...(choices?.executionRunListIncomplete ? { incomplete: true } : { total: listed.length }),
        runs: listed.slice(0, typeof input?.limit === 'number' ? input.limit : undefined).map(({ machineId: _machineId, ...run }) => run) } };
    }
    const found = memoryQuery && res.ok ? MemorySearchResultV1Schema.safeParse(res.result) : null;
    const foundScope = found?.success ? readToolAccountScope(ctx) : null;
    if (found?.success && foundScope && res.ok) {
      res = { ...res, result: await placeMemoryHits(found.data, { query: String(memoryQuery?.query), scope: foundScope,
        context: { surface: 'voice', serverId: foundScope.serverId, ...(ctx?.signal ? { signal: ctx.signal } : {}) } }) };
    }
    let spawnObservedSession: VoiceSpawnObservedSession | undefined;
    if (actionId === 'session.spawn_new' && res.ok) {
      // The Action owner already validated its settlement. Only its success
      // supplies a child address; pending/approval never opens the source Session.
      // Voice starts Sessions on a Machine; its input has no way to name the Home as the place.
      const spawned = res.result as ReturnType<typeof projectSessionSpawnNewActionResultV1>;
      if (spawned.type === 'success') {
        const address = { sessionId: spawned.sessionId, serverId: spawned.executionTarget.serverId };
        // The input receipt describes admission. Attach the latest turn's state
        // when Sync has already published it for this newly created Session.
        if (spawned.disposition === 'created' && spawned.initialInput.status === 'accepted') {
          const session = resolveVoiceContextSessionFromState(address, storage.getState());
          if (session?.latestTurnStatus) {
            const issue = session.latestTurnStatus === 'failed' ? session.lastRuntimeIssue : null;
            spawnObservedSession = { id: address.sessionId, latestTurnStatus: session.latestTurnStatus,
              ...(issue ? { lastRuntimeIssue: { code: issue.code } } : {}) };
          }
        }
        // Presentation is best effort after creation: a navigation failure must
        // not turn a committed create into a retryable failure.
        fireAndForget(actionExecute('session.open', address, {
          surface: 'voice', defaultSessionId: address.sessionId, serverId: address.serverId,
        }).then(requireActionSuccess), { tag: 'VoiceTools.openCreatedSession' });
      }
    }
    if (presentHomes && (res.ok || res.errorCode === 'home_unavailable')) {
      const homes = (readUsableHomeServerIds() ?? [boundHomeId]).map(id => ({
        serverId: id,
        serverName: resolveHomeListDisplayLabel(getServerProfileById(id), id, boundHomeId),
        availability: getSessionListQueryHomeAvailability(id),
      }));
      const pageHome = { serverId, boundHomeId, homes };
      res = res.ok ? { ...res, result: { ...asPlainObject(res.result), ...pageHome } }
        : { ...res, details: { ...asPlainObject(res.details), ...pageHome } };
    }
    // The hint describes the caller's screen, even when the list targets another Home.
    if (actionId !== CURRENT_UI_CONTEXT_READ_ACTION_ID && (res.ok ? listsSessions : res.errorCode === 'session_not_selected')) {
      const screen = await readAdmittedCurrentUiContext(false, { ...ctx, approvalStaysWithCaller: true });
      const openSession = screen.ok ? screen.result?.session : undefined;
      if (openSession) res = res.ok ? { ...res, result: { ...asPlainObject(res.result), openSession } }
        : { ...res, details: { ...asPlainObject(res.details), openSession } };
    }
    const spawnFailure = actionId === 'session.spawn_new' ? readSessionSpawnNewFailure(res) : null;
    const alternativeAgent = spawnFailure?.code === 'spawn_failed' && spawnSelection
      ? await readVoiceSpawnAlternative(spawnSelection, actionExecute, ctx?.signal) : undefined;
    const resultOptions = { canonicalResult, executedPayload, agentTarget: spawnAgentTarget, alternativeAgent, spawnFailure, spawnObservedSession };
    return serializeVoiceActionExecuteResult(actionId, res, resultOptions);
  };

  const namedAnswerError = jsonError;
  const answerUserActionRequest = async (
    parameters: unknown,
    context?: VoiceToolInvocationContext,
    canonicalResult = false,
  ): Promise<string> => {
    const actionId = SESSION_USER_ACTION_ANSWER_ACTION_ID_V1;
    const jsonError: typeof namedAnswerError = canonicalResult
      ? (errorCode, error = errorCode, payload) => {
        const { details, ...facts } = payload ?? {};
        return serializeVoiceActionExecuteResult(actionId, {
          ok: false, errorCode, error,
          ...(payload ? { details: { ...facts, ...asPlainObject(details) } } : {}),
        }, { canonicalResult });
      }
      : namedAnswerError;
    const spec = getActionSpec(actionId);
    const parsed = (spec.surfaceBindings?.voice?.inputSchema ?? spec.inputSchema).safeParse(parameters ?? {});
    if (!parsed.success) return jsonError('invalid_parameters', 'invalid_parameters');

    const data = asPlainObject(parsed.data);
    if (!data) return jsonError('invalid_parameters', 'invalid_parameters');
    const sessionIdParam = typeof data.sessionId === 'string' ? data.sessionId : null;
    const explicitSessionIdProvided = Boolean(normalizeId(sessionIdParam));
    const resolved = await resolveSessionIdOrError(sessionIdParam);
    if (!resolved.ok) return jsonError('session_not_selected', resolved.error);
    const ledger = resolveDecisionLedger();
    const notAnswered = 'Nothing was answered. Do not say that you answered the question.';
    const gone = `${notAnswered} That question is no longer waiting for an answer. Tell the person in your own words that the question is gone.`;
    const boundAddress = deps.resolveCurrentSessionAddress ? await deps.resolveCurrentSessionAddress() : deps.currentSessionAddress;
    const targetServerId = (boundAddress?.sessionId === resolved.sessionId ? boundAddress.serverId : undefined)
      ?? context?.serverId ?? deps.currentServerId ?? resolvePreferredServerIdForSessionId(resolved.sessionId);
    const address = normalizeSessionAddress(targetServerId, resolved.sessionId);
    const accountId = readToolAccountScope({ ...context, serverId: targetServerId })?.accountId;
    const readSession = () => readPendingVoiceSession(resolved.sessionId, address);
    const questionKey = (sessionId: string, request: SessionPendingRequest) =>
      resolveVoiceSpokenDecisionRequestKey(actionId, {
        sessionId, requestId: request.id, ...pendingRequestOccurrenceFacts(request),
      }, targetServerId);
    const readQuestion = (sessionId: string, request: SessionPendingRequest | null) => {
      if (!request || context?.turnOrigin !== 'person') return null;
      const key = questionKey(sessionId, request);
      if (key) ledger.recordRequestObserved(key);
      const prefs = getVoiceContextFormatterPrefs({ settings: storage.getState().settings, sessionId, sessionAddress: address });
      if (!prefs.voiceSharePermissionRequests) return null;
      return { nextStep: formatUserActionRequest(sessionId, request.id, request.tool, request.arguments, prefs) };
    };
    const selected = await resolvePendingRequestSession(resolved.sessionId, 'user_action', data.requestId, {
      explicitSessionIdProvided, address,
    });
    if (!selected.ok) {
      const sessionId = resolved.sessionId;
      if (selected.errorCode === 'permission_request_not_found' && context?.turnOrigin === 'person' && data.disposition !== 'pass_up') {
        const session = readSession();
        const replacement = selectPendingRequestId(sessionId, session, 'user_action', undefined, address);
        if (replacement.ok) {
          const question = readQuestion(sessionId, resolvePendingRequestRecord(sessionId, session, 'user_action', replacement.requestId, address));
          if (question) return jsonError('spoken_decision_required', 'spoken_decision_required', { sessionId, details: { nextStep: `${gone} ${question.nextStep}` } });
        }
      }
      return jsonError(selected.errorCode, selected.errorCode, { sessionId, ...(selected.payload ?? {}),
        details: { nextStep: selected.errorCode === 'permission_request_not_found' ? gone : notAnswered } });
    }
    const sessionId = selected.sessionId;
    const requestId = selected.requestId;
    if (context?.turnOrigin && context.turnOrigin !== 'person' && data.disposition !== 'pass_up') {
      return jsonError('present_user_required', 'present_user_required', { sessionId, requestId,
        details: { nextStep: `${notAnswered} Wait for the person to give their answer.` } });
    }
    const requestRecord = resolvePendingRequestRecord(sessionId, readSession(), 'user_action', requestId, address);
    const disposition = data.disposition === 'pass_up' ? data.disposition : undefined;
    const questions = requestRecord ? buildAgentRequestSemanticSummary({
      kind: 'user_action', toolName: requestRecord.tool, toolInput: requestRecord.arguments,
    }).questions : [];
    if (!disposition && isAnsweredOnlyInAppForm(questions)) {
      return jsonError('action_interactive_review_required', 'action_interactive_review_required', { sessionId, requestId,
        details: { nextStep: ANSWER_USER_ACTION_IN_APP } });
    }
    const requestKey = requestRecord ? questionKey(sessionId, requestRecord) : null;
    if (requestKey && ledger.hasObservedRequest(requestKey)) {
      const { isVoiceQuestionInReview } = await import('./reviewVoiceQuestions');
      if (isVoiceQuestionInReview(ledger, requestKey)) {
        return jsonError('spoken_decision_required', 'spoken_decision_required', {
          details: { nextStep: 'Continue the Inbox review with reviewMyQuestions.' },
        });
      }
    }
    const answers = Array.isArray(data.answers)
      ? data.answers
          .map((entry) => asPlainObject(entry))
          .filter(Boolean)
          .map((entry) => ({
            question: typeof entry!.question === 'string' ? entry!.question.trim() : '',
            values: Array.isArray(entry!.values)
              ? entry!.values.filter((value): value is string => typeof value === 'string')
              // Released 0.2.2 preview ActionSpec compatibility. Remove with the
              // protocol `answer` reader after that mixed-version window closes.
              : typeof entry!.answer === 'string'
                ? [entry!.answer]
                : [],
            ...(typeof entry!.freeText === 'string' ? { freeText: entry!.freeText } : {}),
            ...(typeof entry!.note === 'string' ? { note: entry!.note } : {}),
          }))
          .filter((entry) => entry.values.length > 0 || entry.freeText !== undefined || entry.note !== undefined)
      : [];
    const decision = typeof data.decision === 'string' ? data.decision : null;
    const reason = typeof data.reason === 'string' ? data.reason.trim() : '';
    const hasUpdatedPermissions = Object.prototype.hasOwnProperty.call(data, 'updatedPermissions');
    if (answers.length === 1 && !answers[0]!.question) {
      const soleQuestion = questions.length === 1 ? questions[0]?.question : undefined;
      if (!soleQuestion) return jsonError('invalid_parameters', 'invalid_parameters', { sessionId, requestId,
        details: { nextStep: `${notAnswered} Specify which question the person answered.` } });
      answers[0]!.question = soleQuestion;
    }
    const directDecision =
      decision === 'approve'
        ? 'allow'
        : decision === 'reject'
          ? 'deny'
          : null;
    const derivedAnswers =
      answers.length === 0 && directDecision && !disposition
        ? resolveAskUserQuestionDecisionAnswers(requestRecord, directDecision)
        : undefined;
    const answersPayload = answers.length > 0 ? answers : derivedAnswers;
    const decisionPayload = decision;
    if (!disposition && answers.length === 0 && !decision) {
      return jsonError('invalid_parameters', 'invalid_parameters', { sessionId });
    }

    // Read the choices when a yes is ambiguous or the question has been replaced.
    if ((derivedAnswers === null && directDecision === 'allow') || (context?.turnOrigin === 'person' && !disposition && requestKey
      && ledger.heardOnlyAnother(requestKey, 'user_action:'))) {
      const question = readQuestion(sessionId, requestRecord);
      return jsonError('spoken_decision_required', 'spoken_decision_required', { sessionId, requestId,
        details: { nextStep: question ? `${notAnswered} ${question.nextStep}` : notAnswered } });
    }

    const res = await executeSpokenAction(
      actionExecute,
      'session.user_action.answer',
      {
        sessionId,
        requestId,
        ...(disposition ? { disposition } : pendingRequestOccurrenceFacts(requestRecord)),
        ...(answersPayload ? { answers: answersPayload } : {}),
        ...(decisionPayload ? { decision: decisionPayload } : {}),
        ...(reason ? { reason } : {}),
        ...(hasUpdatedPermissions ? { updatedPermissions: data.updatedPermissions } : {}),
      },
      {
        surface: 'voice',
        ...(accountId ? { expectedAccountId: accountId } : {}),
        serverId: targetServerId,
        defaultSessionId: sessionId,
        ...(resolveVoiceActionRequestId(context)
          ? { actionRequestId: resolveVoiceActionRequestId(context)! }
          : {}),
        ...(context?.signal ? { signal: context.signal } : {}),
      },
      context?.turnOrigin,
      deps.playHostText,
      { ledger, personTurnSeq: context?.personTurnSeq },
    );
    const question = !res.ok && res.errorCode === 'spoken_decision_required' ? readQuestion(sessionId, requestRecord) : null;
    return serializeVoiceActionExecuteResult(actionId, !res.ok ? {
      ...res,
      details: { ...asPlainObject(res.details), nextStep: question ? `${notAnswered} ${question.nextStep}`
        : res.errorCode === 'permission_request_not_found' ? gone : notAnswered },
    } : res, {
      canonicalResult,
      failurePayload: { sessionId, requestId },
      executedPayload: { status: 'done', sessionId, requestId },
    });
  };

  const readInvocationUiContext = (context?: VoiceToolInvocationContext): VoiceCurrentUiToolPort | undefined => {
    if (!deps.readVoiceAgentHandle) return deps.currentUiContext;
    const handle = deps.readVoiceAgentHandle();
    const invocation = handle?.actionInvocation;
    if (!handle || !invocation) return undefined;
    const actionContext = withSpokenActionAuthority({
      surface: invocation.surface, authority: invocation.authority,
      actionCaller: invocation.caller, serverId: handle.accountLifetime.scope.serverId,
      expectedAccountId: handle.accountLifetime.scope.accountId,
      ...(resolveVoiceActionRequestId(context) ? { actionRequestId: resolveVoiceActionRequestId(context)! } : {}),
      ...(context?.signal ? { signal: context.signal } : {}),
    }, context?.turnOrigin);
    return readCurrentUiContextActionReader(actionContext, { execute: actionExecute, context: actionContext }) ?? undefined;
  };

  const readAdmittedCurrentUiContext = async (
    includeRevealTargets: boolean,
    context?: VoiceToolInvocationContext,
  ): Promise<{ ok: true; result: VoiceCurrentUiContext | null } | { ok: false; response: string }> => {
    const unavailable = () => ({ ok: false as const, response: jsonError('current_ui_context_unavailable') });
    const cancelled = () => ({ ok: false as const, response: jsonError('tool_cancelled') });
    if (context?.signal?.aborted) return cancelled();
    const currentUiContext = readInvocationUiContext(context);
    if (!currentUiContext || !isVoiceActionAvailableInState(storage.getState(), CURRENT_UI_CONTEXT_READ_ACTION_ID)) {
      return unavailable();
    }
    // The local App owns both this tool and the current renderer that can reveal the target.
    const response = await execute(CURRENT_UI_CONTEXT_READ_ACTION_ID, { includeRevealTargets }, context, true);
    const admitted = JSON.parse(response) as ActionExecuteResult;
    if (!admitted.ok) return { ok: false, response };
    if (!admitted.result) return unavailable();
    if (context?.signal?.aborted) return cancelled();
    // The provider owns the descriptor. Its private semantic command payload stays there.
    return { ok: true, result: admitted.result as VoiceCurrentUiContext };
  };

  const readCurrentUiContext = async (
    parameters: unknown,
    context?: VoiceToolInvocationContext,
  ): Promise<string> => {
    const parsed = CurrentUiContextReadInputSchema.safeParse(parameters ?? {});
    if (!parsed.success) return jsonError('invalid_parameters', 'invalid_parameters');
    const admitted = await readAdmittedCurrentUiContext(parsed.data.includeRevealTargets ?? true, context);
    return admitted.ok ? JSON.stringify(admitted.result) : admitted.response;
  };

  const invokeCurrentUiCommand = async (
    parameters: unknown,
    context?: VoiceToolInvocationContext,
  ): Promise<string> => {
    const parsed = CurrentUiContextCommandInvokeInputSchema.safeParse(parameters ?? {});
    if (!parsed.success) return jsonError('invalid_parameters', 'invalid_parameters');
    const commandInput = parsed.data;
    if (context?.signal?.aborted) return jsonError('tool_cancelled', 'tool_cancelled');
    const currentUiContext = readInvocationUiContext(context);
    if (
      !currentUiContext
      || typeof currentUiContext.invokeCurrentUiCommand !== 'function'
      || !isVoiceActionAvailableInState(storage.getState(), CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID)
    ) {
      return jsonError('current_ui_command_unavailable', 'current_ui_command_unavailable');
    }
    // Retain this invocation's spoken origin and working Session through nested
    // contributed Actions while the canonical executor admits the command itself.
    const commandExecute = createFrontDoorActionExecute(undefined, {
      ...actionExecuteOptions,
      uiCurrentContextAction: request => executeCurrentUiContextAction(request, undefined, {
        ...currentUiContext,
        invokeCurrentUiCommand: command => currentUiContext.invokeCurrentUiCommand!({
          ...command,
          spokenActionRequest: { actionRequestId: resolveVoiceActionRequestId(context) ?? undefined,
            turnOrigin: context?.turnOrigin, playHostText: deps.playHostText,
            resolveCurrentSessionAddress: deps.resolveCurrentSessionAddress ?? (async () => deps.currentSessionAddress ?? null) },
        }),
      }),
    });
    const admitted = JSON.parse(await execute(CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, commandInput, context, true, commandExecute)) as ActionExecuteResult;
    return admitted.ok === true
      ? jsonOk({ result: asPlainObject(admitted.result)?.value })
      : JSON.stringify(admitted);
  };

  const invokeAction = async (
    parameters: unknown,
    context?: VoiceToolInvocationContext,
    canonicalResult = false,
  ): Promise<string> => {
    const refuse = (code: string) => canonicalResult
      ? serializeVoiceActionExecuteResult(ACTION_INVOKE_ACTION_ID, { ok: false, errorCode: code, error: code }, { canonicalResult })
      : jsonError(code, code);
    const parsed = getActionSpec(ACTION_INVOKE_ACTION_ID).inputSchema.safeParse(parameters ?? {});
    if (!parsed.success) return refuse('invalid_parameters');
    const actionInput = readVoiceActionInvocationInput(parsed.data);
    if (!actionInput) return refuse('invalid_parameters');
    if (context?.signal?.aborted) return refuse('tool_cancelled');
    const currentUiContext = readInvocationUiContext(context);
    if (
      !currentUiContext
      || typeof currentUiContext.invokeAction !== 'function'
      || !isVoiceActionAvailableInState(storage.getState(), ACTION_INVOKE_ACTION_ID)
    ) {
      return refuse('action_unavailable');
    }
    const outcome = await currentUiContext.invokeAction({
      action: actionInput.action,
      spokenActionRequest: { actionRequestId: resolveVoiceActionRequestId(context) ?? undefined,
        turnOrigin: context?.turnOrigin, playHostText: deps.playHostText,
        resolveCurrentSessionAddress: deps.resolveCurrentSessionAddress ?? (async () => deps.currentSessionAddress ?? null) },
      ...(actionInput.input === undefined ? {} : { input: actionInput.input }),
      ...(context?.signal ? { signal: context.signal } : {}),
    });
    if (canonicalResult) return serializeVoiceActionExecuteResult(ACTION_INVOKE_ACTION_ID,
      projectCurrentUiContextActionOutcome(outcome), { canonicalResult });
    // The shared dispatcher owns identity, policy, confirmation, target and
    // settlement. Voice projects only its bounded result, never a target
    // binding, raw Action input, or plugin/host diagnostic.
    if (outcome.ok) return jsonOk(outcome.result === undefined ? undefined : { result: outcome.result });
    const errorCode = outcome.errorCode ?? outcome.code;
    return jsonError(errorCode, errorCode);
  };

  const handlers: Record<string, VoiceToolHandler> = {};

  for (const spec of listVoiceToolActionSpecs()) {
    const actionId = spec.id as ActionId;
    const toolName = spec.bindings?.voiceClientToolName;
    if (
      !toolName
      || actionId === CURRENT_UI_CONTEXT_READ_ACTION_ID
      || actionId === CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID
      || actionId === ACTION_INVOKE_ACTION_ID
      || (actionId === CURRENT_UI_CONTEXT_REVEAL_ACTION_ID && (
        !(deps.readVoiceAgentHandle || hasRequiredVoiceCurrentUiPort(actionId, deps.currentUiContext))
        || !isVoiceActionAvailableInState(storage.getState(), actionId)
      ))
    ) continue;
    handlers[toolName] = async (parameters, context) => await execute(actionId, parameters, context);
  }

  if (
    CURRENT_UI_CONTEXT_READ_TOOL_NAME
    && (deps.readVoiceAgentHandle || hasRequiredVoiceCurrentUiPort(CURRENT_UI_CONTEXT_READ_ACTION_ID, deps.currentUiContext))
    && isVoiceActionAvailableInState(storage.getState(), CURRENT_UI_CONTEXT_READ_ACTION_ID)
  ) {
    handlers[CURRENT_UI_CONTEXT_READ_TOOL_NAME] = readCurrentUiContext;
  }
  if (
    CURRENT_UI_CONTEXT_COMMAND_INVOKE_TOOL_NAME
    && (deps.readVoiceAgentHandle || hasRequiredVoiceCurrentUiPort(CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, deps.currentUiContext))
    && isVoiceActionAvailableInState(storage.getState(), CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID)
  ) {
    handlers[CURRENT_UI_CONTEXT_COMMAND_INVOKE_TOOL_NAME] = invokeCurrentUiCommand;
  }
  if (
    ACTION_INVOKE_TOOL_NAME
    && (deps.readVoiceAgentHandle || typeof deps.currentUiContext?.invokeAction === 'function')
    && isVoiceActionAvailableInState(storage.getState(), ACTION_INVOKE_ACTION_ID)
  ) {
    handlers[ACTION_INVOKE_TOOL_NAME] = invokeAction;
  }

  // Voice surface overrides (extra UX behavior).
  handlers.answerUserActionRequest = answerUserActionRequest;

  handlers[VOICE_ACTION_EXECUTE_TOOL_NAME] = async (parameters, context) => {
    const target = resolveVoiceActionExecution(parameters);
    if (!target) return JSON.stringify({ ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' });
    const actionId = target.spec.id as ActionId;
    const handler = target.toolName ? handlers[target.toolName] : undefined;
    if ((target.toolName && !handler) || !isVoiceActionAvailableInState(storage.getState(), actionId)) {
      return JSON.stringify({ ok: false, errorCode: 'action_unavailable', error: 'action_unavailable' });
    }
    if (actionId === ACTION_INVOKE_ACTION_ID) return invokeAction(target.input, context, true);
    if (actionId === SESSION_USER_ACTION_ANSWER_ACTION_ID_V1) return answerUserActionRequest(target.input, context, true);
    // Reuse the same executor and host-captured turn origin for Voice overrides.
    if (!handler || (handler !== readCurrentUiContext && handler !== invokeCurrentUiCommand)) {
      return execute(actionId, target.input, context, true);
    }
    const result: unknown = JSON.parse(await handler(target.input, context));
    const failure = asPlainObject(result);
    return JSON.stringify(failure?.ok === false
      ? { ok: false, errorCode: failure.errorCode, error: failure.errorCode, details: result }
      : { ok: true, result });
  };

  return Object.freeze(handlers);
}
