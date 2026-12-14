import {
  ConnectedServiceUsageSourceV1Schema,
  getProviderAccountUsageRefreshErrorAt,
  compareConnectedServiceQuotaObservationRecency,
  isConnectedServiceQuotaObservationAtOrBeforeNow,
  ProviderAccountUsageRecordIdSchema,
  ProviderAccountUsageSnapshotV1Schema,
  sealProviderAccountUsageSnapshot,
  splitProviderAccountUsageSubscription,
  type ConnectedServiceUsageSourceV1,
  type ProviderAccountUsageRecordId,
  type ProviderAccountUsageSnapshotV1,
  type ProviderAccountUsageSourceLinkOutcome,
  type SealedProviderAccountUsageSnapshotV1,
} from '@happier-dev/protocol';

import { logger } from '@/ui/logger';

import { requireEncryptionCredentials, type Credentials } from '@/persistence';

import { createConnectedServiceQuotaPersistenceScheduler } from '../quotas/createConnectedServiceQuotaPersistenceScheduler';
import {
  computeProviderAccountUsageSnapshotFingerprint,
  deriveProviderAccountUsageFingerprintKey,
  type ProviderAccountUsageFingerprintKey,
} from './fingerprint';

const DEFAULT_PROVIDER_ACCOUNT_USAGE_PERSISTENCE_MIN_FRESHNESS_MS = 60_000;

export type ProviderAccountUsagePersistenceStatus = 'ok' | 'unavailable' | 'estimated' | 'error';

export type ProviderAccountUsagePersistenceMetadata = Readonly<{
  fetchedAt: number;
  staleAfterMs: number;
  status: ProviderAccountUsagePersistenceStatus;
  materialFingerprint?: string;
  refreshErrorAt?: number;
}>;

export type ProviderAccountUsageApi = Readonly<{
  getAccountEncryptionMode: () => Promise<'plain' | 'e2ee' | 'unknown'>;
  registerProviderAccountUsageSnapshotPlain?: (args: Readonly<{
    recordId: ProviderAccountUsageRecordId;
    source?: ConnectedServiceUsageSourceV1;
    content: { t: 'plain'; v: ProviderAccountUsageSnapshotV1 };
    metadata: ProviderAccountUsagePersistenceMetadata;
  }>) => Promise<void | ProviderAccountUsageSourceLinkOutcome>;
  registerProviderAccountUsageSnapshotSealed?: (args: Readonly<{
    recordId: ProviderAccountUsageRecordId;
    recordKey: ProviderAccountUsageSnapshotV1['recordKey'];
    source?: ConnectedServiceUsageSourceV1;
    sealed: SealedProviderAccountUsageSnapshotV1;
    metadata: ProviderAccountUsagePersistenceMetadata;
  }>) => Promise<void | ProviderAccountUsageSourceLinkOutcome>;
}>;

type ProviderAccountUsagePersistenceMaterialState = Readonly<{
  fingerprint: string;
  fetchedAt: number;
  status: ProviderAccountUsagePersistenceStatus;
}>;

type ProviderAccountUsagePersistencePayload = Readonly<{
  recordId: ProviderAccountUsageRecordId;
  snapshot: ProviderAccountUsageSnapshotV1;
  source?: ConnectedServiceUsageSourceV1;
  status: ProviderAccountUsagePersistenceStatus;
  materialFingerprint: string;
  materialState: ProviderAccountUsagePersistenceMaterialState;
}>;

export type ProviderAccountUsageInBandSnapshotOptions = Readonly<{
  /** An explicit provider query can acknowledge freshness with unchanged values. */
  forceFreshness?: boolean;
  source?: ConnectedServiceUsageSourceV1;
  sources?: readonly ConnectedServiceUsageSourceV1[];
}> & (
  | Readonly<{ confirmationKey?: never; confirmationSource?: never; onPersisted?: never; onConfirmationQueued?: never }>
  | Readonly<{
    confirmationKey: string;
    confirmationSource?: ConnectedServiceUsageSourceV1;
    /**
     * Confirms a queued write after it lands on the relay. A source-specific confirmation
     * waits for the matching observation on that source.
     */
    onPersisted: () => void;
    /** Keeps retrying the same queued observation while confirmation is outstanding. */
    onConfirmationQueued?: (resume: () => boolean) => void;
  }>
);

export type ProviderAccountUsagePersistenceScheduler = Readonly<{
  recordInBandSnapshot(
    snapshot: ProviderAccountUsageSnapshotV1,
    options?: ProviderAccountUsageInBandSnapshotOptions,
  ): Promise<
    | Readonly<{ status: 'enqueued'; enqueue: 'accepted' | 'coalesced' }>
    | Readonly<{ status: 'already_persisted'; reason: string }>
    | Readonly<{ status: 'not_persisted'; reason: string }>
  >;
  flush(timeoutMs: number): Promise<unknown>;
  dispose(): void;
}>;

