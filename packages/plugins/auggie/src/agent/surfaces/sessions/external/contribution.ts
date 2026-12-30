import { join } from 'node:path';
import type { AgentExternalSessionsContribution, AgentExternalSessionsInvocationBounds, AgentExternalSessionsResult,
  AgentExternalSessionTranscriptItem, AgentExternalSessionsTranscriptPage } from '@happier-dev/plugin-sdk/sessions/external';
import { fitAgentExternalSessionsTranscriptPage, getAgentExternalSessionsInvocationFailure, isAgentExternalSessionsResultWithinByteBudget } from '@happier-dev/plugin-sdk/sessions/external';
import { listAuggieCandidates } from './candidates.js';
import { AuggieSourceError, decode, encode, fingerprint, listAuggieSessionFiles, readSessionStamp,
  readSessionWithStamp, record, resolveAuggieStore, type AuggieFileStamp } from './source.js';
import { extractAuggieMetadata, projectAuggieTranscript } from './transcript.js';

async function guarded<T>(request: AgentExternalSessionsInvocationBounds, work: () => Promise<T>): Promise<AgentExternalSessionsResult<T>> {
  const stopped = getAgentExternalSessionsInvocationFailure(request); if (stopped) return stopped;
  try {
    const value = await work(); const cancelled = getAgentExternalSessionsInvocationFailure(request); if (cancelled) return cancelled;
    const result = { ok: true as const, value };
    return isAgentExternalSessionsResultWithinByteBudget(result, request.maxSerializedBytes) ? result
      : { ok: false, code: 'agent_error', message: 'Auggie native result exceeds caller byte budget.' };
  } catch (error) {
    const stopped = getAgentExternalSessionsInvocationFailure(request); if (stopped) return stopped;
    const code = error instanceof AuggieSourceError ? error.code : record(error) && error.code === 'ENOENT' ? 'unavailable' : 'source_unreachable';
    return { ok: false, code, message: `Auggie native history: ${code}.`, ...(code === 'unavailable' ? { retryable: true } : {}) };
  }
}

type Frontier = {
  v: 1; source: string; session: string; count: number; hash: string;
  dev?: string; ino?: string; size?: number; mtimeNs?: string; ctimeNs?: string;
  partial?: boolean; atEnd?: boolean;
};

function frontier(
  sourceHash: string,
  session: string,
  items: readonly AgentExternalSessionTranscriptItem[],
  count: number,
  stamp: AuggieFileStamp,
  partial: boolean,
  atEnd: boolean,
  precomputedHash?: string,
): Frontier {
  return {
    v: 1, source: sourceHash, session, count,
    hash: precomputedHash ?? fingerprint(items.slice(0, count)),
    dev: stamp.dev, ino: stamp.ino, size: stamp.size, mtimeNs: stamp.mtimeNs, ctimeNs: stamp.ctimeNs,
    partial, atEnd,
  };
}

function parseFrontier(raw: string, sourceHash: string, session: string): Frontier | null {
  const v = decode(raw);
  if (v?.v !== 1 || v.source !== sourceHash || v.session !== session
    || !Number.isSafeInteger(v.count) || Number(v.count) < 0 || typeof v.hash !== 'string') return null;
  return {
    v: 1, source: String(v.source), session, count: Number(v.count), hash: v.hash,
    ...(typeof v.dev === 'string' ? { dev: v.dev } : {}),
    ...(typeof v.ino === 'string' ? { ino: v.ino } : {}),
    ...(typeof v.size === 'number' && Number.isSafeInteger(v.size) && v.size >= 0 ? { size: v.size } : {}),
    ...(typeof v.mtimeNs === 'string' ? { mtimeNs: v.mtimeNs } : {}),
    ...(typeof v.ctimeNs === 'string' ? { ctimeNs: v.ctimeNs } : {}),
    ...(typeof v.partial === 'boolean' ? { partial: v.partial } : {}),
    ...(typeof v.atEnd === 'boolean' ? { atEnd: v.atEnd } : {}),
  };
}

