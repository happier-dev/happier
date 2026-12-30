import { lstat, open } from 'node:fs/promises';
import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import type { AgentExternalSessionCandidate, AgentExternalSessionsListCandidatesRequest, AgentExternalSessionsListCandidatesResult, AgentExternalSessionsResult } from '@happier-dev/plugin-sdk/sessions/external';
import {
  createAgentExternalSessionsProducerOverflowFailure,
  createExternalSessionCandidateArrayByteCounter,
  createExternalSessionCandidateMetadataMatcher,
  ExternalSessionActivityPageBudgetError,
  isAgentExternalSessionsResultWithinByteBudget,
  pageExternalSessionCandidatesByActivity,
  parseExternalSessionActivityPosition,
  type ExternalSessionActivityPosition,
} from '@happier-dev/plugin-sdk/sessions/external';
import {
  createExternalSessionContentSearchControl,
  ExternalSessionContentSearchYield,
  readJsonlFileForwardLines,
  searchExternalSessionContent,
} from '@happier-dev/plugin-sdk/sessions/file-stores';
import { isRecord } from '@happier-dev/plugin-sdk';
import {
  CURSOR_IO_CONCURRENCY,
  discoverCursorNativeFiles,
  readCursorMetadata,
  resolveCursorNativeFileHint,
  type CursorNativeFile,
  type CursorNativeSource,
} from './source.js';
import { CURSOR_CLI_LINK_DATA, CursorCliStoreFormatError, discoverCursorCliStores, readCursorCliStoreHead, readCursorCliStoreWorkingDirectory, cursorCliStoreWatchFiles, resolveCursorCliStoreHint, type CursorCliStoreConversation } from './cliStore.js';
import { cursorFileWitness, decodeCursorNativeRecord, encodeCursor, type CursorFileWitness } from './transcript.js';

type Scan = { v: 1; kind: 'cursorCandidates'; homeDir: string; query: string; target: string; after: string; incomplete?: boolean;
  current?: { path: string; position: number; ordinal: number; witness: CursorFileWitness } };
function decode(raw: string): Scan | null {
  try {
    const data: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString());
    if (!isRecord(data) || data.v !== 1 || data.kind !== 'cursorCandidates' || typeof data.homeDir !== 'string'
      || typeof data.query !== 'string' || typeof data.target !== 'string' || typeof data.after !== 'string') return null;
    if (data.current !== undefined) {
      const c = data.current;
      if (!isRecord(c) || typeof c.path !== 'string' || typeof c.position !== 'number' || !Number.isSafeInteger(c.position) || c.position < 0
        || typeof c.ordinal !== 'number' || !Number.isSafeInteger(c.ordinal) || c.ordinal < 0 || !isRecord(c.witness)) return null;
      const w = c.witness;
      if (typeof w.identity !== 'string' || typeof w.size !== 'number' || !Number.isSafeInteger(w.size) || w.size < c.position
        || typeof w.prefix !== 'string' || typeof w.modified !== 'string') return null;
      return { v: 1, kind: 'cursorCandidates', homeDir: data.homeDir, query: data.query, target: data.target, after: data.after, incomplete: data.incomplete === true,
        current: { path: c.path, position: c.position, ordinal: c.ordinal,
          witness: { identity: w.identity, size: w.size, prefix: w.prefix, modified: w.modified } } };
    }
    return { v: 1, kind: 'cursorCandidates', homeDir: data.homeDir, query: data.query, target: data.target, after: data.after, incomplete: data.incomplete === true };
  } catch { return null; }
}

type Entry = Readonly<{ path: string; file: CursorNativeFile; store?: undefined }>
  | Readonly<{ path: string; file?: undefined; store: CursorCliStoreConversation }>;

export async function discoverCursorCandidates(root: CursorNativeSource, signal: AbortSignal, allowMissing: boolean) {
  const [inventory, stores] = await Promise.all([
    discoverCursorNativeFiles(root, signal, allowMissing),
    discoverCursorCliStores(root.homeDir, signal),
  ]);
  const entries: Entry[] = [...inventory.files.map(file => ({ path: file.path, file })),
    ...stores.conversations.map(store => ({ path: store.storePath, store }))];
  return entries;
}

