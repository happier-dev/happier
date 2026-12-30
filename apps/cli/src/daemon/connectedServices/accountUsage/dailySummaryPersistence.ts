import { buildProviderAccountUsageDaySummaryV1, openProviderAccountUsageDaySummaryV1, sealProviderAccountUsageDaySummaryV1,
  computeProviderAccountUsageDaySummaryBasisDigest, packProviderAccountUsageDaySummaryV1, PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_ENCODING,
  PROVIDER_ACCOUNT_USAGE_DAY_MS, type ProviderAccountUsageDaySummaryV1 } from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import { deriveProviderAccountUsagePace, resolveProviderAccountUsagePaceWindow, sameProviderAccountUsagePaceWindow,
  sharesProviderAccountUsageWindowTerms } from '@happier-dev/protocol/connect/deriveProviderAccountUsagePace';
import { createProviderAccountUsageRecoveryReader, openProviderAccountUsageHistoryPageV4 } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import type { AccountScopedContentCryptoMaterial, AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { readQualifiedProviderAccountUsageDaySummariesV4, readQualifiedProviderAccountUsageHistoryV4, readQualifiedProviderAccountUsageMaintenanceBatchV4,
  writeQualifiedProviderAccountUsageDaySummaryV4, QualifiedProviderAccountUsageReadConflictError,
  QualifiedProviderAccountUsageOwnershipError } from '@/api/client/qualifiedConnectedAccountApi';
import { readHttpStatus } from '@/api/client/httpStatusError';
import { logger } from '@/ui/logger';

type SummaryCoverageConflict = Extract<Awaited<ReturnType<typeof writeQualifiedProviderAccountUsageDaySummaryV4>>,
  { status: 'conflict' }>;
type MaintenanceRead = Readonly<{ recordId: string; range: { startAtMs: number; endAtMs: number } }>;
type MaintenanceResult = Awaited<ReturnType<typeof readQualifiedProviderAccountUsageDaySummariesV4>>;
type MaintenanceIndexReader = (query: MaintenanceRead) => Promise<MaintenanceResult>;

function losesPrecedingResetReading(
  summary: ProviderAccountUsageDaySummaryV1,
  snapshots: readonly ProviderAccountUsageDaySummaryV1['lastSnapshot'][],
  previous: ProviderAccountUsageDaySummaryV1 | undefined,
): boolean {
  const observations = [...(previous?.windows.map(window => window.lastSnapshot) ?? []), ...snapshots]
    .sort((left, right) => left.fetchedAtMs - right.fetchedAtMs);
  const seenMeters = new Set<string>();
  for (const snapshot of observations) for (const { meterId } of snapshot.meters) {
    // Only the first observation per meter can be paired with the previous day.
    if (seenMeters.has(meterId)) continue;
    seenMeters.add(meterId);
    const pace = deriveProviderAccountUsagePace({ snapshot, meterId, nowMs: snapshot.observedAtMs });
    if (pace.status !== 'available' && pace.reason !== 'zero_elapsed') continue;
    const firstWindow = resolveProviderAccountUsagePaceWindow(snapshot, meterId);
    if (!firstWindow) continue;
    // Chart reconstruction uses the saved endpoint of each window, even one that ended earlier that day.
    const retained = summary.windows.find(window => {
      if (window.meterId !== meterId || window.firstObservedAtMs > snapshot.fetchedAtMs) return false;
      const current = window.lastSnapshot;
      const retainedWindow = resolveProviderAccountUsagePaceWindow(current, meterId);
      return retainedWindow && sameProviderAccountUsagePaceWindow(firstWindow, retainedWindow)
        && sharesProviderAccountUsageWindowTerms({ previous: snapshot, current, meterId });
    })?.lastSnapshot;
    if (!retained) return true;
    const retainedPace = deriveProviderAccountUsagePace({ snapshot: retained, meterId, nowMs: retained.observedAtMs });
    if (retainedPace.status !== 'available' && retainedPace.reason !== 'zero_elapsed') return true;
  }
  return false;
}

function readMaintenanceIndex(input: Readonly<{ token: string; signal?: AbortSignal }>, query: MaintenanceRead) {
  return readQualifiedProviderAccountUsageDaySummariesV4({ ...input, query: { ...query, includeMissingDays: true,
    requireClockBounds: true, requireCompact: true }, requestPurpose: 'connected-accounts:usage-persistence' });
}

/** Batch the actual index reads admitted in one scheduler pass. */
export function createDaySummaryMaintenanceIndexReader(input: Readonly<{ token: string; signal?: AbortSignal }>): MaintenanceIndexReader {
  const pending: Array<Readonly<{ query: MaintenanceRead; settle: (result: Promise<MaintenanceResult>) => void }>> = [];
  return query => new Promise(resolve => {
    pending.push({ query, settle: resolve });
    if (pending.length !== 1) return;
    queueMicrotask(() => {
      const reads = pending.splice(0);
      const batch = reads.length > 1
        ? readQualifiedProviderAccountUsageMaintenanceBatchV4({ ...input, queries: reads.map(read => read.query) })
        : Promise.resolve(null);
      for (const [index, read] of reads.entries()) read.settle(batch.then(results => {
        if (!results) return readMaintenanceIndex(input, read.query);
        const result = results[index]!;
        if (result.status === 'rejected') throw result.reason;
        return result.value;
      }));
    });
  });
}

/** The key-holding writer maintains pending days and upgrades legacy clock evidence. */
export async function maintainProviderAccountUsageDaySummaries(input: Readonly<{
  token: string; recordId: string; accountMode: 'plain' | 'e2ee';
  material?: AccountScopedContentCryptoMaterial; writePolicy?: AdmittedAccountWritePolicy;
  readPredecessorHistory?: () => Promise<RecoverySelectedResealHistory | null>;
  recoveryReader?: ReturnType<typeof createProviderAccountUsageRecoveryReader>;
  randomBytes?: (length: number) => Uint8Array; nowMs: number; signal?: AbortSignal; readIndex?: MaintenanceIndexReader;
}>): Promise<Readonly<{ status: 'written'; days: number }> | Readonly<{ status: 'unsupported'; days: number }>
  | Readonly<SummaryCoverageConflict & { days: number }>
  | Readonly<{ status: 'refused'; days: number;
      operation: 'index' | 'history' | 'put';
      errorCode: QualifiedProviderAccountUsageReadConflictError['code'] | QualifiedProviderAccountUsageOwnershipError['code'] }>
  | Readonly<{ status: 'unavailable'; days: number; reason: 'authority_unavailable' | 'write_failed' }>
  | Readonly<{ status: 'partial'; days: number; unavailableDays: readonly Readonly<{ dayStartAtMs: number; reason: 'content_unavailable' }>[] }>> {
  const range = { startAtMs: 0, endAtMs: Math.max(1, input.nowMs + 1) };
  let days = 0;
  let operation: 'index' | 'history' | 'put' = 'index';
  const unavailableDays = new Map<number, Readonly<{ dayStartAtMs: number; reason: 'content_unavailable' }>>();
  const recovery = input.recoveryReader ?? createProviderAccountUsageRecoveryReader(input.readPredecessorHistory);
  const openSummary = (dayStartAtMs: number, content: Parameters<typeof openProviderAccountUsageDaySummaryV1>[0]['content']) =>
    recovery.open(predecessorHistory => openProviderAccountUsageDaySummaryV1({ ...input, dayStartAtMs, content, predecessorHistory }));
  try {
    const query = { recordId: input.recordId, range };
    const read = await (input.readIndex ? input.readIndex(query) : readMaintenanceIndex(input, query));
    if (!read) return { status: 'unsupported', days };
    const existingByDay = new Map(read.summaries.map(summary => [summary.dayStartAtMs, summary]));
    let completedPredecessor: ProviderAccountUsageDaySummaryV1 | undefined;
    missingDays: for (const missing of [...read.missingDays].sort((left, right) => left.dayStartAtMs - right.dayStartAtMs)) {
      input.signal?.throwIfAborted();
      const dayRange = { startAtMs: missing.dayStartAtMs, endAtMs: missing.dayStartAtMs + PROVIDER_ACCOUNT_USAGE_DAY_MS };
      const existing = existingByDay.get(missing.dayStartAtMs);
      let previous: ProviderAccountUsageDaySummaryV1 | undefined;
      try { previous = existing ? await openSummary(missing.dayStartAtMs, existing.payload.content) : undefined; }
      catch { unavailableDays.set(missing.dayStartAtMs, { dayStartAtMs: missing.dayStartAtMs, reason: 'content_unavailable' }); continue; }
      let preceding = completedPredecessor && completedPredecessor.dayStartAtMs >= (missing.precedingSummary?.dayStartAtMs ?? -1) ? completedPredecessor : undefined;
      if (!preceding && missing.precedingSummary) {
        try { preceding = await openSummary(missing.precedingSummary.dayStartAtMs, missing.precedingSummary.payload.content); }
        catch { unavailableDays.set(missing.precedingSummary.dayStartAtMs,
          { dayStartAtMs: missing.precedingSummary.dayStartAtMs, reason: 'content_unavailable' }); }
      }
      const snapshots: ProviderAccountUsageDaySummaryV1['lastSnapshot'][] = [];
      const rewrite = missing.rewriteOnly && previous?.observedAtRange ? previous : undefined;
      let cursor: Readonly<{ id: string; observedAtMs: number }> | undefined;
      const pageSize = 100; // Existing exact-history transport page size, not a backfill limit.
      if (!rewrite) do {
        operation = 'history';
        const page = await readQualifiedProviderAccountUsageHistoryV4({ ...input, query: { recordId: input.recordId,
          // Accepted rows can arrive behind the retained last snapshot. Read the
          // selected day's remaining basis before publishing its coverage proof.
          history: { range: dayRange, pageSize,
            ...(cursor ? { cursor } : {}) } }, requestPurpose: 'connected-accounts:usage-persistence' });
        if (!page) return { status: 'unsupported', days };
        let opened: ReturnType<typeof openProviderAccountUsageHistoryPageV4>;
        try { opened = await recovery.open(predecessorHistory => openProviderAccountUsageHistoryPageV4({ ...input, page, predecessorHistory })); }
        catch { unavailableDays.set(missing.dayStartAtMs, { dayStartAtMs: missing.dayStartAtMs, reason: 'content_unavailable' }); continue missingDays; }
        snapshots.push(...opened.entries.map(entry => entry.snapshot));
        cursor = opened.nextCursor ?? undefined;
      } while (cursor);
      input.signal?.throwIfAborted();
      if (!snapshots.length && !previous) continue; // A simultaneous covered sweep may already have removed this day.
      const summary = rewrite ?? buildProviderAccountUsageDaySummaryV1({ recordId: input.recordId, dayStartAtMs: missing.dayStartAtMs,
        snapshots, previous, precedingSnapshot: preceding?.lastSnapshot, completeDayHistory: true });
      // Publishing coverage lets Home prune a first reading that the summary cannot replace.
      if (!rewrite && missing.precedingSummary && !preceding && losesPrecedingResetReading(summary, snapshots, previous)) continue;
      const { material, randomBytes, writePolicy } = input;
      const content = input.accountMode === 'plain'
        ? { t: 'plain' as const, v: packProviderAccountUsageDaySummaryV1(summary) }
        : (() => {
          if (!material || !randomBytes || !writePolicy) throw new Error('provider_account_usage_summary_material_unavailable');
          return sealProviderAccountUsageDaySummaryV1({ summary, material, randomBytes, writePolicy });
        })();
      operation = 'put';
      const result = await writeQualifiedProviderAccountUsageDaySummaryV4({ ...input, write: { recordId: input.recordId,
        dayStartAtMs: missing.dayStartAtMs,
        ...(existing ? { baseSummaryDigest: computeProviderAccountUsageDaySummaryBasisDigest(existing.payload) } : {}),
        payload: { v: 1, coverage: missing.coverage, content, encoding: PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_ENCODING,
          ...(summary.observedAtRange ? { clockBoundsVersion: 1 as const } : {}) } } });
      if (result.status === 'conflict') {
        logger.warnLocalFile('Provider account usage daily summary write conflict',
          { phase: 'daily_summary', operation, errorCode: result.errorCode, writtenDays: days });
        // Retain Home's pending day if the winner has not covered it yet.
        try {
          const covered = await readQualifiedProviderAccountUsageDaySummariesV4({ ...input, query: {
            recordId: input.recordId, range: dayRange, includeCoverage: true,
          }, requestPurpose: 'connected-accounts:usage-persistence' });
          input.signal?.throwIfAborted();
          const winner = covered && !covered.missingDays.length
            ? covered.summaries.find(entry => entry.dayStartAtMs === missing.dayStartAtMs) : undefined;
          if (!winner) return { ...result, days };
          completedPredecessor = await openSummary(missing.dayStartAtMs, winner.payload.content);
          continue;
        } catch {
          input.signal?.throwIfAborted();
          return { ...result, days };
        }
      }
      if (result.status === 'unsupported') return { ...result, days };
      completedPredecessor = summary;
      days++;
    }
  } catch (error) {
    input.signal?.throwIfAborted();
    if (error instanceof QualifiedProviderAccountUsageReadConflictError || error instanceof QualifiedProviderAccountUsageOwnershipError) {
      return { status: 'refused', days, operation, errorCode: error.code };
    }
    return { status: 'unavailable', days,
      reason: readHttpStatus(error) === 401 || readHttpStatus(error) === 403 ? 'authority_unavailable' : 'write_failed' };
  } finally {
    if (!input.recoveryReader) recovery.dispose();
  }
  return unavailableDays.size ? { status: 'partial', days, unavailableDays: [...unavailableDays.values()] } : { status: 'written', days };
}
