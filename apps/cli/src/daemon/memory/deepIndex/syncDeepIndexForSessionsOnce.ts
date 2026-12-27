import { findSessionRollbackRange, type SessionRollbackRangeV1 } from '@happier-dev/protocol/sessions/metadata/sessionRollbackRangesV1';
import type { MemoryContentPolicyV1, MemoryCoveragePolicyV1 } from '@happier-dev/protocol';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';

import type { SummaryShardIndexDbHandle } from '../summaryShardIndexDb';
import type { DeepIndexDbHandle } from './deepIndexDb';
import { chunkTranscriptRows } from './chunkTranscriptRows';
import type { MemoryIndexableTranscriptItem } from '../transcript/indexableItem';
import type { MemoryDocumentEmbeddingsProvider } from './embeddings/embeddingsProviderTypes';
import {
  extractMemoryIndexableTranscriptItemFromDecryptedRow,
  type MemoryDecryptedTranscriptRow,
} from '../transcript/extractIndexableItem';
import {
  applyMemoryCoveragePolicy,
  memoryIndexPolicyKey,
  resolveMemoryCoverageCreatedAtCutoffMs,
  resolveMemoryIndexPolicy,
} from '../transcript/coveragePolicy';

export type SyncDeepIndexSettings = Readonly<{
  enabled: boolean;
  enabledAtMs?: number;
  indexMode: 'deep';
  backfillPolicy?: 'new_only' | 'last_30_days' | 'all_history';
  coveragePolicy?: MemoryCoveragePolicyV1;
  contentPolicy?: MemoryContentPolicyV1;
  deep: Readonly<{
    maxChunkChars: number;
    maxChunkMessages: number;
    minChunkMessages: number;
    includeAssistantAcpMessage: boolean;
    failureBackoffBaseMs: number;
    failureBackoffMaxMs: number;
  }>;
  forceSnapshot?: boolean;
}>;

