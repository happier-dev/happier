import { asRecord, normalizeString, readNonBlankOpaqueIdentifier } from './openCodeParsing.js';
import { projectOpenCodeV2Form, type OpenCodeV2FormProjection } from './openCodeV2Forms.js';
import { normalizeOpenCodeV2PermissionRequest } from './openCodeV2Wire.js';

/**
 * Adapts the released OpenCode V2 (v2.0.15) event vocabulary onto the internal event shape the
 * runtime already consumes. Upstream definitions live in `packages/schema/src/session-event.ts`,
 * `permission.ts`, `form.ts` and `event.ts` at tag v2.0.15.
 *
 * The earlier V2 preview published `session.next.*`, `permission.v2.asked` and
 * `question.v2.asked`; none of those types exist in the release. Everything is translated here so
 * the runtime keeps one provider-agnostic vocabulary and no second decision-maker appears in core.
 */
export type OpenCodeV2NormalizedEvent = Readonly<{
  type: string;
  properties: unknown;
  /** Present when the frame carried a form that the client must remember to answer it later. */
  formProjection?: OpenCodeV2FormProjection;
}>;

/** Wire envelope marker emitted once at a durable log read's replay watermark. */
export const OPEN_CODE_V2_LOG_SYNCED_EVENT_TYPE = 'log.synced';

type StreamKind = 'text' | 'reasoning';

/**
 * V2 identifies a streamed part by `(assistantMessageID, ordinal)`; the preview used a standalone
 * `textID`/`reasoningID`. Synthesizing a stable part id keeps the runtime's part bookkeeping and
 * accumulation keys working unchanged.
 */
function buildPartId(kind: StreamKind, data: Record<string, unknown>): string {
  const assistantMessageID = readNonBlankOpaqueIdentifier(data.assistantMessageID) ?? '';
  const ordinal = typeof data.ordinal === 'number' && Number.isFinite(data.ordinal) ? String(data.ordinal) : '0';
  return assistantMessageID ? `${assistantMessageID}:${kind}:${ordinal}` : '';
}

function streamEvent(kind: StreamKind, suffix: string, data: Record<string, unknown>): OpenCodeV2NormalizedEvent {
  const partId = buildPartId(kind, data);
  return {
    type: `session.next.${kind}.${suffix}`,
    properties: { ...data, ...(partId ? { [kind === 'text' ? 'textID' : 'reasoningID']: partId } : {}) },
  };
}

function deltaEvent(kind: StreamKind, data: Record<string, unknown>): OpenCodeV2NormalizedEvent {
  return {
    type: 'message.part.delta',
    properties: {
      sessionID: data.sessionID,
      messageID: data.assistantMessageID,
      partID: buildPartId(kind, data),
      delta: data.delta,
      // The producer states the part kind so a live delta never has to wait for the durable
      // `*.started` frame that carries it on the other stream.
      partType: kind,
    },
  };
}

export function normalizeOpenCodeV2Event(type: string, rawData: unknown): OpenCodeV2NormalizedEvent {
  const data = asRecord(rawData);

  if (type === 'permission.asked') {
    return { type: 'permission.asked', properties: normalizeOpenCodeV2PermissionRequest(rawData) ?? rawData };
  }

  if (type === 'form.created') {
    const projection = projectOpenCodeV2Form(data?.form);
    if (projection) {
      return { type: 'question.asked', properties: projection.request, formProjection: projection };
    }
    return { type, properties: rawData };
  }

  if (!data) return { type, properties: rawData };

  switch (type) {
    // A form is OpenCode 2's question; its end names the form as `id`.
    case 'form.replied':
    case 'form.cancelled':
      return { type: type === 'form.replied' ? 'question.replied' : 'question.rejected',
        properties: { sessionID: data.sessionID, requestID: data.id } };
    case 'session.created':
      return { type, properties: { sessionID: data.sessionID, info: { ...data, id: data.sessionID } } };
    case 'session.text.started':
      return streamEvent('text', 'started', data);
    case 'session.text.delta':
      return deltaEvent('text', data);
    case 'session.text.ended':
      return streamEvent('text', 'ended', data);
    case 'session.reasoning.started':
      return streamEvent('reasoning', 'started', data);
    case 'session.reasoning.delta':
      return deltaEvent('reasoning', data);
    case 'session.reasoning.ended':
      return streamEvent('reasoning', 'ended', data);

    // Execution lifecycle replaced the preview's single `session.next.execution.settled` frame.
    case 'session.execution.started':
      return { type: 'session.status', properties: { sessionID: data.sessionID, status: { type: 'busy' } } };
    case 'session.execution.succeeded':
    case 'session.execution.interrupted':
      return { type: 'session.idle', properties: { sessionID: data.sessionID,
        executionOutcome: type === 'session.execution.succeeded' ? 'succeeded' : 'interrupted',
        ...(data.reason === undefined ? {} : { interruptionReason: data.reason }) } };
    case 'session.execution.failed':
      return {
        type: 'session.idle',
        properties: { sessionID: data.sessionID, executionOutcome: 'failed', error: data.error ?? { message: 'OpenCode V2 execution failed' } },
      };

    // `{ attempt, at (epoch ms), error: StructuredError }` becomes the V1 retry status the native
    // retry owner (`retryFailure.ts`) already judges; V2 never retries a QuotaExceeded error.
    case 'session.retry.scheduled': {
      const error = asRecord(data.error);
      const message = normalizeString(error?.message);
      return {
        type: 'session.next.retried',
        properties: {
          sessionID: data.sessionID,
          assistantMessageID: data.assistantMessageID,
          status: {
            type: 'retry',
            ...(data.attempt === undefined ? {} : { attempt: data.attempt }),
            ...(message ? { message } : {}),
            ...(data.at === undefined ? {} : { next: data.at }),
          },
        },
      };
    }

    // The canonical compaction owner (`openCodeCompactionEvents.ts`) already understands this
    // vocabulary; a failure is an ended phase carrying an error.
    case 'session.compaction.started':
      return { type: 'session.next.compaction.started', properties: data };
    case 'session.compaction.delta':
      return { type: 'session.next.compaction.delta', properties: data };
    case 'session.compaction.ended':
      return { type: 'session.next.compaction.ended', properties: data };
    case 'session.compaction.failed':
      return { type: 'session.next.compaction.ended', properties: data };

    default:
      break;
  }

  if (type.startsWith('session.step.')) {
    return { type: `session.next.step.${type.slice('session.step.'.length)}`, properties: data };
  }
  if (type.startsWith('session.tool.')) {
    return { type: `session.next.tool.${type.slice('session.tool.'.length)}`, properties: data };
  }

  return { type, properties: rawData };
}
