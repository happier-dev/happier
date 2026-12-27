import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createExternalSessionFileObservation, fitAgentExternalSessionsTranscriptPage, getAgentExternalSessionsInvocationFailure, isAgentExternalSessionsResultWithinByteBudget } from '@happier-dev/plugin-sdk/sessions/external';
import type { AgentExternalSessionsContribution, AgentExternalSessionsInvocation, AgentExternalSessionsResult,
  AgentExternalSessionsTranscriptPage } from '@happier-dev/plugin-sdk/sessions/external';

import { listFxCandidates } from './candidates.js';
import { FX_JOURNAL_INDEX, FX_LEGACY_METADATA } from './layout.js';
import { FX_IO_CONCURRENCY, fxFailureCode, fxFile, fxSidecarDirectories, fxSidecarFiles, resolveFxTranscriptLocation, FxSourceError,
  isFxRecord as isRecord, isMissingFxLog, listFxSessionIds, readFxJournalIndex, readFxMetadata, resolveFxSessionStore, statFxLog, type FxSessionMetadata } from './source.js';
import { fxPrefix, readFxTranscript, readFxTranscriptIncremental } from './transcript.js';

type Cursor = Readonly<{
  v: 1; root: string; id: string; identity: string; count: number; position: number; prefix: string;
  eventsSize?: number; eventsMtimeNs?: string; eventsCtimeNs?: string;
  throughSeq?: number; checkpointCoverage?: number; lastTurnEndOffset?: number;
  tailWitness?: string; sidecarWitness?: string; partial?: boolean;
}>;
const encode = (cursor: Cursor) => Buffer.from(JSON.stringify(cursor)).toString('base64url');
function decode(raw: string): Cursor {
  let value: unknown;
  try { value = JSON.parse(Buffer.from(raw, 'base64url').toString()); } catch { throw new FxSourceError('invalid_request'); }
  if (!isRecord(value) || value.v !== 1 || typeof value.root !== 'string' || typeof value.id !== 'string'
    || typeof value.identity !== 'string' || typeof value.prefix !== 'string'
    || typeof value.count !== 'number' || !Number.isSafeInteger(value.count) || value.count < 0
    || typeof value.position !== 'number' || !Number.isSafeInteger(value.position) || value.position < 0 || value.position > value.count) {
    throw new FxSourceError('invalid_request');
  }
  const optionalValid = (value.eventsSize === undefined || (typeof value.eventsSize === 'number' && Number.isSafeInteger(value.eventsSize) && value.eventsSize >= 0))
    && (value.eventsMtimeNs === undefined || typeof value.eventsMtimeNs === 'string')
    && (value.eventsCtimeNs === undefined || typeof value.eventsCtimeNs === 'string')
    && (value.throughSeq === undefined || (typeof value.throughSeq === 'number' && Number.isSafeInteger(value.throughSeq) && value.throughSeq >= 0))
    && (value.checkpointCoverage === undefined || (typeof value.checkpointCoverage === 'number' && Number.isSafeInteger(value.checkpointCoverage) && value.checkpointCoverage >= 0))
    && (value.lastTurnEndOffset === undefined || (typeof value.lastTurnEndOffset === 'number' && Number.isSafeInteger(value.lastTurnEndOffset) && value.lastTurnEndOffset >= 0))
    && (value.tailWitness === undefined || typeof value.tailWitness === 'string')
    && (value.sidecarWitness === undefined || typeof value.sidecarWitness === 'string')
    && (value.partial === undefined || typeof value.partial === 'boolean');
  if (!optionalValid) throw new FxSourceError('invalid_request');
  return {
    v: 1, root: value.root, id: value.id, identity: value.identity,
    count: value.count, position: value.position, prefix: value.prefix,
    ...(typeof value.eventsSize === 'number' ? { eventsSize: value.eventsSize } : {}),
    ...(typeof value.eventsMtimeNs === 'string' ? { eventsMtimeNs: value.eventsMtimeNs } : {}),
    ...(typeof value.eventsCtimeNs === 'string' ? { eventsCtimeNs: value.eventsCtimeNs } : {}),
    ...(typeof value.throughSeq === 'number' ? { throughSeq: value.throughSeq } : {}),
    ...(typeof value.checkpointCoverage === 'number' ? { checkpointCoverage: value.checkpointCoverage } : {}),
    ...(typeof value.lastTurnEndOffset === 'number' ? { lastTurnEndOffset: value.lastTurnEndOffset } : {}),
    ...(typeof value.tailWitness === 'string' ? { tailWitness: value.tailWitness } : {}),
    ...(typeof value.sidecarWitness === 'string' ? { sidecarWitness: value.sidecarWitness } : {}),
    ...(typeof value.partial === 'boolean' ? { partial: value.partial } : {}),
  };
}

