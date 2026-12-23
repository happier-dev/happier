import {
  decodeVoiceActionRequest,
  resolveVoiceActionRoute,
  VOICE_ACTION_EXECUTE_TOOL_NAME,
} from '@happier-dev/protocol/voice/actions';
import type { VoiceRealtimeJsonValue } from '@happier-dev/protocol/voice/realtime/events';

export { VoiceActionExecuteInputSchema, VOICE_ACTION_EXECUTE_TOOL_NAME } from '@happier-dev/protocol/voice/actions';

export function resolveVoiceActionExecution(parameters: unknown) {
  const route = resolveVoiceActionRoute(VOICE_ACTION_EXECUTE_TOOL_NAME, parameters);
  return route.ok ? { spec: route.spec, input: route.input, toolName: route.toolName } : null;
}

export function resolveVoiceExecutionSpec(toolName: string, parameters?: unknown) {
  const route = resolveVoiceActionRoute(toolName, parameters);
  return route.ok ? route.spec : undefined;
}

/** Decode the Action at the shared boundary before adapting the realtime transport. */
export function decodeVoiceToolInput(toolName: string, parameters: unknown) {
  const decoded = decodeVoiceActionRequest({ t: toolName, args: parameters });
  if ('ok' in decoded) return decoded;
  const { t, args } = decoded.action;
  return { ok: true as const, toolName: t, arguments: args as VoiceRealtimeJsonValue };
}
