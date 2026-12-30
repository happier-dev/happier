import { SessionMessageStreamSegmentV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageMeta';
import type { StreamedTranscriptCheckpoint } from './streamedTranscriptWriter/types.js';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';

const StoredStreamSegmentV1Schema = createStoredReadSchema(SessionMessageStreamSegmentV1Schema);

export function readStoredStreamedTranscriptSegment(meta: unknown) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
  const parsed = StoredStreamSegmentV1Schema.safeParse(Reflect.get(meta, 'happierStreamSegmentV1'));
  return parsed.success ? parsed.data : null;
}

type StoredStreamedTranscriptRow = Readonly<{
  localId?: string | null;
  sidechainId?: string | null;
  sourceCreatedAt?: number;
}>;

/** Read the writer's text and lifecycle from a mode-decoded row. */
export function readStoredStreamedTranscriptRow(payload: unknown, row: StoredStreamedTranscriptRow) {
  if (row.sidechainId || !row.localId || row.sourceCreatedAt === undefined || !payload || typeof payload !== 'object') return;
  const meta: unknown = Reflect.get(payload, 'meta');
  const segment = readStoredStreamedTranscriptSegment(meta);
  if (!segment || segment.segmentLocalId !== row.localId) return;
  const content: unknown = Reflect.get(payload, 'content');
  if (Reflect.get(payload, 'role') !== 'agent' || !content || typeof content !== 'object' || Reflect.get(content, 'type') !== 'acp') return;
  const data: unknown = Reflect.get(content, 'data');
  if (!data || typeof data !== 'object') return;
  const kind = segment.segmentKind;
  const bodyType = Reflect.get(data, 'type');
  const text: unknown = kind === 'assistant' && bodyType === 'message' ? Reflect.get(data, 'message')
    : kind === 'thinking' && bodyType === 'thinking' ? Reflect.get(data, 'text') : undefined;
  if (typeof text !== 'string') return;
  return { kind, localId: row.localId, startedAtMs: row.sourceCreatedAt, text, textGeneration: segment.textGeneration ?? 0,
    segmentState: segment.segmentState };
}

/** Read an acknowledged, still-open writer checkpoint from a mode-decoded row. */
export function readStreamedTranscriptCheckpoint(payload: unknown, row: StoredStreamedTranscriptRow):
    (StreamedTranscriptCheckpoint & Readonly<{ kind: 'assistant' | 'thinking' }>) | undefined {
  const stored = readStoredStreamedTranscriptRow(payload, row);
  if (!stored) return;
  const { segmentState, ...checkpoint } = stored;
  if (segmentState === 'streaming') return checkpoint;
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
