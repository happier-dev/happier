import { join } from 'node:path';
import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import type { AgentExternalSessionsContribution, AgentExternalSessionsInvocationBounds, AgentExternalSessionsResult,
  AgentExternalSessionTranscriptItem, AgentExternalSessionsTranscriptPage } from '@happier-dev/plugin-sdk/sessions/external';
import { createExternalSessionFileObservation, fitAgentExternalSessionsTranscriptPage, getAgentExternalSessionsInvocationFailure, isAgentExternalSessionsResultWithinByteBudget } from '@happier-dev/plugin-sdk/sessions/external';
import { listKimiCandidates } from './candidates.js';
import { decode, describeKimiLog, encode, findKimiSession, fingerprint, inspectSessionDirectory, KIMI_IO_CONCURRENCY,
  kimiHistoryDirectory, KimiStoreError, listKimiLogSessions, listKimiSessions, readSessionIndex, record, resolveKimiStore } from './source.js';
import { readKimiTranscript, tryReadKimiTranscriptDelta, type KimiDeltaCursorMeta, type KimiWireSnapshot } from './wireTranscript.js';

function ok<T>(value: T): AgentExternalSessionsResult<T> { return { ok: true, value }; }
async function guarded<T>(request: AgentExternalSessionsInvocationBounds, work: () => Promise<T>): Promise<AgentExternalSessionsResult<T>> {
  const stopped = getAgentExternalSessionsInvocationFailure(request); if (stopped) return stopped;
  try {
    const value = await work();
    const cancelled = getAgentExternalSessionsInvocationFailure(request); if (cancelled) return cancelled;
    const result = ok(value);
    return isAgentExternalSessionsResultWithinByteBudget(result, request.maxSerializedBytes) ? result
      : { ok: false, code: 'agent_error', message: 'Kimi Code native result exceeds caller byte budget.' };
  } catch (error) {
    const stopped = getAgentExternalSessionsInvocationFailure(request); if (stopped) return stopped;
    const code = error instanceof KimiStoreError ? error.code : record(error) && error.code === 'ENOENT' ? 'unavailable' : 'agent_error';
    return { ok: false, code, message: `Kimi Code native history: ${code}.`, ...(code === 'unavailable' ? { retryable: true } : {}) };
  }
}

type FrontierV1 = { v: 1; source: string; session: string; identity: string; count: number; hash: string };
type FrontierV2 = {
  v: 2;
  source: string;
  session: string;
  identity: string;
  count: number;
  anchorCount: number;
  anchorHash: string;
  lastItemHash: string | null;
  dev: string;
  ino: string;
  birthtimeNs: string;
  size: number;
  mtimeNs: string;
  ctimeNs: string;
  byteOffset: number;
  lineCount: number;
  witnessOffset: number;
  lastRecordWitness: string;
  settled: boolean;
  atEnd: boolean;
};
type Frontier = FrontierV1 | FrontierV2;

function frontierV2(
  sourceHash: string,
  session: string,
  identity: string,
  count: number,
  anchorCount: number,
  anchorHash: string,
  lastItemHash: string | null,
  snapshot: KimiWireSnapshot,
  atEnd: boolean,
): FrontierV2 {
  return {
    v: 2,
    source: sourceHash,
    session,
    identity,
    count,
    anchorCount,
    anchorHash,
    lastItemHash,
    dev: snapshot.dev,
    ino: snapshot.ino,
    birthtimeNs: snapshot.birthtimeNs,
    size: snapshot.size,
    mtimeNs: snapshot.mtimeNs,
    ctimeNs: snapshot.ctimeNs,
    byteOffset: snapshot.byteOffset,
    lineCount: snapshot.lineCount,
    witnessOffset: snapshot.witnessOffset,
    lastRecordWitness: snapshot.lastRecordWitness,
    settled: snapshot.settled,
    atEnd,
  };
}

