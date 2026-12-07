import { isPluginError } from '@happier-dev/plugin-sdk';
import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import { open, stat, type FileHandle } from 'node:fs/promises';

import {
  readJsonlFileBackwardPage,
  readJsonlFileForwardLines,
  type JsonlSourceDiagnostic,
  type JsonlScannerFileSystem,
} from '@happier-dev/plugin-sdk/sessions/file-stores';

export type AntigravityTranscriptJsonRecord = Readonly<Record<string, unknown>>;

export type AntigravityTranscriptTailCursor = Readonly<{
  offset: number;
  seenIds: readonly string[];
  seenFingerprints?: readonly string[];
  fileIdentity?: string;
  tailFingerprint?: string;
}>;

export type AntigravityTranscriptTailResult = Readonly<{
  records: readonly AntigravityTranscriptJsonRecord[];
  cursor: AntigravityTranscriptTailCursor;
  missing?: boolean;
}>;

export type AntigravityTranscriptSourceSnapshot = Readonly<{
  sourceRevision: string;
  sizeBytes: number;
  mtimeMs: number;
}>;

export type AntigravityTranscriptRecordWithOffsets = Readonly<{
  record: AntigravityTranscriptJsonRecord;
  startOffsetBytes: number;
  endOffsetBytes: number;
}>;

type AntigravityBackwardCursorV2 = Readonly<{
  v: 2;
  kind: 'antigravityBackward';
  conversationId: string;
  sourceRevision: string;
  endOffsetBytes: number;
  tailFingerprint: string;
}>;

type AntigravityForwardCursorV1 = Readonly<{
  v: 1;
  kind: 'antigravityForward';
  conversationId: string;
  sourceRevision: string;
  offsetBytes: number;
  tailFingerprint: string;
}>;

export type AntigravityTranscriptPageLinesOutcome =
  | Readonly<{
      kind: 'page';
      records: readonly AntigravityTranscriptRecordWithOffsets[];
      correlationLookbackRecords: readonly AntigravityTranscriptRecordWithOffsets[];
      tailCorrelationLookbackRecords: readonly AntigravityTranscriptRecordWithOffsets[];
      sourceDiagnostics?: readonly JsonlSourceDiagnostic[];
      nextCursor: string | null;
      tailCursor: string;
      hasMore: boolean;
      sourceRevision: string;
    }>
  | Readonly<{ kind: 'gap_or_cursor_expired'; tailCursor: string; sourceRevision: string }>
  | Readonly<{ kind: 'source_replaced'; sourceRevision: string }>
  | Readonly<{ kind: 'source_unavailable' }>
  | Readonly<{ kind: 'read_failed'; error: string; code?: 'JSONL_RECORD_TOO_LARGE' }>;

export type AntigravityTranscriptAfterLinesOutcome =
  | Readonly<{ kind: 'already_current'; cursor: string; sourceRevision: string }>
  | Readonly<{
      kind: 'advanced';
      records: readonly AntigravityTranscriptRecordWithOffsets[];
      correlationLookbackRecords?: readonly AntigravityTranscriptRecordWithOffsets[];
      sourceDiagnostics?: readonly JsonlSourceDiagnostic[];
      nextCursor: string;
      hasMore: boolean;
      sourceRevision: string;
    }>
  | Readonly<{ kind: 'gap_or_cursor_expired'; sourceRevision?: string }>
  | Readonly<{ kind: 'source_replaced'; sourceRevision: string }>
  | Readonly<{ kind: 'source_unavailable' }>
  | Readonly<{ kind: 'read_failed'; error: string; code?: 'JSONL_RECORD_TOO_LARGE' }>;

