import { extractStdStreams } from '@/components/tools/normalization/parse/stdStreams';
import { readAcpToolCallSnapshotRevision } from './toolCallSnapshotRevision';

type StreamingToolResultChunk = { stdoutChunk?: string; stderrChunk?: string; snapshotRevision: number | null };

export function coerceStreamingToolResultChunk(
  value: unknown
): StreamingToolResultChunk | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  const streamFlag = obj._stream === true;
  const stdoutChunk = typeof obj.stdoutChunk === 'string' ? obj.stdoutChunk : undefined;
  const stderrChunk = typeof obj.stderrChunk === 'string' ? obj.stderrChunk : undefined;
  if (!streamFlag && !stdoutChunk && !stderrChunk) return null;
  if (!stdoutChunk && !stderrChunk) return null;
  const snapshotRevision = streamFlag && obj._streamSnapshot === true ? readAcpToolCallSnapshotRevision(obj) : null;
  return { stdoutChunk, stderrChunk, snapshotRevision };
}

export function mergeStreamingChunkIntoResult(
  existing: unknown,
  chunk: StreamingToolResultChunk
): Record<string, unknown> {
  const base: Record<string, unknown> =
    existing && typeof existing === 'object' && !Array.isArray(existing)
      ? { ...(existing as Record<string, unknown>) }
      : {};
  if (typeof chunk.stdoutChunk === 'string') {
    const prev = chunk.snapshotRevision === null && typeof base.stdout === 'string' ? base.stdout : '';
    base.stdout = prev + chunk.stdoutChunk;
  }
  if (typeof chunk.stderrChunk === 'string') {
    const prev = chunk.snapshotRevision === null && typeof base.stderr === 'string' ? base.stderr : '';
    base.stderr = prev + chunk.stderrChunk;
  }
  return base;
}

export function mergeExistingStdStreamsIntoFinalResultIfMissing(
  existing: unknown,
  next: unknown
): unknown {
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) return next;
  if (!next || typeof next !== 'object' || Array.isArray(next)) return next;

  const prev = existing as Record<string, unknown>;
  const out = { ...(next as Record<string, unknown>) };

  // Structured final text is also authoritative, even without a top-level stdout key.
  if (typeof prev.stdout === 'string' && typeof out.stdout !== 'string' && !extractStdStreams(out)?.stdout) {
    out.stdout = prev.stdout;
  }
  if (typeof out.stderr !== 'string' && typeof prev.stderr === 'string') out.stderr = prev.stderr;
  return out;
}

