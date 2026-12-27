import { createExternalSessionCandidateMetadataMatcher } from '@happier-dev/plugin-sdk/sessions/external';
import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { lstat, open, opendir, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { isRecord, parseTimestampMs } from '@happier-dev/plugin-sdk';
import {
  parseDefaultSessionHeader,
  parseSessionIdFromFileName,
  scanJsonlSessionFile,
  ExternalSessionContentSearchYield,
} from '@happier-dev/plugin-sdk/sessions/file-stores';
import type { AgentExternalSessionCandidate } from '@happier-dev/plugin-sdk/sessions/external';
import {
  deriveExternalSessionActivity,
  ExternalSessionActivityPageBudgetError,
  pageExternalSessionCandidatesByActivity,
  parseExternalSessionActivityPosition,
  projectExternalSessionCandidateTitle,
  readSessionInputPromptUserTextV1,
  type ExternalSessionActivityPosition,
} from '@happier-dev/plugin-sdk/sessions/external';

import { resolveOhMyPiSessionsRoot } from './files.js';
import { resolveOhMyPiAgentDir, type OhMyPiExternalSessionSource } from './source.js';

export type OhMyPiExternalSessionCandidate = Readonly<{
  remoteSessionId: string;
  title?: string;
  messageCount?: number;
  updatedAtMs: number;
  createdAtMs?: number;
  activity?: ReturnType<typeof deriveExternalSessionActivity>;
  match?: AgentExternalSessionCandidate['match'];
  logFacts?: AgentExternalSessionCandidate['logFacts'];
  details: Readonly<{
    workingDirectory: string | null;
    agentDir: string;
    sessionFilePath: string;
  }>;
}>;

export type OhMyPiCandidateResultBudget = Readonly<{
  fits(
    candidates: readonly OhMyPiExternalSessionCandidate[],
    nextCursor: string | null,
    searchIncomplete: boolean | undefined,
  ): boolean;
  fitsAppend?(
    candidates: readonly OhMyPiExternalSessionCandidate[],
    proposed: OhMyPiExternalSessionCandidate,
    nextCursor: string | null,
    searchIncomplete: boolean | undefined,
  ): boolean;
}>;

export const OH_MY_PI_IO_CONCURRENCY = 16;
const OH_MY_PI_ACTIVITY_FAST_TAIL_BYTES = 8 * 1024;
const OH_MY_PI_ACTIVITY_FALLBACK_TAIL_BYTES = 256 * 1024;
const OH_MY_PI_ACTIVITY_HEAD_BYTES = 64 * 1024;

function fitsCandidate(
  budget: OhMyPiCandidateResultBudget | undefined,
  candidates: readonly OhMyPiExternalSessionCandidate[],
  proposed: OhMyPiExternalSessionCandidate,
  nextCursor: string | null,
  searchIncomplete: boolean | undefined,
): boolean {
  if (!budget) return true;
  if (budget.fitsAppend) return budget.fitsAppend(candidates, proposed, nextCursor, searchIncomplete);
  return budget.fits([...candidates, proposed], nextCursor, searchIncomplete);
}

function parseJsonLine(raw: string): unknown | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function findLastTimestampInBuffer(buffer: Buffer, skipLeadingPartial: boolean): number | null {
  let end = buffer.byteLength;
  const minOffset = skipLeadingPartial ? buffer.indexOf(0x0a) + 1 : 0;
  if (skipLeadingPartial && minOffset === 0) return null;
  while (end > minOffset) {
    let lineEnd = end;
    if (buffer[lineEnd - 1] === 0x0a) lineEnd -= 1;
    const prevNl = lineEnd > minOffset ? buffer.lastIndexOf(0x0a, lineEnd - 1) : -1;
    const lineStart = prevNl >= minOffset ? prevNl + 1 : minOffset;
    const slice = buffer.subarray(lineStart, lineEnd);
    if (slice.byteLength > 0 && isUtf8(slice)) {
      const parsed = parseJsonLine(slice.toString('utf8').trim());
      if (isRecord(parsed)) {
        const ts = parseTimestampMs(parsed.timestamp);
        if (ts !== null) return ts;
      }
    }
    if (prevNl < minOffset) break;
    end = prevNl;
  }
  return null;
}

async function readRangeFromHandle(
  handle: Awaited<ReturnType<typeof open>>,
  position: number,
  length: number,
): Promise<Buffer> {
  if (length <= 0) return Buffer.alloc(0);
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}

/**
 * Reads last activity timestamp using an 8KB tail first on a single FileHandle,
 * falling back to 256KB tail and 64KB head only when needed.
 */
async function readOhMyPiSessionLastActivityMs(filePath: string): Promise<number | null> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(filePath, 'r');
  } catch {
    return null;
  }
  try {
    const fileStat = await handle.stat();
    const fileSize = Math.max(0, Math.trunc(fileStat.size));
    const fallbackMtime = Math.max(0, Math.trunc(fileStat.mtimeMs));

    // Fast path: 8KB tail
    const fastTailLen = Math.min(OH_MY_PI_ACTIVITY_FAST_TAIL_BYTES, fileSize);
    const fastTailStart = fileSize - fastTailLen;
    const fastTailBuf = await readRangeFromHandle(handle, fastTailStart, fastTailLen);
    const fastTs = findLastTimestampInBuffer(fastTailBuf, fastTailStart > 0);
    if (fastTs !== null) return fastTs || fallbackMtime;

    // Fallback: 256KB tail when file exceeds 8KB
    if (fileSize > OH_MY_PI_ACTIVITY_FAST_TAIL_BYTES) {
      const fullTailLen = Math.min(OH_MY_PI_ACTIVITY_FALLBACK_TAIL_BYTES, fileSize);
      const fullTailStart = fileSize - fullTailLen;
      const fullTailBuf = await readRangeFromHandle(handle, fullTailStart, fullTailLen);
      const fullTs = findLastTimestampInBuffer(fullTailBuf, fullTailStart > 0);
      if (fullTs !== null) return fullTs || fallbackMtime;
    }

    // Fallback: 64KB head for header createdAtMs
    const headLen = Math.min(OH_MY_PI_ACTIVITY_HEAD_BYTES, fileSize);
    const headBuf = await readRangeFromHandle(handle, 0, headLen);
    let pos = 0;
    while (pos < headBuf.byteLength) {
      const nl = headBuf.indexOf(0x0a, pos);
      const end = nl < 0 ? headBuf.byteLength : nl;
      const slice = headBuf.subarray(pos, end);
      if (slice.byteLength > 0 && isUtf8(slice)) {
        const parsed = parseJsonLine(slice.toString('utf8').trim());
        const header = parseDefaultSessionHeader(parsed);
        if (header) {
          return (header.createdAtMs ?? fallbackMtime) || fallbackMtime;
        }
      }
      if (nl < 0) break;
      pos = nl + 1;
    }
    return null;
  } catch {
    return null;
  } finally {
    await handle.close();
  }
}