export async function resolveCursorCandidateHint(root: CursorNativeSource, id: string, cli: boolean, path: string, metadataPath?: string): Promise<Entry | null> {
  if (cli) {
    const store = await resolveCursorCliStoreHint(root.homeDir, id, path);
    return store ? { path, store } : null;
  }
  const file = await resolveCursorNativeFileHint(root, id, path, metadataPath);
  return file ? { path, file } : null;
}

export async function readCursorCandidateLog(entry: Entry, includeCompanions = true) {
  const read = async (path: string) => {
    try {
      const info = await lstat(path);
      return info.isFile() ? { path, sizeBytes: info.size, mtimeMs: Math.trunc(info.mtimeMs) } : null;
    } catch (error) {
      if (isRecord(error) && error.code === 'ENOENT') return null;
      throw error;
    }
  };
  const primary = await read(entry.path);
  if (!primary) return null;
  const walPath = entry.store && includeCompanions ? cursorCliStoreWatchFiles(entry.store)[1] : undefined;
  const wal = walPath ? await read(walPath) : null;
  const segments = wal && wal.sizeBytes > 0 ? [primary, wal] : [primary];
  return {
    primaryPath: entry.path, segments,
    sizeBytes: segments.reduce((sum, segment) => sum + segment.sizeBytes, 0),
    mtimeMs: Math.max(...segments.map(segment => segment.mtimeMs)),
  };
}

export async function readCursorCandidateDisplay(entry: Entry) {
  if (entry.file) {
    try {
      const metadata = await readCursorMetadata(entry.file);
      return metadata.supported ? { title: metadata.title, cwd: metadata.cwd } : {};
    } catch (error) {
      if (isRecord(error) && error.code === 'ENOENT') return {};
      throw error;
    }
  }
  try {
    const { head } = await readCursorCliStoreHead(entry.store, undefined);
    return { title: head.title ?? undefined, cwd: (await readCursorCliStoreWorkingDirectory(entry.store)) ?? undefined };
  } catch (error) {
    if (error instanceof CursorCliStoreFormatError) return {};
    throw error;
  }
}

function cursorCandidatePage(candidates: AgentExternalSessionCandidate[], nextCursor: string | null, target: string, partial: boolean) {
  return { ok: true as const, value: {
    candidates, nextCursor,
    ...(target === 'content' ? { contentCoverage: partial || nextCursor ? 'partial' as const : 'complete' as const } : {}),
    ...(target !== 'logFacts' && (partial || nextCursor) ? { searchIncomplete: true } : {}),
  } };
}

function cursorFileCandidate(
  file: CursorNativeFile,
  metadata: Awaited<ReturnType<typeof readCursorMetadata>>,
  updatedAtMs: number,
): AgentExternalSessionCandidate {
  return { remoteSessionId: file.id, title: metadata.title ?? file.id,
    ...(metadata.cwd === undefined ? {} : { cwd: metadata.cwd }),
    ...(metadata.createdAtMs === undefined ? {} : { createdAtMs: metadata.createdAtMs }),
    updatedAtMs };
}

