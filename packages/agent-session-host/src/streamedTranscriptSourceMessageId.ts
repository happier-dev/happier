import { SessionMessageStreamSegmentV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageMeta';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';

const StoredStreamSegmentV1Schema = createStoredReadSchema(SessionMessageStreamSegmentV1Schema);

export function readStoredStreamedTranscriptSegment(meta: unknown) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
  const parsed = StoredStreamSegmentV1Schema.safeParse(Reflect.get(meta, 'happierStreamSegmentV1'));
  return parsed.success ? parsed.data : null;
}

/** This answer was cut off and has no native message id: its host died, or the Agent named it neither then nor after a Stop. */
export function isCutOffStreamedTranscriptRow(meta: unknown): boolean {
  const segment = readStoredStreamedTranscriptSegment(meta);
  return segment !== null && !segment.sourceMessageId
    && (segment.segmentState === 'streaming' || segment.segmentState === 'interrupted');
}

/** The native fact can arrive after this host-owned row has checkpointed. */
export function readStreamedTranscriptSourceMessageId(localId: unknown, meta: unknown): string | null {
  if (typeof localId !== 'string' || localId.trim().length === 0) return null;
  const segment = readStoredStreamedTranscriptSegment(meta);
  return segment?.segmentLocalId === localId
    && (segment.segmentState === 'complete' || segment.segmentState === 'interrupted')
    ? segment.sourceMessageId ?? null
    : null;
}
