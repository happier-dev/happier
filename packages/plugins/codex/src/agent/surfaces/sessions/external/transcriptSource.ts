import { createExternalSessionNonTranscriptDiagnostic } from '@happier-dev/plugin-sdk/sessions/external';
import { CODEX_FORWARD_STREAM_VECTOR_CURSOR_KIND, CODEX_BACKWARD_STREAM_VECTOR_CURSOR_KIND } from './cursorKinds.js';
import { expandHomePath, resolveHomeDirFromEnvironment } from '@happier-dev/plugin-sdk/fs';
import { createCodexNativeAppServerClient } from '../../../runtime/appServer/client.js';
import { resolveCodexRuntimeStore } from '../../../auth/services/state/sharing/files.js';
import { isMatchingCodexRolloutIdentity, readCodexSessionMetaFromRollout, resolveCodexLogicalRolloutPath } from '../../../rollout/discovery/indexData.js';
import { withCodexCompressedRolloutReadView } from '../../../rollout/discovery/compressed.js';
import { isCodexRolloutHistorySelfContained } from '../../../rollout/discovery/historyBase.js';
import { readExactCodexProviderSessionId } from '../../../../protocol/runtimeDescriptorV1.js';
import { decodeCodexNativeTranscriptCursor, pageCodexNativeTranscript } from './nativeTranscript.js';
import { createHash } from 'node:crypto';
import { open, stat, type FileHandle } from 'node:fs/promises';
import { array as zArray, boolean as zBoolean, enum as zEnum, int as zInt, nonnegative as zNonnegative, number as zNumber, optional as zOptional, regex as zRegex, strictObject as zStrictObject, string as zString, type infer as ZodInfer } from 'zod/mini';

import type { AgentExternalSessionTranscriptItem, AgentExternalSessionsInvocation } from '@happier-dev/plugin-sdk/sessions/external';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import {
  readJsonlFileBackwardPage,
  readJsonlFileForward,
  readJsonlFileForwardLines,
  createExternalSessionContentSearchControl,
  searchExternalSessionContent,
  ExternalSessionContentSearchYield,
  type JsonlScannerFileSystem,
  type JsonlSourceDiagnostic,
} from '@happier-dev/plugin-sdk/sessions/file-stores';

import { createCodexRolloutSemanticTracker, type CodexRolloutSemanticState } from '../../../rollout/semanticTracker.js';
import { createCodexRolloutCompactionFilter, projectCodexRolloutRecord } from '../../../rollout/projection/actions.js';
import { isCodexRolloutTranscriptItemFromFile, mapCodexRolloutLineToExternalMessages, readCodexRolloutLineTimestampMs } from '../../../rollout/projection/transcript.js';
import {
  describeCodexRolloutFileSetResourceIdentity,
  inventoryCodexRootSessionRolloutFiles,
  readRecordedCodexRollout,
  codexRolloutObservationInventories,
  type CodexRolloutFile,
  type CodexSessionRolloutResourceIdentity,
} from '../../../rollout/discovery/sessionsForHome.js';
import { homeEntries as resolveHomeEntries } from '../../../rollout/discovery/homeEntries.js';
import {
  decodeCodexExternalForwardCursor,
  encodeCodexExternalForwardCursor,
  CodexTranscriptRowLocationSchema,
  CodexTranscriptSemanticLocationsSchema,
  type CodexTranscriptSemanticCursor,
  type CodexTranscriptSemanticLocations,
} from './transcript.js';
import { CodexExternalSessionCandidateSourceChangedError } from './candidates.js';
import type {
  CodexExternalSessionSource,
  CodexExternalSessionTranscriptSourcePage,
} from './models.js';
import { isCodexExternalSessionLinkDataValue } from './models.js';
import {
  mapCodexExternalSessionWorkWithConcurrency,
  throwIfCodexExternalSessionInvocationStopped,
  withCodexExternalSessionJsonlScannerFileSystem,
  type CodexExternalSessionInvocationBounds,
} from './invocationBounds.js';

const CODEX_TRANSCRIPT_STREAM_CONCURRENCY = 8;

type OffsetRange = Readonly<{ startOffsetBytes: number; endOffsetBytes: number }>;

function buildMergedSortedExcludedRanges(ranges: readonly OffsetRange[]): readonly OffsetRange[] {
  if (ranges.length <= 1) return ranges;
  const sorted = [...ranges].sort((left, right) => left.startOffsetBytes - right.startOffsetBytes || left.endOffsetBytes - right.endOffsetBytes);
  const merged: Array<{ startOffsetBytes: number; endOffsetBytes: number }> = [
    { startOffsetBytes: sorted[0]!.startOffsetBytes, endOffsetBytes: sorted[0]!.endOffsetBytes },
  ];
  for (let i = 1; i < sorted.length; i += 1) {
    const next = sorted[i]!;
    const current = merged[merged.length - 1]!;
    if (next.startOffsetBytes <= current.endOffsetBytes) {
      if (next.endOffsetBytes > current.endOffsetBytes) {
        current.endOffsetBytes = next.endOffsetBytes;
      }
    } else {
      merged.push({ startOffsetBytes: next.startOffsetBytes, endOffsetBytes: next.endOffsetBytes });
    }
  }
  return merged;
}

type CodexBackwardCursor = Readonly<{
  v: 5;
  kind: typeof CODEX_BACKWARD_STREAM_VECTOR_CURSOR_KIND;
  sourceGeneration: readonly string[];
  streams: readonly Readonly<{
    fileRelPath: string;
    physicalGeneration: string;
    endOffsetBytes: number;
    endSubIndex?: number;
    fingerprintOffsetBytes: number;
    contentFingerprint: string;
    rollbackTurns: number;
  }>[];
}>;

type CodexExternalTranscriptRolloutStream = CodexRolloutFile & Readonly<{
  sidechainId: string | null;
}>;

type CodexProjectedTranscriptRecord = Readonly<{
  item: AgentExternalSessionTranscriptItem & Readonly<{ createdAtMs: number }>;
  streamId: string;
  lineStartOffsetBytes: number;
  lineEndOffsetBytes: number;
  subIndex: number;
  lineRecordCount: number;
}>;

type CodexProjectionRow<T> = Readonly<{ startOffsetBytes: number; records: readonly T[]; hasUser: boolean; rollbackCount: number | null | undefined }>;

const ContentRowLocationSchema = CodexTranscriptRowLocationSchema;
const CodexContentSearchProgressSchema = zStrictObject({
  remoteSessionId: zString(), partial: zBoolean(), phase: zEnum(['selection', 'matching', 'ordinal', 'done']), messageIndex: zNumber().check(zInt(), zNonnegative()),
  hit: zOptional(zStrictObject({ streamIndex: zNumber().check(zInt(), zNonnegative()), row: ContentRowLocationSchema, id: zString(), createdAtMs: zNumber() })),
  streams: zArray(zStrictObject({
    fileRelPath: zString(), sourceIdentity: zString(), contentFingerprint: zString().check(zRegex(/^[a-f0-9]{64}$/u)), sizeBytes: zNumber().check(zInt(), zNonnegative()), offsetBytes: zNumber().check(zInt(), zNonnegative()),
    selectionEndOffsetBytes: zNumber().check(zInt(), zNonnegative()), pendingTurns: zNumber().check(zInt(), zNonnegative()), previousExcluded: zBoolean(), excluded: zArray(ContentRowLocationSchema),
    precedingTimestampMs: zNumber().check(zNonnegative()),
    semantic: CodexTranscriptSemanticLocationsSchema,
  })),
});
export type CodexContentSearchProgress = ZodInfer<typeof CodexContentSearchProgressSchema>;
export function parseCodexContentSearchProgress(value: unknown): CodexContentSearchProgress | null {
  const parsed = CodexContentSearchProgressSchema.safeParse(value);
  return parsed.success && parsed.data.streams.every((stream) => stream.offsetBytes <= stream.sizeBytes && stream.selectionEndOffsetBytes <= stream.sizeBytes
    && stream.excluded.every((row) => row.startOffsetBytes < row.endOffsetBytes && row.endOffsetBytes <= stream.sizeBytes)
    && (!stream.semantic.assistant || stream.semantic.assistant.endOffsetBytes <= stream.offsetBytes)
    && stream.semantic.pending.every((pending) => pending.row.endOffsetBytes <= stream.offsetBytes)) ? parsed.data : null;
}
export class CodexContentSearchYield extends ExternalSessionContentSearchYield {
  constructor(readonly progress: CodexContentSearchProgress) { super(); }
}
function isCodexContentScanComplete(progress: CodexContentSearchProgress) { return progress.phase === 'done'; }

export class CodexExternalTranscriptSourceUnavailableError extends Error {
  constructor() { super('Codex transcript source no longer exists.'); }
}

/** Native rollback replay, shared by content, import and bounded older pages. */
function selectCodexExternalTranscriptRows<T>(rows: readonly CodexProjectionRow<T>[], pendingTurns = 0) {
  const records: T[] = [];
  const rollbackTurnsByOffset = new Map<number, number>();
  let partial = false;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (typeof row.rollbackCount === 'number') {
      pendingTurns += row.rollbackCount;
    } else if (pendingTurns > 0) {
      if (row.hasUser) pendingTurns -= 1;
    } else records.push(...row.records);
    if (row.rollbackCount === null) partial = true;
    rollbackTurnsByOffset.set(row.startOffsetBytes, pendingTurns);
  }
  return { records, pendingTurns, rollbackTurnsByOffset, partial };
}

type BestCodexHomeWithFiles = Readonly<{
  codexHome: string;
  source: CodexExternalSessionSource;
  files: readonly CodexRolloutFile[];
}>;

async function readCodexCompactionFilterAtBoundary(params: Readonly<{
  filePath: string;
  offsetBytes: number;
  sourceSizeBytes: number;
  fileSystem?: JsonlScannerFileSystem;
}> & CodexExternalSessionInvocationBounds) {
  const filter = createCodexRolloutCompactionFilter();
  if (params.offsetBytes >= params.sourceSizeBytes) return filter;
  const foundBoundary = {};
  const scan = async (fileSystem: JsonlScannerFileSystem | undefined) => {
    try {
      await readJsonlFileForwardLines({ filePath: params.filePath, offsetBytes: params.offsetBytes,
        maxBytes: params.sourceSizeBytes - params.offsetBytes, maxItems: params.sourceSizeBytes,
        signal: params.signal, fileSystem,
        onLine(line) {
          throwIfCodexExternalSessionInvocationStopped(params);
          if (filter.observeFollowingRecord(line.value)) throw foundBoundary;
        } });
    } catch (error) {
      if (error !== foundBoundary) throw error;
    }
  };
  if (params.fileSystem !== undefined) await scan(params.fileSystem);
  else await withCodexExternalSessionJsonlScannerFileSystem(params, scan);
  return filter;
}

const CODEX_SEMANTIC_BOOTSTRAP_CHUNK_BYTES = 256 * 1024;
const CODEX_SEMANTIC_BOOTSTRAP_NEEDLES = [
  Buffer.from('thread_rolled_back'),
  Buffer.from('collab_'),
  Buffer.from('subagent_notification'),
  Buffer.from('spawn_agent'),
  Buffer.from('agent_id'),
] as const;
const CODEX_SEMANTIC_BOOTSTRAP_OVERLAP_BYTES = 24;

function bufferContainsSemanticBootstrapNeedle(buffer: Buffer): boolean {
  for (const needle of CODEX_SEMANTIC_BOOTSTRAP_NEEDLES) {
    if (buffer.includes(needle)) return true;
  }
  return false;
}

function collectSemanticBootstrapNeedleOffsets(buffer: Buffer, baseOffset: number, minOffset: number, out: number[]): void {
  for (const needle of CODEX_SEMANTIC_BOOTSTRAP_NEEDLES) {
    let from = 0;
    while (from < buffer.length) {
      const idx = buffer.indexOf(needle, from);
      if (idx < 0) break;
      const abs = baseOffset + idx;
      if (abs >= minOffset) out.push(abs);
      from = idx + 1;
    }
  }
}

