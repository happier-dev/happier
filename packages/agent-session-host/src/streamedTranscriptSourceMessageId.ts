import { SessionMessageStreamSegmentV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageMeta';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';

const StoredStreamSegmentV1Schema = createStoredReadSchema(SessionMessageStreamSegmentV1Schema);

/** This answer was cut off: its host died or stopped it, so it never got a native message id and never will. */
export function isCutOffStreamedTranscriptRow(meta: unknown): boolean {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return false;
  const parsed = StoredStreamSegmentV1Schema.safeParse(Reflect.get(meta, 'happierStreamSegmentV1'));
  return parsed.success && (parsed.data.segmentState === 'streaming' || parsed.data.segmentState === 'interrupted');
}

/** The native fact can arrive after this host-owned row has checkpointed. */
export function readStreamedTranscriptSourceMessageId(localId: unknown, meta: unknown): string | null {
  if (typeof localId !== 'string' || localId.trim().length === 0) return null;
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
  const parsed = StoredStreamSegmentV1Schema.safeParse(Reflect.get(meta, 'happierStreamSegmentV1'));
  return parsed.success && parsed.data.segmentLocalId === localId && parsed.data.segmentState === 'complete'
    ? parsed.data.sourceMessageId ?? null
    : null;
}
