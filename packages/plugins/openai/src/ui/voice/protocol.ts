/** OpenAI Realtime Voice protocol translation. */
import { isHostedVoiceStopCause } from '@happier-dev/protocol/voice/hostedVoice';
import {
  createVoiceTranscriptLadderMapper,
  projectVoiceRealtimeToolResultOutput,
  VoiceRealtimeJsonValueSchema,
  decodeOpenAiRealtimeResponseTools,
  encodeOpenAiRealtimeTruncate,
  normalizeOpenAiRealtimeEventType,
  VoiceRealtimeToolResultV1Schema,
  type VoiceRealtimeJsonValue,
  type VoiceRealtimeToolResult as VoiceRealtimeToolResultV1,
} from '@happier-dev/plugin-sdk/voice/client';
import {
  createVoiceRecordSchema,
  withVoiceSchemaField,
} from '@happier-dev/plugin-sdk/voice';
import { z } from 'zod/mini';
import type {
  RealtimeVoiceProviderProtocol,
  VoiceRealtimeCanonicalEvent,
  VoiceRealtimePreflight,
  VoiceRealtimePreparation,
  VoiceTranscriptLadderObservation,
  VoiceTurnControlAction,
} from '@happier-dev/plugin-sdk/voice/client';

const OpenAiIdSchema = z.string().check(z.minLength(1));
// Generated JSON Schema is metadata, not a live tool argument/result payload.
const OpenAiToolParametersSchema = createVoiceRecordSchema(z.json());
// Ingress contract: OpenAI server events are an upstream-owned, additively
// evolving wire. Each schema therefore requires exactly the fields this adapter
// reads and tolerates everything else. A closed allowlist here fails silently in
// the worst possible direction — `decodeOpenAiServerEvent` returns null and the
// user's authoritative words are discarded with no error, no log, and no
// distinction from an unrecognized event type. Billing (`usage`), positional
// (`content_index`, `output_index`) and diagnostic (`logprobs`) fields are never
// read, so their absence or evolution must never destroy transcript content.
// Outbound client events below stay `.strict()`: Happier authors those payloads,
// so an unexpected key there is our own bug and must fail loudly.
const OpenAiSessionCreatedEventSchema = z.object({
  type: z.enum(['session.created', 'conversation.created']),
  event_id: OpenAiIdSchema,
});
const OpenAiOutputAudioDeltaEventSchema = z.object({
  type: z.literal('response.output_audio.delta'),
  event_id: OpenAiIdSchema,
  item_id: OpenAiIdSchema,
  delta: z.string().check(z.minLength(1)),
});
const OpenAiSpeechStartedEventSchema = z.object({
  type: z.literal('input_audio_buffer.speech_started'),
  event_id: OpenAiIdSchema,
});
const OpenAiSpeechStoppedEventSchema = z.object({
  type: z.literal('input_audio_buffer.speech_stopped'),
  event_id: OpenAiIdSchema,
});
const OpenAiAudioCommittedEventSchema = z.object({
  type: z.literal('input_audio_buffer.committed'),
  event_id: OpenAiIdSchema,
  item_id: OpenAiIdSchema,
});
const OpenAiResponseCreatedEventSchema = z.object({
  type: z.literal('response.created'),
  event_id: OpenAiIdSchema,
  response: z.object({ id: OpenAiIdSchema }),
});
const OpenAiOutputAudioBufferStartedEventSchema = z.object({
  type: z.literal('output_audio_buffer.started'),
  event_id: OpenAiIdSchema,
  response_id: z.optional(OpenAiIdSchema),
});
const OpenAiOutputAudioBufferStoppedEventSchema = z.object({
  type: z.literal('output_audio_buffer.stopped'),
  event_id: OpenAiIdSchema,
});
const OpenAiOutputAudioBufferClearedEventSchema = z.object({
  type: z.literal('output_audio_buffer.cleared'),
  event_id: OpenAiIdSchema,
});
const OpenAiInputTranscriptionDeltaEventSchema = z.object({
  type: z.literal('conversation.item.input_audio_transcription.delta'),
  event_id: OpenAiIdSchema,
  item_id: OpenAiIdSchema,
  delta: z.optional(z.string()),
});
const OpenAiInputTranscriptionCompletedEventSchema = z.object({
  type: z.literal('conversation.item.input_audio_transcription.completed'),
  event_id: OpenAiIdSchema,
  item_id: OpenAiIdSchema,
  transcript: z.string(),
});
const OpenAiOutputTranscriptDeltaEventSchema = z.object({
  type: z.literal('response.output_audio_transcript.delta'),
  event_id: OpenAiIdSchema,
  response_id: z.optional(OpenAiIdSchema),
  item_id: OpenAiIdSchema,
  delta: z.string(),
});
const OpenAiOutputTranscriptDoneEventSchema = z.object({
  type: z.literal('response.output_audio_transcript.done'),
  event_id: OpenAiIdSchema,
  response_id: z.optional(OpenAiIdSchema),
  item_id: OpenAiIdSchema,
  transcript: z.string(),
});
const OpenAiProviderErrorSchema = z.object({
  code: z.optional(z.nullable(z.string())),
});
const OpenAiInputTranscriptionFailedEventSchema = z.object({
  type: z.literal('conversation.item.input_audio_transcription.failed'),
  event_id: OpenAiIdSchema,
  item_id: OpenAiIdSchema,
  error: OpenAiProviderErrorSchema,
});
const OpenAiErrorEventSchema = z.object({
  type: z.literal('error'),
  event_id: OpenAiIdSchema,
  error: OpenAiProviderErrorSchema,
});

