/** xAI Realtime Voice protocol translation. */
import {
  createOpenAiRealtimeTurnMapper,
  createVoiceTranscriptLadderMapper,
  decodeOpenAiRealtimeToolCall,
  normalizeOpenAiRealtimeEventType,
  readOpenAiRealtimeIdentity,
  describeVoiceToolJsonArguments,
  projectVoiceRealtimeToolResultOutput,
  type VoiceRealtimeJsonValue,
  type VoiceRealtimeToolResult as VoiceRealtimeToolResultV1,
} from '@happier-dev/plugin-sdk/voice/client';
import type {
  RealtimeVoiceProviderProtocol,
  VoiceRealtimeCanonicalEvent,
  VoiceTranscriptLadderObservation,
  VoiceTurnControlAction,
} from '@happier-dev/plugin-sdk/voice/client';

import type { XaiRealtimeSettingsV1 } from '../../protocol/voice/settings.js';

function parseStrictJsonValue(value: unknown, seen = new WeakSet<object>()): VoiceRealtimeJsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Invalid JSON number');
    return value;
  }
  if (typeof value !== 'object' || seen.has(value)) throw new Error('Invalid JSON value');
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) parseStrictJsonValue(item, seen);
    seen.delete(value);
    return value as VoiceRealtimeJsonValue;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) { seen.delete(value); throw new Error('Invalid JSON object'); }
  for (const entry of Object.values(value)) parseStrictJsonValue(entry, seen);
  seen.delete(value);
  return value as VoiceRealtimeJsonValue;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

/**
 * The provider's own identity for one realtime server message.
 *
 * xAI documents the Voice Agent wire as OpenAI-Realtime compatible and
 * enumerates its divergences (`conversation.item.input_audio_transcription.updated`
 * replacing `.delta`, plus the `force_message`/`resumption`/`replace`
 * extensions); `event_id` is not among them, and a live session capture carried
 * one on every server message this adapter consumes. A surrounding-whitespace
 * variant is a different string for the same message, so it cannot serve as a
 * dedupe key and is refused alongside a missing one.
 */
function providerEventId(value: unknown): string | null {
  return typeof value === 'string' && value && value.trim() === value ? value : null;
}

function optionalEntries(input: Readonly<Record<string, unknown>>): Record<string, VoiceRealtimeJsonValue> {
  return Object.fromEntries(Object.entries(input).filter((entry): entry is [string, VoiceRealtimeJsonValue] => entry[1] !== null && entry[1] !== undefined));
}

export type XaiRealtimeClientToolDefinition = Readonly<{
  name: string;
  description: string;
  parameters: Readonly<Record<string, unknown>>;
}>;

export function createXaiSessionUpdate(
  settings: XaiRealtimeSettingsV1,
  clientTools: readonly XaiRealtimeClientToolDefinition[],
): VoiceRealtimeJsonValue {
  const supportsReasoning = settings.model.id === 'grok-voice-latest'
    || settings.model.id === 'grok-voice-think-fast-2.0'
    // 1.0 remains an accepted deprecated provider model, so preserve an
    // explicitly saved selection's existing session settings without migration.
    || settings.model.id === 'grok-voice-think-fast-1.0';
  const transcription = optionalEntries({
    model: 'grok-transcribe',
    language_hint: settings.transcription.languageHint,
    keyterms: settings.transcription.keyterms.length ? settings.transcription.keyterms : undefined,
  });
  const turnDetection = optionalEntries({
    type: 'server_vad',
    threshold: settings.turnDetection.threshold,
    silence_duration_ms: settings.turnDetection.silenceDurationMs,
    prefix_padding_ms: settings.turnDetection.prefixPaddingMs,
    idle_timeout_ms: settings.turnDetection.idleTimeoutMs,
  });
  // Generated tool schemas are metadata; live tool values remain bounded below.
  return parseStrictJsonValue({
    type: 'session.update',
    session: {
      voice: settings.voice.id,
      ...(settings.instructions ? { instructions: settings.instructions } : {}),
      ...(supportsReasoning ? { reasoning: { effort: settings.reasoningEffort } } : {}),
      tools: clientTools.map((tool) => ({
        type: 'function',
        name: tool.name,
        description: tool.description,
        // xAI rejects the recursive Workflow branches in spawnSession with
        // internal_error. Preserve the full host contract as encoded arguments,
        // using the same codec as other restricted realtime tool providers.
        parameters: { type: 'object', required: ['arguments_json'], properties: {
          arguments_json: { type: 'string', description: describeVoiceToolJsonArguments(tool.parameters) },
        } },
      })),
      turn_detection: turnDetection,
      resumption: { enabled: settings.resumptionEnabled },
      audio: {
        input: {
          format: { type: 'audio/pcm', rate: 24_000 },
          transcription,
        },
        output: {
          format: { type: 'audio/pcm', rate: 24_000 },
          speed: settings.outputSpeed,
        },
      },
    },
  });
}

