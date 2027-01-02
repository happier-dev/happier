/** OpenAI Realtime Voice protocol translation. */
import {
  createOpenAiRealtimeTurnMapper,
  createVoiceTranscriptLadderMapper,
  projectVoiceRealtimeToolResultOutput,
  VoiceRealtimeJsonValueSchema,
  normalizeOpenAiRealtimeEventType,
  VoiceRealtimeToolResultV1Schema,
  type VoiceRealtimeJsonValue,
} from '@happier-dev/plugin-sdk/voice/client';
import type { VoiceMediaImagePart, VoiceRealtimeToolDelivery } from '@happier-dev/plugin-sdk/voice/client';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import {
  createVoiceRecordSchema,
  withVoiceSchemaField,
} from '@happier-dev/plugin-sdk/voice';
import { array as zArray, discriminatedUnion as zDiscriminatedUnion, json as zJson, literal as zLiteral, minLength as zMinLength, nonoptional as zNonoptional, optional as zOptional, strictObject as zStrictObject, string as zString, union as zUnion, unknown as zUnknown } from 'zod/mini';
import type {
  RealtimeVoiceProviderProtocol,
  VoiceRealtimeCanonicalEvent,
  VoiceRealtimePreflight,
  VoiceRealtimePreparation,
  VoiceTranscriptLadderObservation,
  VoiceTurnControlAction,
} from '@happier-dev/plugin-sdk/voice/client';

const OpenAiIdSchema = zString().check(zMinLength(1));
const OpenAiJsonValueSchema = zJson();
// Generated JSON Schema is metadata, not a live tool argument/result payload.
const OpenAiToolParametersSchema = createVoiceRecordSchema(OpenAiJsonValueSchema);
// Ingress contract: OpenAI server events are an upstream-owned, additively
// evolving wire. Each decoder branch therefore requires exactly the fields this
// adapter reads and ignores everything else without enumerating or cloning
// extraneous upstream properties (`usage`, `content_index`, `output_index`,
// `logprobs`). Outbound client events below stay `.strict()`: Happier authors
// those payloads, so an unexpected key there is our own bug and must fail loudly.
const MAX_OUTPUT_ITEM_RESPONSE_IDENTITIES = 4_096;

