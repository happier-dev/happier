import type { AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { resolveTranscriptBodySemanticEvent } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import { AgentSessionRuntimeEventSchema } from '@happier-dev/protocol/runtime/agentSessionV1';
import type { AgentSessionRuntimeEvent } from '@happier-dev/protocol/runtime';
import { readTranscriptPeerSenderV1 } from '@happier-dev/protocol/sessions/messages/transcriptPeerSenderV1';
import type { ExternalSessionsSource } from '@happier-dev/protocol/sessions/external/sourceCatalog';

import type { CommittedTranscriptAdmission } from '@/api/session/transcriptPort';

import type { HostExternalTranscriptFollowEvent, HostExternalTranscriptItem } from './privateContract';

export type ExternalSessionTerminalRuntimeEventProjectionResult =
  | Readonly<{ projected: true }>
  | Readonly<{ projected: false; reason: string }>;

export type ExternalSessionTerminalFollowProjectionAdmission = CommittedTranscriptAdmission & Readonly<{
  /** The source binding’s lifetime extends beyond any individual admission deadline. */
  sourceLifetime?: AbortSignal;
  /** The follow owner captured fresh catch-up before its source admission settled. */
  replay?: true;
  /** A bound runtime already supplies the live tools and their turn identities. */
  runtimeOwnsLiveToolEvents?: true;
}>;

export type RuntimeTranscriptSource = Readonly<{
  sourceReplayLocalId?: string;
  historicalSource?: true;
}>;

export type ExternalSessionTerminalFollowProjector = (
  event: HostExternalTranscriptFollowEvent,
  admission?: ExternalSessionTerminalFollowProjectionAdmission,
) => Promise<void>;

type JsonRecord = Readonly<Record<string, unknown>>;

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonRecord
    : null;
}

function parseRuntimeTranscriptEvent(value: unknown): AgentSessionRuntimeEvent {
  const parsed = AgentSessionRuntimeEventSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error('external_session_terminal_transcript_item_invalid');
  }
  return parsed.data;
}

