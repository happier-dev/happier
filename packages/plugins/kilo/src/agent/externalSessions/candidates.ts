import { createExternalSessionCandidateMetadataMatcher } from '@happier-dev/plugin-sdk/sessions/external';
import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { basename, dirname, join, relative } from 'node:path';
import type { AgentExternalSessionCandidate, AgentExternalSessionsListCandidatesRequest, AgentExternalSessionsListCandidatesResult } from '@happier-dev/plugin-sdk/sessions/external';
import { createExternalSessionContentSearchControl, ExternalSessionContentSearchYield,
  prefilterExternalSessionContentPaths, searchExternalSessionContent,
  type ExternalSessionContentSearchPageProgress } from '@happier-dev/plugin-sdk/sessions/file-stores';
import { computeKiloPrefixStatDigest, listKiloMessagePartFiles, messageIds, readMessage, resolveKiloSessionDirs, searchText, type KiloConfinedDirs } from './messages.js';
import {
  confinedPath, decode, encode, fingerprint, KILO_IO_CONCURRENCY,
  KiloStoreError, listKiloDatabaseSessions, readSession, record, sessionPaths, statConfinedLeaf, supportsKiloTranscript,
  type KiloSession, type KiloStore,
} from './source.js';

type Scan = { v: 1; source: string; query: string; target: string; threads: boolean; after: string; incomplete: boolean;
  pending?: { path: string; revision: string; progress: ExternalSessionContentSearchPageProgress } };

/** Parts settle independently of Session.time.updated. Check all native part
 * dependencies, within this operation only; no cross-request metadata cache. */
async function revision(
  store: KiloStore,
  session: KiloSession,
  ids: readonly string[],
  dirs: KiloConfinedDirs,
  signal: AbortSignal,
): Promise<string> {
  if (store.database) {
    const activeIds = ids.filter(id => !session.revert || id < session.revert.messageID);
    const prefix = await computeKiloPrefixStatDigest({
      store, session, activeIds, dirs, lastMessageId: activeIds.at(-1) ?? null, lastPartName: null, signal,
    });
    return fingerprint([session, prefix.digest]);
  }
  const sessionDir = await confinedPath(store, dirname(session.path));
  const sessionStat = await statConfinedLeaf(sessionDir, basename(session.path));
  const facts: unknown[] = [
    [relative(store.root, session.path), sessionStat.info.dev.toString(), sessionStat.info.ino.toString(),
      Number(sessionStat.info.size), sessionStat.info.mtimeNs.toString(), sessionStat.info.ctimeNs.toString()],
  ];
  const perMessage = await mapWithConcurrency(ids, KILO_IO_CONCURRENCY, async (id) => {
    const localFacts: unknown[] = [];
    if (dirs.messageDir) {
      const msgStat = await statConfinedLeaf(dirs.messageDir, `${id}.json`);
      localFacts.push([join('message', session.id, `${id}.json`), msgStat.info.dev.toString(), msgStat.info.ino.toString(),
        Number(msgStat.info.size), msgStat.info.mtimeNs.toString(), msgStat.info.ctimeNs.toString()]);
    }
    const files = await listKiloMessagePartFiles(dirs.partRoot, id);
    if (!files) {
      localFacts.push([id, 'missing_parts']);
      return localFacts;
    }
    try {
      const partFacts = await mapWithConcurrency(files.names, KILO_IO_CONCURRENCY, async (name) => {
        const ps = await statConfinedLeaf(files.directory, name);
        return [join('part', id, name), ps.info.dev.toString(), ps.info.ino.toString(),
          Number(ps.info.size), ps.info.mtimeNs.toString(), ps.info.ctimeNs.toString()];
      }, { signal: signal });
      for (const pf of partFacts) localFacts.push(pf);
    } catch (error) {
      if (!record(error) || error.code !== 'ENOENT') throw error;
      localFacts.push([id, 'missing_parts']);
    }
    return localFacts;
  }, { signal: signal });
  for (const list of perMessage) for (const f of list) facts.push(f);
  return fingerprint(facts);
}