async function listCursorCandidatesByActivity(
  root: CursorNativeSource,
  request: AgentExternalSessionsListCandidatesRequest,
  query: string,
  target: string,
): Promise<AgentExternalSessionsResult<AgentExternalSessionsListCandidatesResult>> {
  let after: ExternalSessionActivityPosition | null = null;
  let partial = false;
  if (request.cursor) {
    try {
      const cursor: unknown = JSON.parse(Buffer.from(request.cursor, 'base64url').toString());
      if (isRecord(cursor) && cursor.v === 1 && cursor.kind === 'cursorCandidatesByActivity'
        && cursor.homeDir === root.homeDir && cursor.query === query && cursor.target === target) {
        after = parseExternalSessionActivityPosition(cursor.after);
        partial = cursor.incomplete === true;
      }
    } catch { /* Invalid continuation. */ }
    if (!after) return { ok: false, code: 'invalid_request', message: 'Cursor continuation does not match this source/query.' };
  }
  const continuation = (next: ExternalSessionActivityPosition | null) => next && encodeCursor({
    v: 1, kind: 'cursorCandidatesByActivity', homeDir: root.homeDir, target, query, after: next, incomplete: partial,
  });
  const inventory = await discoverCursorCandidates(root, request.signal, false);
  const entries = (await mapWithConcurrency(inventory, CURSOR_IO_CONCURRENCY, async (entry) => {
    request.signal.throwIfAborted();
    const facts = await readCursorCandidateLog(entry);
    // Paths distinguish CLI and JSONL rows that share the same native ID.
    return facts && { entry, remoteSessionId: entry.path, updatedAtMs: facts.mtimeMs };
  })).filter((row) => row !== null);
  const matchesMetadata = createExternalSessionCandidateMetadataMatcher(query, 'locale');
  const countCandidateBytes = createExternalSessionCandidateArrayByteCounter<AgentExternalSessionCandidate>(
    (candidate) => Buffer.byteLength(JSON.stringify(candidate), 'utf8'),
  );
  try {
    const page = await pageExternalSessionCandidatesByActivity({
      entries, after, limit: request.maxItems, signal: request.signal, scanDeadlineAtMs: request.scanDeadlineAtMs,
      readRows: (rows) => mapWithConcurrency(rows, CURSOR_IO_CONCURRENCY, async ({ entry, updatedAtMs }) => {
        let candidate: AgentExternalSessionCandidate | null;
        if (entry.file) {
          const metadata = await readCursorMetadata(entry.file);
          if (!metadata.supported) { partial = true; return null; }
          candidate = cursorFileCandidate(entry.file, metadata, updatedAtMs);
        } else {
          candidate = await readCursorCliStoreCandidate(entry.store, request, updatedAtMs);
        }
        return candidate && matchesMetadata(candidate.title, candidate.cwd, candidate.remoteSessionId) ? candidate : null;
      }),
      fitsAppend: (candidates, proposed, next) => {
        if (request.maxSerializedBytes === undefined) return true;
        const envelopeBytes = Buffer.byteLength(JSON.stringify(cursorCandidatePage([], continuation(next), target, partial)), 'utf8');
        return envelopeBytes + countCandidateBytes(candidates, proposed) <= request.maxSerializedBytes;
      },
    });
    const result = cursorCandidatePage(page.candidates, continuation(page.next), target, partial);
    if (isAgentExternalSessionsResultWithinByteBudget(result, request.maxSerializedBytes)) return result;
    return createAgentExternalSessionsProducerOverflowFailure('Cursor candidate result byte budget cannot fit the page envelope.');
  } catch (error) {
    if (!(error instanceof ExternalSessionActivityPageBudgetError)) throw error;
    return createAgentExternalSessionsProducerOverflowFailure('Cursor candidate cannot fit the caller result budget.');
  }
}

const STOP_CONTENT_SCAN = Symbol('STOP_CONTENT_SCAN');

