import { array as zArray, int as zInt, nonnegative as zNonnegative, nullable as zNullable, number as zNumber, strictObject as zStrictObject, string as zString, type infer as ZodInfer } from 'zod/mini';

import { CODEX_FORWARD_STREAM_VECTOR_CURSOR_KIND } from './cursorKinds.js';

type CodexAppServerForwardCursorV2 = Readonly<{
  v: 2;
  kind: 'codexForwardAppServer';
  updatedAtMs: number;
  previewText: string | null;
}>;

export const CodexTranscriptRowLocationSchema = zStrictObject({
  startOffsetBytes: zNumber().check(zInt(), zNonnegative()),
  endOffsetBytes: zNumber().check(zInt(), zNonnegative()),
});
export const CodexTranscriptSemanticLocationsSchema = zStrictObject({
  assistant: zNullable(CodexTranscriptRowLocationSchema),
  pending: zArray(zStrictObject({ callId: zString(), row: CodexTranscriptRowLocationSchema })),
  startedThreadIds: zArray(zString()),
  completedThreadIds: zArray(zString()),
});
export type CodexTranscriptSemanticLocations = ZodInfer<typeof CodexTranscriptSemanticLocationsSchema>;
const CodexTranscriptSemanticCursorSchema = zStrictObject({
  precedingTimestampMs: zNumber().check(zNonnegative()),
  locations: CodexTranscriptSemanticLocationsSchema,
});
export type CodexTranscriptSemanticCursor = ZodInfer<typeof CodexTranscriptSemanticCursorSchema>;

type CodexAnchoredGenerationStreamVectorForwardCursorV7 = Readonly<{
  v: 7;
  kind: typeof CODEX_FORWARD_STREAM_VECTOR_CURSOR_KIND;
  sourceGeneration: readonly string[];
  streams: readonly Readonly<{
    fileRelPath: string;
    physicalGeneration: string;
    nextOffsetBytes: number;
    subIndex: number;
    fingerprintOffsetBytes: number;
    contentFingerprint: string;
    /** Native semantic facts at nextOffsetBytes; transcript bodies stay in the rollout. */
    semanticState?: CodexTranscriptSemanticCursor;
  }>[];
}>;

export type CodexExternalForwardCursor =
  | CodexAppServerForwardCursorV2
  | CodexAnchoredGenerationStreamVectorForwardCursorV7;

export function encodeCodexExternalForwardCursor(value: CodexExternalForwardCursor): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

export function decodeCodexExternalForwardCursor(raw: string): CodexExternalForwardCursor | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const record = parsed as Record<string, unknown>;
    if (record.v === 2 && record.kind === 'codexForwardAppServer') {
      const updatedAtMs = typeof record.updatedAtMs === 'number' && Number.isFinite(record.updatedAtMs)
        ? Math.trunc(record.updatedAtMs)
        : NaN;
      const previewText = typeof record.previewText === 'string' && record.previewText.trim().length > 0
        ? record.previewText.trim()
        : null;
      if (!Number.isFinite(updatedAtMs) || updatedAtMs < 0) return null;
      return { v: 2, kind: 'codexForwardAppServer', updatedAtMs, previewText };
    }
    if (record.v === 7 && record.kind === CODEX_FORWARD_STREAM_VECTOR_CURSOR_KIND) {
      const sourceGeneration = Array.isArray(record.sourceGeneration)
        ? record.sourceGeneration.filter(
          (entry): entry is string => typeof entry === 'string' && entry.length > 0,
        )
        : [];
      if (
        !Array.isArray(record.sourceGeneration)
        || sourceGeneration.length !== record.sourceGeneration.length
      ) {
        return null;
      }
      const rawStreams = Array.isArray(record.streams) ? record.streams : [];
      const streams = rawStreams
        .map((entry) => {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
          const streamRecord = entry as Record<string, unknown>;
          const fileRelPath = typeof streamRecord.fileRelPath === 'string'
            ? streamRecord.fileRelPath.trim()
            : '';
          const physicalGeneration =
            typeof streamRecord.physicalGeneration === 'string'
              ? streamRecord.physicalGeneration.trim()
              : '';
          const nextOffsetBytes =
            typeof streamRecord.nextOffsetBytes === 'number'
              && Number.isSafeInteger(streamRecord.nextOffsetBytes)
              ? streamRecord.nextOffsetBytes
              : NaN;
          const subIndex =
            typeof streamRecord.subIndex === 'number'
              && Number.isSafeInteger(streamRecord.subIndex)
              ? streamRecord.subIndex
              : NaN;
          const fingerprintOffsetBytes =
            typeof streamRecord.fingerprintOffsetBytes === 'number'
              && Number.isSafeInteger(streamRecord.fingerprintOffsetBytes)
              ? streamRecord.fingerprintOffsetBytes
              : NaN;
          const contentFingerprint =
            typeof streamRecord.contentFingerprint === 'string'
              ? streamRecord.contentFingerprint.trim()
              : '';
          const semanticState = streamRecord.semanticState === undefined
            ? undefined : CodexTranscriptSemanticCursorSchema.safeParse(streamRecord.semanticState);
          if (semanticState && (!semanticState.success || [semanticState.data.locations.assistant,
            ...semanticState.data.locations.pending.map(pending => pending.row)].some(row => row !== null
              && (row.startOffsetBytes >= row.endOffsetBytes || row.endOffsetBytes > nextOffsetBytes)))) return null;
          if (
            !fileRelPath
            || !physicalGeneration
            || !Number.isSafeInteger(nextOffsetBytes)
            || nextOffsetBytes < 0
            || !Number.isSafeInteger(subIndex)
            || subIndex < 0
            || !Number.isSafeInteger(fingerprintOffsetBytes)
            || fingerprintOffsetBytes < nextOffsetBytes
            || (subIndex === 0 && fingerprintOffsetBytes !== nextOffsetBytes)
            || (subIndex > 0 && fingerprintOffsetBytes === nextOffsetBytes)
            || !/^[a-f0-9]{64}$/u.test(contentFingerprint)
          ) {
            return null;
          }
          return {
            fileRelPath,
            physicalGeneration,
            nextOffsetBytes,
            subIndex,
            fingerprintOffsetBytes,
            contentFingerprint,
            ...(semanticState?.success ? { semanticState: semanticState.data } : {}),
          };
        })
        .filter((entry): entry is {
          fileRelPath: string;
          physicalGeneration: string;
          nextOffsetBytes: number;
          subIndex: number;
          fingerprintOffsetBytes: number;
          contentFingerprint: string;
          semanticState?: CodexTranscriptSemanticCursor;
        } => entry !== null);
      if (
        streams.length === 0
        || streams.length !== rawStreams.length
        || new Set(streams.map((entry) => entry.fileRelPath)).size !== streams.length
      ) {
        return null;
      }
      return {
        v: 7,
        kind: CODEX_FORWARD_STREAM_VECTOR_CURSOR_KIND,
        sourceGeneration,
        streams,
      };
    }
    return null;
  } catch {
    return null;
  }
}