type OpenAiDecodedMediaEvent =
  | Readonly<{ type: 'session.created' | 'conversation.created' }>
  | Readonly<{ type: 'response.output_audio.delta'; item_id: string; delta: string; response_id?: string }>
  | Readonly<{ type: 'output_audio_buffer.started'; response_id?: string }>
  | Readonly<{ type: 'conversation.item.input_audio_transcription.delta'; item_id: string; delta?: string }>
  | Readonly<{ type: 'conversation.item.input_audio_transcription.completed'; item_id: string; transcript: string }>
  | Readonly<{ type: 'response.output_audio_transcript.delta'; response_id?: string; item_id: string; delta: string }>
  | Readonly<{ type: 'response.output_audio_transcript.done'; response_id?: string; item_id: string; transcript?: string }>
  | Readonly<{ type: 'response.output_text.delta' | 'response.output_text.done'; response_id?: string; item_id: string; text: string }>;

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function decodeOpenAiMediaEvent(
  candidate: Record<string, unknown>,
  wireType: string,
  mode: 'hosted' | 'external',
): OpenAiDecodedMediaEvent | null {
  const type = normalizeOpenAiRealtimeEventType(wireType);
  switch (type) {
    case 'session.created':
    case 'conversation.created':
      return { type };
    case 'response.output_audio.delta': {
      const itemId = candidate.item_id;
      const delta = candidate.delta;
      if (!nonEmptyString(itemId) || !nonEmptyString(delta)) return null;
      return { type, item_id: itemId, delta, ...(nonEmptyString(candidate.response_id) ? { response_id: candidate.response_id } : {}) };
    }
    case 'output_audio_buffer.started': {
      const responseId = candidate.response_id;
      if (responseId !== undefined && !nonEmptyString(responseId)) return null;
      return responseId === undefined ? { type } : { type, response_id: responseId };
    }
    case 'conversation.item.input_audio_transcription.delta': {
      const itemId = candidate.item_id;
      const delta = candidate.delta;
      if (!nonEmptyString(itemId) || (delta !== undefined && typeof delta !== 'string')) return null;
      return delta === undefined ? { type, item_id: itemId } : { type, item_id: itemId, delta };
    }
    case 'conversation.item.input_audio_transcription.completed': {
      const itemId = candidate.item_id;
      const transcript = candidate.transcript;
      if (!nonEmptyString(itemId) || typeof transcript !== 'string') return null;
      return { type, item_id: itemId, transcript };
    }
    case 'response.output_text.delta':
    case 'response.output_text.done': {
      const itemId = candidate.item_id;
      const value = type === 'response.output_text.delta' ? candidate.delta : candidate.text;
      if (!nonEmptyString(itemId) || typeof value !== 'string') return null;
      const responseId = candidate.response_id;
      return { type, item_id: itemId, text: value, ...(nonEmptyString(responseId) ? { response_id: responseId } : {}) };
    }
    case 'response.output_audio_transcript.delta': {
      const itemId = candidate.item_id;
      const delta = candidate.delta;
      const responseId = candidate.response_id;
      if (!nonEmptyString(itemId) || typeof delta !== 'string' || (responseId !== undefined && !nonEmptyString(responseId))) return null;
      return responseId === undefined ? { type, item_id: itemId, delta } : { type, response_id: responseId, item_id: itemId, delta };
    }
    case 'response.output_audio_transcript.done': {
      const itemId = candidate.item_id;
      const transcript = candidate.transcript;
      const responseId = candidate.response_id;
      if (!nonEmptyString(itemId) || (responseId !== undefined && !nonEmptyString(responseId))) return null;
      if (typeof transcript !== 'string' && (mode !== 'hosted' || transcript !== undefined)) return null;
      return {
        type,
        item_id: itemId,
        ...(responseId === undefined ? {} : { response_id: responseId }),
        ...(transcript === undefined ? {} : { transcript }),
      };
    }
    default:
      return null;
  }
}

const OpenAiFunctionToolBaseSchema = zStrictObject({
  type: zLiteral('function'),
  name: zString().check(zMinLength(1)),
  description: zString().check(zMinLength(1)),
  parameters: zNonoptional(zUnknown()),
});
const OpenAiFunctionToolSchema = withVoiceSchemaField(
  OpenAiFunctionToolBaseSchema,
  'parameters',
  OpenAiToolParametersSchema,
);
const OpenAiSessionBaseSchema = zStrictObject({
  type: zLiteral('realtime'),
  tools: zArray(zUnknown()),
  tool_choice: zLiteral('auto'),
});
const OpenAiSessionSchema = withVoiceSchemaField(
  OpenAiSessionBaseSchema,
  'tools',
  zArray(OpenAiFunctionToolSchema),
);
const OpenAiSessionUpdateBaseSchema = zStrictObject({
  type: zLiteral('session.update'),
  event_id: zOptional(OpenAiIdSchema),
  session: zNonoptional(zUnknown()),
});
const OpenAiInputTextContentSchema = zStrictObject({
  type: zLiteral('input_text'),
  text: zString().check(zMinLength(1)),
});
const OpenAiInputImageContentSchema = zStrictObject({
  type: zLiteral('input_image'),
  image_url: zString().check(zMinLength(1)),
});
const OpenAiFunctionCallOutputItemSchema = zStrictObject({
  type: zLiteral('function_call_output'),
  call_id: OpenAiIdSchema,
  output: zString(),
  image: zOptional(OpenAiInputImageContentSchema),
});

