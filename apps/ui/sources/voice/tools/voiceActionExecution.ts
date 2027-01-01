import {
  decodeVoiceActionRequest,
  decodeVoiceActionRequests,
  resolveVoiceActionRoute,
  VOICE_ACTION_EXECUTE_TOOL_NAME,
  type VoiceSendRecipientRepair,
} from '@happier-dev/protocol/voice/actions';
import type { VoiceRealtimeJsonValue, VoiceRealtimeToolCallV1 } from '@happier-dev/protocol/voice/realtime/events';

export { VoiceActionExecuteInputSchema, VOICE_ACTION_EXECUTE_TOOL_NAME } from '@happier-dev/protocol/voice/actions';

export function resolveVoiceActionExecution(parameters: unknown) {
  const route = resolveVoiceActionRoute(VOICE_ACTION_EXECUTE_TOOL_NAME, parameters);
  return route.ok ? { spec: route.spec, input: route.input, toolName: route.toolName } : null;
}

export function resolveVoiceExecutionSpec(toolName: string, parameters?: unknown) {
  const route = resolveVoiceActionRoute(toolName, parameters);
  return route.ok ? route.spec : undefined;
}

export function validateVoiceToolCalls(calls: readonly VoiceRealtimeToolCallV1[], sendRepair?: VoiceSendRecipientRepair) {
  const decoded = decodeVoiceActionRequests(calls.map(call => ({ t: call.toolName, args: call.arguments })), undefined, sendRepair);
  return decoded.map((entry, index) => {
    if ('ok' in entry) return { status: 'rejected' as const, code: 'invalid_tool_call', failure: entry };
    const { t, args } = entry.action;
    return {
      status: 'allowed' as const,
      call: { ...calls[index]!, toolName: t, arguments: args as VoiceRealtimeJsonValue },
    };
  });
}

/** Decode the Action at the shared boundary before adapting the realtime transport. */
export function decodeVoiceToolInput(toolName: string, parameters: unknown) {
  const decoded = decodeVoiceActionRequest({ t: toolName, args: parameters });
  if ('ok' in decoded) return decoded;
  const { t, args } = decoded.action;
  return { ok: true as const, toolName: t, arguments: args as VoiceRealtimeJsonValue };
}
