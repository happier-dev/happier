import type { BigIntStats } from 'node:fs';
import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { lstat, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createExternalSessionFileObservation, fitAgentExternalSessionsTranscriptPage, getAgentExternalSessionsInvocationFailure, isAgentExternalSessionsResultWithinByteBudget } from '@happier-dev/plugin-sdk/sessions/external';
import type { AgentExternalSessionsContribution, AgentExternalSessionsInvocation, AgentExternalSessionsResult, AgentExternalSessionsTranscriptPage } from '@happier-dev/plugin-sdk/sessions/external';
import { computeFileAppendWitness, verifyFileAppendWitness } from '@happier-dev/plugin-sdk/sessions/file-stores';
import {
  findGrokHostSession, grokHostWatchFiles, isMissingGrokStore, listGrokHostSessions, pageGrokHostTranscript,
  readAfterGrokHostTranscript, readGrokHostCursor, readGrokHostSummary, resolveGrokHostDatabase, statGrokHostLog,
} from './agentHostStore.js';
import { listGrokCandidates } from './candidates.js';
import {
  decode, discoverGrokAccountingSource, encode, fingerprint, findGrokSession,
  grokFailureCode, GrokSourceError, readGrokSummary, resolveGrokTranscriptLocation,
  resolveGrokSessionByRelDir, resolvePhysicalGrokRoot, GROK_IO_CONCURRENCY, statGrokLegacyLog,
} from './source.js';
import {
  grokFileIdentity, grokFileSnapshot, grokPrefix,
  openGrokHistoryFile, readGrokBackwardPage, readGrokForwardPage, readGrokTranscript,
} from './transcript.js';

type CursorV1 = Readonly<{ v: 1; root: string; id: string; identity: string; count: number; position: number; prefix: string }>;
type CursorV2 = Readonly<{
  v: 2;
  root: string;
  id: string;
  sessionRelDir: string;
  identity: string;
  size: number;
  mtimeNs: string;
  ctimeNs: string;
  byteOffset: number;
  tailOffset: number;
  witnessEnd: number;
  witnessOffset: number;
  lastRecordWitness: string;
  headWitness: string;
  partial: boolean;
  atEnd: boolean;
}>;
type Cursor = CursorV1 | CursorV2 | ReturnType<typeof readGrokHostCursor>;

function readCursor(raw: string): Cursor {
  const value = decode(raw);
  if (value.v === 3) return readGrokHostCursor(value);
  if (value.v === 1) {
    if (typeof value.root !== 'string' || typeof value.id !== 'string' || typeof value.identity !== 'string'
      || typeof value.prefix !== 'string' || typeof value.count !== 'number' || !Number.isSafeInteger(value.count) || value.count < 0
      || typeof value.position !== 'number' || !Number.isSafeInteger(value.position) || value.position < 0 || value.position > value.count) {
      throw new GrokSourceError('source_invalid');
    }
    return { v: 1, root: value.root, id: value.id, identity: value.identity, count: value.count, position: value.position, prefix: value.prefix };
  }
  if (value.v === 2) {
    if (
      typeof value.root !== 'string' || typeof value.id !== 'string' || typeof value.sessionRelDir !== 'string'
      || typeof value.identity !== 'string'
      || typeof value.size !== 'number' || !Number.isSafeInteger(value.size) || value.size < 0
      || typeof value.mtimeNs !== 'string' || typeof value.ctimeNs !== 'string'
      || typeof value.byteOffset !== 'number' || !Number.isSafeInteger(value.byteOffset) || value.byteOffset < 0
      || typeof value.tailOffset !== 'number' || !Number.isSafeInteger(value.tailOffset) || value.tailOffset < 0
      || typeof value.witnessEnd !== 'number' || !Number.isSafeInteger(value.witnessEnd) || value.witnessEnd < 0
      || typeof value.witnessOffset !== 'number' || !Number.isSafeInteger(value.witnessOffset) || value.witnessOffset < 0
      || typeof value.lastRecordWitness !== 'string' || typeof value.headWitness !== 'string'
      || typeof value.partial !== 'boolean' || typeof value.atEnd !== 'boolean'
    ) throw new GrokSourceError('source_invalid');
    return {
      v: 2,
      root: value.root,
      id: value.id,
      sessionRelDir: value.sessionRelDir,
      identity: value.identity,
      size: value.size,
      mtimeNs: value.mtimeNs,
      ctimeNs: value.ctimeNs,
      byteOffset: value.byteOffset,
      tailOffset: value.tailOffset,
      witnessEnd: value.witnessEnd,
      witnessOffset: value.witnessOffset,
      lastRecordWitness: value.lastRecordWitness,
      headWitness: value.headWitness,
      partial: value.partial,
      atEnd: value.atEnd,
    };
  }
  throw new GrokSourceError('source_invalid');
}