function parseScan(raw: string, base: Omit<Scan, 'after' | 'incomplete'>): Scan {
  const value = decode(raw);
  if (!value || value.v !== 1 || value.source !== base.source || value.query !== base.query || value.target !== base.target
    || value.threads !== base.threads || typeof value.after !== 'string' || typeof value.incomplete !== 'boolean') throw new KiloStoreError('source_invalid');
  if (value.pending !== undefined) {
    const p = value.pending;
    if (!record(p) || typeof p.path !== 'string' || typeof p.revision !== 'string' || !record(p.progress)
      || typeof p.progress.complete !== 'boolean' || !Number.isSafeInteger(p.progress.itemCount) || Number(p.progress.itemCount) < 0
      || (p.progress.cursor !== undefined && (typeof p.progress.cursor !== 'string' || !/^\d+$/u.test(p.progress.cursor)))
      || (p.progress.match !== null && (!record(p.progress.match) || typeof p.progress.match.id !== 'string'
        || !Number.isSafeInteger(p.progress.match.distanceFromEnd) || Number(p.progress.match.distanceFromEnd) < 0
        || (p.progress.match.cursor !== undefined && (typeof p.progress.match.cursor !== 'string' || !/^\d+$/u.test(p.progress.match.cursor)))))) {
      throw new KiloStoreError('source_invalid');
    }
    return { ...base, after: value.after, incomplete: value.incomplete, pending: { path: p.path, revision: p.revision,
      progress: { complete: p.progress.complete, itemCount: Number(p.progress.itemCount),
        ...(typeof p.progress.cursor === 'string' ? { cursor: p.progress.cursor } : {}),
        match: record(p.progress.match) ? { id: String(p.progress.match.id), distanceFromEnd: Number(p.progress.match.distanceFromEnd),
          ...(typeof p.progress.match.cursor === 'string' ? { cursor: p.progress.match.cursor } : {}) } : null } } };
  }
  return { ...base, after: value.after, incomplete: value.incomplete };
}

