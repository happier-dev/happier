import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { DECISION_ACTION_IDS, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, SESSION_TURN_CANCEL_ACTION_ID_V1, isComputerVoiceShareActionId } from '@happier-dev/protocol/actions/actionIds';
import { SETTINGS_DECLARATION_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/settingsDeclarationActionIdsV1';
import { VOICE_BRIEF_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/voiceConversationActionIdsV1';
import { SettingsDeclarationActionOutputSchemasV1 } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';
import { isActionOutcomeUnknownErrorCodeV1, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { INVALID_VOICE_ACTION_MESSAGE } from '@happier-dev/protocol/voice/actions';
import { voiceSendAskWhichSession } from '@happier-dev/protocol/actions/executor/sessionScope';
import { ScmOperationOutcomeSchema } from '@happier-dev/protocol/scm/operationOutcome';
import { ApprovalRequestStatusSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { readSessionReplyReturnFailureDetailsV1, readSessionReplyTimeoutFailureDetailsV1, SessionMessageSendActionResultV1Schema, type SessionMessageSendResultV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SessionSpawnNewActionResultV1Schema, type SessionSpawnNewResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';
import { describeSessionLastTurnFailure } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { resolveVoiceSessionLabel } from '@/voice/context/resolveVoiceSessionLabel';
import {
  describeQueuedSessionSend, describeSessionReplyTimeout, describeSessionSendResumeFailure, readSessionReplyTimeoutDisposition,
} from '@/sync/ops/actions/sessionReplyTimeoutPresentation';
import { describeActionExecutionPrerequisite, resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { splitVoiceApprovalAsk, isVoiceShareUseApprovalId } from '@/sync/ops/actions/voiceActionApprovalAuthority';
import { resolveSessionSpawnNewResultFailureMessage } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import { VOICE_WATCH_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/voiceConversationActionIdsV1';
import { VoiceAfterCallNotificationSchema } from '@happier-dev/protocol/actions/voiceConversationActionFamily';
import { resolveVoiceExecutionSpec, VOICE_ACTION_EXECUTE_TOOL_NAME } from '@/voice/tools/voiceActionExecution';
import { summarizeReviewedForm } from '@/voice/visual/voiceReviewedForm';
import { describeUnconfirmedBrowserInput } from '@/voice/visual/voiceBrowserWork';
import type { LocalVoiceAgentToolResultEntry } from '@/voice/tools/localVoiceEffectOutcomeCustody';

const [, , settingsSetActionId] = SETTINGS_DECLARATION_ACTION_IDS_V1;
const [approvalRequestDecideActionId] = DECISION_ACTION_IDS;

export type SpokenActionOutcome = string | Readonly<{ kind: 'delegated_reply' }>;

export const VOICE_FINISH_AFTER_READOUT_INSTRUCTION = 'The app has already told the person how this ended, so do not repeat the readout or the Action, '
  + 'use the readout as the result, and do what remains of the person’s request or end silently if nothing remains.';

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

export function isHeldApprovalToolResult(value: unknown): boolean {
  const envelope = record(value);
  return envelope?.ok === false && envelope.errorCode === 'approval_result_held';
}

export function resolveSessionMemoryOffSpokenOutcome(result: unknown): string | null {
  const envelope = record(result);
  return envelope?.ok === false && envelope.errorCode === 'action_disabled'
    && record(envelope.details)?.reason === 'session_memory_off'
    ? t('voiceSurface.sessionMemoryOff') : null;
}

/** These Actions have an owner-produced disposition, rather than a model-authored answer. */
export function readSpokenActionOutcomeOwner(toolName: string, input: unknown) {
  const requestedActionId = resolveVoiceExecutionSpec(toolName, input)?.id;
  const args = record(toolName === VOICE_ACTION_EXECUTE_TOOL_NAME ? record(input)?.input : input);
  if (requestedActionId === VOICE_WATCH_START_ACTION_ID_V1 && record(args?.target)?.afterCall) return requestedActionId;
  const owner = ([settingsSetActionId, approvalRequestDecideActionId, SESSION_MESSAGE_SEND_ACTION_ID_V1,
    SESSION_SPAWN_NEW_ACTION_ID_V1, VOICE_BRIEF_REQUEST_ACTION_ID_V1] as const)
    .find(actionId => requestedActionId === actionId) ?? null;
  if (owner === SESSION_MESSAGE_SEND_ACTION_ID_V1) {
    // A waited-for answer belongs to the existing reply lifecycle.
    if (args?.reply === 'wait' || args?.wait === true) return null;
  }
  return owner;
}

export function readVoiceAfterCallFollowText(notification: unknown, event: unknown, watchingInCall?: unknown): string | null {
  const followInCall = (reason: string) => watchingInCall === true ? `${reason} ${t('voiceSurface.followInCall')}` : reason;
  switch (VoiceAfterCallNotificationSchema.safeParse(notification).data) {
    case 'armed': return event === 'needs_you' ? t('voiceSurface.followAfterCallNeedsYou') : t('voiceSurface.followAfterCallFinished');
    case 'already_finished': return t('voiceSurface.followAfterCallAlreadyFinished');
    case 'notifications_off': return followInCall(t('voiceSurface.followAfterCallOff'));
    case 'no_device': return followInCall(t('voiceSurface.followAfterCallNoDevice'));
    case 'notifications_unavailable': return t('voiceSurface.followAfterCallUnavailable');
    default: return null;
  }
}

/** Direct tools flatten the envelope; action_execute retains it. Transport metadata and a previous presentation are not owner output. */
function readOwnerOutput(envelope: Record<string, unknown>) {
  const { ok: _ok, summary: _summary, ...result } = record(envelope.result) ?? envelope;
  const { ask, body } = splitVoiceApprovalAsk(result);
  return { body, ask: ask.voiceApprovalGuidance ? ask : splitVoiceApprovalAsk(envelope).ask };
}

function readSendPresentation(body: Record<string, unknown>) {
  const { title, waitingBehindBlockedMessage, ...delivery } = body;
  return {
    title: typeof title === 'string' ? title : undefined,
    waitingBehindBlockedMessage: waitingBehindBlockedMessage === true,
    result: SessionMessageSendActionResultV1Schema.safeParse(delivery).data,
  };
}

function readReplyFailureReceipt(result: unknown) {
  return readSessionReplyTimeoutFailureDetailsV1(result) ?? readSessionReplyReturnFailureDetailsV1(result);
}

export function readDeliveredAnswerSessionAddress(result: unknown): SessionAddress | undefined {
  const envelope = record(result);
  if (envelope?.ok !== true) return undefined;
  const { body } = readOwnerOutput(envelope);
  if (body.status !== 'replied') return undefined;
  const reply = readSendPresentation(body).result;
  if (!reply || 'kind' in reply || reply.status !== 'replied' || reply.outcome.kind !== 'answer'
    || !('text' in reply.outcome) || !reply.outcome.text.trim()) return undefined;
  const messageRef = 'messageRef' in reply.outcome ? reply.outcome.messageRef : reply.inputMessageRef;
  return messageRef?.session;
}

/** While its request is open, no Action has done anything: say so, and what the person has to do. */
export function resolveOpenRequestOutcome(result: unknown, browserOnly = false): string | null {
  const envelope = record(result);
  if (envelope?.ok !== true) return null;
  const { body, ask } = readOwnerOutput(envelope);
  const request = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(body);
  if (!request.success) return null;
  const shareUse = isVoiceShareUseApprovalId(request.data.artifactId);
  if (browserOnly && !request.data.browserForm && !shareUse) return null;
  if (ask.voiceApprovalGuidance === 'tap_required') return t('voiceSurface.approvalTapRequired');
  const { browserForm } = request.data;
  if (browserForm && ask.voiceApprovalFormOnCard) return t('voiceSurface.approvalAnswerRequired');
  return [ask.voiceApprovalQuestion, browserForm && summarizeReviewedForm(browserForm), t('voiceSurface.approvalAnswerRequired')].filter(Boolean).join(' ');
}

function readTurnStopContinuingHelpers(body: Record<string, unknown>): number | undefined {
  if (body.requested !== true) return undefined;
  const count = body.continuingHelperCount;
  return typeof count === 'number' && count > 0 ? count : undefined;
}

/** Use the existing exact readout for outcomes that Voice can say directly. */
export function readActionReadoutDisposition(result: unknown): 'told' | 'end' | undefined {
  if (readVoiceSendPreflightNextStep(result)) return 'end';
  if (readReplyFailureReceipt(result)) return 'told';
  if (describeUnconfirmedBrowserInput(result)) return 'end';
  const envelope = record(result);
  if (envelope?.ok !== true) return;
  const { body } = readOwnerOutput(envelope);
  const execution = body.execution;
  if (readTurnStopContinuingHelpers(body) !== undefined || readReplyFailureReceipt(execution)) return 'told';
  const sent = readSendPresentation(record(record(execution)?.result) ?? body).result;
  if (!sent) return readGitReport(result)?.worked === true ? 'told' : undefined;
  if ('kind' in sent) {
    return sent.results.some(({ result }) => !result.ok || result.result.status === 'held' || sendReadoutEndsTurn(result.result))
      ? 'end' : 'told';
  }
  return sendReadoutEndsTurn(sent) ? 'end' : 'told';
}

function sendReadoutEndsTurn(result: SessionMessageSendResultV1): boolean {
  return result.status === 'rejected' || result.status === 'outcomeUnknown'
    || result.status === 'failed' || result.status === 'cancelled';
}

/** What a Git Action reports beside its result, also behind a yes: files it kept, or why it did not work. */
export function readGitReport(result: unknown): Readonly<{ worked: boolean; says: string }> | null {
  const envelope = record(result);
  if (envelope?.ok !== true) return null;
  const { body } = readOwnerOutput(envelope);
  const outcome = ScmOperationOutcomeSchema.safeParse((record(record(body.execution)?.result) ?? body).outcome).data;
  if (!outcome?.message) return null;
  const worked = outcome.kind === 'succeeded';
  return { worked, says: worked ? `${t('common.done')}. ${outcome.message}` : outcome.message };
}

/** The direct readout and the waiting card use the same reason for a failed send. */
export function readVoiceSendFailurePresentation(result: unknown): Readonly<{ explanation: string; notSent: boolean }> | null {
  const failure = record(result);
  if (failure?.ok !== false) return null;
  const { errorCode } = failure;
  if (errorCode === 'session_input_archived') {
    const explanation = resolveActionExecutionFailureMessage({ ok: false, errorCode }, '');
    // An archived Session refuses admission. Its rejection receipt may omit the no-effect flag.
    return explanation ? { explanation, notSent: failure.effectAttempted !== true } : null;
  }
  const details = record(failure.details);
  if (errorCode === 'target_unavailable' && failure.effectAttempted === false && details?.reason === 'reviewed_picture_changed') {
    return { explanation: t('approvals.conflictFailure'), notSent: true };
  }
  if (typeof details?.explanation !== 'string') return null;
  return { explanation: details.explanation,
    notSent: failure.effectAttempted === false && details.reason === 'held_item_unavailable' };
}

/** A message that was not sent; when the person's access is why, the App's own words for that refusal follow. */
function describeUnsentMessage(errorCode: unknown): string {
  const notSent = t('session.askRecord.notSent');
  const refusedAccess = errorCode === 'session_access_forbidden' || errorCode === 'session_input_unauthorized'
    || describeActionExecutionPrerequisite(errorCode)?.recovery === 'access';
  return refusedAccess ? `${notSent}. ${resolveActionExecutionFailureMessage({ ok: false, errorCode }, notSent)}` : notSent;
}

const describeUnconfirmedMessage = () => `${t('session.askRecord.unsure')}. ${t('session.askRecord.unsureHint')}`;

function describeHeldMessage(message: Extract<SessionMessageSendResultV1, { status: 'held' }>): string {
  const errorCode = record(message.failureCause)?.errorCode;
  const queued = t('session.pendingActivation.queued.title');
  const failureMessage = errorCode ? resolveActionExecutionFailureMessage({ ok: false, errorCode }, queued) : null;
  return failureMessage ?? queued;
}

function describeReplyFailure(result: unknown): string | undefined {
  const timeout = readSessionReplyTimeoutDisposition(result);
  if (timeout) {
    const title = record(record(result)?.details)?.title;
    return describeSessionReplyTimeout(timeout, typeof title === 'string' ? title : undefined);
  }
  const receipt = readSessionReplyReturnFailureDetailsV1(result);
  return receipt && describeSessionSend(receipt.admission, undefined);
}

function describeSessionSend(
  message: SessionMessageSendResultV1,
  title: string | undefined,
  blocked = false,
  includeRecipient = false,
): string {
  const nameRecipient = (text: string) => includeRecipient ? `${title}: ${text}` : text;
  switch (message.status) {
    case 'accepted':
    case 'alreadyAccepted':
      return describeQueuedSessionSend(message, title, blocked);
    case 'held': return nameRecipient(describeHeldMessage(message));
    case 'rejected': return nameRecipient(describeUnsentMessage(message.code));
    case 'outcomeUnknown': return nameRecipient(describeUnconfirmedMessage());
    case 'cancelled': return nameRecipient(t('voiceSurface.actionCanceled'));
    case 'failed':
      return message.code === 'session_input_turn_failed' ? nameRecipient(describeSessionLastTurnFailure(message.runtimeIssueV1))
        : `${describeSessionSend(message.admissionResult, title)}. ${describeSessionSendResumeFailure(message.errorDetail)}`;
    case 'replied': {
      const { outcome } = message;
      if (outcome.kind === 'answer' && 'text' in outcome && outcome.text.trim()) return nameRecipient(outcome.text);
      if (outcome.kind === 'failed') return nameRecipient(describeSessionLastTurnFailure(outcome.runtimeIssueV1));
      if (outcome.kind === 'cancelled') return nameRecipient(t('voiceSurface.actionCanceled'));
      if (outcome.kind === 'action_refused') return nameRecipient(describeUnsentMessage(outcome.code));
      if (outcome.kind === 'waiting_for_approval') return nameRecipient(t('voiceSurface.approvalTapRequired'));
      if (message.inputMessageRef) return title ? `${t('session.askRecord.sentTo')} ${title}` : t('session.askRecord.sent');
      return nameRecipient(t('session.askRecord.noAnswer'));
    }
  }
}

function hasUnconfirmedSendOutcome(
  envelope: ReturnType<typeof record>,
  send: ReturnType<typeof readSendPresentation> | undefined,
): boolean {
  const message = send?.result;
  return message && !('kind' in message) && message.status === 'outcomeUnknown'
    || envelope?.ok === false && isActionOutcomeUnknownErrorCodeV1(envelope.errorCode ?? envelope.code);
}

/** The send readout owns uncertainty for both a Pending receipt and a failed dispatch. */
export function isUnconfirmedVoiceSendResult(result: unknown): boolean {
  const envelope = record(result);
  return hasUnconfirmedSendOutcome(envelope,
    envelope?.ok === true ? readSendPresentation(readOwnerOutput(envelope).body) : undefined);
}

type SendPresentationPrefs = Parameters<typeof resolveVoiceSessionLabel>[1];

/** Only a stop from the shared decoder ends Hosted repair before executing Actions. */
function readVoiceSendPreflightNextStep(result: unknown) {
  const envelope = record(result);
  if (envelope?.ok !== false || envelope.errorCode !== 'invalid_tool_call') return;
  const nextStep = record(envelope.details)?.nextStep;
  if (nextStep === voiceSendAskWhichSession || nextStep === INVALID_VOICE_ACTION_MESSAGE) return nextStep;
}

/** A recipient refusal with this recovery asks the person to identify the Session. */
export function isVoiceSendRecipientQuestion(result: unknown): boolean {
  const refusal = parseActionExecuteFailure(result);
  const envelope = record(result);
  const code = envelope?.ok === false ? envelope.errorCode : undefined;
  return code === 'session_not_found' || code === 'session_id_ambiguous'
    || record(refusal?.details)?.nextStep === voiceSendAskWhichSession;
}

/** Present the saved value/decision disposition; an accepted or pending call is not completion. */
export function resolveSpokenActionOutcome(
  entry: LocalVoiceAgentToolResultEntry,
  prefs?: SendPresentationPrefs,
): SpokenActionOutcome | null {
  if (readVoiceSendPreflightNextStep(entry.result) === INVALID_VOICE_ACTION_MESSAGE) return INVALID_VOICE_ACTION_MESSAGE;
  if (isHeldApprovalToolResult(entry.result)) return t('voiceSurface.approvalResultHeld');
  const memoryOff = resolveSessionMemoryOffSpokenOutcome(entry.result);
  if (memoryOff) return memoryOff;
  const unconfirmedBrowserInput = describeUnconfirmedBrowserInput(entry.result);
  if (unconfirmedBrowserInput) return unconfirmedBrowserInput;
  const envelope = record(entry.result);
  const errorCode = envelope?.ok === false ? envelope.errorCode ?? envelope.code : undefined;
  if (errorCode === 'human_interrupted' || errorCode === 'user_canceled') {
    const explanation = errorCode === 'human_interrupted' && record(envelope?.details)?.explanation;
    if (typeof explanation === 'string') return explanation;
    const actionId = resolveVoiceExecutionSpec(entry.t, entry.args)?.id;
    if (actionId && isComputerVoiceShareActionId(actionId)) {
      return errorCode === 'human_interrupted' ? t('errors.personHadControl') : t('voiceSurface.actionCanceled');
    }
  }
  if (envelope?.ok === false && (envelope.errorCode ?? envelope.code) === 'present_user_required') {
    return t('voiceSurface.approvalTapRequired');
  }
  if (envelope?.ok === false && (envelope.errorCode ?? envelope.code) === 'spoken_decision_required') {
    // The result carries the open question: Voice reads it out instead of asking the person to wait for it.
    if (typeof record(envelope.details)?.nextStep === 'string') return null;
    return t('voiceSurface.approvalAnsweredEarly');
  }
  if (envelope?.ok === false && (envelope.errorCode ?? envelope.code) === 'approval_rejected') return t('voiceSurface.requestDeclined');
  const actionId = resolveVoiceExecutionSpec(entry.t, entry.args)?.id;
  if (envelope?.ok === true && actionId === SESSION_TURN_CANCEL_ACTION_ID_V1) {
    const count = readTurnStopContinuingHelpers(readOwnerOutput(envelope).body);
    if (count !== undefined) {
      return `${t('sessionWork.states.stopped')}. ${t('sessionWork.strip.stillWorking', { count })}.`;
    }
  }
  let send: ReturnType<typeof readSendPresentation> | undefined;
  if (actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1) {
    const replyFailure = describeReplyFailure(entry.result);
    if (replyFailure) return replyFailure;
    // No answer follows these, so they are said whether or not Voice waited for one.
    if (isVoiceSendRecipientQuestion(entry.result)) {
      return `${t('session.askRecord.notSent')}. ${t('errors.sessionNotSelected')}`;
    }
    send = envelope?.ok === true ? readSendPresentation(readOwnerOutput(envelope).body) : undefined;
    const message = send?.result;
    if (message && !('kind' in message) && message.status === 'held') {
      return describeSessionSend(message, send?.title);
    }
    if (hasUnconfirmedSendOutcome(envelope, send)) {
      return message && !('kind' in message) ? describeSessionSend(message, send?.title) : describeUnconfirmedMessage();
    }
    const refusal = readVoiceSendFailurePresentation(message && !('kind' in message) && message.status === 'rejected'
      ? { ok: false, errorCode: message.code } : envelope);
    if (refusal) return refusal.explanation;
  }
  const gitReport = readGitReport(envelope);
  if (gitReport) return gitReport.says;
  const owner = readSpokenActionOutcomeOwner(entry.t, entry.args);
  const unknown = t('errors.scmOutcomeUnknown');
  const unconfirmed = envelope?.ok === false && isActionOutcomeUnknownErrorCodeV1(envelope.errorCode ?? envelope.code);
  if (!owner) return unconfirmed ? unknown : null;
  if (parseActionExecuteFailure(entry.result)?.errorCode === 'cancelled') {
    return t('voiceSurface.actionCanceled');
  }
  if (envelope?.ok !== true) {
    if (owner === SESSION_SPAWN_NEW_ACTION_ID_V1 && unconfirmed) return t('voiceSurface.sessionStartUnsure');
    if (owner === SESSION_SPAWN_NEW_ACTION_ID_V1
      && (envelope?.errorCode === 'provider_model_ambiguous' || envelope?.errorCode === 'provider_model_not_found')) {
      // The carrier reads the returned labels or directs the person to the device picker.
      return null;
    }
    if (owner === SESSION_MESSAGE_SEND_ACTION_ID_V1) return describeUnsentMessage(envelope?.errorCode ?? envelope?.code);
    if (owner === SESSION_SPAWN_NEW_ACTION_ID_V1 && typeof envelope?.errorMessage === 'string'
      && envelope.errorMessage.trim()) return envelope.errorMessage.trim();
    if (owner === approvalRequestDecideActionId && record(envelope?.details)?.status === 'not_sent') {
      const notSent = t('voicePresence.browserWork.notSent');
      const reason = resolveActionExecutionFailureMessage(entry.result, '');
      return reason ? `${notSent}. ${reason}` : notSent;
    }
    if (owner === approvalRequestDecideActionId && unconfirmed && record(envelope?.details)?.clicked === true) {
      if (record(envelope?.details)?.formEmptied === true) return t('voicePresence.browserWork.formEmptiedUnconfirmed');
      return `${t('browserTool.clickedPage')}. ${t('voicePresence.browserWork.unconfirmed')}`;
    }
    const message = resolveActionExecutionFailureMessage(entry.result, unknown) ?? unknown;
    if (owner !== approvalRequestDecideActionId || message !== unknown) return message;
    const { decision } = record(entry.t === VOICE_ACTION_EXECUTE_TOOL_NAME ? record(entry.args)?.input : entry.args) ?? {};
    // Only a yes starts anything, so after a no that could not be saved the request at most still waits.
    return decision === 'reject' || decision === 'cancel' ? t('voiceSurface.approvalTapRequired') : unknown;
  }
  const openRequest = resolveOpenRequestOutcome(envelope);
  if (openRequest) return openRequest;
  const { body } = readOwnerOutput(envelope);
  if (owner === VOICE_WATCH_START_ACTION_ID_V1) {
    // Exact playback settled this readout. False records interruption; an
    // absent value leaves the readout for the ordinary model fallback.
    if (typeof body.notificationTold === 'boolean') return { kind: 'delegated_reply' };
    const args = record(entry.t === VOICE_ACTION_EXECUTE_TOOL_NAME ? record(entry.args)?.input : entry.args);
    return readVoiceAfterCallFollowText(body.notification, record(args?.target)?.afterCall, body.watchingInCall);
  }
  if (owner === VOICE_BRIEF_REQUEST_ACTION_ID_V1) {
    // Home may still be mounting Inbox. Its admitted delivery owns the answer;
    // a model tool-result follow-up would race that answer and speak twice.
    return body.status === 'waiting' || body.status === 'sent'
      ? { kind: 'delegated_reply' } : t('voiceMoments.briefNotSpoken');
  }
  if (owner === SESSION_SPAWN_NEW_ACTION_ID_V1) {
    // Creation is a validated domain settlement, not an Action { ok: false }
    // envelope. The host's presentation retains its bound Agent and alternative.
    switch (body.type) {
      case 'success': return t('voiceSurface.sessionCreated');
      case 'pending': return t('voiceSurface.sessionStartUnsure');
      case 'error': {
        if (body.code === 'cancelled') return t('voiceSurface.actionCanceled');
        const message = typeof envelope.errorMessage === 'string' ? envelope.errorMessage.trim() : '';
        return message || resolveSessionSpawnNewResultFailureMessage(body as Extract<SessionSpawnNewResultV1, { type: 'error' }>);
      }
    }
    return null;
  }
  if (owner === SESSION_MESSAGE_SEND_ACTION_ID_V1) {
    if (!send?.result) return describeUnconfirmedMessage();
    if ('kind' in send.result) {
      return send.result.results.map(({ target, result }, index) => {
        const label = (prefs && resolveVoiceSessionLabel(target, prefs, { fallbackLabel: '' }))
          || t('voiceSurface.sessionSendBatchRecipient', { number: index + 1 });
        if (!result.ok) {
          const message = isActionOutcomeUnknownErrorCodeV1(result.errorCode)
            ? describeUnconfirmedMessage() : describeUnsentMessage(result.errorCode);
          return `${label}: ${message}`;
        }
        return describeSessionSend(result.result, label, false, true);
      }).join('\n');
    }
    return describeSessionSend(send.result, send.title, send.waitingBehindBlockedMessage);
  }
  if (owner === settingsSetActionId) {
    return SettingsDeclarationActionOutputSchemasV1['settings.set'].safeParse(body).success
      ? t('common.done') : unknown;
  }
  // A decision on a reviewed browser form settles with what the page did, not with a request's status.
  if (body.status === 'page_answered') {
    const words = Array.isArray(body.pageMessages) ? body.pageMessages.join(' ') : '';
    return [t('voicePresence.browserWork.pageAnswered'), words].filter(Boolean).join(': ');
  }
  if (body.status === 'not_sent') return t('voicePresence.browserWork.notSent');
  // The yes is given; what counts now is how the start or the message itself ended.
  const replyFailure = describeReplyFailure(body.execution);
  if (replyFailure) return replyFailure;
  const executed = record(body.execution)?.result;
  const executedBody = record(executed);
  const executedId = SessionSpawnNewActionResultV1Schema.safeParse(executed).success ? SESSION_SPAWN_NEW_ACTION_ID_V1
    : executedBody && readSendPresentation(executedBody).result ? SESSION_MESSAGE_SEND_ACTION_ID_V1 : null;
  if (executedId) return resolveSpokenActionOutcome({ ...entry, t: VOICE_ACTION_EXECUTE_TOOL_NAME,
    args: { actionId: executedId, input: {} }, result: { ok: true, result: executed } }, prefs);
  if (body.status === 'executed' && isVoiceShareUseApprovalId(body.artifactId)) return null;
  const status = ApprovalRequestStatusSchema.safeParse(body.status);
  if (!status.success) return unknown;
  const decision = t(`approvals.status.${status.data}`);
  const named = typeof body.title === 'string' ? `${decision}: ${body.title}` : decision;
  const reason = status.data === 'failed' ? resolveActionExecutionFailureMessage(body.execution, '') : null;
  return reason ? `${named}. ${reason}` : named;
}