export function encodeOpenAiInputImage(image: VoiceMediaImagePart) {
  if (image.bytes.length === 0 || !/^image\/(?:png|jpeg|webp)$/.test(image.mimeType)) return null;
  return { type: 'input_image' as const, image_url: `data:${image.mimeType};base64,${encodeBase64(image.bytes)}` };
}
// Assistant message items carry text as output_text; the client cannot create assistant audio.
const OpenAiOutputTextContentSchema = zStrictObject({
  type: zLiteral('output_text'),
  text: zString().check(zMinLength(1)),
});
const OpenAiUserMessageItemShape = {
  type: zLiteral('message'),
  role: zLiteral('user'),
  content: zArray(zUnion([OpenAiInputTextContentSchema, OpenAiInputImageContentSchema])).check(zMinLength(1)),
};
const OpenAiSystemMessageItemShape = {
  type: zLiteral('message'),
  role: zLiteral('system'),
  content: zArray(OpenAiInputTextContentSchema).check(zMinLength(1)),
};
const OpenAiMessageItemSchema = zDiscriminatedUnion('role', [
  zStrictObject(OpenAiSystemMessageItemShape),
  zStrictObject(OpenAiUserMessageItemShape),
  zStrictObject({
    type: zLiteral('message'),
    role: zLiteral('assistant'),
    content: zArray(OpenAiOutputTextContentSchema).check(zMinLength(1)),
  }),
]);
const OpenAiConversationItemCreateEventShape = {
  type: zLiteral('conversation.item.create'),
  event_id: zOptional(OpenAiIdSchema),
  previous_item_id: zOptional(OpenAiIdSchema),
};
const OpenAiConversationItemCreateEventSchema = zStrictObject({
  ...OpenAiConversationItemCreateEventShape,
  item: zUnion([
    OpenAiFunctionCallOutputItemSchema,
    OpenAiMessageItemSchema,
    zStrictObject({
      ...OpenAiUserMessageItemShape,
      content: zArray(OpenAiInputTextContentSchema).check(zMinLength(1)),
      status: zLiteral('completed'),
      id: zOptional(OpenAiIdSchema),
    }),
  ]),
});
const HostedVoiceVisualControlSchema = zUnion([
  zStrictObject({ type: zLiteral('conversation.image.clear') }),
  zStrictObject({
    ...OpenAiConversationItemCreateEventShape,
    item: zDiscriminatedUnion('role', [
      zStrictObject({ ...OpenAiUserMessageItemShape, happier_continuation: zLiteral(true) }),
      zStrictObject({ ...OpenAiSystemMessageItemShape, happier_continuation: zLiteral(true) }),
    ]),
  }),
]);
const OpenAiResponseCancelEventSchema = zStrictObject({
  type: zLiteral('response.cancel'),
  event_id: zOptional(OpenAiIdSchema),
  response_id: zOptional(OpenAiIdSchema),
});
const OpenAiInputAudioBufferClearEventSchema = zStrictObject({
  type: zLiteral('input_audio_buffer.clear'),
  event_id: zOptional(OpenAiIdSchema),
});
const OpenAiInputAudioBufferCommitEventSchema = zStrictObject({
  type: zLiteral('input_audio_buffer.commit'),
  event_id: zOptional(OpenAiIdSchema),
});
const OpenAiOutputAudioBufferClearEventSchema = zStrictObject({
  type: zLiteral('output_audio_buffer.clear'),
  event_id: zOptional(OpenAiIdSchema),
});
const OpenAiResponseCreateEventBaseSchema = zStrictObject({
  type: zLiteral('response.create'),
  event_id: zOptional(OpenAiIdSchema),
  response: zOptional(zUnknown()),
});
const OpenAiClientEventBaseSchema = zDiscriminatedUnion('type', [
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
  zOptional(VoiceRealtimeJsonValueSchema),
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
  return OpenAiJsonValueSchema.parse(OpenAiClientEventSchema.parse(value));
}

export function encodeHostedVoiceVisualControl(value: unknown): VoiceRealtimeJsonValue {
  return OpenAiJsonValueSchema.parse(HostedVoiceVisualControlSchema.parse(value));
}

/**
 * Each connection sends one session.update. OpenAI passes a client event_id back in
 * `error.event_id` when that event is rejected, which is how a rejected session
 * configuration is told apart from every other provider error.
 */
const OPENAI_SESSION_UPDATE_EVENT_ID = 'happier_session_update';

export function createOpenAiToolSessionUpdate(
  clientTools: readonly OpenAiRealtimeClientToolDefinition[],
): VoiceRealtimeJsonValue {
  return encodeOpenAiRealtimeClientEvent({
    type: 'session.update',
    event_id: OPENAI_SESSION_UPDATE_EVENT_ID,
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

/** Turn detection off for one held turn, then back to the session's own hands-free setting. */
export function createOpenAiHeldInputControls(sessionSettings: Readonly<Record<string, unknown>>) {
  const turnDetection = record(record(sessionSettings.audio)?.input)?.turn_detection;
  if (!turnDetection) return undefined;
  const update = (turn_detection: unknown) => Object.freeze([OpenAiJsonValueSchema.parse({
    type: 'session.update',
    session: { type: 'realtime', audio: { input: { turn_detection } } },
  })]);
  return Object.freeze({ begin: update(null), end: update(turnDetection) });
}

export function createOpenAiPcmSessionUpdate(
  settings: Readonly<Record<string, unknown>>,
  tools: readonly OpenAiRealtimeClientToolDefinition[],
): VoiceRealtimeJsonValue {
  const toolUpdate = record(createOpenAiToolSessionUpdate(tools));
  const audio = record(settings.audio);
  const format = { type: 'audio/pcm', rate: 24_000 };
  return OpenAiJsonValueSchema.parse({
    type: 'session.update',
    event_id: OPENAI_SESSION_UPDATE_EVENT_ID,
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
  mode?: 'hosted' | 'external';
  preflight?: (
    params: Parameters<NonNullable<RealtimeVoiceProviderProtocol['preflight']>>[0],
  ) => Promise<VoiceRealtimePreflight>;
  prepare: (
    params: Parameters<RealtimeVoiceProviderProtocol['prepare']>[0],
  ) => Promise<VoiceRealtimePreparation>;
  refreshAuth?: (signal: AbortSignal) => Promise<boolean>;
  releasePrepared?: RealtimeVoiceProviderProtocol['releasePrepared'];
  usesPcm?: () => boolean;
  observeHostTextPlayback?: (event: VoiceRealtimeJsonValue) => boolean;
  /** The provider took a spoken turn into the conversation. */
  onInputCommitted?: () => void;
}>): RealtimeVoiceProviderProtocol {
  const mode = input.mode ?? 'external';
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
    stopOutput: trigger => trigger === 'provider',
  });

  const transcriptEvent = (
    observation: VoiceTranscriptLadderObservation,
  ): Extract<VoiceRealtimeCanonicalEvent, { type: 'transcript' }> | null => {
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
      ? { type: 'assistant_output_started', itemId: identity, responseId }
      : { type: 'assistant_output_started', responseId });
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
      const hostPlaybackFailed = input.observeHostTextPlayback?.(raw);
      if (candidate.type === 'input_audio_buffer.committed') input.onInputCommitted?.();
      if (candidate.type === 'error' && record(candidate.error)?.event_id === OPENAI_SESSION_UPDATE_EVENT_ID) {
        // The call has no usable configuration (for example no tools): end it with a typed cause.
        if (!transcriptLadder.admitProviderEvent(eventId, false)) return [];
        const rejected: VoiceRealtimeCanonicalEvent = { type: 'provider_error', code: 'voice_session_config_rejected', terminal: true };
        return Object.freeze([rejected]);
      }
      const turnEvents = turn.decodeControl(candidate, eventId);
      if (turnEvents) {
        // Exact playback already reported this response to the caller, which owns its fallback.
        if (hostPlaybackFailed) return Object.freeze(turnEvents.filter(event => event.type !== 'provider_error'));
        const outputEdge = turnEvents[0];
        if (outputEdge?.type === 'assistant_output_stopped'
          && (!outputEdge.responseId || !activeOutputResponseId || outputEdge.responseId === activeOutputResponseId)) {
          clearOutputIdentity();
        }
        if (candidate.type !== 'response.done' || !turnEvents.some(event => event.type === 'response_finished')
          || turnEvents.some(event => event.type === 'provider_error')) {
          return Object.freeze(turnEvents);
        }
        const response = record(candidate.response);
        if (response?.status !== 'completed' || !Array.isArray(response.output)) return Object.freeze(turnEvents);
        const finals = response.output.flatMap((value, index) => {
          const item = record(value);
          if (item?.type !== 'message' || item.role !== 'assistant' || !nonEmptyString(item.id) || !Array.isArray(item.content)) return [];
          const incoming = item.content.map(part => {
            const content = record(part);
            return content?.type === 'output_text' && typeof content.text === 'string' ? content.text : '';
          }).join('');
          if (!incoming.trim()) return [];
          const mapped = transcriptEvent({ itemId: item.id, eventId: `${eventId}:${index}`, role: 'assistant', incoming, mode: 'final' });
          return mapped ? [mapped] : [];
        });
        return Object.freeze([...finals, ...turnEvents]);
      }
      const event = decodeOpenAiMediaEvent(candidate, candidate.type, mode);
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
        result.push({
          type: 'assistant_output_started',
          ...(activeOutputItemId ? { itemId: activeOutputItemId } : {}),
          ...(activeOutputResponseId ? { responseId: activeOutputResponseId } : {}),
        });
      } else if (event.type === 'response.output_audio.delta') {
        if (input.usesPcm?.() && activeOutputItemId !== event.item_id) {
          activeOutputResponseId = event.response_id ?? null;
          activeOutputItemId = event.item_id;
          result.push({ type: 'assistant_output_started', itemId: event.item_id,
            ...(event.response_id ? { responseId: event.response_id } : {}) });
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
      } else if (event.type === 'response.output_text.delta' || event.type === 'response.output_text.done') {
        const mode = event.type === 'response.output_text.delta' ? 'delta' : 'final';
        const mapped = transcriptEvent({ itemId: event.item_id, eventId, role: 'assistant',
          incoming: mode === 'delta' ? event.text : text(event.text), mode });
        if (mapped) {
          result.push(event.response_id && mapped.event.text.length > 0 ? { ...mapped, responseId: event.response_id } : mapped);
        }
      } else if (event.type === 'response.output_audio_transcript.delta') {
        const mapped = transcriptEvent({ itemId: event.item_id, eventId, role: 'assistant', incoming: event.delta, mode: 'delta' });
        if (mapped) {
          publishOutputItemIdentity(event.response_id, event.item_id, result);
          result.push(mapped);
        }
      } else if (event.type === 'response.output_audio_transcript.done') {
        // Hosted sends an explicit empty correction when no synthesized words survived.
        const incoming = mode === 'hosted' && event.transcript === '' ? '' : text(event.transcript);
        const mapped = transcriptEvent({ itemId: event.item_id, eventId, role: 'assistant', incoming, mode: 'final' });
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

export function encodeOpenAiToolResult({ image, ...result }: VoiceRealtimeToolDelivery, allowImage = false): VoiceRealtimeJsonValue {
  const parsedResult = VoiceRealtimeToolResultV1Schema.parse(result);
  const picture = allowImage && image && parsedResult.status === 'success' ? encodeOpenAiInputImage(image) : null;
  return encodeOpenAiRealtimeClientEvent({
    type: 'conversation.item.create',
    item: {
      type: 'function_call_output',
      call_id: parsedResult.callId,
      output: JSON.stringify(projectVoiceRealtimeToolResultOutput(parsedResult)),
      ...(picture ? { image: picture } : {}),
    },
  });
}
