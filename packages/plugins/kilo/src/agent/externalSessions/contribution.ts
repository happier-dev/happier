import { basename, dirname, join } from 'node:path';
import type { AgentExternalSessionsContribution, AgentExternalSessionsInvocationBounds, AgentExternalSessionsResult,
  AgentExternalSessionTranscriptItem, AgentExternalSessionsTranscriptPage, AgentExternalSessionsResolvedIdentity } from '@happier-dev/plugin-sdk/sessions/external';
import { getAgentExternalSessionsInvocationFailure, isAgentExternalSessionsResultWithinByteBudget } from '@happier-dev/plugin-sdk/sessions/external';
import { listKiloCandidates } from './candidates.js';
import {
  computeKiloPrefixStatDigest, messageIds, readMessage, readTranscript, resolveKiloSessionDirs, unsupported,
  type KiloMessageProjection,
} from './messages.js';
import {
  decode, encode, findSession, fingerprint, isId, KILO_IO_CONCURRENCY, KiloStoreError,
  mapConcurrent, observationFiles, readSession, record, resolveKiloStore, supportsKiloTranscript, withKiloStore,
  type KiloSession, type KiloStore,
} from './source.js';

function ok<T>(value: T): AgentExternalSessionsResult<T> { return { ok: true, value }; }
async function guarded<T>(request: AgentExternalSessionsInvocationBounds, work: () => Promise<T>): Promise<AgentExternalSessionsResult<T>> {
  const stopped = getAgentExternalSessionsInvocationFailure(request); if (stopped) return stopped;
  try {
    const value = await work();
    const cancelled = getAgentExternalSessionsInvocationFailure(request); if (cancelled) return cancelled;
    const result = ok(value);
    return isAgentExternalSessionsResultWithinByteBudget(result, request.maxSerializedBytes) ? result : { ok: false, code: 'agent_error', message: 'Kilo native result exceeds caller byte budget.' };
  } catch (error) {
    const stopped = getAgentExternalSessionsInvocationFailure(request); if (stopped) return stopped;
    const code = error instanceof KiloStoreError ? error.code : record(error) && error.code === 'ENOENT' ? 'unavailable' : 'agent_error';
    return { ok: false, code, message: `Kilo native history: ${code}.`, ...(code === 'unavailable' ? { retryable: true } : {}) };
  }
}

const COMPACT_HASH_LEN = 22; // 132-bit SHA-256 base64url prefix

type RevertSpec = Readonly<{ messageID: string; partID?: string }>;
type FrontierV1 = Readonly<{ v: 1; source: string; session: string; count: number; hash: string }>;
type FrontierV2 = Readonly<{
  v: 2;
  binding: string;
  projectId: string;
  revert: RevertSpec | null;
  lastMessageId: string | null;
  lastPartName: string | null;
  itemIndexInMsg: number;
  lastMsgHash: string | null;
  prefixStatDigest: string;
  atEnd: boolean;
}>;
type Frontier = FrontierV1 | FrontierV2;

function sameRevert(a: RevertSpec | undefined | null, b: RevertSpec | undefined | null): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.messageID === b.messageID && (a.partID ?? undefined) === (b.partID ?? undefined);
}

function compactHash(hash: string): string {
  return hash.slice(0, COMPACT_HASH_LEN);
}

function encodeFrontierV2(f: FrontierV2): string {
  const wire: Record<string, unknown> = {
    v: 2,
    k: f.binding,
    p: f.projectId,
    i: f.itemIndexInMsg,
    d: f.prefixStatDigest,
  };
  if (f.revert) wire.r = f.revert.partID ? [f.revert.messageID, f.revert.partID] : [f.revert.messageID];
  if (f.lastMessageId !== null) wire.m = f.lastMessageId;
  if (f.lastPartName !== null) wire.n = f.lastPartName.endsWith('.json') ? f.lastPartName.slice(0, -5) : f.lastPartName;
  if (f.lastMsgHash !== null) wire.h = f.lastMsgHash;
  if (f.atEnd) wire.e = 1;
  return encode(wire);
}

