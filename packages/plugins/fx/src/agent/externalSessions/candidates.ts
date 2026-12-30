import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { createExternalSessionCandidateArrayByteCounter, createExternalSessionCandidateMetadataMatcher,
  ExternalSessionActivityPageBudgetError, pageExternalSessionCandidatesByActivity, parseExternalSessionActivityPosition,
  type ExternalSessionActivityPosition } from '@happier-dev/plugin-sdk/sessions/external';
import { createExternalSessionContentSearchControl, searchExternalSessionContent } from '@happier-dev/plugin-sdk/sessions/file-stores';
import type { AgentExternalSessionCandidate, AgentExternalSessionsListCandidatesRequest, AgentExternalSessionsListCandidatesResult } from '@happier-dev/plugin-sdk/sessions/external';

import { FX_IO_CONCURRENCY, FxSourceError, isFxRecord, isMissingFxLog, listFxSessionIds, readFxBrowseActivity, readFxJournalIndex, readFxMetadata,
  resolveFxSessionStore, statFxLog, type FxSessionMetadata } from './source.js';
import { readFxTranscript } from './transcript.js';

type NativeProgress = Readonly<{ id: string; throughSeq: number; count: number; identity: string; prefix: string; reported: boolean }>;

function readNativeProgress(value: unknown): NativeProgress {
  if (!isFxRecord(value) || typeof value.id !== 'string' || typeof value.identity !== 'string' || typeof value.prefix !== 'string'
    || typeof value.reported !== 'boolean' || typeof value.throughSeq !== 'number' || !Number.isSafeInteger(value.throughSeq) || value.throughSeq < 1
    || typeof value.count !== 'number' || !Number.isSafeInteger(value.count) || value.count < 0) throw new FxSourceError('invalid_request');
  return { id: value.id, identity: value.identity, prefix: value.prefix, reported: value.reported, throughSeq: value.throughSeq, count: value.count };
}

function fxCandidate(metadata: FxSessionMetadata, updatedAtMs = metadata.updatedAtMs): AgentExternalSessionCandidate {
  return { remoteSessionId: metadata.id, ...(metadata.title ? { title: metadata.title } : {}), cwd: metadata.cwd,
    createdAtMs: metadata.createdAtMs, updatedAtMs,
    ...(metadata.child ? { thread: { kind: 'subagent', parentRemoteSessionId: null } } : {}) };
}