export async function listCursorNativeCandidates(root: CursorNativeSource, request: AgentExternalSessionsListCandidatesRequest): Promise<AgentExternalSessionsResult<AgentExternalSessionsListCandidatesResult>> {
  const query = request.searchTerm ?? ''; const target = request.logFacts ? 'logFacts' : request.searchTarget ?? 'metadata';
  if (!request.logFacts && (target !== 'content' || !query)) {
    return listCursorCandidatesByActivity(root, request, query, target);
  }
  const matchesMetadata = createExternalSessionCandidateMetadataMatcher(query, 'locale');
  const previous = request.cursor ? decode(request.cursor) : null;
  if (request.cursor && (!previous || previous.homeDir !== root.homeDir || previous.query !== query || previous.target !== target)) {
    return { ok: false, code: 'invalid_request', message: 'Cursor continuation does not match this source/query.' };
  }
  const scan: Scan = previous ?? { v: 1, kind: 'cursorCandidates', homeDir: root.homeDir, query, target, after: '' };
  const entries = await discoverCursorCandidates(root, request.signal, request.logFacts === true);
  if (scan.current && !entries.some(entry => entry.file?.path === scan.current!.path)) return { ok: false, code: 'source_invalid' };
  const candidates: AgentExternalSessionCandidate[] = [];
  let partial = scan.incomplete === true; let unfinished = false;
  const continuation = (more: boolean) => more ? encodeCursor(scan) : null;
  const result = (more: boolean) => cursorCandidatePage(candidates, continuation(more), target, partial);
  const countCandidateBytes = createExternalSessionCandidateArrayByteCounter<AgentExternalSessionCandidate>(
    (candidate) => Buffer.byteLength(JSON.stringify(candidate), 'utf8'),
  );
  const fitsWithProposed = (proposed: AgentExternalSessionCandidate, more: boolean): boolean => {
    if (request.maxSerializedBytes === undefined) return true;
    const envelopeBytes = Buffer.byteLength(JSON.stringify(cursorCandidatePage([], continuation(more), target, partial)), 'utf8');
    return envelopeBytes + countCandidateBytes(candidates, proposed) <= request.maxSerializedBytes;
  };
  const control = createExternalSessionContentSearchControl({ signal: request.signal,
    deadlineAtMs: request.scanDeadlineAtMs ?? request.deadlineAtMs });

  const remainingEntries = entries.filter((entry) => entry.path > scan.after)
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if (request.logFacts) {
    let cursorIndex = 0;
    while (cursorIndex < remainingEntries.length) {
      request.signal.throwIfAborted();
      if (candidates.length >= request.maxItems) return result(true);
      if (request.scanDeadlineAtMs !== undefined && Date.now() >= request.scanDeadlineAtMs) return result(true);
      const batchSize = Math.min(CURSOR_IO_CONCURRENCY, query ? CURSOR_IO_CONCURRENCY : request.maxItems - candidates.length);
      const batch = remainingEntries.slice(cursorIndex, cursorIndex + batchSize);
      const facts = await Promise.all(batch.map(entry => readCursorCandidateLog(entry)));
      for (let index = 0; index < batch.length; index += 1) {
        if (candidates.length >= request.maxItems) return result(true);
        const entry = batch[index]!;
        const log = facts[index];
        const previousAfter = scan.after;
        scan.after = entry.path;
        if (!log) continue;
        const candidate: AgentExternalSessionCandidate = {
          remoteSessionId: entry.store?.id ?? entry.file!.id, updatedAtMs: log.mtimeMs,
          ...(entry.store ? { linkData: CURSOR_CLI_LINK_DATA } : {}),
          logFacts: {
            primaryPath: log.primaryPath, sizeBytes: log.sizeBytes,
            segments: log.segments.map(({ path, sizeBytes }) => ({ path, sizeBytes })),
            ...(entry.file?.metadataPath ? { relatedPaths: [entry.file.metadataPath] } : {}),
          },
        };
        if (!matchesMetadata(undefined, undefined, candidate.remoteSessionId)) continue;
        if (!fitsWithProposed(candidate, true)) {
          if (!candidates.length) return createAgentExternalSessionsProducerOverflowFailure('Cursor candidate cannot fit the caller result budget.');
          scan.after = previousAfter;
          return result(true);
        }
        candidates.push(candidate);
      }
      cursorIndex += batch.length;
    }
    return result(false);
  }

  for (const entry of remainingEntries) {
    request.signal.throwIfAborted();
    if (candidates.length >= request.maxItems) { unfinished = true; break; }
    const previousAfter = scan.after;
    if (entry.store) {
      scan.after = entry.path;
      // Store conversations are listed by metadata; their bodies are not content-searched yet.
      partial = scan.incomplete = true;
      continue;
    }
    const file = entry.file!;
    // A fresh request may yield before any body work. A retained native step
    // gets one indivisible row on resume, preventing equal-budget starvation.
    if (!scan.current && request.scanDeadlineAtMs !== undefined && Date.now() >= request.scanDeadlineAtMs) { unfinished = true; break; }
    const [metadata, info] = await Promise.all([readCursorMetadata(file), lstat(file.path)]);
    if (!metadata.supported) { partial = scan.incomplete = true; scan.after = file.path; delete scan.current; continue; }
    const candidate = cursorFileCandidate(file, metadata, metadata.updatedAtMs ?? info.mtimeMs);
    if (!scan.current) scan.current = { path: file.path, position: 0, ordinal: 0,
      witness: await cursorFileWitness(file.path, undefined, request.signal) };
    const progress = scan.current;
    if (progress.path !== file.path) return { ok: false, code: 'source_invalid' };
    const current = await cursorFileWitness(file.path, progress.witness.size, request.signal, progress.witness);
    if (current.identity !== progress.witness.identity || current.prefix !== progress.witness.prefix) return { ok: false, code: 'source_invalid' };
    let complete = false;
    try {
      const hit = await searchExternalSessionContent({ query,
        ...(previous?.current ? {} : { paths: [file.path], ripgrep: request.ripgrep }), control,
        isScanComplete: () => complete,
        async decode(matchText) {
          let found: { id: string; snippet: string; messageIndex: number } | undefined;
          let sourcePartial = false;
          if (progress.position >= progress.witness.size) {
            complete = true;
            return { records: [], partial: false };
          }
          const handle = await open(file.path, 'r');
          try {
            const page = await readJsonlFileForwardLines({
              filePath: file.path,
              offsetBytes: progress.position,
              maxBytes: Math.max(1, progress.witness.size - progress.position),
              maxItems: Number.MAX_SAFE_INTEGER,
              maxOversizeLineBytes: Math.max(1, progress.witness.size),
              fileSystem: {
                stat: async () => ({ size: progress.witness.size, mtimeMs: info.mtimeMs }),
                async read(_path, position, length) {
                  request.signal.throwIfAborted();
                  const buffer = Buffer.alloc(length);
                  const read = await handle.read(buffer, 0, length, position);
                  return buffer.subarray(0, read.bytesRead);
                },
              },
              onDiagnostic() {
                sourcePartial = true;
                scan.incomplete = true;
              },
              onLine(line) {
                const incompleteTail = line.value === null && line.rawLine !== 'null' && line.endOffsetBytes === progress.witness.size;
                if (incompleteTail) {
                  sourcePartial = true;
                  scan.incomplete = true;
                  complete = true;
                  throw STOP_CONTENT_SCAN;
                }
                const record = decodeCursorNativeRecord(line.value, line.startOffsetBytes, metadata.createdAtMs ?? info.mtimeMs);
                const snippet = record.text === undefined ? null : matchText(record.text);
                sourcePartial ||= record.partial;
                scan.incomplete ||= record.partial;
                const ordinal = progress.ordinal;
                progress.ordinal += 1;
                progress.position = Math.min(progress.witness.size, line.endOffsetBytes + 1);
                if (snippet !== null) {
                  found = { id: record.item.id, snippet, messageIndex: ordinal };
                  complete = true;
                  throw STOP_CONTENT_SCAN;
                }
                control.checkWork();
              },
            });
            sourcePartial ||= !!page.diagnostics?.length || page.truncated;
            scan.incomplete ||= sourcePartial;
            progress.position = page.nextOffsetBytes;
            complete = true;
          } catch (error) {
            if (error !== STOP_CONTENT_SCAN) throw error;
          } finally {
            await handle.close();
          }
          return { records: found ? [found] : [], partial: sourcePartial };
        },
      });
      partial ||= hit.partial || scan.incomplete === true;
      const verified = await cursorFileWitness(file.path, progress.witness.size, request.signal, progress.witness);
      if (verified.identity !== progress.witness.identity || verified.prefix !== progress.witness.prefix) return { ok: false, code: 'source_invalid' };
      scan.after = file.path; delete scan.current;
      if (hit.match) {
        const matchedCandidate: AgentExternalSessionCandidate = { ...candidate, match: hit.match };
        if (!fitsWithProposed(matchedCandidate, true)) {
          if (!candidates.length) return createAgentExternalSessionsProducerOverflowFailure('Cursor candidate cannot fit the caller result budget.');
          scan.after = previousAfter;
          unfinished = true; break;
        }
        candidates.push(matchedCandidate);
      }
    } catch (error) {
      if (!(error instanceof ExternalSessionContentSearchYield)) throw error;
      unfinished = true; break;
    }
  }
  return result(unfinished);
}

/**
 * One row per root conversation; a subagent store belongs to its root. An
 * unrecognised store still lists as a row so its open reports the typed
 * unsupported-format failure instead of the row silently vanishing.
 */
async function readCursorCliStoreCandidate(
  store: CursorCliStoreConversation,
  request: AgentExternalSessionsListCandidatesRequest,
  updatedAtMs: number,
): Promise<AgentExternalSessionCandidate | null> {
  const linkData = CURSOR_CLI_LINK_DATA;
  try {
    const { head, state } = await readCursorCliStoreHead(store, request.readCandidateIndexState?.({ remoteSessionId: store.id, linkData }));
    if (head.subagentOf !== null) return null;
    const cwd = await readCursorCliStoreWorkingDirectory(store);
    return { remoteSessionId: store.id, title: head.title ?? store.id, ...(cwd ? { cwd } : {}), createdAtMs: head.createdAtMs,
      updatedAtMs, linkData, ...(request.readCandidateIndexState ? { candidateIndexState: state } : {}) };
  } catch (error) {
    if (!(error instanceof CursorCliStoreFormatError)) throw error;
    return { remoteSessionId: store.id, title: store.id, updatedAtMs, linkData };
  }
}