function toRuntimeTranscriptEvent(params: Readonly<{
  sessionId: string;
  item: HostExternalTranscriptItem;
  phase?: 'initial_replay';
  runtimeOwnsLiveToolEvents?: true;
  sequence: number;
}>): AgentSessionRuntimeEvent | null {
  if (
    params.item.timestampMs !== undefined
    && (!Number.isSafeInteger(params.item.timestampMs) || params.item.timestampMs < 0)
  ) {
    throw new Error('external_session_terminal_transcript_item_invalid');
  }
  // A runtime event always has a host emission time; an absent native creation
  // time must not prevent terminal-follow publication or become a source fact.
  const emittedAtMs = params.item.timestampMs ?? Date.now();
  // The top-level Protocol sidechain carrier wins; a sidechain id nested in
  // the provider's semantic body remains the fallback so pre-existing
  // producers keep projecting their subagent identity. The transport schema
  // tolerates the retained `null` spelling, which stays absent here.
  const itemSidechainId = params.item.sidechainId ?? undefined;
  const raw = asRecord(params.item.data);
  const content = asRecord(raw?.content);
  if (params.item.kind === 'user') {
    if (!raw || raw.role !== 'user' || content?.type !== 'text' || typeof content.text !== 'string') {
      throw new Error('external_session_terminal_transcript_item_invalid');
    }
    if (params.item.userProjection === 'host_prompt_echo') {
      return null;
    }
    if (
      params.item.userProjection === undefined
      || (
        params.item.userProjection === 'source_fact'
        && params.phase !== 'initial_replay'
      )
    ) {
      throw new Error('external_session_terminal_transcript_item_invalid');
    }
    if (
      params.item.userProjection !== 'source_fact'
      && params.item.userProjection !== 'terminal_origin'
    ) {
      throw new Error('external_session_terminal_transcript_item_invalid');
    }
    if (!params.item.localId || params.item.localId.trim().length === 0) {
      throw new Error('external_session_terminal_transcript_item_invalid');
    }
    const nativeContent = asRecord(raw.meta)?.nativeContent;
    return parseRuntimeTranscriptEvent({
      kind: 'transcript-message-committed',
      sequence: params.sequence,
      sessionId: params.sessionId,
      emittedAtMs,
      messageId: params.item.localId,
      role: 'user',
      text: content.text,
      ...(nativeContent !== undefined ? { nativeContent } : {}),
      ...(itemSidechainId !== undefined
        ? { sidechainId: itemSidechainId }
        : {}),
    });
  }
  if (!raw || raw.role !== 'agent' || !content) {
    throw new Error('external_session_terminal_transcript_item_invalid');
  }
  const semanticEvent = resolveTranscriptBodySemanticEvent({
    protocol: 'acp',
    body: content,
  });
  if (!semanticEvent) {
    throw new Error('external_session_terminal_transcript_item_invalid');
  }
  const bodyRole = semanticEvent.role;
  if (params.item.kind === 'agent' && bodyRole !== 'agent') {
    throw new Error('external_session_terminal_transcript_item_invalid');
  }
  if (params.item.kind !== 'agent' && bodyRole !== 'event') {
    throw new Error('external_session_terminal_transcript_item_invalid');
  }
  const body = asRecord(semanticEvent.body);
  if (!body) {
    throw new Error('external_session_terminal_transcript_item_invalid');
  }
  const effectiveSidechainId = itemSidechainId
    ?? (Object.hasOwn(body, 'sidechainId') ? body.sidechainId : undefined);
  if (body.type === 'tool-call') {
    if (params.runtimeOwnsLiveToolEvents) return null;
    return parseRuntimeTranscriptEvent({
      kind: 'tool-call',
      sequence: params.sequence,
      sessionId: params.sessionId,
      emittedAtMs,
      turnId: body.callId,
      toolCallId: body.callId,
      toolName: body.name,
      input: body.input,
      ...(effectiveSidechainId !== undefined
        ? { sidechainId: effectiveSidechainId }
        : {}),
    });
  }
  if (body.type === 'tool-result' || body.type === 'tool-call-result') {
    if (params.runtimeOwnsLiveToolEvents) return null;
    return parseRuntimeTranscriptEvent({
      kind: 'tool-result',
      sequence: params.sequence,
      sessionId: params.sessionId,
      emittedAtMs,
      turnId: body.callId,
      toolCallId: body.callId,
      output: body.output,
      ...(Object.hasOwn(body, 'isError') ? { isError: body.isError } : {}),
      ...(effectiveSidechainId !== undefined
        ? { sidechainId: effectiveSidechainId }
        : {}),
    });
  }
  const text = (body.type === 'message' || body.type === 'reasoning')
    && typeof body.message === 'string'
    ? body.message
    : body.type === 'thinking' && typeof body.text === 'string'
      ? body.text
      : null;
  if (text === null) {
    throw new Error('external_session_terminal_transcript_item_invalid');
  }
  const peer = body.type === 'message' ? readTranscriptPeerSenderV1(body.peer) : null;
  return parseRuntimeTranscriptEvent({
    kind: 'transcript-message-committed',
    sequence: params.sequence,
    sessionId: params.sessionId,
    emittedAtMs,
    messageId: params.item.localId ?? params.item.id,
    role: body.type === 'message' ? 'assistant' : 'reasoning',
    text,
    ...(body.type === 'message' && body.phase === 'commentary' ? { phase: body.phase } : {}),
    ...(peer ? { peer } : {}),
    ...(body.type === 'message' && typeof body.streamMessageId === 'string'
      ? { streamMessageId: body.streamMessageId } : {}),
    ...(effectiveSidechainId !== undefined
      ? { sidechainId: effectiveSidechainId }
      : {}),
  });
}