export async function listFxCandidates(root: string, request: AgentExternalSessionsListCandidatesRequest): Promise<AgentExternalSessionsListCandidatesResult> {
  const query = request.searchTerm ?? '';
  const target = request.logFacts ? 'localHistory' : request.searchTarget ?? 'metadata';
  const includeThreads = request.includeThreads === true;
  const browse = target === 'metadata' && !query;
  let after = '';
  let activity: ExternalSessionActivityPosition | null = null;
  let active: NativeProgress | null = null;
  if (request.cursor) {
    let cursor: unknown;
    try { cursor = JSON.parse(Buffer.from(request.cursor, 'base64url').toString()); } catch { throw new FxSourceError('invalid_request'); }
    if (!isFxRecord(cursor) || cursor.v !== 1 || cursor.root !== root || cursor.query !== query
      || cursor.target !== target || cursor.includeThreads !== includeThreads) {
      throw new FxSourceError('invalid_request');
    }
    if (browse) {
      activity = parseExternalSessionActivityPosition(cursor.after);
      if (!activity) throw new FxSourceError('invalid_request');
    } else {
      if (typeof cursor.after !== 'string') throw new FxSourceError('invalid_request');
      after = cursor.after;
      if (cursor.active !== undefined) active = readNativeProgress(cursor.active);
    }
  }
  const cursorFor = (after: string | ExternalSessionActivityPosition, active?: NativeProgress) => Buffer.from(JSON.stringify({ v: 1,
    root, query, target, includeThreads, after, ...(active ? { active } : {}) })).toString('base64url');
  const inventory = await listFxSessionIds(root, request.signal).catch((error: unknown) => {
    if (request.logFacts && isMissingFxLog(error)) return null;
    throw error;
  });
  if (!inventory) return { candidates: [], nextCursor: null };
  const { canonicalRoot } = inventory;
  const journalIndex = !request.logFacts && inventory.journalRoot ? await readFxJournalIndex(inventory.journalRoot, request.signal) : undefined;
  const readMetadata = async (id: string) => readFxMetadata(await resolveFxSessionStore(root, id, canonicalRoot), id, request.signal, journalIndex?.get(id));
  const deadline = request.scanDeadlineAtMs ?? request.deadlineAtMs;
  if (browse) {
    const entries = (await mapWithConcurrency(inventory.ids, FX_IO_CONCURRENCY,
      id => readFxBrowseActivity(root, id, canonicalRoot, journalIndex?.get(id)),
      { signal: request.signal })).filter(entry => entry !== null);
    let partial = false;
    const candidateBytes = createExternalSessionCandidateArrayByteCounter<AgentExternalSessionCandidate>(
      candidate => Buffer.byteLength(JSON.stringify(candidate)),
    );
    try {
      const page = await pageExternalSessionCandidatesByActivity({
        entries, after: activity, limit: request.maxItems, signal: request.signal, scanDeadlineAtMs: deadline,
        readRows: rows => mapWithConcurrency(rows, FX_IO_CONCURRENCY, async entry => {
          try {
            const metadata = await readFxMetadata(entry.store, entry.remoteSessionId, request.signal, entry.indexed);
            return metadata.child && !includeThreads ? null : fxCandidate(metadata, entry.updatedAtMs);
          } catch (error) {
            request.signal.throwIfAborted();
            if (!(error instanceof FxSourceError && error.code === 'unsupported')) throw error;
            partial = true;
            return null;
          }
        }, { signal: request.signal }),
        fitsAppend: (candidates, proposed, next) => {
          const envelope = { ok: true, value: { candidates: [], nextCursor: next ? cursorFor(next) : null,
            searchIncomplete: partial || next !== null } };
          return Buffer.byteLength(JSON.stringify(envelope)) + candidateBytes(candidates, proposed) <= request.maxSerializedBytes;
        },
      });
      return { candidates: page.candidates, nextCursor: page.next ? cursorFor(page.next) : null,
        searchIncomplete: partial || page.next !== null };
    } catch (error) {
      if (error instanceof ExternalSessionActivityPageBudgetError) throw new FxSourceError('agent_error');
      throw error;
    }
  }
  const ids = inventory.ids.filter(id => id > after);
  if (active && !ids.includes(active.id)) throw new FxSourceError('source_invalid');
  const candidates: AgentExternalSessionCandidate[] = [];
  let partial = false;
  let nextCursor: string | null = null;
  const envelopeBytes = Buffer.byteLength(JSON.stringify({ ok: true, value: { candidates: [], nextCursor: null } }));
  let candidateBytes = 0;

  if (target !== 'content') {
    const matchesMetadata = createExternalSessionCandidateMetadataMatcher(query);
    for (let batchStart = 0; batchStart < ids.length; batchStart += FX_IO_CONCURRENCY) {
      request.signal.throwIfAborted();
      const batch = ids.slice(batchStart, batchStart + FX_IO_CONCURRENCY);
      const metas = await Promise.all(batch.map(async id => {
        if (request.logFacts) return { kind: 'log' as const, id, log: await statFxLog(root, id, canonicalRoot) };
        try { return { kind: 'metadata' as const, id, metadata: await readMetadata(id) }; }
        catch (error) {
          request.signal.throwIfAborted();
          if (error instanceof FxSourceError && error.code === 'unsupported') return { kind: 'unsupported' as const, id };
          throw error;
        }
      }));
      let stopped = false;
      for (let i = 0; i < metas.length; i += 1) {
        const entry = metas[i]!;
        const id = entry.id;
        if (entry.kind === 'log') {
          if (entry.log) {
            const { path, info } = entry.log;
            const candidate: AgentExternalSessionCandidate = {
              remoteSessionId: id, updatedAtMs: Math.max(0, Math.trunc(info.mtimeMs)),
              logFacts: { primaryPath: path, sizeBytes: info.size },
            };
            const itemBytes = (candidates.length > 0 ? 1 : 0) + Buffer.byteLength(JSON.stringify(candidate));
            if (envelopeBytes + candidateBytes + itemBytes > request.maxSerializedBytes) throw new FxSourceError('agent_error');
            candidates.push(candidate);
            candidateBytes += itemBytes;
          }
        } else if (entry.kind === 'unsupported') {
          partial = true;
        } else {
          const metadata: FxSessionMetadata = entry.metadata;
          if (!metadata.child || request.includeThreads) {
            if (matchesMetadata(metadata.title, metadata.cwd, id)) {
              const candidate = fxCandidate(metadata);
              const itemBytes = Buffer.byteLength(JSON.stringify(candidate));
              const nextTotal = envelopeBytes + candidateBytes + (candidates.length > 0 ? 1 : 0) + itemBytes;
              if (nextTotal > request.maxSerializedBytes) throw new FxSourceError('agent_error');
              candidates.push(candidate);
              candidateBytes += (candidates.length > 1 ? 1 : 0) + itemBytes;
            }
          }
        }
        after = id;
        const globalIndex = batchStart + i;
        if (globalIndex < ids.length - 1 && (candidates.length >= request.maxItems || (deadline !== undefined && Date.now() >= deadline))) {
          nextCursor = cursorFor(after);
          stopped = true;
          break;
        }
      }
      if (stopped) break;
    }
    return { candidates, nextCursor, searchIncomplete: !request.logFacts && (partial || nextCursor !== null) };
  }

  type ContentScanOutcome =
    | Readonly<{ kind: 'skipped'; id: string }>
    | Readonly<{ kind: 'unsupported'; id: string }>
    | Readonly<{ kind: 'error'; id: string; error: unknown }>
    | Readonly<{
        kind: 'scanned';
        id: string;
        candidate: AgentExternalSessionCandidate;
        prior: NativeProgress | null;
        projection: Awaited<ReturnType<typeof readFxTranscript>>;
        found: Awaited<ReturnType<typeof searchExternalSessionContent>>;
      }>;

  const scanOneContentSession = async (id: string, prior: NativeProgress | null): Promise<ContentScanOutcome> => {
    try {
      const metadata = await readMetadata(id);
      if (metadata.child && !request.includeThreads) return { kind: 'skipped', id };
      const candidate = fxCandidate(metadata);
      if (prior && prior.id !== id) throw new FxSourceError('source_invalid');
      const projection = await readFxTranscript(root, id, request.signal, {
        deadlineAtMs: deadline, ...(prior ? { resumeAfterSeq: prior.throughSeq } : {}),
        includeToolResultText: true, canonicalRoot });
      if (prior && (prior.identity !== projection.identity || prior.count > projection.items.length
        || prior.prefix !== projection.prefix(prior.count))) throw new FxSourceError('source_invalid');
      const found = await searchExternalSessionContent({ query,
        control: createExternalSessionContentSearchControl({ signal: request.signal }),
        isScanComplete: () => true,
        decode: async matchText => ({ partial: projection.partial,
          records: projection.items.map(row => {
            const snippet = row.text === undefined ? null : matchText(row.text);
            return { id: row.item.id, ...(snippet === null ? {} : { snippet }) };
          }) }),
      });
      return { kind: 'scanned', id, candidate, prior, projection, found };
    } catch (error) {
      request.signal.throwIfAborted();
      if (error instanceof FxSourceError && error.code === 'unsupported') return { kind: 'unsupported', id };
      return { kind: 'error', id, error };
    }
  };

  let batchStart = 0;
  while (batchStart < ids.length) {
    request.signal.throwIfAborted();
    // A resumed partial session runs alone first so cursor progress stays strictly deterministic;
    // fresh sessions scan in bounded concurrent batches of FX_IO_CONCURRENCY.
    const batchSize = active !== null ? 1 : Math.min(FX_IO_CONCURRENCY, ids.length - batchStart);
    const batchIds = ids.slice(batchStart, batchStart + batchSize);
    const resumedActive = active;
    const outcomes = await Promise.all(
      batchIds.map((id, offset) => scanOneContentSession(id, offset === 0 ? resumedActive : null)),
    );
    let stopped = false;
    for (let offset = 0; offset < outcomes.length; offset += 1) {
      const outcome = outcomes[offset]!;
      const globalIndex = batchStart + offset;
      if (outcome.kind === 'error') {
        throw outcome.error;
      }
      if (outcome.kind === 'unsupported') {
        partial = true;
      } else if (outcome.kind === 'scanned') {
        const { candidate, prior, projection, found } = outcome;
        partial ||= found.partial;
        if (found.match && !prior?.reported) {
          const matchedCandidate: AgentExternalSessionCandidate = { ...candidate, match: found.match,
            ...(!projection.partial && projection.complete ? { messageCount: projection.items.length } : {}) };
          const itemBytes = Buffer.byteLength(JSON.stringify(matchedCandidate));
          const nextTotal = envelopeBytes + candidateBytes + (candidates.length > 0 ? 1 : 0) + itemBytes;
          if (nextTotal > request.maxSerializedBytes) throw new FxSourceError('agent_error');
          candidates.push(matchedCandidate);
          candidateBytes += (candidates.length > 1 ? 1 : 0) + itemBytes;
        }
        if (!projection.complete) {
          active = { id: outcome.id, identity: projection.identity, prefix: projection.prefix(projection.items.length),
            count: projection.items.length, throughSeq: projection.throughSeq, reported: prior?.reported === true || found.match !== undefined };
          nextCursor = cursorFor(after, active);
          stopped = true;
          break;
        }
        active = null;
      }
      after = outcome.id;
      if (globalIndex < ids.length - 1 && (candidates.length >= request.maxItems || (deadline !== undefined && Date.now() >= deadline))) {
        nextCursor = cursorFor(after);
        stopped = true;
        break;
      }
    }
    if (stopped) break;
    batchStart += batchSize;
  }
  return { candidates, nextCursor, searchIncomplete: partial || nextCursor !== null,
    contentCoverage: partial || nextCursor ? 'partial' : 'complete' };
}