function parseFrontier(raw: string, sourceHash: string, session: string): Frontier | null {
  const value = decode(raw);
  if (!value || value.source !== sourceHash || value.session !== session || typeof value.identity !== 'string') return null;
  if (value.v === 1) {
    return Number.isSafeInteger(value.count) && Number(value.count) >= 0 && typeof value.hash === 'string'
      ? { v: 1, source: sourceHash, session, identity: value.identity, count: Number(value.count), hash: value.hash }
      : null;
  }
  if (value.v === 2) {
    if (
      !Number.isSafeInteger(value.count) || Number(value.count) < 0
      || !Number.isSafeInteger(value.anchorCount) || Number(value.anchorCount) < 0 || Number(value.anchorCount) > Number(value.count)
      || typeof value.anchorHash !== 'string'
      || (value.lastItemHash !== null && typeof value.lastItemHash !== 'string')
      || typeof value.dev !== 'string' || typeof value.ino !== 'string' || typeof value.birthtimeNs !== 'string'
      || typeof value.size !== 'number' || !Number.isSafeInteger(value.size) || value.size < 0
      || typeof value.mtimeNs !== 'string' || typeof value.ctimeNs !== 'string'
      || typeof value.byteOffset !== 'number' || !Number.isSafeInteger(value.byteOffset) || value.byteOffset < 0
      || typeof value.lineCount !== 'number' || !Number.isSafeInteger(value.lineCount) || value.lineCount < 0
      || typeof value.witnessOffset !== 'number' || !Number.isSafeInteger(value.witnessOffset) || value.witnessOffset < 0
      || typeof value.lastRecordWitness !== 'string'
      || typeof value.settled !== 'boolean' || typeof value.atEnd !== 'boolean'
    ) return null;
    return {
      v: 2,
      source: sourceHash,
      session,
      identity: value.identity,
      count: Number(value.count),
      anchorCount: Number(value.anchorCount),
      anchorHash: value.anchorHash,
      lastItemHash: value.lastItemHash,
      dev: value.dev,
      ino: value.ino,
      birthtimeNs: value.birthtimeNs,
      size: value.size,
      mtimeNs: value.mtimeNs,
      ctimeNs: value.ctimeNs,
      byteOffset: value.byteOffset,
      lineCount: value.lineCount,
      witnessOffset: value.witnessOffset,
      lastRecordWitness: value.lastRecordWitness,
      settled: value.settled,
      atEnd: value.atEnd,
    };
  }
  return null;
}

function matchesPrefix(
  previous: Frontier,
  identity: string,
  items: readonly AgentExternalSessionTranscriptItem[],
): boolean {
  if (previous.identity !== identity || previous.count > items.length) return false;
  if (previous.v === 1) return fingerprint(items.slice(0, previous.count)) === previous.hash;
  if (previous.anchorCount > items.length) return false;
  if (fingerprint(items.slice(0, previous.anchorCount)) !== previous.anchorHash) return false;
  if (previous.count > 0 && previous.lastItemHash !== null
    && fingerprint(items[previous.count - 1]) !== previous.lastItemHash) return false;
  return true;
}

function requireLimit(maxItems: number) { if (!Number.isSafeInteger(maxItems) || maxItems < 1) throw new KimiStoreError('invalid_request'); }
const diagnostics = [{ code: 'unsupported_record', severity: 'required' as const, count: 1, positions: [] }];

const resolveIdentity: AgentExternalSessionsContribution['resolveLinkIdentity'] = request => guarded(request, async () => {
  const store = await resolveKimiStore(request.source, request.recordedNativeSource);
  const session = await findKimiSession(store, request.remoteSessionId, request.signal);
  return { source: store.source, remoteSessionId: session.id, linkData: {} };
});