type CandidateScanPosition = Readonly<{
  rootEntryOffset: number;
  rootName: string | null;
  rootGeneration: string | null;
  fileEntryOffset: number;
}>;

/** A searched listing's resumable directory position. */
type CandidateSearchCursorV3 = Readonly<{
  v: 3;
  kind: 'ohMyPiCandidateSearchScan';
  sourceGeneration: string;
  position: CandidateScanPosition;
}>;

/** Unsearched Browse continuation: the last row served, in activity order. */
type CandidateActivityCursorV1 = Readonly<{
  v: 1;
  kind: 'ohMyPiCandidateActivity';
  after: ExternalSessionActivityPosition;
}>;

type FileIdentity = Readonly<{
  dev: string;
  ino: string;
  birthtimeMs: number;
  mtimeMs: number;
  size: number;
}>;

const GENERATION_PATTERN = /^[A-Za-z0-9_-]{16}$/;
const SEARCH_CURSOR_PREFIX = 'omp3';
const ACTIVITY_CURSOR_PREFIX = 'ompa1';
/** Prefix of the retired index-scan cursor; a continuation of it is stale, not malformed. */
const RETIRED_INDEX_CURSOR_PREFIX = 'omp2.';

const OH_MY_PI_CANDIDATE_TITLE_MAX_CHARS = 120;

function normalizeOhMyPiCandidateTitle(value: string | null): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (!normalized) return null;
  if (normalized.length <= OH_MY_PI_CANDIDATE_TITLE_MAX_CHARS) return normalized;
  const prefixLimit = OH_MY_PI_CANDIDATE_TITLE_MAX_CHARS - 3;
  const prefix = normalized.slice(0, prefixLimit);
  const safePrefix = /[\uD800-\uDBFF]$/u.test(prefix) ? prefix.slice(0, -1) : prefix;
  return `${safePrefix.trimEnd()}...`;
}

/**
 * Oh My Pi never persists an agent-authored title, so a candidate's only title
 * evidence is the first user message the bounded session scan already returned.
 */
