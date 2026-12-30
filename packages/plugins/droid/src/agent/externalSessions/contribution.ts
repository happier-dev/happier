import { createExternalSessionCandidateMetadataMatcher, createExternalSessionFileObservation } from '@happier-dev/plugin-sdk/sessions/external';
import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { createExternalSessionContentSearchControl, ExternalSessionContentSearchYield,
  prefilterExternalSessionContentPaths, searchExternalSessionContent,
  type ExternalSessionContentSearchPageProgress } from '@happier-dev/plugin-sdk/sessions/file-stores';
import { getAgentExternalSessionsInvocationFailure, createAgentExternalSessionsProducerOverflowFailure,
  type AgentExternalSessionCandidate, type AgentExternalSessionsContribution, type AgentExternalSessionsInvocationBounds,
  type AgentExternalSessionsResult, type AgentExternalSessionsListCandidatesResult, type AgentExternalSessionSource,
  type AgentExternalSessionsTranscriptPage, type AgentExternalSessionsReadAfterTranscriptResult,
  type AgentExternalSessionTranscriptItem,
} from '@happier-dev/plugin-sdk/sessions/external';
import { authorizeDroidFile, DroidReadError, droidInventory, resolveCanonicalDroidRoots,
  resolveDroidSource, type DroidSource } from './source.js';
import { decode, digest, encode, fileIdentityFromStat, index, readDroidSessionHeader,
  readDroidTranscript, readDroidTranscriptDelta, record, type DroidSessionHeader, type DroidTranscript } from './transcript.js';
import { FACTORY_CLOUD_SOURCE_KIND, listFactoryCloudCandidates, resolveFactoryCloudIdentity } from './factoryCloud.js';

const CONCURRENCY_LIMIT = 16;

function ok<T>(value: T): AgentExternalSessionsResult<T> { return { ok: true, value }; }
function byteLength(value: unknown): number { return Buffer.byteLength(JSON.stringify(value)); }

async function guard<T>(request: AgentExternalSessionsInvocationBounds, operation: () => Promise<AgentExternalSessionsResult<T>>): Promise<AgentExternalSessionsResult<T>> {
  const stopped = getAgentExternalSessionsInvocationFailure(request);
  if (stopped) return stopped;
  try {
    const result = await operation();
    return getAgentExternalSessionsInvocationFailure(request) ?? result;
  } catch (error) {
    const cancelled = getAgentExternalSessionsInvocationFailure(request);
    if (cancelled) return cancelled;
    if (error instanceof DroidReadError) return { ok: false, code: error.code, message: error.message };
    return { ok: false, code: 'source_unreachable', message: 'Droid native session storage is unreadable.', retryable: true };
  }
}

type SearchCursor = {
  v: 1; root: string; query: string; target: string; after: string; partial: boolean; supported: number; unsupported: number;
  pending?: { file: string; digest: string; progress: ExternalSessionContentSearchPageProgress };
};
function readSearchCursor(raw: string | undefined, root: string, query: string, target: string): SearchCursor {
  const empty: SearchCursor = { v: 1, root, query, target, after: '', partial: false, supported: 0, unsupported: 0 };
  if (!raw) return empty;
  const value = decode(raw);
  if (value.v !== 1 || value.root !== root || value.query !== query || value.target !== target
    || typeof value.after !== 'string' || typeof value.partial !== 'boolean' || !index(value.supported) || !index(value.unsupported)) {
    throw new DroidReadError('invalid_request', 'Droid candidate continuation does not match this query.');
  }
  const cursor: SearchCursor = { ...empty, after: value.after, partial: value.partial, supported: value.supported, unsupported: value.unsupported };
  if (value.pending !== undefined) {
    const pending = value.pending;
    if (!record(pending) || typeof pending.file !== 'string' || typeof pending.digest !== 'string' || !record(pending.progress)) {
      throw new DroidReadError('invalid_request', 'Invalid Droid content continuation.');
    }
    const p = pending.progress;
    if (typeof p.complete !== 'boolean' || !index(p.itemCount) || (p.cursor !== undefined && (typeof p.cursor !== 'string' || !/^\d+$/.test(p.cursor)))
      || (p.match !== null && (!record(p.match) || typeof p.match.id !== 'string' || !index(p.match.distanceFromEnd)
        || p.match.distanceFromEnd < 1 || p.match.distanceFromEnd > p.itemCount
        || (p.match.cursor !== undefined && (typeof p.match.cursor !== 'string' || !/^\d+$/.test(p.match.cursor)))))) {
      throw new DroidReadError('invalid_request', 'Invalid Droid content progress.');
    }
    cursor.pending = { file: pending.file, digest: pending.digest,
      progress: { complete: p.complete, itemCount: p.itemCount, ...(typeof p.cursor === 'string' ? { cursor: p.cursor } : {}),
        match: record(p.match) ? { id: String(p.match.id), distanceFromEnd: Number(p.match.distanceFromEnd),
          ...(typeof p.match.cursor === 'string' ? { cursor: p.match.cursor } : {}) } : null } };
  }
  return cursor;
}