export type DeepTranscriptPage = Readonly<{
  rows: MemoryDecryptedTranscriptRow[];
  exhausted: boolean;
  rollbackRanges?: readonly SessionRollbackRangeV1[];
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function shouldSkipAssistantAcpPayload(
  content: unknown,
  includeAssistantAcpMessage: boolean,
): boolean {
  if (includeAssistantAcpMessage) return false;
  if (!isRecord(content)) return false;
  if (content.type !== 'acp' && content.type !== 'codex') return false;
  const data = isRecord(content.data) ? content.data : null;
  return data?.type === 'message' || data?.type === 'reasoning';
}

function resolveTranscriptPageLimit(): number {
  return Math.max(1, Math.min(500, Math.trunc(configuration.memoryMaxTranscriptWindowMessages)));
}

export async function backfillDeepChunkEmbeddings(params: Readonly<{
  sessionId: string;
  deep: DeepIndexDbHandle;
  embeddings: MemoryDocumentEmbeddingsProvider;
  nowMs: number;
  signal?: AbortSignal;
  newChunkCount?: number;
  /** A native source shares the transcript worker's page budget. */
  batchSize?: number;
}>): Promise<'current' | 'more'> {
  const { sessionId, deep, nowMs, signal, batchSize } = params;
  const { providerKind: provider, modelId, embedDocuments } = params.embeddings;
  const limit = batchSize ?? Math.max(params.newChunkCount ?? 0, resolveTranscriptPageLimit());
  try {
    for (;;) {
      signal?.throwIfAborted();
      // One lookahead row lets a full bounded batch settle without another turn.
      const missing = deep.listChunksWithoutEmbeddings({ sessionId, provider, modelId, limit: batchSize === undefined ? limit : limit + 1 });
      if (missing.length === 0) return 'current';
      const hasMore = missing.length > limit;
      const chunks = hasMore ? missing.slice(0, limit) : missing;
      const vectors = await embedDocuments(chunks.map(chunk => chunk.text), signal);
      signal?.throwIfAborted();
      if (!Array.isArray(vectors) || vectors.length !== chunks.length) return 'current';
      let complete = true;
      for (const [index, chunk] of chunks.entries()) {
        const embedding = vectors[index];
        if (!(embedding instanceof Float32Array) || embedding.length === 0) {
          complete = false;
          continue;
        }
        deep.upsertEmbedding({ ...chunk, provider, modelId, embedding, updatedAtMs: nowMs });
      }
      if (!complete) return 'current';
      if (batchSize !== undefined) return hasMore ? 'more' : 'current';
      // A retained snapshot can have several pages of missing vectors for a new model.
      if (chunks.length < limit || params.newChunkCount !== undefined) return 'current';
    }
  } catch (error) {
    signal?.throwIfAborted();
    logger.debug('[memoryWorker] Missing chunk embeddings backfill failed (best-effort)', {
      sessionId, provider, modelId, message: error instanceof Error ? error.message : String(error),
    });
    return 'current';
  }
}

export async function syncDeepIndexForSessionsOnce(params: Readonly<{
  sessionIds: readonly string[];
  tier1: SummaryShardIndexDbHandle;
  deep: DeepIndexDbHandle;
  settings: SyncDeepIndexSettings;
  now: () => number;
  fetchDecryptedTranscriptPageAfterSeq: (args: Readonly<{ sessionId: string; afterSeq: number; limit: number; signal?: AbortSignal }>) => Promise<MemoryDecryptedTranscriptRow[] | DeepTranscriptPage>;
  fetchRecentIndexableItems?: (sessionId: string, signal?: AbortSignal) => Promise<MemoryIndexableTranscriptItem[]>;
  observedSnapshotSeqBySessionId?: ReadonlyMap<string, number>;
  embeddings?: MemoryDocumentEmbeddingsProvider;
  signal?: AbortSignal;
}>): Promise<ReadonlySet<string>> {
  const completedSessionIds = new Set<string>();
  if (!params.settings.enabled) return completedSessionIds;
  if (params.settings.indexMode !== 'deep') return completedSessionIds;
  const nowMs = Math.max(0, Math.trunc(params.now()));
  const memoryPolicy = resolveMemoryIndexPolicy(params.settings);
  const policyKey = memoryIndexPolicyKey(memoryPolicy);
  const pageLimit = resolveTranscriptPageLimit();
  const run = {
    sessionsConsidered: 0,
    sessionsProcessed: 0,
    sessionsIndexed: 0,
    sessionsFailed: 0,
    rawRowsFetched: 0,
    semanticRowsFound: 0,
    deepChunksCreated: 0,
  };
  const recordFailure = (sessionId: string) => {
    params.tier1.markDeepIndexFailure({ sessionId, nowMs,
      backoffBaseMs: params.settings.deep.failureBackoffBaseMs,
      backoffMaxMs: params.settings.deep.failureBackoffMaxMs });
    const cursors = params.tier1.getSessionCursors({ sessionId, nowMs });
    params.tier1.recordMemorySessionIndexState({ sessionId, status: 'failed',
      lastErrorAtMs: nowMs, lastErrorCode: 'deep_index_failed',
      consecutiveFailures: cursors.consecutiveDeepFailures, nextEligibleAtMs: cursors.nextDeepEligibleAtMs,
      lastObservedSeq: cursors.lastObservedSeq, lastDeepIndexedSeq: cursors.lastDeepIndexedSeq, updatedAtMs: nowMs });
    run.sessionsFailed += 1;
  };

  for (const rawSessionId of params.sessionIds) {
    params.signal?.throwIfAborted();
    const sessionId = String(rawSessionId ?? '').trim();
    if (!sessionId) continue;
    run.sessionsConsidered += 1;

    const cursors = params.tier1.getSessionCursors({ sessionId, nowMs });
    if (cursors.nextDeepEligibleAtMs > nowMs) continue;

    const { lastDeepIndexedSeq } = cursors;
    const observedSeq = params.observedSnapshotSeqBySessionId?.get(sessionId);
    let rows: MemoryDecryptedTranscriptRow[] = [];
    let rollbackRanges: readonly SessionRollbackRangeV1[] | undefined;
    let snapshotItems: MemoryIndexableTranscriptItem[] | undefined;
    let exhausted: boolean;
    // `new_only` admits rows created since enable, so once a pass has applied rows its projection
    // only grows: later Turns continue after that checkpoint. The recent window establishes the
    // first checkpoint without scanning the whole pre-enable history.
    const needsBoundedSnapshot = params.settings.coveragePolicy?.type !== 'full'
      || (params.settings.backfillPolicy === 'new_only' && lastDeepIndexedSeq === 0)
      || params.settings.forceSnapshot === true
      || params.deep.hasSessionArtifactsOutsidePolicy({ sessionId, policyKey });
    // Completed inventory can cover events outside the role-filtered transcript.
    const afterSeq = needsBoundedSnapshot ? lastDeepIndexedSeq : Math.max(lastDeepIndexedSeq, cursors.lastObservedSeq);
    if (!needsBoundedSnapshot && afterSeq > 0 && observedSeq !== undefined && observedSeq <= afterSeq
      && cursors.consecutiveDeepFailures === 0) {
      if (params.embeddings) {
        await backfillDeepChunkEmbeddings({ sessionId, deep: params.deep, embeddings: params.embeddings, nowMs, signal: params.signal });
      }
      completedSessionIds.add(sessionId);
      continue;
    }
    try {
      if (needsBoundedSnapshot && params.fetchRecentIndexableItems) {
        snapshotItems = await params.fetchRecentIndexableItems(sessionId, params.signal);
        exhausted = true;
      } else {
        const page = await params.fetchDecryptedTranscriptPageAfterSeq({
          sessionId,
          afterSeq,
          limit: pageLimit,
          ...(params.signal ? { signal: params.signal } : {}),
        });
        rows = Array.isArray(page) ? page : page.rows;
        exhausted = Array.isArray(page) ? page.length === 0 : page.exhausted;
        rollbackRanges = Array.isArray(page) ? undefined : page.rollbackRanges;
      }
      params.signal?.throwIfAborted();
    } catch (error) {
      params.signal?.throwIfAborted();
      recordFailure(sessionId);
      if (params.settings.forceSnapshot === true) throw error;
      continue;
    }
    const scanned = snapshotItems ?? rows;
    run.rawRowsFetched += scanned.length;
    if (scanned.length > 0) run.sessionsProcessed += 1;
    const lastScannedSeq = scanned.at(-1)?.seq ?? afterSeq;

    try {
      // A successfully read snapshot replaces the derived projection. Edits
      // can change chunk ranges without advancing the Session sequence.
      if (snapshotItems) {
        params.deep.deleteSessionIndexData({ sessionId });
        if (params.settings.forceSnapshot === true) {
          params.tier1.pruneSessionArtifacts({ sessionId, policyKey: `${policyKey}:edited` });
        }
      }
      const items = snapshotItems ?? rows
        .filter((row) => !(rollbackRanges?.length && findSessionRollbackRange(row.seq, rollbackRanges)) && !shouldSkipAssistantAcpPayload(
          row.content,
          params.settings.deep.includeAssistantAcpMessage,
        ))
        .map((row, index) => extractMemoryIndexableTranscriptItemFromDecryptedRow({
          sessionId,
          row,
          index,
          contentPolicy: params.settings.contentPolicy,
        }))
        .filter((item): item is NonNullable<typeof item> => item !== null);
      const indexable = applyMemoryCoveragePolicy({
        items,
        policy: params.settings.coveragePolicy,
        nowMs,
        enabledAtMs: params.settings.enabledAtMs ?? 0,
        backfillPolicy: params.settings.backfillPolicy,
      });
      const coverageCutoffMs = resolveMemoryCoverageCreatedAtCutoffMs({
        policy: params.settings.coveragePolicy,
        nowMs,
        enabledAtMs: params.settings.enabledAtMs ?? 0,
      });
      const pruned = params.deep.pruneSessionArtifacts({
        sessionId,
        policyKey,
        ...(params.settings.coveragePolicy?.type === 'latest_messages' && indexable.length > 0
          ? { minSeq: indexable[0]!.seq }
          : {}),
        ...(coverageCutoffMs !== null ? { createdAtCutoffMs: coverageCutoffMs } : {}),
      });
      if (pruned) {
        params.tier1.rewindSessionCursor({
          sessionId,
          lane: 'deep',
          seq: Math.max(0, (indexable[0]?.seq ?? 1) - 1),
        });
      }
      run.semanticRowsFound += indexable.length;

      const chunks = chunkTranscriptRows({
        rows: indexable.map(item => ({
          ...item,
          role: item.role === 'user' ? 'user' : 'agent',
        })),
        settings: {
          maxChunkChars: params.settings.deep.maxChunkChars,
          maxChunkMessages: params.settings.deep.maxChunkMessages,
          minChunkMessages: params.settings.deep.minChunkMessages,
        },
      });

      for (const chunk of chunks) {
        params.deep.insertChunk({
          sessionId,
          seqFrom: chunk.seqFrom,
          seqTo: chunk.seqTo,
          createdAtFromMs: chunk.createdAtFromMs,
          createdAtToMs: chunk.createdAtToMs,
          text: chunk.text,
          policyKey,
        });
      }
      run.deepChunksCreated += chunks.length;

      if (params.embeddings) {
        await backfillDeepChunkEmbeddings({ sessionId, deep: params.deep, embeddings: params.embeddings,
          nowMs, signal: params.signal, newChunkCount: chunks.length });
      }

      // Empty is a successful source read too: it must retire the previous
      // read failure rather than leaving a recovered Session in error forever.
      // Only a snapshot or a proven exhausted read covers the captured inventory
      // sequence, including events excluded from the transcript page.
      const observedSnapshotSeq = exhausted ? observedSeq : undefined;
      const appliedSeq = scanned.at(-1)?.seq ?? lastDeepIndexedSeq;
      params.tier1.markDeepIndexSuccess({ sessionId, seqTo: appliedSeq,
        ...(observedSnapshotSeq === undefined ? {} : { observedSnapshotSeq }), nowMs });
      if (chunks.length > 0) {
        run.sessionsIndexed += 1;
      }
      params.tier1.recordMemorySessionIndexState({
        sessionId,
        coveragePolicyJson: JSON.stringify(params.settings.coveragePolicy ?? { type: 'full' }),
        status: chunks.length > 0 || params.deep.hasSessionChunks({ sessionId }) ? 'indexed' : 'empty',
        lastSuccessAtMs: nowMs,
        lastAttemptAtMs: nowMs,
        lastCompletedAtMs: nowMs,
        lastObservedSeq: lastScannedSeq,
        lastScannedSeq,
        lastSemanticSeq: indexable.at(-1)?.seq ?? 0,
        lastDeepIndexedSeq: appliedSeq,
        rawRowsFetched: scanned.length,
        semanticRowsFound: indexable.length,
        semanticRowsIndexedDeep: indexable.length,
        deepChunkCount: chunks.length,
        updatedAtMs: nowMs,
      });
      completedSessionIds.add(sessionId);
    } catch (error) {
      params.signal?.throwIfAborted();
      recordFailure(sessionId);
      if (params.settings.forceSnapshot === true) throw error;
    }
  }

  params.tier1.recordMemoryWorkerRun({
    runId: `deep-${nowMs}`,
    startedAtMs: nowMs,
    finishedAtMs: nowMs,
    trigger: 'sync_deep',
    indexMode: 'deep',
    sessionsConsidered: run.sessionsConsidered,
    sessionsProcessed: run.sessionsProcessed,
    sessionsIndexed: run.sessionsIndexed,
    sessionsFailed: run.sessionsFailed,
    rawRowsFetched: run.rawRowsFetched,
    semanticRowsFound: run.semanticRowsFound,
    deepChunksCreated: run.deepChunksCreated,
  });
  return completedSessionIds;
}