async function bootstrapCodexTranscriptSemanticStateAtOffset(params: Readonly<{
  stream: CodexExternalTranscriptRolloutStream;
  offsetBytes: number;
  maxBytes: number;
  fileSystem?: JsonlScannerFileSystem;
}> & CodexExternalSessionInvocationBounds): Promise<CodexTranscriptSemanticCursor> {
  if (params.offsetBytes <= 0) {
    return { precedingTimestampMs: 0, locations: emptyCodexTranscriptSemanticLocations() };
  }
  // Step 1: Backward scan from offsetBytes for precedingTimestampMs and locations.assistant.
  let precedingTimestampMs = 0;
  let foundTimestamp = false;
  let assistantCandidate: Readonly<{ text: string; row: ZodInfer<typeof ContentRowLocationSchema> }> | null = null;
  let foundAssistantBoundary = false;
  let endOffsetBytes = params.offsetBytes;
  const backwardChunkBytes = Math.min(Math.max(1, params.maxBytes), 64 * 1024);
  while (endOffsetBytes > 0 && (!foundTimestamp || !foundAssistantBoundary)) {
    throwIfCodexExternalSessionInvocationStopped(params);
    const page = await readJsonlFileBackwardPage({
      filePath: params.stream.filePath,
      endOffsetBytes,
      maxBytes: backwardChunkBytes,
      maxItems: backwardChunkBytes,
      includeMalformedRecords: true,
      signal: params.signal,
      fileSystem: params.fileSystem,
    });
    for (let index = page.items.length - 1; index >= 0; index -= 1) {
      throwIfCodexExternalSessionInvocationStopped(params);
      const line = page.items[index]!;
      if (!foundTimestamp) {
        const ts = readCodexRolloutLineTimestampMs(line.value);
        if (ts !== null) {
          precedingTimestampMs = ts;
          foundTimestamp = true;
        }
      }
      if (!foundAssistantBoundary) {
        const rollbackCount = readCodexExternalRollbackCount(line.value);
        if (typeof rollbackCount === 'number') {
          if (rollbackCount > 0) foundAssistantBoundary = true;
        } else if (rollbackCount === null) {
          foundAssistantBoundary = true;
        } else {
          const rolloutRecord = projectCodexRolloutRecord(line.value, { debug: true });
          if (rolloutRecord.disposition === 'unsupported') {
            foundAssistantBoundary = true;
          } else {
            for (let actionIndex = rolloutRecord.actions.length - 1; actionIndex >= 0; actionIndex -= 1) {
              const action = rolloutRecord.actions[actionIndex]!;
              if (action.type === 'debug') continue;
              if (action.type === 'assistant-text') {
                if (assistantCandidate === null || assistantCandidate.text === action.text) {
                  assistantCandidate = {
                    text: action.text,
                    row: { startOffsetBytes: line.startOffsetBytes, endOffsetBytes: line.endOffsetBytes },
                  };
                } else {
                  foundAssistantBoundary = true;
                  break;
                }
              } else {
                foundAssistantBoundary = true;
                break;
              }
            }
          }
        }
      }
      if (foundTimestamp && foundAssistantBoundary) break;
    }
    if (page.reachedStart || page.nextEndOffsetBytes >= endOffsetBytes) break;
    endOffsetBytes = page.nextEndOffsetBytes;
  }

  // Step 2: Raw chunk needle scan [0, offsetBytes) for collaboration/subagent/rollback lines.
  const collabContext: CodexTranscriptSemanticContext = {
    tracker: createCodexRolloutSemanticTracker(),
    state: { precedingTimestampMs: 0, locations: emptyCodexTranscriptSemanticLocations() },
  };
  const ownedHandle: { current: FileHandle | null } = { current: null };
  const readRange = async (position: number, length: number): Promise<Buffer> => {
    if (length <= 0) return Buffer.alloc(0);
    if (params.fileSystem) return await params.fileSystem.read(params.stream.filePath, position, length);
    throwIfCodexExternalSessionInvocationStopped(params);
    if (!ownedHandle.current) ownedHandle.current = await open(params.stream.filePath, 'r');
    return await readFileRange(ownedHandle.current, position, length, params);
  };
  try {
    let pos = 0;
    let currentLineStart = 0;
    let prevTail = Buffer.alloc(0);
    let lastProcessedLineEnd = -1;
    while (pos < params.offsetBytes) {
      throwIfCodexExternalSessionInvocationStopped(params);
      const readLen = Math.min(CODEX_SEMANTIC_BOOTSTRAP_CHUNK_BYTES, params.offsetBytes - pos);
      const chunk = await readRange(pos, readLen);
      if (chunk.length === 0) break;

      const chunkMatched = bufferContainsSemanticBootstrapNeedle(chunk);
      let bridge: Buffer | null = null;
      let bridgeMatched = false;
      if (prevTail.length > 0) {
        const prefixLen = Math.min(chunk.length, CODEX_SEMANTIC_BOOTSTRAP_OVERLAP_BYTES);
        bridge = Buffer.concat([prevTail, chunk.subarray(0, prefixLen)], prevTail.length + prefixLen);
        bridgeMatched = bufferContainsSemanticBootstrapNeedle(bridge);
      }

      if (chunkMatched || bridgeMatched) {
        const hitOffsets: number[] = [];
        if (bridgeMatched && bridge) {
          collectSemanticBootstrapNeedleOffsets(bridge, pos - prevTail.length, Math.max(currentLineStart, lastProcessedLineEnd), hitOffsets);
        }
        if (chunkMatched) {
          collectSemanticBootstrapNeedleOffsets(chunk, pos, Math.max(0, lastProcessedLineEnd), hitOffsets);
        }
        hitOffsets.sort((left, right) => left - right);

        for (const hitAbsOffset of hitOffsets) {
          if (hitAbsOffset < lastProcessedLineEnd) continue;
          let lineStart: number;
          if (hitAbsOffset < pos) {
            lineStart = currentLineStart;
          } else {
            const nlBefore = chunk.lastIndexOf(0x0a, hitAbsOffset - pos);
            lineStart = nlBefore >= 0 ? pos + nlBefore + 1 : currentLineStart;
          }
          let lineEnd: number;
          const searchStartInChunk = Math.max(0, hitAbsOffset - pos);
          const nlAfter = chunk.indexOf(0x0a, searchStartInChunk);
          if (nlAfter >= 0) {
            lineEnd = pos + nlAfter;
          } else {
            // Line continues past this chunk; scan forward to its terminating newline or offsetBytes.
            let scanPos = pos + chunk.length;
            lineEnd = params.offsetBytes;
            while (scanPos < params.offsetBytes) {
              const tailChunk = await readRange(scanPos, Math.min(CODEX_SEMANTIC_BOOTSTRAP_CHUNK_BYTES, params.offsetBytes - scanPos));
              if (tailChunk.length === 0) {
                lineEnd = scanPos;
                break;
              }
              const tailNl = tailChunk.indexOf(0x0a);
              if (tailNl >= 0) {
                lineEnd = scanPos + tailNl;
                break;
              }
              scanPos += tailChunk.length;
            }
          }
          lastProcessedLineEnd = lineEnd + 1;

          const lineBuf = lineStart >= pos && lineEnd <= pos + chunk.length
            ? chunk.subarray(lineStart - pos, lineEnd)
            : await readRange(lineStart, lineEnd - lineStart);
          const rawLine = lineBuf.toString('utf8').trim();
          if (!rawLine) continue;
          let parsedValue: unknown;
          try {
            parsedValue = JSON.parse(rawLine) as unknown;
          } catch {
            continue;
          }
          projectCodexTranscriptSemanticLine(
            params.stream,
            { value: parsedValue, startOffsetBytes: lineStart, endOffsetBytes: lineEnd },
            collabContext,
          );
        }
      }

      const lastNl = chunk.lastIndexOf(0x0a);
      if (lastNl >= 0) {
        currentLineStart = pos + lastNl + 1;
      }
      const lineTailStart = Math.max(lastNl + 1, chunk.length - CODEX_SEMANTIC_BOOTSTRAP_OVERLAP_BYTES);
      prevTail = lineTailStart < chunk.length ? Buffer.from(chunk.subarray(lineTailStart)) : Buffer.alloc(0);
      pos += chunk.length;
    }
  } finally {
    await ownedHandle.current?.close().catch(() => undefined);
  }

  return {
    precedingTimestampMs,
    locations: {
      assistant: assistantCandidate?.row ?? null,
      pending: collabContext.state.locations.pending,
      startedThreadIds: collabContext.state.locations.startedThreadIds,
      completedThreadIds: collabContext.state.locations.completedThreadIds,
    },
  };
}

async function computeCodexRetainedOffsetsForPartialPage(params: Readonly<{
  stream: CodexExternalTranscriptRolloutStream;
  requestedOffsets: ReadonlySet<number>;
  pageStartOffsetBytes: number;
  maxBytes: number;
  fileSystem?: JsonlScannerFileSystem;
}> & CodexExternalSessionInvocationBounds): Promise<ReadonlySet<number>> {
  const sourceSizeBytes = await statFileSize(params.stream.filePath, params) ?? 0;
  const retainedOffsets = new Set<number>();
  let endOffsetBytes = sourceSizeBytes;
  let pendingTurns = 0;
  const compactionFilter = createCodexRolloutCompactionFilter();
  while (endOffsetBytes > params.pageStartOffsetBytes) {
    const page = await readJsonlFileBackwardPage({
      filePath: params.stream.filePath,
      endOffsetBytes,
      maxBytes: Math.min(params.maxBytes, endOffsetBytes - Math.max(0, params.pageStartOffsetBytes - 1)),
      maxItems: Math.max(1, sourceSizeBytes),
      includeMalformedRecords: true,
      signal: params.signal,
      fileSystem: params.fileSystem,
      onLine(line) {
        throwIfCodexExternalSessionInvocationStopped(params);
        if (line.startOffsetBytes < params.pageStartOffsetBytes) return;
        const projected = projectLine({
          stream: params.stream,
          lineStartOffsetBytes: line.startOffsetBytes,
          lineEndOffsetBytes: line.endOffsetBytes,
          lineValue: line.value,
          semanticTracker: createCodexRolloutSemanticTracker(),
        });
        const selected = selectCodexExternalTranscriptRows([{
          startOffsetBytes: line.startOffsetBytes,
          records: params.requestedOffsets.has(line.startOffsetBytes) ? [line.startOffsetBytes] : [],
          hasUser: projected.records.some((record) => record.item.raw.role === 'user'),
          rollbackCount: readCodexExternalRollbackCount(line.value),
        }], pendingTurns);
        pendingTurns = selected.pendingTurns;
        const internal = compactionFilter.isInternalInReverse(line.value);
        if (!internal) for (const offset of selected.records) retainedOffsets.add(offset);
      },
    });
    if (page.reachedStart || page.nextEndOffsetBytes <= params.pageStartOffsetBytes) break;
    if (page.nextEndOffsetBytes >= endOffsetBytes) throw new Error('Codex transcript rollback selection cannot advance past an oversized native record.');
    endOffsetBytes = page.nextEndOffsetBytes;
  }
  return retainedOffsets;
}

function emptyCodexTranscriptSemanticLocations(): CodexTranscriptSemanticLocations {
  return { assistant: null, pending: [], startedThreadIds: [], completedThreadIds: [] };
}

type CodexTranscriptSemanticContext = {
  tracker: ReturnType<typeof createCodexRolloutSemanticTracker>;
  state: CodexTranscriptSemanticCursor;
};

function snapshotCodexTranscriptSemanticContext(context: CodexTranscriptSemanticContext): CodexTranscriptSemanticCursor {
  const locations = context.state.locations;
  return {
    precedingTimestampMs: context.state.precedingTimestampMs,
    locations: {
      assistant: locations.assistant,
      pending: locations.pending,
      startedThreadIds: locations.startedThreadIds,
      completedThreadIds: locations.completedThreadIds,
    },
  };
}

async function restoreCodexTranscriptSemanticContext(
  stream: CodexExternalTranscriptRolloutStream,
  state: CodexTranscriptSemanticCursor | undefined,
  bounds: CodexExternalSessionInvocationBounds,
  fileSystem?: JsonlScannerFileSystem,
): Promise<CodexTranscriptSemanticContext> {
  const locations = state?.locations ?? emptyCodexTranscriptSemanticLocations();
  const readRow = async (row: ZodInfer<typeof ContentRowLocationSchema>) => {
    const page = await readJsonlFileForwardLines({ filePath: stream.filePath, offsetBytes: row.startOffsetBytes,
      maxBytes: Math.max(1, row.endOffsetBytes - row.startOffsetBytes), maxItems: 1,
      signal: bounds.signal, fileSystem });
    return page.items.find(line => line.startOffsetBytes === row.startOffsetBytes && line.endOffsetBytes === row.endOffsetBytes);
  };
  const assistantLine = locations.assistant ? await readRow(locations.assistant) : null;
  const assistantAction = assistantLine && projectCodexRolloutRecord(assistantLine.value, { debug: true }).actions.find(action => action.type === 'assistant-text');
  if (locations.assistant && (!assistantAction || assistantAction.type !== 'assistant-text')) throw new CodexExternalSessionCandidateSourceChangedError();
  const pendingSpawnByCallId: Array<CodexRolloutSemanticState['pendingSpawnByCallId'][number]> = [];
  for (const pending of locations.pending) {
    const line = await readRow(pending.row);
    const action = line && projectCodexRolloutRecord(line.value, { debug: true }).actions.find(action => action.type === 'collaboration-tool-call' && action.callId === pending.callId);
    if (!action || action.type !== 'collaboration-tool-call' || action.name !== 'spawn_agent') throw new CodexExternalSessionCandidateSourceChangedError();
    pendingSpawnByCallId.push([pending.callId, { prompt: action.prompt, nickname: action.nickname, role: action.role }]);
  }
  return { tracker: createCodexRolloutSemanticTracker({ pendingSpawnByCallId,
    lastEmittedAssistantText: assistantAction && assistantAction.type === 'assistant-text' ? assistantAction.text : null,
    startedThreadIds: locations.startedThreadIds, completedThreadIds: locations.completedThreadIds }),
    state: { precedingTimestampMs: state?.precedingTimestampMs ?? 0, locations: {
      assistant: locations.assistant, pending: [...locations.pending],
      startedThreadIds: [...locations.startedThreadIds], completedThreadIds: [...locations.completedThreadIds],
    } } };
}

