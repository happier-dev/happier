import type {
  VoiceRealtimeToolDelivery,
} from '@happier-dev/protocol/voice/realtime/events';

import { readVoicePrivacySettings } from '@/sync/domains/settings/readVoicePrivacySettings';
import { storage } from '@/sync/domains/state/storage';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { SessionExecutionTargetV1 } from '@happier-dev/protocol/sessions/creation/sessionExecutionTargetV1';
import type { VoiceSessionBinding } from '@/voice/binding/voiceConversationBindingTypes';
import {
  compactVoiceToolResultForProvider,
  redactVoiceToolResultForProvider,
  redactVoiceActionExecutionResultForProvider,
  redactVoiceToolResultValue,
  type VoiceToolResultRedactionPrefs,
} from '@/voice/context/redactVoiceToolResult';
import {
  createVoiceToolHandlers,
  resolveVoiceToolEffectClass,
  type VoiceToolHandler,
} from '@/voice/tools/handlers';
import type { VoiceCurrentUiToolPort } from '@/voice/tools/currentUiContextToolPort';
import { decodeVoiceToolInput, resolveVoiceExecutionSpec, validateVoiceToolCalls, VOICE_ACTION_EXECUTE_TOOL_NAME } from './voiceActionExecution';
import { resolveVoiceToolResultHumanSummary } from '@/voice/context/resolveVoiceToolResultHumanSummary';
import { readActionReadoutDisposition, resolveSpokenActionOutcome } from '@/voice/context/spokenActionOutcome';
import { isCurrentUiContextActionId } from '@happier-dev/protocol/actions/actionIds';
import type { VoiceHostTextPlayback } from '@happier-dev/plugin-sdk/voice/client';
import type { VoiceSpokenDecisionLedger } from '@/sync/ops/actions/voiceActionApprovalAuthority';
import { resolveSpokenApprovalAnswer } from './executeSpokenAction';
import type { VoiceMachineError } from '@/voice/runtime/machine/voiceMachineError';
import {
  createRealtimeToolBarrier,
  RealtimeToolExecutionError,
  type BeginSessionReply,
  type QueueSessionReply,
  type RealtimeToolContinuation,
} from './realtimeToolBarrier';

type VoiceToolHandlers = Readonly<Record<string, VoiceToolHandler>>;

type VoiceHandlerBarrierDeps = Readonly<{
  handlers: VoiceToolHandlers;
  decisionLedger?: VoiceSpokenDecisionLedger;
  exposure?: 'voice_assistant' | 'current_ui_only';
  readRedactionPrefs: () => VoiceToolResultRedactionPrefs;
  queueSessionReply?: QueueSessionReply;
  beginSessionReply?: BeginSessionReply;
  canSubmitImage?: () => boolean;
  submitResults: (
    responseId: string,
    results: readonly VoiceRealtimeToolDelivery[],
    signal: AbortSignal,
  ) => Promise<void>;
  continueResponse: RealtimeToolContinuation;
}>;

type DefaultRealtimeToolBarrierDeps = Readonly<{
  onSetupRequired?: (error: VoiceMachineError) => void;
  voiceSessionBinding?: VoiceSessionBinding | null;
  playHostText?: VoiceHostTextPlayback;
  decisionLedger?: VoiceSpokenDecisionLedger;
  resolveSessionId: (explicitSessionId?: string | null) => string | null;
  /** Home captured with the connected Voice attempt; survives later navigation. */
  currentServerId?: string | null;
  /** Machine captured from this attempt's existing Start admission. */
  currentExecutionTarget?: SessionExecutionTargetV1 | null;
  exposure?: 'voice_assistant' | 'current_ui_only';
  resolveCurrentSessionAddress?: () => Promise<SessionAddress | null>;
  /** Provider-local current-context capability; absent means no such tool. */
  currentUiContext?: VoiceCurrentUiToolPort;
  queueSessionReply?: QueueSessionReply;
  beginSessionReply?: BeginSessionReply;
  canSubmitImage?: () => boolean;
  submitResults: (
    responseId: string,
    results: readonly VoiceRealtimeToolDelivery[],
    signal: AbortSignal,
  ) => Promise<void>;
  continueResponse: RealtimeToolContinuation;
}>;

function parseHandlerResult(serialized: string): unknown {
  try {
    return JSON.parse(serialized);
  } catch {
    return serialized;
  }
}

