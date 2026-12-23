import { SESSION_MESSAGE_SEND_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { VoiceHostTextPlayback } from '@happier-dev/plugin-sdk/voice/client';

import type { FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { UiActionExecutorContext } from '@/sync/ops/actions/defaultActionExecutor';
import {
  isVoiceSpokenDecisionAction,
  recordVoiceSpokenDecisionRequestsFromResult,
  resolveVoiceSpokenDecisionRequestKey,
  type VoiceApprovalGuidance,
  type VoiceSpokenDecisionLedger,
} from '@/sync/ops/actions/voiceActionApprovalAuthority';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { getVoiceSessionSpokenActionConfirmation } from '@/voice/session/voiceSessionStore';

export type SpokenActionTurnOrigin = 'person' | 'synthetic' | 'before_person_input';

export type SpokenActionDecisionTurn = Readonly<{
  ledger: VoiceSpokenDecisionLedger;
  personTurnSeq?: number;
}>;

export function withSpokenActionAuthority(
  context: UiActionExecutorContext,
  turnOrigin?: SpokenActionTurnOrigin,
): UiActionExecutorContext {
  if (turnOrigin === undefined || turnOrigin === 'person') return context;
  return { ...context, authority: 'account_automation' };
}

/** The Action owner supplies guidance while the tool still owes its settled result. */
export function announceVoiceApprovalTap(
  guidance: VoiceApprovalGuidance | undefined,
  playHostText: VoiceHostTextPlayback | undefined,
  signal?: AbortSignal,
): void {
  if (guidance !== 'tap_required' || !playHostText || signal?.aborted) return;
  fireAndForget(playHostText({ text: t('voiceSurface.approvalTapRequired'), signal: signal ?? new AbortController().signal }),
    { tag: 'voice.approvalTapPlayback', logError: false });
}

/** Consume shared admission facts; the live carrier owns only read-back completion. */
export async function executeSpokenAction(
  execute: FrontDoorActionExecute,
  actionId: ActionId,
  input: unknown,
  context: UiActionExecutorContext,
  turnOrigin?: SpokenActionTurnOrigin,
  playHostText?: VoiceHostTextPlayback,
  decisionTurn?: SpokenActionDecisionTurn,
): Promise<ActionExecuteResult> {
  if (turnOrigin === 'before_person_input' && actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1) {
    return { ok: false, errorCode: 'voice_tool_requires_user_input', error: 'voice_tool_requires_user_input' };
  }
  if (isVoiceSpokenDecisionAction(actionId, input)) {
    const decisionKey = resolveVoiceSpokenDecisionRequestKey(actionId, input);
    if (!decisionKey || !decisionTurn || !decisionTurn.ledger.consumeDecision(decisionKey, turnOrigin, decisionTurn.personTurnSeq)) {
      // The person is speaking but hasn't answered this request yet: Voice should ask, not send them to tap.
      const errorCode = decisionKey && decisionTurn && turnOrigin === 'person' ? 'spoken_decision_required' : 'present_user_required';
      return { ok: false, errorCode, error: errorCode };
    }
  }
  const recordResult = (result: ActionExecuteResult): ActionExecuteResult => {
    if (decisionTurn) {
      recordVoiceSpokenDecisionRequestsFromResult(decisionTurn.ledger, actionId, result);
    }
    return result;
  };
  const invocationContext = withSpokenActionAuthority(context, turnOrigin);
  const carrier = getVoiceSessionSpokenActionConfirmation();
  if (!carrier) return recordResult(await execute(actionId, input, invocationContext));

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
    if (!playHostText) return recordResult(await prepared.invocation.run());
    carrier.prepare();
    const readBack = carrier.readPending();
    let playback: Awaited<ReturnType<VoiceHostTextPlayback>>;
    try {
      playback = await playHostText({ text: operation.summary, signal: context.signal ?? new AbortController().signal });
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
