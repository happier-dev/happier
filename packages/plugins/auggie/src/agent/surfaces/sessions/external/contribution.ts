import { join } from 'node:path';
import type { AgentExternalSessionsContribution, AgentExternalSessionsInvocationBounds, AgentExternalSessionsResult,
  AgentExternalSessionTranscriptItem, AgentExternalSessionsTranscriptPage } from '@happier-dev/plugin-sdk/sessions/external';
import { getAgentExternalSessionsInvocationFailure, isAgentExternalSessionsResultWithinByteBudget } from '@happier-dev/plugin-sdk/sessions/external';
import { listAuggieCandidates } from './candidates.js';
import { AuggieSourceError, decode, encode, fingerprint, readSession, readSessionStamp,
  readSessionWithStamp, record, resolveAuggieStore, sessionIds, type AuggieFileStamp } from './source.js';
import { projectAuggieTranscript } from './transcript.js';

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

function fits(value: unknown, bytes: number | undefined) {
  return isAgentExternalSessionsResultWithinByteBudget({ ok: true, value }, bytes);
}

/** O(P) per-item byte sizing replacing O(P*N) shrink fingerprint loops. */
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
      const itemBytes = Buffer.byteLength(JSON.stringify(windowItems[i]), 'utf8') + (count > 0 ? 1 : 0);
      if (used + itemBytes > maxSerializedBytes) break;
      used += itemBytes;
      count += 1;
    }
  } else {
    for (let i = 0; i < windowItems.length; i += 1) {
      const itemBytes = Buffer.byteLength(JSON.stringify(windowItems[i]), 'utf8') + (count > 0 ? 1 : 0);
      if (used + itemBytes > maxSerializedBytes) break;
      used += itemBytes;
      count += 1;
    }
  }
  return count;
}

