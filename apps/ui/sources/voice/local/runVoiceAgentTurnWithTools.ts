import { VOICE_END_ACTION_ID_V1, VOICE_WATCH_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/voiceConversationActionIdsV1';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isBrowserVoiceActionIdV1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { segmentSentencesForSynthesis } from '@happier-dev/protocol/voice/speechText';
import { formatVoiceToolResultsFollowUp } from '@happier-dev/protocol/voice/toolResultsChannel';
import { decodeVoiceToolInput, resolveVoiceExecutionSpec, VOICE_ACTION_EXECUTE_TOOL_NAME } from '@/voice/tools/voiceActionExecution';
import { isVoiceSendRecipientQuestion, readActionReadoutDisposition, readSpokenActionOutcomeOwner } from '@/voice/context/spokenActionOutcome';
import { resolveVoiceToolResultHumanSummary } from '@/voice/context/resolveVoiceToolResultHumanSummary';
import type { VoiceHostTextPlayback } from '@happier-dev/plugin-sdk/voice/client';
import type { SpokenActionTurnOrigin } from '@/voice/tools/executeSpokenAction';
import { isVoiceActionApprovalPending, isVoiceShareUseApprovalId, readLocalVoiceSpokenDecisionLedger, resolveVoiceSpokenDecisionRequestKey } from '@/sync/ops/actions/voiceActionApprovalAuthority';
import { resolveSpokenPermissionDecision } from '@/sync/domains/permissions/resolveSpokenPermissionDecision';
import { t } from '@/text';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import {
  createVoiceToolHandlers,
  resolveVoiceToolEffectClass,
  type VoiceToolHandler,
} from '@/voice/tools/handlers';
import { admitVoiceVisualTurn, finishVoiceVisualTurn } from '@/voice/visual/voiceVisualTurn';
import { resolveToolSessionAddress, resolveToolSessionId } from '@/voice/tools/resolveToolSessionId';
import { resolveVoiceBindingBySessionId } from '@/voice/binding/resolveVoiceBindingBySessionId';
import { getRegisteredVoiceVisualFeature, readAdmittedVoiceSessionExecutionTarget } from '@/voice/session/voiceSessionStore';
import {
  attachVoiceAgentActionEffectId,
  readVoiceAgentActionEffectId,
  type VoiceAgentAcceptedOutputV1,
  type VoiceAgentSendTurnOptions,
} from '@/voice/agent/types';
import {
  getRetainedLocalVoiceEffectOutcomes,
  type LocalVoiceAgentToolResultEntry,
  type RetainedLocalVoiceEffectOutcome,
} from '@/voice/tools/localVoiceEffectOutcomeCustody';
import { storage } from '@/sync/domains/state/storage';
import { readVoicePrivacySettings } from '@/sync/domains/settings/readVoicePrivacySettings';
import type { VoiceToolResultRedactionPrefs } from '@/voice/context/redactVoiceToolResult';
import { buildToolResultsFollowUpPrompt, projectVoiceToolResultsForDelivery, projectVoiceToolResultsForFollowUp } from '@/voice/context/buildVoiceToolResultsFollowUp';
import type { VoiceCurrentUiToolPort } from '@/voice/tools/currentUiContextToolPort';
import { resolveVoiceToolExecutionFailure } from '@/voice/tools/voiceToolExecutionFailure';
import { executeVoiceToolSequence } from '@/voice/tools/executeVoiceToolSequence';

type VoiceToolAction = Readonly<{ t?: unknown; args?: unknown }>;

/**
 * Privacy controls that gate what tool-result detail is serialized back to the voice provider on
 * the follow-up turn. Sourced from the canonical voice privacy settings so the local agent honors
 * the same file-path, session-summary, permission-request, and device-inventory prefs as the
 * push-based context formatters. Redaction itself is owned by
 * `@/voice/context/redactVoiceToolResult` plus the canonical inventory action policy.
 */
export type VoiceToolResultPrivacyPrefs = VoiceToolResultRedactionPrefs;

function resolveVoiceToolResultPrivacyPrefs(): VoiceToolResultPrivacyPrefs {
  return readVoicePrivacySettings(storage.getState().settings);
}

type VoiceAgentSessionsLike = Readonly<{
  appendAttemptContextUpdate?: (sessionId: string, update: string) => void;
  readVoiceAgentHandle?: (sessionId: string) => import('@/voice/agent/types').VoiceAgentHandle | undefined;
  commitUserTranscript?: (sessionId: string, userText: string, localId: string) => Promise<void>;
  sendTurn: (
    sessionId: string,
    userText: string,
    opts?: VoiceAgentSendTurnOptions,
  ) => Promise<{ assistantText: string; actions?: ReadonlyArray<unknown> }>;
}>;

export type { LocalVoiceAgentToolResultEntry } from '@/voice/tools/localVoiceEffectOutcomeCustody';

export type LocalVoiceAgentTurnDisposition = 'completed';

function createAbortError() {
  return Object.assign(new Error('turn_aborted'), { name: 'AbortError' });
}

function isAbortRequested(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (isAbortRequested(signal)) throw createAbortError();
}

function parseToolResult(value: string): unknown {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return '';
  try {
    return JSON.parse(trimmed);
  } catch {
    return trimmed;
  }
}

function stableEffectValue(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableEffectValue(entry)).join(',')}]`;
  }
  if (typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableEffectValue((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(String(value));
}

function localEffectFingerprint(toolName: string, args: unknown): string {
  return `${JSON.stringify(toolName)}:${stableEffectValue(args)}`;
}

function createLocalToolErrorResult(
  toolName: string,
  args: unknown,
  errorCode: string,
): LocalVoiceAgentToolResultEntry {
  return {
    t: toolName,
    args,
    result: { ok: false, errorCode, errorMessage: errorCode },
  };
}

function readToolResultErrorCode(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Readonly<Record<string, unknown>>;
  if (record.ok !== false) return null;
  return typeof record.errorCode === 'string' ? record.errorCode : null;
}

function permitsNextEffect(value: unknown): boolean {
  return !(value && typeof value === 'object' && 'ok' in value && value.ok === false)
    && !isVoiceActionApprovalPending(value);
}

function redactCompletedLocalEffectOutcome(
  entry: LocalVoiceAgentToolResultEntry,
): LocalVoiceAgentToolResultEntry {
  return projectVoiceToolResultsForFollowUp(
    [entry],
    resolveVoiceToolResultPrivacyPrefs(),
  )[0] ?? createLocalToolErrorResult(entry.t, null, 'redaction_failed');
}

export async function runVoiceAgentTurnWithTools(params: Readonly<{
  sessionId: string;
  userText: string;
  context?: string;
  turnOrigin?: SpokenActionTurnOrigin;
  continuesPersonTurn?: boolean;
  speechTurnSeq?: number;
  durableLocalId: string;
  currentToolSessionId?: string | null;
  currentToolSessionAddress?: SessionAddress | null;
  currentUiContext?: VoiceCurrentUiToolPort;
  playHostText?: VoiceHostTextPlayback;
  voiceAgentSessions: VoiceAgentSessionsLike;
  signal?: AbortSignal;
  onOutputEvent?: (output: VoiceAgentAcceptedOutputV1) => void | Promise<void>;
  onPreparedInstructionsFor?: VoiceAgentSendTurnOptions['onPreparedInstructionsFor'];
  onUserTranscriptAccepted?: () => void | Promise<void>;
  onActionReadout?: (text: string) => Promise<boolean>;
  onAssistantTurn?: (params: Readonly<{
    assistantText: string;
    actions: ReadonlyArray<unknown>;
    turnIndex: number;
  }>) => void | Promise<void>;
  onToolResults?: (params: Readonly<{
    toolResults: ReadonlyArray<LocalVoiceAgentToolResultEntry>;
    turnIndex: number;
  }>) => void | Promise<void>;
}>): Promise<
  Readonly<{
    disposition: LocalVoiceAgentTurnDisposition;
    assistantTurns: ReadonlyArray<string>;
    toolResultBatches: ReadonlyArray<ReadonlyArray<LocalVoiceAgentToolResultEntry>>;
    totalActions: number;
  }>
> {
  throwIfAborted(params.signal);

  // Global Voice has no coding Session target, but its admitted conversation
  // still owns an exact Home. Capture it before any provider/tool await so
  // Account Actions never depend on whichever Home the UI focuses later.
  const binding = resolveVoiceBindingBySessionId({ sessionId: params.sessionId });
  const serverId = params.currentToolSessionAddress?.serverId
    ?? binding?.conversationSessionAddress.serverId;
  const currentExecutionTarget = binding ? readAdmittedVoiceSessionExecutionTarget({ adapterId: binding.adapterId,
    controlSessionId: binding.controlSessionId, serverId }) : null;
  const decisionLedger = readLocalVoiceSpokenDecisionLedger(params.voiceAgentSessions)!;
  const resumedTurnSeq = params.continuesPersonTurn ? decisionLedger.currentPersonTurnSeq() || undefined : undefined;
  // A reply that goes on after a tap may look at what the person shared, but the host opened it: it is not the person's own yes.
  const effectiveTurnOrigin: SpokenActionTurnOrigin = params.turnOrigin ?? 'person';
  const personTurnSeq = resumedTurnSeq ?? (effectiveTurnOrigin === 'person' ? params.speechTurnSeq ?? decisionLedger.beginPersonTurn() : undefined);
  if (personTurnSeq !== undefined) {
    await admitVoiceVisualTurn(decisionLedger, personTurnSeq,
      params.voiceAgentSessions.readVoiceAgentHandle?.(params.sessionId)?.accountLifetime.scope ?? storage.getState().profileScope);
  }
  let tools: ReturnType<typeof createVoiceToolHandlers> | undefined;
  const getTools = () => tools ??= createVoiceToolHandlers({
    ...(params.voiceAgentSessions.readVoiceAgentHandle ? {
      readVoiceAgentHandle: () => params.voiceAgentSessions.readVoiceAgentHandle?.(params.sessionId),
    } : {}),
    decisionLedger,
    voiceSessionBinding: binding,
    currentSessionAddress: params.currentToolSessionAddress ?? null,
    resolveCurrentSessionAddress: () => resolveToolSessionAddress({
      binding: resolveVoiceBindingBySessionId({ sessionId: params.sessionId }),
      currentSessionId: params.currentToolSessionAddress?.sessionId ?? params.currentToolSessionId ?? null,
      currentServerId: params.currentToolSessionAddress?.serverId ?? null,
    }),
    currentServerId: serverId,
    currentExecutionTarget,
    resolveSessionId: async (explicitSessionId) =>
      await resolveToolSessionId({
        explicitSessionId,
        currentSessionId: params.currentToolSessionAddress?.sessionId ?? params.currentToolSessionId ?? null,
        currentServerId: params.currentToolSessionAddress?.serverId ?? null,
      }),
    ...(params.currentUiContext ? { currentUiContext: params.currentUiContext } : {}),
    ...(params.playHostText ? { playHostText: params.playHostText } : {}),
  });

  let userTranscriptAccepted = false;
  const noteUserTranscriptAccepted = async () => {
    if (userTranscriptAccepted) return;
    userTranscriptAccepted = true;
    await params.onUserTranscriptAccepted?.();
  };

  const retainedEffectOutcomes = getRetainedLocalVoiceEffectOutcomes(params.sessionId);

  const invokeTool = async (handler: VoiceToolHandler, args: unknown, turnOrigin: SpokenActionTurnOrigin, effectId: string | null, endInReply: boolean, onSessionReplyAwaited?: () => void) => {
    let allowsEffects = true;
    const value = await handler(args, {
      ...(params.signal ? { signal: params.signal } : {}),
      ...(effectId ? { effectId } : {}),
      turnOrigin, personTurnSeq, endInReply, onSessionReplyAwaited, stopFurtherEffects: () => { allowsEffects = false; },
    });
    const result = parseToolResult(value);
    return { result, permitsNextEffect: allowsEffects && permitsNextEffect(result) };
  };

  const runRetainedEffect = async (input: Readonly<{
    effectId: string;
    toolName: string;
    args: unknown;
    handler: VoiceToolHandler;
    endInReply: boolean;
    onSessionReplyAwaited?: () => void;
    turnOrigin: SpokenActionTurnOrigin;
  }>): Promise<Readonly<{
    result: LocalVoiceAgentToolResultEntry;
    permitsNextEffect: boolean;
    completedOrReused: boolean;
  }>> => {
    const fingerprint = localEffectFingerprint(input.toolName, input.args);
    const existing = retainedEffectOutcomes.get(input.effectId);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        return {
          result: createLocalToolErrorResult(input.toolName, input.args, 'tool_call_identity_conflict'),
          permitsNextEffect: false,
          completedOrReused: false,
        };
      }
      return { ...await existing.outcome, completedOrReused: true };
    }

    const outcome: RetainedLocalVoiceEffectOutcome['outcome'] = (async () => {
      try {
        const { result: parsedResult, permitsNextEffect: permitsEffect } = await invokeTool(
          input.handler, input.args, input.turnOrigin, input.effectId, input.endInReply, input.onSessionReplyAwaited,
        );
        const result = readToolResultErrorCode(parsedResult) === 'action_failed'
          ? createLocalToolErrorResult(input.toolName, input.args, 'outcome_unknown')
          : { t: input.toolName, args: input.args, result: parsedResult };
        return { result: redactCompletedLocalEffectOutcome(result), permitsNextEffect: permitsEffect };
      } catch (error) {
        return { result: redactCompletedLocalEffectOutcome({ t: input.toolName, args: input.args,
          result: resolveVoiceToolExecutionFailure(error, true) }), permitsNextEffect: false };
      }
    })();
    retainedEffectOutcomes.set(input.effectId, { fingerprint, outcome });
    return { ...await outcome, completedOrReused: true };
  };

  let unsubmittedToolResults: readonly LocalVoiceAgentToolResultEntry[] = [];
  const runActionsOnce = async (
    actions: ReadonlyArray<unknown>,
    turnOrigin: SpokenActionTurnOrigin,
  ): Promise<Readonly<{
    results: LocalVoiceAgentToolResultEntry[];
    interruptedAfterRetainedOutcome: boolean;
  }>> => {
    const calls = actions.flatMap(raw => {
      const action = raw as VoiceToolAction;
      const toolName = typeof action?.t === 'string' ? action.t.trim() : '';
      return toolName ? [{ toolName, args: action.args ?? null, effectId: readVoiceAgentActionEffectId(raw) }] : [];
    });
    let interruptedAfterRetainedOutcome = false;
    const results = await executeVoiceToolSequence<typeof calls[number], LocalVoiceAgentToolResultEntry>(
      calls, ({ toolName, args: rawArgs, effectId }) => {
        const handler = (getTools() as Record<string, VoiceToolHandler>)[toolName];
        if (typeof handler !== 'function') return { refusal: createLocalToolErrorResult(toolName, rawArgs, 'tool_not_supported') };
        const actionId = resolveVoiceExecutionSpec(toolName, rawArgs)?.id;
        let args = rawArgs;
        if (actionId && isBrowserVoiceActionIdV1(actionId)) {
          const decoded = decodeVoiceToolInput(toolName, rawArgs);
          if (!decoded.ok) return { refusal: { t: toolName, args: rawArgs, result: { ...decoded, errorCode: 'invalid_tool_call' } } };
          args = decoded.arguments;
        }
        const readOnly = resolveVoiceToolEffectClass(toolName, args) === 'read_only';
        if (!readOnly && !effectId) return { refusal: createLocalToolErrorResult(toolName, args, 'tool_call_identity_required') };
        return {
          actionId,
          readOnly,
          async run(endInReply, onSessionReplyAwaited) {
            if (!readOnly && effectId) {
              const retained = await runRetainedEffect({ effectId, toolName, args, handler, turnOrigin, endInReply, onSessionReplyAwaited });
              interruptedAfterRetainedOutcome = retained.completedOrReused && isAbortRequested(params.signal);
              return retained;
            }
            try {
              const { result, permitsNextEffect } = await invokeTool(handler, args, turnOrigin, effectId, endInReply);
              return { result: { t: toolName, args, result }, permitsNextEffect };
            } catch (error) {
              return { result: { t: toolName, args, result: resolveVoiceToolExecutionFailure(error, false) },
                permitsNextEffect: false };
            }
          },
        };
      }, params.signal, call => createLocalToolErrorResult(call.toolName, call.args, 'tool_cancelled'),
    );
    unsubmittedToolResults = results;
    if (!interruptedAfterRetainedOutcome) throwIfAborted(params.signal);
    return { results, interruptedAfterRetainedOutcome };
  };

  const assistantTurns: string[] = [];
  const toolResultBatches: Array<ReadonlyArray<LocalVoiceAgentToolResultEntry>> = [];
  let totalActions = 0;
  let nextPrompt = params.userText;
  let endingReadout: string | null = null;
  let recipientReadout: string | null = null;
  let ownerPresentsOutcome = false;

  try {
    let spokenUseAnswer: ReturnType<typeof attachVoiceAgentActionEffectId> | undefined;
    if (effectiveTurnOrigin === 'person' && params.speechTurnSeq !== undefined && params.speechTurnSeq === personTurnSeq) {
      const answer = resolveSpokenPermissionDecision(params.userText, { yes: t('common.yes'), no: t('common.no') });
      if (answer === 'approved' || answer === 'denied') {
        const requests = (await getRegisteredVoiceVisualFeature())?.waitingRequests.read();
        const request = requests?.length === 1 ? requests[0] : undefined;
        if (request?.guidance === 'spoken_decision' && !request.sending && isVoiceShareUseApprovalId(request.artifactId)) {
          const input = { artifactId: request.artifactId, decision: answer === 'approved' ? 'approve' : 'reject' };
          const actionId = APPROVAL_REQUEST_DECIDE_ACTION_ID_V1;
          const key = resolveVoiceSpokenDecisionRequestKey(actionId, input);
          if (key && decisionLedger.canAnswerOnlyQuestionJustHeard(key, params.speechTurnSeq)) {
            // Route the clear answer before the model. The same Action still consumes the spoken turn and settles the share.
            spokenUseAnswer = attachVoiceAgentActionEffectId({ t: VOICE_ACTION_EXECUTE_TOOL_NAME, args: { actionId, input } },
              `spoken-use:${params.durableLocalId}`);
          }
        }
      }
    }
    for (let turnIndex = 0; ; turnIndex += 1) {
      throwIfAborted(params.signal);
      unsubmittedToolResults = [];

      // If the App has to ask for a recipient, it also reads the earlier sends in this provider turn.
      const nativeSendResults: LocalVoiceAgentToolResultEntry[] = [];
      let nativeSendAskedRecipient = false;
      if (turnIndex === 0 && spokenUseAnswer) await noteUserTranscriptAccepted();
      const response = turnIndex === 0 && spokenUseAnswer ? { assistantText: '', actions: [spokenUseAnswer] } : await params.voiceAgentSessions.sendTurn(
        params.sessionId,
        nextPrompt,
        {
          turnOrigin: effectiveTurnOrigin,
          ...(personTurnSeq !== undefined ? { personTurnSeq } : {}),
          ...(params.playHostText ? { playHostText: params.playHostText } : {}),
          ...(turnIndex === 0 && effectiveTurnOrigin === 'person' ? { includeSharedPicture: true } : {}),
          ...(turnIndex === 0 && params.context ? { context: params.context } : {}),
          onNativeActionResult: (actionId, input, result) => {
            if (actionId !== SESSION_MESSAGE_SEND_ACTION_ID_V1) return;
            const t = VOICE_ACTION_EXECUTE_TOOL_NAME;
            const args = { actionId, input };
            if (isVoiceSendRecipientQuestion(result)) {
              nativeSendAskedRecipient = true;
              ownerPresentsOutcome = true;
            } else if (readSpokenActionOutcomeOwner(t, args) !== actionId || readActionReadoutDisposition(result) !== 'told') {
              return;
            }
            nativeSendResults.push({ t, args, result });
          },
          onOutputEvent: async output => {
            if (output.effects.some(effect => effect.kind === 'execute_side_effect'
              && readSpokenActionOutcomeOwner(effect.action.t, effect.action.args))) ownerPresentsOutcome = true;
            // Action-bearing prose precedes execution; follow-up prose can contradict
            // a refusal. Neither can replace this mutation owner's settlement.
            await params.onOutputEvent?.(ownerPresentsOutcome ? { ...output,
              effects: output.effects.filter(effect => effect.kind !== 'speak' && effect.kind !== 'persist_final'),
            } : output);
          },
          ...(params.onPreparedInstructionsFor ? { onPreparedInstructionsFor: params.onPreparedInstructionsFor } : {}),
          ...(params.signal ? { signal: params.signal } : {}),
          ...(turnIndex === 0
            ? { onUserTranscriptAccepted: noteUserTranscriptAccepted }
            : {}),
          userTranscript: turnIndex === 0
            // Pending already owns this durable input. A second native write
            // under the same localId has different metadata/sidechain and makes
            // Pending's exact-envelope settlement conflict. Keep the id for
            // provider correlation; the acceptance callback settles the sole row.
            ? { mode: 'suppress' as const, localId: params.durableLocalId,
                ...(effectiveTurnOrigin === 'person' ? { personInput: true as const } : {}) }
            : { mode: 'suppress' as const },
        },
      );

      throwIfAborted(params.signal);

      const actions = Array.isArray(response.actions) ? response.actions : [];
      totalActions += actions.length;
      const finishTurn = async () => {
        const modelText = String(response.assistantText ?? '').trim();
        if (recipientReadout !== null) {
          // A recipient refusal delegates one question, not a send or approval report.
          const lastSentence = segmentSentencesForSynthesis(modelText).at(-1) ?? '';
          const question = /[?？؟]$/.test(lastSentence) ? lastSentence : recipientReadout;
          const leadingReadout = endingReadout?.replace(/[.!?。！？]?$/, '. ');
          endingReadout = (leadingReadout ?? '') + question;
        }
        if (!ownerPresentsOutcome || endingReadout !== null) {
          const assistantText = endingReadout ?? modelText;
          assistantTurns.push(assistantText);
          await params.onAssistantTurn?.({ assistantText, actions, turnIndex });
        }
        return { disposition: 'completed' as const, assistantTurns, toolResultBatches, totalActions };
      };
      if (actions.length === 0 && !nativeSendAskedRecipient) return await finishTurn();

      // Tool-result rounds continue the initiating turn, including its approval authority.
      const actionRun = actions.length > 0 ? await runActionsOnce(actions, effectiveTurnOrigin) : null;
      const toolResults = actionRun?.results ?? [];
      const summaryPrefs = resolveVoiceToolResultPrivacyPrefs();
      const summarizeOutcome = (entry: LocalVoiceAgentToolResultEntry) => ({
        result: entry.result,
        sendsMessage: resolveVoiceExecutionSpec(entry.t, entry.args)?.id === SESSION_MESSAGE_SEND_ACTION_ID_V1,
        outcome: resolveVoiceToolResultHumanSummary({
          toolName: entry.t, toolInput: entry.args, toolResult: entry.result,
          shareFilePaths: summaryPrefs.shareFilePaths, shareSessionSummary: summaryPrefs.shareSessionSummary,
          outcomeOnly: true,
        }),
      });
      const outcomes = projectVoiceToolResultsForFollowUp(toolResults, summaryPrefs).map(summarizeOutcome);
      const nativeOutcomes = nativeSendAskedRecipient ? nativeSendResults.map(summarizeOutcome) : [];
      const spokenOutcomes = [...nativeOutcomes, ...outcomes].flatMap(({ result, outcome, sendsMessage }) => {
        if (typeof outcome !== 'string') return [];
        if (sendsMessage && isVoiceSendRecipientQuestion(result)) {
          recipientReadout ??= outcome;
          return [];
        }
        if (sendsMessage && recipientReadout !== null
          && readToolResultErrorCode(result) === 'voice_tool_requires_user_input') return [];
        return [{ text: outcome, disposition: readActionReadoutDisposition(result) }];
      });
      const delegatedReplyPositions = outcomes.flatMap(({ outcome }, index) =>
        outcome && typeof outcome !== 'string' && outcome.kind === 'delegated_reply' ? [index + 1] : []);
      if (actionRun) {
        toolResultBatches.push(toolResults);
        await params.onToolResults?.({ toolResults, turnIndex });

        const delegatedEntireReply = endingReadout === null && recipientReadout === null
          && spokenOutcomes.length === 0 && outcomes.length > 0
          && delegatedReplyPositions.length === outcomes.length;
        if (actionRun.interruptedAfterRetainedOutcome || delegatedEntireReply || toolResults.length === 0) {
          return { disposition: 'completed', assistantTurns, toolResultBatches, totalActions };
        }
      }

      let afterReadout = false;
      ownerPresentsOutcome = endingReadout !== null || recipientReadout !== null;
      if (spokenOutcomes.length > 0) {
        const text = spokenOutcomes.map(({ text }, index) =>
          index < spokenOutcomes.length - 1 && !/[.!?。！？]$/.test(text) ? `${text}.` : text).join(' ');
        if (endingReadout !== null) {
          endingReadout += ` ${text}`;
        } else if (actionRun && params.onActionReadout && spokenOutcomes.every(outcome => outcome.disposition === 'told')
          && !outcomes.some(({ result }) => isVoiceActionApprovalPending(result))) {
          throwIfAborted(params.signal);
          afterReadout = await params.onActionReadout(text);
          if (afterReadout) assistantTurns.push(text);
        } else {
          endingReadout = text;
          ownerPresentsOutcome = true;
        }
      }

      if (!actionRun) return await finishTurn();
      nextPrompt = buildToolResultsFollowUpPrompt(toolResults, resolveVoiceToolResultPrivacyPrefs(), afterReadout);
      if (recipientReadout !== null) {
        nextPrompt += ' Ask the recipient question from the refusal in one short sentence and wait. Do not retry the send or report an approval.';
      }
      if (delegatedReplyPositions.length > 0) {
        // The delegated reply has its own playback. Let the model answer the remaining results.
        if (afterReadout && outcomes.every(({ outcome }) => outcome !== null)) ownerPresentsOutcome = true;
        nextPrompt += ` The host handles the reply for tool result positions ${delegatedReplyPositions.join(', ')} (counting from 1). Do not announce or repeat those replies. Do not run those Actions again. Answer the other parts of the person's request.`;
      }
    }
  } finally {
    if (isAbortRequested(params.signal)) {
      const completed = unsubmittedToolResults.filter(entry => readToolResultErrorCode(entry.result) !== 'tool_cancelled');
      if (completed.length > 0) {
        params.voiceAgentSessions.appendAttemptContextUpdate?.(params.sessionId, formatVoiceToolResultsFollowUp({
          toolResults: projectVoiceToolResultsForDelivery(completed, resolveVoiceToolResultPrivacyPrefs()),
        }));
      }
    }
    if (personTurnSeq !== undefined) finishVoiceVisualTurn(decisionLedger, personTurnSeq);
  }

}
