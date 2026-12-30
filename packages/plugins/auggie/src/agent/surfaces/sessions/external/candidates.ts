import { relative } from 'node:path';
import { createExternalSessionCandidateMetadataMatcher } from '@happier-dev/plugin-sdk/sessions/external';
import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import type { AgentExternalSessionCandidate, AgentExternalSessionsListCandidatesRequest, AgentExternalSessionsListCandidatesResult } from '@happier-dev/plugin-sdk/sessions/external';
import { createExternalSessionContentSearchControl, ExternalSessionContentSearchYield, searchExternalSessionContent,
  type ExternalSessionContentSearchPageProgress } from '@happier-dev/plugin-sdk/sessions/file-stores';
import { AuggieSourceError, auggieStampKey, decode, encode, fingerprint, readSessionStamp,
  readSessionWithStamp, record, listAuggieSessionFiles, type AuggieFileStamp, type AuggieSession, type AuggieStore } from './source.js';
import { auggieSearchText, extractAuggieMetadata, projectAuggieTranscript } from './transcript.js';

const CONCURRENCY_LIMIT = 16;

type Scan = { source: string; query: string; target: string; threads: boolean; after: string; partial: boolean;
  pending?: { id: string; revision: string; progress: ExternalSessionContentSearchPageProgress } };

function parseScan(cursor: string, base: Pick<Scan, 'source' | 'query' | 'target' | 'threads'>): Scan {
  const v = decode(cursor);
  if (!v || v.source !== base.source || v.query !== base.query || v.target !== base.target || v.threads !== base.threads
    || typeof v.after !== 'string' || typeof v.partial !== 'boolean') throw new AuggieSourceError('source_invalid');
  const result: Scan = { ...base, after: v.after, partial: v.partial };
  if (v.pending !== undefined) {
    const p = v.pending;
    if (!record(p) || typeof p.id !== 'string' || typeof p.revision !== 'string' || !record(p.progress)) throw new AuggieSourceError('source_invalid');
    const g = p.progress;
    if (typeof g.complete !== 'boolean' || !Number.isSafeInteger(g.itemCount) || Number(g.itemCount) < 0
      || (g.cursor !== undefined && (typeof g.cursor !== 'string' || !/^\d+$/u.test(g.cursor)))
      || (g.match !== null && (!record(g.match) || typeof g.match.id !== 'string'
        || !Number.isSafeInteger(g.match.distanceFromEnd) || Number(g.match.distanceFromEnd) < 0
        || (g.match.cursor !== undefined && (typeof g.match.cursor !== 'string' || !/^\d+$/u.test(g.match.cursor)))))) throw new AuggieSourceError('source_invalid');
    result.pending = { id: p.id, revision: p.revision, progress: { complete: g.complete, itemCount: Number(g.itemCount),
      ...(typeof g.cursor === 'string' ? { cursor: g.cursor } : {}), match: record(g.match)
        ? { id: String(g.match.id), distanceFromEnd: Number(g.match.distanceFromEnd), ...(typeof g.match.cursor === 'string' ? { cursor: g.match.cursor } : {}) } : null } };
  }
  return result;
}