function isRecord(value: unknown): value is AntigravityTranscriptJsonRecord {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function stableRecordId(record: AntigravityTranscriptJsonRecord): string | null {
  for (const key of ['id', 'stepId', 'step_id', 'uuid']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function stableRecordFingerprint(record: AntigravityTranscriptJsonRecord): string {
  return createHash('sha256').update(JSON.stringify(record), 'utf8').digest('base64url');
}

function readFileIdentity(stats: Readonly<{
  dev: number | bigint;
  ino: number | bigint;
}>): string {
  return `${stats.dev}:${stats.ino}`;
}

export function formatAntigravityTranscriptSourceRevision(stats: Readonly<{
  dev: number | bigint;
  ino: number | bigint;
  birthtimeMs: number;
}>): string {
  return createHash('sha256')
    .update(readFileIdentity(stats))
    .update(':')
    .update(String(stats.birthtimeMs))
    .digest('base64url');
}

const CURSOR_FINGERPRINT_BYTES = 4096;
const EMPTY_TAIL_FINGERPRINT = createHash('sha256').digest('base64url');
/**
 * Native transcript pages are stateless at the SDK boundary. This fixed source
 * window supplies only the immediately preceding tool-call context required to
 * map an id-less result; ongoing read-after state stays in that leaf's cursor.
 */
const ANTIGRAVITY_TRANSCRIPT_CORRELATION_LOOKBACK_MAX_ITEMS = 32;

function hashTailFingerprint(content: Buffer): string {
  return createHash('sha256').update(content).digest('base64url');
}

async function readHandleRange(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  if (length <= 0) return Buffer.alloc(0);
  const buffer = Buffer.allocUnsafe(length);
  let totalRead = 0;
  while (totalRead < length) {
    const { bytesRead } = await handle.read(buffer, totalRead, length - totalRead, position + totalRead);
    if (bytesRead <= 0) break;
    totalRead += bytesRead;
  }
  return totalRead === length ? buffer : buffer.subarray(0, totalRead);
}

function readCompleteTailWindowBytes(deltaBuf: Buffer, offset: number): Readonly<{
  input: string;
  nextOffset: number;
}> {
  if (deltaBuf.length === 0) {
    return { input: '', nextOffset: offset };
  }
  if (deltaBuf[deltaBuf.length - 1] === 0x0a) {
    return { input: deltaBuf.toString('utf8'), nextOffset: offset + deltaBuf.length };
  }

  const lastNewline = deltaBuf.lastIndexOf(0x0a);
  const lastLineStart = lastNewline + 1;
  const lastLine = deltaBuf.subarray(lastLineStart).toString('utf8');
  try {
    if (isRecord(JSON.parse(lastLine) as unknown)) {
      return { input: deltaBuf.toString('utf8'), nextOffset: offset + deltaBuf.length };
    }
  } catch {
    // A split final record remains unread until a later append completes it.
  }

  return {
    input: lastLineStart > 0 ? deltaBuf.subarray(0, lastLineStart).toString('utf8') : '',
    nextOffset: offset + lastLineStart,
  };
}

export function parseAntigravityTranscriptJsonl(
  input: string,
  options: Readonly<{ allowPartialLastLine?: boolean }> = {},
): readonly AntigravityTranscriptJsonRecord[] {
  const lines = input.split('\n');
  const records: AntigravityTranscriptJsonRecord[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line?.trim()) continue;
    try {
      const parsed = JSON.parse(line) as unknown;
      if (!isRecord(parsed)) {
        throw new Error('line is not a JSON object');
      }
      records.push(parsed);
    } catch (error) {
      const isLastLine = index === lines.length - 1;
      if (options.allowPartialLastLine && isLastLine && !input.endsWith('\n')) continue;
      throw new Error(`Malformed Antigravity transcript JSONL at line ${index + 1}: ${error instanceof Error ? error.message : 'parse failed'}`);
    }
  }
  return records;
}

export async function readAntigravityTranscriptTail(params: Readonly<{
  path: string;
  cursor?: AntigravityTranscriptTailCursor;
}>): Promise<AntigravityTranscriptTailResult> {
  let handle: FileHandle;
  try {
    handle = await open(params.path, 'r');
  } catch (error) {
    if (isMissingFileError(error)) {
      return {
        records: [],
        cursor: params.cursor ?? { offset: 0, seenIds: [], seenFingerprints: [] },
        missing: true,
      };
    }
    throw error;
  }

  try {
    const stats = await handle.stat();
    const fileIdentity = readFileIdentity(stats);
    const fileSize = Math.max(0, Math.trunc(stats.size));
    const previousOffset = params.cursor?.offset ?? 0;

    let reset = previousOffset > fileSize
      || Boolean(params.cursor?.fileIdentity && params.cursor.fileIdentity !== fileIdentity);
    if (!reset && previousOffset > 0 && params.cursor?.tailFingerprint) {
      const fpStart = Math.max(0, previousOffset - CURSOR_FINGERPRINT_BYTES);
      const fpBuf = await readHandleRange(handle, fpStart, previousOffset - fpStart);
      const hashed = hashTailFingerprint(fpBuf);
      if (hashed !== params.cursor.tailFingerprint && fpBuf.toString('utf8') !== params.cursor.tailFingerprint) {
        reset = true;
      }
    }

    // Fast path: unchanged file size with matching identity & bounded tail hash.
    if (!reset && previousOffset === fileSize) {
      if (params.cursor && (previousOffset > 0 || params.cursor.fileIdentity === fileIdentity)) {
        return { records: [], cursor: params.cursor };
      }
      return {
        records: [],
        cursor: {
          offset: 0,
          seenIds: params.cursor?.seenIds ?? [],
          seenFingerprints: params.cursor?.seenFingerprints ?? [],
          fileIdentity,
          tailFingerprint: EMPTY_TAIL_FINGERPRINT,
        },
      };
    }

    const offset = reset ? 0 : previousOffset;
    const deltaBuf = await readHandleRange(handle, offset, fileSize - offset);
    const window = readCompleteTailWindowBytes(deltaBuf, offset);
    const rawRecords = window.input ? parseAntigravityTranscriptJsonl(window.input) : [];

    const priorSeenIds = params.cursor?.seenIds ?? [];
    const priorSeenFingerprints = params.cursor?.seenFingerprints ?? [];
    const records: AntigravityTranscriptJsonRecord[] = [];
    const addedIds: string[] = [];
    const addedFingerprints: string[] = [];

    if (rawRecords.length > 0) {
      const seen = new Set(priorSeenIds);
      const seenFingerprints = new Set(priorSeenFingerprints);
      for (const record of rawRecords) {
        const id = stableRecordId(record);
        if (id) {
          if (seen.has(id)) continue;
          seen.add(id);
          addedIds.push(id);
        } else {
          const fingerprint = stableRecordFingerprint(record);
          if (seenFingerprints.has(fingerprint)) continue;
          seenFingerprints.add(fingerprint);
          addedFingerprints.push(fingerprint);
        }
        records.push(record);
      }
    }

    let tailFingerprint: string;
    if (window.nextOffset === 0) {
      tailFingerprint = EMPTY_TAIL_FINGERPRINT;
    } else if (window.nextOffset === offset && !reset && params.cursor?.tailFingerprint) {
      tailFingerprint = params.cursor.tailFingerprint;
    } else if (window.nextOffset - offset >= CURSOR_FINGERPRINT_BYTES) {
      const sliceEnd = window.nextOffset - offset;
      tailFingerprint = hashTailFingerprint(deltaBuf.subarray(sliceEnd - CURSOR_FINGERPRINT_BYTES, sliceEnd));
    } else {
      const fpStart = Math.max(0, window.nextOffset - CURSOR_FINGERPRINT_BYTES);
      tailFingerprint = hashTailFingerprint(await readHandleRange(handle, fpStart, window.nextOffset - fpStart));
    }

    return {
      records,
      cursor: {
        offset: window.nextOffset,
        seenIds: addedIds.length > 0 ? [...priorSeenIds, ...addedIds] : priorSeenIds,
        seenFingerprints: addedFingerprints.length > 0
          ? [...priorSeenFingerprints, ...addedFingerprints]
          : priorSeenFingerprints,
        fileIdentity,
        tailFingerprint,
      },
    };
  } finally {
    await handle.close();
  }
}

function isMissingFileError(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT';
}

function isDirectoryError(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'code' in error && error.code === 'EISDIR';
}

export function snapshotAntigravityTranscriptSourceFromStats(
  stats: Pick<Stats, 'isFile' | 'dev' | 'ino' | 'birthtimeMs' | 'size' | 'mtimeMs'>,
): AntigravityTranscriptSourceSnapshot | null {
  if (!stats.isFile()) return null;
  return {
    sourceRevision: formatAntigravityTranscriptSourceRevision(stats),
    sizeBytes: Math.max(0, Math.trunc(stats.size)),
    mtimeMs: Math.max(0, Math.trunc(stats.mtimeMs)),
  };
}

export async function snapshotAntigravityTranscriptSource(
  path: string,
): Promise<AntigravityTranscriptSourceSnapshot | null> {
  try {
    return snapshotAntigravityTranscriptSourceFromStats(await stat(path));
  } catch (error) {
    if (isMissingFileError(error)) return null;
    throw error;
  }
}

/** Byte ceiling for the single head chunk read when deriving a conversation title. */
export const ANTIGRAVITY_TRANSCRIPT_HEAD_MAX_BYTES = 32 * 1024;

/**
 * Reads the first complete JSONL record of a transcript within one bounded head chunk.
 * A missing file, an unreadable head, or a first line longer than the ceiling yields null.
 */
export async function readAntigravityTranscriptHeadRecord(params: Readonly<{
  path: string;
  fileSystem?: JsonlScannerFileSystem;
}>): Promise<AntigravityTranscriptJsonRecord | null> {
  const page = await readJsonlFileForwardLines({
    filePath: params.path,
    offsetBytes: 0,
    maxBytes: ANTIGRAVITY_TRANSCRIPT_HEAD_MAX_BYTES,
    maxItems: 1,
    maxOversizeLineBytes: ANTIGRAVITY_TRANSCRIPT_HEAD_MAX_BYTES,
    ...(params.fileSystem ? { fileSystem: params.fileSystem } : {}),
  });
  const value = page.items[0]?.value;
  return isRecord(value) ? value : null;
}

function encodeCursor(cursor: AntigravityBackwardCursorV2 | AntigravityForwardCursorV1): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeCursorRecord(raw: string | null | undefined): Readonly<Record<string, unknown>> | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function decodeBackwardCursor(raw: string | null | undefined): AntigravityBackwardCursorV2 | null {
  const value = decodeCursorRecord(raw);
  if (
    value?.v !== 2
    || value.kind !== 'antigravityBackward'
    || typeof value.conversationId !== 'string'
    || typeof value.sourceRevision !== 'string'
    || typeof value.endOffsetBytes !== 'number'
    || !Number.isFinite(value.endOffsetBytes)
    || value.endOffsetBytes < 0
    || typeof value.tailFingerprint !== 'string'
  ) return null;
  return {
    v: 2,
    kind: 'antigravityBackward',
    conversationId: value.conversationId,
    sourceRevision: value.sourceRevision,
    endOffsetBytes: Math.trunc(value.endOffsetBytes),
    tailFingerprint: value.tailFingerprint,
  };
}

function decodeForwardCursor(raw: string | null | undefined): AntigravityForwardCursorV1 | null {
  const value = decodeCursorRecord(raw);
  if (
    value?.v !== 1
    || value.kind !== 'antigravityForward'
    || typeof value.conversationId !== 'string'
    || typeof value.sourceRevision !== 'string'
    || typeof value.offsetBytes !== 'number'
    || !Number.isFinite(value.offsetBytes)
    || value.offsetBytes < 0
    || typeof value.tailFingerprint !== 'string'
  ) return null;
  return {
    v: 1,
    kind: 'antigravityForward',
    conversationId: value.conversationId,
    sourceRevision: value.sourceRevision,
    offsetBytes: Math.trunc(value.offsetBytes),
    tailFingerprint: value.tailFingerprint,
  };
}

function createHandleScannerFileSystem(
  handle: FileHandle,
  initialSizeBytes: number,
  initialMtimeMs: number,
): JsonlScannerFileSystem {
  return {
    stat: async () => ({ size: initialSizeBytes, mtimeMs: initialMtimeMs }),
    read: async (_filePath, position, length) => await readHandleRange(handle, position, length),
  };
}

async function readCursorFingerprintFromHandle(handle: FileHandle, offsetBytes: number): Promise<string> {
  const start = Math.max(0, offsetBytes - CURSOR_FINGERPRINT_BYTES);
  const content = await readHandleRange(handle, start, offsetBytes - start);
  return createHash('sha256').update(content).digest('base64url');
}

async function encodeForwardCursorFromHandle(params: Readonly<{
  handle: FileHandle;
  conversationId: string;
  sourceRevision: string;
  offsetBytes: number;
}>): Promise<string> {
  return encodeCursor({
    v: 1,
    kind: 'antigravityForward',
    conversationId: params.conversationId,
    sourceRevision: params.sourceRevision,
    offsetBytes: params.offsetBytes,
    tailFingerprint: await readCursorFingerprintFromHandle(params.handle, params.offsetBytes),
  });
}

async function advancePastFollowingNewlineFromHandle(
  handle: FileHandle,
  offsetBytes: number,
  fileSize: number,
): Promise<number> {
  if (offsetBytes >= fileSize) return fileSize;
  const next = await readHandleRange(handle, offsetBytes, 1);
  return next[0] === 0x0a ? offsetBytes + 1 : offsetBytes;
}

async function readCurrentTailOffsetFromHandle(params: Readonly<{
  path: string;
  handle: FileHandle;
  fileSystem: JsonlScannerFileSystem;
  fileSize: number;
  maxBytes: number;
}>): Promise<number> {
  if (params.fileSize <= 0) return 0;
  const tail = await readJsonlFileBackwardPage({
    filePath: params.path,
    endOffsetBytes: params.fileSize,
    maxBytes: params.maxBytes,
    maxItems: 1,
    fileSystem: params.fileSystem,
  });
  const newest = tail.items[tail.items.length - 1];
  if (!newest) return 0;
  return await advancePastFollowingNewlineFromHandle(params.handle, newest.endOffsetBytes, params.fileSize);
}

function toOffsetRecords(
  values: ReadonlyArray<Readonly<{
    value: unknown;
    startOffsetBytes: number;
    endOffsetBytes: number;
  }>>,
): readonly AntigravityTranscriptRecordWithOffsets[] {
  return values.map((entry) => ({
    record: isRecord(entry.value) ? entry.value : {},
    startOffsetBytes: entry.startOffsetBytes,
    endOffsetBytes: entry.endOffsetBytes,
  }));
}

async function readCorrelationLookbackFromHandle(params: Readonly<{
  path: string;
  fileSystem: JsonlScannerFileSystem;
  endOffsetBytes: number;
  maxBytes: number;
}>): Promise<readonly AntigravityTranscriptRecordWithOffsets[]> {
  if (params.endOffsetBytes <= 0) return [];
  try {
    const page = await readJsonlFileBackwardPage({
      filePath: params.path,
      endOffsetBytes: params.endOffsetBytes,
      maxBytes: params.maxBytes,
      maxItems: ANTIGRAVITY_TRANSCRIPT_CORRELATION_LOOKBACK_MAX_ITEMS,
      fileSystem: params.fileSystem,
    });
    return toOffsetRecords(page.items);
  } catch (error) {
    // Optional correlation context must not hide a readable page. Reading the
    // oversized record through the page cursor still returns the scanner error.
    if (isPluginError(error) && error.code === 'JSONL_RECORD_TOO_LARGE') return [];
    throw error;
  }
}

export async function pageAntigravityTranscriptLines(params: Readonly<{
  path: string;
  conversationId: string;
  sourceRevision: string;
  cursor?: string;
  maxItems: number;
  maxBytes: number;
}>): Promise<AntigravityTranscriptPageLinesOutcome> {
  let handle: FileHandle | null = null;
  try {
    try {
      handle = await open(params.path, 'r');
    } catch (error) {
      if (isMissingFileError(error) || isDirectoryError(error)) return { kind: 'source_unavailable' };
      throw error;
    }
    const before = snapshotAntigravityTranscriptSourceFromStats(await handle.stat());
    if (!before) return { kind: 'source_unavailable' };
    if (before.sourceRevision !== params.sourceRevision) {
      return { kind: 'source_replaced', sourceRevision: before.sourceRevision };
    }
    const fileSystem = createHandleScannerFileSystem(handle, before.sizeBytes, before.mtimeMs);
    const decoded = params.cursor ? decodeBackwardCursor(params.cursor) : null;

    if (params.cursor && !decoded) {
      const tailOffset = await readCurrentTailOffsetFromHandle({
        path: params.path,
        handle,
        fileSystem,
        fileSize: before.sizeBytes,
        maxBytes: params.maxBytes,
      });
      const tailCursor = await encodeForwardCursorFromHandle({
        handle,
        conversationId: params.conversationId,
        sourceRevision: before.sourceRevision,
        offsetBytes: tailOffset,
      });
      return { kind: 'gap_or_cursor_expired', tailCursor, sourceRevision: before.sourceRevision };
    }
    if (
      decoded
      && (
        decoded.conversationId !== params.conversationId
        || decoded.sourceRevision !== before.sourceRevision
        || decoded.endOffsetBytes > before.sizeBytes
      )
    ) {
      if (decoded.sourceRevision !== before.sourceRevision) {
        return { kind: 'source_replaced', sourceRevision: before.sourceRevision };
      }
      const tailOffset = await readCurrentTailOffsetFromHandle({
        path: params.path,
        handle,
        fileSystem,
        fileSize: before.sizeBytes,
        maxBytes: params.maxBytes,
      });
      const tailCursor = await encodeForwardCursorFromHandle({
        handle,
        conversationId: params.conversationId,
        sourceRevision: before.sourceRevision,
        offsetBytes: tailOffset,
      });
      return { kind: 'gap_or_cursor_expired', tailCursor, sourceRevision: before.sourceRevision };
    }
    if (
      decoded
      && await readCursorFingerprintFromHandle(handle, decoded.endOffsetBytes)
        !== decoded.tailFingerprint
    ) {
      return { kind: 'source_replaced', sourceRevision: before.sourceRevision };
    }

    const endOffsetBytes = decoded?.endOffsetBytes ?? before.sizeBytes;
    const page = await readJsonlFileBackwardPage({
      filePath: params.path,
      endOffsetBytes,
      maxBytes: params.maxBytes,
      maxItems: params.maxItems,
      includeMalformedRecords: true,
      fileSystem,
    });
    if (!page.reachedStart && page.nextEndOffsetBytes >= endOffsetBytes) {
      return { kind: 'read_failed', error: 'Antigravity transcript backward read made no progress.' };
    }

    // Reuse the already-read page when paging from EOF to avoid duplicate tail scans.
    const newestValidInPage = !decoded
      ? (() => {
        for (let i = page.items.length - 1; i >= 0; i -= 1) {
          const item = page.items[i]!;
          if (!item.malformed) return item;
        }
        return null;
      })()
      : null;
    const tailOffset = newestValidInPage
      ? await advancePastFollowingNewlineFromHandle(handle, newestValidInPage.endOffsetBytes, before.sizeBytes)
      : await readCurrentTailOffsetFromHandle({
        path: params.path,
        handle,
        fileSystem,
        fileSize: before.sizeBytes,
        maxBytes: params.maxBytes,
      });
    const tailCursor = await encodeForwardCursorFromHandle({
      handle,
      conversationId: params.conversationId,
      sourceRevision: before.sourceRevision,
      offsetBytes: tailOffset,
    });

    const firstPageRecord = page.items[0];
    const correlationLookbackRecords = await readCorrelationLookbackFromHandle({
      path: params.path,
      fileSystem,
      endOffsetBytes: firstPageRecord?.startOffsetBytes ?? endOffsetBytes,
      maxBytes: params.maxBytes,
    });
    const pageHasMalformed = page.items.some((item) => item.malformed);
    const canReusePageAsTailLookback = !decoded
      && !pageHasMalformed
      && page.items.length > 0
      && (page.items.length >= ANTIGRAVITY_TRANSCRIPT_CORRELATION_LOOKBACK_MAX_ITEMS || page.reachedStart);
    const tailCorrelationLookbackRecords = canReusePageAsTailLookback
      ? toOffsetRecords(page.items.slice(-ANTIGRAVITY_TRANSCRIPT_CORRELATION_LOOKBACK_MAX_ITEMS))
      : await readCorrelationLookbackFromHandle({
        path: params.path,
        fileSystem,
        endOffsetBytes: tailOffset,
        maxBytes: params.maxBytes,
      });

    const after = await snapshotAntigravityTranscriptSource(params.path);
    if (!after) return { kind: 'source_unavailable' };
    if (after.sourceRevision !== before.sourceRevision || after.sizeBytes < before.sizeBytes) {
      return { kind: 'source_replaced', sourceRevision: after.sourceRevision };
    }
    const hasMore = !page.reachedStart;
    return {
      kind: 'page',
      records: toOffsetRecords(page.items),
      correlationLookbackRecords,
      tailCorrelationLookbackRecords,
      ...(page.diagnostics === undefined ? {} : { sourceDiagnostics: page.diagnostics }),
      nextCursor: hasMore
        ? encodeCursor({
            v: 2,
            kind: 'antigravityBackward',
            conversationId: params.conversationId,
            sourceRevision: before.sourceRevision,
            endOffsetBytes: page.nextEndOffsetBytes,
            tailFingerprint: await readCursorFingerprintFromHandle(
              handle,
              page.nextEndOffsetBytes,
            ),
          })
        : null,
      tailCursor,
      hasMore,
      sourceRevision: before.sourceRevision,
    };
  } catch (error) {
    return { kind: 'read_failed', error: error instanceof Error ? error.message : 'read failed',
      ...(isPluginError(error) && error.code === 'JSONL_RECORD_TOO_LARGE' ? { code: 'JSONL_RECORD_TOO_LARGE' as const } : {}) };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export async function readAntigravityTranscriptLinesAfter(params: Readonly<{
  path: string;
  conversationId: string;
  sourceRevision: string;
  cursor: string;
  maxItems: number;
  maxBytes: number;
  includeCorrelationLookback?: boolean;
}>): Promise<AntigravityTranscriptAfterLinesOutcome> {
  let handle: FileHandle | null = null;
  try {
    const decoded = decodeForwardCursor(params.cursor);
    if (!decoded || decoded.conversationId !== params.conversationId) {
      return { kind: 'gap_or_cursor_expired' };
    }
    try {
      handle = await open(params.path, 'r');
    } catch (error) {
      if (isMissingFileError(error) || isDirectoryError(error)) return { kind: 'source_unavailable' };
      throw error;
    }
    const before = snapshotAntigravityTranscriptSourceFromStats(await handle.stat());
    if (!before) return { kind: 'source_unavailable' };
    if (
      before.sourceRevision !== params.sourceRevision
      || decoded.sourceRevision !== params.sourceRevision
    ) {
      return { kind: 'source_replaced', sourceRevision: before.sourceRevision };
    }
    if (decoded.offsetBytes > before.sizeBytes) {
      return { kind: 'gap_or_cursor_expired', sourceRevision: before.sourceRevision };
    }
    if (await readCursorFingerprintFromHandle(handle, decoded.offsetBytes) !== decoded.tailFingerprint) {
      return { kind: 'source_replaced', sourceRevision: before.sourceRevision };
    }
    const fileSystem = createHandleScannerFileSystem(handle, before.sizeBytes, before.mtimeMs);
    const correlationLookbackRecords = params.includeCorrelationLookback
      ? await readCorrelationLookbackFromHandle({
          path: params.path,
          fileSystem,
          endOffsetBytes: decoded.offsetBytes,
          maxBytes: params.maxBytes,
        })
      : undefined;

    const page = await readJsonlFileForwardLines({
      filePath: params.path,
      offsetBytes: decoded.offsetBytes,
      maxBytes: params.maxBytes,
      maxItems: params.maxItems,
      fileSystem,
    });
    const records: AntigravityTranscriptRecordWithOffsets[] = [];
    let nextOffsetBytes = page.nextOffsetBytes;
    let heldPartialTail = false;
    let cachedLastByte: number | undefined;
    let hasReadLastByte = false;
    for (const line of page.items) {
      if (isRecord(line.value)) {
        records.push({
          record: line.value,
          startOffsetBytes: line.startOffsetBytes,
          endOffsetBytes: line.endOffsetBytes,
        });
        continue;
      }
      if (line.endOffsetBytes === before.sizeBytes) {
        if (!hasReadLastByte) {
          hasReadLastByte = true;
          cachedLastByte = before.sizeBytes > 0
            ? (await readHandleRange(handle, before.sizeBytes - 1, 1))[0]
            : undefined;
        }
        if (cachedLastByte !== 0x0a) {
          nextOffsetBytes = line.startOffsetBytes;
          heldPartialTail = true;
          continue;
        }
      }
      records.push({ record: {}, startOffsetBytes: line.startOffsetBytes, endOffsetBytes: line.endOffsetBytes });
    }
    const after = await snapshotAntigravityTranscriptSource(params.path);
    if (!after) return { kind: 'source_unavailable' };
    if (after.sourceRevision !== before.sourceRevision || after.sizeBytes < before.sizeBytes) {
      return { kind: 'source_replaced', sourceRevision: after.sourceRevision };
    }
    if (records.length === 0 && page.diagnostics === undefined) {
      return {
        kind: 'already_current',
        cursor: params.cursor,
        sourceRevision: before.sourceRevision,
      };
    }
    return {
      kind: 'advanced',
      records,
      ...(correlationLookbackRecords === undefined ? {} : { correlationLookbackRecords }),
      ...(page.diagnostics === undefined ? {} : { sourceDiagnostics: page.diagnostics }),
      nextCursor: await encodeForwardCursorFromHandle({
        handle,
        conversationId: params.conversationId,
        sourceRevision: before.sourceRevision,
        offsetBytes: nextOffsetBytes,
      }),
      hasMore: !page.reachedEnd && !heldPartialTail,
      sourceRevision: before.sourceRevision,
    };
  } catch (error) {
    return { kind: 'read_failed', error: error instanceof Error ? error.message : 'read failed',
      ...(isPluginError(error) && error.code === 'JSONL_RECORD_TOO_LARGE' ? { code: 'JSONL_RECORD_TOO_LARGE' as const } : {}) };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