type TranscriptCursor = {
  v: 1; file: string; session: string; identity: string;
  size: number; digest: string; count: number; selection: string; position: number; direction: string;
  // Fast-path idle & incremental append metadata
  mtimeNs?: string; ctimeNs?: string; partial?: boolean; atEnd?: boolean;
  leafId?: string | null;
  headWitnessDigest?: string; tailWitnessOffset?: number; tailWitnessDigest?: string;
  // Baseline prefix anchor carried across consecutive incremental appends
  baseSize?: number; baseDigest?: string; baseCount?: number; baseSelection?: string;
  lastItemId?: string;
};

function selection(items: readonly AgentExternalSessionTranscriptItem[], count: number): string {
  const ids = new Array<string>(count);
  for (let i = 0; i < count; i += 1) ids[i] = items[i]!.id;
  return digest(JSON.stringify(ids));
}

function matchesTranscriptPrefix(snapshot: DroidTranscript, prefixDigest: string, count: number, selectedItems: string): boolean {
  return snapshot.prefixDigest === prefixDigest && count <= snapshot.items.length
    && selection(snapshot.items, count) === selectedItems;
}

function transcriptCursor(
  file: string,
  snapshot: DroidTranscript,
  position: number,
  direction: string,
  count = snapshot.items.length,
  precomputedSelection?: string,
): TranscriptCursor {
  const sel = precomputedSelection ?? selection(snapshot.items, count);
  const atEnd = count === snapshot.items.length;
  return {
    v: 1, file, session: snapshot.sessionId, identity: snapshot.identity,
    size: snapshot.size, digest: snapshot.digest, count, selection: sel, position, direction,
    mtimeNs: snapshot.mtimeNs, ctimeNs: snapshot.ctimeNs, partial: snapshot.partial, atEnd,
    leafId: snapshot.leafId,
    headWitnessDigest: snapshot.headWitnessDigest,
    tailWitnessOffset: snapshot.tailWitnessOffset,
    tailWitnessDigest: snapshot.tailWitnessDigest,
    baseSize: snapshot.size, baseDigest: snapshot.digest, baseCount: count, baseSelection: sel,
    ...(count > 0 ? { lastItemId: snapshot.items[count - 1]!.id } : {}),
  };
}

function readTranscriptCursor(raw: string, expectedSessionId: string, expectedFile?: string): TranscriptCursor {
  const value = decode(raw);
  if (value.v !== 1 || typeof value.file !== 'string' || (expectedFile !== undefined && value.file !== expectedFile)
    || value.session !== expectedSessionId || typeof value.identity !== 'string'
    || !index(value.size) || typeof value.digest !== 'string' || !index(value.count) || typeof value.selection !== 'string'
    || !index(value.position) || typeof value.direction !== 'string') {
    throw new DroidReadError('invalid_request', 'Invalid Droid transcript cursor.');
  }
  return {
    v: 1, file: value.file, session: expectedSessionId, identity: value.identity,
    size: value.size, digest: value.digest, count: value.count, selection: value.selection,
    position: value.position, direction: value.direction,
    ...(typeof value.mtimeNs === 'string' ? { mtimeNs: value.mtimeNs } : {}),
    ...(typeof value.ctimeNs === 'string' ? { ctimeNs: value.ctimeNs } : {}),
    ...(typeof value.partial === 'boolean' ? { partial: value.partial } : {}),
    ...(typeof value.atEnd === 'boolean' ? { atEnd: value.atEnd } : {}),
    ...(value.leafId === null || typeof value.leafId === 'string' ? { leafId: value.leafId } : {}),
    ...(typeof value.headWitnessDigest === 'string' ? { headWitnessDigest: value.headWitnessDigest } : {}),
    ...(index(value.tailWitnessOffset) ? { tailWitnessOffset: value.tailWitnessOffset } : {}),
    ...(typeof value.tailWitnessDigest === 'string' ? { tailWitnessDigest: value.tailWitnessDigest } : {}),
    ...(index(value.baseSize) ? { baseSize: value.baseSize } : {}),
    ...(typeof value.baseDigest === 'string' ? { baseDigest: value.baseDigest } : {}),
    ...(index(value.baseCount) ? { baseCount: value.baseCount } : {}),
    ...(typeof value.baseSelection === 'string' ? { baseSelection: value.baseSelection } : {}),
    ...(typeof value.lastItemId === 'string' ? { lastItemId: value.lastItemId } : {}),
  };
}

function candidateFromTranscript(snapshot: DroidTranscript, file: string): AgentExternalSessionCandidate {
  return {
    remoteSessionId: snapshot.sessionId, updatedAtMs: snapshot.updatedAtMs,
    ...(snapshot.createdAtMs === undefined ? {} : { createdAtMs: snapshot.createdAtMs }),
    ...(snapshot.cwd === undefined ? {} : { cwd: snapshot.cwd }),
    ...(snapshot.title === undefined ? {} : { title: snapshot.title }),
    ...(!snapshot.partial ? { messageCount: snapshot.items.length } : {}),
    linkData: { sessionFilePath: file },
  };
}

