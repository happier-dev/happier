import { lstat, open } from 'node:fs/promises';
import type { AgentExternalSessionCandidate, AgentExternalSessionsListCandidatesRequest, AgentExternalSessionsListCandidatesResult, AgentExternalSessionsResult } from '@happier-dev/plugin-sdk/sessions/external';
import {
  createAgentExternalSessionsProducerOverflowFailure,
  createExternalSessionCandidateArrayByteCounter,
  createExternalSessionCandidateMetadataMatcher,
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
  return entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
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

const STOP_CONTENT_SCAN = Symbol('STOP_CONTENT_SCAN');

export async function listCursorNativeCandidates(root: CursorNativeSource, request: AgentExternalSessionsListCandidatesRequest): Promise<AgentExternalSessionsResult<AgentExternalSessionsListCandidatesResult>> {
  const query = request.searchTerm ?? ''; const target = request.logFacts ? 'logFacts' : request.searchTarget ?? 'metadata';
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
  const result = (more: boolean): AgentExternalSessionsResult<AgentExternalSessionsListCandidatesResult> => ({ ok: true, value: {
    candidates, nextCursor: more ? encodeCursor(scan) : null,
    ...(target === 'content' ? { contentCoverage: partial || more ? 'partial' : 'complete' } : {}),
    ...(!request.logFacts && (partial || more) ? { searchIncomplete: true } : {}),
  } });
  const countCandidateBytes = createExternalSessionCandidateArrayByteCounter<AgentExternalSessionCandidate>(
    (candidate) => Buffer.byteLength(JSON.stringify(candidate), 'utf8'),
  );
  const fitsWithProposed = (proposed: AgentExternalSessionCandidate, more: boolean): boolean => {
    if (request.maxSerializedBytes === undefined) return true;
    const envelopeBytes = Buffer.byteLength(JSON.stringify({
      ok: true,
      value: {
        candidates: [],
        nextCursor: more ? encodeCursor(scan) : null,
        ...(target === 'content' ? { contentCoverage: partial || more ? 'partial' : 'complete' } : {}),
        ...(!request.logFacts && (partial || more) ? { searchIncomplete: true } : {}),
      },
    }), 'utf8');
    return envelopeBytes + countCandidateBytes(candidates, proposed) <= request.maxSerializedBytes;
  };
  const control = createExternalSessionContentSearchControl({ signal: request.signal,
    deadlineAtMs: request.scanDeadlineAtMs ?? request.deadlineAtMs });

  const remainingEntries = entries.filter((entry) => entry.path > scan.after);
  if (target !== 'content' || !query) {
    // Metadata browse/search: batch reads with bounded concurrency (cap 16)
    // while preserving exact sorted path order, deadlines, and cursor rollback.
    let cursorIndex = 0;
    while (cursorIndex < remainingEntries.length) {
      request.signal.throwIfAborted();
      if (candidates.length >= request.maxItems) { unfinished = true; break; }
      if (request.scanDeadlineAtMs !== undefined && Date.now() >= request.scanDeadlineAtMs) { unfinished = true; break; }
      const batchSize = Math.min(
        CURSOR_IO_CONCURRENCY,
        remainingEntries.length - cursorIndex,
        query ? CURSOR_IO_CONCURRENCY : Math.max(1, request.maxItems - candidates.length),
      );
      const batch = remainingEntries.slice(cursorIndex, cursorIndex + batchSize);
      const inspected = await Promise.all(batch.map(async (entry) => {
        if (request.logFacts) {
          const facts = await readCursorCandidateLog(entry);
          const candidate: AgentExternalSessionCandidate | null = facts ? {
            remoteSessionId: entry.store?.id ?? entry.file!.id, updatedAtMs: facts.mtimeMs,
            ...(entry.store ? { linkData: CURSOR_CLI_LINK_DATA } : {}),
            logFacts: {
              primaryPath: facts.primaryPath, sizeBytes: facts.sizeBytes,
              segments: facts.segments.map(({ path, sizeBytes }) => ({ path, sizeBytes })),
              ...(entry.file?.metadataPath ? { relatedPaths: [entry.file.metadataPath] } : {}),
            },
          } : null;
          return { kind: 'facts' as const, entry, candidate };
        }
        if (entry.store) {
          const stored = await readCursorCliStoreCandidate(entry.store, request);
          return { kind: 'store' as const, entry, candidate: stored };
        }
        const file = entry.file!;
        const [metadata, info] = await Promise.all([readCursorMetadata(file), lstat(file.path)]);
        if (!metadata.supported) return { kind: 'unsupported' as const, entry };
        const candidate: AgentExternalSessionCandidate = {
          remoteSessionId: file.id,
          title: metadata.title ?? file.id,
          ...(metadata.cwd === undefined ? {} : { cwd: metadata.cwd }),
          ...(metadata.createdAtMs === undefined ? {} : { createdAtMs: metadata.createdAtMs }),
          updatedAtMs: metadata.updatedAtMs ?? info.mtimeMs,
        };
        return { kind: 'file' as const, entry, candidate };
      }));
      let stopped = false;
      for (const item of inspected) {
        if (candidates.length >= request.maxItems) { unfinished = true; stopped = true; break; }
        const previousAfter = scan.after;
        if (item.kind === 'unsupported') {
          partial = true;
          scan.after = item.entry.path;
          delete scan.current;
          continue;
        }
        const candidate = item.candidate;
        if (!candidate) {
          scan.after = item.entry.path;
          continue;
        }
        if (!matchesMetadata(candidate.title, candidate.cwd, candidate.remoteSessionId)) {
          scan.after = item.entry.path;
          continue;
        }
        scan.after = item.entry.path;
        delete scan.current;
        if (!fitsWithProposed(candidate, true)) {
          if (!candidates.length) return createAgentExternalSessionsProducerOverflowFailure('Cursor candidate cannot fit the caller result budget.');
          scan.after = previousAfter;
          unfinished = true;
          stopped = true;
          break;
        }
        candidates.push(candidate);
      }
      if (stopped) break;
      cursorIndex += batch.length;
    }
    return result(unfinished);
  }

  for (const entry of remainingEntries) {
    request.signal.throwIfAborted();
    if (candidates.length >= request.maxItems) { unfinished = true; break; }
    const previousAfter = scan.after;
    if (entry.store) {
      scan.after = entry.path;
      // Store conversations are listed by metadata; their bodies are not content-searched yet.
      partial = true;
      continue;
    }
    const file = entry.file!;
    // A fresh request may yield before any body work. A retained native step
    // gets one indivisible row on resume, preventing equal-budget starvation.
    if (!scan.current && request.scanDeadlineAtMs !== undefined && Date.now() >= request.scanDeadlineAtMs) { unfinished = true; break; }
    const [metadata, info] = await Promise.all([readCursorMetadata(file), lstat(file.path)]);
    const candidate: AgentExternalSessionCandidate = { remoteSessionId: file.id, title: metadata.title ?? file.id,
      ...(metadata.cwd === undefined ? {} : { cwd: metadata.cwd }),
      ...(metadata.createdAtMs === undefined ? {} : { createdAtMs: metadata.createdAtMs }),
      updatedAtMs: metadata.updatedAtMs ?? info.mtimeMs };
    if (!metadata.supported) { partial = true; scan.after = file.path; delete scan.current; continue; }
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
async function readCursorCliStoreCandidate(store: CursorCliStoreConversation, request: AgentExternalSessionsListCandidatesRequest): Promise<AgentExternalSessionCandidate | null> {
  const linkData = CURSOR_CLI_LINK_DATA;
  const updatedAtMs = await storeUpdatedAtMs(store);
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

async function storeUpdatedAtMs(store: CursorCliStoreConversation): Promise<number> {
  // An empty WAL (one a reader created) is not a Cursor write.
  const times = await Promise.all([store.storePath, `${store.storePath}-wal`].map(async (path) => {
    try { const info = await lstat(path); return info.size > 0 ? info.mtimeMs : 0; }
    catch (error) { if (isRecord(error) && error.code === 'ENOENT') return 0; throw error; }
  }));
  return Math.max(...times);
}