async function guarded<T>(request: AgentExternalSessionsInvocation, operation: () => Promise<T>): Promise<AgentExternalSessionsResult<T>> {
  const stopped = getAgentExternalSessionsInvocationFailure(request); if (stopped) return stopped;
  try {
    const result = { ok: true as const, value: await operation() };
    const stopped = getAgentExternalSessionsInvocationFailure(request); if (stopped) return stopped;
    return isAgentExternalSessionsResultWithinByteBudget(result, request.maxSerializedBytes) ? result
      : { ok: false, code: 'agent_error', message: 'Grok native history exceeds the caller result budget.' };
  } catch (error) {
    return getAgentExternalSessionsInvocationFailure(request) ?? { ok: false, code: grokFailureCode(error), message: 'Grok native history is unavailable or unsupported.' };
  }
}
function isMissingGrokLog(error: unknown): boolean {
  return isMissingGrokStore(error) || (error instanceof GrokSourceError && error.code === 'candidate_not_found');
}

async function locateGrokHistory(root: string, hostOnly: boolean, id: string, signal: AbortSignal, relDir: unknown) {
  const host = await findGrokHostSession(root, id, signal);
  if (host) return { kind: 'host' as const, session: host };
  if (hostOnly) throw new GrokSourceError('candidate_not_found');
  const physicalRoot = await resolvePhysicalGrokRoot(root);
  const session = typeof relDir === 'string'
    ? await resolveGrokSessionByRelDir(root, physicalRoot, id, relDir, signal)
    : await findGrokSession(root, id, signal, physicalRoot);
  return { kind: 'legacy' as const, session, physicalRoot };
}

function validateMaxItems(value: number): void { if (!Number.isSafeInteger(value) || value < 1) throw new GrokSourceError('invalid_request'); }

function sampleCursorV2(root: string, id: string, sessionRelDir: string, identity: string, size: number, mtimeNs: string, ctimeNs: string): string {
  const hash = '0'.repeat(43);
  return encode({
    v: 2, root, id, sessionRelDir, identity, size, mtimeNs, ctimeNs,
    byteOffset: size, tailOffset: size, witnessEnd: size, witnessOffset: size,
    lastRecordWitness: hash, headWitness: hash, partial: false, atEnd: true,
  } satisfies CursorV2);
}

