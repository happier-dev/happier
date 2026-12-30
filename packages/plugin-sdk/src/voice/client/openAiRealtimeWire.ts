/** @moduleRealm client */
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { isHostedVoiceConversationStopCause } from '@happier-dev/protocol/voice/hostedVoice';
import { normalizeVoiceFailureCode } from '@happier-dev/protocol/voice/providerOperations';
import { decodeVoiceToolJsonArguments } from '@happier-dev/protocol/voice/realtime/toolArguments';
import {
  VoiceRealtimeJsonValueSchema,
  VoiceRealtimeToolCallV1Schema,
  type VoiceRealtimeJsonValue,
  type VoiceRealtimeToolCallV1,
} from '@happier-dev/protocol/voice/realtime/events';
import { z } from 'zod/mini';
import { ActionFailureCauseV1Schema } from '../../errors.js';
import type { VoiceRealtimeCanonicalEvent, VoiceReplayTextTurn, VoiceTurnControlAction } from '../client.js';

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

export function encodeOpenAiRealtimeTextTurn({ role, text }: VoiceReplayTextTurn): VoiceRealtimeJsonValue {
  return {
    type: 'conversation.item.create',
    item: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] },
  };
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
  if (typeof call?.arguments !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(call.arguments);
    const args = wrappedArguments ? decodeVoiceToolJsonArguments(parsed) : parsed;
    if (args === null) return null;
    const result = VoiceRealtimeToolCallV1Schema.safeParse({
      v: 1, responseId, callId: call.call_id, toolName: call.name, order, arguments: args,
    });
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

/** A reply names every part it consists of, so one with sound is never taken for a written one. */
function isTextOnlyOutput(output: unknown): boolean {
  const parts = (Array.isArray(output) ? output : []).flatMap(item => {
    const content = record(item)?.content;
    return Array.isArray(content) ? content : [];
  });
  return parts.length > 0 && parts.every(part => record(part)?.type === 'output_text');
}

export function decodeOpenAiRealtimeResponseTools(
  output: unknown, responseId: string, wrappedArguments = false,
): readonly VoiceRealtimeToolCallV1[] {
  return decodeResponseToolGroup(output, responseId, wrappedArguments);
}

function decodeResponseToolGroup(
  output: unknown, responseId: string, wrappedArguments: boolean,
  buffered?: ReadonlyMap<string, VoiceRealtimeToolCallV1> | null,
): VoiceRealtimeToolCallV1[] {
  if (buffered === null || (output !== undefined && !Array.isArray(output))) return [];
  const calls: VoiceRealtimeToolCallV1[] = [];
  const seen = new Set<string>();
  const items: readonly unknown[] = output ?? [];
  for (const [order, item] of items.entries()) {
    const value = record(item);
    if (value?.type !== 'function_call') continue;
    if (value.status !== undefined && value.status !== 'completed') return [];
    const call = decodeOpenAiRealtimeToolCall(value, responseId, order, wrappedArguments);
    if (!call || seen.has(call.callId)) return [];
    seen.add(call.callId);
    calls.push(call);
  }
  if (!buffered?.size) return calls;
  // xAI supplies complete arguments before response.done. When it also lists
  // the calls at completion, the list must describe the same group.
  if (calls.length) {
    if (calls.length !== buffered.size) return [];
    for (const call of calls) {
      const staged = buffered.get(call.callId);
      if (!staged || staged.toolName !== call.toolName
        || !pluginJsonValuesEqual(staged.arguments, call.arguments)) return [];
    }
  }
  return [...buffered.values()].sort((left, right) => left.order - right.order || left.callId.localeCompare(right.callId));
}

const providerErrorCodeSchema = z.object({ code: z.optional(z.nullable(z.string())) });
const responseMetadataSchema = z.object({
  status: z.optional(z.string()),
  status_details: z.optional(z.nullable(z.object({ error: z.optional(providerErrorCodeSchema) }))),
});
const responseOutputSchema = z.array(VoiceRealtimeJsonValueSchema);

type OpenAiRealtimeTurnMapperOptions = Readonly<{
  admitEvent?: (eventId: string) => boolean;
  stopOutput: (trigger: 'provider' | 'speech_started') => boolean;
  hasSdkSocket?: () => boolean;
  // xAI streams tool calls before response.done. Null marks a malformed group.
  xai?: Readonly<{ takeToolCalls: (responseId: string) => ReadonlyMap<string, VoiceRealtimeToolCallV1> | null | undefined }>;
}>;

/** Projects the shared Realtime turn wire. The leaf keeps its own media and transcript state. */
export function createOpenAiRealtimeTurnMapper(options: OpenAiRealtimeTurnMapperOptions) {
  const { xai } = options;
  const admit = options.admitEvent ?? (() => true);
  const readId = (value: unknown) => typeof value === 'string' && (xai ? value.trim() : value) ? value : null;

  function projectError(
    code: string | null | undefined,
    fallback: 'provider_response_invalid' | 'voice_transcription_failed' | 'voice_response_incomplete' = 'provider_response_invalid',
    cause?: unknown,
  ): VoiceRealtimeCanonicalEvent {
    const failureCause = cause === undefined ? undefined : ActionFailureCauseV1Schema.safeParse(cause);
    const facts = failureCause?.success ? { failureCause: failureCause.data } : {};
    if (isHostedVoiceConversationStopCause(code)) {
      return { type: 'provider_error', code, terminal: true, ...facts };
    }
    if (code && /(?:client_secret|auth|token).*(?:expired|invalid)|(?:expired|invalid).*(?:client_secret|auth|token)/iu.test(code)) {
      return { type: 'auth_expired' };
    }
    if (!xai && code === 'session_expired') {
      return { type: 'provider_error', code: 'voice_session_expired', terminal: true, ...facts };
    }
    const providerCode = xai ? normalizeVoiceFailureCode(code) : null;
    return {
      type: 'provider_error', code: code === 'rate_limit_exceeded' ? 'rate_limited' : fallback,
      // One reply that failed leaves the call open for the person's next words.
      terminal: Boolean(xai) && fallback !== 'voice_response_incomplete', ...(providerCode ? { providerCode } : {}), ...facts,
    };
  }

  function decodeControl(event: Readonly<Record<string, unknown>>, eventId: string): readonly VoiceRealtimeCanonicalEvent[] | null {
    switch (event.type) {
      case 'conversation.item.input_audio_transcription.failed':
      case 'error': {
        const transcriptionFailed = event.type !== 'error';
        if (transcriptionFailed && (xai || !readId(event.item_id))) return [];
        const error = providerErrorCodeSchema.safeParse(event.error);
        if ((!error.success && !xai) || !admit(eventId)) return [];
        const cause = !transcriptionFailed && (xai || options.hasSdkSocket?.()) ? event.failureCause : undefined;
        return [projectError(error.data?.code, transcriptionFailed ? 'voice_transcription_failed' : undefined, cause)];
      }
      case 'input_audio_buffer.speech_started': {
        if (!admit(eventId)) return [];
        const itemId = readId(event.item_id);
        const started = { type: 'input_speech_started' as const, ...(itemId ? { itemId } : {}) };
        return options.stopOutput('speech_started')
          ? [started, { type: 'assistant_output_stopped', interrupted: true }]
          : [started];
      }
      case 'input_audio_buffer.speech_stopped': {
        const itemId = readId(event.item_id);
        return admit(eventId) ? [{ type: 'input_speech_stopped', ...(itemId ? { itemId } : {}) }] : [];
      }
      case 'input_audio_buffer.committed': {
        const itemId = readId(event.item_id);
        return itemId && admit(eventId) ? [{ type: 'input_audio_committed', itemId }] : [];
      }
      case 'response.created': {
        const responseId = readId(record(event.response)?.id);
        return responseId && admit(eventId) ? [{ type: 'response_created', responseId }] : [];
      }
      case 'output_audio_buffer.cleared':
      case 'output_audio_buffer.stopped': {
        // The WebRTC buffer reports a separate cleared edge.
        if (xai && event.type === 'output_audio_buffer.cleared') return [];
        if (!admit(eventId)) return [];
        // A short reply can stop playing after the next one began, so a stop that names its reply keeps the name.
        const responseId = readId(event.response_id);
        return options.stopOutput('provider') || responseId
          ? [{ type: 'assistant_output_stopped', ...(responseId ? { responseId } : {}),
            ...(event.type === 'output_audio_buffer.cleared' || event.interrupted === true ? { interrupted: true } : {}) }] : [];
      }
      case 'response.done': {
        const response = record(event.response);
        const responseId = readId(response?.id) ?? (xai ? readId(event.response_id) : null);
        if (!responseId || !admit(eventId)) return [];
        const events: VoiceRealtimeCanonicalEvent[] = [];
        const status = response?.status;
        if (!xai) {
          // Validate the entire OpenAI output before permitting effects from any sibling call.
          const metadata = responseMetadataSchema.safeParse(response);
          if (!metadata.success || (response?.output !== undefined && !responseOutputSchema.safeParse(response.output).success)) {
            return [projectError(undefined, 'voice_response_incomplete'), { type: 'response_finished', responseId }];
          }
        }
        if (status === 'failed' || status === 'incomplete') {
          const cause = providerErrorCodeSchema.safeParse(record(response?.status_details)?.error);
          events.push(projectError(cause.data?.code, 'voice_response_incomplete'));
        }
        const pending = xai?.takeToolCalls(responseId);
        if (status === 'completed' || (xai && status === undefined)) {
          const calls = decodeResponseToolGroup(response?.output, responseId, Boolean(xai), pending);
          if (calls.length) events.push({ type: 'tool_calls', responseId, calls: Object.freeze(calls) });
        }
        events.push({ type: 'response_finished', responseId,
          ...(status === 'completed' && isTextOnlyOutput(response?.output) ? { textOnly: true } : {}) });
        return events;
      }
      default:
        return null;
    }
  }

  function encodeTurnControl(action: VoiceTurnControlAction, payload?: VoiceRealtimeJsonValue): VoiceRealtimeJsonValue | null {
    if (action === 'cancel_response') return { type: 'response.cancel' };
    if (action === 'truncate_playback') return encodeOpenAiRealtimeTruncate(payload);
    if (action === 'clear_input') {
      if (payload === undefined) return { type: 'input_audio_buffer.clear' };
      const itemId = record(payload)?.itemId;
      return !xai && !options.hasSdkSocket?.() && typeof itemId === 'string' && itemId.trim()
        ? { type: 'conversation.item.delete', item_id: itemId }
        : null;
    }
    return null;
  }

  return { decodeControl, encodeTurnControl };
}