export async function listKiloCandidates(store: KiloStore, request: AgentExternalSessionsListCandidatesRequest): Promise<AgentExternalSessionsListCandidatesResult> {
  const query = request.searchTerm ?? '';
  const target = request.searchTarget ?? 'metadata';
  const base = { v: 1 as const, source: fingerprint(request.logFacts
    ? ['localHistory', store.databasePath ?? store.root] : store.databasePath ?? store.root), query, target, threads: request.includeThreads === true };
  const scan: Scan = request.cursor ? parseScan(request.cursor, base) : { ...base, after: '', incomplete: false };
  const metadataByPath = request.logFacts
    ? new Map(listKiloDatabaseSessions(store).map(session => [session.path, session])) : null;
  const paths = metadataByPath ? [...metadataByPath.keys()].sort() : await sessionPaths(store, request.signal);
  const candidates: AgentExternalSessionCandidate[] = [];
  let candidatesBytes = 0;
  let partial = scan.incomplete;
  if (scan.pending && !paths.some(path => relative(store.root, path) === scan.pending!.path)) throw new KiloStoreError('source_invalid');
  let nextCursor: string | null = null;
  const control = createExternalSessionContentSearchControl({ signal: request.signal, deadlineAtMs: request.scanDeadlineAtMs ?? request.deadlineAtMs });

  const remainingPaths = paths.filter(path => {
    const key = relative(store.root, path);
    return scan.pending ? key >= scan.pending.path : key > scan.after;
  });

  // Ripgrep prefilter over part/ directory for content search (gracefully falls back to null if unavailable/throws).
  let matchingMessageIds: Set<string> | null = null;
  if (!store.database && target === 'content' && query && request.ripgrep && remainingPaths.length > 0) {
    try {
      const partRoot = await confinedPath(store, join(store.root, 'part'));
      const matchedPaths = await prefilterExternalSessionContentPaths({
        query,
        paths: [partRoot],
        glob: '*.json',
        ripgrep: request.ripgrep,
        signal: request.signal,
        logger: request.logger,
      });
      if (matchedPaths !== null) {
        matchingMessageIds = new Set<string>();
        for (const matchedPath of matchedPaths) {
          matchingMessageIds.add(basename(dirname(matchedPath)));
        }
      }
    } catch (error) {
      request.signal.throwIfAborted();
      if (error instanceof KiloStoreError && error.code === 'source_invalid') throw error;
      matchingMessageIds = null;
    }
  }

  const matchesMetadata = createExternalSessionCandidateMetadataMatcher(query);
  let batchStart = 0;
  let prefetchedSessions: KiloSession[] = [];

  async function getSessionAt(idx: number): Promise<KiloSession> {
    if (idx < batchStart || idx >= batchStart + prefetchedSessions.length) {
      const batchSize = Math.min(KILO_IO_CONCURRENCY, remainingPaths.length - idx);
      batchStart = idx;
      prefetchedSessions = await mapWithConcurrency(
        remainingPaths.slice(idx, idx + batchSize),
        KILO_IO_CONCURRENCY,
        path => readSession(store, path, request.signal), { signal: request.signal },
      );
    }
    return prefetchedSessions[idx - batchStart]!;
  }

  for (let idx = 0; idx < remainingPaths.length; idx++) {
    const path = remainingPaths[idx]!;
    const key = relative(store.root, path);
    request.signal.throwIfAborted();
    const session = metadataByPath ? metadataByPath.get(path)! : await getSessionAt(idx);
    if (session.parentID && !request.includeThreads) { scan.after = key; continue; }
    let candidate: AgentExternalSessionCandidate = { remoteSessionId: session.id, updatedAtMs: session.updatedAtMs,
      createdAtMs: session.createdAtMs, archived: session.archived,
      ...(session.title ? { title: session.title } : {}), ...(session.cwd ? { cwd: session.cwd } : {}),
      ...(session.parentID ? { thread: { kind: 'subagent', parentRemoteSessionId: session.parentID } } : {}),
      ...(request.logFacts ? { logFacts: { sizeBytes: null } } : {}) };
    if (!request.logFacts && target === 'content') {
      if (!supportsKiloTranscript(store, session)) { partial = true; scan.incomplete = true; scan.after = key; delete scan.pending; continue; }
      const dirs = await resolveKiloSessionDirs(store, session);
      const ids = await messageIds(store, session, dirs);
      if (matchingMessageIds !== null && (!scan.pending || scan.pending.path !== key)) {
        const activeIds = ids.filter(id => !session.revert || id < session.revert.messageID);
        if (!activeIds.some(id => matchingMessageIds!.has(id))) {
          const parts = await mapWithConcurrency(activeIds, KILO_IO_CONCURRENCY,
            id => listKiloMessagePartFiles(dirs.partRoot, id), { signal: request.signal });
          // A native miss only covers messages with part files to search.
          if (parts.every(files => files && files.names.length > 0)) {
            scan.after = key;
            delete scan.pending;
            continue;
          }
        }
      }
      const stamp = await revision(store, session, ids, dirs, request.signal);
      if (scan.pending && (scan.pending.path !== key || scan.pending.revision !== stamp)) throw new KiloStoreError('source_invalid');
      const progress = scan.pending?.progress ?? { complete: false, itemCount: 0, match: null };
      scan.pending = { path: key, revision: stamp, progress };
      try {
        const result = await searchExternalSessionContent({ query, control, pageProgress: progress,
          decode: async (matchText, cursor) => {
            const end = cursor === undefined ? ids.length : Number(cursor);
            if (!Number.isSafeInteger(end) || end < 0 || end > ids.length) throw new KiloStoreError('source_invalid');
            if (end === 0) return { records: [], partial: false };
            const projection = await readMessage(store, session, ids[end - 1]!, request.signal, dirs);
            partial ||= projection.partial;
            scan.incomplete ||= projection.partial;
            return { records: projection.items.map(item => {
              const text = searchText(item); const snippet = text === null ? null : matchText(text);
              return { id: item.id, ...(snippet !== null ? { snippet } : {}) };
            }), partial: false, nextCursor: end > 1 ? String(end - 1) : null };
          } });
        if (!store.database && await revision(store, session, ids, dirs, request.signal) !== stamp) throw new KiloStoreError('source_invalid');
        partial ||= result.partial;
        scan.incomplete ||= result.partial;
        if (result.match) candidate = { ...candidate, match: result.match, messageCount: progress.itemCount };
        else { scan.after = key; delete scan.pending; continue; }
      } catch (error) {
        if (!(error instanceof ExternalSessionContentSearchYield)) throw error;
        partial = true; nextCursor = encode(scan); break;
      }
    } else if (!matchesMetadata(session.title, session.cwd, session.id)) {
      scan.after = key; continue;
    }
    const candidateBytes = Buffer.byteLength(JSON.stringify(candidate));
    const addedBytes = (candidates.length > 0 ? 1 : 0) + candidateBytes;
    const envelopeBaseBytes = Buffer.byteLength(JSON.stringify({
      ok: true,
      value: { candidates: [], nextCursor: encode(scan), contentCoverage: 'partial' },
    }));
    if (envelopeBaseBytes + candidatesBytes + addedBytes > request.maxSerializedBytes) {
      if (!candidates.length) throw new KiloStoreError('agent_error');
      nextCursor = encode(scan); break;
    }
    candidates.push(candidate);
    candidatesBytes += addedBytes;
    scan.after = key;
    delete scan.pending;
    if (candidates.length >= request.maxItems) {
      if (idx + 1 < remainingPaths.length) nextCursor = encode(scan);
      break;
    }
  }
  return { candidates, nextCursor, ...(target === 'content' ? { contentCoverage: partial || nextCursor ? 'partial' : 'complete' } : {}),
    ...(!request.logFacts && (partial || nextCursor) ? { searchIncomplete: true } : {}) };
}