function isMissingDroidLog(error: unknown): boolean {
  return (record(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR'))
    || (error instanceof DroidReadError && error.code === 'source_unreachable');
}

async function statDroidLog(file: string) {
  const info = await stat(file);
  return info.isFile() ? { file, info } : null;
}

function candidateFromHeader(header: DroidSessionHeader, file: string): AgentExternalSessionCandidate {
  return {
    remoteSessionId: header.sessionId, updatedAtMs: header.updatedAtMs,
    ...(header.cwd === undefined ? {} : { cwd: header.cwd }),
    ...(header.title === undefined ? {} : { title: header.title }),
    linkData: { sessionFilePath: file },
  };
}

function diagnosticsFrom(partial: boolean, sourceDiagnostics?: DroidTranscript['sourceDiagnostics']) {
  return sourceDiagnostics
    ?? (partial ? [{ code: 'unsupported_native_record', severity: 'required' as const, count: 1, positions: [] }] : undefined);
}

/** O(P) byte-budget window sizing. Computes each item's JSON byte length ONCE
 * instead of re-stringifying and re-hashing the whole page on every shrink step. */
function selectItemsWithinByteBudget(
  windowItems: readonly AgentExternalSessionTranscriptItem[],
  fromEnd: boolean,
  emptyEnvelopeBytes: number,
  maxSerializedBytes: number | undefined,
): number {
  if (maxSerializedBytes === undefined || windowItems.length === 0) return windowItems.length;
  let used = emptyEnvelopeBytes;
  let count = 0;
  if (fromEnd) {
    for (let i = windowItems.length - 1; i >= 0; i -= 1) {
      const itemBytes = byteLength(windowItems[i]) + (count > 0 ? 1 : 0);
      if (used + itemBytes > maxSerializedBytes) break;
      used += itemBytes;
      count += 1;
    }
  } else {
    for (let i = 0; i < windowItems.length; i += 1) {
      const itemBytes = byteLength(windowItems[i]) + (count > 0 ? 1 : 0);
      if (used + itemBytes > maxSerializedBytes) break;
      used += itemBytes;
      count += 1;
    }
  }
  return count;
}

export function createDroidExternalSessionsContribution(options: { env?: NodeJS.ProcessEnv } = {}): AgentExternalSessionsContribution {
  const sourceFor = (source: AgentExternalSessionSource, recordedNativeSource?: true) =>
    resolveDroidSource(source, options.env ?? process.env, recordedNativeSource);

  async function locateFileOnly(source: DroidSource, remoteSessionId: string, signal: AbortSignal, supplied?: unknown): Promise<string> {
    const roots = await resolveCanonicalDroidRoots(source);
    if (typeof supplied === 'string') {
      return authorizeDroidFile(source, supplied, roots);
    }
    const inventory = await droidInventory(source, signal);
    // Bounded-concurrency 16KB head reads to match header.id === remoteSessionId
    for (let start = 0; start < inventory.files.length; start += CONCURRENCY_LIMIT) {
      const batch = inventory.files.slice(start, start + CONCURRENCY_LIMIT);
      const checked = await mapWithConcurrency(batch, CONCURRENCY_LIMIT, async path => {
        const file = await authorizeDroidFile(source, path, roots);
        try {
          const header = await readDroidSessionHeader(file, signal);
          return header.sessionId === remoteSessionId ? file : null;
        } catch (error) {
          if (error instanceof DroidReadError && error.code === 'unsupported') return null;
          throw error;
        }
      }, { signal: signal });
      const match = checked.find((f): f is string => f !== null);
      if (match) return match;
    }
    throw new DroidReadError('unsupported', 'No supported Droid native transcript matches this session.');
  }

  async function resolveIdentity(request: Parameters<AgentExternalSessionsContribution['resolveLinkIdentity']>[0]) {
    if (request.source.kind === FACTORY_CLOUD_SOURCE_KIND) return resolveFactoryCloudIdentity(request);
    return guard(request, async () => {
      const source = await sourceFor(request.source, request.recordedNativeSource);
      const supplied = request.linkData?.sessionFilePath ?? request.source.sessionFilePath;
      const file = await locateFileOnly(source, request.remoteSessionId, request.signal, supplied);
      if (typeof supplied === 'string') {
        const header = await readDroidSessionHeader(file, request.signal);
        if (header.sessionId !== request.remoteSessionId) {
          throw new DroidReadError('source_invalid', 'Droid session identity does not match its transcript.');
        }
      }
      return ok({ source: { ...source, sessionFilePath: file }, remoteSessionId: request.remoteSessionId, linkData: { sessionFilePath: file } });
    });
  }

  return {
    resolveSource(request) { return guard(request, async () => {
      if (request.source.kind === FACTORY_CLOUD_SOURCE_KIND) return ok({ source: request.source });
      const rootSource = await sourceFor(request.source, request.recordedNativeSource);
      const sessionFilePath = request.source.sessionFilePath;
      const source = typeof sessionFilePath === 'string'
        ? { ...rootSource, sessionFilePath }
        : rootSource;
      if (request.includeAccountingSource === false) return ok({ source });
      const inventory = await droidInventory(source, request.signal);
      return ok({ source, accountingSource: { rootPath: source.factoryDir, rootField: 'factoryDir',
        resourceKey: `droid:transcripts:${digest(source.factoryDir)}`, changeObservation: 'watch_file_changes' as const,
        watchFileChanges: { files: [...inventory.files], topologyDirectories: [...inventory.topologyDirectories] } } });
    }); },

    listCandidates(request) {
      if (request.source.kind === FACTORY_CLOUD_SOURCE_KIND) return listFactoryCloudCandidates(request);
      return guard(request, async () => {
      const source = await sourceFor(request.source);
      const query = request.searchTerm ?? '';
      const target = request.logFacts ? 'localHistory' : request.searchTarget ?? 'metadata';
      const cursor = readSearchCursor(request.cursor, source.factoryDir, query, target);
      const inventory = await droidInventory(source, request.signal);
      if (!inventory.available && !request.logFacts) throw new DroidReadError('source_unreachable', 'Droid native session roots are unavailable.');
      if (cursor.pending && !inventory.files.includes(cursor.pending.file)) throw new DroidReadError('unavailable', 'Droid content source disappeared.');

      const roots = await resolveCanonicalDroidRoots(source);
      const candidates: AgentExternalSessionCandidate[] = [];
      const control = createExternalSessionContentSearchControl({ signal: request.signal, deadlineAtMs: request.scanDeadlineAtMs ?? request.deadlineAtMs });
      let hasMore = false;
      const files = inventory.files.filter(file => file > cursor.after);
      const isContentSearch = target === 'content' && query.length > 0;
      const matchesMetadata = createExternalSessionCandidateMetadataMatcher(query);

      if (isContentSearch && !request.ripgrep) {
        throw new Error('File content search requires host ripgrep.');
      }

      // Authorize files in bounded batches and prefilter once per batch when ripgrep is available
      for (let batchStart = 0; batchStart < files.length; batchStart += CONCURRENCY_LIMIT) {
        request.signal.throwIfAborted();
        const batchPaths = files.slice(batchStart, batchStart + CONCURRENCY_LIMIT);
        if (request.logFacts) {
          const entries = await mapWithConcurrency(batchPaths, CONCURRENCY_LIMIT, async path => {
            try { return await statDroidLog(await authorizeDroidFile(source, path, roots)); }
            catch (error) { if (isMissingDroidLog(error)) return null; throw error; }
          }, { signal: request.signal });
          for (let i = 0; i < entries.length; i += 1) {
            cursor.after = batchPaths[i]!;
            const entry = entries[i];
            if (!entry) continue;
            const remoteSessionId = basename(cursor.after, '.jsonl');
            candidates.push({ remoteSessionId, updatedAtMs: Math.max(0, Math.trunc(entry.info.mtimeMs)),
              linkData: { sessionFilePath: cursor.after },
              logFacts: { primaryPath: entry.file, sizeBytes: entry.info.size } });
            if (candidates.length >= request.maxItems) {
              hasMore = batchStart + i < files.length - 1;
              break;
            }
          }
          if (candidates.length >= request.maxItems) break;
          continue;
        }
        const authorized = await mapWithConcurrency(batchPaths, CONCURRENCY_LIMIT, path => authorizeDroidFile(source, path, roots), { signal: request.signal });

        if (!isContentSearch) {
          // Fast metadata mode: bounded 16KB head reads with concurrency-16 (0 full-file reads, 0 SHA-256, 0 ACP items)
          const headers = await mapWithConcurrency(authorized, CONCURRENCY_LIMIT, async (file) => {
            try { return { ok: true as const, header: await readDroidSessionHeader(file, request.signal) }; }
            catch (error) {
              if (error instanceof DroidReadError && error.code === 'unsupported') return { ok: false as const };
              throw error;
            }
          }, { signal: request.signal });

          let stoppedEarly = false;
          for (let i = 0; i < batchPaths.length; i += 1) {
            const path = batchPaths[i]!;
            const file = authorized[i]!;
            const entry = headers[i]!;
            if (!entry.ok) {
              cursor.unsupported += 1; cursor.partial = true; cursor.after = path;
              continue;
            }
            const row = candidateFromHeader(entry.header, file);
            if (matchesMetadata(row.title, row.cwd, row.remoteSessionId)) {
              candidates.push(row);
            }
            cursor.pending = undefined; cursor.after = path; cursor.supported += 1; cursor.partial ||= entry.header.headerPartial;
            if (candidates.length >= request.maxItems) {
              hasMore = batchStart + i < files.length - 1;
              stoppedEarly = true;
              break;
            }
          }
          if (stoppedEarly) break;
          continue;
        }

        // Content search mode: prefilter entire batch ONCE via ripgrep (skipping full reads for non-matching files)
        const admittedPaths = await prefilterExternalSessionContentPaths({
          query,
          paths: authorized,
          ripgrep: request.ripgrep!,
          signal: request.signal,
        });

        type BatchItem =
          | { kind: 'unsupported' }
          | { kind: 'skipped_v2'; headerPartial: boolean }
          | { kind: 'transcript'; snapshot: DroidTranscript };

        const decoded = await mapWithConcurrency<string, BatchItem>(authorized, CONCURRENCY_LIMIT, async (file, idx) => {
          const path = batchPaths[idx]!;
          const isPending = cursor.pending?.file === path;
          const isAdmitted = isPending || admittedPaths === null || admittedPaths.has(file);
          try {
            if (!isAdmitted) {
              const header = await readDroidSessionHeader(file, request.signal);
              return { kind: 'skipped_v2', headerPartial: header.headerPartial };
            }
            const snapshot = await readDroidTranscript(file, request.signal);
            return { kind: 'transcript', snapshot };
          } catch (error) {
            if (error instanceof DroidReadError && error.code === 'unsupported') return { kind: 'unsupported' };
            throw error;
          }
        }, { signal: request.signal });

        let stoppedEarly = false;
        for (let i = 0; i < batchPaths.length; i += 1) {
          const path = batchPaths[i]!;
          const file = authorized[i]!;
          const entry = decoded[i]!;
          if (entry.kind === 'unsupported') {
            cursor.unsupported += 1; cursor.partial = true; cursor.after = path;
            continue;
          }
          if (entry.kind === 'skipped_v2') {
            cursor.pending = undefined; cursor.after = path; cursor.supported += 1; cursor.partial ||= entry.headerPartial;
            continue;
          }
          const snapshot = entry.snapshot;
          if (cursor.pending && (cursor.pending.file !== path || cursor.pending.digest !== snapshot.digest)) {
            throw new DroidReadError('unavailable', 'Droid transcript changed during content search.');
          }
          const row = candidateFromTranscript(snapshot, file);
          cursor.pending ??= { file: path, digest: snapshot.digest, progress: { complete: false, itemCount: 0, match: null } };
          const progress = cursor.pending.progress;
          try {
            const found = await searchExternalSessionContent({
              query, control, pageProgress: progress,
              decode: async (matchText, rawCursor) => {
                const end = rawCursor === undefined ? snapshot.items.length : Number(rawCursor);
                if (!index(end) || end > snapshot.items.length) throw new DroidReadError('invalid_request', 'Invalid Droid content position.');
                const item = snapshot.items[end - 1];
                const snippet = item ? matchText(snapshot.texts[end - 1]!) : null;
                return {
                  records: item ? [{ id: item.id, ...(snippet === null ? {} : { snippet }) }] : [],
                  partial: false,
                  nextCursor: end > 1 ? String(end - 1) : null,
                };
              },
            });
            if (found.match) candidates.push({ ...row, match: found.match });
          } catch (error) {
            if (!(error instanceof ExternalSessionContentSearchYield)) throw error;
            hasMore = true; stoppedEarly = true; break;
          }
          cursor.pending = undefined; cursor.after = path; cursor.supported += 1; cursor.partial ||= snapshot.partial;
          if (candidates.length >= request.maxItems) {
            hasMore = batchStart + i < files.length - 1;
            stoppedEarly = true;
            break;
          }
        }
        if (stoppedEarly) break;
      }

      const coverage = cursor.supported === 0 && cursor.unsupported > 0 && !hasMore ? 'unsupported'
        : cursor.partial || hasMore ? 'partial' : 'complete';
      const value: AgentExternalSessionsListCandidatesResult = { candidates, nextCursor: hasMore ? encode(cursor) : null,
        searchIncomplete: !request.logFacts && (cursor.partial || hasMore), ...(target === 'content' ? { contentCoverage: coverage } : {}) };
      return byteLength({ ok: true, value }) <= request.maxSerializedBytes ? ok(value) : createAgentExternalSessionsProducerOverflowFailure('Droid candidate result exceeds its caller byte budget.');
    }); },

    localHistory: {
      storage: 'files',
      storageForSource: source => source.kind === 'droidFactoryDir' ? 'files' : null,
      describeLogs: request => guard(request, async () => {
        const source = await sourceFor(request.source);
        const roots = await resolveCanonicalDroidRoots(source);
        const hintFor = (candidate: typeof request.candidates[number]) => candidate.linkData?.sessionFilePath ?? candidate.paths?.[0];
        const filesById = request.candidates.some(candidate => typeof hintFor(candidate) !== 'string')
          ? new Map((await droidInventory(source, request.signal)).files.map(file => [basename(file, '.jsonl'), file]))
          : undefined;
        const logs = await mapWithConcurrency(request.candidates, CONCURRENCY_LIMIT, async candidate => {
          const { remoteSessionId } = candidate;
          const hint = hintFor(candidate);
          const path = typeof hint === 'string' ? hint : filesById?.get(remoteSessionId);
          const missing = { remoteSessionId, exists: false, paths: null, sizeBytes: null, subagentTranscripts: null, mtimeMs: null };
          if (path === undefined) return missing;
          if (basename(path, '.jsonl') !== remoteSessionId) {
            throw new DroidReadError('source_invalid', 'Droid history path does not match the session identity.');
          }
          try {
            const entry = await statDroidLog(await authorizeDroidFile(source, path, roots));
            return entry ? { remoteSessionId, exists: true, paths: [entry.file], sizeBytes: entry.info.size,
              subagentTranscripts: null, mtimeMs: Math.max(0, Math.trunc(entry.info.mtimeMs)) } : missing;
          } catch (error) {
            if (isMissingDroidLog(error)) return missing;
            throw error;
          }
        }, { signal: request.signal });
        return ok({ logs });
      }),
    },
    hydrateCandidates: request => guard(request, async () => {
      if (!request.candidates.some(candidate => candidate.logFacts)) return ok({ candidates: request.candidates });
      const source = await sourceFor(request.source);
      const roots = await resolveCanonicalDroidRoots(source);
      const candidates = await mapWithConcurrency(request.candidates, CONCURRENCY_LIMIT, async candidate => {
        if (!candidate.logFacts) return candidate;
        const hint = candidate.linkData?.sessionFilePath ?? candidate.logFacts.primaryPath;
        if (typeof hint !== 'string' || basename(hint, '.jsonl') !== candidate.remoteSessionId) return candidate;
        try {
          const file = await authorizeDroidFile(source, hint, roots);
          const header = await readDroidSessionHeader(file, request.signal);
          if (header.sessionId !== candidate.remoteSessionId) return candidate;
          return { ...candidate, ...(header.title === undefined ? {} : { title: header.title }),
            ...(header.cwd === undefined ? {} : { cwd: header.cwd }) };
        } catch (error) {
          if (isMissingDroidLog(error) || (error instanceof DroidReadError && error.code === 'unsupported')) return candidate;
          throw error;
        }
      }, { signal: request.signal });
      return ok({ candidates });
    }),
    resolveLinkIdentity: resolveIdentity,
    resolveLinkedIdentity: resolveIdentity,

    pageTranscript(request) { return guard(request, async () => {
      if (request.source.kind === FACTORY_CLOUD_SOURCE_KIND) return { ok: false, code: 'unsupported' };
      const source = await sourceFor(request.source, request.recordedNativeSource);
      const supplied = request.source.sessionFilePath;
      const file = await locateFileOnly(source, request.remoteSessionId, request.signal, supplied);
      const previous = request.cursor ? readTranscriptCursor(request.cursor, request.remoteSessionId, file) : null;
      const snapshot = await readDroidTranscript(file, request.signal, { prefixDigestAtBytes: previous?.size });
      if (snapshot.sessionId !== request.remoteSessionId) {
        throw new DroidReadError(typeof supplied === 'string' ? 'source_invalid' : 'unsupported',
          'Droid session identity does not match its transcript.');
      }
      if (previous && (previous.identity !== snapshot.identity || previous.size > snapshot.size || previous.direction !== request.direction
        || !matchesTranscriptPrefix(snapshot, previous.digest, previous.count, previous.selection))) {
        throw new DroidReadError('unavailable', 'Droid transcript changed during paging.');
      }
      const count = previous?.count ?? snapshot.items.length;
      const older = request.direction === 'older';
      const position = previous?.position ?? (older ? count : 0);
      if (position > count) throw new DroidReadError('invalid_request', 'Droid transcript position is unavailable.');
      const maxCount = Math.min(request.maxItems, older ? position : count - position);
      const windowStart = older ? position - maxCount : position;
      const windowEnd = windowStart + maxCount;
      const windowItems = snapshot.items.slice(windowStart, windowEnd);
      const pageDiag = diagnosticsFrom(snapshot.partial, snapshot.sourceDiagnostics);
      const tail = transcriptCursor(file, snapshot, snapshot.items.length, 'tail');
      const tailCursorStr = encode(tail);
      const pageCursor = (position: number) => encode({ ...(previous ?? tail), position, direction: request.direction });

      const buildPage = (itemCount: number): AgentExternalSessionsTranscriptPage => {
        const start = older ? position - itemCount : position;
        const end = start + itemCount;
        const next = older ? start : end;
        const more = older ? next > 0 : next < count;
        return {
          items: snapshot.items.slice(start, end),
          hasMore: more,
          nextCursor: more ? pageCursor(next) : null,
          tailCursor: tailCursorStr,
          diagnostics: pageDiag,
        };
      };

      // O(P) sizing: first test if full window fits or estimate envelope with worst-case nextCursor
      let size = maxCount;
      if (request.maxSerializedBytes !== undefined && maxCount > 0) {
        const probeNextCursor = pageCursor(older ? position - 1 : position + 1);
        const emptyWithNextBytes = byteLength({
          ok: true,
          value: { items: [], hasMore: true, nextCursor: probeNextCursor, tailCursor: tailCursorStr, diagnostics: pageDiag },
        });
        const fitCount = selectItemsWithinByteBudget(windowItems, older, emptyWithNextBytes, request.maxSerializedBytes);
        // If all items might fit with hasMore=false, try maxCount; otherwise start at max(1, fitCount)
        size = fitCount >= maxCount ? maxCount : Math.max(1, fitCount);
      }

      while (true) {
        const value = buildPage(size);
        if (request.maxSerializedBytes === undefined || byteLength({ ok: true, value }) <= request.maxSerializedBytes) return ok(value);
        if (size <= 1) return createAgentExternalSessionsProducerOverflowFailure('Droid transcript item exceeds its caller byte budget.');
        size -= 1;
      }
    }); },

    readAfterTranscript(request) { return guard<AgentExternalSessionsReadAfterTranscriptResult>(request, async () => {
      if (request.source.kind === FACTORY_CLOUD_SOURCE_KIND) return { ok: false, code: 'unsupported' };
      const source = await sourceFor(request.source, request.recordedNativeSource);
      const roots = await resolveCanonicalDroidRoots(source);
      const previous = readTranscriptCursor(request.cursor, request.remoteSessionId);
      if (previous.direction !== 'tail') throw new DroidReadError('invalid_request', 'Droid read-after requires a tail cursor.');

      // Authorize file without reading it yet
      let file: string;
      try {
        const candidatePath = typeof request.source.sessionFilePath === 'string'
          ? request.source.sessionFilePath
          : previous.file;
        file = await authorizeDroidFile(source, candidatePath, roots);
      } catch (error) {
        if (error instanceof DroidReadError && error.code === 'source_unreachable') return ok({ outcome: 'source_unavailable' as const });
        throw error;
      }
      if (previous.file !== file) throw new DroidReadError('invalid_request', 'Invalid Droid transcript cursor.');

      // 1. O(1) Idle fast-path via stat(bigint): 0 bytes read, 0 SHA-256!
      const info = await stat(file, { bigint: true });
      const currentIdentity = fileIdentityFromStat(info);
      if (previous.atEnd === true
        && previous.partial === false
        && previous.identity === currentIdentity
        && BigInt(previous.size) === info.size
        && previous.mtimeNs !== undefined && previous.mtimeNs === info.mtimeNs.toString()
        && previous.ctimeNs !== undefined && previous.ctimeNs === info.ctimeNs.toString()) {
        return ok({ outcome: 'already_current' as const });
      }

      // 2. O(deltaBytes) Incremental append fast-path when file grew monotonically from tail
      if (previous.atEnd === true
        && previous.identity === currentIdentity
        && Number(info.size) > previous.size
        && previous.leafId !== undefined
        && previous.headWitnessDigest !== undefined
        && previous.tailWitnessOffset !== undefined
        && previous.tailWitnessDigest !== undefined) {
        const delta = await readDroidTranscriptDelta(file, {
          previousSize: previous.size,
          previousLeafId: previous.leafId,
          headWitnessDigest: previous.headWitnessDigest,
          tailWitnessOffset: previous.tailWitnessOffset,
          tailWitnessDigest: previous.tailWitnessDigest,
          expectedIdentity: previous.identity,
          signal: request.signal,
        });
        if (delta.kind === 'delta') {
          const combinedPartial = Boolean(previous.partial) || delta.partial;
          const deltaDiag = diagnosticsFrom(combinedPartial, delta.sourceDiagnostics);
          if (delta.items.length === 0) {
            return combinedPartial
              ? ok({ outcome: 'read_failed' as const, diagnostics: deltaDiag })
              : ok({ outcome: 'already_current' as const });
          }
          const maxTake = Math.min(request.maxItems, delta.items.length);
          const windowItems = delta.items.slice(0, maxTake);
          const makeDeltaCursor = (take: number): TranscriptCursor => {
            const totalCount = previous.count + take;
            const reachedEnd = take === delta.items.length;
            return {
              v: 1, file, session: previous.session, identity: delta.identity,
              size: delta.size, digest: previous.digest, count: totalCount,
              selection: previous.selection, position: totalCount, direction: 'tail',
              mtimeNs: delta.mtimeNs, ctimeNs: delta.ctimeNs, partial: combinedPartial, atEnd: reachedEnd,
              leafId: reachedEnd ? delta.leafId : undefined,
              headWitnessDigest: previous.headWitnessDigest,
              tailWitnessOffset: delta.tailWitnessOffset,
              tailWitnessDigest: delta.tailWitnessDigest,
              baseSize: previous.baseSize ?? previous.size,
              baseDigest: previous.baseDigest ?? previous.digest,
              baseCount: previous.baseCount ?? previous.count,
              baseSelection: previous.baseSelection ?? previous.selection,
              lastItemId: delta.items[take - 1]!.id,
            };
          };
          const buildDelta = (take: number): AgentExternalSessionsReadAfterTranscriptResult => ({
            outcome: 'advanced',
            items: delta.items.slice(0, take),
            nextCursor: encode(makeDeltaCursor(take)),
            boundary: delta.items[take - 1]!.id,
            hasMore: take < delta.items.length,
            diagnostics: deltaDiag,
          });

          let size = maxTake;
          if (request.maxSerializedBytes !== undefined && maxTake > 0) {
            const probeCursor = encode(makeDeltaCursor(maxTake));
            const emptyBytes = byteLength({
              ok: true,
              value: { outcome: 'advanced', items: [], nextCursor: probeCursor, boundary: delta.items[maxTake - 1]!.id, hasMore: true, diagnostics: deltaDiag },
            });
            const fitCount = selectItemsWithinByteBudget(windowItems, false, emptyBytes, request.maxSerializedBytes);
            size = Math.max(1, Math.min(maxTake, fitCount));
          }
          while (true) {
            const value = buildDelta(size);
            if (request.maxSerializedBytes === undefined || byteLength({ ok: true, value }) <= request.maxSerializedBytes) return ok(value);
            if (size <= 1) return createAgentExternalSessionsProducerOverflowFailure('Droid transcript item exceeds its caller byte budget.');
            size -= 1;
          }
        }
      }

      // 3. Full single-pass replay fallback (forks, rewrites, hasMore continuation, legacy cursor)
      const checkBaseSize = previous.baseSize ?? previous.size;
      const checkBaseDigest = previous.baseDigest ?? previous.digest;
      const checkBaseCount = previous.baseCount ?? previous.count;
      const checkBaseSelection = previous.baseSelection ?? previous.selection;

      const snapshot = await readDroidTranscript(file, request.signal, { prefixDigestAtBytes: checkBaseSize });
      if (snapshot.sessionId !== request.remoteSessionId) {
        throw new DroidReadError('source_invalid', 'Droid session identity does not match its transcript.');
      }

      if (previous.identity !== snapshot.identity
        || previous.size > snapshot.size
        || previous.count > snapshot.items.length
        || !matchesTranscriptPrefix(snapshot, checkBaseDigest, checkBaseCount, checkBaseSelection)
        || (previous.lastItemId !== undefined && previous.count > 0 && snapshot.items[previous.count - 1]?.id !== previous.lastItemId)) {
        return ok({ outcome: 'source_replaced' as const });
      }
      if (previous.count === snapshot.items.length) {
        return snapshot.partial && previous.size !== snapshot.size
          ? ok({ outcome: 'read_failed' as const, diagnostics: diagnosticsFrom(snapshot.partial, snapshot.sourceDiagnostics) })
          : ok({ outcome: 'already_current' as const });
      }

      const maxTake = Math.min(request.maxItems, snapshot.items.length - previous.count);
      const windowItems = snapshot.items.slice(previous.count, previous.count + maxTake);
      const diag = diagnosticsFrom(snapshot.partial, snapshot.sourceDiagnostics);
      const buildAdvanced = (take: number): AgentExternalSessionsReadAfterTranscriptResult => {
        const count = previous.count + take;
        return {
          outcome: 'advanced',
          items: snapshot.items.slice(previous.count, count),
          nextCursor: encode(transcriptCursor(file, snapshot, count, 'tail', count)),
          boundary: snapshot.items[count - 1]!.id,
          hasMore: count < snapshot.items.length,
          diagnostics: diag,
        };
      };

      let size = maxTake;
      if (request.maxSerializedBytes !== undefined && maxTake > 0) {
        const probeCursor = encode(transcriptCursor(file, snapshot, previous.count + maxTake, 'tail', previous.count + maxTake, snapshot.digest));
        const emptyBytes = byteLength({
          ok: true,
          value: { outcome: 'advanced', items: [], nextCursor: probeCursor, boundary: snapshot.items[previous.count + maxTake - 1]!.id, hasMore: true, diagnostics: diag },
        });
        const fitCount = selectItemsWithinByteBudget(windowItems, false, emptyBytes, request.maxSerializedBytes);
        size = Math.max(1, Math.min(maxTake, fitCount));
      }
      while (true) {
        const value = buildAdvanced(size);
        if (request.maxSerializedBytes === undefined || byteLength({ ok: true, value }) <= request.maxSerializedBytes) return ok(value);
        if (size <= 1) return createAgentExternalSessionsProducerOverflowFailure('Droid transcript item exceeds its caller byte budget.');
        size -= 1;
      }
    }); },
  };
}
export const droidExternalSessionsContribution: AgentExternalSessionsContribution = createDroidExternalSessionsContribution();

export const droidExternalSessionObservation = createExternalSessionFileObservation({
  resourceIdentity: ({ source, remoteSessionId }) => [source.kind, String(source.factoryDir), remoteSessionId],
  async resolveFiles({ source }, signal) {
    if (source.kind === FACTORY_CLOUD_SOURCE_KIND || typeof source.sessionFilePath !== 'string') return null;
    const root = await resolveDroidSource(source, process.env);
    signal.throwIfAborted();
    return { files: [await authorizeDroidFile(root, source.sessionFilePath)] };
  },
});
