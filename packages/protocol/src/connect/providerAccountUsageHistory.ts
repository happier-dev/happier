import { z } from '../zodRuntimePolicy.js';
export * from './providerAccountUsagePageProjection.js';
import { getProviderAccountUsageQuotaPageFactsV1, getProviderAccountUsageQuotaHistoryV1, type PackedProviderAccountUsagePageProjectionV1Schema,
  type ProviderAccountUsagePageProjectionV1, type StoredProviderAccountUsagePageProjectionV1Schema } from './providerAccountUsagePageProjection.js';
import { encodeQualifiedConnectedAccountV4StructuredQueryValue } from './qualifiedConnectedAccountsV4QueryCodec.js';
import { ProviderAccountUsageReadErrorV1, serializeProviderAccountUsageSnapshotMaterialV1 } from './providerAccountUsagePrimitives.js';
import { parseBuiltInLegacyProviderAccountUsageSnapshotV1 } from './legacyConnectedServiceCompatibility.js';
export { ProviderAccountUsageHistoryCursorV1Schema, ProviderAccountUsageHistoryWitnessV1Schema } from './providerAccountUsagePrimitives.js';
import { QualifiedProviderAccountUsageRecordResponseV4Schema } from './qualifiedConnectedAccountProjectionsV4.js';
import { deriveProviderAccountUsageEarlierWindowCurves, deriveProviderAccountUsagePace, deriveProviderAccountUsageUnusedCapacity, ProviderAccountUsageDerivationOperands, resolveProviderAccountUsagePaceWindow,
  type ProviderAccountUsageRecentHistoryRangesV1 } from './deriveProviderAccountUsagePace.js';
import type { UsagePacingTargetsV1Schema } from '../account/settings/usagePacingPreferencesV1.js';
import { createRecoverySelectedResealHistoryReader, type RecoverySelectedResealHistory } from '../auth/recoveryHistoryV1.js';
import type { AccountScopedContentCryptoMaterial } from '../crypto/accountScopedCipher.js';
import type { ProviderAccountUsageSnapshotV1 } from './providerAccountUsagePrimitives.js';
import { createProviderAccountUsageEncryptedContentOpenerV4, hasProviderAccountUsageEncryptedContentPurposeV4 } from './accountUsage.js';
import type { ProviderAccountSubscriptionMonthlyPriceV1 } from './accountSubscription.js';
import { PROVIDER_ACCOUNT_USAGE_DAY_MS, type ProviderAccountUsageDaySummaryV1 } from './providerAccountUsageDaySummary.js';
import {
  ConnectedServiceQuotaGetResultV1Schema, OpenedProviderAccountUsageHistoryPageV1Schema, QualifiedProviderAccountUsageHistoryRequestV4Schema,
  type ConnectedServiceQuotaGetInputV1, type ConnectedServiceQuotaGetResultV1,
  type ProviderAccountUsageWaitingWorkV1, type QualifiedProviderAccountUsageHistoryResponseV4Schema,
  type ProviderAccountUsageHistoryRangeV1Schema,
} from './providerAccountUsageHistorySchemasV1.js';
export {
  ProviderAccountUsageHistoryRangeV1Schema, ProviderAccountUsageHistoryRequestV1Schema,
  QualifiedProviderAccountUsageHistoryRequestV4Schema, QualifiedProviderAccountUsageHistoryResponseV4Schema,
  OpenedProviderAccountUsageHistoryPageV1Schema, ConnectedServiceQuotaGetInputV1Schema,
  ProviderAccountUsageWaitingWorkV1Schema, ConnectedServiceQuotaGetResultV1Schema,
  type ProviderAccountUsageHistoryRequestV1, type ProviderAccountUsageHistoryWitnessV1,
  type ConnectedServiceQuotaGetInputV1, type ConnectedServiceQuotaGetResultV1,
  type ProviderAccountUsageWaitingWorkV1,
} from './providerAccountUsageHistorySchemasV1.js';

export function buildQualifiedProviderAccountUsageHistoryPathV4(query: z.infer<typeof QualifiedProviderAccountUsageHistoryRequestV4Schema>): string {
  const encoded = encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedProviderAccountUsageHistoryRequestV4Schema, query);
  return `/v4/connect/qualified/provider-account-usage/history?${new URLSearchParams({ query: encoded })}`;
}