function projectCodexTranscriptSemanticLine(stream: CodexExternalTranscriptRolloutStream,
  line: Readonly<{ value: unknown; startOffsetBytes: number; endOffsetBytes: number }>, context: CodexTranscriptSemanticContext) {
  context.state.precedingTimestampMs = readCodexRolloutLineTimestampMs(line.value) ?? context.state.precedingTimestampMs;
  const count = readCodexExternalRollbackCount(line.value);
  if (typeof count === 'number' && count > 0) {
    context.tracker = createCodexRolloutSemanticTracker();
    context.state.locations = emptyCodexTranscriptSemanticLocations();
  }
  const locations = context.state.locations;
  const row = { startOffsetBytes: line.startOffsetBytes, endOffsetBytes: line.endOffsetBytes };
  let emittedAssistant = false;
  const projected = projectLine({ stream, lineStartOffsetBytes: line.startOffsetBytes, lineEndOffsetBytes: line.endOffsetBytes,
    lineValue: line.value, semanticTracker: context.tracker, precedingTimestampMs: context.state.precedingTimestampMs,
    onSemanticAction(action, emittedActions) {
      const emitted = emittedActions.length > 0;
      if (action.type === 'assistant-text') {
        if (emitted) { locations.assistant = row; emittedAssistant = true; }
      } else if (action.type !== 'debug') locations.assistant = null;
      if (action.type === 'collaboration-tool-call' && action.name === 'spawn_agent') {
        locations.pending = [
          ...locations.pending.filter(pending => pending.callId !== action.callId),
          { callId: action.callId, row },
        ];
      }
      if (action.type === 'collaboration-tool-result') locations.pending = locations.pending.filter(pending => pending.callId !== action.callId);
      // Only the canonical tracker decides which lifecycle transitions emit.
      // Copy-on-write on lifecycle transitions makes per-line snapshots O(1).
      for (const normalized of emittedActions) {
        if (normalized.type === 'subagent-spawn') locations.startedThreadIds = [...locations.startedThreadIds, normalized.threadId];
        if (normalized.type === 'subagent-complete') locations.completedThreadIds = [...locations.completedThreadIds, normalized.threadId];
      }
    } });
  if (projected.unsupportedRecord && !emittedAssistant) locations.assistant = null;
  return projected;
}

async function readCodexExternalContentSearchProjection(params: Readonly<{
  streams: readonly CodexExternalTranscriptRolloutStream[];
  progress: CodexContentSearchProgress;
  matchText: (text: string) => string | null;
}> & CodexExternalSessionInvocationBounds) {
  const progress = params.progress;
  const control = params.contentSearchControl!;
  // A native row is indivisible. Commit its semantic facts and location before
  // yielding; native reads and final row verification still observe hard expiry.
  const nativeBounds = { signal: params.signal, deadlineAtMs: params.deadlineAtMs };
  return await withCodexExternalSessionJsonlScannerFileSystem(nativeBounds, async (fileSystem) => {
  const readRow = async (stream: CodexExternalTranscriptRolloutStream, row: ZodInfer<typeof ContentRowLocationSchema>) => {
    const page = await readJsonlFileForwardLines({ filePath: stream.filePath, offsetBytes: row.startOffsetBytes,
      maxBytes: Math.max(1, row.endOffsetBytes - row.startOffsetBytes), maxItems: 1, signal: params.signal,
      fileSystem });
    return page.items.find((line) => line.startOffsetBytes === row.startOffsetBytes && line.endOffsetBytes === row.endOffsetBytes);
  };
  const emptySemantic = emptyCodexTranscriptSemanticLocations;
  const commit = () => progress.phase === 'done' ? control.assertNotYielded() : control.checkWork();
  // Rollback selection comes first, in native reverse order. Its excluded
  // ranges coalesce whole abandoned turns rather than retaining message rows.
  if (progress.phase === 'selection') {
    for (let streamIndex = 0; streamIndex < params.streams.length; streamIndex += 1) {
      const stream = params.streams[streamIndex]!;
      const state = progress.streams[streamIndex]!;
      const compactionFilter = await readCodexCompactionFilterAtBoundary({ ...nativeBounds,
        filePath: stream.filePath, offsetBytes: state.selectionEndOffsetBytes, sourceSizeBytes: state.sizeBytes, fileSystem });
      while (state.selectionEndOffsetBytes > 0) {
        const initialEnd = state.selectionEndOffsetBytes;
        const page = await readJsonlFileBackwardPage({ filePath: stream.filePath, endOffsetBytes: initialEnd,
          maxBytes: Math.max(1, state.sizeBytes), maxItems: Math.max(1, state.sizeBytes), signal: params.signal,
          fileSystem,
          includeMalformedRecords: true,
          onDiagnostic: () => { progress.partial = true; },
          onLine(line, tailOffsetBytes) {
            throwIfCodexExternalSessionInvocationStopped(nativeBounds);
            progress.partial ||= tailOffsetBytes !== null && tailOffsetBytes < initialEnd;
            const projected = projectLine({ stream, lineStartOffsetBytes: line.startOffsetBytes, lineEndOffsetBytes: line.endOffsetBytes,
              lineValue: line.value, semanticTracker: createCodexRolloutSemanticTracker() });
            const count = readCodexExternalRollbackCount(line.value);
            const selected = selectCodexExternalTranscriptRows([{ startOffsetBytes: line.startOffsetBytes, records: [line],
              hasUser: projected.records.some((record) => record.item.raw.role === 'user'), rollbackCount: count }], state.pendingTurns);
            const internal = compactionFilter.isInternalInReverse(line.value);
            const excluded = internal || (typeof count !== 'number' && selected.records.length === 0);
            if (excluded) {
              const previous = state.excluded.at(-1);
              if (previous && state.previousExcluded) previous.startOffsetBytes = line.startOffsetBytes;
              else state.excluded.push({ startOffsetBytes: line.startOffsetBytes, endOffsetBytes: line.endOffsetBytes });
            }
            state.previousExcluded = excluded;
            state.pendingTurns = selected.pendingTurns;
            progress.partial ||= selected.partial || projected.unsupportedRecord;
            state.selectionEndOffsetBytes = line.startOffsetBytes;
            if (progress.streams.every((entry) => entry.selectionEndOffsetBytes === 0)) progress.phase = 'matching';
            commit();
          },
        });
        state.selectionEndOffsetBytes = page.nextEndOffsetBytes;
        progress.partial ||= Boolean(page.diagnostics?.length);
        if (page.reachedStart) break;
        if (page.nextEndOffsetBytes >= initialEnd) { progress.partial = true; state.selectionEndOffsetBytes = 0; break; }
      }
    }
    progress.phase = 'matching';
  }
  while (progress.phase === 'matching' || progress.phase === 'ordinal') {
  for (let streamIndex = 0; streamIndex < params.streams.length; streamIndex += 1) {
    const stream = params.streams[streamIndex]!;
    const state = progress.streams[streamIndex]!;
    if (state.offsetBytes >= state.sizeBytes) continue;
    const context = await restoreCodexTranscriptSemanticContext(stream,
      { precedingTimestampMs: state.precedingTimestampMs, locations: state.semantic }, nativeBounds, fileSystem);
    const excludedRanges = buildMergedSortedExcludedRanges(state.excluded);
    let excludedIndex = 0;
    while (state.offsetBytes < state.sizeBytes) {
      throwIfCodexExternalSessionInvocationStopped(nativeBounds);
      const initialOffsetBytes = state.offsetBytes;
      const page = await readJsonlFileForwardLines({
        filePath: stream.filePath, offsetBytes: state.offsetBytes, maxBytes: Math.max(1, state.sizeBytes), maxItems: Math.max(1, state.sizeBytes), signal: params.signal,
        fileSystem,
        onDiagnostic: () => { progress.partial = true; },
        onLine(line) {
          throwIfCodexExternalSessionInvocationStopped(nativeBounds);
          if (line.value === null && line.rawLine !== 'null' && line.endOffsetBytes === state.sizeBytes) {
            progress.partial = true;
            return;
          }
          state.precedingTimestampMs = readCodexRolloutLineTimestampMs(line.value) ?? state.precedingTimestampMs;
          context.state.precedingTimestampMs = state.precedingTimestampMs;
          const location = { startOffsetBytes: line.startOffsetBytes, endOffsetBytes: line.endOffsetBytes };
          const count = readCodexExternalRollbackCount(line.value);
          if (typeof count === 'number') {
            projectCodexTranscriptSemanticLine(stream, line, context);
          } else {
            while (excludedIndex < excludedRanges.length && excludedRanges[excludedIndex]!.endOffsetBytes <= line.startOffsetBytes) {
              excludedIndex += 1;
            }
            const currentExcluded = excludedIndex < excludedRanges.length ? excludedRanges[excludedIndex] : undefined;
            const isExcluded = currentExcluded !== undefined
              && line.startOffsetBytes >= currentExcluded.startOffsetBytes
              && line.startOffsetBytes < currentExcluded.endOffsetBytes;
            if (!isExcluded) {
              const projected = projectCodexTranscriptSemanticLine(stream, line, context);
              progress.partial ||= projected.unsupportedRecord;
              for (const { item } of projected.records) {
                if (progress.phase === 'matching') {
                  if (params.matchText(transcriptSearchText(item) ?? '') !== null
                    && (!progress.hit || compareTranscriptItemsOldestFirst(item, progress.hit) < 0)) {
                    progress.hit = { streamIndex, row: location, id: item.id, createdAtMs: item.createdAtMs };
                  }
                } else if (progress.hit && compareTranscriptItemsOldestFirst(item, progress.hit) < 0) progress.messageIndex += 1;
              }
            }
          }
          state.semantic = context.state.locations;
          state.offsetBytes = line.endOffsetBytes;
          if (progress.streams.every((entry) => entry.offsetBytes >= entry.sizeBytes)) {
            if (progress.phase === 'ordinal' || !progress.hit) progress.phase = 'done';
          }
          commit();
        },
      });
      progress.partial ||= page.truncated || Boolean(page.diagnostics?.length);
      state.offsetBytes = page.nextOffsetBytes;
      if (page.reachedEnd) break;
      if (page.nextOffsetBytes <= initialOffsetBytes) { progress.partial = true; state.offsetBytes = state.sizeBytes; break; }
    }
  }
  if (!isCodexContentScanComplete(progress)) {
    if (progress.phase === 'ordinal' || !progress.hit) progress.phase = 'done';
    else { progress.phase = 'ordinal'; for (const entry of progress.streams) { entry.offsetBytes = 0; entry.precedingTimestampMs = 0; entry.semantic = emptySemantic(); } }
  }
  }
  const match = progress.hit;
  if (!match) return { records: [], partial: progress.partial };
  // Retained locations/semantic facts do not authorize returned text. Re-decode
  // and re-match the native visible record before constructing its snippet.
  const stream = params.streams[match.streamIndex]!;
  const line = await readRow(stream, match.row);
  const projected = line ? projectLine({ stream, lineStartOffsetBytes: line.startOffsetBytes, lineEndOffsetBytes: line.endOffsetBytes,
    lineValue: line.value, semanticTracker: createCodexRolloutSemanticTracker() }) : null;
  const item = projected?.records.find((record) => record.item.id === match.id)?.item;
  const snippet = item ? params.matchText(transcriptSearchText(item) ?? '') : null;
  if (!item || snippet === null) throw new CodexExternalSessionCandidateSourceChangedError();
  return { records: [{ id: item.id, snippet, messageIndex: progress.messageIndex }], partial: progress.partial };
  });
}

function transcriptSearchText(item: AgentExternalSessionTranscriptItem): string | null {
  const content = item.raw.content;
  return isTranscriptObject(content)
    ? content.type === 'text' && typeof content.text === 'string' ? content.text
      : content.type === 'codex' && 'data' in content && isTranscriptObject(content.data) && content.data.type === 'message' && typeof content.data.message === 'string' ? content.data.message : null
    : null;
}

function isTranscriptObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export async function searchCodexExternalTranscript(params: Readonly<{
  source: CodexExternalSessionSource;
  activeServerDir?: string;
  env: NodeJS.ProcessEnv;
  remoteSessionId: string;
  query: string;
  ripgrep: AgentExternalSessionsInvocation['ripgrep'];
  files?: readonly CodexRolloutFile[];
  progress?: CodexContentSearchProgress;
}> & CodexExternalSessionInvocationBounds): Promise<Readonly<{
  match?: { snippet: string; sourceItemId: string; messageIndex: number };
  partial: boolean;
  unsearchable: boolean;
}>> {
  const files = params.files ?? (await resolveBestHomeWithFiles(params))?.files ?? [];
  const streams = collectTranscriptStreams({ rootSessionId: params.remoteSessionId, rootFamilyFiles: files });
  if (streams.length === 0) return { partial: true, unsearchable: true };
  // Decoding a compressed stream is one indivisible source read. Keep the
  // hard deadline/cancellation, and resume only at the semantic scan's frontier.
  const readBounds = { signal: params.signal, deadlineAtMs: params.deadlineAtMs, logger: params.logger };
  return await withCodexCompressedRolloutReadView(streams, readBounds, readable =>
    searchCodexExternalTranscriptStreams(params, streams, readable));
}

