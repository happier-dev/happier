/** @moduleRealm client */
import { decodeVoiceToolJsonArguments } from '@happier-dev/protocol/voice/realtime/toolArguments';
import {
  VoiceRealtimeJsonValueSchema,
  VoiceRealtimeToolCallV1Schema,
  type VoiceRealtimeJsonValue,
  type VoiceRealtimeToolCallV1,
} from '@happier-dev/protocol/voice/realtime/events';

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function normalizeOpenAiRealtimeEventType(type: string): string {
  return type === 'response.audio.delta' ? 'response.output_audio.delta' : type;
}

export function readOpenAiRealtimeIdentity(event: Readonly<Record<string, unknown>>) {
  const kind = event.type === 'session.created' ? 'session'
    : event.type === 'conversation.created' ? 'conversation' : null;
  if (!kind) return null;
  const id = record(event[kind])?.id;
  return typeof id === 'string' && id.trim() ? { kind, id } : null;
}

export function encodeOpenAiRealtimeTruncate(payload: VoiceRealtimeJsonValue | undefined): VoiceRealtimeJsonValue | null {
  const value = record(payload);
  if (typeof value?.itemId !== 'string' || !value.itemId.trim()
    || typeof value.playedMs !== 'number' || !Number.isSafeInteger(value.playedMs) || value.playedMs < 0) return null;
  return {
    type: 'conversation.item.truncate',
    item_id: value.itemId,
    content_index: 0,
    audio_end_ms: value.playedMs,
  };
}

export function decodeOpenAiRealtimeToolCall(
  value: unknown, responseId: string, order: number, wrappedArguments = false,
): VoiceRealtimeToolCallV1 | null {
  const call = record(value);
  let args: unknown = null;
  if (typeof call?.arguments === 'string') {
    try {
      const parsed: unknown = JSON.parse(call.arguments);
      args = VoiceRealtimeJsonValueSchema.parse(wrappedArguments ? decodeVoiceToolJsonArguments(parsed) : parsed);
    }
    catch { /* Invalid provider arguments settle as null. */ }
  }
  const result = VoiceRealtimeToolCallV1Schema.safeParse({
    v: 1, responseId, callId: call?.call_id, toolName: call?.name, order, arguments: args,
  });
  return result.success ? result.data : null;
}

export function decodeOpenAiRealtimeResponseTools(
  output: unknown, responseId: string, wrappedArguments = false,
): readonly VoiceRealtimeToolCallV1[] {
  if (!Array.isArray(output)) return [];
  return output.flatMap((item: unknown, order) => {
    const value = record(item);
    if (value?.type !== 'function_call' || typeof value.arguments !== 'string') return [];
    const call = decodeOpenAiRealtimeToolCall(value, responseId, order, wrappedArguments);
    return call ? [call] : [];
  });
}
