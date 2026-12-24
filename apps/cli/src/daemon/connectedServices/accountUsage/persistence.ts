import { ConnectedServiceCredentialRevisionV1Schema } from '@happier-dev/protocol/connect/connected-service-schemas';
import { QualifiedConnectedServiceUsageSourceV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { QualifiedProviderAccountUsageSourceLinkOutcomeV4Schema, type QualifiedProviderAccountUsageWriteV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { AcquiredProviderAccountUsageSnapshot } from './acquiredSnapshot';
import { ProviderAccountUsageSnapshotV1Schema } from '@happier-dev/protocol/connect/account-usage-primitives';
import { createProviderAccountUsageRecoveryReader } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { sealProviderAccountUsageSnapshot } from '@happier-dev/protocol/connect/accountUsage';
import { mergeProviderAccountSubscription, type ProviderAccountSubscriptionV1 } from '@happier-dev/protocol/connect/accountSubscription';
import type { ConnectedServiceCredentialRevisionV1, QualifiedConnectedServiceUsageSourceV4, ProviderAccountUsageSnapshotV1 } from '@happier-dev/protocol';

import {
  QualifiedConnectedAccountCompatibilityError,
  writeQualifiedProviderAccountUsageV4,
} from '@/api/client/qualifiedConnectedAccountApi';
import { readHttpStatus } from '@/api/client/httpStatusError';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import type { StoredCredentials } from '@/persistence';
import type { RequesterSessionRuntimeContext } from '../../sessionEncryption/requesterSessionCredentials';
import { createConnectedServiceQuotaPersistenceScheduler } from '../quotas/createConnectedServiceQuotaPersistenceScheduler';
import { createQuotaPersistenceBackoff } from '../quotas/createQuotaPersistenceBackoff';
import { DEFAULT_CONNECTED_SERVICE_QUOTA_FRESHNESS_MS } from '../quotas/resolveConnectedServiceQuotasDaemonOptions';
import { maintainProviderAccountUsageDaySummaries } from './dailySummaryPersistence';
import { buildQualifiedConnectedAccountLocalSubjectId } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { AccountScopedContentCryptoMaterial, AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { logger } from '@/ui/logger';
import {
  shouldPersistQuotaSnapshot,
  type QuotaPersistenceDecision,
  type QuotaPersistenceMaterialState,
} from '../quotas/shouldPersistQuotaSnapshot';
import {
  computeProviderAccountUsageSnapshotFingerprint,
  deriveProviderAccountUsageFingerprintKey,
  type ProviderAccountUsageFingerprintKey,
} from './fingerprint';

type ProviderAccountUsageSourceLinkFailureCode = Extract<
  ReturnType<typeof QualifiedProviderAccountUsageSourceLinkOutcomeV4Schema.parse>,
  { status: 'skipped' }
>['reason'];

class ProviderAccountUsageSourceLinkError extends Error {
  constructor(readonly code: ProviderAccountUsageSourceLinkFailureCode) {
    super(code);
    this.name = 'ProviderAccountUsageSourceLinkError';
  }
}

export function isProviderAccountUsageSourceLinkFailureCode(code: unknown): code is ProviderAccountUsageSourceLinkFailureCode {
  const outcome = QualifiedProviderAccountUsageSourceLinkOutcomeV4Schema.safeParse({ status: 'skipped', reason: code });
  return outcome.success && outcome.data.status === 'skipped';
}

export function isProviderAccountUsageOwnershipRefusalCode(code: unknown): boolean {
  return isProviderAccountUsageSourceLinkFailureCode(code) && code === 'ownership_unproven';
}

/** One publication owner for all key-holding CLI quota producers. A failed
 * summary leaves accepted detail intact for the next maintenance pass. */
export async function persistProviderAccountUsageWithDaySummaries(input: Readonly<{
  token: string; write: ReturnType<typeof QualifiedProviderAccountUsageWriteV4Schema.parse>;
  material?: AccountScopedContentCryptoMaterial; writePolicy?: AdmittedAccountWritePolicy;
  readPredecessorHistory?: () => Promise<RecoverySelectedResealHistory | null>;
  recoveryReader?: ReturnType<typeof createProviderAccountUsageRecoveryReader>;
  signal?: AbortSignal; nowMs: number;
  randomBytes?: (length: number) => Uint8Array;
  writer?: typeof writeQualifiedProviderAccountUsageV4;
  daySummaryMaintenance: UsageDaySummaryMaintenance;
  stageDaySummaries?: (recordId: string, throughMs: number) => void;
}>) {
  const recoveryReader = input.recoveryReader ?? createProviderAccountUsageRecoveryReader(input.readPredecessorHistory);
  try {
    const result = await (input.writer ?? writeQualifiedProviderAccountUsageV4)({
      token: input.token, write: input.write, material: input.material, signal: input.signal, recoveryReader,
    });
    if (result.source?.status === 'skipped') {
      logger.warnLocalFile('Provider account usage source link skipped', { phase: 'source_link', reason: result.source.reason });
      throw new ProviderAccountUsageSourceLinkError(result.source.reason);
    }
    const { write } = input;
    const nowMs = Math.max(input.nowMs, write.fetchedAt ?? 0);
    if (input.stageDaySummaries) {
      input.stageDaySummaries(write.recordId, nowMs);
      return { ...result, dailySummary: null };
    }
    const dailySummary = await input.daySummaryMaintenance({ ...input, target: write, recoveryReader,
      recordId: write.recordId, accountMode: write.payloadMode === 'plain_json_v1' ? 'plain' : 'e2ee', nowMs });
    return { ...result, dailySummary };
  } finally {
    if (!input.recoveryReader) recoveryReader.dispose();
  }
}

/** Saved-account passes and new observations share optional maintenance and its diagnostics. */
async function maintainProviderAccountUsageDaySummariesForRecord(
  input: Parameters<typeof maintainProviderAccountUsageDaySummaries>[0],
) {
  try {
    const dailySummary = await maintainProviderAccountUsageDaySummaries(input);
    if (dailySummary.status === 'partial') logger.warnLocalFile('Provider account usage daily summary maintenance unavailable',
      { phase: 'daily_summary', reason: 'content_unavailable', writtenDays: dailySummary.days, unavailableDays: dailySummary.unavailableDays.length });
    else if (dailySummary.status === 'refused') logger.warnLocalFile('Provider account usage daily summary maintenance refused',
      { phase: 'daily_summary', operation: dailySummary.operation, errorCode: dailySummary.errorCode, writtenDays: dailySummary.days });
    else if (dailySummary.status === 'unavailable') logger.warnLocalFile('Provider account usage daily summary maintenance unavailable',
      { phase: 'daily_summary', reason: dailySummary.reason, writtenDays: dailySummary.days });
    return dailySummary;
  } catch (error) {
    input.signal?.throwIfAborted();
    const reason = readHttpStatus(error) === 401 || readHttpStatus(error) === 403 ? 'authority_unavailable' as const : 'write_failed' as const;
    logger.warnLocalFile('Provider account usage daily summary maintenance unavailable', { phase: 'daily_summary', reason, writtenDays: 0 });
    return { status: 'unavailable' as const, reason };
  }
}

type DaySummaryMaintenanceInput = Parameters<typeof maintainProviderAccountUsageDaySummaries>[0]
  & Readonly<{ target: Omit<QualifiedProviderAccountUsagePersistenceTarget, 'expectedCredentialRevision'>
    & Readonly<{ expectedCredentialRevision: ConnectedServiceCredentialRevisionV1 | null }> }>;
type DaySummaryMaintenanceResult = Awaited<ReturnType<typeof maintainProviderAccountUsageDaySummariesForRecord>>;
export type UsageDaySummaryMaintenance = (input: DaySummaryMaintenanceInput) => Promise<DaySummaryMaintenanceResult>;

/** All quota writers in this Account runtime maintain the same Home record. */
export function createProviderAccountUsageDaySummaryAdmission() {
  type StorageBasis = Pick<DaySummaryMaintenanceInput, 'accountMode' | 'writePolicy'>;
  type Attempt = {
    accountMode: DaySummaryMaintenanceInput['accountMode'];
    writeRule?: AdmittedAccountWritePolicy['writeRule'];
    revisions: Map<string, string>;
    result: Promise<DaySummaryMaintenanceResult>;
    parked?: 'conflict' | 'refused';
  };
  const attempts = new Map<string, Attempt>();
  const matchesStorageBasis = (attempt: Attempt, current: StorageBasis) =>
    attempt.accountMode === current.accountMode && attempt.writeRule === current.writePolicy?.writeRule;
  const readAuthority = ({ source, expectedCredentialRevision, expectedConfigurationRevision }: DaySummaryMaintenanceInput['target']) => ({
    sourceKey: buildQualifiedConnectedAccountLocalSubjectId(source.ref),
    revision: JSON.stringify([expectedCredentialRevision, expectedConfigurationRevision]),
  });
  const maintain: UsageDaySummaryMaintenance = async input => {
    input.signal?.throwIfAborted();
    const { recordId, accountMode } = input;
    const { sourceKey, revision } = readAuthority(input.target);
    const previous = attempts.get(recordId);
    const lastRevision = previous?.revisions.get(sourceKey);
    if (previous) {
      const sameBasis = matchesStorageBasis(previous, input);
      if (!previous.parked && !sameBasis) {
        // The earlier attempt can finish under its own Account authority. A
        // changed write rule needs its own attempt and borrowed history.
        await previous.result.catch(() => undefined);
        return await maintain(input);
      }
      if (!previous.parked || (sameBasis && (lastRevision === undefined || lastRevision === revision))) {
        if (lastRevision === undefined) previous.revisions.set(sourceKey, revision);
        return await previous.result;
      }
    }

    const attempt: Attempt = {
      accountMode, writeRule: input.writePolicy?.writeRule, revisions: new Map([[sourceKey, revision]]),
      result: maintainProviderAccountUsageDaySummariesForRecord(input),
    };
    attempts.set(recordId, attempt);
    try {
      const result = await attempt.result;
      if (result.status === 'conflict' || result.status === 'refused') attempt.parked = result.status;
      return result;
    } finally {
      if (!attempt.parked) attempts.delete(recordId);
    }
  };
  return {
    maintain,
    authorityChanged(recordId: string, target?: DaySummaryMaintenanceInput['target']) {
      const previous = attempts.get(recordId);
      if (!previous?.parked) return;
      if (target) {
        const { sourceKey, revision } = readAuthority(target);
        // A direct write may already have attempted this revision before its feed arrived.
        // Maintenance checks the storage basis when it next admits actual work.
        if (previous.revisions.get(sourceKey) === revision) return;
      }
      attempts.delete(recordId);
    },
    refresh(recordId: string) {
      return attempts.get(recordId)?.parked === 'conflict' && attempts.delete(recordId);
    },
  };
}

/**
 * Caller-proven V4 source and currentness basis. The scheduler owns only the
 * PAU envelope/write; it deliberately cannot recreate identity or revisions
 * from a scalar runtime observation after that observation may have gone stale.
 */
export type QualifiedProviderAccountUsagePersistenceTarget = Readonly<{
  source: QualifiedConnectedServiceUsageSourceV4;
  expectedCredentialRevision: ConnectedServiceCredentialRevisionV1;
  expectedConfigurationRevision: string | null;
}>;

export class ProviderAccountUsageSourceQualificationError extends Error {
  constructor(
    readonly reason: 'qualified_account_listing_failed' | 'credential_resolution_failed',
    cause: unknown,
  ) {
    super('Provider account usage source qualification failed', { cause });
    this.name = 'ProviderAccountUsageSourceQualificationError';
  }
}

type ProviderAccountUsagePersistencePayload = Readonly<{
  sourceKey: string;
  snapshot: ProviderAccountUsageSnapshotV1;
  target: QualifiedProviderAccountUsagePersistenceTarget;
  status: 'ok' | 'unavailable' | 'estimated' | 'error';
  materialFingerprint: string;
  materialState: QuotaPersistenceMaterialState;
}>;

type SuppressionReason = Extract<QuotaPersistenceDecision, { persist: false }>['reason'];

export type ProviderAccountUsagePersistenceConfirmation = Readonly<{
  sessionId: string;
  onPersisted: () => void;
}>;

export type ProviderAccountUsagePersistenceScheduler = Readonly<{
  recordInBandSnapshot(
    snapshot: AcquiredProviderAccountUsageSnapshot,
    options?: Readonly<{
      targets?: readonly QualifiedProviderAccountUsagePersistenceTarget[];
      confirmation?: ProviderAccountUsagePersistenceConfirmation;
    }>,
  ): Promise<
    | Readonly<{ status: 'enqueued'; enqueue: 'accepted' | 'coalesced' }>
    | Readonly<{ status: 'already_persisted'; reason: string }>
    | Readonly<{ status: 'not_persisted'; reason: 'no_current_qualified_source' | SuppressionReason }>
  >;
  flush(timeoutMs: number): Promise<void>;
  dispose(): void;
}>;

/** Existing daemon reconnect flush, supplied by its retained exact Session custody. */
export async function flushProviderAccountUsagePersistenceForTrackedSessions(input: Readonly<{
  ownedScheduler: ProviderAccountUsagePersistenceScheduler;
  trackedSessions: Iterable<Readonly<{ happySessionId?: string | null }>>;
  withSessionAccountContext: <T>(sessionId: string | null, operation: (context: Pick<RequesterSessionRuntimeContext, 'providerAccountUsagePersistence'> | null) => Promise<T>) => Promise<T>;
  timeoutMs: number;
}>): Promise<void> {
  const flushes = new Map<ProviderAccountUsagePersistenceScheduler, Promise<void>>();
  const flushScheduler = (scheduler: ProviderAccountUsagePersistenceScheduler) => {
    let flush = flushes.get(scheduler);
    if (!flush) {
      flush = scheduler.flush(input.timeoutMs);
      flushes.set(scheduler, flush);
    }
    return flush;
  };
  await Promise.all([flushScheduler(input.ownedScheduler), ...[...input.trackedSessions].map(async tracked => {
    if (!tracked.happySessionId) return;
    let flush: Promise<void> | undefined;
    try {
      await input.withSessionAccountContext(tracked.happySessionId, async context => {
        if (!context) return;
        flush = flushScheduler(context.providerAccountUsagePersistence);
        // Retain requester ownership until the write settles. Propagate a flush
        // failure below, outside the lost-custody acquisition catch.
        await flush.catch(() => undefined);
      });
    } catch {
      // Lost requester custody is not ordinary Account authority. Other retained
      // schedulers still reconnect, and each requester checks currentness at write.
    }
    await flush;
  })]);
}

function deriveProviderAccountUsageStatus(
  snapshot: ProviderAccountUsageSnapshotV1,
): 'ok' | 'unavailable' | 'estimated' | 'error' {
  if (snapshot.state === 'error_last_known_good') return 'error';
  const meters = Array.isArray(snapshot.meters) ? snapshot.meters : [];
  if (meters.length === 0) return 'ok';
  const statuses = meters.map((meter) => meter.status);
  if (statuses.every((status) => status === 'unavailable')) return 'unavailable';
  if (statuses.some((status) => status === 'estimated')) return 'estimated';
  return 'ok';
}

function qualifiedTargetPersistenceKey({
  source, expectedCredentialRevision, expectedConfigurationRevision,
}: QualifiedProviderAccountUsagePersistenceTarget): string {
  return JSON.stringify([
    qualifiedTargetSourceKey(source),
    source.bindingKind === 'group_member'
      ? source.groupGeneration ?? null
      : null,
    expectedCredentialRevision,
    expectedConfigurationRevision,
  ]);
}

function qualifiedTargetSourceKey(source: QualifiedConnectedServiceUsageSourceV4): string {
  return JSON.stringify([
    buildQualifiedConnectedAccountLocalSubjectId(source.ref),
    source.bindingKind,
    source.bindingKind === 'group_member' ? source.groupId : null,
  ]);
}

function normalizeExpectedConfigurationRevision(
  value: unknown,
): string | null {
  if (value === null) return null;
  if (typeof value === 'string') return value;
  throw new Error('Qualified provider account usage configuration revision is invalid');
}

function normalizePersistenceTargets(
  options: Readonly<{
    targets?: readonly QualifiedProviderAccountUsagePersistenceTarget[];
  }> | undefined,
): ReadonlyMap<string, QualifiedProviderAccountUsagePersistenceTarget> {
  const byKey = new Map<string, QualifiedProviderAccountUsagePersistenceTarget>();
  for (const rawTarget of options?.targets ?? []) {
    const source = QualifiedConnectedServiceUsageSourceV4Schema.parse(
      rawTarget.source,
    );
    const expectedCredentialRevision =
      ConnectedServiceCredentialRevisionV1Schema.parse(
        rawTarget.expectedCredentialRevision,
      );
    const expectedConfigurationRevision = normalizeExpectedConfigurationRevision(
      rawTarget.expectedConfigurationRevision,
    );
    const target: QualifiedProviderAccountUsagePersistenceTarget = {
      source,
      expectedCredentialRevision,
      expectedConfigurationRevision,
    };
    byKey.set(qualifiedTargetPersistenceKey(target), target);
  }
  return byKey;
}

function resolveFingerprintKey(params: Readonly<{
  fingerprintKey?: ProviderAccountUsageFingerprintKey;
  credentials: StoredCredentials;
  serverScope?: string;
  accountScope?: string;
}>): ProviderAccountUsageFingerprintKey {
  if (params.fingerprintKey) return params.fingerprintKey;
  return deriveProviderAccountUsageFingerprintKey({
    credentials: params.credentials,
    serverScope: params.serverScope ?? 'active-server',
    accountScope: params.accountScope ?? 'active-account',
  });
}

export function createProviderAccountUsagePersistenceScheduler(params: Readonly<{
  resolveAccountStorage?: typeof resolveCliAccountContentStorageContext;
  currentnessRequest?: Parameters<typeof resolveCliAccountContentStorageContext>[0]['request'];
  credentials: StoredCredentials;
  now: () => number;
  fingerprintKey?: ProviderAccountUsageFingerprintKey;
  randomBytes?: (length: number) => Uint8Array;
  serverScope?: string;
  accountScope?: string;
  minFreshnessMs?: number;
  writeQualifiedProviderAccountUsage?: typeof writeQualifiedProviderAccountUsageV4;
  resolveDaySummaryMaintenance?: () => UsageDaySummaryMaintenance | undefined;
}>): ProviderAccountUsagePersistenceScheduler {
  const fingerprintKey = resolveFingerprintKey(params);
  const minFreshnessMs = Math.max(
    0,
    Math.trunc(
      params.minFreshnessMs
        ?? DEFAULT_CONNECTED_SERVICE_QUOTA_FRESHNESS_MS,
    ),
  );
  const committedBySource = new Map<string, Readonly<{
    persistenceKey: string;
    writeOrder: number;
    material: QuotaPersistenceMaterialState & Readonly<{ subscription?: ProviderAccountSubscriptionV1 }>;
  }>>();
  let writeOrder = 0;
  let disposed = false;
  const readCommittedMaterial = (sourceKey: string, persistenceKey: string) => {
    const committed = committedBySource.get(sourceKey);
    return committed?.persistenceKey === persistenceKey ? committed.material : undefined;
  };
  const writeProviderAccountUsage =
    params.writeQualifiedProviderAccountUsage
    ?? writeQualifiedProviderAccountUsageV4;

  const confirmationsByKey = new Map<string, Map<string, () => void>>();
  function confirmPersisted(persistenceKey: string): void {
    const confirmations = confirmationsByKey.get(persistenceKey);
    confirmationsByKey.delete(persistenceKey);
    if (confirmations) {
      for (const confirm of confirmations.values()) confirm();
    }
  }

  let standaloneMaintenance: ReturnType<typeof createProviderAccountUsageDaySummaryAdmission> | undefined;
  async function persistPayload(
    persistenceKey: string,
    payload: ProviderAccountUsagePersistencePayload,
  ): Promise<void> {
    // An identical observation can enter the latest-work queue while the
    // preceding HTTP write is still pending. Reconcile with its committed
    // result before sealing or sending that queued payload.
    const previous = readCommittedMaterial(payload.sourceKey, persistenceKey);
    const subscription = mergeProviderAccountSubscription(previous?.subscription, payload.snapshot.subscription);
    const snapshot = subscription === payload.snapshot.subscription ? payload.snapshot : { ...payload.snapshot, subscription };
    const materialFingerprint = snapshot === payload.snapshot ? payload.materialFingerprint
      : computeProviderAccountUsageSnapshotFingerprint(snapshot, fingerprintKey);
    payload = { ...payload, snapshot, materialFingerprint, materialState: { ...payload.materialState, fingerprint: materialFingerprint } };
    const decision = shouldPersistQuotaSnapshot({ previous: previous ?? null, next: payload.materialState,
      nowMs: Math.max(0, Math.trunc(params.now())), minFreshnessMs });
    if (!decision.persist && !(decision.reason === 'unchanged_fresh'
      && JSON.stringify(subscription) !== JSON.stringify(previous?.subscription))) {
      if (previous) confirmPersisted(persistenceKey);
      return;
    }
    const storage = await (params.resolveAccountStorage ?? resolveCliAccountContentStorageContext)({
      credentials: params.credentials, usage: 'fresh-authority', request: params.currentnessRequest,
    });
    const accountMode = storage.mode;
    const write = {
      source: payload.target.source,
      expectedCredentialRevision: payload.target.expectedCredentialRevision,
      expectedConfigurationRevision:
        payload.target.expectedConfigurationRevision,
      recordId: payload.snapshot.recordId,
      recordKey: payload.snapshot.recordKey,
      payloadMode: accountMode === 'plain'
        ? 'plain_json_v1' as const
        : 'sealed_account_scoped_v1' as const,
      status: payload.status,
      ...(storage.mode === 'plain'
        ? { snapshot: payload.snapshot }
        : {
            sealedPayload: sealProviderAccountUsageSnapshot({
                material: storage.material,
                writePolicy: storage.admittedWritePolicy,
                snapshot: payload.snapshot,
                randomBytes: params.randomBytes
                  ?? (() => {
                    throw new Error(
                      'Provider account usage sealed persistence requires randomBytes',
                    );
                  }),
            }),
          }),
      fetchedAt: payload.snapshot.fetchedAtMs,
      staleAfterMs: payload.snapshot.staleAfterMs,
      metadata: { materialFingerprint: payload.materialFingerprint },
    };
    const order = ++writeOrder;
    await persistProviderAccountUsageWithDaySummaries({ token: params.credentials.token, write, writer: writeProviderAccountUsage,
      daySummaryMaintenance: params.resolveDaySummaryMaintenance?.() ?? (standaloneMaintenance ??= createProviderAccountUsageDaySummaryAdmission()).maintain,
      nowMs: params.now(), randomBytes: params.randomBytes,
      // Shared summary maintenance compares every producer's admitted rule, plain Accounts included.
      material: storage.material ?? undefined, writePolicy: storage.admittedWritePolicy,
      readPredecessorHistory: storage.readPredecessorHistory });
    // Different bases may write concurrently. A slow older response must not replace newer accepted material.
    if (!disposed && (committedBySource.get(payload.sourceKey)?.writeOrder ?? 0) < order) {
      committedBySource.set(payload.sourceKey, { persistenceKey, writeOrder: order,
        material: { ...payload.materialState, ...(payload.snapshot.subscription ? { subscription: payload.snapshot.subscription } : {}) } });
    }
    confirmPersisted(persistenceKey);
  }

  const scheduler = createConnectedServiceQuotaPersistenceScheduler<
    string,
    ProviderAccountUsagePersistencePayload
  >({
    run: persistPayload,
    maxConcurrent: 2,
    minKeyIntervalMs: 0,
    backoff: createQuotaPersistenceBackoff({ now: params.now }),
    now: params.now,
    shouldRetry: (error) =>
      !(error instanceof QualifiedConnectedAccountCompatibilityError)
      && !(error instanceof ProviderAccountUsageSourceLinkError)
      && readHttpStatus(error) !== 409,
    shouldPauseAfterFailure: (error) =>
      !(error instanceof QualifiedConnectedAccountCompatibilityError)
      && !(error instanceof ProviderAccountUsageSourceLinkError)
      && readHttpStatus(error) !== 409,
    onKeyDrained: key => { confirmationsByKey.delete(key); },
  });

  return {
    recordInBandSnapshot: async (inputSnapshot, options) => {
      const snapshot = ProviderAccountUsageSnapshotV1Schema.parse(inputSnapshot);
      const targets = normalizePersistenceTargets(options);
      if (targets.size === 0) {
        return {
          status: 'not_persisted' as const,
          reason: 'no_current_qualified_source' as const,
        };
      }
      const status = deriveProviderAccountUsageStatus(snapshot);
      const inputMaterialFingerprint = computeProviderAccountUsageSnapshotFingerprint(snapshot, fingerprintKey);
      let accepted = false;
      let coalesced = false;
      let lastSuppressionReason: SuppressionReason = 'unchanged_fresh';
      let confirmedSuppressionReason: SuppressionReason | null = null;
      const confirmation = options?.confirmation;
      let confirmed = false;
      // One successful qualified write proves the record for this observation.
      const confirmOnce = () => {
        if (confirmed) return;
        confirmed = true;
        confirmation?.onPersisted();
      };
      for (const [targetKey, target] of targets) {
        const persistenceKey = `${snapshot.recordId}\u0000${targetKey}`;
        const sourceKey = qualifiedTargetSourceKey(target.source);
        const previous = readCommittedMaterial(sourceKey, persistenceKey);
        const subscription = mergeProviderAccountSubscription(previous?.subscription, snapshot.subscription);
        const mergedSnapshot = subscription === snapshot.subscription ? snapshot : { ...snapshot, subscription };
        const materialFingerprint = mergedSnapshot === snapshot ? inputMaterialFingerprint : computeProviderAccountUsageSnapshotFingerprint(mergedSnapshot, fingerprintKey);
        const materialState: QuotaPersistenceMaterialState = { fingerprint: materialFingerprint, fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs, status };
        // Publish independently advanced facets without changing the material
        // fingerprint used by the accepted history owner.
        const subscriptionAdvanced = JSON.stringify(subscription) !== JSON.stringify(previous?.subscription);
        const decision = shouldPersistQuotaSnapshot({
          previous: previous ?? null,
          next: materialState,
          nowMs: Math.max(0, Math.trunc(params.now())),
          minFreshnessMs,
        });
        if (!decision.persist && !(decision.reason === 'unchanged_fresh' && subscriptionAdvanced)) {
          lastSuppressionReason = decision.reason;
          if (previous) confirmedSuppressionReason = decision.reason;
          continue;
        }
        const enqueue = scheduler.enqueue(persistenceKey, {
          sourceKey,
          snapshot: mergedSnapshot,
          target,
          status,
          materialFingerprint,
          materialState,
        });
        if (enqueue.type === 'accepted') accepted = true;
        if (enqueue.type === 'coalesced') coalesced = true;
        if (enqueue.type === 'suppressed') {
          throw new Error(
            `provider_account_usage_persistence_${enqueue.reason}`,
          );
        }
        if (confirmation) {
          const confirmations = confirmationsByKey.get(persistenceKey) ?? new Map<string, () => void>();
          confirmations.set(confirmation.sessionId, confirmOnce);
          confirmationsByKey.set(persistenceKey, confirmations);
        }
      }
      if (accepted || coalesced) {
        return {
          status: 'enqueued' as const,
          enqueue: accepted ? 'accepted' as const : 'coalesced' as const,
        };
      }
      if (confirmedSuppressionReason === null) {
        return { status: 'not_persisted', reason: lastSuppressionReason };
      }
      confirmOnce();
      return {
        status: 'already_persisted' as const,
        reason: confirmedSuppressionReason,
      };
    },
    flush: async (timeoutMs) => {
      await scheduler.flushAll(timeoutMs);
    },
    dispose: () => {
      disposed = true;
      committedBySource.clear();
      confirmationsByKey.clear();
      scheduler.dispose();
    },
  };
}