async function searchCodexExternalTranscriptStreams(
  params: Parameters<typeof searchCodexExternalTranscript>[0],
  originals: readonly CodexExternalTranscriptRolloutStream[],
  streams: readonly CodexExternalTranscriptRolloutStream[],
) {
  const nativeBounds = { signal: params.signal, deadlineAtMs: params.deadlineAtMs };
  const readSources = (capturedSizes?: readonly number[]) => Promise.all(streams.map(async (stream, index) => {
    throwIfCodexExternalSessionInvocationStopped(nativeBounds);
    const original = originals[index]!;
    const file = await stat(original.filePath, { bigint: true });
    const sizeBytes = original === stream ? Number(file.size) : (await statFileSize(stream.filePath, nativeBounds) ?? 0);
    const contentFingerprint = await captureContentAnchor(stream.filePath, capturedSizes?.[index] ?? sizeBytes, nativeBounds);
    throwIfCodexExternalSessionInvocationStopped(nativeBounds);
    return { fileRelPath: stream.fileRelPath, sourceIdentity: `${file.dev}:${file.ino}:${file.birthtimeNs}:${file.mtimeNs}:${file.ctimeNs}`, sizeBytes, contentFingerprint };
  }));
  const sources = await readSources(params.progress?.streams.map(stream => stream.sizeBytes));
  // Reuse older-page content anchors and keep the captured end across native
  // appends. New tail bytes make coverage partial; replacement and edits to the
  // captured boundary still invalidate the scan.
  const preservesCapturedSource = (source: typeof sources[number], captured: Readonly<{
    fileRelPath: string; sourceIdentity: string; sizeBytes: number; contentFingerprint: string;
  }>) => source.fileRelPath === captured.fileRelPath
    && source.sizeBytes >= captured.sizeBytes
    && source.contentFingerprint === captured.contentFingerprint
    && source.sourceIdentity.split(':').slice(0, 3).join(':') === captured.sourceIdentity.split(':').slice(0, 3).join(':')
    && (source.sizeBytes > captured.sizeBytes || source.sourceIdentity === captured.sourceIdentity);
  if (params.progress && (params.progress.remoteSessionId !== params.remoteSessionId || params.progress.streams.length !== sources.length
    || sources.some((source, index) => !preservesCapturedSource(source, params.progress!.streams[index]!)))) {
    throw new CodexExternalSessionCandidateSourceChangedError();
  }
  const progress: CodexContentSearchProgress = params.progress ?? { remoteSessionId: params.remoteSessionId, partial: false, phase: 'selection', messageIndex: 0,
    streams: sources.map((source) => {
      if (!source.contentFingerprint) throw new CodexExternalSessionCandidateSourceChangedError();
      return { ...source, contentFingerprint: source.contentFingerprint, offsetBytes: 0, precedingTimestampMs: 0, selectionEndOffsetBytes: source.sizeBytes, pendingTurns: 0, previousExcluded: false, excluded: [],
        semantic: { assistant: null, pending: [], startedThreadIds: [], completedThreadIds: [] } };
    }) };
  progress.partial ||= sources.some((source, index) => source.sizeBytes > progress.streams[index]!.sizeBytes);
  const control = params.contentSearchControl ?? createExternalSessionContentSearchControl(params);
  // A multi-stream transcript has one semantic order; decode all its streams
  // once any stream matches so source ordinals and normalization stay correct.
  try {
    const result = await searchExternalSessionContent({
      // The host's ripgrep receives only Agent-owned native paths. A read view
      // goes directly to the same semantic decoder instead.
      query: params.query, ...(params.progress || originals !== streams ? {} : { paths: streams.map((stream) => stream.filePath) }), ripgrep: params.ripgrep,
      control, isScanComplete: () => progress.phase === 'done',
      decode: async (matchText) => {
        let projection!: Awaited<ReturnType<typeof readCodexExternalContentSearchProjection>>;
        await control.prepare(async () => {
          projection = await readCodexExternalContentSearchProjection({ ...params, contentSearchControl: control, streams, progress, matchText });
          return true;
        });
        return projection;
      },
    });
    const current = await readSources(progress.streams.map(stream => stream.sizeBytes));
    throwIfCodexExternalSessionInvocationStopped(nativeBounds);
    if (current.some((source, index) => !preservesCapturedSource(source, progress.streams[index]!))) throw new CodexExternalSessionCandidateSourceChangedError();
    return { ...result, partial: result.partial || current.some((source, index) => source.sizeBytes > progress.streams[index]!.sizeBytes), unsearchable: false };
  } catch (error) {
    if (error instanceof ExternalSessionContentSearchYield) throw new CodexContentSearchYield(progress);
    throw error;
  }
}

function encodeBackwardCursor(value: CodexBackwardCursor): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