export function assertProviderAccountUsagePageProjectionIdentityV1(input: Readonly<{ recordId: string;
  stored: z.infer<typeof StoredProviderAccountUsagePageProjectionV1Schema>; opened: ProviderAccountUsagePageProjectionV1 }>): void {
  const { recordId, stored, opened } = input;
  const last = opened.history.entries.at(-1);
  if (stored.recordId !== recordId || opened.range.startAtMs !== stored.demand.range.startAtMs
    || opened.range.endAtMs !== stored.demand.range.endAtMs || opened.history.entries.length !== stored.observationCount
    || (last ? stored.frontier?.id !== last.id || stored.frontier.observedAtMs !== last.observedAtMs : stored.frontier !== null)) {
    throw new ProviderAccountUsageReadErrorV1('provider_account_usage_identity_mismatch');
  }
}

export function selectProviderAccountUsageHistoryEntriesV1(entries: ProviderAccountUsagePageProjectionV1['history']['entries'],
  range: z.infer<typeof ProviderAccountUsageHistoryRangeV1Schema>): ProviderAccountUsagePageProjectionV1['history']['entries'] {
  return entries.filter(entry => entry.observedAtMs >= range.startAtMs && entry.observedAtMs < range.endAtMs);
}

export function projectProviderAccountUsageQuotaReadV1(input: Readonly<{ input: ConnectedServiceQuotaGetInputV1; current: ProviderAccountUsageSnapshotV1 | null; history?: z.infer<typeof OpenedProviderAccountUsageHistoryPageV1Schema>; pageProjection?: z.infer<typeof PackedProviderAccountUsagePageProjectionV1Schema>; pageFacts?: ConnectedServiceQuotaGetResultV1['pageFacts']; daySummaries?: readonly ProviderAccountUsageDaySummaryV1[];
  /** Exact current-window operands and accepted reset witnesses, independent of the displayed chart range. */
  recentHistory?: z.infer<typeof OpenedProviderAccountUsageHistoryPageV1Schema>;
  recentHistorySelection?: ProviderAccountUsageRecentHistoryRangesV1;
  /** Accepted-clock range of separately requested exact ended-window detail. */
  exactHistoryRange?: z.infer<typeof ProviderAccountUsageHistoryRangeV1Schema>;
  missingDays?: readonly Readonly<{ dayStartAtMs: number }>[];
  /** New page following an already coalesced prefix from this same read. */ appendHistory?: z.infer<typeof OpenedProviderAccountUsageHistoryPageV1Schema>; nowMs: number; targets?: z.infer<typeof UsagePacingTargetsV1Schema>; waitingWork?: ProviderAccountUsageWaitingWorkV1; coalesceHistory?: boolean }>): ConnectedServiceQuotaGetResultV1 {
  const history = input.pageProjection ? getProviderAccountUsageQuotaHistoryV1(input) : input.appendHistory ? appendCoalescedHistory(input.history, input.appendHistory)
    : input.history && input.coalesceHistory ? coalesceHistory(input.history) : input.history;
  const recentRead = input.recentHistory !== undefined || input.recentHistorySelection !== undefined;
  const exactHistory = input.recentHistory ?? history;
  const requestedSnapshots = history?.entries.map(entry => entry.snapshot);
  const detailSnapshots = exactHistory === history ? requestedSnapshots : exactHistory?.entries.map(entry => entry.snapshot);
  const range = input.input.projection?.range ?? input.input.history?.range;
  const retainedSnapshots = readRetainedProviderAccountUsageWindowSnapshots(input.daySummaries);
  const selectedRetained = range ? retainedSnapshots?.filter(snapshot => snapshot.fetchedAtMs >= range.startAtMs && snapshot.fetchedAtMs < range.endAtMs) : retainedSnapshots;
  const selectedDetails = recentRead && range ? detailSnapshots?.filter(snapshot => snapshot.fetchedAtMs >= range.startAtMs && snapshot.fetchedAtMs < range.endAtMs) : detailSnapshots;
  const snapshots = mergeRetainedUsageSnapshots(selectedDetails, selectedRetained);
  const paceSnapshots = recentRead && range ? mergeRetainedUsageSnapshots(detailSnapshots, retainedSnapshots) : snapshots;
  const selectionUnavailable = input.recentHistorySelection?.status === 'unavailable';
  const paceNotLoaded = selectionUnavailable || input.recentHistorySelection !== undefined && !input.recentHistory;
  const partial = paceNotLoaded || history?.nextCursor != null || exactHistory?.nextCursor != null || (input.missingDays?.length ?? 0) > 0;
  const missingDailySummary = recentRead && input.missingDays?.some(({ dayStartAtMs }) =>
    !range || dayStartAtMs < range.endAtMs && dayStartAtMs + PROVIDER_ACCOUNT_USAGE_DAY_MS > range.startAtMs);
  const exactRange = input.exactHistoryRange ?? input.pageProjection?.range ?? input.input.history?.range;
  const unusedSnapshots = recentRead ? history && mergeRetainedUsageSnapshots(requestedSnapshots,
    exactRange ? retainedSnapshots?.filter(snapshot => snapshot.fetchedAtMs >= exactRange.startAtMs && snapshot.fetchedAtMs < exactRange.endAtMs) : undefined) : snapshots;
  const operands = new ProviderAccountUsageDerivationOperands();
  const result: ConnectedServiceQuotaGetResultV1 = { source: input.input.source, current: input.current,
    ...(history ? { history } : {}), ...(input.pageFacts ? { pageFacts: input.pageFacts } : {}),
    unusedCapacity: deriveProviderAccountUsageUnusedCapacity({ history: unusedSnapshots, partial: history?.nextCursor != null, nowMs: input.nowMs }, operands),
    pace: input.current?.meters.map(meter => ({ meterId: meter.meterId, value: paceNotLoaded
      ? { status: 'unavailable' as const, reason: input.recentHistorySelection?.status === 'unavailable' && input.recentHistorySelection.reason === 'unknown_window' ? 'unknown_window' as const : 'not_loaded' as const }
      : deriveProviderAccountUsagePace({ snapshot: input.current!, meterId: meter.meterId, nowMs: input.nowMs, history: paceSnapshots }, operands) })) ?? [], targets: input.targets ?? [], waitingWork: input.waitingWork ?? { status: 'unavailable', reason: 'read_failed' } };
  // Current/history are already admitted by the record/page openers (or the
  // current-snapshot cache). Re-parsing them here clones the whole accumulated
  // history on every progressive page. Derived fields also stay typed; the
  // outward Action boundary validates serialized results.
  if (input.daySummaries || recentRead) {
    result.pageFacts = getProviderAccountUsageQuotaPageFactsV1({ ...result,
      history: recentRead ? exactHistory ?? { entries: [], nextCursor: null } : history }, operands, input.daySummaries, range);
    if (result.pageFacts) {
      result.pageFacts = { ...result.pageFacts, historyStatus: partial ? 'partial' : 'complete',
        ...(missingDailySummary ? { historyCoverageCause: 'provider_account_usage_day_summary_pending' as const } : {}),
        ...(recentRead ? {
          // Earlier curves consume only the separately requested exact history.
          earlierCurves: (input.current?.meters ?? []).map(meter => ({ meterId: meter.meterId,
            value: deriveProviderAccountUsageEarlierWindowCurves({ current: input.current!, meterId: meter.meterId, history: requestedSnapshots }, operands) })),
          ...(range ? { dayQuotaHistory: result.pageFacts.dayQuotaHistory?.filter(day => day.dayStartAtMs < range.endAtMs && day.dayStartAtMs + PROVIDER_ACCOUNT_USAGE_DAY_MS > range.startAtMs) } : {}),
        } : {}),
      };
    }
  }
  if (!input.input.projection) return result;
  const { history: _history, ...page } = result;
  const pageFacts = result.pageFacts ?? getProviderAccountUsageQuotaPageFactsV1(result, operands);
  return { ...page, ...(pageFacts ? { pageFacts } : {}) };
}