async function guarded<T>(request: AgentExternalSessionsInvocation, operation: () => Promise<T>): Promise<AgentExternalSessionsResult<T>> {
  const stopped = getAgentExternalSessionsInvocationFailure(request);
  if (stopped) return stopped;
  try {
    const result = { ok: true as const, value: await operation() };
    const stopped = getAgentExternalSessionsInvocationFailure(request);
    if (stopped) return stopped;
    return isAgentExternalSessionsResultWithinByteBudget(result, request.maxSerializedBytes) ? result
      : { ok: false, code: 'agent_error', message: 'FX native history exceeds the caller result budget.' };
  } catch (error) {
    const stopped = getAgentExternalSessionsInvocationFailure(request);
    return stopped ?? { ok: false, code: fxFailureCode(error), message: 'FX native history is unavailable or unsupported.' };
  }
}

export function createFxExternalSessionsContribution(env: () => NodeJS.ProcessEnv = () => process.env): AgentExternalSessionsContribution {
  const identity = (request: Parameters<AgentExternalSessionsContribution['resolveLinkIdentity']>[0], includeResolvedRoot: boolean) => guarded(request, async () => {
    const { root, transcriptPath } = resolveFxTranscriptLocation(request.source, env(), request.recordedNativeSource);
    const store = await resolveFxSessionStore(root, request.remoteSessionId, undefined, transcriptPath);
    await readFxMetadata(store, request.remoteSessionId, request.signal);
    return { source: includeResolvedRoot ? { ...request.source, storageRoot: root } : request.source,
      remoteSessionId: request.remoteSessionId, linkData: {} };
  });
  return {
    resolveSource: request => guarded(request, async () => {
      const { root, transcriptPath } = resolveFxTranscriptLocation(request.source, env(), request.recordedNativeSource);
      const source = request.source;
      if (transcriptPath !== undefined || request.includeAccountingSource === false) return { source };
      const canonicalRoot = await realpath(root).catch((error: unknown) => {
        if (isRecord(error) && error.code === 'ENOENT') throw new FxSourceError('source_unreachable');
        throw error;
      });
      const files = new Set<string>();
      const directories = new Set<string>([root, canonicalRoot]);
      const { ids, journalRoot } = await listFxSessionIds(canonicalRoot, request.signal);
      if (journalRoot) {
        directories.add(journalRoot);
        files.add(join(journalRoot, FX_JOURNAL_INDEX));
      }
      const observed = await mapWithConcurrency(ids, FX_IO_CONCURRENCY, async id => {
        request.signal.throwIfAborted();
        const store = await resolveFxSessionStore(root, id, canonicalRoot);
        const eventsPath = join(store.dir, store.transcript);
        const [eventsInfo, sidecars] = await Promise.all([
          lstat(eventsPath).catch((error: unknown) => {
            if (isRecord(error) && error.code === 'ENOENT') return null;
            throw error;
          }),
          Promise.all(fxSidecarDirectories(store).map(kind => fxSidecarFiles(store.dir, kind))),
        ]);
        request.signal.throwIfAborted();
        return { store, eventsPath: eventsInfo?.isFile() && !eventsInfo.isSymbolicLink() ? eventsPath : null, sidecars };
      });
      for (const entry of observed) {
        directories.add(entry.store.dir);
        if (entry.store.kind === 'legacy') files.add(join(entry.store.dir, FX_LEGACY_METADATA));
        if (entry.eventsPath) files.add(entry.eventsPath);
        for (const sidecar of entry.sidecars) {
          directories.add(sidecar.directory);
          for (const path of sidecar.files) files.add(path);
        }
      }
      return { source, accountingSource: { rootPath: root,
        resourceKey: `fx:transcripts:${createHash('sha256').update(root).digest('base64url')}`,
        changeObservation: 'watch_file_changes' as const,
        watchFileChanges: { files: [...files], topologyDirectories: [...directories] } } };
    }),
    listCandidates: request => guarded(request, async () => {
      if (!Number.isSafeInteger(request.maxItems) || request.maxItems < 1) throw new FxSourceError('invalid_request');
      return listFxCandidates(resolveFxTranscriptLocation(request.source, env()).root, request);
    }),
    localHistory: {
      storage: 'files',
      describeLogs: request => guarded(request, async () => {
        const { root } = resolveFxTranscriptLocation(request.source, env(), request.recordedNativeSource);
        const logs = await mapWithConcurrency(request.candidates, FX_IO_CONCURRENCY, async ({ remoteSessionId }) => {
          const log = await statFxLog(root, remoteSessionId);
          return { remoteSessionId, exists: log !== null, paths: log ? [log.path] : null,
            sizeBytes: log?.info.size ?? null, subagentTranscripts: null,
            mtimeMs: log ? Math.max(0, Math.trunc(log.info.mtimeMs)) : null };
        }, { signal: request.signal });
        return { logs };
      }),
    },
    hydrateCandidates: request => guarded(request, async () => {
      if (!request.candidates.some(candidate => candidate.logFacts)) return { candidates: request.candidates };
      const { root } = resolveFxTranscriptLocation(request.source, env(), request.recordedNativeSource);
      let journalIndex: Promise<Map<string, FxSessionMetadata>> | undefined;
      const candidates = await mapWithConcurrency(request.candidates, FX_IO_CONCURRENCY, async candidate => {
        if (!candidate.logFacts) return candidate;
        try {
          const store = await resolveFxSessionStore(root, candidate.remoteSessionId);
          const index = store.kind === 'journal' ? await (journalIndex ??= readFxJournalIndex(dirname(store.dir), request.signal)) : undefined;
          const metadata = await readFxMetadata(store, candidate.remoteSessionId, request.signal, index?.get(candidate.remoteSessionId));
          return { ...candidate, ...(metadata.title === undefined ? {} : { title: metadata.title }), cwd: metadata.cwd };
        } catch (error) {
          if (isMissingFxLog(error) || (error instanceof FxSourceError && error.code === 'unsupported')) return candidate;
          throw error;
        }
      }, { signal: request.signal });
      return { candidates };
    }),
    resolveLinkIdentity: request => identity(request, false),
    resolveLinkedIdentity: request => identity(request, true),
    pageTranscript: request => guarded(request, async () => {
      if (!Number.isSafeInteger(request.maxItems) || request.maxItems < 1) throw new FxSourceError('invalid_request');
      const { root, transcriptPath } = resolveFxTranscriptLocation(request.source, env(), request.recordedNativeSource);
      const projection = await readFxTranscript(root, request.remoteSessionId, request.signal, { transcriptPath });
      const prior = request.cursor ? decode(request.cursor) : null;
      if (prior && (prior.root !== root || prior.id !== request.remoteSessionId || prior.identity !== projection.identity
        || prior.count > projection.items.length || prior.prefix !== fxPrefix(projection.items, prior.count, projection.sidecarWitness))) throw new FxSourceError('source_invalid');
      const count = prior?.count ?? projection.items.length;
      const bound = prior?.position ?? (request.direction === 'older' ? count : 0);
      const prefix = prior ? prior.prefix : fxPrefix(projection.items, count, projection.sidecarWitness);
      const base: Cursor = {
        v: 1, root, id: request.remoteSessionId, identity: projection.identity,
        count, position: count, prefix,
        ...(count === projection.items.length ? {
          eventsSize: projection.eventsSize,
          eventsMtimeNs: projection.eventsMtimeNs,
          eventsCtimeNs: projection.eventsCtimeNs,
          throughSeq: projection.throughSeq,
          checkpointCoverage: projection.checkpointCoverage,
          lastTurnEndOffset: projection.lastTurnEndOffset,
          tailWitness: projection.tailWitness,
          sidecarWitness: projection.sidecarWitness,
          partial: projection.partial,
        } : {}),
      };
      const diagnostics = projection.diagnostics ? { diagnostics: projection.diagnostics } : {};
      const tailCursor = encode(base);
      const maxNextCursorLen = Buffer.byteLength(encode({ ...base, position: count }));
      const envelopeBytes = Buffer.byteLength(JSON.stringify({ ok: true as const, value: { items: [],
        nextCursor: 'A'.repeat(maxNextCursorLen), tailCursor, hasMore: true, truncated: true, ...diagnostics } }));
      const items: AgentExternalSessionsTranscriptPage['items'][number][] = [];
      let itemsBytes = 0;
      let position = bound;
      let truncated = projection.partial;
      const older = request.direction === 'older';
      while (items.length < request.maxItems && (older ? position > 0 : position < count)) {
        const index = older ? position - 1 : position;
        const row = await projection.hydrateRow(projection.items[index]!);
        truncated ||= row.partial === true;
        const nextPosition = position + (older ? -1 : 1);
        let candidateItem: AgentExternalSessionsTranscriptPage['items'][number] = row.item;
        let itemBytes = Buffer.byteLength(JSON.stringify(candidateItem));
        const commaBytes = items.length > 0 ? 1 : 0;
        let fits = envelopeBytes + itemsBytes + commaBytes + itemBytes <= request.maxSerializedBytes;
        if (!fits) {
          // Exact check when near/over budget, plus imageUnavailableItem fallback for first item.
          const trialItems = older ? [candidateItem, ...[...items].reverse()] : [...items, candidateItem];
          const trial = (list: typeof trialItems, trunc: boolean) => ({ ok: true as const, value: { items: list,
            nextCursor: encode({ ...base, position: nextPosition }), tailCursor, hasMore: true, truncated: trunc, ...diagnostics } });
          fits = isAgentExternalSessionsResultWithinByteBudget(trial(trialItems, truncated), request.maxSerializedBytes);
          if (!fits && !items.length && row.imageUnavailableItem) {
            candidateItem = row.imageUnavailableItem;
            truncated = true;
            itemBytes = Buffer.byteLength(JSON.stringify(candidateItem));
            fits = isAgentExternalSessionsResultWithinByteBudget(trial([candidateItem], true), request.maxSerializedBytes);
          }
        }
        if (!fits) {
          if (!items.length) throw new FxSourceError('agent_error');
          break;
        }
        items.push(candidateItem);
        itemsBytes += commaBytes + itemBytes;
        position = nextPosition;
      }
      if (older) items.reverse();
      const page = await fitAgentExternalSessionsTranscriptPage({
        start: 0, end: items.length, direction: request.direction, maxSerializedBytes: request.maxSerializedBytes,
        build: (start, end) => {
          const nextPosition = older ? position + start : position - (items.length - end);
          const hasMore = older ? nextPosition > 0 : nextPosition < count;
          return {
            items: items.slice(start, end),
            nextCursor: hasMore ? encode({ ...base, position: nextPosition }) : null,
            tailCursor, hasMore, truncated, ...diagnostics,
          };
        },
      });
      if (!page) throw new FxSourceError('agent_error');
      return page;
    }),
    readAfterTranscript: request => guarded(request, async () => {
      const { root, transcriptPath } = resolveFxTranscriptLocation(request.source, env(), request.recordedNativeSource);
      const prior = decode(request.cursor);
      if (prior.root !== root || prior.id !== request.remoteSessionId) throw new FxSourceError('invalid_request');

      if (prior.eventsSize !== undefined && prior.eventsMtimeNs !== undefined && prior.eventsCtimeNs !== undefined
        && prior.throughSeq !== undefined && prior.checkpointCoverage !== undefined && prior.lastTurnEndOffset !== undefined
        && prior.tailWitness !== undefined && prior.sidecarWitness !== undefined && prior.position === prior.count) {
        let incremental: Awaited<ReturnType<typeof readFxTranscriptIncremental>>;
        try {
          incremental = await readFxTranscriptIncremental(root, request.remoteSessionId, request.signal, {
            identity: prior.identity,
            eventsSize: prior.eventsSize,
            eventsMtimeNs: prior.eventsMtimeNs,
            eventsCtimeNs: prior.eventsCtimeNs,
            throughSeq: prior.throughSeq,
            checkpointCoverage: prior.checkpointCoverage,
            lastTurnEndOffset: prior.lastTurnEndOffset,
            tailWitness: prior.tailWitness,
            sidecarWitness: prior.sidecarWitness,
            partial: prior.partial === true,
          }, transcriptPath);
        } catch (error) {
          if (fxFailureCode(error) === 'candidate_not_found') return { outcome: 'source_unavailable' as const };
          throw error;
        }
        if (incremental.kind === 'already_current') return { outcome: 'already_current' as const };
        if (incremental.kind === 'source_replaced') return { outcome: 'source_replaced' as const };
        if (incremental.kind === 'gap_or_cursor_expired') return { outcome: 'gap_or_cursor_expired' as const };
        if (incremental.kind === 'read_failed') {
          return incremental.diagnostics?.length
            ? { outcome: 'read_failed' as const, diagnostics: incremental.diagnostics }
            : { outcome: 'read_failed' as const };
        }
        if (incremental.kind === 'advanced_rows' && incremental.items.length <= request.maxItems) {
          const nextCount = prior.count + incremental.items.length;
          const nextCursorObj: Cursor = {
            v: 1, root, id: request.remoteSessionId, identity: incremental.identity,
            count: nextCount, position: nextCount, prefix: '',
            eventsSize: incremental.eventsSize,
            eventsMtimeNs: incremental.eventsMtimeNs,
            eventsCtimeNs: incremental.eventsCtimeNs,
            throughSeq: incremental.throughSeq,
            checkpointCoverage: incremental.checkpointCoverage,
            lastTurnEndOffset: incremental.lastTurnEndOffset,
            tailWitness: incremental.tailWitness,
            sidecarWitness: incremental.sidecarWitness,
            partial: false,
          };
          const nextCursor = encode(nextCursorObj);
          const envelopeBytes = Buffer.byteLength(JSON.stringify({ ok: true as const, value: { outcome: 'advanced', items: [],
            nextCursor, boundary: incremental.identity, hasMore: false } }));
          const items: AgentExternalSessionsTranscriptPage['items'][number][] = [];
          let itemsBytes = 0;
          let allFit = true;
          for (const rawRow of incremental.items) {
            const row = await incremental.hydrateRow(rawRow);
            if (row.partial) return { outcome: 'read_failed' as const };
            const itemBytes = Buffer.byteLength(JSON.stringify(row.item));
            const commaBytes = items.length > 0 ? 1 : 0;
            if (envelopeBytes + itemsBytes + commaBytes + itemBytes > request.maxSerializedBytes) {
              if (!items.length && row.imageUnavailableItem) return { outcome: 'read_failed' as const };
              if (!items.length) throw new FxSourceError('agent_error');
              allFit = false;
              break;
            }
            items.push(row.item);
            itemsBytes += commaBytes + itemBytes;
          }
          if (allFit) {
            const result = { outcome: 'advanced' as const, items, nextCursor, boundary: incremental.identity, hasMore: false };
            if (isAgentExternalSessionsResultWithinByteBudget({ ok: true as const, value: result }, request.maxSerializedBytes)) {
              return result;
            }
            if (items.length === 1) throw new FxSourceError('agent_error');
          }
        }
      }

      let projection: Awaited<ReturnType<typeof readFxTranscript>>;
      try { projection = await readFxTranscript(root, request.remoteSessionId, request.signal, { transcriptPath }); }
      catch (error) {
        if (fxFailureCode(error) === 'candidate_not_found') return { outcome: 'source_unavailable' as const };
        throw error;
      }
      if (prior.identity !== projection.identity) return { outcome: 'source_replaced' as const };
      if (prior.count > projection.items.length
        || (prior.prefix !== '' && prior.prefix !== fxPrefix(projection.items, prior.count, projection.sidecarWitness))) {
        return { outcome: 'gap_or_cursor_expired' as const };
      }
      const diagnostics = projection.diagnostics;
      if (diagnostics?.length) return { outcome: 'read_failed' as const, diagnostics };
      if (projection.partial) return { outcome: 'read_failed' as const };
      if (prior.count === projection.items.length) return { outcome: 'already_current' as const };

      const sampleCursorLen = Buffer.byteLength(encode({
        v: 1, root, id: request.remoteSessionId, identity: projection.identity,
        count: projection.items.length, position: projection.items.length, prefix: 'A'.repeat(43),
        eventsSize: projection.eventsSize, eventsMtimeNs: projection.eventsMtimeNs, eventsCtimeNs: projection.eventsCtimeNs,
        throughSeq: projection.throughSeq, checkpointCoverage: projection.checkpointCoverage,
        lastTurnEndOffset: projection.lastTurnEndOffset, tailWitness: projection.tailWitness,
        sidecarWitness: projection.sidecarWitness, partial: false,
      }));
      const envelopeBytes = Buffer.byteLength(JSON.stringify({ ok: true as const, value: { outcome: 'advanced', items: [],
        nextCursor: 'A'.repeat(sampleCursorLen), boundary: projection.identity, hasMore: true } }));

      let count = prior.count;
      const items: AgentExternalSessionsTranscriptPage['items'][number][] = [];
      let itemsBytes = 0;
      while (count < projection.items.length && items.length < request.maxItems) {
        const row = await projection.hydrateRow(projection.items[count]!);
        if (row.partial) return { outcome: 'read_failed' as const };
        const itemBytes = Buffer.byteLength(JSON.stringify(row.item));
        const commaBytes = items.length > 0 ? 1 : 0;
        if (envelopeBytes + itemsBytes + commaBytes + itemBytes > request.maxSerializedBytes) {
          if (!items.length && row.imageUnavailableItem) return { outcome: 'read_failed' as const };
          if (!items.length) throw new FxSourceError('agent_error');
          break;
        }
        items.push(row.item);
        itemsBytes += commaBytes + itemBytes;
        count++;
      }
      const makeNextCursor = (c: number) => encode({
        v: 1, root, id: request.remoteSessionId, identity: projection.identity,
        count: c, position: c, prefix: fxPrefix(projection.items, c, projection.sidecarWitness),
        ...(c === projection.items.length ? {
          eventsSize: projection.eventsSize,
          eventsMtimeNs: projection.eventsMtimeNs,
          eventsCtimeNs: projection.eventsCtimeNs,
          throughSeq: projection.throughSeq,
          checkpointCoverage: projection.checkpointCoverage,
          lastTurnEndOffset: projection.lastTurnEndOffset,
          tailWitness: projection.tailWitness,
          sidecarWitness: projection.sidecarWitness,
          partial: false,
        } : {}),
      });
      const page = await fitAgentExternalSessionsTranscriptPage({
        start: 0, end: items.length, direction: 'newer', maxSerializedBytes: request.maxSerializedBytes,
        build: (start, end) => {
          const nextCount = count - (items.length - end);
          return {
            outcome: 'advanced' as const,
            items: items.slice(start, end),
            nextCursor: makeNextCursor(nextCount),
            boundary: projection.identity,
            hasMore: nextCount < projection.items.length,
          };
        },
      });
      if (!page) throw new FxSourceError('agent_error');
      return page;
    }),
  };
}

export const fxExternalSessionsContribution: AgentExternalSessionsContribution = createFxExternalSessionsContribution();

export const fxExternalSessionObservation = createExternalSessionFileObservation({
  resourceIdentity: ({ source, remoteSessionId }) => [String(source.storageRoot), remoteSessionId],
  async resolveFiles({ source, remoteSessionId }, signal) {
    const { root, transcriptPath } = resolveFxTranscriptLocation(source, process.env, true);
    const store = await resolveFxSessionStore(root, remoteSessionId, undefined, transcriptPath);
    signal.throwIfAborted();
    return {
      files: [await fxFile(store.dir, store.transcript)],
      topologyDirectories: fxSidecarDirectories(store).map(kind => join(store.dir, kind)),
      refreshOnDirectoryChanges: true,
    };
  },
});