export async function listAuggieCandidates(store: AuggieStore, request: AgentExternalSessionsListCandidatesRequest): Promise<AgentExternalSessionsListCandidatesResult> {
  const base = { source: fingerprint(store.root), query: request.searchTerm ?? '', target: request.logFacts ? 'logFacts' : request.searchTarget ?? 'metadata', threads: request.includeThreads === true };
  const scan: Scan = request.cursor ? parseScan(request.cursor, base) : { ...base, after: '', partial: false };
  const { sources } = await listAuggieSessionFiles(store, request.signal);
  const allIds = [...sources.keys()].sort();
  const candidates: AgentExternalSessionCandidate[] = [];
  if (scan.pending && !allIds.includes(scan.pending.id)) throw new AuggieSourceError('source_invalid');
  const deadlineAtMs = request.scanDeadlineAtMs ?? request.deadlineAtMs;
  const control = createExternalSessionContentSearchControl({ signal: request.signal, deadlineAtMs });
  let nextCursor: string | null = null;

  const remainingIds = allIds.filter(id => scan.pending ? id >= scan.pending.id : id > scan.after);
  const matchesMetadata = createExternalSessionCandidateMetadataMatcher(base.query);
  const isContent = base.target === 'content';

  // Running byte-budget accumulator: O(1) per candidate instead of O(C^2) JSON.stringify
  const baseEnvelopeBytes = Buffer.byteLength(
    JSON.stringify({ ok: true, value: { candidates: [], nextCursor: '', contentCoverage: 'partial' } }),
    'utf8',
  );
  let candidatesPayloadBytes = 0;

  type ReadOutcome =
    | { kind: 'ok'; session: AuggieSession; stamp: AuggieFileStamp }
    | { kind: 'facts'; file: Awaited<ReturnType<typeof readSessionStamp>> }
    | { kind: 'missing' }
    | { kind: 'unsupported' };

  const batchLimit = isContent && deadlineAtMs !== undefined ? 1 : CONCURRENCY_LIMIT;

  for (let batchStart = 0; batchStart < remainingIds.length; batchStart += batchLimit) {
    request.signal.throwIfAborted();
    const batchIds = remainingIds.slice(batchStart, batchStart + batchLimit);
    const loaded = await mapWithConcurrency<string, ReadOutcome>(batchIds, batchLimit, async id => {
      try {
        const file = await readSessionStamp(store, id, request.signal, sources.get(id));
        if (request.logFacts) return { kind: 'facts', file };
        const { session, stamp } = await readSessionWithStamp(store, id, request.signal, request.maxSerializedBytes, file);
        return { kind: 'ok', session, stamp };
      } catch (error) {
        if (request.logFacts && record(error) && error.code === 'ENOENT') return { kind: 'missing' };
        if (error instanceof AuggieSourceError && error.code === 'unsupported') return { kind: 'unsupported' };
        throw error;
      }
    }, { signal: request.signal });

    let stopped = false;
    for (let i = 0; i < batchIds.length; i += 1) {
      const id = batchIds[i]!;
      const outcome = loaded[i]!;
      const globalIdx = batchStart + i;
      if (outcome.kind === 'unsupported' || outcome.kind === 'missing') {
        scan.partial ||= outcome.kind === 'unsupported';
        scan.after = id; delete scan.pending;
        continue;
      }

      let candidate: AgentExternalSessionCandidate;
      if (outcome.kind === 'facts') {
        const { path, stamp } = outcome.file;
        candidate = { remoteSessionId: id, updatedAtMs: Number(BigInt(stamp.mtimeNs) / 1_000_000n),
          logFacts: { primaryPath: path, sizeBytes: stamp.size } };
      } else {
        const { session, stamp } = outcome;
        if (session.parentId && !base.threads) { scan.after = id; delete scan.pending; continue; }

        if (isContent) {
          const projection = projectAuggieTranscript(session, request.signal);
          candidate = {
            remoteSessionId: id, createdAtMs: session.createdAtMs, updatedAtMs: session.updatedAtMs,
            messageCount: projection.items.length, ...(session.title ? { title: session.title } : {}),
            ...(projection.cwd ? { cwd: projection.cwd } : {}),
            ...(session.parentId ? { thread: { kind: 'subagent', parentRemoteSessionId: session.parentId } } : {}),
          };
          const revision = auggieStampKey(stamp);
          if (scan.pending && (scan.pending.id !== id || scan.pending.revision !== revision)) throw new AuggieSourceError('source_invalid');
          const progress = scan.pending?.progress ?? { complete: false, itemCount: 0, match: null };
          scan.pending = { id, revision, progress };
          try {
            const result = await searchExternalSessionContent({
              query: base.query, control, pageProgress: progress,
              decode: async (match, cursor) => {
                const end = cursor === undefined ? projection.items.length : Number(cursor);
                if (!Number.isSafeInteger(end) || end < 0 || end > projection.items.length) throw new AuggieSourceError('source_invalid');
                const item = projection.items[end - 1];
                if (!item) return { records: [], partial: false };
                const body = projection.unsupportedIds.has(item.id) ? null : auggieSearchText(item);
                const snippet = body === null ? null : match(body);
                return { records: [{ id: item.id, ...(snippet !== null ? { snippet } : {}) }], partial: false,
                  nextCursor: end > 1 ? String(end - 1) : null };
              },
            });
            // Verify file did not mutate during search via O(1) lstat instead of 2nd full readFile + SHA-256!
            const afterCheck = await readSessionStamp(store, id, request.signal, sources.get(id));
            if (auggieStampKey(afterCheck.stamp) !== revision) throw new AuggieSourceError('source_invalid');
            scan.partial ||= result.partial || projection.partial;
            if (!result.match) { scan.after = id; delete scan.pending; continue; }
            candidate = { ...candidate, match: result.match };
          } catch (error) {
            if (!(error instanceof ExternalSessionContentSearchYield)) throw error;
            nextCursor = encode(scan);
            stopped = true;
            break;
          }
        } else {
          // Lightweight metadata-only pass (0 ACP item allocations, 0 text joins)
          const meta = extractAuggieMetadata(session, request.signal);
          if (!matchesMetadata(session.title, meta.cwd, id)) {
            scan.after = id; delete scan.pending; continue;
          }
          candidate = {
            remoteSessionId: id, createdAtMs: session.createdAtMs, updatedAtMs: session.updatedAtMs,
            messageCount: meta.messageCount, ...(session.title ? { title: session.title } : {}),
            ...(meta.cwd ? { cwd: meta.cwd } : {}),
            ...(session.parentId ? { thread: { kind: 'subagent', parentRemoteSessionId: session.parentId } } : {}),
          };
        }
      }

      const listedFile = sources.get(id);
      if (!request.logFacts && listedFile?.endsWith('.jsonl')) {
        candidate = { ...candidate, linkData: { journalPath: relative(store.root, listedFile) } };
      }

      const candidateBytes = Buffer.byteLength(JSON.stringify(candidate), 'utf8');
      const nextCursorLen = Buffer.byteLength(encode(scan), 'utf8');
      const projectedBytes = baseEnvelopeBytes + nextCursorLen + candidatesPayloadBytes + (candidates.length > 0 ? 1 : 0) + candidateBytes;
      if (request.maxSerializedBytes !== undefined && projectedBytes > request.maxSerializedBytes) {
        if (candidates.length === 0) throw new AuggieSourceError('agent_error');
        nextCursor = encode(scan);
        stopped = true;
        break;
      }
      candidatesPayloadBytes += (candidates.length > 0 ? 1 : 0) + candidateBytes;
      candidates.push(candidate);
      scan.after = id; delete scan.pending;
      if (candidates.length >= request.maxItems) {
        if (globalIdx + 1 < remainingIds.length) nextCursor = encode(scan);
        stopped = true;
        break;
      }
    }
    if (stopped) break;
  }

  return { candidates, nextCursor, ...(isContent ? { contentCoverage: scan.partial || nextCursor ? 'partial' : 'complete' } : {}),
    ...(!request.logFacts && (scan.partial || nextCursor) ? { searchIncomplete: true } : {}) };
}