export function formatOhMyPiCandidateTitle(value: string | null): string | null {
  return normalizeOhMyPiCandidateTitle(typeof value === 'string'
    ? projectExternalSessionCandidateTitle(readSessionInputPromptUserTextV1(value), { source: 'prompt' })
    : null);
}

export class OhMyPiCandidateInvalidCursorError extends Error {
  readonly name = 'OhMyPiCandidateInvalidCursorError';
}

export class OhMyPiCandidateResultBudgetTooSmallError extends Error {
  readonly name = 'OhMyPiCandidateResultBudgetTooSmallError';
}

export class OhMyPiCandidateSourceChangedError extends Error {
  readonly name = 'OhMyPiCandidateSourceChangedError';
}

function encodeSearchCursor(cursor: CandidateSearchCursorV3): string {
  return [
    SEARCH_CURSOR_PREFIX,
    cursor.sourceGeneration,
    cursor.position.rootEntryOffset.toString(36),
    cursor.position.rootName
      ? Buffer.from(cursor.position.rootName, 'utf8').toString('base64url')
      : '-',
    cursor.position.rootGeneration ?? '-',
    cursor.position.fileEntryOffset.toString(36),
  ].join('.');
}

function encodeActivityCursor(after: ExternalSessionActivityPosition): string {
  return `${ACTIVITY_CURSOR_PREFIX}.${Buffer.from(JSON.stringify(after), 'utf8').toString('base64url')}`;
}

