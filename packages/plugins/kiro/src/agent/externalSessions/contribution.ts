import { createExternalSessionCandidateMetadataMatcher, createExternalSessionFileObservation } from '@happier-dev/plugin-sdk/sessions/external';
import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import type { BigIntStats } from 'node:fs';
import { join } from 'node:path';
import type {
  AgentExternalSessionCandidate, AgentExternalSessionsContribution,
  AgentExternalSessionsFailureCode, AgentExternalSessionsInvocation, AgentExternalSessionsResult,
  AgentExternalSessionTranscriptItem, AgentExternalSessionsTranscriptPage,
} from '@happier-dev/plugin-sdk/sessions/external';
import { fitAgentExternalSessionsTranscriptPage, getAgentExternalSessionsInvocationFailure, isAgentExternalSessionsResultWithinByteBudget } from '@happier-dev/plugin-sdk/sessions/external';
import {
  computeFileAppendWitness, verifyFileAppendWitness,
  createExternalSessionContentSearchControl, ExternalSessionContentSearchYield,
  prefilterExternalSessionContentPaths, searchExternalSessionContent,
} from '@happier-dev/plugin-sdk/sessions/file-stores';
import { isRecord, parseTimestampMs } from '@happier-dev/plugin-sdk';
import { KIRO_LOCAL_ACP_HISTORY } from './acpHistory.js';
import {
  confinedKiroFile, confinedKiroFileWithStat, digest, KIRO_CHAT_UUID, KIRO_IO_CONCURRENCY, KiroSourceError,
  listKiroMetadata, readKiroLogFacts, readKiroMetadata, resolveKiroChatSource,
  type KiroMetadata,
} from './source.js';
import { KIRO_LEGACY_CHAT_SOURCE_KIND } from './sourceKinds.js';
import {
  kiroFileSnapshot, kiroPrefixIdentity,
  readKiroBackwardWindow, readKiroForwardWindow, readKiroTranscript,
  type KiroFileSnapshot, type KiroTranscript, type KiroVisibleRow,
} from './transcript.js';

function ok<T>(value: T): AgentExternalSessionsResult<T> { return { ok: true, value }; }
function fail(code: AgentExternalSessionsFailureCode, message: string): AgentExternalSessionsResult<never> { return { ok: false, code, message }; }
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
function decode(text: string): Record<string, unknown> | null {
  try { const parsed: unknown = JSON.parse(Buffer.from(text, 'base64url').toString()); return isRecord(parsed) ? parsed : null; }
  catch { return null; }
}
function positiveInteger(value: number) { return Number.isSafeInteger(value) && value > 0; }
class KiroReplyOverflow extends Error {}

type KiroCursorV2 = Readonly<{
  v: 2;
  source: string;
  id: string;
  fileIdentity: string;
  size: number;
  mtimeNs: string;
  ctimeNs: string;
  byteOffset: number;
  itemOffsetInLine: number;
  witnessEnd: number;
  witnessOffset: number;
  lastRecordWitness: string;
  headWitness: string;
  atEnd: boolean;
}>;

function parseKiroCursorV2(cursor: string | undefined, sourceDigest: string, id: string): KiroCursorV2 | null {
  const parsed = cursor ? decode(cursor) : null;
  if (!parsed || parsed.v !== 2 || parsed.source !== sourceDigest || parsed.id !== id) return null;
  if (
    typeof parsed.fileIdentity !== 'string'
    || typeof parsed.size !== 'number' || !Number.isSafeInteger(parsed.size) || parsed.size < 0
    || typeof parsed.mtimeNs !== 'string' || typeof parsed.ctimeNs !== 'string'
    || typeof parsed.byteOffset !== 'number' || !Number.isSafeInteger(parsed.byteOffset) || parsed.byteOffset < 0
    || typeof parsed.itemOffsetInLine !== 'number' || !Number.isSafeInteger(parsed.itemOffsetInLine) || parsed.itemOffsetInLine < 0
    || typeof parsed.witnessEnd !== 'number' || !Number.isSafeInteger(parsed.witnessEnd) || parsed.witnessEnd < 0
    || typeof parsed.witnessOffset !== 'number' || !Number.isSafeInteger(parsed.witnessOffset) || parsed.witnessOffset < 0
    || typeof parsed.lastRecordWitness !== 'string' || typeof parsed.headWitness !== 'string'
    || typeof parsed.atEnd !== 'boolean'
  ) return null;
  return {
    v: 2,
    source: sourceDigest,
    id,
    fileIdentity: parsed.fileIdentity,
    size: parsed.size,
    mtimeNs: parsed.mtimeNs,
    ctimeNs: parsed.ctimeNs,
    byteOffset: parsed.byteOffset,
    itemOffsetInLine: parsed.itemOffsetInLine,
    witnessEnd: parsed.witnessEnd,
    witnessOffset: parsed.witnessOffset,
    lastRecordWitness: parsed.lastRecordWitness,
    headWitness: parsed.headWitness,
    atEnd: parsed.atEnd,
  };
}