const OpenAiResponseBaseSchema = z.object({
  id: OpenAiIdSchema,
  // Completion is a semantic fact, not a shape check: only an explicitly
  // completed `response.done` may initiate tool effects. The pinned SDK type
  // keeps this optional, so the parser still accepts missing status while the
  // effect path fails closed. Output lifecycle is carried independently by
  // output-audio-buffer events.
  status: z.optional(z.string()),
  status_details: z.optional(z.nullable(z.object({ error: z.optional(OpenAiProviderErrorSchema) }))),
  output: z.optional(z.unknown()),
});
const OpenAiResponseSchema = withVoiceSchemaField(
  OpenAiResponseBaseSchema,
  'output',
  z.optional(z.array(VoiceRealtimeJsonValueSchema)),
);
const OpenAiResponseDoneEventBaseSchema = z.object({
  type: z.literal('response.done'),
  event_id: OpenAiIdSchema,
  response: z.nonoptional(z.unknown()),
});
const OpenAiResponseDoneEventSchema = withVoiceSchemaField(
  OpenAiResponseDoneEventBaseSchema,
  'response',
  OpenAiResponseSchema,
);
const OPENAI_SUCCESSFUL_RESPONSE_STATUS = 'completed';
const MAX_OUTPUT_ITEM_RESPONSE_IDENTITIES = 4_096;

const OpenAiServerEventSchemaByType = Object.freeze({
  'session.created': OpenAiSessionCreatedEventSchema,
  'conversation.created': OpenAiSessionCreatedEventSchema,
  'response.output_audio.delta': OpenAiOutputAudioDeltaEventSchema,
  'error': OpenAiErrorEventSchema,
  'input_audio_buffer.speech_started': OpenAiSpeechStartedEventSchema,
  'input_audio_buffer.speech_stopped': OpenAiSpeechStoppedEventSchema,
  'input_audio_buffer.committed': OpenAiAudioCommittedEventSchema,
  'response.created': OpenAiResponseCreatedEventSchema,
  'output_audio_buffer.started': OpenAiOutputAudioBufferStartedEventSchema,
  'output_audio_buffer.stopped': OpenAiOutputAudioBufferStoppedEventSchema,
  'output_audio_buffer.cleared': OpenAiOutputAudioBufferClearedEventSchema,
  'conversation.item.input_audio_transcription.delta': OpenAiInputTranscriptionDeltaEventSchema,
  'conversation.item.input_audio_transcription.completed': OpenAiInputTranscriptionCompletedEventSchema,
  'conversation.item.input_audio_transcription.failed': OpenAiInputTranscriptionFailedEventSchema,
  'response.output_audio_transcript.delta': OpenAiOutputTranscriptDeltaEventSchema,
  'response.output_audio_transcript.done': OpenAiOutputTranscriptDoneEventSchema,
  'response.done': OpenAiResponseDoneEventSchema,
});
function isOpenAiServerEventType(
  value: string,
): value is keyof typeof OpenAiServerEventSchemaByType {
  return Object.hasOwn(OpenAiServerEventSchemaByType, value);
}
type OpenAiRecognizedServerEvent =
  | z.infer<typeof OpenAiSessionCreatedEventSchema>
  | z.infer<typeof OpenAiOutputAudioDeltaEventSchema>
  | z.infer<typeof OpenAiErrorEventSchema>
  | z.infer<typeof OpenAiSpeechStartedEventSchema>
  | z.infer<typeof OpenAiSpeechStoppedEventSchema>
  | z.infer<typeof OpenAiAudioCommittedEventSchema>
  | z.infer<typeof OpenAiResponseCreatedEventSchema>
  | z.infer<typeof OpenAiOutputAudioBufferStartedEventSchema>
  | z.infer<typeof OpenAiOutputAudioBufferStoppedEventSchema>
  | z.infer<typeof OpenAiOutputAudioBufferClearedEventSchema>
  | z.infer<typeof OpenAiInputTranscriptionDeltaEventSchema>
  | z.infer<typeof OpenAiInputTranscriptionCompletedEventSchema>
  | z.infer<typeof OpenAiInputTranscriptionFailedEventSchema>
  | z.infer<typeof OpenAiOutputTranscriptDeltaEventSchema>
  | z.infer<typeof OpenAiOutputTranscriptDoneEventSchema>
  | ReturnType<typeof OpenAiResponseDoneEventSchema.parse>;