function readRetainedProviderAccountUsageWindowSnapshots(daySummaries: readonly ProviderAccountUsageDaySummaryV1[] | undefined) {
  return daySummaries?.flatMap(day => day.windows.flatMap(window =>
    window.counterDropWitnesses ? [window.lastSnapshot, ...window.counterDropWitnesses] : [window.lastSnapshot]));
}

/** Qualify current-window pace with the same exact and retained evidence as the Usage quota projection. */
export function readProviderAccountUsagePaceHistoryV1(exactSnapshots: readonly ProviderAccountUsageSnapshotV1[],
  daySummaries: readonly ProviderAccountUsageDaySummaryV1[]) {
  return mergeRetainedUsageSnapshots(exactSnapshots, readRetainedProviderAccountUsageWindowSnapshots(daySummaries));
}

/** Retained meter endpoints survive detail retention; exact admitted observations win an overlapping endpoint,
 * except that a failed refresh, which repeats the last reading, never hides the measured one. */
function mergeRetainedUsageSnapshots(details: readonly ProviderAccountUsageSnapshotV1[] | undefined,
  retained: readonly ProviderAccountUsageSnapshotV1[] | undefined): readonly ProviderAccountUsageSnapshotV1[] | undefined {
  if (!retained?.length) return details;
  const key = (snapshot: ProviderAccountUsageSnapshotV1, meterId: string) => JSON.stringify([snapshot.recordId, snapshot.fetchedAtMs, snapshot.observedAtMs, meterId]);
  const remaining = new Set<string>();
  for (const snapshot of retained) for (const meter of snapshot.meters) remaining.add(key(snapshot, meter.meterId));
  const measured = new Set(retained.filter(snapshot => snapshot.state === 'loaded_data')
    .flatMap(snapshot => snapshot.meters.map(meter => key(snapshot, meter.meterId))));
  for (const snapshot of details ?? []) for (const meter of snapshot.meters) {
    const overlap = key(snapshot, meter.meterId);
    if (snapshot.state === 'loaded_data' || !measured.has(overlap)) remaining.delete(overlap);
  }
  const snapshots: ProviderAccountUsageSnapshotV1[] = [];
  for (const snapshot of retained) {
    const meters = snapshot.meters.filter(meter => remaining.delete(key(snapshot, meter.meterId)));
    if (meters.length) snapshots.push(meters.length === snapshot.meters.length ? snapshot : { ...snapshot, meters });
  }
  return snapshots.length ? [...snapshots, ...(details ?? [])] : details ?? snapshots;
}