export function createXaiRealtimeProtocolAdapter(input: Readonly<{
  preflight?: NonNullable<RealtimeVoiceProviderProtocol['preflight']>;
  prepare: RealtimeVoiceProviderProtocol['prepare'];
  refreshAuth?: (signal: AbortSignal) => Promise<boolean>;
  releasePrepared?: RealtimeVoiceProviderProtocol['releasePrepared'];
}>): RealtimeVoiceProviderProtocol {
  const transcriptLadder = createVoiceTranscriptLadderMapper();
  const pendingToolCalls = new Map<string, Map<string, NonNullable<ReturnType<typeof decodeOpenAiRealtimeToolCall>>>>();
  const activeOutputItems = new Set<string>();
  const turn = createOpenAiRealtimeTurnMapper({
    xai: {
      takeToolCalls(responseId) {
        const calls = pendingToolCalls.get(responseId);
        pendingToolCalls.delete(responseId);
        return calls;
      },
    },
    stopOutput() {
      const wasPlaying = activeOutputItems.size > 0;
      activeOutputItems.clear();
      return wasPlaying;
    },
  });
  let conversationId: string | null = null;

  const transcriptEvent = (
    observation: VoiceTranscriptLadderObservation,
  ): VoiceRealtimeCanonicalEvent | null => {
    if (!transcriptLadder.admitProviderEvent(observation.eventId, false)) return null;
    const event = transcriptLadder.map(observation);
    return event ? { type: 'transcript', event } : null;
  };

  return Object.freeze({
    preflight: input.preflight,
    prepare: input.prepare,
    refreshAuth: input.refreshAuth,
    releasePrepared: input.releasePrepared,
    decodeControl(raw: VoiceRealtimeJsonValue): readonly VoiceRealtimeCanonicalEvent[] {
      const event = record(raw);
      if (!event || typeof event.type !== 'string') return [];
      const eventId = providerEventId(event.event_id);
      if (!eventId) return [];
      const turnEvents = turn.decodeControl(event, eventId);
      if (turnEvents) return Object.freeze(turnEvents);
      const eventType = normalizeOpenAiRealtimeEventType(event.type);
      const result: VoiceRealtimeCanonicalEvent[] = [];
      const identity = readOpenAiRealtimeIdentity(event);
      if (identity?.kind === 'conversation' || (identity?.kind === 'session' && conversationId === null)) {
        const nextConversationId = identity.id;
        if (nextConversationId && conversationId !== nextConversationId) {
          conversationId = nextConversationId;
          transcriptLadder.beginConversation();
          pendingToolCalls.clear();
          activeOutputItems.clear();
        }
      }
      const itemId = text(event.item_id) ?? text(event.response_id);
      const outputAudioDelta = text(event.delta);
      if (itemId && eventType === 'response.output_audio.delta' && outputAudioDelta) {
        if (!activeOutputItems.has(itemId)) {
          const wasIdle = activeOutputItems.size === 0;
          activeOutputItems.add(itemId);
          result.push(wasIdle
            ? { type: 'assistant_output_started', itemId }
            : { type: 'assistant_output_started' });
        }
      }
      // A missing/blank provider transcript is not an empty transcript: it is an
      // event that carries no text of its own. Passing it through as `null`
      // leaves the ladder's accumulated text intact instead of erasing the row.
      if (itemId && event.type === 'conversation.item.input_audio_transcription.updated') {
        const mapped = transcriptEvent({ itemId, eventId, role: 'user', incoming: text(event.transcript), mode: 'updated' });
        if (mapped) result.push(mapped);
      } else if (itemId && event.type === 'conversation.item.input_audio_transcription.completed') {
        const mapped = transcriptEvent({ itemId, eventId, role: 'user', incoming: text(event.transcript), mode: 'final' });
        if (mapped) {
          if (mapped.type === 'transcript' && mapped.event.text.trim()) {
            result.push({ type: 'input_transcript_finished', itemId });
          }
          result.push(mapped);
        }
      } else if (itemId && event.type === 'response.output_audio_transcript.delta') {
        const mapped = transcriptEvent({ itemId, eventId, role: 'assistant', incoming: text(event.delta), mode: 'delta' });
        if (mapped) result.push(mapped);
      } else if (itemId && event.type === 'response.output_audio_transcript.done') {
        // xAI may close an assistant item without restating its transcript; the
        // ladder then seals the text it already accumulated from the deltas.
        const mapped = transcriptEvent({ itemId, eventId, role: 'assistant', incoming: text(event.transcript), mode: 'final' });
        if (mapped) result.push(mapped);
      }
      if (event.type === 'response.function_call_arguments.done') {
        const responseId = text(event.response_id);
        const callId = text(event.call_id);
        const toolName = text(event.name);
        if (responseId && callId && toolName) {
          const calls = pendingToolCalls.get(responseId) ?? new Map();
          if (!calls.has(callId)) {
            const order = typeof event.output_index === 'number' && Number.isInteger(event.output_index) && event.output_index >= 0
              ? event.output_index
              : calls.size;
            const call = decodeOpenAiRealtimeToolCall(event, responseId, order, true);
            if (call) calls.set(callId, call);
          }
          pendingToolCalls.set(responseId, calls);
        }
      }
      return Object.freeze(result);
    },
    encodeTurnControl(action: VoiceTurnControlAction, payload?: VoiceRealtimeJsonValue): VoiceRealtimeJsonValue | null {
      if (action === 'send_exact_message') {
        const value = record(payload);
        const content = text(value?.text);
        const interruptible = typeof value?.interruptible === 'boolean' ? value.interruptible : true;
        return content ? {
          type: 'conversation.item.create',
          item: { type: 'force_message', role: 'assistant', interruptible, content: [{ type: 'output_text', text: content }] },
        } : null;
      }
      return turn.encodeTurnControl(action, payload);
    },
  });
}

export function encodeXaiToolResult(result: VoiceRealtimeToolResultV1): VoiceRealtimeJsonValue {
  return {
    type: 'conversation.item.create',
    item: {
      type: 'function_call_output',
      call_id: result.callId,
      output: JSON.stringify(projectVoiceRealtimeToolResultOutput(result)),
    },
  };
}