export function decodeCodexExternalBackwardCursor(raw: string | undefined): CodexBackwardCursor | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (record.v === 5 && record.kind === CODEX_BACKWARD_STREAM_VECTOR_CURSOR_KIND) {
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
      const streams = rawStreams.flatMap((entry) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
        const streamRecord = entry as Record<string, unknown>;
        const fileRelPath = typeof streamRecord.fileRelPath === 'string'
          ? streamRecord.fileRelPath.trim()
          : '';
        const physicalGeneration =
          typeof streamRecord.physicalGeneration === 'string'
            ? streamRecord.physicalGeneration.trim()
            : '';
        const endOffsetBytes =
          typeof streamRecord.endOffsetBytes === 'number'
            && Number.isSafeInteger(streamRecord.endOffsetBytes)
            ? streamRecord.endOffsetBytes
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
        const endSubIndex = streamRecord.endSubIndex;
        if (endSubIndex !== undefined && (typeof endSubIndex !== 'number' || !Number.isSafeInteger(endSubIndex) || endSubIndex <= 0)) return [];
        const rollbackTurns = streamRecord.rollbackTurns;
        if (typeof rollbackTurns !== 'number' || !Number.isSafeInteger(rollbackTurns) || rollbackTurns < 0) return [];
        return (
          fileRelPath
          && physicalGeneration
          && Number.isSafeInteger(endOffsetBytes)
          && endOffsetBytes >= 0
          && Number.isSafeInteger(fingerprintOffsetBytes)
          && fingerprintOffsetBytes === endOffsetBytes
          && /^[a-f0-9]{64}$/u.test(contentFingerprint)
        )
          ? [{
              fileRelPath,
              physicalGeneration,
              endOffsetBytes,
              endSubIndex,
              fingerprintOffsetBytes,
              contentFingerprint,
              rollbackTurns,
            }]
          : [];
      });
      if (
        streams.length === 0
        || streams.length !== rawStreams.length
        || new Set(streams.map((entry) => entry.fileRelPath)).size !== streams.length
      ) {
        return null;
      }
      return {
        v: 5,
        kind: CODEX_BACKWARD_STREAM_VECTOR_CURSOR_KIND,
        sourceGeneration,
        streams,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function measureTranscriptItemBytes(item: AgentExternalSessionTranscriptItem): number {
  return Buffer.byteLength(JSON.stringify(item), 'utf8');
}

function compareTranscriptItemsOldestFirst(
  left: Readonly<{ createdAtMs: number; id: string }>,
  right: Readonly<{ createdAtMs: number; id: string }>,
): number {
  if (left.createdAtMs !== right.createdAtMs) return left.createdAtMs - right.createdAtMs;
  return left.id.localeCompare(right.id);
}

function compareRecordsOldestFirst(
  left: CodexProjectedTranscriptRecord,
  right: CodexProjectedTranscriptRecord,
): number {
  return compareTranscriptItemsOldestFirst(left.item, right.item);
}

// This cursor scheme targets a bounded append-oriented rollout recorder contract;
// exact release provenance must be validated separately. These samples are
// continuity evidence for bytes already acknowledged at a cursor watermark, not
// a whole-file integrity commitment or a linearizable snapshot. Re-characterize
// the recorder before relying on this scheme for a non-append-oriented release.
const CURSOR_FINGERPRINT_SAMPLE_BYTES = 4 * 1024;

async function readFileRange(
  file: FileHandle,
  startOffsetBytes: number,
  lengthBytes: number,
  bounds: CodexExternalSessionInvocationBounds,
): Promise<Buffer> {
  throwIfCodexExternalSessionInvocationStopped(bounds);
  if (lengthBytes <= 0) return Buffer.alloc(0);
  const buffer = Buffer.allocUnsafe(lengthBytes);
  const { bytesRead } = await file.read(
    buffer,
    0,
    lengthBytes,
    startOffsetBytes,
  );
  throwIfCodexExternalSessionInvocationStopped(bounds);
  return bytesRead === lengthBytes ? buffer : buffer.subarray(0, bytesRead);
}

async function captureContentAnchor(
  filePath: string,
  fingerprintOffsetBytes: number,
  bounds: CodexExternalSessionInvocationBounds,
): Promise<string | null> {
  throwIfCodexExternalSessionInvocationStopped(bounds);
  if (!Number.isSafeInteger(fingerprintOffsetBytes) || fingerprintOffsetBytes < 0) {
    return null;
  }
  let file: FileHandle | null = null;
  try {
    file = await open(filePath, 'r');
    throwIfCodexExternalSessionInvocationStopped(bounds);
    const sizeBytes = Number((await file.stat({ bigint: true })).size);
    throwIfCodexExternalSessionInvocationStopped(bounds);
    if (
      !Number.isSafeInteger(sizeBytes)
      || sizeBytes < fingerprintOffsetBytes
    ) {
      return null;
    }
    const prefixLength = Math.min(
      CURSOR_FINGERPRINT_SAMPLE_BYTES,
      fingerprintOffsetBytes,
    );
    const boundaryLength = Math.min(
      CURSOR_FINGERPRINT_SAMPLE_BYTES,
      fingerprintOffsetBytes,
    );
    const [prefix, boundary] = await Promise.all([
      readFileRange(file, 0, prefixLength, bounds),
      readFileRange(
        file,
        fingerprintOffsetBytes - boundaryLength,
        boundaryLength,
        bounds,
      ),
    ]);
    if (prefix.length !== prefixLength || boundary.length !== boundaryLength) {
      return null;
    }
    return createHash('sha256')
      .update('codex-rollout-content-boundary-v1\0', 'utf8')
      .update(String(fingerprintOffsetBytes), 'utf8')
      .update(Buffer.from([0]))
      .update(prefix)
      .update(Buffer.from([0]))
      .update(boundary)
      .digest('hex');
  } catch {
    throwIfCodexExternalSessionInvocationStopped(bounds);
    return null;
  } finally {
    await file?.close().catch(() => undefined);
  }
}

async function contentAnchorsMatch(
  entries: readonly Readonly<{
    fileRelPath: string;
    fingerprintOffsetBytes: number;
    contentFingerprint: string;
  }>[],
  streams: readonly CodexExternalTranscriptRolloutStream[],
  bounds: CodexExternalSessionInvocationBounds,
): Promise<boolean> {
  throwIfCodexExternalSessionInvocationStopped(bounds);
  const streamByPath = new Map(
    streams.map((stream) => [stream.fileRelPath, stream] as const),
  );
  return (
    await Promise.all(entries.map(async (entry) => {
      const stream = streamByPath.get(entry.fileRelPath);
      return stream !== undefined
        && await captureContentAnchor(
          stream.filePath,
          entry.fingerprintOffsetBytes,
          bounds,
        ) === entry.contentFingerprint;
    }))
  ).every(Boolean);
}

async function buildStreamVectorCursorFromEntries(
  entries: readonly Readonly<{
    fileRelPath: string;
    nextOffsetBytes: number;
    subIndex?: number;
    fingerprintOffsetBytes?: number;
    semanticState?: CodexTranscriptSemanticCursor;
  }>[],
  identity: CodexSessionRolloutResourceIdentity,
  streams: readonly CodexExternalTranscriptRolloutStream[],
  allowEmpty: boolean,
  bounds: CodexExternalSessionInvocationBounds,
): Promise<string | null> {
  throwIfCodexExternalSessionInvocationStopped(bounds);
  if (!allowEmpty && entries.length === 0) return null;
  const physicalGenerationByPath = new Map(
    identity.streams.map((stream) => [
      stream.fileRelPath,
      stream.physicalGeneration,
    ] as const),
  );
  const streamByPath = new Map(
    streams.map((stream) => [stream.fileRelPath, stream] as const),
  );
  const anchoredEntries = await Promise.all(entries.map(async (entry) => {
    const stream = streamByPath.get(entry.fileRelPath);
    const nextOffsetBytes = Math.max(0, Math.trunc(entry.nextOffsetBytes));
    const fingerprintOffsetBytes = Math.max(
      nextOffsetBytes,
      Math.trunc(entry.fingerprintOffsetBytes ?? nextOffsetBytes),
    );
    const contentFingerprint = stream
      ? await captureContentAnchor(stream.filePath, fingerprintOffsetBytes, bounds)
      : null;
    return contentFingerprint
      ? {
          fileRelPath: entry.fileRelPath,
          physicalGeneration: physicalGenerationByPath.get(entry.fileRelPath) ?? 'missing',
          nextOffsetBytes,
          subIndex: Math.max(0, Math.trunc(entry.subIndex ?? 0)),
          fingerprintOffsetBytes,
          contentFingerprint,
          ...(entry.semanticState ? { semanticState: entry.semanticState } : {}),
        }
      : null;
  }));
  if (anchoredEntries.some((entry) => entry === null)) return null;
  return encodeCodexExternalForwardCursor({
    v: 7,
    kind: CODEX_FORWARD_STREAM_VECTOR_CURSOR_KIND,
    sourceGeneration: identity.sourceGeneration,
    streams: anchoredEntries
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      .sort((left, right) => left.fileRelPath.localeCompare(right.fileRelPath)),
  });
}

async function buildBackwardCursorFromEntries(
  entries: readonly Readonly<{
    fileRelPath: string;
    endOffsetBytes: number;
    endSubIndex?: number;
    rollbackTurns?: number;
  }>[],
  identity: CodexSessionRolloutResourceIdentity,
  streams: readonly CodexExternalTranscriptRolloutStream[],
  bounds: CodexExternalSessionInvocationBounds,
): Promise<string | null> {
  throwIfCodexExternalSessionInvocationStopped(bounds);
  const physicalGenerationByPath = new Map(
    identity.streams.map((stream) => [
      stream.fileRelPath,
      stream.physicalGeneration,
    ] as const),
  );
  const streamByPath = new Map(
    streams.map((stream) => [stream.fileRelPath, stream] as const),
  );
  const anchoredEntries = await Promise.all(entries.map(async (entry) => {
    const stream = streamByPath.get(entry.fileRelPath);
    const endOffsetBytes = Math.max(0, Math.trunc(entry.endOffsetBytes));
    const contentFingerprint = stream
      ? await captureContentAnchor(stream.filePath, endOffsetBytes, bounds)
      : null;
    return contentFingerprint
      ? {
          fileRelPath: entry.fileRelPath,
          physicalGeneration: physicalGenerationByPath.get(entry.fileRelPath) ?? 'missing',
          endOffsetBytes,
          endSubIndex: entry.endSubIndex,
          fingerprintOffsetBytes: endOffsetBytes,
          contentFingerprint,
          rollbackTurns: entry.rollbackTurns ?? 0,
        }
      : null;
  }));
  if (anchoredEntries.some((entry) => entry === null)) return null;
  return encodeBackwardCursor({
    v: 5,
    kind: CODEX_BACKWARD_STREAM_VECTOR_CURSOR_KIND,
    sourceGeneration: identity.sourceGeneration,
    streams: anchoredEntries
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      .sort((left, right) => left.fileRelPath.localeCompare(right.fileRelPath)),
  });
}

async function statFileSize(
  filePath: string,
  bounds: CodexExternalSessionInvocationBounds,
): Promise<number | null> {
  throwIfCodexExternalSessionInvocationStopped(bounds);
  try {
    const size = Math.max(0, Math.trunc((await stat(filePath)).size));
    throwIfCodexExternalSessionInvocationStopped(bounds);
    return size;
  } catch {
    throwIfCodexExternalSessionInvocationStopped(bounds);
    return null;
  }
}

async function buildTailCursorFromStreams(
  streams: readonly CodexExternalTranscriptRolloutStream[],
  identity: CodexSessionRolloutResourceIdentity,
  bounds: CodexExternalSessionInvocationBounds,
): Promise<string | null> {
  const entries = await Promise.all(streams.map(async (stream) => ({
    fileRelPath: stream.fileRelPath,
    nextOffsetBytes: await statFileSize(stream.filePath, bounds) ?? 0,
    subIndex: 0,
  })));
  return await buildStreamVectorCursorFromEntries(
    entries,
    identity,
    streams,
    false,
    bounds,
  );
}

type CodexForwardContinuityCursor = Readonly<{
  sourceGeneration: readonly string[];
  streams: readonly Readonly<{
    fileRelPath: string;
    physicalGeneration: string;
    nextOffsetBytes: number;
  }>[];
}>;

function sourceGenerationMatches(
  cursor: CodexForwardContinuityCursor,
  current: CodexSessionRolloutResourceIdentity,
): boolean {
  return cursor.sourceGeneration.length === current.sourceGeneration.length
    && cursor.sourceGeneration.every(
      (generation, index) => generation === current.sourceGeneration[index],
    );
}

async function priorStreamsCanContinue(
  cursor: CodexForwardContinuityCursor,
  current: CodexSessionRolloutResourceIdentity,
  streams: readonly CodexExternalTranscriptRolloutStream[],
  bounds: CodexExternalSessionInvocationBounds,
): Promise<boolean> {
  throwIfCodexExternalSessionInvocationStopped(bounds);
  if (
    new Set(current.streams.map((stream) => stream.fileRelPath)).size
      !== current.streams.length
    || new Set(streams.map((stream) => stream.fileRelPath)).size
      !== streams.length
  ) {
    return false;
  }
  const currentByPath = new Map(
    current.streams.map((stream) => [stream.fileRelPath, stream] as const),
  );
  const liveStreamsByPath = new Map(
    streams.map((stream) => [stream.fileRelPath, stream] as const),
  );
  return (await Promise.all(cursor.streams.map(async (cursorStream) => {
    const currentStream = currentByPath.get(cursorStream.fileRelPath);
    const liveStream = liveStreamsByPath.get(cursorStream.fileRelPath);
    if (
      !currentStream
      || !liveStream
      || currentStream.physicalGeneration !== cursorStream.physicalGeneration
    ) {
      return false;
    }
    const size = await statFileSize(liveStream.filePath, bounds);
    return size !== null && size >= cursorStream.nextOffsetBytes;
  }))).every(Boolean);
}

async function resourceIdentityCanContinue(
  cursor: CodexForwardContinuityCursor,
  current: CodexSessionRolloutResourceIdentity,
  streams: readonly CodexExternalTranscriptRolloutStream[],
  bounds: CodexExternalSessionInvocationBounds,
): Promise<boolean> {
  if (
    !sourceGenerationMatches(cursor, current)
    || cursor.streams.length !== current.streams.length
  ) {
    return false;
  }
  return await priorStreamsCanContinue(cursor, current, streams, bounds);
}

async function resourceIdentityHasContinuousMembershipGrowth(
  cursor: CodexForwardContinuityCursor,
  current: CodexSessionRolloutResourceIdentity,
  streams: readonly CodexExternalTranscriptRolloutStream[],
  bounds: CodexExternalSessionInvocationBounds,
): Promise<boolean> {
  if (
    !sourceGenerationMatches(cursor, current)
    || current.streams.length <= cursor.streams.length
  ) {
    return false;
  }
  return await priorStreamsCanContinue(cursor, current, streams, bounds);
}

function resourceIdentityMatches(
  cursor: Readonly<{
    sourceGeneration: readonly string[];
    streams: readonly Readonly<{
      fileRelPath: string;
      physicalGeneration: string;
    }>[];
  }>,
  current: CodexSessionRolloutResourceIdentity,
): boolean {
  if (
    cursor.sourceGeneration.length !== current.sourceGeneration.length
    || cursor.sourceGeneration.some(
      (generation, index) => generation !== current.sourceGeneration[index],
    )
    || cursor.streams.length !== current.streams.length
  ) {
    return false;
  }
  const cursorStreams = [...cursor.streams].sort((left, right) =>
    left.fileRelPath.localeCompare(right.fileRelPath),
  );
  return current.streams.every((stream, index) => {
    const cursorStream = cursorStreams[index];
    return cursorStream?.fileRelPath === stream.fileRelPath
      && cursorStream.physicalGeneration === stream.physicalGeneration;
  });
}

function selectRecordsWithinAggregateBudget(
  records: readonly CodexProjectedTranscriptRecord[],
  params: Readonly<{
    maxBytes: number;
    maxItems: number;
    direction: 'oldest' | 'newest';
  }>,
): CodexProjectedTranscriptRecord[] {
  const ordered = params.direction === 'oldest' ? records : [...records].reverse();
  const selected: CodexProjectedTranscriptRecord[] = [];
  let usedBytes = 0;
  for (const record of ordered) {
    const itemBytes = measureTranscriptItemBytes(record.item);
    if (
      selected.length > 0
      && (
        selected.length >= params.maxItems
        || usedBytes + itemBytes > params.maxBytes
      )
    ) {
      break;
    }
    selected.push(record);
    usedBytes += itemBytes;
    if (selected.length >= params.maxItems || usedBytes >= params.maxBytes) break;
  }
  return params.direction === 'oldest' ? selected : selected.reverse();
}

function projectLine(params: Readonly<{
  stream: CodexExternalTranscriptRolloutStream;
  lineStartOffsetBytes: number;
  lineEndOffsetBytes: number;
  lineValue: unknown;
  semanticTracker: ReturnType<typeof createCodexRolloutSemanticTracker>;
  precedingTimestampMs?: number;
  onSemanticAction?: (action: ReturnType<typeof projectCodexRolloutRecord>['actions'][number], emitted: ReturnType<ReturnType<typeof createCodexRolloutSemanticTracker>['consume']>) => void;
}>): Readonly<{
  records: readonly CodexProjectedTranscriptRecord[];
  knownNonTranscriptRecord: boolean;
  unsupportedRecord: boolean;
}> {
  const rollbackCount = readCodexExternalRollbackCount(params.lineValue);
  if (typeof rollbackCount === 'number') return { records: [], knownNonTranscriptRecord: true, unsupportedRecord: false };
  const rolloutRecord = projectCodexRolloutRecord(params.lineValue, { debug: true });
  const unsupportedRecord = rollbackCount === null || rolloutRecord.disposition === 'unsupported';
  if (unsupportedRecord) params.semanticTracker.breakAssistantEcho();
  const normalizedActions = rolloutRecord.actions.flatMap((action) => {
    const emitted = params.semanticTracker.consume(action);
    params.onSemanticAction?.(action, emitted);
    return emitted;
  });
  const mappedItems = mapCodexRolloutLineToExternalMessages({
    fileRelPath: params.stream.fileRelPath,
    lineStartOffsetBytes: params.lineStartOffsetBytes,
    lineValue: params.lineValue,
    actions: normalizedActions,
    unsupportedRecord,
    precedingTimestampMs: params.precedingTimestampMs,
    sidechainId: params.stream.sidechainId,
  });
  const safeItems = mappedItems.flatMap((item) => (
    isCodexExternalSessionLinkDataValue(item.raw, new Set())
      ? [{
          id: item.id,
          createdAtMs: item.createdAtMs,
          ...(item.localId !== undefined ? { localId: item.localId } : {}),
          sidechainId: params.stream.sidechainId,
          ...(item.messageRole !== undefined ? { messageRole: item.messageRole } : {}),
          raw: item.raw,
        }]
      : []
  ));
  return {
    records: safeItems.map((item, subIndex) => ({
      item,
      streamId: params.stream.fileRelPath,
      lineStartOffsetBytes: params.lineStartOffsetBytes,
      lineEndOffsetBytes: params.lineEndOffsetBytes,
      subIndex,
      lineRecordCount: safeItems.length,
    })),
    knownNonTranscriptRecord: !unsupportedRecord && rolloutRecord.disposition === 'known',
    unsupportedRecord,
  };
}

function readCodexExternalRollbackCount(value: unknown): number | null | undefined {
  const envelope = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  const payload = envelope?.payload && typeof envelope.payload === 'object' && !Array.isArray(envelope.payload) ? envelope.payload as Record<string, unknown> : null;
  if (envelope?.type !== 'event_msg' || payload?.type !== 'thread_rolled_back') return undefined;
  const count = payload.num_turns;
  return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : null;
}

async function readPrecedingCodexRolloutTimestamp(params: Readonly<{
  stream: CodexExternalTranscriptRolloutStream;
  beforeOffsetBytes: number;
  maxBytes: number;
  fileSystem?: JsonlScannerFileSystem;
}> & CodexExternalSessionInvocationBounds): Promise<number> {
  const scan = async (fileSystem: JsonlScannerFileSystem | undefined): Promise<number> => {
    let endOffsetBytes = params.beforeOffsetBytes;
    while (endOffsetBytes > 0) {
      throwIfCodexExternalSessionInvocationStopped(params);
      const page = await readJsonlFileBackwardPage({ filePath: params.stream.filePath, endOffsetBytes,
        maxBytes: params.maxBytes, maxItems: params.maxBytes, signal: params.signal,
        fileSystem });
      for (let index = page.items.length - 1; index >= 0; index -= 1) {
        const timestampMs = readCodexRolloutLineTimestampMs(page.items[index]!.value);
        if (timestampMs !== null) return timestampMs;
      }
      if (page.reachedStart || page.nextEndOffsetBytes >= endOffsetBytes) return 0;
      endOffsetBytes = page.nextEndOffsetBytes;
    }
    return 0;
  };
  return params.fileSystem !== undefined
    ? await scan(params.fileSystem)
    : await withCodexExternalSessionJsonlScannerFileSystem(params, scan);
}

function collectTranscriptStreams(params: Readonly<{
  rootSessionId: string;
  rootFamilyFiles: readonly CodexRolloutFile[];
}>): readonly CodexExternalTranscriptRolloutStream[] {
  return params.rootFamilyFiles.map((file) => ({
      ...file,
      fileRelPath: resolveCodexLogicalRolloutPath(file.fileRelPath),
      sidechainId: file.rootSessionId === params.rootSessionId
        && file.sessionId
        && file.sessionId !== params.rootSessionId
        ? file.sessionId
        : null,
    })).sort((left, right) =>
    left.sortMs - right.sortMs
    || left.mtimeMs - right.mtimeMs
    || left.fileRelPath.localeCompare(right.fileRelPath),
  );
}

async function resolveBestHomesWithFiles(params: Readonly<{
  source: CodexExternalSessionSource;
  activeServerDir?: string;
  env: NodeJS.ProcessEnv;
  remoteSessionIds: readonly string[];
}> & CodexExternalSessionInvocationBounds): Promise<ReadonlyMap<string, BestCodexHomeWithFiles>> {
  throwIfCodexExternalSessionInvocationStopped(params);
  const bestById = new Map<string, BestCodexHomeWithFiles>();
  if (params.remoteSessionIds.length === 0) return bestById;
  const entries = await resolveHomeEntries({
    source: params.source,
    activeServerDir: params.activeServerDir,
    env: params.env,
    signal: params.signal,
    deadlineAtMs: params.deadlineAtMs,
    onProgress: params.onProgress,
    preparation: params.preparation,
  });
  throwIfCodexExternalSessionInvocationStopped(params);
  if (params.source.rolloutPath) {
    const entry = entries[0];
    const remoteSessionId = params.remoteSessionIds[0];
    if (!entry || !remoteSessionId || params.remoteSessionIds.length !== 1) return bestById;
    const recorded = await readRecordedCodexRollout({ ...params,
      codexHome: entry.codexHome, rolloutPath: params.source.rolloutPath, remoteSessionId });
    if (recorded) bestById.set(remoteSessionId, { ...entry, files: [recorded.file] });
    return bestById;
  }
  const bestLatestMtimeById = new Map<string, number>();
  for (const entry of entries) {
    throwIfCodexExternalSessionInvocationStopped(params);
    const inventory = await inventoryCodexRootSessionRolloutFiles({
      codexHome: entry.codexHome,
      observationInventory: params.observation
        ? codexRolloutObservationInventories.observe(entry.codexHome, params.observation.lifetime)
        : codexRolloutObservationInventories.read(entry.codexHome),
      remoteSessionIds: params.remoteSessionIds,
      changedFiles: params.observation?.changedFiles,
      signal: params.signal ?? new AbortController().signal,
      deadlineAtMs: params.deadlineAtMs,
      onProgress: params.onProgress,
      preparation: params.preparation,
    });
    throwIfCodexExternalSessionInvocationStopped(params);
    for (const { remoteSessionId, files } of inventory.requested) {
      if (files.length === 0) continue;
      const latestMtimeMs = Math.max(...files.map((file) => file.mtimeMs));
      if (latestMtimeMs > (bestLatestMtimeById.get(remoteSessionId) ?? -1)) {
        bestLatestMtimeById.set(remoteSessionId, latestMtimeMs);
        bestById.set(remoteSessionId, { codexHome: entry.codexHome, source: entry.source, files });
      }
    }
  }
  return bestById;
}

async function resolveBestHomeWithFiles(params: Readonly<{
  source: CodexExternalSessionSource;
  activeServerDir?: string;
  env: NodeJS.ProcessEnv;
  remoteSessionId: string;
}> & CodexExternalSessionInvocationBounds): Promise<BestCodexHomeWithFiles | null> {
  return (await resolveBestHomesWithFiles({ ...params, remoteSessionIds: [params.remoteSessionId] })).get(params.remoteSessionId) ?? null;
}

/** One canonical root-family inventory shared by the selected content page. */
export async function resolveCodexExternalTranscriptFiles(params: Readonly<{
  source: CodexExternalSessionSource;
  activeServerDir?: string;
  env: NodeJS.ProcessEnv;
  remoteSessionIds: readonly string[];
}> & CodexExternalSessionInvocationBounds): Promise<ReadonlyMap<string, readonly CodexRolloutFile[]>> {
  const homes = await resolveBestHomesWithFiles(params);
  return new Map([...homes].map(([remoteSessionId, home]) => [remoteSessionId, home.files]));
}

async function resolveTranscriptStreams(params: Readonly<{
  source: CodexExternalSessionSource;
  activeServerDir?: string;
  env: NodeJS.ProcessEnv;
  remoteSessionId: string;
}> & CodexExternalSessionInvocationBounds): Promise<Readonly<{
  bestHome: BestCodexHomeWithFiles | null;
  streams: readonly CodexExternalTranscriptRolloutStream[];
  resourceIdentity: CodexSessionRolloutResourceIdentity | null;
}>> {
  throwIfCodexExternalSessionInvocationStopped(params);
  const bestHome = await resolveBestHomeWithFiles(params);
  throwIfCodexExternalSessionInvocationStopped(params);
  if (!bestHome) {
    return { bestHome: null, streams: [], resourceIdentity: null };
  }
  const streams = collectTranscriptStreams({
    rootSessionId: params.remoteSessionId,
    rootFamilyFiles: bestHome.files,
  });
  throwIfCodexExternalSessionInvocationStopped(params);
  return {
    bestHome,
    streams,
    resourceIdentity: await describeCodexRolloutFileSetResourceIdentity({
      codexHome: bestHome.codexHome,
      files: streams,
      signal: params.signal,
      deadlineAtMs: params.deadlineAtMs,
      onProgress: params.onProgress,
      preparation: params.preparation,
    }),
  };
}

async function readCodexNativeOrPreviewTranscript(
  params: Parameters<typeof pageCodexExternalSessionTranscript>[0],
  selection: Awaited<ReturnType<typeof resolveTranscriptStreams>>,
  follow: boolean,
): Promise<CodexExternalSessionTranscriptSourcePage | null> {
  const nativeCursor = decodeCodexNativeTranscriptCursor(params.cursor);
  const releasedForward = params.cursor ? decodeCodexExternalForwardCursor(params.cursor) : null;
  if (params.source.rolloutPath && selection.streams.length === 0) {
    if (!follow) throw new CodexExternalTranscriptSourceUnavailableError();
    return { items: [], nextCursor: null, tailCursor: null, truncated: false, readAfterOutcome: 'source_unavailable' };
  }
  // A rollout cursor identifies an existing file-backed conversation. Absence
  // after a complete inventory is removal, not a switch to native API history.
  const rolloutCursor = decodeCodexExternalBackwardCursor(params.cursor) !== null || releasedForward?.v === 7;
  if (rolloutCursor && !selection.streams.length) {
    if (!follow) throw new CodexExternalTranscriptSourceUnavailableError();
    return { items: [], nextCursor: null, tailCursor: null, truncated: false, readAfterOutcome: 'source_unavailable' };
  }
  const rolloutHit = !follow && !nativeCursor && params.sourceItemId !== undefined && selection.streams
    .some(stream => isCodexRolloutTranscriptItemFromFile(params.sourceItemId, stream.fileRelPath));
  if (rolloutCursor && !rolloutHit) return null;
  const metadata = nativeCursor ? [] : await Promise.all(selection.streams
    .map(stream => readCodexSessionMetaFromRollout(stream.filePath, params)));
  const hasPaginatedRollout = metadata.some(value => value?.history_mode === 'paginated');
  if (rolloutHit && hasPaginatedRollout) return pageSelectedCodexRolloutTranscript(params, selection, true);
  if (rolloutCursor) return null;
  const hasSelfContainedRolloutHistory = metadata.length > 0 && metadata.every(value => {
    if (!value) return false;
    const id = readExactCodexProviderSessionId(value.id);
    // Discovery also matches filenames. Require the recorded identity before
    // treating those bytes as a complete copy of this thread or its family.
    return id !== null && (isMatchingCodexRolloutIdentity(id, params.remoteSessionId)
      || isMatchingCodexRolloutIdentity(value.session_id, params.remoteSessionId))
      && isCodexRolloutHistorySelfContained(value);
  });
  if (!hasPaginatedRollout && hasSelfContainedRolloutHistory) return null;
  if (!nativeCursor && params.cursor && params.cursor !== 'tail' && !follow) {
    return { items: [], nextCursor: null, tailCursor: null, truncated: true, hasMore: false };
  }
  const homes = await resolveHomeEntries(params);
  const selected = nativeCursor ? homes.filter(home => home.codexHome === nativeCursor.home)
    : selection.bestHome ? homes.filter(home => home.codexHome === selection.bestHome!.codexHome) : homes;
  if (!params.exec || !selected.length) throw new Error('Codex native history is unavailable');
  let failure: unknown = new Error('Codex native history is unavailable');
  for (const home of selected) {
    let client: Awaited<ReturnType<typeof createCodexNativeAppServerClient>> | undefined;
    try {
      throwIfCodexExternalSessionInvocationStopped(params);
      const requestOptions = () => ({ signal: params.signal,
        ...(params.deadlineAtMs === undefined ? {} : { timeoutMs: Math.max(1, params.deadlineAtMs - Date.now()) }) });
      const env = { ...process.env, ...params.env };
      const runtimeStore = await resolveCodexRuntimeStore({ env, codexHome: home.codexHome, home: home.source.home, cwd: process.cwd() });
      const processEnv = { ...env, ...runtimeStore.environment };
      client = await createCodexNativeAppServerClient({ exec: params.exec, logger: params.logger, processEnv, runtimeStore, signal: params.signal,
        // History belongs to the selected native store, not a live Agent's
        // control socket. The runtime owns binary resolution and this client.
        transport: { kind: 'stdio' }, initializeRequestOptions: requestOptions() });
      const activeClient = client;
      const page = await pageCodexNativeTranscript({ ...params, hasPaginatedRollout, home: home.codexHome,
        sqliteHome: runtimeStore.sqliteHome ?? await activeClient.readRuntimeSqliteHome?.(requestOptions()),
        client: { request: (method, value) => {
          throwIfCodexExternalSessionInvocationStopped(params);
          return activeClient.request(method, value, requestOptions());
        } }, cursor: nativeCursor ? params.cursor : undefined,
        direction: follow ? 'newer' : 'older', tailOnly: follow && !nativeCursor });
      throwIfCodexExternalSessionInvocationStopped(params);
      if (params.cursor && params.cursor !== 'tail' && !nativeCursor) return { ...page, items: [], truncated: true,
        ...(follow ? { readAfterOutcome: 'gap_or_cursor_expired' as const } : {}) };
      return page;
    } catch (error) {
      throwIfCodexExternalSessionInvocationStopped(params);
      failure = error;
    }
    finally { await client?.dispose(); }
  }
  if ((!params.cursor || params.cursor === 'tail') && hasSelfContainedRolloutHistory) return null;
  throw failure;
}

export async function pageCodexExternalSessionTranscript(params: Readonly<{
  source: CodexExternalSessionSource;
  activeServerDir?: string;
  env: NodeJS.ProcessEnv;
  exec?: ExecService;
  remoteSessionId: string;
  sourceItemId?: string;
  direction: 'older' | 'newer';
  cursor?: string;
  maxBytes: number;
  maxItems: number;
}> & CodexExternalSessionInvocationBounds): Promise<CodexExternalSessionTranscriptSourcePage> {
  throwIfCodexExternalSessionInvocationStopped(params);
  const selection = await resolveTranscriptStreams(params);
  const page = await readCodexNativeOrPreviewTranscript(params, selection, false);
  return page ?? await pageSelectedCodexRolloutTranscript(params, selection);
}

async function pageSelectedCodexRolloutTranscript(
  params: Parameters<typeof pageCodexExternalSessionTranscript>[0],
  selection: Awaited<ReturnType<typeof resolveTranscriptStreams>>,
  paginatedPreview = false,
): Promise<CodexExternalSessionTranscriptSourcePage> {
  return await withCodexCompressedRolloutReadView(selection.streams, params, streams =>
    pageCodexRolloutTranscript(params, streams, selection.resourceIdentity, paginatedPreview));
}

async function pageCodexRolloutTranscript(
  params: Parameters<typeof pageCodexExternalSessionTranscript>[0],
  streams: readonly CodexExternalTranscriptRolloutStream[],
  resourceIdentity: CodexSessionRolloutResourceIdentity | null,
  paginatedPreview: boolean,
): Promise<CodexExternalSessionTranscriptSourcePage> {
  throwIfCodexExternalSessionInvocationStopped(params);
  const tailCursor = resourceIdentity && !paginatedPreview
    ? await buildTailCursorFromStreams(streams, resourceIdentity, params)
    : null;
  if (params.direction !== 'older') {
    return { items: [], nextCursor: null, tailCursor, hasMore: false, truncated: false };
  }

  const decoded = decodeCodexExternalBackwardCursor(params.cursor);
  if (params.cursor && (
    !decoded
    || !resourceIdentity
    || !resourceIdentityMatches(decoded, resourceIdentity)
    || !await contentAnchorsMatch(decoded.streams, streams, params)
  )) {
    return {
      items: [],
      nextCursor: null,
      tailCursor,
      hasMore: false,
      truncated: true,
    };
  }
  const maxBytes = Math.max(1, Math.trunc(params.maxBytes));
  const maxItems = Math.max(1, Math.trunc(params.maxItems));
  const candidateRecords: CodexProjectedTranscriptRecord[] = [];
  const nextEnds: Array<{ fileRelPath: string; endOffsetBytes: number }> = [];
  const rollbackStates = new Map<string, Readonly<{ initial: number; final: number; byOffset: ReadonlyMap<number, number> }>>();
  const originalEnds = new Map<string, number>();
  const scannedToStreamStart = new Set<string>();
  const unsupportedItemIds = new Set<string>();
  const sourceDiagnostics: JsonlSourceDiagnostic[] = [];

  const cursorStreamByPath = new Map(
    decoded
      ? decoded.streams.map((entry) => [entry.fileRelPath, entry] as const)
      : [],
  );

  const scanOutcome = await withCodexExternalSessionJsonlScannerFileSystem(params, async (fileSystem) => {
    type StreamScanResult =
      | Readonly<{ kind: 'truncated' }>
      | Readonly<{ kind: 'empty'; fileRelPath: string; endOffsetBytes: number }>
      | Readonly<{
        kind: 'scanned';
        fileRelPath: string;
        originalEndOffsetBytes: number;
        nextEndOffsetBytes: number;
        reachedStart: boolean;
        diagnostics: readonly JsonlSourceDiagnostic[];
        rollbackState: Readonly<{ initial: number; final: number; byOffset: ReadonlyMap<number, number> }>;
        records: readonly CodexProjectedTranscriptRecord[];
        unsupportedIds: readonly string[];
      }>;

    let sawTruncated = false;
    const perStream = await mapCodexExternalSessionWorkWithConcurrency(
      streams,
      CODEX_TRANSCRIPT_STREAM_CONCURRENCY,
      async (stream): Promise<StreamScanResult> => {
        if (sawTruncated) return { kind: 'truncated' };
        throwIfCodexExternalSessionInvocationStopped(params);
        const fileSize = await statFileSize(stream.filePath, params) ?? 0;
        const cursorStream = cursorStreamByPath.get(stream.fileRelPath);
        const endOffsetBytes = Math.min(fileSize, cursorStream?.endOffsetBytes ?? fileSize);
        const endSubIndex = cursorStream?.endSubIndex;
        const initial = cursorStream?.rollbackTurns ?? 0;
        if (endOffsetBytes <= 0) {
          return { kind: 'empty', fileRelPath: stream.fileRelPath, endOffsetBytes };
        }
        const page = await readJsonlFileBackwardPage({
          filePath: stream.filePath,
          endOffsetBytes,
          maxBytes,
          maxItems: maxItems * 2,
          includeMalformedRecords: true,
          signal: params.signal,
          fileSystem,
        });
        throwIfCodexExternalSessionInvocationStopped(params);
        if (!page.reachedStart && page.nextEndOffsetBytes >= endOffsetBytes) {
          sawTruncated = true;
          return { kind: 'truncated' };
        }

        const semanticTracker = createCodexRolloutSemanticTracker();
        const compactionFilter = await readCodexCompactionFilterAtBoundary({ ...params,
          filePath: stream.filePath, offsetBytes: endOffsetBytes, sourceSizeBytes: fileSize, fileSystem });
        const internalOffsets = new Set<number>();
        for (let index = page.items.length - 1; index >= 0; index -= 1) {
          const line = page.items[index]!;
          if (compactionFilter.isInternalInReverse(line.value)) internalOffsets.add(line.startOffsetBytes);
        }
        const rows: CodexProjectionRow<CodexProjectedTranscriptRecord>[] = [];
        const streamUnsupportedIds: string[] = [];
        let precedingTimestampMs = page.items[0] && readCodexRolloutLineTimestampMs(page.items[0].value) === null && !page.reachedStart
          ? await readPrecedingCodexRolloutTimestamp({ ...params, stream, beforeOffsetBytes: page.items[0].startOffsetBytes, maxBytes, fileSystem })
          : 0;
        for (const line of page.items) {
          throwIfCodexExternalSessionInvocationStopped(params);
          precedingTimestampMs = readCodexRolloutLineTimestampMs(line.value) ?? precedingTimestampMs;
          if (internalOffsets.has(line.startOffsetBytes)) continue;
          const projected = projectLine({
            stream,
            lineStartOffsetBytes: line.startOffsetBytes,
            lineEndOffsetBytes: line.endOffsetBytes,
            lineValue: line.value,
            semanticTracker,
            precedingTimestampMs,
          });
          if (projected.unsupportedRecord) {
            for (const record of projected.records) streamUnsupportedIds.push(record.item.id);
          }
          rows.push({ startOffsetBytes: line.startOffsetBytes, records: projected.records, hasUser: projected.records.some((record) => record.item.raw.role === 'user'), rollbackCount: readCodexExternalRollbackCount(line.value) });
        }
        const selected = selectCodexExternalTranscriptRows(rows, initial);
        return {
          kind: 'scanned',
          fileRelPath: stream.fileRelPath,
          originalEndOffsetBytes: endOffsetBytes,
          nextEndOffsetBytes: page.nextEndOffsetBytes,
          reachedStart: page.reachedStart,
          diagnostics: page.diagnostics ?? [],
          rollbackState: { initial, final: selected.pendingTurns, byOffset: selected.rollbackTurnsByOffset },
          records: endSubIndex === undefined ? selected.records : selected.records.filter(record =>
            record.lineEndOffsetBytes !== endOffsetBytes || record.subIndex < endSubIndex),
          unsupportedIds: streamUnsupportedIds,
        };
      },
      params,
    );

    for (const outcome of perStream) {
      if (outcome.kind === 'truncated') {
        return { items: [], nextCursor: null, tailCursor, hasMore: false, truncated: true } satisfies CodexExternalSessionTranscriptSourcePage;
      }
      if (outcome.kind === 'empty') {
        originalEnds.set(outcome.fileRelPath, outcome.endOffsetBytes);
        continue;
      }
      originalEnds.set(outcome.fileRelPath, outcome.originalEndOffsetBytes);
      sourceDiagnostics.push(...outcome.diagnostics);
      nextEnds.push({ fileRelPath: outcome.fileRelPath, endOffsetBytes: outcome.nextEndOffsetBytes });
      if (outcome.reachedStart) scannedToStreamStart.add(outcome.fileRelPath);
      for (const id of outcome.unsupportedIds) unsupportedItemIds.add(id);
      rollbackStates.set(outcome.fileRelPath, outcome.rollbackState);
      candidateRecords.push(...outcome.records);
    }
    return null;
  });
  if (scanOutcome) return scanOutcome;

  candidateRecords.sort(compareRecordsOldestFirst);
  const selected = selectRecordsWithinAggregateBudget(candidateRecords, {
    maxBytes,
    maxItems,
    direction: 'newest',
  });
  const oldestSelectedByStream = new Map<string, CodexProjectedTranscriptRecord>();
  for (const record of selected) {
    const oldest = oldestSelectedByStream.get(record.streamId);
    if (!oldest || record.lineStartOffsetBytes < oldest.lineStartOffsetBytes
      || (record.lineStartOffsetBytes === oldest.lineStartOffsetBytes && record.subIndex < oldest.subIndex)) {
      oldestSelectedByStream.set(record.streamId, record);
    }
  }
  const scannedEndByStream = new Map(
    nextEnds.map((entry) => [entry.fileRelPath, entry.endOffsetBytes] as const),
  );
  const oldestCandidateStartByStream = new Map<string, number>();
  for (const record of candidateRecords) {
    const prior = oldestCandidateStartByStream.get(record.streamId);
    if (prior === undefined || record.lineStartOffsetBytes < prior) {
      oldestCandidateStartByStream.set(record.streamId, record.lineStartOffsetBytes);
    }
  }
  const continuationEnds = streams.map((stream) => {
    const oldest = oldestSelectedByStream.get(stream.fileRelPath);
    const state = rollbackStates.get(stream.fileRelPath);
    if (oldest) {
      // Keep the boundary row readable until all of its projections have been returned.
      const endSubIndex = oldest.subIndex > 0 ? oldest.subIndex : undefined;
      return {
        fileRelPath: stream.fileRelPath,
        endOffsetBytes: endSubIndex === undefined ? oldest.lineStartOffsetBytes : oldest.lineEndOffsetBytes,
        endSubIndex,
        rollbackTurns: state?.byOffset.get(oldest.lineStartOffsetBytes) ?? 0,
      };
    }
    if (oldestCandidateStartByStream.has(stream.fileRelPath)) {
      return {
        fileRelPath: stream.fileRelPath,
        endOffsetBytes: originalEnds.get(stream.fileRelPath) ?? 0,
        endSubIndex: cursorStreamByPath.get(stream.fileRelPath)?.endSubIndex,
        rollbackTurns: state?.initial ?? 0,
      };
    }
    return {
      fileRelPath: stream.fileRelPath,
      endOffsetBytes: scannedEndByStream.get(stream.fileRelPath) ?? 0,
      rollbackTurns: state?.final ?? 0,
    };
  });
  // A continuation offset is a byte position, not a content signal: every rollout opens with
  // session/harness records that project no transcript rows, so unread leading bytes routinely
  // hold nothing to page. Where this scan already reached a stream's start, every remaining byte
  // was inspected, so older content exists only when the aggregate budget dropped a projected
  // record older than the continuation offset. Streams the scan did not exhaust stay conservative.
  const hasMore = continuationEnds.some((entry) => {
    if (entry.endOffsetBytes <= 0) return false;
    if (entry.endSubIndex !== undefined || !scannedToStreamStart.has(entry.fileRelPath)) return true;
    const oldestCandidateStartOffsetBytes = oldestCandidateStartByStream.get(entry.fileRelPath);
    return oldestCandidateStartOffsetBytes !== undefined
      && oldestCandidateStartOffsetBytes < entry.endOffsetBytes;
  });
  const nextCursor = hasMore && resourceIdentity
    ? await buildBackwardCursorFromEntries(
        continuationEnds,
        resourceIdentity,
        streams,
        params,
      )
    : null;
  if (hasMore && !nextCursor) {
    return {
      items: [],
      nextCursor: null,
      tailCursor,
      hasMore: false,
      truncated: true,
    };
  }
  const unsupportedPositions = selected.filter((record) => unsupportedItemIds.has(record.item.id))
    .map((record) => record.lineStartOffsetBytes);
  const diagnostics = [
    ...sourceDiagnostics,
    ...(unsupportedPositions.length > 0 ? [{
      code: 'external_sessions_transcript_unsupported_record', severity: 'benign' as const,
      count: unsupportedPositions.length, positions: unsupportedPositions.slice(0, 200),
    }] : []),
  ];
  return {
    items: selected.map((record) => record.item),
    nextCursor,
    tailCursor,
    hasMore,
    // A preview of paginated history covers only the local rollout segment.
    truncated: paginatedPreview,
    ...(diagnostics.length ? { diagnostics } : {}),
  };
}

export async function readAfterCodexExternalSessionTranscript(params: Readonly<{
  source: CodexExternalSessionSource;
  activeServerDir?: string;
  env: NodeJS.ProcessEnv;
  exec?: ExecService;
  remoteSessionId: string;
  cursor: string;
  maxBytes: number;
  maxItems: number;
}> & CodexExternalSessionInvocationBounds): Promise<CodexExternalSessionTranscriptSourcePage> {
  throwIfCodexExternalSessionInvocationStopped(params);
  const selection = await resolveTranscriptStreams(params);
  const nativePage = await readCodexNativeOrPreviewTranscript({ ...params, direction: 'older' }, selection, true);
  if (nativePage) return nativePage;
  return await withCodexCompressedRolloutReadView(selection.streams, params, streams =>
    readAfterCodexRolloutTranscript(params, streams, selection.resourceIdentity));
}

async function readAfterCodexRolloutTranscript(
  params: Parameters<typeof readAfterCodexExternalSessionTranscript>[0],
  streams: readonly CodexExternalTranscriptRolloutStream[],
  resourceIdentity: CodexSessionRolloutResourceIdentity | null,
): Promise<CodexExternalSessionTranscriptSourcePage> {
  throwIfCodexExternalSessionInvocationStopped(params);
  const tailCursor = resourceIdentity
    ? await buildTailCursorFromStreams(streams, resourceIdentity, params)
    : null;
  if (params.cursor === 'tail') {
    return {
      items: [],
      nextCursor: tailCursor,
      tailCursor,
      truncated: false,
      readAfterOutcome: 'already_current',
    };
  }

  const decoded = decodeCodexExternalForwardCursor(params.cursor);
  if (!decoded) {
    return {
      items: [],
      nextCursor: tailCursor,
      tailCursor,
      truncated: true,
      readAfterOutcome: 'gap_or_cursor_expired',
    };
  }
  const priorContentIsContinuous = decoded.v === 7
    && resourceIdentity !== null
    && await contentAnchorsMatch(decoded.streams, streams, params);
  const membershipGrowthIsContinuous = priorContentIsContinuous
    && await resourceIdentityHasContinuousMembershipGrowth(
      decoded,
      resourceIdentity,
      streams,
      params,
    );
  if (
    decoded.v !== 7
    || !resourceIdentity
    || !await resourceIdentityCanContinue(decoded, resourceIdentity, streams, params)
    || !priorContentIsContinuous
  ) {
    // A released v2 app-server cursor carries no rollout generation or content
    // anchor at all, and every unrecognized cursor already decoded to null
    // above. Reset explicitly rather than guessing offsets against rewritten
    // rollout bytes.
    return {
      items: [],
      nextCursor: tailCursor,
      tailCursor,
      truncated: true,
      // Exact membership growth still rejects this cursor and applies zero
      // items; the shared follow owner may then perform its bounded canonical
      // reread. Any prior-stream/source change remains terminal replacement.
      readAfterOutcome:
        membershipGrowthIsContinuous || decoded.v !== 7
          ? 'gap_or_cursor_expired'
          : 'source_replaced',
    };
  }
  const capturedTail = tailCursor ? decodeCodexExternalForwardCursor(tailCursor) : null;
  if (capturedTail?.v === 7 && decoded.streams.every(entry => entry.subIndex === 0
    && entry.nextOffsetBytes === capturedTail.streams.find(tail => tail.fileRelPath === entry.fileRelPath)?.nextOffsetBytes)) {
    return { items: [], nextCursor: params.cursor, tailCursor, truncated: false, readAfterOutcome: 'already_current' };
  }
  const progressByStreamId = new Map(
    decoded.streams.map((entry) => [
        entry.fileRelPath,
        {
          nextOffsetBytes: Math.max(0, Math.trunc(entry.nextOffsetBytes)),
          subIndex: Math.max(0, Math.trunc(entry.subIndex)),
          fingerprintOffsetBytes: Math.max(
            Math.max(0, Math.trunc(entry.nextOffsetBytes)),
            Math.trunc(entry.fingerprintOffsetBytes),
          ),
          semanticState: entry.semanticState,
        },
      ] as const),
  );
  const maxBytes = Math.max(1, Math.trunc(params.maxBytes));
  const maxItems = Math.max(1, Math.trunc(params.maxItems));
  const candidateRecords: CodexProjectedTranscriptRecord[] = [];
  const emptyScanAdvances = new Map<string, number>();
  const semanticSnapshotsByStream = new Map<string, Readonly<{
    startState: CodexTranscriptSemanticCursor;
    snapshots: readonly Readonly<{ endOffsetBytes: number; state: CodexTranscriptSemanticCursor }>[];
  }>>();
  const knownNonTranscriptPositionsByStream = new Map<string, number[]>();
  const unsupportedPositionsByStream = new Map<string, number[]>();
  const malformedSourceDiagnostics: JsonlSourceDiagnostic[] = [];
  let truncated = false;
  let cursorContinuationInvalid = false;

  await withCodexExternalSessionJsonlScannerFileSystem(params, async (fileSystem) => {
    const streamResults = await Promise.all(streams.map(async (stream) => {
      throwIfCodexExternalSessionInvocationStopped(params);
      const progress = progressByStreamId.get(stream.fileRelPath) ?? {
        nextOffsetBytes: 0,
        subIndex: 0,
        fingerprintOffsetBytes: 0,
        semanticState: undefined,
      };
      const offsetBytes = progress.nextOffsetBytes;
      const page = await readJsonlFileForward({
        filePath: stream.filePath,
        offsetBytes,
        maxBytes,
        maxItems: maxItems * 2,
        includeMalformedRecords: true,
        signal: params.signal,
        fileSystem,
      });
      throwIfCodexExternalSessionInvocationStopped(params);

      let projectedCount = 0;
      const streamRecords: CodexProjectedTranscriptRecord[] = [];
      const streamKnownNonTranscriptPositions: number[] = [];
      const streamUnsupportedPositions: number[] = [];
      let cursorContinuationValidated = progress.subIndex === 0;
      let streamCursorInvalid = false;
      let semanticSnapshot: Readonly<{
        startState: CodexTranscriptSemanticCursor;
        snapshots: readonly Readonly<{ endOffsetBytes: number; state: CodexTranscriptSemanticCursor }>[];
      }> | undefined;

      if (page.items.length > 0) {
        const pageStartState = progress.semanticState
          ?? await bootstrapCodexTranscriptSemanticStateAtOffset({
            ...params,
            stream,
            offsetBytes,
            maxBytes,
            fileSystem,
          });
        const semanticContext = await restoreCodexTranscriptSemanticContext(
          stream,
          pageStartState,
          params,
          fileSystem,
        );
        const projectedLines: Array<Readonly<{
          line: typeof page.items[number];
          projected: ReturnType<typeof projectCodexTranscriptSemanticLine>;
          rollbackCount: number | null | undefined;
        }>> = [];
        const lineSnapshots: Array<Readonly<{ endOffsetBytes: number; state: CodexTranscriptSemanticCursor }>> = [];
        let hasRollbackOrCompaction = false;

        for (const line of page.items) {
          throwIfCodexExternalSessionInvocationStopped(params);
          const projected = projectCodexTranscriptSemanticLine(stream, line, semanticContext);
          const rollbackCount = readCodexExternalRollbackCount(line.value);
          if (rollbackCount !== undefined || (isTranscriptObject(line.value) && line.value.type === 'compacted')) {
            hasRollbackOrCompaction = true;
          }
          projectedLines.push({ line, projected, rollbackCount });
          lineSnapshots.push({
            endOffsetBytes: line.endOffsetBytes,
            state: snapshotCodexTranscriptSemanticContext(semanticContext),
          });
        }

        semanticSnapshot = {
          startState: pageStartState,
          snapshots: lineSnapshots,
        };

        // Compute retainedOffsets: when page.reachedEnd is true, all complete records up to EOF
        // are already in projectedLines — filter rollback + compaction in-memory with zero disk re-read.
        let retainedOffsets: ReadonlySet<number> | null = null;
        if (page.reachedEnd) {
          if (hasRollbackOrCompaction) {
            const retained = new Set<number>();
            let pendingTurns = 0;
            const compactionFilter = createCodexRolloutCompactionFilter();
            for (let index = projectedLines.length - 1; index >= 0; index -= 1) {
              throwIfCodexExternalSessionInvocationStopped(params);
              const { line, projected, rollbackCount } = projectedLines[index]!;
              const selected = selectCodexExternalTranscriptRows([{
                startOffsetBytes: line.startOffsetBytes,
                records: [line.startOffsetBytes],
                hasUser: projected.records.some((record) => record.item.raw.role === 'user'),
                rollbackCount,
              }], pendingTurns);
              pendingTurns = selected.pendingTurns;
              const internal = compactionFilter.isInternalInReverse(line.value);
              if (!internal) for (const offset of selected.records) retained.add(offset);
            }
            retainedOffsets = retained;
          }
        } else {
          retainedOffsets = await computeCodexRetainedOffsetsForPartialPage({
            ...params,
            stream,
            requestedOffsets: new Set(page.items.map((line) => line.startOffsetBytes)),
            pageStartOffsetBytes: offsetBytes,
            maxBytes,
            fileSystem,
          });
        }

        for (const { line, projected } of projectedLines) {
          if (projected.unsupportedRecord) streamUnsupportedPositions.push(line.startOffsetBytes);
          if (!cursorContinuationValidated) {
            if (
              line.startOffsetBytes !== offsetBytes
              || line.endOffsetBytes !== progress.fingerprintOffsetBytes
              || progress.subIndex <= 0
              || progress.subIndex >= projected.records.length
            ) {
              streamCursorInvalid = true;
            }
            cursorContinuationValidated = true;
          }
          if (projected.records.length === 0) {
            if (projected.knownNonTranscriptRecord) {
              streamKnownNonTranscriptPositions.push(line.startOffsetBytes);
            }
          }
          const records = line.startOffsetBytes === offsetBytes && progress.subIndex > 0
            ? projected.records.filter((record) => record.subIndex >= progress.subIndex)
            : projected.records;
          const retainedRecords = retainedOffsets === null || retainedOffsets.has(line.startOffsetBytes)
            ? records
            : [];
          projectedCount += retainedRecords.length;
          streamRecords.push(...retainedRecords);
        }
      }

      if (!cursorContinuationValidated) {
        streamCursorInvalid = true;
      }
      return {
        stream,
        page,
        projectedCount,
        streamRecords,
        streamKnownNonTranscriptPositions,
        streamUnsupportedPositions,
        streamCursorInvalid,
        semanticSnapshot,
      };
    }));

    for (const result of streamResults) {
      malformedSourceDiagnostics.push(...(result.page.diagnostics ?? []));
      if (!result.page.reachedEnd || result.page.truncated) truncated = true;
      if (result.streamCursorInvalid) cursorContinuationInvalid = true;
      if (result.semanticSnapshot) {
        semanticSnapshotsByStream.set(result.stream.fileRelPath, result.semanticSnapshot);
      }
      candidateRecords.push(...result.streamRecords);
      if (result.projectedCount === 0) {
        emptyScanAdvances.set(result.stream.fileRelPath, result.page.nextOffsetBytes);
      }
      knownNonTranscriptPositionsByStream.set(
        result.stream.fileRelPath,
        result.streamKnownNonTranscriptPositions,
      );
      unsupportedPositionsByStream.set(result.stream.fileRelPath, result.streamUnsupportedPositions);
    }
  });

  if (cursorContinuationInvalid) {
    return {
      items: [],
      nextCursor: tailCursor,
      tailCursor,
      truncated: true,
      readAfterOutcome: 'source_replaced',
    };
  }

  candidateRecords.sort(compareRecordsOldestFirst);
  const selected = selectRecordsWithinAggregateBudget(candidateRecords, {
    maxBytes,
    maxItems,
    direction: 'oldest',
  });
  const nextProgressByStream = new Map<string, {
    nextOffsetBytes: number;
    subIndex: number;
    fingerprintOffsetBytes: number;
    semanticState?: CodexTranscriptSemanticCursor;
  }>(
    decoded.streams.map((entry) => [
      entry.fileRelPath,
      {
        nextOffsetBytes: entry.nextOffsetBytes,
        subIndex: entry.subIndex,
        fingerprintOffsetBytes: entry.fingerprintOffsetBytes,
        semanticState: entry.semanticState,
      },
    ] as const),
  );
  for (const [fileRelPath, nextOffsetBytes] of emptyScanAdvances) {
    nextProgressByStream.set(fileRelPath, {
      nextOffsetBytes,
      subIndex: 0,
      fingerprintOffsetBytes: nextOffsetBytes,
      semanticState: progressByStreamId.get(fileRelPath)?.semanticState,
    });
  }
  for (const record of selected) {
    nextProgressByStream.set(
      record.streamId,
      record.subIndex + 1 < record.lineRecordCount
        ? {
          nextOffsetBytes: record.lineStartOffsetBytes,
          subIndex: record.subIndex + 1,
          fingerprintOffsetBytes: record.lineEndOffsetBytes,
        }
        : {
          nextOffsetBytes: record.lineEndOffsetBytes,
          subIndex: 0,
          fingerprintOffsetBytes: record.lineEndOffsetBytes,
        },
    );
  }
  const nextEntries = resourceIdentity.streams.map((stream) => ({
    fileRelPath: stream.fileRelPath,
    ...(nextProgressByStream.get(stream.fileRelPath) ?? {
      nextOffsetBytes: 0,
      subIndex: 0,
      fingerprintOffsetBytes: 0,
    }),
  }));
  for (const entry of nextEntries) {
    const streamSnapshots = semanticSnapshotsByStream.get(entry.fileRelPath);
    if (!streamSnapshots) continue;
    let resolvedState = streamSnapshots.startState;
    for (const snapshot of streamSnapshots.snapshots) {
      if (snapshot.endOffsetBytes > entry.nextOffsetBytes) break;
      resolvedState = snapshot.state;
    }
    entry.semanticState = resolvedState;
  }
  const items = selected.map((record) => record.item);
  const selectedSkippedPositions = (
    positionsByStream: ReadonlyMap<string, readonly number[]>,
  ): number[] => nextEntries.flatMap((entry) => {
    const initialOffset = progressByStreamId.get(entry.fileRelPath)?.nextOffsetBytes ?? 0;
    return (positionsByStream.get(entry.fileRelPath) ?? [])
      .filter((position) => position >= initialOffset && position < entry.nextOffsetBytes);
  });
  const knownNonTranscriptPositions = selectedSkippedPositions(
    knownNonTranscriptPositionsByStream,
  );
  const unsupportedPositions = selectedSkippedPositions(unsupportedPositionsByStream);
  const nextCursor = await buildStreamVectorCursorFromEntries(
    nextEntries,
    resourceIdentity,
    streams,
    true,
    params,
  );
  if (!nextCursor) {
    return {
      items: [],
      nextCursor: tailCursor,
      tailCursor,
      truncated: true,
      readAfterOutcome: 'source_replaced',
    };
  }
  return {
    items,
    nextCursor,
    tailCursor,
    truncated: truncated || candidateRecords.length > selected.length,
    ...(
      items.length === 0
      && malformedSourceDiagnostics.length === 0
      && knownNonTranscriptPositions.length === 0
      ? { readAfterOutcome: 'already_current' }
      : {}),
    ...(
      malformedSourceDiagnostics.length > 0
      || knownNonTranscriptPositions.length > 0
      || unsupportedPositions.length > 0
        ? {
          diagnostics: [
            ...malformedSourceDiagnostics,
            ...(unsupportedPositions.length > 0 ? [{ code: 'external_sessions_transcript_unsupported_record', severity: 'benign' as const, count: unsupportedPositions.length, positions: unsupportedPositions.slice(0, 200) }] : []),
            ...(knownNonTranscriptPositions.length > 0 ? [createExternalSessionNonTranscriptDiagnostic(knownNonTranscriptPositions)] : []),
          ],
        }
        : {}
    ),
  };
}