/** Canonical equality basis for history projection and observation-writer HMACs. */
export function serializeProviderAccountUsageHistoryMaterialV1(snapshot: ProviderAccountUsageSnapshotV1): string {
    // A timestamp-only run can cross a real window boundary. Preserve the
    // terminal witness and both sides instead of folding away valid evidence.
    const phases = snapshot.meters.map(meter => {
      const window = resolveProviderAccountUsagePaceWindow(snapshot, meter.meterId);
      if (!window) return null;
      const at = snapshot.observedAtMs;
      return at < window.windowStartAtMs ? 'before' : at === window.windowStartAtMs ? 'start'
        : at < window.resetAtMs ? 'within' : at === window.resetAtMs ? 'reset' : 'after';
    });
    return JSON.stringify([serializeProviderAccountUsageSnapshotMaterialV1(snapshot), phases]);
}

/** Keep both witnessed ends of unchanged runs: slopes, reset boundaries and latest witnesses survive. */
function coalesceHistory(history: z.infer<typeof OpenedProviderAccountUsageHistoryPageV1Schema>) {
  const entries: typeof history.entries = [];
  let material: string | undefined;
  let runLength = 0;
  for (const entry of history.entries) {
    const next = serializeProviderAccountUsageHistoryMaterialV1(entry.snapshot);
    if (next !== material) { entries.push(entry); material = next; runLength = 1; }
    else if (++runLength === 2) entries.push(entry);
    else entries[entries.length - 1] = entry;
  }
  return { entries, nextCursor: history.nextCursor };
}

function appendCoalescedHistory(previous: z.infer<typeof OpenedProviderAccountUsageHistoryPageV1Schema> | undefined,
  page: z.infer<typeof OpenedProviderAccountUsageHistoryPageV1Schema>) {
  // Only the final run can merge with the next page. Its two endpoints carry
  // every fact needed by the same canonical compactor, including reset phases.
  const prefix = previous?.entries ?? [];
  const frontier = coalesceHistory({ entries: [...prefix.slice(-2), ...page.entries], nextCursor: page.nextCursor });
  return { entries: [...prefix.slice(0, -2), ...frontier.entries], nextCursor: frontier.nextCursor };
}

export { ProviderAccountUsageReadErrorV1 } from './providerAccountUsagePrimitives.js';

export function openProviderAccountUsageRecordV4(input: UsageRecordOpenScope & Readonly<{ enteredMonthlyPrice?: ProviderAccountSubscriptionMonthlyPriceV1; record: unknown }>): ProviderAccountUsageSnapshotV1 {
  const record = QualifiedProviderAccountUsageRecordResponseV4Schema.parse(input.record);
  return createAdmittedUsageRecordOpener(input, input.enteredMonthlyPrice)(record);
}

type UsageRecordOpenScope = Readonly<{ recordId: string; accountMode: 'plain' | 'e2ee'; material?: AccountScopedContentCryptoMaterial;
  predecessorHistory?: RecoverySelectedResealHistory | null }>;

