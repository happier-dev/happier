import { isDeepStrictEqual } from 'node:util';

import { createVoiceSendRecipientRepair, decodeVoiceAssistantActions, getVoiceActionFunctionTools, VOICE_ACTION_FUNCTION_NAME, type VoiceAssistantAction } from '@happier-dev/protocol/voice/actions';
import { parseVoiceToolResultsFollowUp, VOICE_TOOL_RESULT_INSTRUCTIONS_PREFIX } from '@happier-dev/protocol/voice/toolResultsChannel';

import type { ExecutionRunVoiceTurnImage } from '@happier-dev/protocol/execution/runs/streaming';
import type { GenerateBackgroundTaskText } from '@/providers/broker/backgroundTaskRequest';
import { VoiceAgentError } from './voiceAgentTypes';

type InterruptedResults = Readonly<{ effectId: string; results: unknown }>;

export type DirectVoiceTurn = ((input: Readonly<{
  userText: string;
  prompt: string;
  firstEffectId?: string;
  images?: readonly ExecutionRunVoiceTurnImage[];
  signal: AbortSignal;
  onTextDelta?: (delta: string) => void;
  settleToolSpeech?: () => string;
  onPromptCommitted?: () => void;
}>) => Promise<Readonly<{ text: string; actions: VoiceAssistantAction[]; sentPreparedPrompt: boolean }>>) & Readonly<{
  imageDestination?: string;
  commitInterruptedResults?: (receipt: InterruptedResults) => void;
}>;

type PendingCall = Readonly<{ id: string; action: VoiceAssistantAction }>;

const noToolSpeech = () => '';

function correlateToolResults(pending: readonly PendingCall[], results: unknown) {
  if (!Array.isArray(results) || results.length !== pending.length) {
    throw new VoiceAgentError('VOICE_AGENT_START_FAILED', 'Voice tool results do not match the pending calls.');
  }
  return pending.map((call, index) => {
    const result: unknown = results[index];
    if (!result || typeof result !== 'object' || !('t' in result) || result.t !== call.action.t || !('result' in result)) {
      throw new VoiceAgentError('VOICE_AGENT_START_FAILED', 'Voice tool results do not match the pending calls.');
    }
    return { id: call.id, output: JSON.stringify(result.result ?? null) };
  });
}

/** Correlate client-owned Action outcomes with the provider's original tool call IDs. */
export function bindDirectVoiceTurn(
  createStreaming: NonNullable<GenerateBackgroundTaskText['createStreaming']>,
  imageDestination?: string,
): DirectVoiceTurn {
  const tools = getVoiceActionFunctionTools();
  const toolNames = new Set(tools.map(({ name }) => name));
  const repairInstruction = 'To correct an invalid Voice Action, use the returned input issues to retry that same function with corrected arguments. Do not repeat successful Actions. If you cannot complete the request, explain that plainly.';
  const stream = createStreaming(tools);
  const sendRepair = createVoiceSendRecipientRepair();
  let pending: Readonly<{ firstEffectId?: string; calls: readonly PendingCall[] }> | undefined;
  const send: DirectVoiceTurn = async ({
    userText, prompt, firstEffectId, signal, onTextDelta, settleToolSpeech = noToolSpeech, onPromptCommitted, images,
  }) => {
    let turn: Parameters<typeof stream>[0] = {
      text: prompt, signal, onTextDelta, settleToolSpeech, onPromptCommitted, ...(imageDestination ? { images } : {}),
    };
    const payload = parseVoiceToolResultsFollowUp(userText);
    // A new Run never made the call these results answer; it reads them as text.
    if (payload !== null && pending) {
      const results = typeof payload === 'object' && 'toolResults' in payload ? payload.toolResults : undefined;
      const toolResults = correlateToolResults(pending.calls, results);
      const lines = userText.split('\n');
      const instructionLine = lines.findIndex(line => line.startsWith(VOICE_TOOL_RESULT_INSTRUCTIONS_PREFIX));
      const instruction = instructionLine < 0 ? undefined : lines.slice(instructionLine).join('\n').trimEnd();
      turn = { toolResults, followUpInstruction: instruction, signal, onTextDelta, settleToolSpeech };
    } else {
      pending = undefined;
      sendRepair.complete();
    }
    const sentPreparedPrompt = 'text' in turn;
    const rejectedBatches: { name: string; args: unknown }[][] = [];
    let lastRefusal: string | undefined;
    while (true) {
      const result = await stream(turn).catch(error => {
        if (signal.aborted) pending = undefined;
        throw error;
      });
      const decoded = decodeVoiceAssistantActions(result.toolCalls.map(({ name, args }) => {
        if (!toolNames.has(name)) return undefined;
        return name === VOICE_ACTION_FUNCTION_NAME ? args : { t: name, args };
      }), '', undefined, undefined, sendRepair);
      if (!decoded.invalidActionBlock) {
        pending = decoded.actions.length > 0 ? {
          firstEffectId,
          calls: decoded.actions.map((action, index) => ({ id: result.toolCalls[index].id, action })),
        } : undefined;
        const text = lastRefusal && !decoded.actions.length && !result.text.trim() ? lastRefusal : result.text;
        if (lastRefusal && text) onTextDelta?.(text);
        return { text, actions: decoded.actions, sentPreparedPrompt };
      }

      // No Action of a refused answer reaches the App. Reply to every provider
      // call before allowing the model to send a repaired answer.
      pending = undefined;
      if (decoded.stopRepair) {
        onTextDelta?.(decoded.assistantText);
        return { text: decoded.assistantText, actions: [], sentPreparedPrompt };
      }
      // Other Action retries still use the existing exact-call fallback.
      if (!decoded.refusedSessionSend) {
        const rejectedBatch = result.toolCalls.map(({ name, args }) => ({ name, args }));
        if (rejectedBatches.some(previous => isDeepStrictEqual(rejectedBatch, previous))) {
          onTextDelta?.(decoded.assistantText);
          return { text: decoded.assistantText, actions: decoded.actions, sentPreparedPrompt };
        }
        rejectedBatches.push(rejectedBatch);
      }
      lastRefusal = decoded.assistantText;
      const toolResults = result.toolCalls.map(({ id }, index) => ({
        id,
        output: JSON.stringify(decoded.callFailures[index] ?? {
          ok: false,
          error: 'This call was not run because another call in this answer was invalid. Send it again if still needed.',
        }),
      }));
      // A repair already belongs to a rejected exchange. Speak its answer only after decoding it.
      turn = { toolResults, followUpInstruction: repairInstruction, repair: true, signal, settleToolSpeech: noToolSpeech };
    }
  };
  return Object.assign(send, {
    imageDestination,
    commitInterruptedResults(receipt: InterruptedResults) {
      // Only the original provider call can consume the receipt.
      if (!pending || pending.firstEffectId !== receipt.effectId) return;
      stream.commitInterruptedResults?.(correlateToolResults(pending.calls, receipt.results));
      pending = undefined;
    },
  });
}
