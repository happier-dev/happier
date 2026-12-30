import { createExternalSessionCandidateMetadataMatcher } from '@happier-dev/plugin-sdk/sessions/external';
import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { stat } from 'node:fs/promises';
import {
  createExternalSessionContentSearchControl, ExternalSessionContentSearchYield,
  prefilterExternalSessionContentPaths, readJsonlFileForwardLines, searchExternalSessionContent,
} from '@happier-dev/plugin-sdk/sessions/file-stores';
import type { AgentExternalSessionCandidate, AgentExternalSessionsListCandidatesRequest, AgentExternalSessionsListCandidatesResult } from '@happier-dev/plugin-sdk/sessions/external';
import {
  decode, encode, GROK_IO_CONCURRENCY, grokFile, grokFileWithStat, GrokSourceError,
  listGrokSessions, readGrokSummary, record, resolvePhysicalGrokRoot, statGrokLegacyLog,
  type GrokSession,
} from './source.js';
import {
  isMissingGrokStore, listGrokHostSessions, readGrokHostSummary, statGrokHostLog, withGrokHostIndex, type GrokHostSession,
} from './agentHostStore.js';
import { decodeGrokRecord, grokFileSnapshot } from './transcript.js';

type Progress = { snapshot: string; offset: number; count: number; partial: boolean; match: { offset: number; index: number } | null };
function progress(value: unknown): Progress {
  if (!record(value) || typeof value.snapshot !== 'string' || typeof value.offset !== 'number' || !Number.isSafeInteger(value.offset) || value.offset < 0
    || typeof value.count !== 'number' || !Number.isSafeInteger(value.count) || value.count < 0 || typeof value.partial !== 'boolean'
    || (value.match !== null && (!record(value.match) || typeof value.match.offset !== 'number' || !Number.isSafeInteger(value.match.offset)
      || value.match.offset < 0 || value.match.offset >= value.offset || typeof value.match.index !== 'number'
      || !Number.isSafeInteger(value.match.index) || value.match.index < 0 || value.match.index >= value.count))) throw new GrokSourceError('source_invalid');
  return { snapshot: value.snapshot, offset: value.offset, count: value.count, partial: value.partial,
    match: value.match === null ? null : { offset: Number(value.match.offset), index: Number(value.match.index) } };
}

async function searchSession(
  root: string,
  physicalRoot: string,
  session: GrokSession,
  request: AgentExternalSessionsListCandidatesRequest,
  state: Progress,
  query: string,
) {
  const path = await grokFile(root, session, 'chat_history.jsonl', physicalRoot);
  const info = await stat(path, { bigint: true });
  const size = Number(info.size);
  if (state.snapshot && state.snapshot !== grokFileSnapshot(info)) throw new GrokSourceError('source_invalid');
  state.snapshot = grokFileSnapshot(info);
  if (state.offset > size) throw new GrokSourceError('source_invalid');
  const control = createExternalSessionContentSearchControl({ signal: request.signal, deadlineAtMs: request.scanDeadlineAtMs ?? request.deadlineAtMs });
  return searchExternalSessionContent({ query, control, isScanComplete: () => state.offset === size,
    async decode(matchText) {
      await control.prepare(async () => {
        if (state.offset >= size) return true;
        const page = await readJsonlFileForwardLines({ filePath: path, offsetBytes: state.offset,
          maxBytes: size - state.offset, maxItems: size - state.offset, maxOversizeLineBytes: size - state.offset,
          signal: request.signal,
          onDiagnostic: () => { state.partial = true; },
          onLine(line) {
            request.signal.throwIfAborted();
            const row = decodeGrokRecord(line.value, line.startOffsetBytes, line.endOffsetBytes);
            if (row) {
              state.partial ||= row.partial === true;
              if (!state.match && row.text !== undefined && matchText(row.text) !== null) state.match = { offset: line.startOffsetBytes, index: state.count };
              state.count++;
            }
            // Commit native position before yielding, including records with
            // no visible item. The scanner can consume its chunk once instead
            // of reopening/re-reading the same chunk for every short record.
            state.offset = Math.min(size, line.endOffsetBytes + 1);
            if (state.offset < size) control.checkWork();
          },
        });
        if (!page.reachedEnd) throw new GrokSourceError('source_invalid');
        state.offset = size;
        state.partial ||= page.truncated;
        return true;
      });
      request.signal.throwIfAborted();
      if (state.snapshot !== grokFileSnapshot(await stat(path, { bigint: true }))) throw new GrokSourceError('source_invalid');
      if (!state.match) return { records: [], partial: state.partial };
      const page = await readJsonlFileForwardLines({ filePath: path, offsetBytes: state.match.offset,
        maxBytes: size - state.match.offset, maxItems: 1, maxOversizeLineBytes: size - state.match.offset,
        signal: request.signal });
      const line = page.items[0];
      const row = line ? decodeGrokRecord(line.value, line.startOffsetBytes, line.endOffsetBytes) : null;
      const snippet = row?.text === undefined ? null : matchText(row.text);
      if (!row || snippet === null) throw new GrokSourceError('source_invalid');
      if (state.snapshot !== grokFileSnapshot(await stat(path, { bigint: true }))) throw new GrokSourceError('source_invalid');
      return { records: [{ id: row.item.id, snippet, messageIndex: state.match.index }], partial: state.partial };
    },
  });
}