function decodeOpenAiServerEvent(value: VoiceRealtimeJsonValue): OpenAiRecognizedServerEvent | null {
  const candidate = record(value);
  if (!candidate || typeof candidate.type !== 'string') return null;
  const type = normalizeOpenAiRealtimeEventType(candidate.type);
  if (!isOpenAiServerEventType(type)) return null;
  const schema = OpenAiServerEventSchemaByType[type];
  const parsed = schema.safeParse(type === candidate.type ? candidate : { ...candidate, type });
  return parsed.success ? parsed.data : null;
}

function projectOpenAiProviderError(
  providerCode: string | null | undefined,
  fallback: 'provider_response_invalid' | 'voice_transcription_failed' = 'provider_response_invalid',
): VoiceRealtimeCanonicalEvent {
  if (isHostedVoiceStopCause(providerCode)) {
    return { type: 'provider_error', code: providerCode, terminal: true };
  }
  // Codes, messages and parameters are provider-native data, not diagnostics
  // authority. Only these known meanings cross the host seam; never raw text.
  if (providerCode && /(?:client_secret|auth|token).*(?:expired|invalid)|(?:expired|invalid).*(?:client_secret|auth|token)/iu.test(providerCode)) {
    return { type: 'auth_expired' };
  }
  if (providerCode === 'session_expired') {
    return { type: 'provider_error', code: 'voice_session_expired', terminal: true };
  }
  return {
    type: 'provider_error',
    code: providerCode === 'rate_limit_exceeded' ? 'rate_limited' : fallback,
    terminal: false,
  };
}

