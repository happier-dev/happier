/** OpenAI Realtime Voice protocol translation. */
import {
  createOpenAiRealtimeTurnMapper,
  createVoiceTranscriptLadderMapper,
  projectVoiceRealtimeToolResultOutput,
  VoiceRealtimeJsonValueSchema,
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
});
const OpenAiOutputAudioDeltaEventSchema = z.object({
  type: z.literal('response.output_audio.delta'),
  item_id: OpenAiIdSchema,
  delta: z.string().check(z.minLength(1)),
});
const OpenAiOutputAudioBufferStartedEventSchema = z.object({
  type: z.literal('output_audio_buffer.started'),
  response_id: z.optional(OpenAiIdSchema),
});
const OpenAiInputTranscriptionDeltaEventSchema = z.object({
  type: z.literal('conversation.item.input_audio_transcription.delta'),
  item_id: OpenAiIdSchema,
  delta: z.optional(z.string()),
});
const OpenAiInputTranscriptionCompletedEventSchema = z.object({
  type: z.literal('conversation.item.input_audio_transcription.completed'),
  item_id: OpenAiIdSchema,
  transcript: z.string(),
});
const OpenAiOutputTranscriptDeltaEventSchema = z.object({
  type: z.literal('response.output_audio_transcript.delta'),
  response_id: z.optional(OpenAiIdSchema),
  item_id: OpenAiIdSchema,
  delta: z.string(),
});
const OpenAiOutputTranscriptDoneEventSchema = z.object({
  type: z.literal('response.output_audio_transcript.done'),
  response_id: z.optional(OpenAiIdSchema),
  item_id: OpenAiIdSchema,
  transcript: z.string(),
});
const MAX_OUTPUT_ITEM_RESPONSE_IDENTITIES = 4_096;

const OpenAiServerEventSchemaByType = Object.freeze({
  'session.created': OpenAiSessionCreatedEventSchema,
  'conversation.created': OpenAiSessionCreatedEventSchema,
  'response.output_audio.delta': OpenAiOutputAudioDeltaEventSchema,
  'output_audio_buffer.started': OpenAiOutputAudioBufferStartedEventSchema,
  'conversation.item.input_audio_transcription.delta': OpenAiInputTranscriptionDeltaEventSchema,
  'conversation.item.input_audio_transcription.completed': OpenAiInputTranscriptionCompletedEventSchema,
  'response.output_audio_transcript.delta': OpenAiOutputTranscriptDeltaEventSchema,
  'response.output_audio_transcript.done': OpenAiOutputTranscriptDoneEventSchema,
});
function isOpenAiServerEventType(
  value: string,
): value is keyof typeof OpenAiServerEventSchemaByType {
  return Object.hasOwn(OpenAiServerEventSchemaByType, value);
}
function decodeOpenAiMediaEvent(candidate: Record<string, unknown>, wireType: string) {
  const type = normalizeOpenAiRealtimeEventType(wireType);
  if (!isOpenAiServerEventType(type)) return null;
  const schema = OpenAiServerEventSchemaByType[type];
  const parsed = schema.safeParse(type === wireType ? candidate : { ...candidate, type });
  return parsed.success ? parsed.data : null;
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
  const clearOutputIdentity = () => {
    activeOutputResponseId = null;
    activeOutputItemId = null;
  };
  const turn = createOpenAiRealtimeTurnMapper({
    admitEvent: (eventId) => transcriptLadder.admitProviderEvent(eventId, false),
    hasSdkSocket: input.usesPcm,
    stopOutput(trigger) {
      if (trigger !== 'provider') return false;
      clearOutputIdentity();
      return true;
    },
  });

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
      const candidate = record(raw);
      const eventId = candidate?.event_id;
      if (!candidate || typeof candidate.type !== 'string' || typeof eventId !== 'string' || !eventId) return [];
      const turnEvents = turn.decodeControl(candidate, eventId);
      if (turnEvents) return Object.freeze(turnEvents);
      const event = decodeOpenAiMediaEvent(candidate, candidate.type);
      if (!event) return [];
      const result: VoiceRealtimeCanonicalEvent[] = [];
      const startsConversation = event.type === 'session.created' || event.type === 'conversation.created';
      if (!transcriptLadder.admitProviderEvent(eventId, startsConversation)) return Object.freeze(result);
      if (startsConversation) {
        outputItemByResponseId.clear();
        clearOutputIdentity();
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
      return Object.freeze(result);
    },
    encodeTurnControl(action: VoiceTurnControlAction, payload?: VoiceRealtimeJsonValue): VoiceRealtimeJsonValue | null {
      if (action === 'commit_input') return encodeOpenAiRealtimeClientEvent({ type: 'input_audio_buffer.commit' });
      return turn.encodeTurnControl(action, payload);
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