async function searchHostSession(
  session: GrokHostSession,
  summary: Awaited<ReturnType<typeof readGrokHostSummary>>,
  request: AgentExternalSessionsListCandidatesRequest,
  state: Progress,
  query: string,
) {
  if (state.snapshot && state.snapshot !== summary.rootBlobId) throw new GrokSourceError('source_invalid');
  state.snapshot = summary.rootBlobId;
  const control = createExternalSessionContentSearchControl({
    signal: request.signal, deadlineAtMs: request.scanDeadlineAtMs ?? request.deadlineAtMs,
  });
  let complete = false;
  return searchExternalSessionContent({ query, control, isScanComplete: () => complete,
    async decode(matchText) {
      return withGrokHostIndex(session, summary, (ids, readMessage) => {
        if (state.offset > ids.length) throw new GrokSourceError('source_invalid');
        for (let position = state.offset; position < ids.length; position += 1) {
          request.signal.throwIfAborted();
          const message = readMessage(position);
          if (!state.match) {
            const match = message.textParts.find(part => matchText(part.text) !== null);
            if (match) state.match = { offset: position, index: state.count + match.position };
          }
          state.offset = position + 1;
          state.count += message.items.length;
          state.partial ||= message.partial;
          if (state.offset < ids.length) control.checkWork();
        }
        complete = true;
        if (!state.match) return { records: [], partial: state.partial };
        const position = state.match.offset;
        const matchingParts = readMessage(position).textParts;
        for (const part of matchingParts) {
          const snippet = matchText(part.text);
          if (snippet !== null) {
            return { records: [{ id: part.id, snippet, messageIndex: state.match.index }], partial: state.partial };
          }
        }
        throw new GrokSourceError('source_invalid');
      });
    },
  });
}

type BrowseSession = ({ kind: 'legacy' } & GrokSession) | ({ kind: 'host' } & GrokHostSession);

type PrefetchedSummary =
  | Readonly<{ ok: true; kind: 'legacy'; summary: Awaited<ReturnType<typeof readGrokSummary>>; historyPath?: string; historyMissing?: boolean }>
  | Readonly<{ ok: true; kind: 'host'; summary: Awaited<ReturnType<typeof readGrokHostSummary>> }>
  | Readonly<{ ok: true; kind: 'log'; summary: { cwd: undefined; title: undefined; createdAtMs: null; updatedAtMs: number };
    logFacts: NonNullable<AgentExternalSessionCandidate['logFacts']> }>
  | Readonly<{ ok: false; error: unknown }>;

