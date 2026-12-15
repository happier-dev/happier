import type { ACPMessageData } from '../sessionMessageTypes';
import type { StreamedTranscriptSegmentRuntime, StreamedTranscriptSegmentState } from './segmentRuntime';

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
    happierStreamSegmentV1: {
      v: 1,
      segmentKind: segment.kind,
      segmentLocalId: segment.segmentLocalId,
      segmentState: state,
      startedAtMs: segment.startedAtMs,
      updatedAtMs: nowMs,
      ...(state === 'interrupted' && typeof interruptedReason === 'string' && interruptedReason
        ? { interruptedReason }
        : {}),
    },
    ...segment.additionalMeta,
  };
}

/** Whether snapshot meta built above marks its segment as still streaming, so later snapshots of it follow. */
export function isStreamingSegmentSnapshotMeta(meta: Record<string, unknown> | undefined): boolean {
  const segment = meta?.happierStreamSegmentV1;
  return typeof segment === 'object' && segment !== null
    && (segment as { segmentState?: unknown }).segmentState === ('streaming' satisfies StreamedTranscriptSegmentState);
}