export function createExternalSessionTerminalFollowProjector(params: Readonly<{
  sessionId: string;
  agentId: string;
  observeSourceTranscript?: AgentSessionRuntime['observeSourceTranscript'];
  /**
   * When the person took a conversation over without copying it, or forked it natively (the parent Session shows
   * the older rows), what was said before this time stays with the Agent. Null when the Session keeps its whole conversation.
   */
  historyKeptByAgentBeforeMs?(): number | null;
  materializeTranscriptMedia?(request: Readonly<{
    source: ExternalSessionsSource;
    remoteSessionId: string;
    itemId: string;
    sourceMessageId: string;
    toolCallId: string;
    cursor: string;
    signal?: AbortSignal;
    deadlineAtMs?: number;
  }>): Promise<void>;
  projectRuntimeEvent(
    event: AgentSessionRuntimeEvent,
    admission?: ExternalSessionTerminalFollowProjectionAdmission,
    source?: RuntimeTranscriptSource,
  ): Promise<ExternalSessionTerminalRuntimeEventProjectionResult>;
}>): ExternalSessionTerminalFollowProjector {
  let sequence = 0;
  return async (event, admission) => {
    if (event.kind !== 'data') return;
    const keptByAgentBeforeMs = params.historyKeptByAgentBeforeMs?.() ?? null;
    const staysWithAgent = (atMs: number | undefined) => keptByAgentBeforeMs !== null && (atMs ?? 0) < keptByAgentBeforeMs;
    const project = async (
      runtimeEvent: AgentSessionRuntimeEvent,
      source?: RuntimeTranscriptSource,
      custody: CommittedTranscriptAdmission | undefined = admission,
    ) => {
      sequence = runtimeEvent.sequence;
      const historical = source?.historicalSource === true;
      const result = await params.projectRuntimeEvent(runtimeEvent, custody ? {
        ...custody,
        requireDelivery: !historical,
        ...(historical ? { reconcileNativeReplay: true } : {}),
      } : undefined, source);
      if (!result.projected) {
        throw new Error('external_session_terminal_transcript_projection_rejected');
      }
    };
    for (const item of event.items) {
      if (item.kind === 'source_observation') {
        if (!event.providerSessionId || !params.observeSourceTranscript) {
          throw new Error('external_session_terminal_source_observation_unavailable');
        }
        if (admission?.signal.aborted) throw admission.signal.reason;
        let observing = true;
        try {
          await params.observeSourceTranscript({
            providerSessionId: event.providerSessionId,
            sourceId: item.id,
            row: item.data,
            ...(event.phase ? { phase: event.phase } : {}),
            publishHistorical: async (historicalEvent) => {
              if (staysWithAgent(historicalEvent.emittedAtMs)) return;
              const sourceLifetime = admission?.sourceLifetime;
              if (!observing && !sourceLifetime) throw new Error('external_session_terminal_source_binding_unavailable');
              const custody = observing ? admission : sourceLifetime && { signal: sourceLifetime };
              custody?.signal.throwIfAborted();
              // The provider observes terminal input here so it can exclude App prompt echoes.
              // Its current question must enter the same ordered lane as the answer.
              const currentQuestion = observing && event.phase !== 'initial_replay'
                && historicalEvent.kind === 'transcript-message-committed' && historicalEvent.role === 'user';
              await project(parseRuntimeTranscriptEvent({
                ...historicalEvent,
                sessionId: params.sessionId,
                sequence: sequence + 1,
              }), currentQuestion ? undefined : { historicalSource: true }, custody);
            },
          });
        } finally {
          observing = false;
        }
        continue;
      }
      const historical = event.phase === 'initial_replay';
      if (historical && staysWithAgent(item.timestampMs)) continue;
      const runtimeEvent = toRuntimeTranscriptEvent({
        sessionId: params.sessionId,
        item,
        sequence: sequence + 1,
        runtimeOwnsLiveToolEvents: admission?.runtimeOwnsLiveToolEvents,
        ...(event.phase ? { phase: event.phase } : {}),
      });
      if (!runtimeEvent) continue;
      await project(runtimeEvent, historical || admission?.replay ? {
        sourceReplayLocalId: item.localId ?? item.id,
        ...(historical ? { historicalSource: true } : {}),
      } : undefined);
      if (item.toolResultMedia) {
        if (!event.providerSessionId || !event.source || !params.materializeTranscriptMedia) {
          throw new Error('external_session_transcript_media_unavailable');
        }
        admission?.signal.throwIfAborted();
        await params.materializeTranscriptMedia({
          source: event.source, remoteSessionId: event.providerSessionId,
          itemId: item.id, ...item.toolResultMedia, cursor: event.nextCursor,
          ...(admission ? { signal: admission.signal, deadlineAtMs: admission.deadlineAtMs } : {}),
        });
      }
    }
  };
}
