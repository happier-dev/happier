import { SessionMessageStreamSegmentV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageMeta';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';

const StreamSegmentReadSchema = createStoredReadSchema(SessionMessageStreamSegmentV1Schema);

export type StreamSegmentKind = 'assistant' | 'thinking';

export type StreamSegmentState = 'streaming' | 'complete' | 'interrupted';

export type StreamSegmentMetaV1 = Readonly<{
  v: 1;
  segmentKind: StreamSegmentKind;
  segmentLocalId: string | null;
  segmentState: StreamSegmentState | null;
  /** Why an `interrupted` text ends where it does (`added-message`: the person added a message to the running turn). */
  interruptedReason: string | null;
  updatedAtMs: number | null;
  /** Rewrite generation; text of different generations is never spliced. */
  textGeneration: number;
}>;

export function isOlderStreamSegmentSnapshot(incomingMeta: unknown, currentMeta: unknown): boolean {
  const incomingUpdatedAt = readStreamSegmentMetaV1(incomingMeta)?.updatedAtMs;
  if (incomingUpdatedAt == null) return false;
  const currentUpdatedAt = readStreamSegmentMetaV1(currentMeta)?.updatedAtMs;
  return currentUpdatedAt != null && incomingUpdatedAt < currentUpdatedAt;
}

export function readStreamSegmentMetaV1(meta: unknown): StreamSegmentMetaV1 | null {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
  const segment = (meta as Record<string, unknown>).happierStreamSegmentV1;
  const parsed = StreamSegmentReadSchema.safeParse(segment);
  if (!parsed.success) return null;
  const { segmentKind, segmentLocalId, segmentState, interruptedReason, updatedAtMs, textGeneration } = parsed.data;
  return { v: 1, segmentKind, segmentLocalId: segmentLocalId ?? null,
    segmentState: segmentState ?? null, interruptedReason: interruptedReason ?? null, updatedAtMs: updatedAtMs ?? null, textGeneration: textGeneration ?? 0 };
}