export function createGrokExternalSessionsContribution(env: () => NodeJS.ProcessEnv = () => process.env): AgentExternalSessionsContribution {
  const resolveIdentity = (includeHome: boolean): AgentExternalSessionsContribution['resolveLinkIdentity'] => request => guarded(request, async () => {
    const { root, hostOnly } = resolveGrokTranscriptLocation(request.source, env(), request.recordedNativeSource);
    const host = await findGrokHostSession(root, request.remoteSessionId, request.signal);
    if (host) {
      await readGrokHostSummary(host);
      if (hostOnly) await resolveGrokHostDatabase(host);
    } else {
      if (hostOnly) throw new GrokSourceError('candidate_not_found');
      const physicalRoot = await resolvePhysicalGrokRoot(root);
      const session = await findGrokSession(root, request.remoteSessionId, request.signal, physicalRoot);
      await readGrokSummary(root, session, physicalRoot);
    }
    const source = includeHome && !hostOnly ? { ...request.source, homeDir: dirname(root) } : request.source;
    return { source, remoteSessionId: request.remoteSessionId, linkData: {} };
  });
  return {
    resolveSource: request => guarded(request, async () => {
      const { root, hostOnly } = resolveGrokTranscriptLocation(request.source, env(), request.recordedNativeSource);
      const source = request.source;
      if (hostOnly || request.includeAccountingSource === false) return { source };
      const host = await listGrokHostSessions(root, request.signal);
      const legacy = await discoverGrokAccountingSource(root, request.signal).catch((error: unknown) => {
        if (host && error instanceof GrokSourceError && error.code === 'source_unreachable') return null;
        throw error;
      });
      return { source, accountingSource: { rootPath: host ? dirname(root) : root, resourceKey: `grok:transcripts:${fingerprint(root)}`,
        changeObservation: 'watch_file_changes' as const,
        watchFileChanges: {
          files: [...(legacy?.files ?? []), ...(host?.sessions.flatMap(grokHostWatchFiles) ?? [])],
          topologyDirectories: [...(legacy?.topologyDirectories ?? []), ...(host ? [host.root, ...host.sessions.map(session => session.dir)] : [])],
        },
      } };
    }),
    listCandidates: request => guarded(request, async () => { validateMaxItems(request.maxItems); return listGrokCandidates(resolveGrokTranscriptLocation(request.source, env()).root, request); }),
    localHistory: {
      storage: 'files',
      describeLogs: request => guarded(request, async () => {
        const { root, hostOnly } = resolveGrokTranscriptLocation(request.source, env(), request.recordedNativeSource);
        const logs = await mapWithConcurrency(request.candidates, GROK_IO_CONCURRENCY, async ({ remoteSessionId, linkData }) => {
          try {
            const located = await locateGrokHistory(root, hostOnly, remoteSessionId, request.signal, linkData?.grokSessionRelDir);
            const facts: { primaryPath: string; sizeBytes: number; mtimeMs: number; segments?: readonly { path: string }[] } =
              located.kind === 'host' ? await statGrokHostLog(located.session)
                : await statGrokLegacyLog(root, located.session, located.physicalRoot);
            return { remoteSessionId, exists: true, paths: facts.segments?.map(segment => segment.path) ?? [facts.primaryPath],
              sizeBytes: facts.sizeBytes, subagentTranscripts: null, mtimeMs: facts.mtimeMs };
          } catch (error) {
            if (!isMissingGrokLog(error)) throw error;
            return { remoteSessionId, exists: false, paths: null, sizeBytes: null, subagentTranscripts: null, mtimeMs: null };
          }
        }, { signal: request.signal });
        return { logs };
      }),
    },
    hydrateCandidates: request => guarded(request, async () => {
      if (!request.candidates.some(candidate => candidate.logFacts)) return { candidates: request.candidates };
      const { root, hostOnly } = resolveGrokTranscriptLocation(request.source, env(), request.recordedNativeSource);
      const candidates = await mapWithConcurrency(request.candidates, GROK_IO_CONCURRENCY, async candidate => {
        if (!candidate.logFacts) return candidate;
        try {
          const located = await locateGrokHistory(root, hostOnly, candidate.remoteSessionId, request.signal, candidate.linkData?.grokSessionRelDir);
          const summary = located.kind === 'host' ? await readGrokHostSummary(located.session)
            : await readGrokSummary(root, located.session, located.physicalRoot);
          return { ...candidate, ...(summary.title ? { title: summary.title } : {}), cwd: summary.cwd };
        } catch (error) {
          if (isMissingGrokLog(error) || (error instanceof GrokSourceError && (error.code === 'unsupported' || error.code === 'format_unsupported'))) return candidate;
          throw error;
        }
      }, { signal: request.signal });
      return { candidates };
    }),
    resolveLinkIdentity: resolveIdentity(false),
    resolveLinkedIdentity: resolveIdentity(true),
    pageTranscript: request => guarded(request, async () => {
      validateMaxItems(request.maxItems);
      const { root, hostOnly } = resolveGrokTranscriptLocation(request.source, env(), request.recordedNativeSource);
      const prior = request.cursor ? readCursor(request.cursor) : null;
      if (prior && (prior.root !== root || prior.id !== request.remoteSessionId || (hostOnly && prior.v !== 3))) {
        throw new GrokSourceError('source_invalid');
      }
      if (!prior || prior.v === 3) {
        const host = await findGrokHostSession(root, request.remoteSessionId, request.signal);
        if (host) return pageGrokHostTranscript(root, host, request, prior);
        if (prior || hostOnly) throw new GrokSourceError('candidate_not_found');
      }
      const physicalRoot = await resolvePhysicalGrokRoot(root);
      const session = prior?.v === 2
        ? await resolveGrokSessionByRelDir(root, physicalRoot, request.remoteSessionId, prior.sessionRelDir, request.signal)
        : await findGrokSession(root, request.remoteSessionId, request.signal, physicalRoot);

      // Legacy v1 cursor fallback
      if (prior?.v === 1) {
        const projection = await readGrokTranscript(root, session, request.signal, physicalRoot);
        if (prior.identity !== projection.identity || prior.count > projection.rows.length
          || prior.prefix !== grokPrefix(projection.rows, prior.count)) throw new GrokSourceError('source_invalid');
        const count = prior.count;
        const base: CursorV1 = { v: 1, root, id: request.remoteSessionId, identity: projection.identity, count, position: count, prefix: grokPrefix(projection.rows, count) };
        const diagnostics = projection.diagnostics ? { diagnostics: projection.diagnostics } : {};
        const sample = encode({ ...base, position: prior.position });
        const overhead = Buffer.byteLength(JSON.stringify({
          ok: true,
          value: { items: [], nextCursor: sample, tailCursor: sample, hasMore: true, truncated: projection.partial, ...diagnostics },
        }));
        const older = request.direction === 'older';
        const page = await fitAgentExternalSessionsTranscriptPage({
          start: older ? Math.max(0, prior.position - request.maxItems) : prior.position,
          end: older ? prior.position : Math.min(count, prior.position + request.maxItems),
          direction: request.direction, maxSerializedBytes: request.maxSerializedBytes,
          sizeHint: { emptyEnvelopeBytes: overhead, itemAt: index => projection.rows[index]!.item },
          build: (start, end) => {
            const newPos = older ? start : end;
            const hasMore = older ? newPos > 0 : newPos < count;
            return {
              items: projection.rows.slice(start, end).map(r => r.item),
              nextCursor: hasMore ? encode({ ...base, position: newPos }) : null,
              tailCursor: encode(base), hasMore, truncated: projection.partial, ...diagnostics,
            };
          },
        });
        if (!page) throw new GrokSourceError('agent_error');
        return page;
      }

      const { path: historyPath, info: before } = await openGrokHistoryFile(root, session, physicalRoot);
      await readGrokSummary(root, session, physicalRoot);
      const fileSize = Number(before.size);
      const fileIdentity = grokFileIdentity(before);
      const mtimeNs = before.mtimeNs.toString();
      const ctimeNs = before.ctimeNs.toString();

      if (prior?.v === 2) {
        if (prior.identity !== fileIdentity || prior.witnessEnd > fileSize) throw new GrokSourceError('source_invalid');
        const valid = await verifyFileAppendWitness(historyPath, prior.witnessEnd, prior, request.signal);
        if (!valid) throw new GrokSourceError('source_invalid');
      }

      const backward = request.direction === 'older'
        ? await readGrokBackwardPage({
            filePath: historyPath,
            endOffsetBytes: prior ? prior.byteOffset : fileSize,
            maxItems: request.maxItems,
            maxSerializedBytes: request.maxSerializedBytes,
            signal: request.signal,
          })
        : null;
      const forward = request.direction === 'newer'
        ? await readGrokForwardPage({
            filePath: historyPath,
            startOffsetBytes: prior ? prior.byteOffset : 0,
            fileSize,
            maxItems: request.maxItems,
            maxSerializedBytes: request.maxSerializedBytes,
            signal: request.signal,
          })
        : null;
      const page = backward ?? forward!;

      if (grokFileSnapshot(before) !== grokFileSnapshot(await stat(historyPath, { bigint: true }))) {
        throw new GrokSourceError('source_invalid');
      }

      const diagnostics = page.diagnostics ? { diagnostics: page.diagnostics } : {};
      const sample = sampleCursorV2(root, session.id, session.relDir, fileIdentity, fileSize, mtimeNs, ctimeNs);
      const overhead = Buffer.byteLength(JSON.stringify({
        ok: true,
        value: { items: [], nextCursor: sample, tailCursor: sample, hasMore: true, truncated: page.partial, ...diagnostics },
      }));

      const encodeCursorAt = async (byteOffset: number, tailOffset: number, witnessEnd: number, atEnd: boolean): Promise<string> => {
        const witness = await computeFileAppendWitness(historyPath, witnessEnd, request.signal);
        return encode({
          v: 2,
          root,
          id: session.id,
          sessionRelDir: session.relDir,
          identity: fileIdentity,
          size: fileSize,
          mtimeNs,
          ctimeNs,
          byteOffset,
          tailOffset,
          witnessEnd,
          witnessOffset: witness.witnessOffset,
          lastRecordWitness: witness.lastRecordWitness,
          headWitness: witness.headWitness,
          partial: page.partial,
          atEnd,
        } satisfies CursorV2);
      };

      const buildPage = async (start: number, end: number): Promise<AgentExternalSessionsTranscriptPage> => {
        const chosen = page.rows.slice(start, end);
        const hasMore = backward !== null
          ? (!backward.reachedStart || chosen.length < page.rows.length)
          : (!(forward?.reachedEnd ?? true) || chosen.length < page.rows.length);

        let nextCursor: string | null = null;
        if (hasMore && chosen.length > 0) {
          if (request.direction === 'older') {
            const nextByte = chosen[0]!.startOffsetBytes;
            nextCursor = await encodeCursorAt(nextByte, fileSize, nextByte, false);
          } else {
            const nextByte = Math.min(fileSize, chosen[chosen.length - 1]!.endOffsetBytes + 1);
            nextCursor = await encodeCursorAt(nextByte, fileSize, nextByte, false);
          }
        }

        // The newest page ends where the file ends, however few of its items were asked for.
        const tailAtEnd = !prior && request.direction === 'older' && end === page.rows.length
          && (chosen.length > 0 || page.rows.length === 0);
        const tailByte = tailAtEnd || chosen.length === 0
          ? (tailAtEnd ? fileSize : (prior ? prior.byteOffset : 0))
          : Math.min(fileSize, chosen[chosen.length - 1]!.endOffsetBytes + 1);
        const tailCursor = await encodeCursorAt(tailByte, tailByte, tailByte, tailAtEnd || tailByte >= fileSize);

        return {
          items: chosen.map(r => r.item),
          nextCursor,
          tailCursor,
          hasMore,
          truncated: page.partial,
          ...diagnostics,
        };
      };

      const older = request.direction === 'older';
      const result = await fitAgentExternalSessionsTranscriptPage({
        start: older ? Math.max(0, page.rows.length - request.maxItems) : 0,
        end: older ? page.rows.length : Math.min(page.rows.length, request.maxItems),
        direction: request.direction, maxSerializedBytes: request.maxSerializedBytes,
        sizeHint: { emptyEnvelopeBytes: overhead, itemAt: index => page.rows[index]!.item }, build: buildPage,
      });
      if (!result) throw new GrokSourceError('agent_error');
      return result;
    }),
    readAfterTranscript: request => guarded(request, async () => {
      validateMaxItems(request.maxItems);
      const { root, hostOnly } = resolveGrokTranscriptLocation(request.source, env(), request.recordedNativeSource);
      const prior = readCursor(request.cursor);
      if (prior.root !== root || prior.id !== request.remoteSessionId || (hostOnly && prior.v !== 3)) {
        throw new GrokSourceError('source_invalid');
      }
      if (prior.v === 3) return readAfterGrokHostTranscript(root, request, prior);

      const physicalRoot = await resolvePhysicalGrokRoot(root);
      let session;
      try {
        session = prior.v === 2
          ? await resolveGrokSessionByRelDir(root, physicalRoot, request.remoteSessionId, prior.sessionRelDir, request.signal)
          : await findGrokSession(root, request.remoteSessionId, request.signal, physicalRoot);
      } catch (error) {
        if (error instanceof GrokSourceError && error.code === 'candidate_not_found') return { outcome: 'source_unavailable' as const };
        throw error;
      }

      // Legacy v1 cursor fallback
      if (prior.v === 1) {
        let projection: Awaited<ReturnType<typeof readGrokTranscript>>;
        try { projection = await readGrokTranscript(root, session, request.signal, physicalRoot); }
        catch (error) {
          if (error instanceof GrokSourceError && error.code === 'candidate_not_found') return { outcome: 'source_unavailable' as const };
          throw error;
        }
        if (prior.identity !== projection.identity) return { outcome: 'source_replaced' as const };
        if (prior.count > projection.rows.length || prior.prefix !== grokPrefix(projection.rows, prior.count)) return { outcome: 'gap_or_cursor_expired' as const };
        if (projection.diagnostics?.length) return { outcome: 'read_failed' as const, diagnostics: projection.diagnostics };
        if (prior.count === projection.rows.length) return projection.partial ? { outcome: 'read_failed' as const } : { outcome: 'already_current' as const };
        const sample = encode({ ...prior, count: projection.rows.length, position: projection.rows.length });
        const overhead = Buffer.byteLength(JSON.stringify({
          ok: true,
          value: { outcome: 'advanced', items: [], nextCursor: sample, boundary: projection.identity, hasMore: true },
        }));
        const result = await fitAgentExternalSessionsTranscriptPage({
          start: prior.count, end: Math.min(projection.rows.length, prior.count + request.maxItems),
          direction: 'newer', maxSerializedBytes: request.maxSerializedBytes,
          sizeHint: { emptyEnvelopeBytes: overhead, itemAt: index => projection.rows[index]!.item },
          build: (start, count) => ({
            outcome: 'advanced' as const,
            items: projection.rows.slice(start, count).map(r => r.item),
            nextCursor: encode({ ...prior, count, position: count, prefix: grokPrefix(projection.rows, count) }),
            boundary: projection.identity, hasMore: count < projection.rows.length,
          }),
        });
        if (!result) throw new GrokSourceError('agent_error');
        return result;
      }

      // v2 direct stat idle fast-path + bounded incremental append fast-path
      let historyPath: string;
      let before: BigIntStats;
      try {
        const opened = await openGrokHistoryFile(root, session, physicalRoot);
        historyPath = opened.path;
        before = opened.info;
      } catch (error) {
        if (error instanceof GrokSourceError && error.code === 'candidate_not_found') return { outcome: 'source_unavailable' as const };
        throw error;
      }
      await readGrokSummary(root, session, physicalRoot);
      const fileSize = Number(before.size);
      const fileIdentity = grokFileIdentity(before);
      const mtimeNs = before.mtimeNs.toString();
      const ctimeNs = before.ctimeNs.toString();

      if (prior.identity !== fileIdentity) return { outcome: 'source_replaced' as const };

      // Idle fast-path: 0 bytes of chat_history.jsonl read!
      if (prior.atEnd && fileSize === prior.tailOffset && mtimeNs === prior.mtimeNs && ctimeNs === prior.ctimeNs) {
        return prior.partial ? { outcome: 'read_failed' as const } : { outcome: 'already_current' as const };
      }

      if (fileSize < prior.tailOffset) return { outcome: 'gap_or_cursor_expired' as const };
      const witnessOk = await verifyFileAppendWitness(historyPath, prior.witnessEnd, prior, request.signal);
      if (!witnessOk) return { outcome: 'gap_or_cursor_expired' as const };
      if (fileSize === prior.tailOffset) {
        return prior.partial ? { outcome: 'read_failed' as const } : { outcome: 'already_current' as const };
      }

      // Incremental append fast-path: read ONLY [prior.tailOffset, fileSize)
      const delta = await readGrokForwardPage({
        filePath: historyPath,
        startOffsetBytes: prior.tailOffset,
        fileSize,
        maxItems: request.maxItems,
        maxSerializedBytes: request.maxSerializedBytes,
        signal: request.signal,
      });
      if (grokFileSnapshot(before) !== grokFileSnapshot(await stat(historyPath, { bigint: true }))) {
        throw new GrokSourceError('source_invalid');
      }
      if (delta.diagnostics?.length) return { outcome: 'read_failed' as const, diagnostics: delta.diagnostics };
      if (delta.rows.length === 0) {
        return (prior.partial || delta.partial) ? { outcome: 'read_failed' as const } : { outcome: 'already_current' as const };
      }

      const sample = sampleCursorV2(root, session.id, session.relDir, fileIdentity, fileSize, mtimeNs, ctimeNs);
      const overhead = Buffer.byteLength(JSON.stringify({
        ok: true,
        value: { outcome: 'advanced', items: [], nextCursor: sample, boundary: fileIdentity, hasMore: true },
      }));
      const buildDelta = async (start: number, end: number) => {
        const chosen = delta.rows.slice(start, end);
        const hasMore = !delta.reachedEnd || chosen.length < delta.rows.length;
        const last = chosen[chosen.length - 1]!;
        const newTail = Math.min(fileSize, last.endOffsetBytes + 1);
        const witness = await computeFileAppendWitness(historyPath, newTail, request.signal);
        const nextCursor = encode({
          v: 2,
          root,
          id: session.id,
          sessionRelDir: session.relDir,
          identity: fileIdentity,
          size: fileSize,
          mtimeNs,
          ctimeNs,
          byteOffset: newTail,
          tailOffset: newTail,
          witnessEnd: newTail,
          witnessOffset: witness.witnessOffset,
          lastRecordWitness: witness.lastRecordWitness,
          headWitness: witness.headWitness,
          partial: prior.partial || delta.partial,
          atEnd: !hasMore && newTail >= fileSize,
        } satisfies CursorV2);
        return {
          outcome: 'advanced' as const,
          items: chosen.map(r => r.item),
          nextCursor,
          boundary: fileIdentity,
          hasMore,
        };
      };

      const built = await fitAgentExternalSessionsTranscriptPage({
        start: 0, end: Math.min(delta.rows.length, request.maxItems), direction: 'newer', maxSerializedBytes: request.maxSerializedBytes,
        sizeHint: { emptyEnvelopeBytes: overhead, itemAt: index => delta.rows[index]!.item }, build: buildDelta,
      });
      if (!built) throw new GrokSourceError('agent_error');
      return built;
    }),
  };
}
export const grokExternalSessionsContribution: AgentExternalSessionsContribution = createGrokExternalSessionsContribution();

export const grokExternalSessionObservation = createExternalSessionFileObservation({
  resourceIdentity: ({ source, remoteSessionId }) => [String(source.agentHostHome ?? source.homeDir), remoteSessionId],
  async resolveFiles({ source, remoteSessionId }, signal) {
    const { root, hostOnly } = resolveGrokTranscriptLocation(source, process.env, source.agentHostHome ? true : undefined);
    const host = await findGrokHostSession(root, remoteSessionId, signal);
    if (host) {
      const files = await Promise.all(grokHostWatchFiles(host).map(async file => {
        try {
          await lstat(file);
          return file;
        } catch (error) {
          if (file.endsWith('-wal') && isMissingGrokStore(error)) return null;
          throw error;
        }
      }));
      return { files: files.filter(file => file !== null), topologyDirectories: [host.dir] };
    }
    if (hostOnly) return null;
    const physicalRoot = await resolvePhysicalGrokRoot(root);
    const session = await findGrokSession(root, remoteSessionId, signal, physicalRoot);
    const { path } = await openGrokHistoryFile(root, session, physicalRoot);
    return { files: [path] };
  },
});