function decodeActivityCursor(raw: string): CandidateActivityCursorV1 | null {
  const [prefix, payload, ...rest] = raw.split('.');
  if (prefix !== ACTIVITY_CURSOR_PREFIX || !payload || rest.length > 0) return null;
  try {
    const after = parseExternalSessionActivityPosition(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')));
    return after ? { v: 1, kind: 'ohMyPiCandidateActivity', after } : null;
  } catch {
    return null;
  }
}

function isPosition(value: unknown): value is CandidateScanPosition {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return Number.isSafeInteger(record.rootEntryOffset)
    && (record.rootEntryOffset as number) >= 0
    && (record.rootName === null || (typeof record.rootName === 'string' && record.rootName.length > 0))
    && (record.rootGeneration === null || (typeof record.rootGeneration === 'string' && record.rootGeneration.length > 0))
    && ((record.rootName === null) === (record.rootGeneration === null))
    && Number.isSafeInteger(record.fileEntryOffset)
    && (record.fileEntryOffset as number) >= 0;
}

function decodeSearchCursor(raw: string | undefined): CandidateSearchCursorV3 | null {
  if (!raw?.trim()) return null;
  try {
    const value = raw.split('.');
    if (value.length !== 6) return null;
    const [version, sourceGeneration, rootEntryOffset, rootName, rootGeneration, fileEntryOffset] = value;
    const parseInteger = (input: string | undefined): number | null => {
      if (!input || !/^[0-9a-z]+$/.test(input)) return null;
      const parsed = Number.parseInt(input, 36);
      return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
    };
    const parsedRootName = rootName === '-'
      ? null
      : Buffer.from(rootName ?? '', 'base64url').toString('utf8');
    if (
      rootName !== '-'
      && (
        !rootName
        || !parsedRootName
        || Buffer.from(parsedRootName, 'utf8').toString('base64url') !== rootName
      )
    ) return null;
    const position = {
      rootEntryOffset: parseInteger(rootEntryOffset),
      rootName: parsedRootName,
      rootGeneration: rootGeneration === '-' ? null : rootGeneration,
      fileEntryOffset: parseInteger(fileEntryOffset),
    };
    if (
      version !== SEARCH_CURSOR_PREFIX
      || typeof sourceGeneration !== 'string'
      || !GENERATION_PATTERN.test(sourceGeneration)
      || !isPosition(position)
      || (position.rootGeneration !== null && !GENERATION_PATTERN.test(position.rootGeneration))
    ) return null;
    return { v: 3, kind: 'ohMyPiCandidateSearchScan', sourceGeneration, position };
  } catch {
    return null;
  }
}

function fileIdentity(metadata: Readonly<{
  dev: number | bigint;
  ino: number | bigint;
  birthtimeMs: number;
  mtimeMs: number;
  size: number;
}>): FileIdentity {
  return {
    dev: String(metadata.dev),
    ino: String(metadata.ino),
    birthtimeMs: metadata.birthtimeMs,
    mtimeMs: metadata.mtimeMs,
    size: metadata.size,
  };
}

function formatPhysicalGeneration(metadata: Readonly<{
  dev: number | bigint;
  ino: number | bigint;
  birthtimeMs: number;
  mtimeMs: number;
}>): string {
  return createHash('sha256').update([
    String(metadata.dev),
    String(metadata.ino),
    String(metadata.birthtimeMs),
    String(metadata.mtimeMs),
  ].join(':'), 'utf8').digest().subarray(0, 12).toString('base64url');
}

function sameFileIdentity(left: FileIdentity, right: FileIdentity): boolean {
  return left.dev === right.dev
    && left.ino === right.ino
    && left.birthtimeMs === right.birthtimeMs
    && left.mtimeMs === right.mtimeMs
    && left.size === right.size;
}

export async function inspectCandidateFile(params: Readonly<{
  filePath: string;
  sessionRoot: string;
  agentDir: string;
  env: NodeJS.ProcessEnv;
  matchesMetadata?: ReturnType<typeof createExternalSessionCandidateMetadataMatcher>;
}>): Promise<OhMyPiExternalSessionCandidate | null> {
  const beforeMetadata = await lstat(params.filePath);
  if (!beforeMetadata.isFile() || beforeMetadata.isSymbolicLink()) return null;
  const before = fileIdentity(beforeMetadata);
  const scanned = await scanJsonlSessionFile(params.filePath);
  const afterMetadata = await lstat(params.filePath);
  const after = fileIdentity(afterMetadata);
  if (
    !afterMetadata.isFile()
    || afterMetadata.isSymbolicLink()
    || !sameFileIdentity(before, after)
  ) throwSourceChanged();
  if (!scanned) return null;
  // The bounded scan already read the head of this file; the derived title reuses
  // that result and never opens the session file a second time.
  const persistedTitle = scanned.title === null || scanned.title === undefined
    ? null
    : scanned.title;
  const title = persistedTitle === null
    ? formatOhMyPiCandidateTitle(scanned.firstUserMessage)
    : normalizeOhMyPiCandidateTitle(persistedTitle);
  if (params.matchesMetadata && !params.matchesMetadata(
    scanned.sessionId, persistedTitle ?? title ?? '', scanned.cwd ?? '', basename(params.sessionRoot),
  )) return null;
  return {
      remoteSessionId: scanned.sessionId,
      ...(title ? { title } : {}),
      updatedAtMs: scanned.lastActivityAtMs || Math.trunc(afterMetadata.mtimeMs),
      ...(typeof scanned.createdAtMs === 'number' ? { createdAtMs: scanned.createdAtMs } : {}),
      activity: deriveExternalSessionActivity({
        updatedAtMs: scanned.lastActivityAtMs || Math.trunc(afterMetadata.mtimeMs),
        env: params.env,
      }),
      details: {
        workingDirectory: scanned.cwd,
        agentDir: params.agentDir,
        sessionFilePath: params.filePath,
      },
  };
}

function throwSourceChanged(): never {
  throw new OhMyPiCandidateSourceChangedError(
    'Oh My Pi candidate source changed while paging.',
  );
}

function searchIncomplete(searchTerm: string, hasMore: boolean): true | undefined {
  return searchTerm && hasMore ? true : undefined;
}

/**
 * Browse's activity fact for every session file: the same last-activity rule
 * the candidate publishes (`readJsonlSessionLastActivityMs`, the scanner's
 * `lastActivityAtMs`, else mtime), read from each file's tail without its
 * title or messages. The tie-break is the file's path under the sessions root.
 */
async function listOhMyPiSessionActivity(params: Readonly<{
  sessionsRoot: string;
  signal?: AbortSignal;
  logFacts?: boolean;
}>): Promise<readonly Readonly<{
  remoteSessionId: string; updatedAtMs: number; filePath: string; sessionRoot: string;
  logFacts?: AgentExternalSessionCandidate['logFacts'];
}>[]> {
  const roots = await readdir(params.sessionsRoot, { withFileTypes: true });
  const workspaceDirs = roots.filter((root) => root.isDirectory() && !root.isSymbolicLink());
  const fileLists = await mapWithConcurrency(workspaceDirs, OH_MY_PI_IO_CONCURRENCY, async (root) => {
    params.signal?.throwIfAborted();
    const sessionRoot = join(params.sessionsRoot, root.name);
    const files = await readdir(sessionRoot, { withFileTypes: true }).catch(() => []);
    const out: Array<Readonly<{ remoteSessionId: string; filePath: string; sessionRoot: string }>> = [];
    for (const file of files) {
      if (!file.isFile() || file.isSymbolicLink() || !file.name.endsWith('.jsonl')) continue;
      out.push({ remoteSessionId: `${root.name}/${file.name}`, filePath: join(sessionRoot, file.name), sessionRoot });
    }
    return out;
  });
  const pendingFiles = fileLists.flat();
  const resolved = await mapWithConcurrency(pendingFiles, OH_MY_PI_IO_CONCURRENCY, async (item) => {
    params.signal?.throwIfAborted();
    if (params.logFacts) {
      const remoteSessionId = parseSessionIdFromFileName(item.filePath);
      if (!remoteSessionId) return null;
      const metadata = await lstat(item.filePath).catch((error: unknown) => {
        if (isRecord(error) && error.code === 'ENOENT') return null;
        throw error;
      });
      if (!metadata?.isFile()) return null;
      return {
        ...item, remoteSessionId, updatedAtMs: Math.trunc(metadata.mtimeMs),
        logFacts: { primaryPath: item.filePath, sizeBytes: metadata.size },
      };
    }
    const updatedAtMs = await readOhMyPiSessionLastActivityMs(item.filePath);
    if (updatedAtMs === null) return null;
    return { remoteSessionId: item.remoteSessionId, updatedAtMs, filePath: item.filePath, sessionRoot: item.sessionRoot };
  });
  params.signal?.throwIfAborted();
  return resolved.filter((row): row is NonNullable<typeof row> => row !== null);
}

function withoutTitle(candidate: OhMyPiExternalSessionCandidate): OhMyPiExternalSessionCandidate {
  const { title: _discardedTitle, ...rest } = candidate;
  return rest;
}

async function listOhMyPiSessionCandidatesByActivity(params: Readonly<{
  sessionsRoot: string;
  agentDir: string;
  env: NodeJS.ProcessEnv;
  cursor?: string;
  limit: number;
  updatedAfterMs?: number;
  signal?: AbortSignal;
  logFacts?: boolean;
  resultBudget?: OhMyPiCandidateResultBudget;
}>): Promise<Readonly<{ candidates: OhMyPiExternalSessionCandidate[]; nextCursor: string | null }>> {
  const decoded = params.cursor ? decodeActivityCursor(params.cursor) : null;
  if (params.cursor && !decoded) {
    if (params.cursor.startsWith(RETIRED_INDEX_CURSOR_PREFIX)) throwSourceChanged();
    throw new OhMyPiCandidateInvalidCursorError('Invalid Oh My Pi candidate cursor.');
  }
  const sessionsRootMetadata = await lstat(params.sessionsRoot).catch(() => null);
  if (!sessionsRootMetadata?.isDirectory() || sessionsRootMetadata.isSymbolicLink()) {
    if (decoded) throwSourceChanged();
    return { candidates: [], nextCursor: null };
  }
  const updatedAfterMs = params.updatedAfterMs;
  const entries = (await listOhMyPiSessionActivity({ sessionsRoot: params.sessionsRoot, signal: params.signal, logFacts: params.logFacts }))
    .filter((entry) => updatedAfterMs === undefined || entry.updatedAtMs >= updatedAfterMs);
  try {
    const page = await pageExternalSessionCandidatesByActivity({
      entries,
      after: decoded?.after ?? null,
      limit: params.limit,
      ...(params.signal ? { signal: params.signal } : {}),
      readRows: async (rows) => await mapWithConcurrency(rows, OH_MY_PI_IO_CONCURRENCY, async (row) => {
        if (row.logFacts) return {
          remoteSessionId: row.remoteSessionId, updatedAtMs: row.updatedAtMs, logFacts: row.logFacts,
          details: { workingDirectory: null, agentDir: params.agentDir, sessionFilePath: row.filePath },
        };
        const candidate = await inspectCandidateFile({
          filePath: row.filePath,
          sessionRoot: row.sessionRoot,
          agentDir: params.agentDir,
          env: params.env,
        }).catch((error: unknown) => {
          if (error instanceof OhMyPiCandidateSourceChangedError) throw error;
          return null;
        });
        // The listed activity is the row's place in this order; publish it.
        return candidate ? {
          ...candidate,
          updatedAtMs: row.updatedAtMs,
          activity: deriveExternalSessionActivity({ updatedAtMs: row.updatedAtMs, env: params.env }),
        } : null;
      }),
      ...(params.resultBudget ? {
        // A title is optional enrichment: a row that fits only without it is still served.
        fitsAppend: (
          candidates: readonly OhMyPiExternalSessionCandidate[],
          proposed: OhMyPiExternalSessionCandidate,
          next: ExternalSessionActivityPosition | null,
        ) => {
          const cursor = next ? encodeActivityCursor(next) : null;
          return fitsCandidate(params.resultBudget, candidates, proposed, cursor, undefined)
            || fitsCandidate(params.resultBudget, candidates, withoutTitle(proposed), cursor, undefined);
        },
      } : {}),
    });
    const nextCursor = page.next ? encodeActivityCursor(page.next) : null;
    const candidates: OhMyPiExternalSessionCandidate[] = [];
    for (const candidate of page.candidates) {
      candidates.push(fitsCandidate(params.resultBudget, candidates, candidate, nextCursor, undefined)
        ? candidate
        : withoutTitle(candidate));
    }
    return { candidates, nextCursor };
  } catch (error) {
    if (error instanceof ExternalSessionActivityPageBudgetError) {
      throw new OhMyPiCandidateResultBudgetTooSmallError('Oh My Pi candidate result byte budget cannot fit one candidate.');
    }
    throw error;
  }
}

/**
 * Unsearched Browse pages in activity order (`listOhMyPiSessionCandidatesByActivity`).
 * A search walks the native directories in bounded, resumable chunks and
 * serves its matches in traversal order with `searchIncomplete` until done.
 */
export async function listOhMyPiSessionCandidates(params: Readonly<{
  source: OhMyPiExternalSessionSource;
  env?: NodeJS.ProcessEnv;
  cursor?: string;
  limit: number;
  searchTerm?: string;
  updatedAfterMs?: number;
  signal?: AbortSignal;
  resultBudget?: OhMyPiCandidateResultBudget;
  searchCandidate?: (candidate: OhMyPiExternalSessionCandidate) => Promise<OhMyPiExternalSessionCandidate | null>;
  logFacts?: boolean;
}>): Promise<Readonly<{
  candidates: OhMyPiExternalSessionCandidate[];
  nextCursor: string | null;
  searchIncomplete?: true;
}>> {
  params.signal?.throwIfAborted();
  const env = params.env ?? process.env;
  const agentDir = resolveOhMyPiAgentDir({ source: params.source, env });
  const sessionsRoot = await resolveOhMyPiSessionsRoot({ source: params.source, env });
  const searchTerm = typeof params.searchTerm === 'string'
    ? params.searchCandidate ? params.searchTerm : params.searchTerm.trim().toLowerCase()
    : '';
  const limit = Math.max(1, Math.trunc(params.limit));
  if (params.logFacts || (!searchTerm && !params.searchCandidate)) {
    return await listOhMyPiSessionCandidatesByActivity({
      sessionsRoot,
      agentDir,
      env,
      ...(params.cursor ? { cursor: params.cursor } : {}),
      limit,
      logFacts: params.logFacts,
      ...(params.updatedAfterMs === undefined ? {} : { updatedAfterMs: params.updatedAfterMs }),
      ...(params.signal ? { signal: params.signal } : {}),
      ...(params.resultBudget ? { resultBudget: params.resultBudget } : {}),
    });
  }
  const matchesMetadata = createExternalSessionCandidateMetadataMatcher(searchTerm, 'invariant', 'space-separated');
  const decoded = params.cursor ? decodeSearchCursor(params.cursor) : null;
  if (params.cursor && !decoded) {
    throw new OhMyPiCandidateInvalidCursorError('Invalid Oh My Pi candidate cursor.');
  }

  const sessionsRootMetadata = await lstat(sessionsRoot).catch(() => null);
  if (!sessionsRootMetadata?.isDirectory() || sessionsRootMetadata.isSymbolicLink()) {
    if (decoded) throwSourceChanged();
    return { candidates: [], nextCursor: null };
  }
  const sourceGeneration = formatPhysicalGeneration(sessionsRootMetadata);
  if (decoded && decoded.sourceGeneration !== sourceGeneration) throwSourceChanged();

  let position: CandidateScanPosition = decoded?.position ?? {
    rootEntryOffset: 0,
    rootName: null,
    rootGeneration: null,
    fileEntryOffset: 0,
  };
  const cursorAt = (at: CandidateScanPosition): string => encodeSearchCursor({
    v: 3, kind: 'ohMyPiCandidateSearchScan', sourceGeneration, position: at,
  });
  const candidates: OhMyPiExternalSessionCandidate[] = [];
  let inspectedEntries = 0;
  let inspectedRoots = 0;
  const rootDirectory = await opendir(sessionsRoot);
  try {
    let currentRootOffset = 0;
    for await (const rootEntry of rootDirectory) {
      params.signal?.throwIfAborted();
      if (currentRootOffset < position.rootEntryOffset) {
        currentRootOffset += 1;
        continue;
      }
      if (inspectedRoots >= limit) {
        return {
          candidates,
          nextCursor: cursorAt({ rootEntryOffset: currentRootOffset, rootName: null, rootGeneration: null, fileEntryOffset: 0 }),
          ...(searchIncomplete(searchTerm, true) ? { searchIncomplete: true } : {}),
        };
      }
      inspectedRoots += 1;
      const rootPath = join(sessionsRoot, rootEntry.name);
      const rootMetadata = await lstat(rootPath).catch(() => null);
      if (
        !rootEntry.isDirectory()
        || rootEntry.isSymbolicLink()
        || !rootMetadata?.isDirectory()
        || rootMetadata.isSymbolicLink()
      ) {
        currentRootOffset += 1;
        position = { rootEntryOffset: currentRootOffset, rootName: null, rootGeneration: null, fileEntryOffset: 0 };
        continue;
      }
      const rootGeneration = formatPhysicalGeneration(rootMetadata);
      if (
        position.rootEntryOffset === currentRootOffset
        && position.rootName !== null
        && (
          position.rootName !== rootEntry.name
          || position.rootGeneration !== rootGeneration
        )
      ) throwSourceChanged();

      const sessionDirectory = await opendir(rootPath);
      let fileOffset = 0;
      try {
        if (!params.searchCandidate) {
          while (true) {
            params.signal?.throwIfAborted();
            if (fileOffset < position.fileEntryOffset) {
              const skipped = await sessionDirectory.read();
              if (!skipped) break;
              fileOffset += 1;
              continue;
            }
            if (inspectedEntries >= limit) {
              const peek = await sessionDirectory.read();
              if (!peek) break;
              const currentRootMetadata = await lstat(rootPath).catch(() => null);
              if (
                !currentRootMetadata?.isDirectory()
                || formatPhysicalGeneration(currentRootMetadata) !== rootGeneration
              ) throwSourceChanged();
              return {
                candidates,
                nextCursor: cursorAt({ rootEntryOffset: currentRootOffset, rootName: rootEntry.name, rootGeneration, fileEntryOffset: fileOffset }),
                ...(searchIncomplete(searchTerm, true) ? { searchIncomplete: true } : {}),
              };
            }
            const batchCap = Math.min(OH_MY_PI_IO_CONCURRENCY, limit - inspectedEntries);
            const batch: Array<Readonly<{ filePath: string; fileOffsetBefore: number; fileOffsetAfter: number }>> = [];
            let dirExhausted = false;
            for (let b = 0; b < batchCap; b += 1) {
              params.signal?.throwIfAborted();
              const fileEntry = await sessionDirectory.read();
              if (!fileEntry) { dirExhausted = true; break; }
              inspectedEntries += 1;
              fileOffset += 1;
              if (
                !fileEntry.isFile()
                || fileEntry.isSymbolicLink()
                || !fileEntry.name.endsWith('.jsonl')
              ) continue;
              batch.push({
                filePath: join(rootPath, fileEntry.name),
                fileOffsetBefore: fileOffset - 1,
                fileOffsetAfter: fileOffset,
              });
            }
            if (batch.length > 0) {
              const inspected = await Promise.all(batch.map(async (item) => await inspectCandidateFile({
                filePath: item.filePath,
                sessionRoot: rootPath,
                agentDir,
                env,
                matchesMetadata,
              }).catch((error: unknown) => {
                if (error instanceof OhMyPiCandidateSourceChangedError) throw error;
                return null;
              })));
              for (let i = 0; i < batch.length; i += 1) {
                const item = batch[i]!;
                const candidate = inspected[i] ?? null;
                if (!candidate) continue;
                const cursorBeforeCandidate = cursorAt({
                  rootEntryOffset: currentRootOffset, rootName: rootEntry.name, rootGeneration, fileEntryOffset: item.fileOffsetBefore,
                });
                const nextCursor = cursorAt({
                  rootEntryOffset: currentRootOffset, rootName: rootEntry.name, rootGeneration, fileEntryOffset: item.fileOffsetAfter,
                });
                const nextSearchIncomplete = searchIncomplete(searchTerm, true);
                if (fitsCandidate(params.resultBudget, candidates, candidate, nextCursor, nextSearchIncomplete)) {
                  candidates.push(candidate);
                  continue;
                }
                const candidateWithoutTitle = withoutTitle(candidate);
                if (fitsCandidate(params.resultBudget, candidates, candidateWithoutTitle, nextCursor, nextSearchIncomplete)) {
                  candidates.push(candidateWithoutTitle);
                  continue;
                }
                if (candidates.length === 0) {
                  throw new OhMyPiCandidateResultBudgetTooSmallError(
                    'Oh My Pi candidate result byte budget cannot fit one candidate.',
                  );
                }
                return {
                  candidates,
                  nextCursor: cursorBeforeCandidate,
                  ...(searchIncomplete(searchTerm, true) ? { searchIncomplete: true } : {}),
                };
              }
            }
            if (dirExhausted) break;
          }
        } else {
        for await (const fileEntry of sessionDirectory) {
          params.signal?.throwIfAborted();
          if (fileOffset < position.fileEntryOffset) {
            fileOffset += 1;
            continue;
          }
          if (inspectedEntries >= limit) {
            const currentRootMetadata = await lstat(rootPath).catch(() => null);
            if (
              !currentRootMetadata?.isDirectory()
              || formatPhysicalGeneration(currentRootMetadata) !== rootGeneration
            ) throwSourceChanged();
            return {
              candidates,
              nextCursor: cursorAt({ rootEntryOffset: currentRootOffset, rootName: rootEntry.name, rootGeneration, fileEntryOffset: fileOffset }),
              ...(searchIncomplete(searchTerm, true) ? { searchIncomplete: true } : {}),
            };
          }
          inspectedEntries += 1;
          fileOffset += 1;
          if (
            !fileEntry.isFile()
            || fileEntry.isSymbolicLink()
            || !fileEntry.name.endsWith('.jsonl')
          ) continue;

          const filePath = join(rootPath, fileEntry.name);
          const cursorBeforeCandidate = cursorAt({
            rootEntryOffset: currentRootOffset, rootName: rootEntry.name, rootGeneration, fileEntryOffset: fileOffset - 1,
          });
          let candidate: OhMyPiExternalSessionCandidate | null = null;
          try {
            candidate = await inspectCandidateFile({
              filePath,
              sessionRoot: rootPath,
              agentDir,
              env,
            }).catch((error: unknown) => {
              if (error instanceof OhMyPiCandidateSourceChangedError) throw error;
              return null;
            });
            if (candidate) candidate = await params.searchCandidate(candidate);
          } catch (error) {
            if (!(error instanceof ExternalSessionContentSearchYield)) throw error;
            return { candidates, nextCursor: cursorBeforeCandidate, searchIncomplete: true };
          }
          if (!candidate) continue;

          const nextCursor = cursorAt({
            rootEntryOffset: currentRootOffset, rootName: rootEntry.name, rootGeneration, fileEntryOffset: fileOffset,
          });
          const nextSearchIncomplete = searchIncomplete(searchTerm, true);
          if (fitsCandidate(params.resultBudget, candidates, candidate, nextCursor, nextSearchIncomplete)) {
            candidates.push(candidate);
            continue;
          }
          const candidateWithoutTitle = withoutTitle(candidate);
          if (fitsCandidate(params.resultBudget, candidates, candidateWithoutTitle, nextCursor, nextSearchIncomplete)) {
            candidates.push(candidateWithoutTitle);
            continue;
          }
          if (candidates.length === 0) {
            throw new OhMyPiCandidateResultBudgetTooSmallError(
              'Oh My Pi candidate result byte budget cannot fit one candidate.',
            );
          }
          return {
            candidates,
            nextCursor: cursorBeforeCandidate,
            ...(searchIncomplete(searchTerm, true) ? { searchIncomplete: true } : {}),
          };
        }
        }
      } finally {
        await sessionDirectory.close().catch(() => undefined);
      }
      const currentRootMetadata = await lstat(rootPath).catch(() => null);
      if (
        !currentRootMetadata?.isDirectory()
        || formatPhysicalGeneration(currentRootMetadata) !== rootGeneration
      ) throwSourceChanged();
      currentRootOffset += 1;
      position = { rootEntryOffset: currentRootOffset, rootName: null, rootGeneration: null, fileEntryOffset: 0 };
    }
  } finally {
    await rootDirectory.close().catch(() => undefined);
  }

  const finalSessionsRootMetadata = await lstat(sessionsRoot).catch(() => null);
  if (
    !finalSessionsRootMetadata?.isDirectory()
    || formatPhysicalGeneration(finalSessionsRootMetadata) !== sourceGeneration
  ) throwSourceChanged();
  return { candidates, nextCursor: null };
}