function parseKiroCursorV1(cursor: string | undefined, snapshot: KiroTranscript, sourceDigest: string, id: string): number | null {
  const parsed = cursor ? decode(cursor) : null;
  if (!parsed || parsed.v !== 1 || parsed.source !== sourceDigest || parsed.id !== id
    || typeof parsed.end !== 'number' || !Number.isSafeInteger(parsed.end) || parsed.end < 0
    || parsed.end > snapshot.rows.length || parsed.prefix !== kiroPrefixIdentity(snapshot, parsed.end)) return null;
  return parsed.end;
}

async function encodeCursorV2(
  snapshot: KiroFileSnapshot,
  sourceDigest: string,
  id: string,
  byteOffset: number,
  itemOffsetInLine: number,
  witnessEnd: number,
  atEnd: boolean,
  signal: AbortSignal,
): Promise<string> {
  const witness = await computeFileAppendWitness(snapshot.filePath, witnessEnd, signal);
  const value: KiroCursorV2 = {
    v: 2,
    source: sourceDigest,
    id,
    fileIdentity: snapshot.fileIdentity,
    size: snapshot.size,
    mtimeNs: snapshot.mtimeNs,
    ctimeNs: snapshot.ctimeNs,
    byteOffset,
    itemOffsetInLine,
    witnessEnd,
    witnessOffset: witness.witnessOffset,
    lastRecordWitness: witness.lastRecordWitness,
    headWitness: witness.headWitness,
    atEnd,
  };
  return encode(value);
}

function positionAfterRow(row: KiroVisibleRow, fileSize: number): Readonly<{ byteOffset: number; itemOffsetInLine: number; witnessEnd: number }> {
  const lineAfter = Math.min(fileSize, row.endOffsetBytes + 1);
  if (row.indexInLine + 1 < row.totalInLine) {
    return { byteOffset: row.startOffsetBytes, itemOffsetInLine: row.indexInLine + 1, witnessEnd: lineAfter };
  }
  return { byteOffset: lineAfter, itemOffsetInLine: 0, witnessEnd: lineAfter };
}

function positionBeforeRow(row: KiroVisibleRow, fileSize: number): Readonly<{ byteOffset: number; itemOffsetInLine: number; witnessEnd: number }> {
  if (row.indexInLine > 0) {
    return { byteOffset: row.startOffsetBytes, itemOffsetInLine: row.indexInLine, witnessEnd: Math.min(fileSize, row.endOffsetBytes + 1) };
  }
  return { byteOffset: row.startOffsetBytes, itemOffsetInLine: 0, witnessEnd: row.startOffsetBytes };
}

function sampleCursorV2(snapshot: KiroFileSnapshot, sourceDigest: string, id: string): string {
  const hash = '0'.repeat(43);
  return encode({
    v: 2,
    source: sourceDigest,
    id,
    fileIdentity: snapshot.fileIdentity,
    size: snapshot.size,
    mtimeNs: snapshot.mtimeNs,
    ctimeNs: snapshot.ctimeNs,
    byteOffset: snapshot.size,
    itemOffsetInLine: 999,
    witnessEnd: snapshot.size,
    witnessOffset: snapshot.size,
    lastRecordWitness: hash,
    headWitness: hash,
    atEnd: true,
  } satisfies KiroCursorV2);
}

type ReadAfterTranscriptValue = Awaited<ReturnType<AgentExternalSessionsContribution['readAfterTranscript']>> extends AgentExternalSessionsResult<infer V> ? V : never;

function describeKiroCandidate(id: string, metadata: KiroMetadata): AgentExternalSessionCandidate {
  const parent = metadata.record.parent_session_id;
  return {
    remoteSessionId: id,
    ...(typeof metadata.record.title === 'string' ? { title: metadata.record.title } : {}),
    ...(typeof metadata.record.cwd === 'string' ? { cwd: metadata.record.cwd } : {}),
    updatedAtMs: parseTimestampMs(metadata.record.updated_at) ?? parseTimestampMs(metadata.record.created_at) ?? 0,
    ...(typeof parent === 'string' && parent ? { thread: { kind: 'subagent', parentRemoteSessionId: parent } } : {}),
  };
}

type PrefetchedCandidateEntry =
  | Readonly<{ ok: true; id: string; facts: Awaited<ReturnType<typeof readKiroLogFacts>> }>
  | Readonly<{ ok: true; id: string; metadata: KiroMetadata; transcriptPath?: string; transcriptMissingOrInvalid?: boolean }>
  | Readonly<{ ok: false; id: string; error: unknown }>;