export function createAuggieExternalSessionsContribution(env: NodeJS.ProcessEnv = process.env): AgentExternalSessionsContribution {
  const identity: AgentExternalSessionsContribution['resolveLinkIdentity'] = request => guarded(request, async () => {
    const store = await resolveAuggieStore(request.source, env);
    const journalPath = request.linkData?.journalPath;
    const listedFile = typeof journalPath === 'string' && journalPath ? join(store.root, journalPath) : undefined;
    const located = await readSessionStamp(store, request.remoteSessionId, request.signal, listedFile);
    await readSessionWithStamp(store, request.remoteSessionId, request.signal, request.maxSerializedBytes ?? 0, located);
    return { source: store.source, remoteSessionId: request.remoteSessionId, linkData: {} };
  });
  return {
    resolveSource: request => guarded(request, async () => {
      const store = await resolveAuggieStore(request.source, env, request.localHistory);
      if (request.includeAccountingSource === false) return { source: store.source };
      const { sources, directories } = await listAuggieSessionFiles(store, request.signal);
      const files = [...sources.values()];
      return { source: store.source, accountingSource: { rootPath: store.root, rootField: 'augmentHome', resourceKey: `auggie-native:${fingerprint(store.root)}`,
        changeObservation: 'watch_file_changes' as const, watchFileChanges: { files: files.length ? files : directories, topologyDirectories: directories } } };
    }),
    listCandidates: request => guarded(request, async () => {
      if (!Number.isSafeInteger(request.maxItems) || request.maxItems < 1) throw new AuggieSourceError('invalid_request');
      return listAuggieCandidates(await resolveAuggieStore(request.source, env, request.logFacts), request);
    }),
    localHistory: {
      storage: 'files',
      describeLogs: request => guarded(request, async () => {
        const store = await resolveAuggieStore(request.source, env, true);
        const sources = request.candidates.some(candidate => !candidate.paths?.length)
          ? (await listAuggieSessionFiles(store, request.signal)).sources : undefined;
        const logs = [];
        for (const { remoteSessionId, paths } of request.candidates) {
          const path = paths?.[0] ?? sources?.get(remoteSessionId);
          const file = path ? await readSessionStamp(store, remoteSessionId, request.signal, path).catch(error => {
            if (record(error) && error.code === 'ENOENT') return null;
            throw error;
          }) : null;
          logs.push({ remoteSessionId, exists: file !== null, sizeBytes: file?.stamp.size ?? null,
            paths: file ? [file.path] : null, mtimeMs: file ? Number(BigInt(file.stamp.mtimeNs) / 1_000_000n) : null,
            subagentTranscripts: null });
        }
        return { logs };
      }),
    },
    hydrateCandidates: request => guarded(request, async () => {
      const store = await resolveAuggieStore(request.source, env, true);
      const candidates = [];
      for (const candidate of request.candidates) {
        const path = candidate.logFacts?.primaryPath;
        if (path) {
          try {
            const file = await readSessionStamp(store, candidate.remoteSessionId, request.signal, path);
            const { session } = await readSessionWithStamp(store, candidate.remoteSessionId, request.signal, request.maxSerializedBytes, file);
            const { cwd, messageCount } = extractAuggieMetadata(session, request.signal);
            candidates.push({ ...candidate, ...(session.title ? { title: session.title } : {}), ...(cwd ? { cwd } : {}), messageCount });
            continue;
          } catch (error) {
            if (!(error instanceof AuggieSourceError && error.code === 'unsupported')
              && !(record(error) && error.code === 'ENOENT')) throw error;
          }
        }
        candidates.push(candidate);
      }
      return { candidates };
    }),
    resolveLinkIdentity: identity, resolveLinkedIdentity: identity,

    pageTranscript: request => guarded(request, async () => {
      if (!Number.isSafeInteger(request.maxItems) || request.maxItems < 1) throw new AuggieSourceError('invalid_request');
      const store = await resolveAuggieStore(request.source, env);
      const sourceHash = fingerprint(store.root);
      const { session, stamp } = await readSessionWithStamp(store, request.remoteSessionId, request.signal, request.maxSerializedBytes);
      const projection = projectAuggieTranscript(session, request.signal);
      const items = projection.items;
      const previous = request.cursor ? parseFrontier(request.cursor, sourceHash, session.id) : null;
      if (request.cursor && (!previous || previous.count > items.length || fingerprint(items.slice(0, previous.count)) !== previous.hash)) {
        throw new AuggieSourceError('source_invalid');
      }
      const older = request.direction === 'older';
      const edge = previous?.count ?? (older ? items.length : 0);
      const start = older ? Math.max(0, edge - request.maxItems) : edge;
      const end = older ? edge : Math.min(items.length, edge + request.maxItems);

      const diagnostics = projection.partial ? [{ code: 'unsupported_record', severity: 'required' as const, count: 1, positions: [] }] : undefined;

      const sizeHint = request.maxSerializedBytes === undefined ? undefined : (() => {
        const probeCursor = encode(frontier(sourceHash, session.id, items, end, stamp, projection.partial, end === items.length, sourceHash));
        const emptyBytes = Buffer.byteLength(JSON.stringify({
          ok: true,
          value: { items: [], hasMore: true, nextCursor: probeCursor, tailCursor: probeCursor, ...(diagnostics ? { diagnostics } : {}) },
        }), 'utf8');
        return { emptyEnvelopeBytes: emptyBytes, itemAt: (index: number) => items[index] };
      })();

      const build = (s: number, e: number): AgentExternalSessionsTranscriptPage => {
        const more = older ? s > 0 : e < items.length;
        const tailHash = fingerprint(items.slice(0, e));
        const nextCount = older ? s : e;
        const nextHash = nextCount === e ? tailHash : fingerprint(items.slice(0, nextCount));
        return {
          items: items.slice(s, e),
          hasMore: more,
          nextCursor: more ? encode(frontier(sourceHash, session.id, items, nextCount, stamp, projection.partial, nextCount === items.length, nextHash)) : null,
          tailCursor: encode(frontier(sourceHash, session.id, items, e, stamp, projection.partial, e === items.length, tailHash)),
          ...(diagnostics ? { diagnostics } : {}),
        };
      };

      const page = await fitAgentExternalSessionsTranscriptPage({ start, end, direction: request.direction,
        maxSerializedBytes: request.maxSerializedBytes, sizeHint, build });
      if (!page) throw new AuggieSourceError('agent_error');
      return page;
    }),

    readAfterTranscript: request => guarded(request, async () => {
      if (!Number.isSafeInteger(request.maxItems) || request.maxItems < 1) throw new AuggieSourceError('invalid_request');
      const store = await resolveAuggieStore(request.source, env);
      const sourceHash = fingerprint(store.root);

      // 1. O(1) lstat + symlink confinement check BEFORE any readFile!
      let located: Awaited<ReturnType<typeof readSessionStamp>>;
      try {
        located = await readSessionStamp(store, request.remoteSessionId, request.signal);
      } catch (error) {
        if (record(error) && error.code === 'ENOENT') return { outcome: 'source_unavailable' as const };
        throw error;
      }
      const { stamp: currentStamp } = located;
      const previous = parseFrontier(request.cursor, sourceHash, request.remoteSessionId);
      if (!previous) return { outcome: 'gap_or_cursor_expired' as const };

      // 2. O(1) Idle fast-path: 0 readFile, 0 JSON.parse, 0 projectAuggieTranscript, 0 SHA-256!
      if (previous.atEnd === true
        && previous.partial === false
        && previous.dev === currentStamp.dev
        && previous.ino === currentStamp.ino
        && previous.size === currentStamp.size
        && previous.mtimeNs === currentStamp.mtimeNs
        && previous.ctimeNs === currentStamp.ctimeNs) {
        return { outcome: 'already_current' as const };
      }

      let session;
      let stamp: AuggieFileStamp;
      try {
        const loaded = await readSessionWithStamp(store, request.remoteSessionId, request.signal, request.maxSerializedBytes, located);
        session = loaded.session;
        stamp = loaded.stamp;
      } catch (error) {
        if (record(error) && error.code === 'ENOENT') return { outcome: 'source_unavailable' as const };
        throw error;
      }

      const projection = projectAuggieTranscript(session, request.signal);
      const items = projection.items;
      if (previous.count > items.length || fingerprint(items.slice(0, previous.count)) !== previous.hash) {
        return { outcome: 'source_replaced' as const };
      }
      if (previous.count === items.length) {
        return { outcome: projection.partial ? 'read_failed' as const : 'already_current' as const };
      }

      const boundary = fingerprint([store.root, session.id]);
      const diagnostics = projection.partial ? [{ code: 'unsupported_record', severity: 'required' as const, count: 1, positions: [] }] : undefined;
      const end = Math.min(items.length, previous.count + request.maxItems);

      const sizeHint = request.maxSerializedBytes === undefined ? undefined : (() => {
        const probeCursor = encode(frontier(sourceHash, session.id, items, end, stamp, projection.partial, end === items.length, sourceHash));
        const emptyBytes = Buffer.byteLength(JSON.stringify({
          ok: true,
          value: { outcome: 'advanced' as const, items: [], nextCursor: probeCursor, boundary, hasMore: true, ...(diagnostics ? { diagnostics } : {}) },
        }), 'utf8');
        return { emptyEnvelopeBytes: emptyBytes, itemAt: (index: number) => items[index] };
      })();

      const build = (e: number) => ({
        outcome: 'advanced' as const,
        items: items.slice(previous.count, e),
        nextCursor: encode(frontier(sourceHash, session.id, items, e, stamp, projection.partial, e === items.length)),
        boundary,
        hasMore: e < items.length,
        ...(diagnostics ? { diagnostics } : {}),
      });

      const result = await fitAgentExternalSessionsTranscriptPage({ start: previous.count, end, direction: 'newer',
        maxSerializedBytes: request.maxSerializedBytes, sizeHint, build: (_start, fittedEnd) => build(fittedEnd) });
      if (!result) throw new AuggieSourceError('agent_error');
      return result;
    }),
  };
}
export const auggieExternalSessionsContribution: AgentExternalSessionsContribution = createAuggieExternalSessionsContribution();