function normalizeNonNegativeInteger(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

export function buildProviderAccountUsageSnapshotRoute(params: Readonly<{
  version: 'v2' | 'v3';
  recordId: string;
}>): string {
  const recordId = ProviderAccountUsageRecordIdSchema.parse(params.recordId);
  return `/${params.version}/connect/provider-account-usage/${encodeURIComponent(recordId)}`;
}

export function deriveProviderAccountUsageStatus(snapshot: ProviderAccountUsageSnapshotV1): ProviderAccountUsagePersistenceStatus {
  if (snapshot.state === 'error_last_known_good') return 'error';
  if (snapshot.meters.length === 0) return 'ok';
  const statuses = snapshot.meters.map((meter) => meter.status);
  if (statuses.every((status) => status === 'unavailable')) return 'unavailable';
  if (statuses.some((status) => status === 'estimated')) return 'estimated';
  return 'ok';
}

function sourcePersistenceKey(source: ConnectedServiceUsageSourceV1 | undefined): string {
  if (!source) return 'record';
  if (source.bindingKind === 'group_member') {
    return JSON.stringify([
      'group_member',
      source.serviceId,
      source.profileId,
      source.groupId ?? '',
      source.groupGeneration ?? null,
    ]);
  }
  return JSON.stringify(['profile', source.serviceId, source.profileId]);
}

function normalizePersistenceSources(
  options: ProviderAccountUsageInBandSnapshotOptions | undefined,
): readonly (ConnectedServiceUsageSourceV1 | undefined)[] {
  const sources = [
    ...(options?.source ? [options.source] : []),
    ...(options?.sources ?? []),
  ];
  if (sources.length === 0) return [undefined];

  const byKey = new Map<string, ConnectedServiceUsageSourceV1>();
  for (const source of sources) {
    const parsed = ConnectedServiceUsageSourceV1Schema.parse(source);
    byKey.set(sourcePersistenceKey(parsed), parsed);
  }
  return [...byKey.values()];
}

function shouldPersistProviderAccountUsageSnapshot(input: Readonly<{
  previous: ProviderAccountUsagePersistenceMaterialState | null;
  next: ProviderAccountUsagePersistenceMaterialState;
  minFreshnessMs: number;
  nowMs: number;
}>): Readonly<{ persist: boolean; reason: string }> {
  if (!isConnectedServiceQuotaObservationAtOrBeforeNow({
    observedAtMs: input.next.fetchedAt,
    nowMs: input.nowMs,
  })) return { persist: false, reason: 'future' };
  if (!input.previous) return { persist: true, reason: 'first_snapshot' };
  const recency = compareConnectedServiceQuotaObservationRecency({
    existingObservedAtMs: input.previous.fetchedAt,
    incomingObservedAtMs: input.next.fetchedAt,
    nowMs: input.nowMs,
  });
  if (recency === 'incoming_older') return { persist: false, reason: 'stale' };
  if (!isConnectedServiceQuotaObservationAtOrBeforeNow({
    observedAtMs: input.previous.fetchedAt,
    nowMs: input.nowMs,
  })) return { persist: true, reason: 'clock_recovered' };
  if (input.next.status !== input.previous.status) return { persist: true, reason: 'status' };
  if (input.next.fingerprint !== input.previous.fingerprint) return { persist: true, reason: 'fingerprint' };
  if (input.next.fetchedAt - input.previous.fetchedAt >= input.minFreshnessMs) {
    return { persist: true, reason: 'freshness' };
  }
  return { persist: false, reason: 'unchanged' };
}

function resolveFingerprintKey(params: Readonly<{
  fingerprintKey?: ProviderAccountUsageFingerprintKey;
  credentials?: Credentials;
  serverScope?: string;
  accountScope?: string;
}>): ProviderAccountUsageFingerprintKey {
  if (params.fingerprintKey) return params.fingerprintKey;
  if (!params.credentials) {
    throw new Error('Provider account usage persistence requires credentials or a fingerprint key');
  }
  return deriveProviderAccountUsageFingerprintKey({
    credentials: params.credentials,
    serverScope: params.serverScope ?? 'active-server',
    accountScope: params.accountScope ?? 'active-account',
  });
}

export function createProviderAccountUsagePersistenceScheduler(params: Readonly<{
  api: ProviderAccountUsageApi;
  now: () => number;
  fingerprintKey?: ProviderAccountUsageFingerprintKey;
  credentials?: Credentials;
  randomBytes?: (length: number) => Uint8Array;
  serverScope?: string;
  accountScope?: string;
  minFreshnessMs?: number;
  isSubscriptionEnabled?: () => boolean;
}>): ProviderAccountUsagePersistenceScheduler {
  const fingerprintKey = resolveFingerprintKey(params);
  const minFreshnessMs = normalizeNonNegativeInteger(
    params.minFreshnessMs ?? DEFAULT_PROVIDER_ACCOUNT_USAGE_PERSISTENCE_MIN_FRESHNESS_MS,
  );
  const stateByPersistenceKey = new Map<string, ProviderAccountUsagePersistenceMaterialState>();

  async function persistPayload(payload: ProviderAccountUsagePersistencePayload): Promise<void | ProviderAccountUsageSourceLinkOutcome> {
    const accountMode = await params.api.getAccountEncryptionMode();
    const metadata: ProviderAccountUsagePersistenceMetadata = {
      fetchedAt: payload.snapshot.fetchedAtMs,
      staleAfterMs: payload.snapshot.staleAfterMs,
      status: payload.status,
      materialFingerprint: payload.materialFingerprint,
    };

    if (accountMode === 'plain' && params.api.registerProviderAccountUsageSnapshotPlain) {
      const source = await params.api.registerProviderAccountUsageSnapshotPlain({
        recordId: payload.recordId,
        ...(payload.source ? { source: payload.source } : {}),
        content: { t: 'plain', v: payload.snapshot },
        metadata,
      });
      return source;
    }

    if (accountMode !== 'e2ee' || !params.api.registerProviderAccountUsageSnapshotSealed) {
      throw new Error('Provider account usage persistence route unavailable for account mode');
    }
    if (!params.credentials || !params.randomBytes) {
      throw new Error('Provider account usage sealed persistence requires credentials and randomBytes');
    }

    requireEncryptionCredentials(params.credentials);
    const material = params.credentials.encryption.type === 'legacy'
      ? { type: 'legacy' as const, secret: params.credentials.encryption.secret }
      : { type: 'dataKey' as const, machineKey: params.credentials.encryption.machineKey };
    const sealed = sealProviderAccountUsageSnapshot({
      material,
      snapshot: payload.snapshot,
      randomBytes: params.randomBytes,
    });
    const refreshErrorAt = getProviderAccountUsageRefreshErrorAt(payload.snapshot);
    const source = await params.api.registerProviderAccountUsageSnapshotSealed({
      recordId: payload.recordId,
      recordKey: payload.snapshot.recordKey,
      ...(payload.source ? { source: payload.source } : {}),
      sealed,
      // Released V3 plain metadata is strict. V2 sealed metadata is additive; plain
      // servers derive failure completion from the already-supported snapshot diagnostics.
      metadata: { ...metadata, ...(refreshErrorAt !== undefined ? { refreshErrorAt } : {}) },
    });
    return source;
  }

  // Existence checks can share any write for the key. A refresh outcome must
  // be confirmed by its own source write even when work is coalesced.
  type PersistenceConfirmation = Readonly<{
    confirm: () => void;
    material?: ProviderAccountUsagePersistenceMaterialState;
  }>;
  const coversObservation = (persisted: ProviderAccountUsagePersistenceMaterialState, requested: ProviderAccountUsagePersistenceMaterialState) => (
    persisted.fingerprint === requested.fingerprint && persisted.fetchedAt >= requested.fetchedAt
  );
  const persistedCallbacksByKey = new Map<string, Map<string, PersistenceConfirmation>>();
  function releasePersistedCallbacks(key: string, persisted: ProviderAccountUsagePersistenceMaterialState, source: void | ProviderAccountUsageSourceLinkOutcome): void {
    const callbacks = persistedCallbacksByKey.get(key);
    if (!callbacks) return;
    for (const [confirmationKey, { confirm, material }] of callbacks) {
      if (material && !coversObservation(persisted, material)) continue;
      callbacks.delete(confirmationKey);
      if (!material || source?.status !== 'skipped') confirm();
    }
    if (callbacks.size === 0) persistedCallbacksByKey.delete(key);
  }

  const scheduler = createConnectedServiceQuotaPersistenceScheduler<string, ProviderAccountUsagePersistencePayload>({
    run: async (key, payload) => {
      const source = await persistPayload(payload).catch((error: unknown) => {
        // Keep scheduler retries and confirmation callbacks intact while making transport
        // failures observable without logging account identifiers or provider payloads.
        logger.warnFile('[accountUsage] Failed to persist provider account usage; queued for retry');
        throw error;
      });
      if (source?.status !== 'skipped') stateByPersistenceKey.set(key, payload.materialState);
      releasePersistedCallbacks(key, payload.materialState, source);
    },
    maxConcurrent: 2,
    minKeyIntervalMs: 0,
    maxKeys: 500,
    maxKeyAgeMs: 60 * 60_000,
    maxPendingPayloadAgeMs: 10 * 60_000,
    now: params.now,
    onEvent: (event) => {
      // The pending write was discarded (expired or evicted) and will never run.
      if (event.type === 'suppressed' && (event.reason === 'pending_payload_stale' || event.reason === 'max_keys')) {
        persistedCallbacksByKey.delete(event.key);
      }
    },
  });

  return {
    recordInBandSnapshot: async (inputSnapshot, options) => {
      const parsedSnapshot = ProviderAccountUsageSnapshotV1Schema.parse(inputSnapshot);
      const snapshot = params.isSubscriptionEnabled?.() === true
        ? parsedSnapshot
        : splitProviderAccountUsageSubscription(parsedSnapshot).snapshot;
      const status = deriveProviderAccountUsageStatus(snapshot);
      const materialFingerprint = computeProviderAccountUsageSnapshotFingerprint(snapshot, fingerprintKey);
      const materialState: ProviderAccountUsagePersistenceMaterialState = {
        fingerprint: materialFingerprint,
        fetchedAt: snapshot.fetchedAtMs,
        status,
      };
      let accepted = false;
      let coalesced = false;
      let lastSuppressionReason = 'unchanged';
      let confirmedSuppressionReason: string | null = null;
      const onPersisted = options?.onPersisted;
      const confirmationSourceKey = options?.confirmationSource ? sourcePersistenceKey(options.confirmationSource) : null;
      let confirmed = false;
      // One observation may queue a write per source; it is confirmed by the first that lands.
      const confirmOnce = (): void => {
        if (confirmed) return;
        confirmed = true;
        onPersisted?.();
      };
      for (const source of normalizePersistenceSources(options)) {
        const sourceKey = sourcePersistenceKey(source);
        const persistenceKey = `${snapshot.recordId}\u0000${sourceKey}`;
        const confirmsSource = confirmationSourceKey === sourceKey;
        const previous = stateByPersistenceKey.get(persistenceKey) ?? null;
        const decision = shouldPersistProviderAccountUsageSnapshot({
          previous,
          next: materialState,
          minFreshnessMs,
          nowMs: normalizeNonNegativeInteger(params.now()),
        });
        const alreadyCoversObservation = previous && coversObservation(previous, materialState);
        if (!decision.persist && !(decision.reason === 'unchanged' && (options?.forceFreshness || (confirmsSource && !alreadyCoversObservation)))) {
          lastSuppressionReason = decision.reason;
          if (previous) confirmedSuppressionReason = decision.reason;
          if (confirmsSource && alreadyCoversObservation) confirmOnce();
          continue;
        }

        const enqueue = scheduler.enqueue(persistenceKey, {
          recordId: snapshot.recordId,
          snapshot,
          ...(source ? { source } : {}),
          status,
          materialFingerprint,
          materialState,
        });
        if (enqueue.type === 'accepted') accepted = true;
        if (enqueue.type === 'coalesced') coalesced = true;
        if (enqueue.type === 'suppressed') {
          throw new Error(`provider_account_usage_persistence_${enqueue.reason}`);
        }
        if (options?.onPersisted && (confirmationSourceKey === null || confirmsSource)) {
          const callbacks = persistedCallbacksByKey.get(persistenceKey) ?? new Map<string, PersistenceConfirmation>();
          const confirmation = {
            confirm: confirmOnce,
            ...(confirmsSource ? { material: materialState } : {}),
          };
          callbacks.set(options.confirmationKey, confirmation);
          persistedCallbacksByKey.set(persistenceKey, callbacks);
          if (confirmsSource) {
            const confirmationKey = options.confirmationKey;
            options.onConfirmationQueued?.(() => {
              if (persistedCallbacksByKey.get(persistenceKey)?.get(confirmationKey) !== confirmation) return false;
              if (scheduler.resumePendingKey(persistenceKey)) return true;
              callbacks.delete(confirmationKey);
              if (callbacks.size === 0) persistedCallbacksByKey.delete(persistenceKey);
              return false;
            });
          }
        }
      }
      if (accepted || coalesced) {
        return { status: 'enqueued', enqueue: accepted ? 'accepted' : 'coalesced' };
      }
      return confirmedSuppressionReason === null
        ? { status: 'not_persisted', reason: lastSuppressionReason }
        : { status: 'already_persisted', reason: confirmedSuppressionReason };
    },
    flush: async (timeoutMs) => await scheduler.flushAll(timeoutMs),
    dispose: () => {
      persistedCallbacksByKey.clear();
      scheduler.dispose();
    },
  };
}