export function createRealtimeToolBarrierForVoiceHandlers(deps: VoiceHandlerBarrierDeps) {
  const barrier = createRealtimeToolBarrier({
    readRedactionContext: deps.readRedactionPrefs,
    queueSessionReply: deps.queueSessionReply,
    beginSessionReply: deps.beginSessionReply,
    canSubmitImage: deps.canSubmitImage,
    validateCalls: (calls, personTurnSeq) => {
      if (deps.exposure !== 'current_ui_only') {
        return validateVoiceToolCalls(calls, deps.decisionLedger?.readSendRecipientRepair(personTurnSeq));
      }
      return validateVoiceToolCalls(calls).map((validation, index) => {
        const spec = resolveVoiceExecutionSpec(calls[index]!.toolName);
        return spec && isCurrentUiContextActionId(spec.id) ? validation : { status: 'rejected', code: 'invalid_tool_call' };
      });
    },
    classifyCall: (call) => resolveVoiceToolEffectClass(call.toolName, call.arguments),
    executeCall: async (call, signal, turnOrigin, _responseSignal, personTurnSeq, attachImage, stopSignal, stopFurtherEffects, endInReply, onSessionReplyAwaited, deferredReplyStopSignal, onApprovalLookupDelivery, delegateOutcomeSpeech) => {
      const handler = deps.handlers[call.toolName];
      if (!handler) throw new RealtimeToolExecutionError('error', 'unsupported_action');
      return parseHandlerResult(await handler(call.arguments, {
        callId: call.callId,
        signal,
        turnOrigin,
        personTurnSeq,
        stopSignal,
        stopFurtherEffects,
        endInReply,
        onSessionReplyAwaited,
        deferredReplyStopSignal,
        onApprovalLookupDelivery,
        delegateOutcomeSpeech,
        ...(attachImage ? { attachImage } : {}),
      }));
    },
    redactResult: (value, call) => (call.toolName === VOICE_ACTION_EXECUTE_TOOL_NAME
      ? redactVoiceActionExecutionResultForProvider : redactVoiceToolResultForProvider)(
      resolveVoiceExecutionSpec(call.toolName, call.arguments)?.id ?? call.toolName, value, deps.readRedactionPrefs(),
    ),
    projectOutputForProvider: (output, call) => {
      const wrapped = call.toolName === VOICE_ACTION_EXECUTE_TOOL_NAME;
      const decoded = wrapped && typeof call.arguments === 'string'
        ? decodeVoiceToolInput(call.toolName, call.arguments) : undefined;
      const args = decoded?.ok ? decoded.arguments : call.arguments;
      const actionId = resolveVoiceExecutionSpec(call.toolName, args)?.id ?? call.toolName;
      // The projection only copies valid JSON and removes fields.
      return compactVoiceToolResultForProvider(actionId, output, wrapped) as typeof output;
    },
    readActionReadoutDisposition,
    doesToolSpeakItsOwnAnswer: (output, call) => {
      const outcome = resolveSpokenActionOutcome({ t: call.toolName, args: call.arguments, result: output });
      return outcome !== null && typeof outcome !== 'string' && outcome.kind === 'delegated_reply';
    },
    summarizeResult: (value, call) => {
      const prefs = deps.readRedactionPrefs();
      return resolveVoiceToolResultHumanSummary({ toolName: call.toolName,
        toolInput: redactVoiceToolResultValue(call.arguments, prefs), toolResult: value,
        shareFilePaths: prefs.shareFilePaths, shareSessionSummary: prefs.shareSessionSummary });
    },
    submitResults: deps.submitResults,
    continueResponse: deps.continueResponse,
  });
  const ledger = deps.decisionLedger;
  const execute = deps.handlers[VOICE_ACTION_EXECUTE_TOOL_NAME];
  if (!ledger || !execute || deps.exposure === 'current_ui_only') return barrier;
  return { ...barrier, async answerSpokenApproval(text: string, personTurnSeq: number, signal: AbortSignal) {
    const answer = await resolveSpokenApprovalAnswer(text, ledger, personTurnSeq);
    if (!answer || signal.aborted) return;
    await execute(answer, { signal, turnOrigin: 'person', personTurnSeq,
      effectId: `spoken-approval:${answer.input.artifactId}:${personTurnSeq}`, reportApprovalSettlement: true });
  } };
}

export function createDefaultRealtimeToolBarrier(deps: DefaultRealtimeToolBarrierDeps) {
  return createRealtimeToolBarrierForVoiceHandlers({
    handlers: createVoiceToolHandlers({
      voiceSessionBinding: deps.voiceSessionBinding,
      resolveSessionId: deps.resolveSessionId,
      resolveCurrentSessionAddress: deps.resolveCurrentSessionAddress,
      currentServerId: deps.currentServerId,
      currentExecutionTarget: deps.currentExecutionTarget,
      onSetupRequired: deps.onSetupRequired,
      // Realtime lacks Local's host tool-result speaker. Missing capability
      // therefore means ordinary Ask, never an unfinishable read-back binding.
      playHostText: deps.playHostText ?? (async () => ({ status: 'unavailable', code: 'host_text_playback_unavailable' })),
      ...(deps.decisionLedger ? { decisionLedger: deps.decisionLedger } : {}),
      ...(deps.currentUiContext ? { currentUiContext: deps.currentUiContext } : {}),
    }),
    exposure: deps.exposure,
    decisionLedger: deps.decisionLedger,
    queueSessionReply: deps.queueSessionReply,
    beginSessionReply: deps.beginSessionReply,
    canSubmitImage: deps.canSubmitImage,
    readRedactionPrefs: () => {
      const settings = (storage.getState() as { settings?: unknown }).settings;
      const privacy = readVoicePrivacySettings(settings);
      return privacy;
    },
    submitResults: deps.submitResults,
    continueResponse: deps.continueResponse,
  });
}