export function createAuggieExternalSessionsContribution(env: NodeJS.ProcessEnv = process.env): AgentExternalSessionsContribution {
  const identity: AgentExternalSessionsContribution['resolveLinkIdentity'] = request => guarded(request, async () => {
    const store = await resolveAuggieStore(request.source, env); await readSession(store, request.remoteSessionId, request.signal);
    return { source: store.source, remoteSessionId: request.remoteSessionId, linkData: {} };
  });
  return {
    resolveSource: request => guarded(request, async () => {
      const store = await resolveAuggieStore(request.source, env);
      if (request.includeAccountingSource === false) return { source: store.source };
      const files = (await sessionIds(store, request.signal)).map(id => join(store.sessions, `${id}.json`));
      return { source: store.source, accountingSource: { rootPath: store.root, rootField: 'augmentHome', resourceKey: `auggie-native:${fingerprint(store.root)}`,
        changeObservation: 'watch_file_changes' as const, watchFileChanges: { files: files.length ? files : [store.sessions], topologyDirectories: [store.sessions] } } };
    }),
    listCandidates: request => guarded(request, async () => {
      if (!Number.isSafeInteger(request.maxItems) || request.maxItems < 1) throw new AuggieSourceError('invalid_request');
      return listAuggieCandidates(await resolveAuggieStore(request.source, env), request);
    }),
    resolveLinkIdentity: identity, resolveLinkedIdentity: identity,

    pageTranscript: request => guarded(request, async () => {
      if (!Number.isSafeInteger(request.maxItems) || request.maxItems < 1) throw new AuggieSourceError('invalid_request');
      const store = await resolveAuggieStore(request.source, env);
      const sourceHash = fingerprint(store.root);
      const { session, stamp } = await readSessionWithStamp(store, request.remoteSessionId, request.signal);
      const projection = projectAuggieTranscript(session, request.signal);
      const items = projection.items;
      const previous = request.cursor ? parseFrontier(request.cursor, sourceHash, session.id) : null;
      if (request.cursor && (!previous || previous.count > items.length || fingerprint(items.slice(0, previous.count)) !== previous.hash)) {
        throw new AuggieSourceError('source_invalid');
      }
      const older = request.direction === 'older';
      let start: number; let end: number;
      if (older) { end = previous?.count ?? items.length; start = Math.max(0, end - request.maxItems); }
      else { start = previous?.count ?? 0; end = Math.min(items.length, start + request.maxItems); }

      const diagnostics = projection.partial ? [{ code: 'unsupported_record', severity: 'required' as const, count: 1, positions: [] }] : undefined;

      // O(P) byte-budget sizing before computing final frontier hashes
      if (request.maxSerializedBytes !== undefined && end > start) {
        const probeCursor = encode(frontier(sourceHash, session.id, items, end, stamp, projection.partial, end === items.length, sourceHash));
        const emptyBytes = Buffer.byteLength(JSON.stringify({
          ok: true,
          value: { items: [], hasMore: true, nextCursor: probeCursor, tailCursor: probeCursor, ...(diagnostics ? { diagnostics } : {}) },
        }), 'utf8');
        const windowItems = items.slice(start, end);
        const fitCount = selectItemsWithinByteBudget(windowItems, older, emptyBytes, request.maxSerializedBytes);
        if (fitCount < windowItems.length) {
          const keep = Math.max(1, fitCount);
          if (older) start = end - keep;
          else end = start + keep;
        }
      }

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

      while (true) {
        const page = build(start, end);
        if (fits(page, request.maxSerializedBytes)) return page;
        if (end - start <= 1) throw new AuggieSourceError('agent_error');
        if (older) start += 1; else end -= 1;
      }
    }),

    readAfterTranscript: request => guarded(request, async () => {
      if (!Number.isSafeInteger(request.maxItems) || request.maxItems < 1) throw new AuggieSourceError('invalid_request');
      const store = await resolveAuggieStore(request.source, env);
      const sourceHash = fingerprint(store.root);

      // 1. O(1) lstat + symlink confinement check BEFORE any readFile!
      let currentStamp: AuggieFileStamp;
      try {
        currentStamp = (await readSessionStamp(store, request.remoteSessionId)).stamp;
      } catch (error) {
        if (record(error) && error.code === 'ENOENT') return { outcome: 'source_unavailable' as const };
        throw error;
      }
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
        const loaded = await readSessionWithStamp(store, request.remoteSessionId, request.signal);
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
      let end = Math.min(items.length, previous.count + request.maxItems);

      // O(P) byte-budget sizing before computing final frontier hash
      if (request.maxSerializedBytes !== undefined && end > previous.count) {
        const probeCursor = encode(frontier(sourceHash, session.id, items, end, stamp, projection.partial, end === items.length, sourceHash));
        const emptyBytes = Buffer.byteLength(JSON.stringify({
          ok: true,
          value: { outcome: 'advanced' as const, items: [], nextCursor: probeCursor, boundary, hasMore: true, ...(diagnostics ? { diagnostics } : {}) },
        }), 'utf8');
        const windowItems = items.slice(previous.count, end);
        const fitCount = selectItemsWithinByteBudget(windowItems, false, emptyBytes, request.maxSerializedBytes);
        end = previous.count + Math.max(1, Math.min(windowItems.length, fitCount));
      }

      const build = (e: number) => ({
        outcome: 'advanced' as const,
        items: items.slice(previous.count, e),
        nextCursor: encode(frontier(sourceHash, session.id, items, e, stamp, projection.partial, e === items.length)),
        boundary,
        hasMore: e < items.length,
        ...(diagnostics ? { diagnostics } : {}),
      });

      while (true) {
        const res = build(end);
        if (fits(res, request.maxSerializedBytes)) return res;
        if (end - previous.count <= 1) throw new AuggieSourceError('agent_error');
        end -= 1;
      }
    }),
  };
}
export const auggieExternalSessionsContribution: AgentExternalSessionsContribution = createAuggieExternalSessionsContribution();