function parseFrontier(raw: string, root: string, session: string): Frontier | null {
  const value = decode(raw);
  if (!value) return null;
  if (value.v === 1) {
    const sourceHash = fingerprint(root);
    return value.source === sourceHash && value.session === session
      && Number.isSafeInteger(value.count) && Number(value.count) >= 0 && typeof value.hash === 'string'
      ? { v: 1, source: sourceHash, session, count: Number(value.count), hash: value.hash }
      : null;
  }
  if (value.v === 2) {
    const binding = compactHash(fingerprint([root, session]));
    if (
      value.k !== binding
      || typeof value.p !== 'string' || !isId(value.p)
      || typeof value.i !== 'number' || !Number.isSafeInteger(value.i) || value.i < 0
      || typeof value.d !== 'string'
      || (value.m !== undefined && (typeof value.m !== 'string' || !isId(value.m)))
      || (value.n !== undefined && (typeof value.n !== 'string' || !isId(value.n)))
      || (value.h !== undefined && typeof value.h !== 'string')
      || (value.e !== undefined && value.e !== 1)
    ) return null;
    let revert: RevertSpec | null = null;
    if (value.r !== undefined) {
      if (!Array.isArray(value.r) || value.r.length < 1 || value.r.length > 2
        || typeof value.r[0] !== 'string' || !isId(value.r[0])
        || (value.r.length === 2 && (typeof value.r[1] !== 'string' || !isId(value.r[1])))) return null;
      revert = value.r.length === 2
        ? { messageID: value.r[0], partID: value.r[1] as string }
        : { messageID: value.r[0] };
    }
    return {
      v: 2,
      binding,
      projectId: value.p,
      revert,
      lastMessageId: typeof value.m === 'string' ? value.m : null,
      lastPartName: typeof value.n === 'string' ? `${value.n}.json` : null,
      itemIndexInMsg: value.i,
      lastMsgHash: typeof value.h === 'string' ? value.h : null,
      prefixStatDigest: value.d,
      atEnd: value.e === 1,
    };
  }
  return null;
}

function fits(value: unknown, bytes: number): boolean { return isAgentExternalSessionsResultWithinByteBudget(ok(value), bytes); }
const diagnostics = [{ code: 'unsupported_record', severity: 'required' as const, count: 1, positions: [] }];

type LocatedItem = Readonly<{
  item: AgentExternalSessionTranscriptItem;
  messageId: string;
  indexInMsg: number;
  msgItems: readonly AgentExternalSessionTranscriptItem[];
  lastPartName: string | null;
}>;

/** O(P) incremental byte-budget window selector. */
function fitLocatedRange(
  items: readonly LocatedItem[],
  start: number,
  end: number,
  direction: 'older' | 'newer',
  envelopeOverheadBytes: number,
  maxSerializedBytes: number,
): Readonly<{ start: number; end: number }> {
  const count = end - start;
  if (count <= 0) return { start, end };
  const sizes = new Array<number>(count);
  let totalBytes = 0;
  for (let i = 0; i < count; i++) {
    const bytes = Buffer.byteLength(JSON.stringify(items[start + i]!.item));
    sizes[i] = bytes;
    totalBytes += bytes + (i > 0 ? 1 : 0);
  }
  let lo = 0;
  let hi = count;
  while (envelopeOverheadBytes + totalBytes > maxSerializedBytes) {
    if (hi - lo <= 1) throw new KiloStoreError('agent_error');
    if (direction === 'older') {
      totalBytes -= sizes[lo]! + 1;
      lo += 1;
    } else {
      hi -= 1;
      totalBytes -= sizes[hi]! + 1;
    }
  }
  return { start: start + lo, end: start + hi };
}

function locateMessageProjection(proj: KiloMessageProjection): LocatedItem[] {
  const lastPartName = proj.partNames.length > 0 ? proj.partNames[proj.partNames.length - 1]! : null;
  return proj.items.map((item, indexInMsg) => ({
    item,
    messageId: proj.messageId,
    indexInMsg,
    msgItems: proj.items,
    lastPartName,
  }));
}