export const kimiExternalSessionsContribution: AgentExternalSessionsContribution = {
  resolveSource: request => guarded(request, async () => {
    const store = await resolveKimiStore(request.source, request.recordedNativeSource);
    if (request.includeAccountingSource === false) return { source: store.source };
    const inventory = await listKimiSessions(store, request.signal);
    return { source: store.source, accountingSource: { rootPath: store.root, rootField: 'homeDir',
      resourceKey: `kimi-code:${fingerprint(store.root)}`, changeObservation: 'watch_file_changes' as const,
      watchFileChanges: { files: inventory.files, topologyDirectories: [join(store.root, 'sessions'), store.root] } } };
  }),
  listCandidates: request => guarded(request, async () => {
    requireLimit(request.maxItems);
    return listKimiCandidates(await resolveKimiStore(request.source, request.recordedNativeSource), request);
  }),
  localHistory: {
    storage: 'files',
    describeLogs: request => guarded(request, async () => {
      const store = await resolveKimiStore(request.source, request.recordedNativeSource);
      const pathsById = request.candidates.some(candidate => !candidate.paths?.length)
        ? new Map((await listKimiLogSessions(store, request.signal)).sessions.map(session => [session.id, session.wirePath]))
        : null;
      const logs = await mapWithConcurrency(request.candidates, KIMI_IO_CONCURRENCY, async ({ remoteSessionId, paths }) => {
        const path = paths?.[0] ?? pathsById?.get(remoteSessionId);
        const log = path ? await describeKimiLog(store, remoteSessionId, path) : null;
        return { remoteSessionId, exists: log !== null, paths: log ? [log.wirePath] : null,
          sizeBytes: log?.info.size ?? null, subagentTranscripts: null,
          mtimeMs: log ? Math.max(0, Math.trunc(log.info.mtimeMs)) : null };
      }, { signal: request.signal });
      return { logs };
    }),
  },
  hydrateCandidates: request => guarded(request, async () => {
    if (!request.candidates.some(candidate => candidate.logFacts)) return { candidates: request.candidates };
    const store = await resolveKimiStore(request.source, request.recordedNativeSource);
    const { index } = await readSessionIndex(store, request.signal);
    const candidates = await mapWithConcurrency(request.candidates, KIMI_IO_CONCURRENCY, async candidate => {
      const path = candidate.logFacts?.primaryPath;
      if (!path) return candidate;
      const directory = kimiHistoryDirectory(store, candidate.remoteSessionId, path);
      const { session } = await inspectSessionDirectory(store, directory, index, request.signal);
      if (session?.wirePath !== path) return candidate;
      return { ...candidate, ...(session.title === undefined ? {} : { title: session.title }),
        ...(session.cwd === undefined ? {} : { cwd: session.cwd }) };
    }, { signal: request.signal });
    return { candidates };
  }),
  resolveLinkIdentity: resolveIdentity,
  resolveLinkedIdentity: resolveIdentity,
  pageTranscript: request => guarded(request, async () => {
    requireLimit(request.maxItems);
    const store = await resolveKimiStore(request.source, request.recordedNativeSource);
    const sourceHash = fingerprint(store.root);
    const session = await findKimiSession(store, request.remoteSessionId, request.signal);
    const projection = await readKimiTranscript(session, request.signal);
    const items = projection.items;
    const previous = request.cursor ? parseFrontier(request.cursor, sourceHash, session.id) : null;
    if (request.cursor && (!previous || !matchesPrefix(previous, projection.identity, items))) {
      throw new KimiStoreError('source_invalid');
    }
    let start: number; let end: number;
    if (request.direction === 'older') { end = previous?.count ?? items.length; start = Math.max(0, end - request.maxItems); }
    else { start = previous?.count ?? 0; end = Math.min(items.length, start + request.maxItems); }

    const placeholderHash = '0'.repeat(43);
    const makeCursor = (count: number, hash: string, lastHash: string | null) =>
      encode(frontierV2(sourceHash, session.id, projection.identity, count, count, hash, lastHash, projection.snapshot, count === items.length));
    const sampleCursor = makeCursor(items.length, placeholderHash, placeholderHash);
    const overhead = Buffer.byteLength(JSON.stringify(ok({
      items: [],
      hasMore: true,
      nextCursor: sampleCursor,
      tailCursor: sampleCursor,
      ...(projection.partial ? { truncated: true, diagnostics } : {}),
    })));
    const build = (start: number, end: number): AgentExternalSessionsTranscriptPage => {
      const more = request.direction === 'older' ? start > 0 : end < items.length;
      const nextCount = request.direction === 'older' ? start : end;
      const tailHash = fingerprint(items.slice(0, end));
      const tailLastHash = end > 0 ? fingerprint(items[end - 1]) : null;
      const nextHash = more ? (nextCount === end ? tailHash : fingerprint(items.slice(0, nextCount))) : '';
      const nextLastHash = more && nextCount > 0 ? fingerprint(items[nextCount - 1]) : null;
      return {
        items: items.slice(start, end),
        hasMore: more,
        nextCursor: more ? makeCursor(nextCount, nextHash, nextLastHash) : null,
        tailCursor: makeCursor(end, tailHash, tailLastHash),
        ...(projection.partial ? { truncated: true, diagnostics } : {}),
      };
    };
    const page = await fitAgentExternalSessionsTranscriptPage({
      start, end, direction: request.direction, maxSerializedBytes: request.maxSerializedBytes, build,
      sizeHint: { emptyEnvelopeBytes: overhead, itemAt: index => items[index]! },
    });
    if (!page) throw new KimiStoreError('agent_error');
    return page;
  }),
  readAfterTranscript: request => guarded(request, async () => {
    requireLimit(request.maxItems);
    const store = await resolveKimiStore(request.source, request.recordedNativeSource);
    const sourceHash = fingerprint(store.root);
    let session;
    try { session = await findKimiSession(store, request.remoteSessionId, request.signal); }
    catch (error) { if (error instanceof KimiStoreError && error.code === 'candidate_not_found') return { outcome: 'source_unavailable' as const }; throw error; }
    const previous = parseFrontier(request.cursor, sourceHash, session.id);
    if (!previous) return { outcome: 'gap_or_cursor_expired' as const };

    if (previous.v === 2) {
      const deltaMeta: KimiDeltaCursorMeta = previous;
      const fast = await tryReadKimiTranscriptDelta(session, deltaMeta, request.signal);
      if (fast.status === 'idle') return { outcome: 'already_current' as const };
      if (fast.status === 'delta') {
        if (fast.items.length === 0) return { outcome: 'already_current' as const };
        const boundary = fingerprint([store.root, session.id]);
        const maxTake = Math.min(fast.items.length, request.maxItems);
        const placeholderHash = '0'.repeat(43);
        const sampleCursor = encode(frontierV2(
          sourceHash, session.id, previous.identity,
          previous.count + maxTake, previous.anchorCount, previous.anchorHash, placeholderHash,
          fast.snapshot, maxTake === fast.items.length,
        ));
        const overhead = Buffer.byteLength(JSON.stringify(ok({
          outcome: 'advanced' as const,
          items: [],
          nextCursor: sampleCursor,
          boundary,
          hasMore: true,
        })));
        const buildDelta = (_start: number, take: number) => {
          const emitted = fast.items.slice(0, take);
          const atEnd = take === fast.items.length;
          const nextCursor = encode(frontierV2(
            sourceHash, session.id, previous.identity,
            previous.count + take, previous.anchorCount, previous.anchorHash,
            fingerprint(emitted[emitted.length - 1]),
            fast.snapshot, atEnd,
          ));
          return { outcome: 'advanced' as const, items: emitted, nextCursor, boundary, hasMore: !atEnd };
        };
        const page = await fitAgentExternalSessionsTranscriptPage({
          start: 0, end: maxTake, direction: 'newer', maxSerializedBytes: request.maxSerializedBytes, build: buildDelta,
          sizeHint: { emptyEnvelopeBytes: overhead, itemAt: index => fast.items[index]! },
        });
        if (!page) throw new KimiStoreError('agent_error');
        return page;
      }
    }

    const projection = await readKimiTranscript(session, request.signal);
    const items = projection.items;
    if (!matchesPrefix(previous, projection.identity, items)) return { outcome: 'source_replaced' as const };
    // Keep the last valid index while the native replay is incomplete.
    if (projection.partial) return { outcome: 'read_failed' as const, diagnostics };
    if (previous.count === items.length) return { outcome: 'already_current' as const };
    const boundary = fingerprint([store.root, session.id]);
    const initialEnd = Math.min(items.length, previous.count + request.maxItems);
    const placeholderHash = '0'.repeat(43);
    const sampleCursor = encode(frontierV2(
      sourceHash, session.id, projection.identity, initialEnd, initialEnd, placeholderHash, placeholderHash,
      projection.snapshot, initialEnd === items.length,
    ));
    const overhead = Buffer.byteLength(JSON.stringify(ok({
      outcome: 'advanced' as const,
      items: [],
      nextCursor: sampleCursor,
      boundary,
      hasMore: true,
    })));
    const build = (_start: number, end: number) => {
      const nextHash = fingerprint(items.slice(0, end));
      const lastHash = end > 0 ? fingerprint(items[end - 1]) : null;
      return {
        outcome: 'advanced' as const,
        items: items.slice(previous.count, end),
        nextCursor: encode(frontierV2(
          sourceHash, session.id, projection.identity, end, end, nextHash, lastHash,
          projection.snapshot, end === items.length,
        )),
        boundary,
        hasMore: end < items.length,
      };
    };
    const page = await fitAgentExternalSessionsTranscriptPage({
      start: previous.count, end: initialEnd, direction: 'newer', maxSerializedBytes: request.maxSerializedBytes, build,
      sizeHint: { emptyEnvelopeBytes: overhead, itemAt: index => items[index]! },
    });
    if (!page) throw new KimiStoreError('agent_error');
    return page;
  }),
};

export const kimiExternalSessionObservation = createExternalSessionFileObservation({
  resourceIdentity: ({ source, remoteSessionId }) => [String(source.homeDir), remoteSessionId],
  async resolveFiles({ source, remoteSessionId }, signal) {
    const store = await resolveKimiStore(source, typeof source.sessionDirectory === 'string' ? true : undefined);
    const session = await findKimiSession(store, remoteSessionId, signal);
    return { files: [session.wirePath] };
  },
});
