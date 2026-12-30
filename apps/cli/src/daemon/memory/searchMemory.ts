import { createHash } from 'node:crypto';
import { z } from 'zod/mini';
import type { MemorySearchQueryV1, MemorySearchResultHitV1, MemorySearchResultV1 } from '@happier-dev/protocol';
import { createMemorySearchSnippet } from '@happier-dev/protocol/memory/memorySearchText';
import { resolveMemorySearchCorporaV1 } from '@happier-dev/protocol/memory/memorySearch';

import type { OperationalMemoryEmbeddingsSettings } from './resolveOperationalMemoryEmbeddingsSettings';
import { openSummaryShardIndexReader } from './summaryShardIndexDb';
import { openDeepIndexReader } from './deepIndex/deepIndexDb';
import type { MemoryDocumentSearchScope } from './syncMemoryDocuments';
import { rerankHitsWithEmbeddings } from './deepIndex/embeddings/rerankHitsWithEmbeddings';
import type { MemoryQueryEmbedding } from './deepIndex/embeddings/embeddingsProviderTypes';

function trimToMaxChars(text: string, maxChars: number): string {
  const max = Number.isFinite(maxChars) ? Math.max(0, Math.trunc(maxChars)) : 0;
  const value = String(text ?? '');
  if (max <= 0) return '';
  if (value.length <= max) return value;
  return value.slice(0, max);
}

function deepHitKey(hit: Readonly<{ sessionId: string; seqFrom: number; seqTo: number }>): string {
  return `${hit.sessionId}:${hit.seqFrom}-${hit.seqTo}`;
}

const PageCursorSchema = z.strictObject({
  v: z.literal(1), key: z.string(),
  offset: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
  position: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
});
type PageCursor = z.infer<typeof PageCursorSchema>;

function pageKey(query: MemorySearchQueryV1, policy: unknown): string {
  return createHash('sha256').update(JSON.stringify({
    query: query.query, scope: query.scope, corpora: [...resolveMemorySearchCorporaV1(query)].sort(),
    eligibleSessionIds: query.eligibleSessionIds ? [...query.eligibleSessionIds].sort() : null,
    externalSource: query.externalSource ?? null,
    mode: query.mode, maxResults: query.maxResults ?? 20, minScore: query.minScore ?? 0,
    createdAfterMs: query.createdAfterMs ?? null, createdBeforeMs: query.createdBeforeMs ?? null, policy,
  })).digest('hex');
}

function readPageCursor(cursor: string | undefined, key: string): PageCursor {
  if (!cursor) return { v: 1, key, offset: 0, position: 0 };
  try {
    const value = PageCursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
    if (value.key === key) return value;
  } catch { /* Invalid or another query's cursor cannot change this query's scope. */ }
  throw Object.assign(new Error('memory_invalid_query'), { code: 'memory_invalid_query' });
}