export async function listGrokCandidates(root: string, request: AgentExternalSessionsListCandidatesRequest): Promise<AgentExternalSessionsListCandidatesResult> {
  const query = request.searchTerm ?? ''; const target = request.logFacts ? 'localHistory' : request.searchTarget ?? 'metadata';
  let after = ''; let pending: string | undefined; let state: Progress | undefined;
  if (request.cursor) {
    const cursor = decode(request.cursor);
    if (cursor.v !== 1 || cursor.root !== root || cursor.query !== query || cursor.target !== target || typeof cursor.after !== 'string'
      || (cursor.pending !== undefined && typeof cursor.pending !== 'string') || ((cursor.pending === undefined) !== (cursor.progress === undefined))) throw new GrokSourceError('source_invalid');
    after = cursor.after;
    if (typeof cursor.pending === 'string') { pending = cursor.pending; state = progress(cursor.progress); }
  }
  const [physicalRoot, host] = await Promise.all([
    resolvePhysicalGrokRoot(root).catch((error: unknown) => {
      if (isMissingGrokStore(error)) return null;
      throw error;
    }),
    listGrokHostSessions(root, request.signal),
  ]);
  if (!physicalRoot && !host && !request.logFacts) throw new GrokSourceError('source_unreachable');
  const native = new Map<string, BrowseSession>();
  if (physicalRoot) {
    for (const session of await listGrokSessions(root, request.signal, physicalRoot)) {
      if (session.id > after) native.set(session.id, { kind: 'legacy', ...session });
    }
  }
  for (const session of host?.sessions ?? []) {
    if (session.id > after) native.set(session.id, { kind: 'host', ...session });
  }
  const sessions = [...native.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  if (pending && sessions[0]?.id !== pending) throw new GrokSourceError('source_invalid');
  const candidates: AgentExternalSessionCandidate[] = [];
  let candidatesBytes = 0;
  let partial = false;
  let nextCursor: string | null = null;
  const page = (cursor: string | null): AgentExternalSessionsListCandidatesResult => ({
    candidates, nextCursor: cursor, searchIncomplete: partial || (!request.logFacts && cursor !== null),
    ...(target === 'content' ? { contentCoverage: partial || cursor !== null ? 'partial' : 'complete' } : {}),
  });
  const envelopeBaseBytes = (cursor: string | null) => Buffer.byteLength(JSON.stringify({
    ok: true,
    value: {
      candidates: [],
      nextCursor: cursor,
      searchIncomplete: partial || (!request.logFacts && cursor !== null),
      ...(target === 'content' ? { contentCoverage: partial || cursor !== null ? 'partial' : 'complete' } : {}),
    },
  }));

  let prefilteredPaths: ReadonlySet<string> | null = null;
  // Legacy text blocks join with newlines that are absent from the source JSONL.
  if (target === 'content' && query && !query.includes('\n') && request.ripgrep && physicalRoot
    && sessions.some(session => session.kind === 'legacy') && !pending) {
    try {
      prefilteredPaths = await prefilterExternalSessionContentPaths({
        query,
        paths: [physicalRoot],
        glob: 'chat_history.jsonl',
        maxDepth: 3,
        ripgrep: request.ripgrep,
        signal: request.signal,
        logger: request.logger,
      });
    } catch {
      request.signal.throwIfAborted();
      prefilteredPaths = null;
    }
  }

  const matchesMetadata = createExternalSessionCandidateMetadataMatcher(query);
  const deadline = request.scanDeadlineAtMs ?? request.deadlineAtMs;
  let batchStart = 0;
  let batchSummaries: PrefetchedSummary[] = [];

  async function getPrefetched(index: number): Promise<PrefetchedSummary> {
    if (index < batchStart || index >= batchStart + batchSummaries.length) {
      const batchSize = (deadline !== undefined && Date.now() >= deadline) || pending !== undefined
        ? 1
        : Math.min(GROK_IO_CONCURRENCY, sessions.length - index);
      batchStart = index;
      batchSummaries = await mapWithConcurrency(
        sessions.slice(index, index + batchSize),
        GROK_IO_CONCURRENCY,
        async (session): Promise<PrefetchedSummary> => {
          try {
            if (request.logFacts) {
              const { mtimeMs, ...logFacts } = session.kind === 'host' ? await statGrokHostLog(session)
                : await statGrokLegacyLog(root, session, physicalRoot!);
              return { ok: true, kind: 'log', summary: { cwd: undefined, title: undefined, createdAtMs: null, updatedAtMs: mtimeMs }, logFacts };
            }
            if (session.kind === 'host') return { ok: true, kind: 'host', summary: await readGrokHostSummary(session) };
            const summary = await readGrokSummary(root, session, physicalRoot!);
            if (prefilteredPaths !== null) {
              try {
                const hist = await grokFileWithStat(root, session, 'chat_history.jsonl', physicalRoot!);
                return { ok: true, kind: 'legacy', summary, historyPath: hist.path };
              } catch (err) {
                request.signal.throwIfAborted();
                if (err instanceof GrokSourceError && err.code === 'source_invalid') return { ok: false, error: err };
                return { ok: true, kind: 'legacy', summary, historyMissing: true };
              }
            }
            return { ok: true, kind: 'legacy', summary };
          } catch (error) {
            return { ok: false, error };
          }
        }, { signal: request.signal },
      );
    }
    return batchSummaries[index - batchStart]!;
  }

  for (let index = 0; index < sessions.length; index++) {
    request.signal.throwIfAborted(); const session = sessions[index]!;
    const content = state ?? { snapshot: '', offset: 0, count: 0, partial: false, match: null };
    const continuation = () => encode({ v: 1, root, query, target, after, pending: session.id, progress: content });
    let addedCandidate: AgentExternalSessionCandidate | null = null;
    try {
      const prefetched = await getPrefetched(index);
      if (!prefetched.ok) throw prefetched.error;
      const summary = prefetched.summary;
      const candidate: AgentExternalSessionCandidate = { remoteSessionId: session.id, cwd: summary.cwd, updatedAtMs: summary.updatedAtMs,
        ...(prefetched.kind === 'log' ? { logFacts: prefetched.logFacts,
          ...(session.kind === 'legacy' ? { linkData: { grokSessionRelDir: session.relDir } } : {}) } : {}),
        ...(summary.title ? { title: summary.title } : {}),
        ...(summary.createdAtMs === null ? {} : { createdAtMs: summary.createdAtMs }) };
      if (target === 'content') {
        let found: Awaited<ReturnType<typeof searchSession>> | undefined;
        if (session.kind === 'host' && prefetched.kind === 'host') {
          found = await searchHostSession(session, prefetched.summary, request, content, query);
        } else if (session.kind === 'legacy' && prefetched.kind === 'legacy') {
          if (prefetched.historyMissing) partial = true;
          else if (prefilteredPaths === null || prefetched.historyPath === undefined || prefilteredPaths.has(prefetched.historyPath)) {
            found = await searchSession(root, physicalRoot!, session, request, content, query);
          }
        }
        if (found) {
          partial ||= found.partial;
          if (found.match) addedCandidate = { ...candidate, match: found.match, ...(!found.partial ? { messageCount: content.count } : {}) };
        }
      } else if (matchesMetadata(summary.title, summary.cwd, session.id)) {
        addedCandidate = candidate;
      }
    } catch (error) {
      request.signal.throwIfAborted();
      if (error instanceof ExternalSessionContentSearchYield) { nextCursor = continuation(); break; }
      if (error instanceof GrokSourceError && error.code === 'source_invalid') throw error;
      if (!request.logFacts || !isMissingGrokStore(error)) partial = true;
    }
    const addedBytes = addedCandidate
      ? (candidates.length > 0 ? 1 : 0) + Buffer.byteLength(JSON.stringify(addedCandidate))
      : 0;
    const remainingCursor = index < sessions.length - 1 ? encode({ v: 1, root, query, target, after: session.id }) : null;
    if (envelopeBaseBytes(remainingCursor) + candidatesBytes + addedBytes > request.maxSerializedBytes) {
      if (candidates.length === 0) throw new GrokSourceError('agent_error');
      nextCursor = encode({ v: 1, root, query, target, after }); break;
    }
    if (addedCandidate) {
      candidates.push(addedCandidate);
      candidatesBytes += addedBytes;
    }
    after = session.id; state = undefined;
    if (index < sessions.length - 1 && (candidates.length >= request.maxItems
      || (deadline !== undefined && Date.now() >= deadline))) {
      nextCursor = encode({ v: 1, root, query, target, after }); break;
    }
  }
  return page(nextCursor);
}