export function createKiroExternalSessionsContribution(options: Readonly<{ env?: NodeJS.ProcessEnv }> = {}): AgentExternalSessionsContribution {
  const resolve = (source: Parameters<AgentExternalSessionsContribution['resolveSource']>[0]['source']) => resolveKiroChatSource(source, options.env ?? process.env);
  async function guarded<T>(request: AgentExternalSessionsInvocation, work: () => Promise<AgentExternalSessionsResult<T>>): Promise<AgentExternalSessionsResult<T>> {
    const stopped = getAgentExternalSessionsInvocationFailure(request);
    if (stopped) return stopped;
    try {
      const result = await work();
      const finished = getAgentExternalSessionsInvocationFailure(request);
      if (finished) return finished;
      return isAgentExternalSessionsResultWithinByteBudget(result, request.maxSerializedBytes) ? result : fail('agent_error', 'Kiro native result exceeds the caller byte allowance.');
    } catch (error) {
      const finished = getAgentExternalSessionsInvocationFailure(request);
      if (finished) return finished;
      return error instanceof KiroSourceError ? fail(error.code, error.message)
        : error instanceof KiroReplyOverflow ? fail('agent_error', error.message)
          : fail('unavailable', 'Kiro native history could not be read.');
    }
  }
  const identity: AgentExternalSessionsContribution['resolveLinkIdentity'] = request => guarded(request, async () => {
    const source = await resolve(request.source);
    await readKiroMetadata(source.root, request.remoteSessionId, request.signal);
    return ok({ source: source.source, remoteSessionId: request.remoteSessionId, linkData: {} });
  });
  return {
    acpHistory: KIRO_LOCAL_ACP_HISTORY,
    localHistory: {
      storage: 'files',
      storageForSource: source => source.kind === KIRO_LEGACY_CHAT_SOURCE_KIND ? 'files' : null,
      describeLogs: request => guarded(request, async () => {
        const { root } = await resolve(request.source);
        const logs = await mapWithConcurrency(request.candidates, KIRO_IO_CONCURRENCY, async ({ remoteSessionId }) => {
          const row = await readKiroLogFacts(root, remoteSessionId, request.signal, request.includeCompanions);
          return {
            remoteSessionId, exists: row !== null, sizeBytes: row?.logFacts.sizeBytes ?? null,
            subagentTranscripts: null, mtimeMs: row?.updatedAtMs ?? null,
            paths: row ? [row.logFacts.primaryPath, ...(row.logFacts.relatedPaths ?? [])] : null,
          };
        }, { signal: request.signal });
        return ok({ logs });
      }),
    },
    hydrateCandidates: request => guarded(request, async () => {
      if (!request.candidates.some(candidate => candidate.logFacts)) return ok({ candidates: request.candidates });
      const { root } = await resolve(request.source);
      const candidates = await mapWithConcurrency(request.candidates, KIRO_IO_CONCURRENCY, async candidate => {
        if (!candidate.logFacts) return candidate;
        try {
          const metadata = await readKiroMetadata(root, candidate.remoteSessionId, request.signal);
          const { title, cwd } = describeKiroCandidate(candidate.remoteSessionId, metadata);
          return { ...candidate, ...(title !== undefined ? { title } : {}), ...(cwd !== undefined ? { cwd } : {}) };
        } catch (error) {
          request.signal.throwIfAborted();
          if (error instanceof KiroSourceError || (isRecord(error) && error.code === 'ENOENT')) return candidate;
          throw error;
        }
      }, { signal: request.signal });
      return ok({ candidates });
    }),
    resolveSource: request => guarded(request, async () => {
      const source = await resolve(request.source);
      if (request.includeAccountingSource === false) return ok({ source: source.source });
      let ids: string[];
      try { ids = await listKiroMetadata(source.root, request.signal); }
      catch (error) {
        // Admission can describe an absent native store; discovery/listing still
        // reports unavailability, and topology can notice its creation later.
        if (!(error instanceof KiroSourceError) || error.code !== 'unavailable') throw error;
        ids = [];
      }
      return ok({ source: source.source, accountingSource: {
        rootPath: source.root, resourceKey: `kiro:chat-v1:${digest(source.root)}`, changeObservation: 'watch_file_changes',
        watchFileChanges: { files: ids.flatMap(id => [join(source.root, `${id}.json`), join(source.root, `${id}.jsonl`)]), topologyDirectories: [source.root] },
      } });
    }),
    listCandidates: request => guarded(request, async () => {
      if (!positiveInteger(request.maxItems)) return fail('invalid_request', 'Kiro candidate count must be positive.');
      const source = await resolve(request.source);
      const ids = await listKiroMetadata(source.root, request.signal, request.logFacts ? true : undefined);
      const binding = digest(JSON.stringify([source.root, request.searchTarget ?? 'metadata', request.searchTerm ?? '', request.includeThreads === true, ...(request.logFacts ? ['localHistory'] : [])]));
      const previous = request.cursor ? decode(request.cursor) : null;
      if (request.cursor && (!previous || previous.v !== 1 || previous.binding !== binding || typeof previous.after !== 'string')) return fail('invalid_request', 'Kiro candidate cursor does not match this source and query.');
      let position = previous ? ids.findIndex(id => id > String(previous.after)) : 0;
      if (position < 0) position = ids.length;
      const candidates: AgentExternalSessionCandidate[] = [];
      let candidatesBytes = 0;
      let partial = false;
      const control = createExternalSessionContentSearchControl({ signal: request.signal, deadlineAtMs: request.scanDeadlineAtMs });
      let after = previous ? String(previous.after) : '';
      const nextCursor = () => position < ids.length ? encode({ v: 1, binding, after }) : null;

      let prefilteredPaths: ReadonlySet<string> | null = null;
      if (!request.logFacts && request.searchTarget === 'content' && request.searchTerm && request.ripgrep && position < ids.length) {
        try {
          prefilteredPaths = await prefilterExternalSessionContentPaths({
            query: request.searchTerm,
            paths: ids.slice(position).map(id => join(source.root, `${id}.jsonl`)),
            ripgrep: request.ripgrep,
            signal: request.signal,
            logger: request.logger,
          });
        } catch {
          request.signal.throwIfAborted();
          prefilteredPaths = null;
        }
      }

      const matchesMetadata = createExternalSessionCandidateMetadataMatcher(request.searchTerm ?? '');
      let batchStart = position;
      let batchEntries: PrefetchedCandidateEntry[] = [];

      async function getEntry(idx: number): Promise<PrefetchedCandidateEntry> {
        if (idx < batchStart || idx >= batchStart + batchEntries.length) {
          const deadlineExpired = request.scanDeadlineAtMs !== undefined && Date.now() >= request.scanDeadlineAtMs;
          const batchSize = deadlineExpired ? 1 : Math.min(KIRO_IO_CONCURRENCY, ids.length - idx);
          const slice = ids.slice(idx, idx + batchSize);
          batchStart = idx;
          batchEntries = await mapWithConcurrency(slice, KIRO_IO_CONCURRENCY, async (id): Promise<PrefetchedCandidateEntry> => {
            try {
              if (request.logFacts) {
                return { ok: true, id, facts: await readKiroLogFacts(source.root, id, request.signal) };
              }
              const metadata = await readKiroMetadata(source.root, id, request.signal);
              if (prefilteredPaths !== null) {
                try {
                  const confined = await confinedKiroFileWithStat(source.root, join(source.root, `${id}.jsonl`), request.signal);
                  return { ok: true, id, metadata, transcriptPath: confined.physical };
                } catch (err) {
                  request.signal.throwIfAborted();
                  if (err instanceof KiroSourceError) {
                    return { ok: true, id, metadata, transcriptMissingOrInvalid: true };
                  }
                  throw err;
                }
              }
              return { ok: true, id, metadata };
            } catch (error) {
              return { ok: false, id, error };
            }
          }, { signal: request.signal });
        }
        return batchEntries[idx - batchStart]!;
      }

      try {
        await control.prepare(async () => {
          if (position >= ids.length) return true;
          const entry = await getEntry(position);
          const id = entry.id;
          try {
            if (!entry.ok) throw entry.error;
            const candidate: AgentExternalSessionCandidate | null = 'facts' in entry
              ? entry.facts && { remoteSessionId: id, ...entry.facts }
              : describeKiroCandidate(id, entry.metadata);
            if (candidate && (request.includeThreads || !('metadata' in entry && entry.metadata.record.parent_session_id))) {
              let matched: AgentExternalSessionCandidate | null = candidate;
              if ('metadata' in entry && request.searchTarget === 'content') {
                if (entry.transcriptMissingOrInvalid) {
                  partial = true;
                  matched = null;
                } else if (prefilteredPaths !== null && entry.transcriptPath !== undefined && !prefilteredPaths.has(entry.transcriptPath)) {
                  matched = null;
                } else {
                  const projection = await readKiroTranscript(source.root, id, request.signal, entry.metadata);
                  const result = await searchExternalSessionContent({
                    query: request.searchTerm ?? '', control, isScanComplete: () => true,
                    decode: async matchText => ({ partial: projection.partial || (projection.snapshot !== null && projection.tailOffsetBytes < projection.snapshot.size), records: projection.rows.map((row, messageIndex) => {
                      const snippet = row.text ? matchText(row.text) : null;
                      return { id: row.item.id, messageIndex, ...(snippet !== null ? { snippet } : {}) };
                    }) }),
                  });
                  partial ||= result.partial;
                  matched = result.match ? { ...candidate, match: result.match } : null;
                }
              } else if (!matchesMetadata(candidate.title, candidate.cwd, id)) matched = null;
              if (matched) {
                const candidateBytes = Buffer.byteLength(JSON.stringify(matched));
                const addedBytes = (candidates.length > 0 ? 1 : 0) + candidateBytes;
                const cursor = position + 1 < ids.length ? encode({ v: 1, binding, after: id }) : null;
                const envelopeBaseBytes = Buffer.byteLength(JSON.stringify(ok({ candidates: [], nextCursor: cursor, contentCoverage: 'partial' })));
                if (envelopeBaseBytes + candidatesBytes + addedBytes > request.maxSerializedBytes) {
                  if (candidates.length === 0) throw new KiroReplyOverflow('One Kiro candidate exceeds the caller byte allowance.');
                  return true;
                }
                candidates.push(matched);
                candidatesBytes += addedBytes;
              }
            }
          } catch (error) {
            request.signal.throwIfAborted();
            if (!(error instanceof KiroSourceError)) throw error;
            partial = true;
          }
          after = id; position += 1;
          return position >= ids.length || candidates.length >= request.maxItems;
        });
      } catch (error) {
        if (!(error instanceof ExternalSessionContentSearchYield)) throw error;
        partial = true;
      }
      const cursor = nextCursor();
      return ok({ candidates, nextCursor: cursor,
        ...(request.searchTarget === 'content' ? { contentCoverage: partial || cursor ? 'partial' as const : 'complete' as const } : {}),
        ...(partial ? { searchIncomplete: true } : {}),
      });
    }),
    resolveLinkIdentity: identity,
    resolveLinkedIdentity: identity,
    pageTranscript: request => guarded(request, async () => {
      if (!positiveInteger(request.maxItems)) return fail('invalid_request', 'Kiro transcript count must be positive.');
      const source = await resolve(request.source);
      const sourceDigest = digest(source.root);
      const metadata = await readKiroMetadata(source.root, request.remoteSessionId, request.signal);
      const transcriptPath = join(source.root, `${request.remoteSessionId}.jsonl`);
      let confined: Readonly<{ physical: string; info: BigIntStats }> | null;
      try {
        confined = await confinedKiroFileWithStat(source.root, transcriptPath, request.signal);
      } catch (error) {
        if (error instanceof KiroSourceError && error.code === 'candidate_not_found') confined = null;
        else throw error;
      }
      if (!confined) return fail('unavailable', 'Kiro native transcript has not been written.');
      const fileSnapshot = kiroFileSnapshot(confined.physical, confined.info);
      const fallbackTime = parseTimestampMs(metadata.record.created_at) ?? 0;

      const parsedV2 = request.cursor ? parseKiroCursorV2(request.cursor, sourceDigest, request.remoteSessionId) : null;
      const isLegacyCursor = request.cursor !== undefined && parsedV2 === null;

      if (!isLegacyCursor) {
        if (parsedV2) {
          if (parsedV2.fileIdentity !== fileSnapshot.fileIdentity || parsedV2.witnessEnd > fileSnapshot.size) {
            return fail('source_invalid', 'Kiro native transcript changed or its cursor is invalid.');
          }
          const validWitness = await verifyFileAppendWitness(fileSnapshot.filePath, parsedV2.witnessEnd, parsedV2, request.signal);
          if (!validWitness) return fail('source_invalid', 'Kiro native transcript changed or its cursor is invalid.');
        }

        const backwardWindow = request.direction === 'older'
          ? await readKiroBackwardWindow({
              filePath: fileSnapshot.filePath,
              id: request.remoteSessionId,
              fallbackTime,
              endOffsetBytes: parsedV2 ? parsedV2.byteOffset : fileSnapshot.size,
              itemOffsetInLine: parsedV2 ? parsedV2.itemOffsetInLine : 0,
              maxItems: request.maxItems,
              maxSerializedBytes: request.maxSerializedBytes,
              signal: request.signal,
            })
          : null;
        const forwardWindow = request.direction === 'newer'
          ? await readKiroForwardWindow({
              filePath: fileSnapshot.filePath,
              id: request.remoteSessionId,
              fallbackTime,
              startOffsetBytes: parsedV2 ? parsedV2.byteOffset : 0,
              skipItemsInFirstLine: parsedV2 ? parsedV2.itemOffsetInLine : 0,
              fileSize: fileSnapshot.size,
              maxItems: request.maxItems,
              maxSerializedBytes: request.maxSerializedBytes,
              signal: request.signal,
            })
          : null;
        const windowResult = backwardWindow ?? forwardWindow;

        if (windowResult !== null) {
          const rows = windowResult.rows;
          const start = request.direction === 'older' ? Math.max(0, rows.length - request.maxItems) : 0;
          const finish = request.direction === 'older' ? rows.length : Math.min(rows.length, request.maxItems);
          const placeholder = sampleCursorV2(fileSnapshot, sourceDigest, request.remoteSessionId);
          const overhead = Buffer.byteLength(JSON.stringify(ok({
            items: [],
            nextCursor: placeholder,
            tailCursor: placeholder,
            hasMore: true,
            truncated: windowResult.partial,
            ...(windowResult.diagnostics ? { diagnostics: windowResult.diagnostics } : {}),
          })));
          const buildPage = async (start: number, finish: number): Promise<AgentExternalSessionsTranscriptPage> => {
            const slice = rows.slice(start, finish);
            const hasMore = backwardWindow !== null
              ? (!backwardWindow.reachedStart || start > 0)
              : (!(forwardWindow?.reachedEnd ?? true) || finish < rows.length);
            let nextCursor: string | null = null;
            if (hasMore && slice.length > 0) {
              if (request.direction === 'older') {
                const pos = positionBeforeRow(slice[0]!, fileSnapshot.size);
                nextCursor = await encodeCursorV2(fileSnapshot, sourceDigest, request.remoteSessionId, pos.byteOffset, pos.itemOffsetInLine, pos.witnessEnd, false, request.signal);
              } else {
                const pos = positionAfterRow(slice[slice.length - 1]!, fileSnapshot.size);
                nextCursor = await encodeCursorV2(fileSnapshot, sourceDigest, request.remoteSessionId, pos.byteOffset, pos.itemOffsetInLine, pos.witnessEnd, false, request.signal);
              }
            }
            const tailAtEnd = !parsedV2 && backwardWindow !== null && finish === rows.length;
            let tailCursor: string;
            if (tailAtEnd || slice.length === 0) {
              const tailByte = tailAtEnd ? backwardWindow.tailOffsetBytes : (parsedV2 ? parsedV2.byteOffset : 0);
              const tailItem = tailAtEnd ? 0 : (parsedV2 ? parsedV2.itemOffsetInLine : 0);
              const tailWitnessEnd = tailAtEnd ? tailByte : (parsedV2 ? parsedV2.witnessEnd : 0);
              tailCursor = await encodeCursorV2(fileSnapshot, sourceDigest, request.remoteSessionId, tailByte, tailItem, tailWitnessEnd, tailAtEnd || fileSnapshot.size === 0, request.signal);
            } else {
              const pos = positionAfterRow(slice[slice.length - 1]!, fileSnapshot.size);
              const atEnd = pos.byteOffset >= fileSnapshot.size && pos.itemOffsetInLine === 0;
              tailCursor = await encodeCursorV2(fileSnapshot, sourceDigest, request.remoteSessionId, pos.byteOffset, pos.itemOffsetInLine, pos.witnessEnd, atEnd, request.signal);
            }
            return {
              items: slice.map(row => row.item),
              nextCursor,
              tailCursor,
              hasMore,
              truncated: windowResult.partial,
              ...(windowResult.diagnostics ? { diagnostics: windowResult.diagnostics } : {}),
            };
          };
          const page = await fitAgentExternalSessionsTranscriptPage({
            start, end: finish, direction: request.direction, maxSerializedBytes: request.maxSerializedBytes, build: buildPage,
            sizeHint: { emptyEnvelopeBytes: overhead, itemAt: index => rows[index]!.item },
          });
          return page ? ok(page) : fail('agent_error', 'One Kiro transcript item exceeds the caller byte allowance.');
        }
      }

      // Full-scan fallback (for legacy v1 cursors or backward pages with cross-window ToolResults)
      const snapshot = await readKiroTranscript(source.root, request.remoteSessionId, request.signal, metadata);
      if (snapshot.missing || !snapshot.snapshot) return fail('unavailable', 'Kiro native transcript has not been written.');
      let endIdx: number;
      if (request.cursor) {
        if (parsedV2) {
          const matchIdx = snapshot.rows.findIndex(r =>
            r.startOffsetBytes > parsedV2.byteOffset
            || (r.startOffsetBytes === parsedV2.byteOffset && r.indexInLine >= parsedV2.itemOffsetInLine));
          endIdx = matchIdx === -1 ? snapshot.rows.length : matchIdx;
        } else {
          const parsedV1 = parseKiroCursorV1(request.cursor, snapshot, sourceDigest, request.remoteSessionId);
          if (parsedV1 === null) return fail('source_invalid', 'Kiro native transcript changed or its cursor is invalid.');
          endIdx = parsedV1;
        }
      } else {
        endIdx = request.direction === 'older' ? snapshot.rows.length : 0;
      }
      const start = request.direction === 'older' ? Math.max(0, endIdx - request.maxItems) : endIdx;
      const finish = request.direction === 'older' ? endIdx : Math.min(snapshot.rows.length, endIdx + request.maxItems);
      const placeholder = sampleCursorV2(snapshot.snapshot, sourceDigest, request.remoteSessionId);
      const overhead = Buffer.byteLength(JSON.stringify(ok({
        items: [],
        nextCursor: placeholder,
        tailCursor: placeholder,
        hasMore: true,
        truncated: snapshot.partial,
        ...(snapshot.diagnostics ? { diagnostics: snapshot.diagnostics } : {}),
      })));
      const buildFallback = async (start: number, finish: number): Promise<AgentExternalSessionsTranscriptPage> => {
        const slice = snapshot.rows.slice(start, finish);
        const hasMore = request.direction === 'older' ? start > 0 : finish < snapshot.rows.length;
        let nextCursor: string | null = null;
        if (hasMore && slice.length > 0) {
          const pos = request.direction === 'older'
            ? positionBeforeRow(slice[0]!, snapshot.snapshot!.size)
            : positionAfterRow(slice[slice.length - 1]!, snapshot.snapshot!.size);
          nextCursor = await encodeCursorV2(snapshot.snapshot!, sourceDigest, request.remoteSessionId, pos.byteOffset, pos.itemOffsetInLine, pos.witnessEnd, false, request.signal);
        }
        const tailAtEnd = finish === snapshot.rows.length;
        const tailPos = tailAtEnd || slice.length === 0
          ? { byteOffset: tailAtEnd ? snapshot.tailOffsetBytes : 0, itemOffsetInLine: 0, witnessEnd: tailAtEnd ? snapshot.tailOffsetBytes : 0 }
          : positionAfterRow(slice[slice.length - 1]!, snapshot.snapshot!.size);
        const tailCursor = await encodeCursorV2(snapshot.snapshot!, sourceDigest, request.remoteSessionId, tailPos.byteOffset, tailPos.itemOffsetInLine, tailPos.witnessEnd, tailAtEnd, request.signal);
        return {
          items: slice.map(row => row.item),
          nextCursor,
          tailCursor,
          hasMore,
          truncated: snapshot.partial,
          ...(snapshot.diagnostics ? { diagnostics: snapshot.diagnostics } : {}),
        };
      };
      const page = await fitAgentExternalSessionsTranscriptPage({
        start, end: finish, direction: request.direction, maxSerializedBytes: request.maxSerializedBytes, build: buildFallback,
        sizeHint: { emptyEnvelopeBytes: overhead, itemAt: index => snapshot.rows[index]!.item },
      });
      return page ? ok(page) : fail('agent_error', 'One Kiro transcript item exceeds the caller byte allowance.');
    }),
    readAfterTranscript: request => guarded<ReadAfterTranscriptValue>(request, async () => {
      if (!positiveInteger(request.maxItems)) return fail('invalid_request', 'Kiro transcript count must be positive.');
      const source = await resolve(request.source);
      const sourceDigest = digest(source.root);

      let metadata: KiroMetadata | null = null;
      let confined: Readonly<{ physical: string; info: BigIntStats }> | null = null;
      try {
        metadata = await readKiroMetadata(source.root, request.remoteSessionId, request.signal);
        confined = await confinedKiroFileWithStat(source.root, join(source.root, `${request.remoteSessionId}.jsonl`), request.signal);
      } catch (error) {
        if (error instanceof KiroSourceError && error.code === 'candidate_not_found') confined = null;
        else throw error;
      }
      if (!metadata || !confined) {
        // Missing files prove retirement only while their containing store is
        // available. Ordinary reads need no additional directory enumeration.
        await listKiroMetadata(source.root, request.signal);
        return ok({ outcome: 'source_unavailable' as const });
      }

      const fileSnapshot = kiroFileSnapshot(confined.physical, confined.info);
      const parsedV2 = parseKiroCursorV2(request.cursor, sourceDigest, request.remoteSessionId);

      if (parsedV2) {
        if (parsedV2.fileIdentity !== fileSnapshot.fileIdentity || fileSnapshot.size < parsedV2.witnessEnd) {
          return ok({ outcome: 'source_replaced' as const });
        }
        // At the tail of this snapshot there may be an unfinished record.
        // Retry it only after the observed file changes.
        if (
          parsedV2.atEnd
          && parsedV2.itemOffsetInLine === 0
          && fileSnapshot.size === parsedV2.size
          && fileSnapshot.mtimeNs === parsedV2.mtimeNs
          && fileSnapshot.ctimeNs === parsedV2.ctimeNs
        ) {
          return ok({ outcome: 'already_current' as const });
        }
        const witnessOk = await verifyFileAppendWitness(fileSnapshot.filePath, parsedV2.witnessEnd, parsedV2, request.signal);
        if (!witnessOk) return ok({ outcome: 'source_replaced' as const });
        if (fileSnapshot.size === parsedV2.byteOffset && parsedV2.itemOffsetInLine === 0) {
          return ok({ outcome: 'already_current' as const });
        }
        const fallbackTime = parseTimestampMs(metadata.record.created_at) ?? 0;
        const delta = await readKiroForwardWindow({
          filePath: fileSnapshot.filePath,
          id: request.remoteSessionId,
          fallbackTime,
          startOffsetBytes: parsedV2.byteOffset,
          skipItemsInFirstLine: parsedV2.itemOffsetInLine,
          fileSize: fileSnapshot.size,
          maxItems: request.maxItems,
          maxSerializedBytes: request.maxSerializedBytes,
          requireCompleteDiagnostics: false,
          signal: request.signal,
        });
        if (delta !== null) {
          if (delta.diagnostics?.length) return ok({ outcome: 'read_failed' as const, diagnostics: delta.diagnostics });
          if (delta.rows.length === 0) return ok({ outcome: 'already_current' as const });
          const maxTake = Math.min(delta.rows.length, request.maxItems);
          const placeholder = sampleCursorV2(fileSnapshot, sourceDigest, request.remoteSessionId);
          const overhead = Buffer.byteLength(JSON.stringify(ok({
            outcome: 'advanced' as const,
            items: [] as AgentExternalSessionTranscriptItem[],
            nextCursor: placeholder,
            boundary: sourceDigest,
            hasMore: true,
          })));
          const buildDelta = async (_start: number, take: number) => {
            const slice = delta.rows.slice(0, take);
            const hasMore = !delta.reachedEnd || take < delta.rows.length;
            const pos = positionAfterRow(slice[slice.length - 1]!, fileSnapshot.size);
            const atEnd = !hasMore && pos.byteOffset >= fileSnapshot.size && pos.itemOffsetInLine === 0;
            const nextCursor = await encodeCursorV2(fileSnapshot, sourceDigest, request.remoteSessionId, pos.byteOffset, pos.itemOffsetInLine, pos.witnessEnd, atEnd, request.signal);
            return {
              outcome: 'advanced' as const,
              items: slice.map(row => row.item),
              nextCursor,
              boundary: sourceDigest,
              hasMore,
            };
          };
          const page = await fitAgentExternalSessionsTranscriptPage({
            start: 0, end: maxTake, direction: 'newer', maxSerializedBytes: request.maxSerializedBytes, build: buildDelta,
            sizeHint: { emptyEnvelopeBytes: overhead, itemAt: index => delta.rows[index]!.item },
          });
          return page ? ok(page) : fail('agent_error', 'One Kiro transcript item exceeds the caller byte allowance.');
        }
      }

      // Full-scan fallback (v1 cursor or appended ToolResults referencing pre-cursor toolUseId)
      const snapshot = await readKiroTranscript(source.root, request.remoteSessionId, request.signal, metadata);
      if (snapshot.missing || !snapshot.snapshot) {
        await listKiroMetadata(source.root, request.signal);
        return ok({ outcome: 'source_unavailable' as const });
      }
      let startIdx: number | null;
      if (parsedV2) {
        const matchIdx = snapshot.rows.findIndex(r =>
          r.startOffsetBytes > parsedV2.byteOffset
          || (r.startOffsetBytes === parsedV2.byteOffset && r.indexInLine >= parsedV2.itemOffsetInLine));
        startIdx = matchIdx === -1 ? snapshot.rows.length : matchIdx;
      } else {
        startIdx = parseKiroCursorV1(request.cursor, snapshot, sourceDigest, request.remoteSessionId);
      }
      if (startIdx === null) return ok({ outcome: 'source_replaced' as const });
      const diagnostics = snapshot.diagnostics;
      if (diagnostics?.length) return ok({ outcome: 'read_failed' as const, diagnostics });
      if (startIdx === snapshot.rows.length) return ok({ outcome: 'already_current' as const });
      const maxEnd = Math.min(startIdx + request.maxItems, snapshot.rows.length);
      const placeholder = sampleCursorV2(snapshot.snapshot, sourceDigest, request.remoteSessionId);
      const overhead = Buffer.byteLength(JSON.stringify(ok({
        outcome: 'advanced' as const,
        items: [] as AgentExternalSessionTranscriptItem[],
        nextCursor: placeholder,
        boundary: sourceDigest,
        hasMore: true,
      })));
      const build = async (_start: number, end: number) => {
        const slice = snapshot.rows.slice(startIdx, end);
        const hasMore = end < snapshot.rows.length;
        const pos = positionAfterRow(slice[slice.length - 1]!, snapshot.snapshot!.size);
        const atEnd = !hasMore && pos.byteOffset >= snapshot.snapshot!.size && pos.itemOffsetInLine === 0;
        const nextCursor = await encodeCursorV2(snapshot.snapshot!, sourceDigest, request.remoteSessionId, pos.byteOffset, pos.itemOffsetInLine, pos.witnessEnd, atEnd, request.signal);
        return {
          outcome: 'advanced' as const,
          items: slice.map(row => row.item),
          nextCursor,
          boundary: sourceDigest,
          hasMore,
        };
      };
      const page = await fitAgentExternalSessionsTranscriptPage({
        start: startIdx, end: maxEnd, direction: 'newer', maxSerializedBytes: request.maxSerializedBytes, build: build,
        sizeHint: { emptyEnvelopeBytes: overhead, itemAt: index => snapshot.rows[index]!.item },
      });
      return page ? ok(page) : fail('agent_error', 'One Kiro transcript item exceeds the caller byte allowance.');
    }),
  };
}

export const kiroExternalSessionsContribution: AgentExternalSessionsContribution = createKiroExternalSessionsContribution();

export const kiroExternalSessionObservation = createExternalSessionFileObservation({
  resourceIdentity: ({ source, remoteSessionId }) => [source.kind, String(source.kiroHome), remoteSessionId],
  async resolveFiles({ source, remoteSessionId }, signal) {
    if (source.kind !== KIRO_LEGACY_CHAT_SOURCE_KIND || !KIRO_CHAT_UUID.test(remoteSessionId)) return null;
    const { root } = await resolveKiroChatSource(source, process.env);
    const file = await confinedKiroFile(root, join(root, remoteSessionId + '.jsonl'), signal);
    return { files: [file] };
  },
});