function encodePageCursor(cursor: PageCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

function searchFailure(error: unknown): MemorySearchResultV1 {
  const invalid = typeof error === 'object' && error !== null && 'code' in error && error.code === 'memory_invalid_query';
  return { v: 1, ok: false, errorCode: invalid ? 'memory_invalid_query' : 'memory_failed',
    error: error instanceof Error ? error.message : 'Memory search failed' };
}

/** Borrowed readers belong to the daemon's qualified index occurrence. */
export type MemorySearchIndexReaders = Readonly<{
  signal: AbortSignal;
  isSessionWithdrawn?: (sessionId: string) => boolean;
  summary: () => ReturnType<typeof openSummaryShardIndexReader>;
  deep: () => ReturnType<typeof openDeepIndexReader>;
}>;

export function searchTier1Memory(params: Readonly<{
  dbPath: string;
  query: MemorySearchQueryV1;
  projectScope?: MemoryDocumentSearchScope;
  readers?: MemorySearchIndexReaders;
}>): MemorySearchResultV1 {
  const project = params.query.scope.type === 'project';
  const admitted = params.projectScope;
  if (project && (!admitted || (admitted.state !== 'ready' && admitted.state !== 'partial') || !admitted.eligibleSessionIds)) {
    return { v: 1, ok: true, hits: [], project: { state: 'unavailable' } };
  }
  const eligibleSessionIds = project ? intersectSessionEligibility(admitted?.eligibleSessionIds ?? [], params.query.eligibleSessionIds)
    : params.query.eligibleSessionIds;
  const corpora = resolveMemorySearchCorporaV1(params.query);
  const projectCoverage = project ? { state: admitted?.state === 'ready' && !corpora.includes('external_transcripts')
    ? 'ready' as const : 'partial' as const } : undefined;
  const documentsRequested = corpora.includes('documents');
  if (!corpora.includes('sessions')) {
    return { v: 1, ok: true, hits: [], ...(documentsRequested ? { documents: { state: 'unavailable' as const } } : {}),
      ...(projectCoverage ? { project: projectCoverage } : {}) };
  }
  const maxResults = params.query.maxResults ?? 20;
  const minScore = params.query.minScore ?? 0;

  const db = params.readers ? params.readers.summary() : openSummaryShardIndexReader({ dbPath: params.dbPath });
  try {
    if (project && admitted && (admitted.state === 'ready' || admitted.state === 'partial')) admitted.assertCurrent();
    let cachedKey: string | null = null;
    const getPageKey = (): string => cachedKey ??= pageKey(params.query, { tier: 'hints', poolSize: maxResults });
    let cursor: PageCursor = params.query.cursor
      ? readPageCursor(params.query.cursor, getPageKey())
      : { v: 1, key: '', offset: 0, position: 0 };
    while (true) {
      const candidates = db.search({ query: params.query.query, scope: params.query.scope,
        eligibleSessionIds, maxResults: maxResults + 1, offset: cursor.offset,
        createdAfterMs: params.query.createdAfterMs, createdBeforeMs: params.query.createdBeforeMs });
      const qualified = candidates.slice(0, maxResults).map((hit) => ({
          sessionId: hit.sessionId,
          seqFrom: hit.seqFrom,
          seqTo: hit.seqTo,
          createdAtFromMs: hit.createdAtFromMs,
          createdAtToMs: hit.createdAtToMs,
          summary: hit.summary,
          score: hit.score,
        })).filter((hit) => hit.score >= minScore && !params.readers?.isSessionWithdrawn?.(hit.sessionId));
      const hits = qualified.slice(cursor.position, cursor.position + maxResults);
      const position = cursor.position + hits.length;
      const next = position < qualified.length ? { ...cursor, position }
        : candidates.length > maxResults ? { ...cursor, offset: cursor.offset + maxResults, position: 0 } : null;
      if (hits.length || !next) return { v: 1, ok: true, hits, hasMore: next !== null,
        ...(projectCoverage ? { project: projectCoverage } : {}),
        ...(next ? { nextCursor: encodePageCursor({ ...next, key: next.key || getPageKey() }) } : {}),
        ...(documentsRequested ? { documents: { state: 'unavailable' as const } } : {}) };
      cursor = next;
    }
  } catch (e: unknown) {
    return searchFailure(e);
  } finally {
    if (!params.readers) db.close();
  }
}

function intersectSessionEligibility(admitted: readonly string[], requested?: readonly string[]): string[] {
  if (requested === undefined) return [...admitted];
  const selected = new Set(requested);
  return admitted.filter(id => selected.has(id));
}

export async function searchTier2Memory(params: Readonly<{
  dbPath: string;
  /** Hinted Happier Sessions stay on their chosen owner when native deep rows are also requested. */
  sessionSummaryDbPath?: string;
  externalAgentIds?: readonly string[];
  query: MemorySearchQueryV1;
  previewChars: number;
  candidateLimit?: number;
  embeddings?: OperationalMemoryEmbeddingsSettings | null;
  embedQuery?: (queryText: string, signal?: AbortSignal) => Promise<MemoryQueryEmbedding<Float32Array> | null>;
  signal?: AbortSignal;
  readers?: MemorySearchIndexReaders;
  resolveDocuments?: (scope: MemorySearchQueryV1['scope'], signal?: AbortSignal) => Promise<MemoryDocumentSearchScope>;
}>): Promise<MemorySearchResultV1> {
  params.signal?.throwIfAborted();
  const corpora = resolveMemorySearchCorporaV1(params.query);
  const documentsRequested = corpora.includes('documents');
  const sessionsRequested = corpora.includes('sessions');
  const externalRequested = corpora.includes('external_transcripts');
  const projectRequested = params.query.scope.type === 'project';
  const maxResults = params.query.maxResults ?? 20;
  const minScore = params.query.minScore ?? 0;
  const previewChars = params.previewChars;
  const embeddings = params.embeddings;
  const candidateLimitRaw = params.candidateLimit ?? maxResults;
  const candidateLimit = Math.max(maxResults, Math.max(1, Math.floor(candidateLimitRaw)));

  const db = params.readers ? params.readers.deep() : openDeepIndexReader({ dbPath: params.dbPath });
  let summaryDb: ReturnType<typeof openSummaryShardIndexReader> | null = null;
  try {
    // Project admission owns both transcript membership and direct attachments.
    // It precedes candidate windows, reranking, limits and cursors.
    const documentScope: MemoryDocumentSearchScope = (projectRequested || documentsRequested) && params.resolveDocuments
      ? await params.resolveDocuments(params.query.scope, params.signal)
      : { state: 'unavailable' as const, eligibleDocuments: [] };
    params.signal?.throwIfAborted();
    const projectScope = projectRequested ? documentScope : undefined;
    if (projectRequested && (!projectScope || (projectScope.state !== 'ready' && projectScope.state !== 'partial')
      || projectScope.eligibleSessionIds === undefined)) {
      return { v: 1, ok: true, hits: [], project: { state: 'unavailable' },
        ...(documentsRequested ? { documents: { state: 'unavailable' } } : {}) };
    }
    const eligibleSessionIds = projectRequested
      ? intersectSessionEligibility(projectScope?.eligibleSessionIds ?? [], params.query.eligibleSessionIds)
      : params.query.eligibleSessionIds;
    summaryDb = params.sessionSummaryDbPath && sessionsRequested
      ? (params.readers ? params.readers.summary() : openSummaryShardIndexReader({ dbPath: params.sessionSummaryDbPath }))
      : null;
    let cachedKey: string | null = null;
    const getPageKey = (): string => cachedKey ??= pageKey(params.query, { tier: 'deep', poolSize: candidateLimit,
      hintedSessions: summaryDb !== null, externalAgentIds: params.externalAgentIds ? [...params.externalAgentIds].sort() : null, embeddings });
    let cursor: PageCursor = params.query.cursor
      ? readPageCursor(params.query.cursor, getPageKey())
      : { v: 1, key: '', offset: 0, position: 0 };
    let queryEmbeddingRequest: Promise<MemoryQueryEmbedding<Float32Array> | null> | undefined;
    while (true) {
      params.signal?.throwIfAborted();
      const candidates = (sessionsRequested && !summaryDb) || externalRequested ? db.search({
        query: params.query.query,
        scope: params.query.scope,
        eligibleSessionIds,
        maxResults: candidateLimit + 1,
        offset: cursor.offset,
        createdAfterMs: params.query.createdAfterMs,
        createdBeforeMs: params.query.createdBeforeMs,
        includeSessions: sessionsRequested && !summaryDb,
        includeExternal: externalRequested && !projectRequested,
        externalAgentIds: params.externalAgentIds,
        externalSource: params.query.externalSource,
      }) : [];
      const hintedCandidates = summaryDb ? summaryDb.search({ query: params.query.query, scope: params.query.scope,
        eligibleSessionIds, maxResults: candidateLimit + 1, offset: cursor.offset,
        createdAfterMs: params.query.createdAfterMs, createdBeforeMs: params.query.createdBeforeMs }) : [];

      let ranked = candidates.slice(0, candidateLimit).map((hit) => ({
        ...hit,
        key: deepHitKey(hit),
        sessionId: hit.sessionId,
        seqFrom: hit.seqFrom,
        seqTo: hit.seqTo,
        createdAtFromMs: hit.createdAtFromMs,
        createdAtToMs: hit.createdAtToMs,
        text: hit.text,
        baseScore: hit.score,
        finalScore: undefined as number | undefined,
      }));

      if (embeddings?.enabled === true && typeof params.embedQuery === 'function' && ranked.length > 0) {
        try {
          params.signal?.throwIfAborted();
          queryEmbeddingRequest ??= params.embedQuery(params.query.query, params.signal);
          const queryEmbedding = await queryEmbeddingRequest;
          params.signal?.throwIfAborted();
          if (queryEmbedding) {
            const embeddingMap = db.loadEmbeddings({
              provider: queryEmbedding.providerKind,
              modelId: queryEmbedding.modelId,
              keys: ranked.map((hit) => ({
                sessionId: hit.sessionId,
                seqFrom: hit.seqFrom,
                seqTo: hit.seqTo,
              })),
            });

            const reranked = rerankHitsWithEmbeddings({
              hits: ranked.map((hit) => ({
                id: hit.key,
                baseScore: hit.baseScore,
                embedding: embeddingMap.get(hit.key) ?? null,
              })),
              queryEmbedding: queryEmbedding.vector,
              weights: {
                wFts: embeddings.blend.ftsWeight,
                wEmb: embeddings.blend.embeddingWeight,
              },
            });

            const scoreByKey = new Map<string, number>();
            for (const row of reranked) scoreByKey.set(row.id, row.finalScore);
            ranked = ranked
              .map((hit) => ({ ...hit, finalScore: scoreByKey.get(hit.key) ?? hit.baseScore }))
              .sort((a, b) => (b.finalScore ?? 0) - (a.finalScore ?? 0));
          }
        } catch {
          params.signal?.throwIfAborted();
          // Best-effort: fall back to base rank ordering.
        }
      }

      // Candidate windows and embeddings consume this query's admitted scope.
      params.signal?.throwIfAborted();
      if (documentScope.state === 'ready' || documentScope.state === 'partial') documentScope.assertCurrent();
      const documentHits = documentsRequested && (documentScope.state === 'ready' || documentScope.state === 'partial') ? db.searchDocuments({
        query: params.query.query, eligibleDocuments: documentScope.eligibleDocuments, maxResults,
      }).map(hit => ({ type: 'artifact' as const, ref: { kind: 'doc' as const, ...hit.ref }, revision: hit.revision,
        ...(hit.factId ? { factId: hit.factId } : {}), location: hit.location,
        summary: trimToMaxChars(hit.text, previewChars) || hit.text, score: hit.score })) : [];

      // Defer snippet extraction until after eligibility, minScore filtering, sorting, and page slicing
      // so large candidate pools (e.g. candidateLimit=200, maxResults=20) only snippet returned hits.
      type PendingHit =
        | Readonly<{ kind: 'deep'; hit: (typeof ranked)[number]; score: number; createdAtToMs: number }>
        | Readonly<{ kind: 'hinted'; hit: (typeof hintedCandidates)[number]; score: number; createdAtToMs: number }>
        | Readonly<{ kind: 'doc'; hit: MemorySearchResultHitV1; score: number; createdAtToMs: number }>;

      const eligible = projectRequested ? new Set(eligibleSessionIds) : null;
      const pendingHits: PendingHit[] = [];
      for (const hit of ranked) {
        if (hit.source?.type === 'external_transcript' && !hit.sourceItemId) {
          throw new Error('memory_external_item_identity_missing');
        }
        const score = hit.finalScore ?? hit.baseScore;
        if (score < minScore) continue;
        if (hit.source?.type !== 'external_transcript' && params.readers?.isSessionWithdrawn?.(hit.sessionId)) continue;
        if (eligible && (hit.source?.type === 'external_transcript' || !eligible.has(hit.sessionId))) continue;
        pendingHits.push({ kind: 'deep', hit, score, createdAtToMs: hit.createdAtToMs });
      }
      const hintedSliceEnd = Math.min(hintedCandidates.length, candidateLimit);
      for (let i = 0; i < hintedSliceEnd; i += 1) {
        const hit = hintedCandidates[i]!;
        if (hit.score < minScore) continue;
        if (params.readers?.isSessionWithdrawn?.(hit.sessionId) || (eligible && !eligible.has(hit.sessionId))) continue;
        pendingHits.push({ kind: 'hinted', hit, score: hit.score, createdAtToMs: hit.createdAtToMs });
      }
      if (cursor.offset === 0) {
        for (const hit of documentHits) {
          if (hit.score < minScore) continue;
          pendingHits.push({ kind: 'doc', hit, score: hit.score, createdAtToMs: 0 });
        }
      }
      // Documents retain their existing one-query top-result contract. Conversation
      // cursors traverse fixed candidate windows so reranking cannot repeat a hit.
      pendingHits.sort(summaryDb
        ? (a, b) => b.createdAtToMs - a.createdAtToMs
        : (a, b) => b.score - a.score);

      const pageEntries = pendingHits.slice(cursor.position, cursor.position + maxResults);
      const hits: MemorySearchResultHitV1[] = pageEntries.map((entry): MemorySearchResultHitV1 => {
        if (entry.kind === 'doc') return entry.hit;
        if (entry.kind === 'hinted') {
          const hit = entry.hit;
          return {
            sessionId: hit.sessionId,
            seqFrom: hit.seqFrom,
            seqTo: hit.seqTo,
            createdAtFromMs: hit.createdAtFromMs,
            createdAtToMs: hit.createdAtToMs,
            summary: createMemorySearchSnippet(hit.summary, params.query.query, previewChars, hit.matchedQuery),
            score: entry.score,
          };
        }
        const hit = entry.hit;
        const common = {
          createdAtFromMs: hit.createdAtFromMs,
          createdAtToMs: hit.createdAtToMs,
          summary: createMemorySearchSnippet(hit.text, params.query.query, previewChars, hit.matchedQuery),
          score: entry.score,
        };
        if (hit.source?.type === 'external_transcript') {
          return {
            type: 'external_transcript' as const,
            source: hit.source,
            sourceItemId: hit.sourceItemId!,
            ...(hit.sourceCursor ? { cursor: hit.sourceCursor } : {}),
            ...common,
          };
        }
        return { sessionId: hit.sessionId, seqFrom: hit.seqFrom, seqTo: hit.seqTo, ...common };
      });
      const position = cursor.position + hits.length;
      const next = position < pendingHits.length ? { ...cursor, position }
        : candidates.length > candidateLimit || hintedCandidates.length > candidateLimit
          ? { ...cursor, offset: cursor.offset + candidateLimit, position: 0 } : null;
      if (!hits.length && next) { cursor = next; continue; }
      if (documentScope.state === 'ready' || documentScope.state === 'partial') documentScope.assertCurrent();
      return {
        v: 1,
        ok: true,
        ...(projectRequested ? { project: { state: documentScope.state === 'ready' && !externalRequested ? 'ready' as const : 'partial' as const } } : {}),
        ...(documentsRequested ? { documents: { state: documentScope.state } } : {}),
        hits, hasMore: next !== null,
        ...(next ? { nextCursor: encodePageCursor({ ...next, key: next.key || getPageKey() }) } : {}),
      };
    }
  } catch (e: unknown) {
    params.signal?.throwIfAborted();
    return searchFailure(e);
  } finally {
    if (!params.readers) { summaryDb?.close(); db.close(); }
  }
}
