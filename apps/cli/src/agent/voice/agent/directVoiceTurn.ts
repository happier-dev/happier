import { decodeVoiceActionRequest, getVoiceActionFunctionTools, VOICE_ACTION_FUNCTION_NAME, type VoiceAssistantAction } from '@happier-dev/protocol/voice/actions';
import { parseVoiceToolResultsFollowUp, VOICE_TOOL_RESULT_INSTRUCTIONS_PREFIX } from '@happier-dev/protocol/voice/toolResultsChannel';

import type { ExecutionRunVoiceTurnImage } from '@happier-dev/protocol/execution/runs/streaming';
import type { GenerateBackgroundTaskText } from '@/providers/broker/backgroundTaskRequest';
import { VoiceAgentError } from './voiceAgentTypes';

export type DirectVoiceTurn = ((input: Readonly<{
  userText: string;
  prompt: string;
  images?: readonly ExecutionRunVoiceTurnImage[];
  signal: AbortSignal;
  onTextDelta?: (delta: string) => void;
}>) => Promise<Readonly<{ text: string; actions: VoiceAssistantAction[]; sentPreparedPrompt: boolean }>>) & Readonly<{ imageDestination?: string }>;

type PendingCall = Readonly<{ id: string }> & (
  Readonly<{ action: VoiceAssistantAction }> | Readonly<{ output: string }>
);

function correlateToolResults(pending: readonly PendingCall[], results: unknown) {
  if (!Array.isArray(results) || results.length !== pending.filter(call => 'action' in call).length) {
    throw new VoiceAgentError('VOICE_AGENT_START_FAILED', 'Voice tool results do not match the pending calls.');
  }
  let index = 0;
  return pending.map(call => {
    if ('output' in call) return call;
    const result: unknown = results[index++];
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
  let pending: readonly PendingCall[] = [];
  const send: DirectVoiceTurn = async ({ userText, prompt, signal, onTextDelta, images }) => {
    let turn: Parameters<typeof stream>[0] = { text: prompt, signal, onTextDelta, ...(imageDestination ? { images } : {}) };
    const payload = parseVoiceToolResultsFollowUp(userText);
    // A new Run never made the call these results answer; it reads them as text.
    if (payload !== null && pending.length) {
      const results = typeof payload === 'object' && 'toolResults' in payload ? payload.toolResults : undefined;
      const toolResults = correlateToolResults(pending, results);
      const lines = userText.split('\n');
      const instructionLine = lines.findIndex(line => line.startsWith(VOICE_TOOL_RESULT_INSTRUCTIONS_PREFIX));
      const instruction = instructionLine < 0 ? undefined : lines.slice(instructionLine).join('\n').trimEnd();
      const followUpInstruction = pending.some(call => 'output' in call)
        ? [instruction, repairInstruction].filter(Boolean).join('\n') : instruction;
      turn = { toolResults, followUpInstruction, signal, onTextDelta };
    } else {
      pending = [];
    }
    const sentPreparedPrompt = 'text' in turn;
    while (true) {
      const result = await stream(turn);
      const actions: VoiceAssistantAction[] = [];
      const calls = result.toolCalls.map(({ id, name, args }): PendingCall => {
        const input = name === VOICE_ACTION_FUNCTION_NAME ? args : { t: name, args };
        const decoded = decodeVoiceActionRequest(toolNames.has(name) ? input : undefined);
        if ('ok' in decoded) return { id, output: JSON.stringify(decoded) };
        actions.push(decoded.action);
        return { id, action: decoded.action };
      });
      pending = calls;
      if (actions.length || !calls.length) {
        return { text: result.text, actions, sentPreparedPrompt };
      }

      // With no admitted Actions there is nothing for the App to run. Answer
      // the provider here using the same result channel and turn signal.
      turn = { toolResults: correlateToolResults(calls, []), followUpInstruction: repairInstruction, signal, onTextDelta };
    }
  };
  return Object.assign(send, { imageDestination });
}