const OpenAiFunctionToolBaseSchema = z.strictObject({
  type: z.literal('function'),
  name: z.string().check(z.minLength(1)),
  description: z.string().check(z.minLength(1)),
  parameters: z.nonoptional(z.unknown()),
});
const OpenAiFunctionToolSchema = withVoiceSchemaField(
  OpenAiFunctionToolBaseSchema,
  'parameters',
  OpenAiToolParametersSchema,
);
const OpenAiSessionBaseSchema = z.strictObject({
  type: z.literal('realtime'),
  tools: z.array(z.unknown()),
  tool_choice: z.literal('auto'),
});
const OpenAiSessionSchema = withVoiceSchemaField(
  OpenAiSessionBaseSchema,
  'tools',
  z.array(OpenAiFunctionToolSchema),
);
const OpenAiSessionUpdateBaseSchema = z.strictObject({
  type: z.literal('session.update'),
  event_id: z.optional(OpenAiIdSchema),
  session: z.nonoptional(z.unknown()),
});
const OpenAiFunctionCallOutputItemSchema = z.strictObject({
  type: z.literal('function_call_output'),
  call_id: OpenAiIdSchema,
  output: z.string(),
});
const OpenAiInputTextContentSchema = z.strictObject({
  type: z.literal('input_text'),
  text: z.string().check(z.minLength(1)),
});
const OpenAiMessageItemSchema = z.discriminatedUnion('role', [
  z.strictObject({
    type: z.literal('message'),
    role: z.literal('system'),
    content: z.array(OpenAiInputTextContentSchema).check(z.minLength(1)),
  }),
  z.strictObject({
    type: z.literal('message'),
    role: z.literal('user'),
    content: z.array(OpenAiInputTextContentSchema).check(z.minLength(1)),
  }),
]);
const OpenAiConversationItemCreateEventSchema = z.strictObject({
  type: z.literal('conversation.item.create'),
  event_id: z.optional(OpenAiIdSchema),
  previous_item_id: z.optional(OpenAiIdSchema),
  item: z.union([
    OpenAiFunctionCallOutputItemSchema,
    OpenAiMessageItemSchema,
  ]),
});
const OpenAiResponseCancelEventSchema = z.strictObject({
  type: z.literal('response.cancel'),
  event_id: z.optional(OpenAiIdSchema),
  response_id: z.optional(OpenAiIdSchema),
});
const OpenAiInputAudioBufferClearEventSchema = z.strictObject({
  type: z.literal('input_audio_buffer.clear'),
  event_id: z.optional(OpenAiIdSchema),
});
const OpenAiInputAudioBufferCommitEventSchema = z.strictObject({
  type: z.literal('input_audio_buffer.commit'),
  event_id: z.optional(OpenAiIdSchema),
});
const OpenAiOutputAudioBufferClearEventSchema = z.strictObject({
  type: z.literal('output_audio_buffer.clear'),
  event_id: z.optional(OpenAiIdSchema),
});
const OpenAiResponseCreateEventBaseSchema = z.strictObject({
  type: z.literal('response.create'),
  event_id: z.optional(OpenAiIdSchema),
  response: z.optional(z.unknown()),
});
const OpenAiClientEventBaseSchema = z.discriminatedUnion('type', [
  OpenAiSessionUpdateBaseSchema,
  OpenAiConversationItemCreateEventSchema,
  OpenAiResponseCancelEventSchema,
  OpenAiInputAudioBufferClearEventSchema,
  OpenAiInputAudioBufferCommitEventSchema,
  OpenAiOutputAudioBufferClearEventSchema,
  OpenAiResponseCreateEventBaseSchema,
]);
const OpenAiClientEventWithSessionSchema = withVoiceSchemaField(
  OpenAiClientEventBaseSchema,
  'session',
  OpenAiSessionSchema,
);
const OpenAiClientEventSchema = withVoiceSchemaField(
  OpenAiClientEventWithSessionSchema,
  'response',
  z.optional(VoiceRealtimeJsonValueSchema),
);

function isOpenAiRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function record(value: unknown): Record<string, unknown> | null {
  return isOpenAiRecord(value) ? value : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

export type OpenAiRealtimeClientToolDefinition = Readonly<{
  name: string;
  description: string;
  parameters: Readonly<Record<string, unknown>>;
}>;

export function encodeOpenAiRealtimeClientEvent(value: unknown): VoiceRealtimeJsonValue {
  return z.json().parse(OpenAiClientEventSchema.parse(value));
}

export function createOpenAiToolSessionUpdate(
  clientTools: readonly OpenAiRealtimeClientToolDefinition[],
): VoiceRealtimeJsonValue {
  return encodeOpenAiRealtimeClientEvent({
    type: 'session.update',
    session: {
      type: 'realtime',
      tools: clientTools.map((tool) => ({
        type: 'function',
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      })),
      tool_choice: 'auto',
    },
  });
}

export function createOpenAiPcmSessionUpdate(
  settings: Readonly<Record<string, unknown>>,
  tools: readonly OpenAiRealtimeClientToolDefinition[],
): VoiceRealtimeJsonValue {
  const toolUpdate = record(createOpenAiToolSessionUpdate(tools));
  const audio = record(settings.audio);
  const format = { type: 'audio/pcm', rate: 24_000 };
  return z.json().parse({
    type: 'session.update',
    session: {
      ...settings,
      ...record(toolUpdate?.session),
      audio: {
        input: { ...record(audio?.input), format },
        output: { ...record(audio?.output), format },
      },
    },
  });
}

export function createOpenAiRealtimeProtocolAdapter(input: Readonly<{
  preflight?: (
    params: Parameters<NonNullable<RealtimeVoiceProviderProtocol['preflight']>>[0],
  ) => Promise<VoiceRealtimePreflight>;
  prepare: (
    params: Parameters<RealtimeVoiceProviderProtocol['prepare']>[0],
  ) => Promise<VoiceRealtimePreparation>;
  refreshAuth?: (signal: AbortSignal) => Promise<boolean>;
  releasePrepared?: RealtimeVoiceProviderProtocol['releasePrepared'];
  usesPcm?: () => boolean;
}>): RealtimeVoiceProviderProtocol {
  const transcriptLadder = createVoiceTranscriptLadderMapper();
  const outputItemByResponseId = new Map<string, string | null>();
  let activeOutputResponseId: string | null = null;
  let activeOutputItemId: string | null = null;

  const transcriptEvent = (
    observation: VoiceTranscriptLadderObservation,
  ): VoiceRealtimeCanonicalEvent | null => {
    const event = transcriptLadder.map(observation);
    return event ? { type: 'transcript', event } : null;
  };

  const rememberOutputItem = (responseId: string | undefined, itemId: string): string | null => {
    if (!responseId) return null;
    const existing = outputItemByResponseId.get(responseId);
    const identity = existing === undefined
      ? itemId
      : existing === itemId
        ? itemId
        : null;
    outputItemByResponseId.set(responseId, identity);
    while (outputItemByResponseId.size > MAX_OUTPUT_ITEM_RESPONSE_IDENTITIES) {
      const oldest = outputItemByResponseId.keys().next().value;
      if (oldest === undefined) break;
      outputItemByResponseId.delete(oldest);
    }
    return identity;
  };

  const publishOutputItemIdentity = (
    responseId: string | undefined,
    itemId: string,
    result: VoiceRealtimeCanonicalEvent[],
  ): void => {
    const identity = rememberOutputItem(responseId, itemId);
    if (!responseId || responseId !== activeOutputResponseId || identity === activeOutputItemId) {
      return;
    }
    activeOutputItemId = identity;
    result.push(identity
      ? { type: 'assistant_output_started', itemId: identity }
      : { type: 'assistant_output_started' });
  };

  return Object.freeze({
    preflight: input.preflight,
    prepare: input.prepare,
    refreshAuth: input.refreshAuth,
    releasePrepared: input.releasePrepared,
    decodeControl(raw: VoiceRealtimeJsonValue): readonly VoiceRealtimeCanonicalEvent[] {
      const event = decodeOpenAiServerEvent(raw);
      if (!event) return [];
      const result: VoiceRealtimeCanonicalEvent[] = [];
      const eventId = event.event_id;
      const startsConversation = event.type === 'session.created' || event.type === 'conversation.created';
      if (!transcriptLadder.admitProviderEvent(eventId, startsConversation)) return Object.freeze(result);
      if (startsConversation) {
        outputItemByResponseId.clear();
        activeOutputResponseId = null;
        activeOutputItemId = null;
      }
      if (event.type === 'error') {
        result.push(projectOpenAiProviderError(event.error.code));
      } else if (event.type === 'conversation.item.input_audio_transcription.failed') {
        result.push(projectOpenAiProviderError(event.error.code, 'voice_transcription_failed'));
      } else if (event.type === 'response.done' && event.response.status === 'failed') {
        result.push(projectOpenAiProviderError(event.response.status_details?.error?.code));
      } else if (event.type === 'response.done' && event.response.status === 'incomplete') {
        result.push({ type: 'provider_error', code: 'voice_response_incomplete', terminal: false });
      }
      if (event.type === 'input_audio_buffer.speech_started') {
        result.push({ type: 'input_speech_started' });
      } else if (event.type === 'input_audio_buffer.speech_stopped') {
        result.push({ type: 'input_speech_stopped' });
      } else if (event.type === 'input_audio_buffer.committed') {
        result.push({ type: 'input_audio_committed', itemId: event.item_id });
      } else if (event.type === 'response.created') {
        result.push({ type: 'response_created', responseId: event.response.id });
      }
      if (event.type === 'output_audio_buffer.started') {
        // WebRTC carries output audio on the remote media track. This semantic
        // edge marks assistant output for shared playback coordination. The
        // provider names the response here but only names its transcript item
        // on the later transcript event, so preserve that narrow codec-local
        // correlation and upgrade the existing barge-in owner once known.
        activeOutputResponseId = event.response_id ?? null;
        const knownItemId = event.response_id
          ? outputItemByResponseId.get(event.response_id)
          : undefined;
        activeOutputItemId = typeof knownItemId === 'string' ? knownItemId : null;
        result.push(activeOutputItemId
          ? { type: 'assistant_output_started', itemId: activeOutputItemId }
          : { type: 'assistant_output_started' });
      } else if (event.type === 'response.output_audio.delta') {
        if (input.usesPcm?.() && activeOutputItemId !== event.item_id) {
          activeOutputItemId = event.item_id;
          result.push({ type: 'assistant_output_started', itemId: event.item_id });
        }
      } else if (
        event.type === 'output_audio_buffer.stopped'
        || event.type === 'output_audio_buffer.cleared'
      ) {
        activeOutputResponseId = null;
        activeOutputItemId = null;
        result.push({ type: 'assistant_output_stopped' });
      }
      if (event.type === 'conversation.item.input_audio_transcription.delta') {
        const mapped = transcriptEvent({ itemId: event.item_id, eventId, role: 'user', incoming: event.delta ?? '', mode: 'delta' });
        if (mapped) result.push(mapped);
      } else if (event.type === 'conversation.item.input_audio_transcription.completed') {
        // A blank provider transcript is not an empty transcript: it is a final
        // that carries no text of its own. Passing it through as `null` seals
        // the text the ladder already accumulated instead of erasing the turn —
        // an empty canonical final reaches the host writer and is discarded
        // there with no row and no record.
        const mapped = transcriptEvent({ itemId: event.item_id, eventId, role: 'user', incoming: text(event.transcript), mode: 'final' });
        if (mapped) {
          if (mapped.type === 'transcript' && mapped.event.text.trim()) {
            result.push({ type: 'input_transcript_finished', itemId: event.item_id });
          }
          result.push(mapped);
        }
      } else if (event.type === 'response.output_audio_transcript.delta') {
        const mapped = transcriptEvent({ itemId: event.item_id, eventId, role: 'assistant', incoming: event.delta, mode: 'delta' });
        if (mapped) {
          publishOutputItemIdentity(event.response_id, event.item_id, result);
          result.push(mapped);
        }
      } else if (event.type === 'response.output_audio_transcript.done') {
        const mapped = transcriptEvent({ itemId: event.item_id, eventId, role: 'assistant', incoming: text(event.transcript), mode: 'final' });
        if (mapped) {
          publishOutputItemIdentity(event.response_id, event.item_id, result);
          result.push(mapped);
        }
      }
      if (
        event.type === 'response.done'
        && event.response.status === OPENAI_SUCCESSFUL_RESPONSE_STATUS
      ) {
        const response = event.response;
        const responseId = response.id;
        const calls = decodeOpenAiRealtimeResponseTools(response.output, responseId);
        if (calls.length) {
          result.push({
            type: 'tool_calls',
            responseId,
            calls: Object.freeze(calls),
          });
        }
      }
      if (event.type === 'response.done') result.push({ type: 'response_finished', responseId: event.response.id });
      return Object.freeze(result);
    },
    encodeTurnControl(action: VoiceTurnControlAction, payload?: VoiceRealtimeJsonValue): VoiceRealtimeJsonValue | null {
      if (action === 'cancel_response') return encodeOpenAiRealtimeClientEvent({ type: 'response.cancel' });
      if (action === 'truncate_playback') return encodeOpenAiRealtimeTruncate(payload);
      if (action === 'clear_input') return encodeOpenAiRealtimeClientEvent({ type: 'input_audio_buffer.clear' });
      if (action === 'commit_input') return encodeOpenAiRealtimeClientEvent({ type: 'input_audio_buffer.commit' });
      return null;
    },
    encodePostInputCommitControls: () => Object.freeze([
      encodeOpenAiRealtimeClientEvent({ type: 'response.create' }),
    ]),
  });
}

export function encodeOpenAiToolResult(result: VoiceRealtimeToolResultV1): VoiceRealtimeJsonValue {
  const parsedResult = VoiceRealtimeToolResultV1Schema.parse(result);
  return encodeOpenAiRealtimeClientEvent({
    type: 'conversation.item.create',
    item: {
      type: 'function_call_output',
      call_id: parsedResult.callId,
      output: JSON.stringify(projectVoiceRealtimeToolResultOutput(parsedResult)),
    },
  });
}