async function resolveSessionFast(
  store: KiloStore,
  sessionId: string,
  hintProjectId: string | null,
  signal: AbortSignal,
): Promise<KiloSession> {
  if (!store.database && hintProjectId && isId(hintProjectId)) {
    try {
      const session = await readSession(store, join(store.root, 'session', hintProjectId, `${sessionId}.json`), signal);
      if (session.id === sessionId) return session;
    } catch (error) {
      signal.throwIfAborted();
      if (!(record(error) && error.code === 'ENOENT')) throw error;
    }
  }
  return findSession(store, sessionId, signal);
}

function sampleCursorV2(binding: string, session: KiloSession, projectId: string): string {
  const hash = '0'.repeat(COMPACT_HASH_LEN);
  return encodeFrontierV2({
    v: 2,
    binding,
    projectId,
    revert: session.revert ?? null,
    lastMessageId: 'msg_999999',
    lastPartName: 'prt_999999.json',
    itemIndexInMsg: 99,
    lastMsgHash: hash,
    prefixStatDigest: hash,
    atEnd: true,
  });
}

export function createKiloExternalSessionsContribution(env: NodeJS.ProcessEnv = process.env): AgentExternalSessionsContribution {
  const withStore = <T>(request: AgentExternalSessionsInvocationBounds & { source: KiloStore['source'] }, read: (store: KiloStore) => Promise<T>) =>
    guarded(request, async () => withKiloStore(await resolveKiloStore(request.source, env), request.signal, read));
  const resolveIdentity: AgentExternalSessionsContribution['resolveLinkIdentity'] = request => withStore(request, async store => {
    const session = await findSession(store, request.remoteSessionId, request.signal);
    return { source: store.source, remoteSessionId: session.id, linkData: {} } satisfies AgentExternalSessionsResolvedIdentity;
  });
  return {
    resolveSource: request => guarded(request, async () => {
      const store = await resolveKiloStore(request.source, env);
      if (request.includeAccountingSource === false) return { source: store.source };
      const files = await observationFiles(store, request.signal);
      return { source: store.source, accountingSource: { rootPath: store.root, rootField: 'storageRoot',
        resourceKey: store.databasePath ? `kilo-sqlite:${fingerprint(store.databasePath)}` : `kilo-json:${fingerprint(store.root)}`,
        changeObservation: 'watch_file_changes' as const,
        watchFileChanges: { files, topologyDirectories: [store.root] } } };
    }),
    listCandidates: request => withStore(request, async store => {
      if (!Number.isSafeInteger(request.maxItems) || request.maxItems < 1) throw new KiloStoreError('invalid_request');
      return listKiloCandidates(store, request);
    }),
    resolveLinkIdentity: resolveIdentity,
    resolveLinkedIdentity: resolveIdentity,
    pageTranscript: request => withStore(request, async store => {
      if (!Number.isSafeInteger(request.maxItems) || request.maxItems < 1) throw new KiloStoreError('invalid_request');
      const sourceKey = store.databasePath ?? store.root;
      const previous = request.cursor ? parseFrontier(request.cursor, sourceKey, request.remoteSessionId) : null;
      if (request.cursor && !previous) throw new KiloStoreError('source_invalid');
      const session = await resolveSessionFast(
        store,
        request.remoteSessionId,
        previous?.v === 2 ? previous.projectId : null,
        request.signal,
      );
      const projectId = basename(dirname(session.path));
      const binding = compactHash(fingerprint([sourceKey, session.id]));

      if (!supportsKiloTranscript(store, session)) {
        if (request.cursor) throw new KiloStoreError('source_invalid');
        const items = [unsupported(session.id, session.createdAtMs)];
        const tailCursor = encodeFrontierV2({
          v: 2,
          binding,
          projectId,
          revert: session.revert ?? null,
          lastMessageId: null,
          lastPartName: null,
          itemIndexInMsg: 0,
          lastMsgHash: null,
          prefixStatDigest: '',
          atEnd: true,
        });
        return { items, hasMore: false, nextCursor: null, tailCursor, truncated: true, diagnostics };
      }

      const dirs = await resolveKiloSessionDirs(store, session);
      const allIds = await messageIds(store, session, dirs);
      const activeIds = allIds.filter(id => !session.revert || id < session.revert.messageID);

      // Legacy v1 cursor fallback
      if (previous?.v === 1) {
        const sourceHash = previous.source;
        const projection = await readTranscript(store, session, request.signal);
        const items = projection.items;
        if (previous.count > items.length || fingerprint(items.slice(0, previous.count)) !== previous.hash) {
          throw new KiloStoreError('source_invalid');
        }
        let start = request.direction === 'older' ? Math.max(0, previous.count - request.maxItems) : previous.count;
        let end = request.direction === 'older' ? previous.count : Math.min(items.length, previous.count + request.maxItems);
        const located: LocatedItem[] = items.map((item, idx) => ({
          item,
          messageId: '',
          indexInMsg: idx,
          msgItems: items,
          lastPartName: null,
        }));
        const sample = encode({ v: 1, source: sourceHash, session: session.id, count: items.length, hash: '0'.repeat(43) });
        const overhead = Buffer.byteLength(JSON.stringify(ok({
          items: [], hasMore: true, nextCursor: sample, tailCursor: sample,
          ...(projection.partial ? { truncated: true, diagnostics } : {}),
        })));
        ({ start, end } = fitLocatedRange(located, start, end, request.direction, overhead, request.maxSerializedBytes));
        const buildV1 = (): AgentExternalSessionsTranscriptPage => {
          const more = request.direction === 'older' ? start > 0 : end < items.length;
          const nextCount = request.direction === 'older' ? start : end;
          const tailHash = fingerprint(items.slice(0, end));
          const nextHash = more ? (nextCount === end ? tailHash : fingerprint(items.slice(0, nextCount))) : '';
          return {
            items: items.slice(start, end),
            hasMore: more,
            nextCursor: more ? encode({ v: 1, source: sourceHash, session: session.id, count: nextCount, hash: nextHash }) : null,
            tailCursor: encode({ v: 1, source: sourceHash, session: session.id, count: end, hash: tailHash }),
            ...(projection.partial ? { truncated: true, diagnostics } : {}),
          };
        };
        let built = buildV1();
        while (!fits(built, request.maxSerializedBytes)) {
          if (end - start <= 1) throw new KiloStoreError('agent_error');
          if (request.direction === 'older') start++; else end--;
          built = buildV1();
        }
        return built;
      }

      // Verify v2 cursor integrity via lstat-only prefixStatDigest
      let boundaryMsgIdx: number;
      let boundaryItemIdxInMsg: number;
      if (previous?.v === 2) {
        if (!sameRevert(session.revert, previous.revert)) throw new KiloStoreError('source_invalid');
        const check = await computeKiloPrefixStatDigest({
          store, session, activeIds, dirs,
          lastMessageId: previous.lastMessageId,
          lastPartName: previous.lastPartName,
          signal: request.signal,
        });
        if (check.missingLastMsg || compactHash(check.digest) !== previous.prefixStatDigest) {
          throw new KiloStoreError('source_invalid');
        }
        if (previous.lastMessageId === null) {
          boundaryMsgIdx = 0;
          boundaryItemIdxInMsg = 0;
        } else {
          const idx = activeIds.indexOf(previous.lastMessageId);
          if (idx < 0) throw new KiloStoreError('source_invalid');
          boundaryMsgIdx = idx;
          boundaryItemIdxInMsg = previous.itemIndexInMsg;
        }
      } else {
        boundaryMsgIdx = request.direction === 'older' ? activeIds.length : 0;
        boundaryItemIdxInMsg = 0;
      }

      // Read ONLY messages needed for this page in bounded concurrent batches (cap 16)
      const collected: LocatedItem[] = [];
      let partial = false;
      let reachedStart = false;
      let reachedEnd = false;
      let accumulatedBytes = 0;

      if (request.direction === 'older') {
        let cursorMsgIdx = boundaryMsgIdx;
        if (previous?.v === 2 && previous.lastMessageId !== null) {
          if (boundaryItemIdxInMsg > 0) {
            const boundaryProj = await readMessage(store, session, previous.lastMessageId, request.signal, dirs);
            partial ||= boundaryProj.partial;
            if (previous.lastMsgHash !== null
              && compactHash(fingerprint(boundaryProj.items.slice(0, boundaryItemIdxInMsg))) !== previous.lastMsgHash) {
              throw new KiloStoreError('source_invalid');
            }
            const located = locateMessageProjection(boundaryProj).slice(0, boundaryItemIdxInMsg);
            collected.unshift(...located);
            for (const entry of located) accumulatedBytes += Buffer.byteLength(JSON.stringify(entry.item)) + 1;
          }
          // If boundaryItemIdxInMsg > 0, we already took [0..boundaryItemIdxInMsg) of boundaryMsgIdx,
          // so step strictly before boundaryMsgIdx; otherwise include boundaryMsgIdx in full.
          cursorMsgIdx = boundaryItemIdxInMsg > 0 ? boundaryMsgIdx : boundaryMsgIdx + 1;
        }
        while (cursorMsgIdx > 0 && collected.length < request.maxItems && accumulatedBytes <= request.maxSerializedBytes) {
          const remaining = request.maxItems - collected.length;
          const batchSize = Math.min(KILO_IO_CONCURRENCY, cursorMsgIdx, Math.max(remaining, 4));
          const batchStart = cursorMsgIdx - batchSize;
          const batchIds = activeIds.slice(batchStart, cursorMsgIdx);
          const batch = await mapConcurrent(batchIds, KILO_IO_CONCURRENCY, request.signal, id =>
            readMessage(store, session, id, request.signal, dirs));
          for (let i = batch.length - 1; i >= 0; i--) {
            const proj = batch[i]!;
            partial ||= proj.partial;
            const located = locateMessageProjection(proj);
            if (located.length > 0) {
              collected.unshift(...located);
              for (const entry of located) accumulatedBytes += Buffer.byteLength(JSON.stringify(entry.item)) + 1;
            }
          }
          cursorMsgIdx = batchStart;
        }
        reachedStart = cursorMsgIdx === 0;
      } else {
        let cursorMsgIdx = boundaryMsgIdx;
        if (previous?.v === 2 && previous.lastMessageId !== null) {
          const boundaryProj = await readMessage(store, session, previous.lastMessageId, request.signal, dirs);
          partial ||= boundaryProj.partial;
          if (boundaryItemIdxInMsg < boundaryProj.items.length) {
            const located = locateMessageProjection(boundaryProj).slice(boundaryItemIdxInMsg);
            for (const entry of located) {
              collected.push(entry);
              accumulatedBytes += Buffer.byteLength(JSON.stringify(entry.item)) + 1;
            }
          }
          cursorMsgIdx = boundaryMsgIdx + 1;
        }
        while (cursorMsgIdx < activeIds.length && collected.length < request.maxItems && accumulatedBytes <= request.maxSerializedBytes) {
          const remaining = request.maxItems - collected.length;
          const batchSize = Math.min(KILO_IO_CONCURRENCY, activeIds.length - cursorMsgIdx, Math.max(remaining, 4));
          const batchIds = activeIds.slice(cursorMsgIdx, cursorMsgIdx + batchSize);
          const batch = await mapConcurrent(batchIds, KILO_IO_CONCURRENCY, request.signal, id =>
            readMessage(store, session, id, request.signal, dirs));
          for (const proj of batch) {
            partial ||= proj.partial;
            const located = locateMessageProjection(proj);
            for (const entry of located) {
              collected.push(entry);
              accumulatedBytes += Buffer.byteLength(JSON.stringify(entry.item)) + 1;
            }
          }
          cursorMsgIdx += batchSize;
        }
        reachedEnd = cursorMsgIdx >= activeIds.length;
      }

      let start = request.direction === 'older' ? Math.max(0, collected.length - request.maxItems) : 0;
      let end = request.direction === 'older' ? collected.length : Math.min(collected.length, request.maxItems);

      const sample = sampleCursorV2(binding, session, projectId);
      const overhead = Buffer.byteLength(JSON.stringify(ok({
        items: [], hasMore: true, nextCursor: sample, tailCursor: sample,
        ...(partial ? { truncated: true, diagnostics } : {}),
      })));
      ({ start, end } = fitLocatedRange(collected, start, end, request.direction, overhead, request.maxSerializedBytes));

      const makeFrontierAt = async (
        lastMessageId: string | null,
        lastPartName: string | null,
        itemIndexInMsg: number,
        msgItems: readonly AgentExternalSessionTranscriptItem[],
        atEnd: boolean,
      ): Promise<string> => {
        const prefix = await computeKiloPrefixStatDigest({
          store, session, activeIds, dirs, lastMessageId, lastPartName, signal: request.signal,
        });
        return encodeFrontierV2({
          v: 2,
          binding,
          projectId,
          revert: session.revert ?? null,
          lastMessageId,
          lastPartName,
          itemIndexInMsg,
          lastMsgHash: lastMessageId !== null && itemIndexInMsg > 0 ? compactHash(fingerprint(msgItems.slice(0, itemIndexInMsg))) : null,
          prefixStatDigest: compactHash(prefix.digest),
          atEnd,
        });
      };

      const buildPage = async (): Promise<AgentExternalSessionsTranscriptPage> => {
        const slice = collected.slice(start, end);
        const hasMore = request.direction === 'older'
          ? (!reachedStart || start > 0)
          : (!reachedEnd || end < collected.length);

        let nextCursor: string | null = null;
        if (hasMore && slice.length > 0) {
          if (request.direction === 'older') {
            const first = slice[0]!;
            if (first.indexInMsg > 0) {
              nextCursor = await makeFrontierAt(first.messageId, first.lastPartName, first.indexInMsg, first.msgItems, false);
            } else {
              const firstMsgIdx = activeIds.indexOf(first.messageId);
              const prevMsgId = firstMsgIdx > 0 ? activeIds[firstMsgIdx - 1]! : null;
              nextCursor = await makeFrontierAt(prevMsgId, null, 0, [], false);
            }
          } else {
            const last = slice[slice.length - 1]!;
            nextCursor = await makeFrontierAt(last.messageId, last.lastPartName, last.indexInMsg + 1, last.msgItems, false);
          }
        }

        let tailCursor: string;
        if (slice.length > 0) {
          const last = slice[slice.length - 1]!;
          const tailAtEnd = (!previous && request.direction === 'older' && end === collected.length)
            || (last.messageId === activeIds[activeIds.length - 1] && last.indexInMsg + 1 === last.msgItems.length);
          tailCursor = await makeFrontierAt(last.messageId, last.lastPartName, last.indexInMsg + 1, last.msgItems, tailAtEnd);
        } else {
          const lastActiveId = activeIds.length > 0 ? activeIds[activeIds.length - 1]! : null;
          tailCursor = await makeFrontierAt(lastActiveId, null, 0, [], true);
        }

        return {
          items: slice.map(entry => entry.item),
          hasMore,
          nextCursor,
          tailCursor,
          ...(partial ? { truncated: true, diagnostics } : {}),
        };
      };

      let built = await buildPage();
      while (!fits(built, request.maxSerializedBytes)) {
        if (end - start <= 1) throw new KiloStoreError('agent_error');
        if (request.direction === 'older') start++; else end--;
        built = await buildPage();
      }
      return built;
    }),
    readAfterTranscript: request => withStore(request, async store => {
      if (!Number.isSafeInteger(request.maxItems) || request.maxItems < 1) throw new KiloStoreError('invalid_request');
      const sourceKey = store.databasePath ?? store.root;
      const previous = parseFrontier(request.cursor, sourceKey, request.remoteSessionId);
      if (!previous) {
        try { await findSession(store, request.remoteSessionId, request.signal); }
        catch (error) { if (error instanceof KiloStoreError && error.code === 'candidate_not_found') return { outcome: 'source_unavailable' as const }; throw error; }
        return { outcome: 'gap_or_cursor_expired' as const };
      }

      let session: KiloSession;
      try {
        session = await resolveSessionFast(
          store,
          request.remoteSessionId,
          previous.v === 2 ? previous.projectId : null,
          request.signal,
        );
      } catch (error) {
        if (error instanceof KiloStoreError && error.code === 'candidate_not_found') return { outcome: 'source_unavailable' as const };
        throw error;
      }
      const projectId = basename(dirname(session.path));
      const binding = compactHash(fingerprint([sourceKey, session.id]));

      if (previous.v === 2 && supportsKiloTranscript(store, session) && sameRevert(session.revert, previous.revert)) {
        const dirs = await resolveKiloSessionDirs(store, session);
        const allIds = await messageIds(store, session, dirs);
        const activeIds = allIds.filter(id => !session.revert || id < session.revert.messageID);
        const prefixCheck = await computeKiloPrefixStatDigest({
          store, session, activeIds, dirs,
          lastMessageId: previous.lastMessageId,
          lastPartName: previous.lastPartName,
          signal: request.signal,
        });
        if (!prefixCheck.missingLastMsg && compactHash(prefixCheck.digest) === previous.prefixStatDigest) {
          const newMsgIds = previous.lastMessageId === null
            ? activeIds
            : activeIds.slice(activeIds.indexOf(previous.lastMessageId) + 1);
          const hasExtraPartsInLast = prefixCheck.extraPartNamesInLastMsg.length > 0;

          // Idle fast-path: 0 message/part readFile calls!
          if (!hasExtraPartsInLast && newMsgIds.length === 0 && previous.atEnd) {
            return { outcome: 'already_current' as const };
          }

          // Incremental append fast-path: read ONLY lastMessageId (if needed) + new messages!
          const deltaLocated: LocatedItem[] = [];
          let deltaPartial = false;
          let accumulatedBytes = 0;

          if (previous.lastMessageId !== null && (hasExtraPartsInLast || !previous.atEnd)) {
            const lastProj = await readMessage(store, session, previous.lastMessageId, request.signal, dirs);
            if (lastProj.partial) return { outcome: 'read_failed' as const, diagnostics };
            if (previous.lastMsgHash !== null
              && compactHash(fingerprint(lastProj.items.slice(0, previous.itemIndexInMsg))) !== previous.lastMsgHash) {
              return { outcome: 'source_replaced' as const };
            }
            const extra = locateMessageProjection(lastProj).slice(previous.itemIndexInMsg);
            for (const entry of extra) {
              deltaLocated.push(entry);
              accumulatedBytes += Buffer.byteLength(JSON.stringify(entry.item)) + 1;
            }
          }

          let consumedNewMsgs = 0;
          while (consumedNewMsgs < newMsgIds.length && deltaLocated.length < request.maxItems + 1 && accumulatedBytes <= request.maxSerializedBytes) {
            const batchSize = Math.min(KILO_IO_CONCURRENCY, newMsgIds.length - consumedNewMsgs, Math.max(request.maxItems - deltaLocated.length + 1, 4));
            const batchIds = newMsgIds.slice(consumedNewMsgs, consumedNewMsgs + batchSize);
            const batch = await mapConcurrent(batchIds, KILO_IO_CONCURRENCY, request.signal, id =>
              readMessage(store, session, id, request.signal, dirs));
            for (const proj of batch) {
              if (proj.partial) { deltaPartial = true; break; }
              const located = locateMessageProjection(proj);
              for (const entry of located) {
                deltaLocated.push(entry);
                accumulatedBytes += Buffer.byteLength(JSON.stringify(entry.item)) + 1;
              }
            }
            if (deltaPartial) return { outcome: 'read_failed' as const, diagnostics };
            consumedNewMsgs += batchSize;
          }

          if (deltaLocated.length === 0) return { outcome: 'already_current' as const };
          const maxTake = Math.min(deltaLocated.length, request.maxItems);
          const boundary = fingerprint([sourceKey, session.id]);
          const sample = sampleCursorV2(binding, session, projectId);
          const overhead = Buffer.byteLength(JSON.stringify(ok({
            outcome: 'advanced' as const, items: [], nextCursor: sample, boundary, hasMore: true,
          })));
          let { end: take } = fitLocatedRange(deltaLocated, 0, maxTake, 'newer', overhead, request.maxSerializedBytes);
          const buildDelta = async () => {
            const slice = deltaLocated.slice(0, take);
            const hasMore = take < deltaLocated.length || consumedNewMsgs < newMsgIds.length;
            const last = slice[slice.length - 1]!;
            const atEnd = !hasMore && last.messageId === activeIds[activeIds.length - 1] && last.indexInMsg + 1 === last.msgItems.length;
            const nextPrefix = await computeKiloPrefixStatDigest({
              store, session, activeIds, dirs,
              lastMessageId: last.messageId,
              lastPartName: last.lastPartName,
              signal: request.signal,
            });
            const nextCursor = encodeFrontierV2({
              v: 2,
              binding,
              projectId,
              revert: session.revert ?? null,
              lastMessageId: last.messageId,
              lastPartName: last.lastPartName,
              itemIndexInMsg: last.indexInMsg + 1,
              lastMsgHash: compactHash(fingerprint(last.msgItems.slice(0, last.indexInMsg + 1))),
              prefixStatDigest: compactHash(nextPrefix.digest),
              atEnd,
            });
            return {
              outcome: 'advanced' as const,
              items: slice.map(entry => entry.item),
              nextCursor,
              boundary,
              hasMore,
            };
          };
          let built = await buildDelta();
          while (!fits(built, request.maxSerializedBytes)) {
            if (take <= 1) throw new KiloStoreError('agent_error');
            take--;
            built = await buildDelta();
          }
          return built;
        }
      }

      // Full-transcript fallback (v1 cursor, in-place rewrite/corruption, revert change, or unknown version)
      const projection = await readTranscript(store, session, request.signal);
      const items = projection.items;
      if (projection.partial) return { outcome: 'read_failed' as const, diagnostics };
      if (previous.v === 2) {
        return { outcome: 'source_replaced' as const };
      }
      if (previous.count > items.length || fingerprint(items.slice(0, previous.count)) !== previous.hash) {
        return { outcome: 'source_replaced' as const };
      }
      if (previous.count === items.length) return { outcome: 'already_current' as const };
      const boundary = fingerprint([sourceKey, session.id]);
      const initialEnd = Math.min(items.length, previous.count + request.maxItems);
      const located: LocatedItem[] = items.map((item, idx) => ({
        item, messageId: '', indexInMsg: idx, msgItems: items, lastPartName: null,
      }));
      const sample = encode({ v: 1, source: previous.source, session: session.id, count: initialEnd, hash: '0'.repeat(43) });
      const overhead = Buffer.byteLength(JSON.stringify(ok({
        outcome: 'advanced' as const, items: [], nextCursor: sample, boundary, hasMore: true,
      })));
      let { end } = fitLocatedRange(located, previous.count, initialEnd, 'newer', overhead, request.maxSerializedBytes);
      const buildV1 = () => ({
        outcome: 'advanced' as const,
        items: items.slice(previous.count, end),
        nextCursor: encode({ v: 1, source: previous.source, session: session.id, count: end, hash: fingerprint(items.slice(0, end)) }),
        boundary,
        hasMore: end < items.length,
      });
      let built = buildV1();
      while (!fits(built, request.maxSerializedBytes)) {
        if (end - previous.count <= 1) throw new KiloStoreError('agent_error');
        end--;
        built = buildV1();
      }
      return built;
    }),
  };
}
export const kiloExternalSessionsContribution: AgentExternalSessionsContribution = createKiloExternalSessionsContribution();
