import { ACTION_INVOKE_ACTION_ID_V1, APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, APPROVAL_REQUEST_GET_ACTION_ID_V1, APPROVAL_REQUEST_LIST_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_PERMISSION_RESPOND_ACTION_ID_V1, SESSION_USER_ACTION_ANSWER_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { VOICE_END_ACTION_ID_V1, VOICE_WATCH_START_ACTION_ID_V1, VOICE_WATCH_STOP_ACTION_ID_V1 } from '@happier-dev/protocol/actions/voiceConversationActionIdsV1';
import { mayStartAgentOrChangeWorkflowV1 } from '@happier-dev/protocol/actions/agentStartActions';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { VoiceHostTextPlayback } from '@happier-dev/plugin-sdk/voice/client';

import type { FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { UiActionExecutorContext } from '@/sync/ops/actions/defaultActionExecutor';
import {
  isVoiceActionApprovalPending,
  isVoiceSpokenDecisionAction,
  recordVoiceSpokenDecisionRequestsFromResult,
  resolveVoiceSpokenDecisionRequestKey,
  isVoiceShareUseApprovalId,
  type SpokenApprovalDecisionResult,
  type VoiceApprovalAsk,
  type VoiceApprovalGuidance,
  type VoiceSpokenDecisionLedger,
} from '@/sync/ops/actions/voiceActionApprovalAuthority';
import { resolveSpokenPermissionDecision } from '@/sync/domains/permissions/resolveSpokenPermissionDecision';
import { t } from '@/text';
import { isVoiceBrowserReviewId, type VoiceBrowserActionResult } from '@/voice/visual/voiceBrowserWork';
import { readVoicePrivacySettings } from '@/sync/domains/settings/readVoicePrivacySettings';
import { getStorage } from '@/sync/domains/state/storageStore';
import { selectVoiceCanApproveRequests } from '@/voice/context/voiceContextPrefs';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { getRegisteredVoiceVisualFeature, getVoiceSessionSnapshot, getVoiceSessionSpokenActionConfirmation } from '@/voice/session/voiceSessionStore';

import { mergeAbortSignals } from '@happier-dev/protocol/abortSignal';

export type SpokenActionTurnOrigin = 'person' | 'synthetic' | 'before_person_input';

export type SpokenActionDecisionTurn = Readonly<{
  ledger: VoiceSpokenDecisionLedger;
  personTurnSeq?: number;
  /** The approval names something the spoken words do not, so an Action that asks shows its card. */
  reviewOnCard?: boolean;
  /** The call is over here, so nobody hears the question of a new request and no spoken yes may count for it. */
  unasked?: boolean;
}>;

export function withSpokenActionAuthority(
  context: UiActionExecutorContext,
  turnOrigin?: SpokenActionTurnOrigin,
): UiActionExecutorContext {
  if (turnOrigin === undefined || turnOrigin === 'person') return context;
  return { ...context, authority: 'account_automation' };
}

/** Says why a tool still owes its result. The result doesn't wait for it, and its own reply follows once this is said. */
function announceWhileToolWaits(text: string, playHostText: VoiceHostTextPlayback | undefined, signal?: AbortSignal): void {
  if (!playHostText || signal?.aborted) return;
  fireAndForget(playHostText({ text, signal: signal ?? new AbortController().signal }),
    { tag: 'voice.toolWaitPlayback', logError: false });
}

/** The Action owner supplies the guidance. */
export function announceVoiceApprovalTap(
  guidance: VoiceApprovalGuidance | undefined,
  playHostText: VoiceHostTextPlayback | undefined,
  signal?: AbortSignal,
): void {
  if (guidance === 'tap_required') announceWhileToolWaits(t('voiceSurface.approvalTapRequired'), playHostText, signal);
}

/** A Session may answer only after minutes. This doesn't say "sent": the message can still be refused. */
export function announceVoiceReplyAwaited(
  playHostText: VoiceHostTextPlayback,
  presentation: Readonly<{ title?: string; waitingBehindBlockedMessage?: boolean }>,
  signal?: AbortSignal,
): void {
  const text = presentation.waitingBehindBlockedMessage
    ? t('voiceSurface.sessionReplyBlocked')
    : t('voiceSurface.sessionReplyAwaited', { title: presentation.title });
  announceWhileToolWaits(text, playHostText, signal);
}

/** A no only takes back, so it counts whether or not the question was read out. */
const isNo = (decision: unknown): boolean => decision === 'reject' || decision === 'cancel';

/** A form Voice wants to send lives with this call, not with an approval record; the ordinary spoken consent settles it. */
async function decideMountedReview(input: unknown): Promise<VoiceBrowserActionResult | null> {
  const { artifactId, decision } = readRecord(input);
  const shareUse = isVoiceShareUseApprovalId(artifactId);
  if (!shareUse && !isVoiceBrowserReviewId(artifactId)) return null;
  if (decision !== 'approve' && decision !== 'reject' && decision !== 'cancel') {
    return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
  }
  const feature = await getRegisteredVoiceVisualFeature();
  if (shareUse) {
    const answer = feature?.available ? await feature.waitingRequests.decideLocal(artifactId, decision) : undefined;
    return answer
      ?? { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
  }
  return feature?.available ? feature.browserWork.decide(artifactId, decision === 'approve' ? 'approve' : 'reject', 'voice')
    : { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
}

export function isVoiceApprovalLookup(actionId: ActionId): boolean {
  return actionId === APPROVAL_REQUEST_LIST_ACTION_ID_V1 || actionId === APPROVAL_REQUEST_GET_ACTION_ID_V1;
}

/** A form Voice wants to send waits like any other request, so a read of the open requests finds it too. */
export async function includeBrowserReview(
  actionId: ActionId, input: unknown, result: ActionExecuteResult & VoiceApprovalAsk,
): Promise<ActionExecuteResult & VoiceApprovalAsk> {
  const feature = await getRegisteredVoiceVisualFeature();
  const open = feature?.available ? feature.browserWork.readRequest() : null;
  if (!open) return result;
  const { voiceApprovalGuidance, ...request } = open;
  const asked = readRecord(input);
  if (actionId === APPROVAL_REQUEST_GET_ACTION_ID_V1) {
    const { artifactId, ...read } = request;
    if (asked.artifactId !== artifactId) return result;
    return { ok: true, result: { artifactId, request: read }, voiceApprovalGuidance };
  }
  const listed = result.ok ? readRecord(result.result) : {};
  if (!result.ok || !Array.isArray(listed.items) || (asked.status ?? 'open') !== 'open' || (asked.actionId ?? open.actionId) !== open.actionId
    || asked.workflowRunId !== undefined || asked.cursor !== undefined) return result;
  return { ...result, result: { ...listed, items: [request, ...listed.items] }, voiceApprovalGuidance };
}

/** Binds a bare answer to the question just heard. The Action still consumes the answer. */
export async function resolveSpokenApprovalAnswer(text: string, ledger: VoiceSpokenDecisionLedger, personTurnSeq: number) {
  const answer = resolveSpokenPermissionDecision(text, { yes: t('common.yes'), no: t('common.no') });
  if (answer !== 'approved' && answer !== 'denied') return null;
  const waiting = (await getRegisteredVoiceVisualFeature())?.waitingRequests;
  const request = waiting?.read().find(({ artifactId, guidance, sending }) => {
    if (guidance !== 'spoken_decision' || sending) return false;
    const key = resolveVoiceSpokenDecisionRequestKey(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, { artifactId });
    return key !== null && ledger.canAnswerOnlyQuestionJustHeard(key, personTurnSeq);
  });
  return request ? { actionId: APPROVAL_REQUEST_DECIDE_ACTION_ID_V1,
    input: { artifactId: request.artifactId, decision: answer === 'approved' ? 'approve' : 'reject' } } as const : null;
}

/** A request that needs the person's own tap takes no spoken yes. A spoken no takes it back. */
async function decideWaitingRequest(input: unknown): Promise<ActionExecuteResult | null> {
  const { artifactId, decision } = readRecord(input);
  const feature = await getRegisteredVoiceVisualFeature();
  if (feature?.waitingRequests.readAsked(artifactId)?.voiceApprovalGuidance !== 'tap_required') return null;
  if (decision === 'approve') return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
  // The person may have tapped yes already: only the owner of the request knows whether it was still open.
  const taken = await feature.waitingRequests.withdraw(String(artifactId));
  return taken && !taken.ok ? taken : { ok: true, result: { artifactId, status: 'canceled' } };
}

/** The person began to answer before the question was heard. The request is still open, so it is asked again. */
async function askOpenRequestAgain(input: unknown): Promise<(ActionExecuteResult & VoiceApprovalAsk) | null> {
  const { artifactId } = readRecord(input);
  const feature = await getRegisteredVoiceVisualFeature();
  return isVoiceBrowserReviewId(artifactId) ? feature?.available ? feature.browserWork.askAgain() : null
    : feature?.waitingRequests.readAsked(artifactId) ?? null;
}

type SpokenActionReply = Readonly<{
  endInReply?: boolean;
  stopFurtherEffects?: () => void;
  stopSignal?: AbortSignal;
  onApprovalDecision?: (disposition: 'new' | 'repeat' | 'conflict', result: SpokenApprovalDecisionResult) => void;
}>;

/** Consume shared admission facts; the live carrier owns only playback start. */
export async function executeSpokenAction(
  execute: FrontDoorActionExecute,
  actionId: ActionId,
  input: unknown,
  context: UiActionExecutorContext,
  turnOrigin?: SpokenActionTurnOrigin,
  playHostText?: VoiceHostTextPlayback,
  decisionTurn?: SpokenActionDecisionTurn,
  reply?: SpokenActionReply,
): Promise<ActionExecuteResult & VoiceApprovalAsk> {
  // A reply the App opened, such as the greeting or the report of a Session's answer, sends no message and starts no
  // Agent, Workflow or watch by itself: these run without an approval, so Voice asks and the person's next words decide.
  // A plugin's Action says itself whether it asks, and may only open a page.
  const unasked = turnOrigin !== undefined && turnOrigin !== 'person' && decisionTurn?.personTurnSeq === undefined;
  if (unasked && (actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 || actionId === VOICE_WATCH_START_ACTION_ID_V1
    || (actionId !== ACTION_INVOKE_ACTION_ID_V1 && mayStartAgentOrChangeWorkflowV1(actionId, input)))) {
    return { ok: false, errorCode: 'voice_tool_requires_user_input', error: 'voice_tool_requires_user_input',
      details: { nextStep: 'Nothing was done, because the person did not ask for it now. If it fits what they wanted, ask them, for example "Shall I tell it to run the tests?", and call this again only after they say yes. Otherwise leave it.' } };
  }
  const run = () => executeAdmittedSpokenAction(execute, actionId, input, context, turnOrigin, playHostText, decisionTurn, reply);
  const decide = async () => await decideMountedReview(input) ?? run();
  const decisionKey = resolveVoiceSpokenDecisionRequestKey(actionId, input, context.serverId);
  const answeringReadQuestion = actionId === SESSION_USER_ACTION_ANSWER_ACTION_ID_V1
    && Array.isArray(readRecord(input).answers)
    && !!decisionKey && decisionTurn?.ledger.hasObservedRequest(decisionKey) === true;
  if (isVoiceSpokenDecisionAction(actionId, input) || answeringReadQuestion) {
    const waiting = actionId === APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 && turnOrigin === 'person' ? await decideWaitingRequest(input) : null;
    if (waiting) return waiting;
    const approvalDecision = actionId === APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 ? readRecord(input).decision : undefined;
    if (approvalDecision === 'approve'
      && !selectVoiceCanApproveRequests(getStorage().getState().settings)) {
      return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
    }
    const isApprovalDecision = approvalDecision === 'approve' || approvalDecision === 'reject' || approvalDecision === 'cancel';
    const approval = isApprovalDecision && decisionKey && decisionTurn
      ? decisionTurn.ledger.takeApprovalDecision(decisionKey, turnOrigin, decisionTurn.personTurnSeq, approvalDecision, decide)
      : null;
    if (approval) {
      const result = approval.kind === 'conflict'
        ? Promise.resolve({ ok: false, errorCode: 'approval_conflict', error: 'approval_conflict' } as const)
        : approval.result;
      reply?.onApprovalDecision?.(approval.kind, result);
      return result;
    }
    const admitted = !isApprovalDecision && !!decisionKey && !!decisionTurn?.ledger.consumeDecision(decisionKey, turnOrigin, decisionTurn.personTurnSeq);
    const saidNo = !!decisionKey && turnOrigin === 'person' && isNo(approvalDecision);
    if (!admitted && !saidNo) {
      const mayAsk = decisionKey && decisionTurn && turnOrigin === 'person';
      const asked = mayAsk && actionId === APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 && !decisionTurn.ledger.needsFetchedApprovalReadout(decisionKey)
        ? await askOpenRequestAgain(input) : null;
      if (asked) return asked;
      let nextStep: string | undefined;
      if (mayAsk && actionId === APPROVAL_REQUEST_DECIDE_ACTION_ID_V1) {
        nextStep = 'Nothing was decided. Read this request with approval_request_get now, ask its question, and wait for the answer.';
      } else if (mayAsk && actionId === SESSION_PERMISSION_RESPOND_ACTION_ID_V1) {
        nextStep = selectVoiceCanApproveRequests(getStorage().getState().settings) && decisionTurn.ledger.hasObservedRequest(decisionKey)
          ? 'Nothing was decided. Ask the person this permission question again now, and wait for the answer.'
          : 'Nothing was decided. Ask the person to answer the permission request on the Session’s card.';
      }
      const errorCode = mayAsk ? 'spoken_decision_required' : 'present_user_required';
      return { ok: false, errorCode, error: errorCode, ...(nextStep ? { details: { nextStep } } : {}) };
    }
    if (saidNo) {
      const result = decide();
      reply?.onApprovalDecision?.('new', result);
      return result;
    }
  }
  return run();
}

async function executeAdmittedSpokenAction(
  execute: FrontDoorActionExecute,
  actionId: ActionId,
  input: unknown,
  context: UiActionExecutorContext,
  turnOrigin: SpokenActionTurnOrigin | undefined,
  playHostText: VoiceHostTextPlayback | undefined,
  decisionTurn: SpokenActionDecisionTurn | undefined,
  reply: SpokenActionReply | undefined,
): Promise<ActionExecuteResult & VoiceApprovalAsk> {
  const recordResult = async (result: ActionExecuteResult): Promise<ActionExecuteResult> => {
    if (actionId === VOICE_WATCH_START_ACTION_ID_V1 && result.ok) {
      const body = readRecord(result.result);
      const canEnd = body.notification === 'armed' || body.notification === 'already_finished';
      if (reply?.endInReply && !canEnd) reply.stopFurtherEffects?.();
      if (reply?.endInReply || (playHostText && (body.notification === 'notifications_off' || body.notification === 'no_device'))) {
        const target = readRecord(readRecord(input).target);
        const { voiceSessionManager } = await import('@/voice/session/voiceSession');
        const { readVoiceAfterCallFollowText } = await import('@/voice/context/spokenActionOutcome');
        const attemptId = readRecord(body.voice).attemptId;
        const { sessionId } = getVoiceSessionSnapshot();
        const text = readVoiceAfterCallFollowText(body.notification, target.afterCall, body.watchingInCall);
        const isCurrent = () => typeof attemptId === 'string' && voiceSessionManager.matchesAttempt(attemptId);
        if (text && sessionId && isCurrent()) {
          const merged = mergeAbortSignals([context.signal, reply?.stopSignal]);
          const signal = merged.signal ?? new AbortController().signal;
          try {
            if (!signal.aborted) {
              const played = await playHostText?.({ text, signal });
              if (played?.status === 'completed') {
                return { ...result, result: { ...body, notificationTold: true } };
              }
              if (played?.status === 'cancelled' && !reply?.endInReply) {
                // The person interrupted this readout. Deliver the Watch result
                // without asking the model for another answer to the same turn.
                return { ...result, result: { ...body, notificationTold: false } };
              }
              if (reply?.endInReply && (!played || played.status === 'unavailable')) {
                // Direct providers without exact tool playback use the same device speech as host announcements.
                const { speakDeviceText } = await import('@/voice/local/speakDeviceText');
                let heard = false;
                await speakDeviceText(text, () => { heard = true; }, {
                  signal, isCurrent, onPlaybackCancelled: () => { heard = false; },
                });
                if (heard && !signal.aborted && isCurrent()) {
                  return { ...result, result: { ...body, notificationTold: true } };
                }
              }
            }
          } catch {
            // The readout disposition still carries the outcome if exact playback failed.
          } finally {
            merged.dispose();
          }
        }
        if (reply?.endInReply) reply.stopFurtherEffects?.();
      }
    }
    if (decisionTurn && !isVoiceApprovalLookup(actionId) && !(decisionTurn.unasked && isVoiceActionApprovalPending(result.ok ? result.result : null))) {
      recordVoiceSpokenDecisionRequestsFromResult(decisionTurn.ledger, actionId, result);
    }
    return result;
  };
  const invocationContext = withSpokenActionAuthority(context, turnOrigin);
  const carrier = getVoiceSessionSpokenActionConfirmation();
  // These call controls bind the App's attempt directly through the Action executor.
  if (!carrier || decisionTurn?.reviewOnCard || actionId === VOICE_END_ACTION_ID_V1 || actionId === VOICE_WATCH_STOP_ACTION_ID_V1) {
    return recordResult(await execute(actionId, input, invocationContext));
  }

  const prepared = await execute.prepare(actionId, input, invocationContext, { reviewOnly: true });
  if (prepared.kind === 'settled') return recordResult(prepared.result);
  if (carrier !== getVoiceSessionSpokenActionConfirmation()) {
    return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
  }
  const operation = prepared.operation;
  if (turnOrigin !== 'person' || !operation?.canConfirmInFlow || !context.actionRequestId) {
    return recordResult(await prepared.invocation.run());
  }
  if (operation.irreversible || operation.safety === 'danger') {
    // The question of an open request began playing before its answer could count.
    if (actionId === APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 || !playHostText) return recordResult(await prepared.invocation.run());
    const [{ readSpokenReadBack }, { resolveDefaultActionInvocationServerId }] = await Promise.all([
      import('@/voice/context/spokenApprovalQuestion'), import('@/sync/ops/actions/defaultActionExecutor'),
    ]);
    const text = await readSpokenReadBack(operation, resolveDefaultActionInvocationServerId(actionId, operation.normalizedInput, context),
      readVoicePrivacySettings(getStorage().getState().settings));
    if (context.signal?.aborted || carrier !== getVoiceSessionSpokenActionConfirmation()) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
    // What may not be said in full is asked, with the rest on the screen.
    if (text === null) return recordResult(await prepared.invocation.run());
    carrier.prepare();
    const readBack = carrier.readPending();
    let playback: Awaited<ReturnType<VoiceHostTextPlayback>>;
    try {
      playback = await playHostText({ text, signal: context.signal ?? new AbortController().signal });
    } catch (error) {
      if (carrier.readPending() === readBack) carrier.clear();
      throw error;
    }
    if (context.signal?.aborted || carrier !== getVoiceSessionSpokenActionConfirmation()
      || carrier.readPending() !== readBack) {
      if (carrier.readPending() === readBack) carrier.clear();
      return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
    }
    if (playback.status !== 'completed') {
      carrier.clear();
      if (playback.status === 'unavailable') return recordResult(await prepared.invocation.run());
      return { ok: false, errorCode: 'approval_canceled', error: 'approval_canceled' };
    }
    if (!carrier.completeReadBack(readBack)) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
    return recordResult(await execute.confirmed(actionId, operation.normalizedInput, {
      ...context, sessionTargetsV1: operation.sessionTargetsV1,
    }));
  }
  return recordResult(await execute.confirmed(actionId, operation.normalizedInput, {
    ...context, sessionTargetsV1: operation.sessionTargetsV1,
  }));
}