/** Exact pages already admitted their envelopes at HTTP. Authenticate and validate every payload here. */
function createAdmittedUsageRecordOpener({ recordId, accountMode, material, predecessorHistory }: UsageRecordOpenScope,
  enteredMonthlyPrice?: ProviderAccountSubscriptionMonthlyPriceV1) {
  const openEncrypted = accountMode === 'e2ee' && material ? createProviderAccountUsageEncryptedContentOpenerV4(material, predecessorHistory) : undefined;
  return (record: AdmittedUsageHistoryPage['entries'][number]['record']): ProviderAccountUsageSnapshotV1 => {
    if ((accountMode === 'plain') !== (record.content.t === 'plain')) throw new ProviderAccountUsageReadErrorV1('provider_account_usage_content_mode_mismatch');
    let snapshot: ProviderAccountUsageSnapshotV1 | null;
    if (record.content.t === 'plain') {
      try { snapshot = parseBuiltInLegacyProviderAccountUsageSnapshotV1(record.content.v); }
      catch { snapshot = null; }
    } else {
      snapshot = openEncrypted?.(record.content) ?? null;
    }
    if (!snapshot) throw new ProviderAccountUsageReadErrorV1('provider_account_usage_content_unavailable',
      record.content.t === 'encrypted' && hasProviderAccountUsageEncryptedContentPurposeV4(record.content));
    if (snapshot.recordId !== recordId || snapshot.fetchedAtMs !== record.metadata.fetchedAt || snapshot.staleAfterMs !== record.metadata.staleAfterMs) throw new ProviderAccountUsageReadErrorV1('provider_account_usage_identity_mismatch');
    return projectProviderAccountUsageEnteredPriceV1(snapshot, enteredMonthlyPrice);
  };
}

/** Attach the independent admitted user price without inventing provider subscription evidence. */
export function projectProviderAccountUsageEnteredPriceV1(snapshot: ProviderAccountUsageSnapshotV1,
  enteredMonthlyPrice: ProviderAccountSubscriptionMonthlyPriceV1 | undefined): ProviderAccountUsageSnapshotV1 {
  // A provider observation cannot supply the independent user-owned price.
  if (snapshot.subscription || enteredMonthlyPrice) {
    const { enteredMonthlyPrice: _ignored, ...subscription } = snapshot.subscription ?? {
      status: 'unavailable' as const, renewal: 'unknown' as const,
      observedAtMs: snapshot.observedAtMs, staleAfterMs: snapshot.staleAfterMs,
    };
    return { ...snapshot, subscription: { ...subscription, ...(enteredMonthlyPrice ? { enteredMonthlyPrice } : {}) } };
  }
  return snapshot;
}

type AdmittedUsageHistoryPage = z.infer<typeof QualifiedProviderAccountUsageHistoryResponseV4Schema>;

/** @internal Open independently scheduled entries from one finite, fixed-material history read. */
export function createProviderAccountUsageHistoryEntryOpenerV4(scope: UsageRecordOpenScope) {
  const openRecord = createAdmittedUsageRecordOpener(scope);
  return (entry: AdmittedUsageHistoryPage['entries'][number]) => {
    const snapshot = openRecord(entry.record);
    if (snapshot.fetchedAtMs !== entry.observedAtMs) throw new ProviderAccountUsageReadErrorV1('provider_account_usage_identity_mismatch');
    return { id: entry.id, observedAtMs: entry.observedAtMs, snapshot };
  };
}

export function openProviderAccountUsageHistoryPageV4(input: UsageRecordOpenScope & Readonly<{ page: AdmittedUsageHistoryPage }>): z.infer<typeof OpenedProviderAccountUsageHistoryPageV1Schema> {
  return { entries: input.page.entries.map(createProviderAccountUsageHistoryEntryOpenerV4(input)), nextCursor: input.page.nextCursor };
}

/** One finite Usage acquisition borrows recovery custody only after an unreadable sealed row. */
export function createProviderAccountUsageRecoveryReader(
  readPredecessorHistory: (() => Promise<RecoverySelectedResealHistory | null>) | undefined,
) {
  const historyReader = createRecoverySelectedResealHistoryReader(readPredecessorHistory);
  let retired = false;
  let history: RecoverySelectedResealHistory | null = null;
  return {
    async open<T>(read: (history?: RecoverySelectedResealHistory) => T | Promise<T>): Promise<T> {
      const attemptedHistory = history;
      try {
        return await read(attemptedHistory ?? undefined);
      } catch (error) {
        if (retired || !readPredecessorHistory || attemptedHistory
          || !(error instanceof ProviderAccountUsageReadErrorV1) || !error.predecessorHistoryCandidate) throw error;
        const predecessor = await historyReader.read();
        if (!retired) history = predecessor;
        if (retired || !predecessor) throw error;
        return await read(predecessor);
      }
    },
    dispose() {
      retired = true;
      historyReader.dispose();
      history = null;
    },
  };
}
