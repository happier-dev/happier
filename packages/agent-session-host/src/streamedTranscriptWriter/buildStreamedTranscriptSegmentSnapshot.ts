import type { ACPMessageData } from '../sessionMessageTypes.js';
import type { StreamedTranscriptSegmentRuntime, StreamedTranscriptSegmentState } from './segmentRuntime.js';

export function hasVisibleTranscriptText(text: string): boolean {
  return /\S/.test(text);
}

export function buildStreamedTranscriptSegmentSnapshotBody(segment: StreamedTranscriptSegmentRuntime): ACPMessageData {
  return segment.kind === 'assistant'
    ? {
        type: 'message',
        message: segment.accumulatedText,
        ...(segment.sidechainId ? { sidechainId: segment.sidechainId } : {}),
      }
    : {
        type: 'thinking',
        text: segment.accumulatedText,
        ...(segment.sidechainId ? { sidechainId: segment.sidechainId } : {}),
      };
}

/**
 * Same ACP body shape as the full snapshot, but carrying ONLY the appended delta text. Receivers
 * reconstruct the accumulated text from per-segment assembly state.
 */
export function buildStreamedTranscriptSegmentDeltaBody(
  segment: StreamedTranscriptSegmentRuntime,
  deltaText: string,
): ACPMessageData {
  return segment.kind === 'assistant'
    ? {
        type: 'message',
        message: deltaText,
        ...(segment.sidechainId ? { sidechainId: segment.sidechainId } : {}),
      }
    : {
        type: 'thinking',
        text: deltaText,
        ...(segment.sidechainId ? { sidechainId: segment.sidechainId } : {}),
      };
}

export function buildStreamedTranscriptSegmentSnapshotMeta(params: {
  segment: StreamedTranscriptSegmentRuntime;
  state: StreamedTranscriptSegmentState;
  interruptedReason?: string;
  nowMs: number;
}): Record<string, unknown> {
  const { segment, state, interruptedReason, nowMs } = params;

  return {
    ...segment.meta,
    happierStreamSegmentV1: {
      v: 1,
      segmentKind: segment.kind,
      segmentLocalId: segment.segmentLocalId,
      segmentState: state,
      startedAtMs: segment.startedAtMs,
      updatedAtMs: nowMs,
      ...(segment.textGeneration > 0 ? { textGeneration: segment.textGeneration } : {}),
      ...(segment.sourceMessageId ? { sourceMessageId: segment.sourceMessageId } : {}),
      ...(state === 'interrupted' && typeof interruptedReason === 'string' && interruptedReason
        ? { interruptedReason }
        : {}),
    },
  };
}
