import { logger } from '@/ui/logger';
import { isConnectedServiceAccountReadConsented, readActiveConnectedServiceAccountUsageReadSettings } from '../consent/isConnectedServiceAccountReadConsented';
import {
  resolveConnectedServiceAccountUsageReads,
  resolveConnectedServicePoolConsentPolicy,
  type ConnectedServiceAccountUsageReadSettings,
} from '@happier-dev/agents';
import { createHash } from 'node:crypto';
import {
  connectedServiceUsageRequiresOrganizationId,
  buildRecoveryCreditConsumeIdempotencyKey,
  ConnectedServiceIdSchema,
  ConnectedServiceCredentialRecordV1Schema,
  ConnectedServiceCredentialRevisionV1Schema,
  ConnectedServiceQuotaSnapshotV1Schema,
  readConnectedServiceCredentialRevisionBoundaryV1,
  ConnectedServiceUsageSourceV1Schema,
  isConnectedServiceQuotaObservationFresh,
  isProviderAccountUsageOrganizationContextMatch,
  isProviderAccountUsageRefreshRequestSettled,
  compareConnectedServiceQuotaObservationRecency,
  isConnectedServiceCredentialHealthStatusUsable,
  type ConnectedServiceAuthGroupRuntimeStatePatchRequestV1,
  type ConnectedServiceAuthGroupV1,
  openConnectedServiceCredentialCiphertext,
  openConnectedServiceQuotaSnapshotCiphertext,
  openSealedProviderAccountUsageSnapshot,
  ProviderAccountUsageDiagnosticV1Schema,
  projectProviderAccountUsageSnapshotToConnectedServiceQuotaSnapshotV1,
  sealProviderAccountUsageSnapshot,
  splitProviderAccountUsageSubscription,
  type ConnectedServiceCredentialHealthV1,
  type ConnectedServiceCredentialHealthStatusV1,
  type ConnectedServiceCredentialRecordV1,
  type ConnectedServiceCredentialRevisionV1,
  type ConnectedServiceId,
  type ConnectedServiceUsageSourceV1,
  type ProviderAccountUsageRecordKeyV1,
  type ProviderAccountUsageSnapshotV1,
  type ProviderAccountUsageDiagnosticV1,
  type ProviderAccountSubscriptionV1,
  type ConnectedServiceQuotaRecoveryCreditConsumeReceiptV1,
  type ConnectedServiceQuotaSnapshotV1,
} from '@happier-dev/protocol';

import { requireEncryptionCredentials, type Credentials } from '@/persistence';
import { ConnectedServiceAuthGroupRuntimeStateRevisionConflictError } from '@/api/connectedServices/connectedServiceCredentialApi';
import { assertConnectedServiceCredentialRecordBinding } from '@/cloud/connectedServices/resolveConnectedServiceCredentials';
import {
  invalidateConnectedServiceAccountMode,
  resolveConnectedServiceAccountMode,
  type ConnectedServiceAccountMode,
} from '@/cloud/connectedServices/resolveConnectedServiceAccountMode';
import {
  createKeyedBackoffTracker,
} from '@/api/connection/scheduling';
import {
  classifyDaemonServerWorkError,
  type DaemonServerWorkGate,
  type DaemonServerWorkGateResult,
  type DaemonServerWorkOutcome,
  type DaemonServerWorkScheduler,
} from '@/daemon/serverWork';

import {
  type ConnectedServiceChildSelection,
} from '../connectedServiceChildEnvironment';
import { ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore } from '../accountGroups/quotas/ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore';
import {
  normalizeConnectedServiceAuthGroupPolicy,
} from '../accountGroups/switching/buildConnectedServiceAuthGroupSwitchState';
import {
  buildConnectedServiceAuthGroupSwitchStateFromAccountUsage,
  resolveAccountUsageSnapshotsByGroupProfile,
  type AccountUsageStoreForAuthGroupSwitchState,
  type ConnectedServiceUsageSourceRecordRef,
} from '../accountGroups/switching/buildConnectedServiceAuthGroupSwitchStateFromAccountUsage';
import {
  selectConnectedServiceAuthGroupCandidate,
  resolveConnectedServiceAuthGroupPriorityPrimaryProfileId,
  resolveConnectedServiceAuthGroupSoftSwitchSourceEvidence,
  type ConnectedServiceAuthGroupMemberRuntimeState,
} from '../accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import {
  logMemberRuntimeStatePositiveEvidenceClear,
  reconcileMemberRuntimeStateWithFreshQuotaEvidence,
} from '../accountGroups/memberRuntimeState';
import {
  ConnectedServiceQuotaFetchError,
  type ConnectedServiceQuotaFetcher,
  type ConnectedServiceQuotaFetchErrorCode,
  type ConnectedServiceSubscriptionFetcher,
} from './types';
import {
  buildQuotaPersistenceKey,
  resolveQuotaPersistenceAccountScope,
  type QuotaPersistenceAccountScope,
} from './quotaPersistenceKey';
import {
  computeQuotaSnapshotFingerprint,
  deriveQuotaSnapshotFingerprintHmacKey,
} from './quotaSnapshotFingerprint';
import { shouldPersistQuotaSnapshot, type ShouldPersistQuotaSnapshotStatus } from './shouldPersistQuotaSnapshot';
import {
  createConnectedServiceQuotaPersistenceScheduler,
  type ConnectedServiceQuotaPersistenceFlushResult as InProcessQuotaPersistenceFlushResult,
  type ConnectedServiceQuotaPersistenceScheduler,
} from './createConnectedServiceQuotaPersistenceScheduler';
import {
  reconcileIndexedSameAccountFanoutCandidates,
} from './identity/reconcileIndexedSameAccountFanoutCandidates';
import {
  resolveRuntimeAccountIdentityFanoutMatch,
} from './identity/resolveRuntimeAccountIdentityFanoutMatch';
import {
  persistedSessionAccountIdentityMatchesFailingAccount,
} from './identity/resolvePersistedMaterializationIdentityFanoutMatch';
import { resolveSessionsSharingProviderAccount } from './identity/resolveSessionsSharingProviderAccount';
import {
  requiresExactProviderAccountFanout,
  type ConnectedServiceSameAccountFanoutStrategy,
} from './identity/providerFanoutStrategy';
import type {
  PersistedSessionAccountIdentityReader,
  ReconciledRuntimeAccountIdentityEntry,
  RuntimeAccountIdentityEntry,
  RuntimeAccountIdentityProbeResult,
  RuntimeAccountIdentityRecordInput,
  RuntimeAccountIdentityRecordResult,
  RuntimeAccountIdentitySelection,
  RuntimeAccountIdentitySelectionInput,
  RuntimeAccountIdentitySource,
} from './identity/runtimeAccountIdentityTypes';
import {
  resolveQuotaProbeFreshProof,
  type QuotaProbeAppliedIdentity,
  type QuotaProbeFreshProofResult,
} from './proof/quotaProbeFreshProof';
import type { ConnectedServiceRuntimeAuthApplyCapability } from '../credentials/lifecycleTypes';
import type { ConnectedServiceQuotaCredentialRefreshOutcome } from '../refresh/refreshTypes';
import { computeConnectedServiceAccessTokenFingerprint } from '../refresh/credentialFreshness/tokenFingerprint';
import {
  runtimeAuthApplyRequiresLiveIdentityProbe,
} from '../accountGroups/switching/predictiveSoftSwitchPolicy';
import {
  buildConnectedServiceAuthGroupCommittedGenerationFact,
  buildConnectedServiceAuthGroupTargetEpochIdentity,
  type ConnectedServiceAuthGroupCommittedGenerationFact,
} from '../sessionAuthSwitch/connectedServiceAuthSwitchOutcome';
import type { ConnectedServiceAuthGroupGenerationConsumptionOutcome } from '../accountGroups/generation/ConnectedServiceAuthGroupGenerationConsumer';
import { hasExactAcceptedConnectedServiceTargetAdoptionProof } from '../accountTransitions/acceptedConnectedServiceAccountVerification';
import {
  ConnectedServiceRuntimeRegistry,
  type ConnectedServiceRuntimeQuotaTarget,
} from '../runtimeRegistry/registry';
import type { ProviderAccountUsageStore } from '../accountUsage/store';
import { deriveProviderAccountUsageStatus, type ProviderAccountUsagePersistenceScheduler } from '../accountUsage/persistence';
import {
  evaluateConnectedServiceAuthGroupQuotaLifecycle,
  type ConnectedServiceAuthGroupQuotaLifecycleState,
} from '../accountGroups/quotas/lifecycle';
import {
  buildProviderAccountUsageSnapshotFromConnectedServiceQuotaObservation,
  isRuntimeConnectedServiceQuotaSource,
} from '../accountUsage/fromConnectedServiceQuotaObservation';
import {
  authorizeProviderAccountUsageObservation,
  canRecordProviderAccountUsageSourceLinks,
  type ProviderAccountUsageRecordIdPublisher,
} from '../accountUsage/record';
import { computeProviderAccountUsageSnapshotFingerprint } from '../accountUsage/fingerprint';
import { recordFetchedQuotaSnapshotAsAccountUsage } from './accountUsage/recordFetchedQuotaSnapshotAsAccountUsage';

import {
  annotateSnapshotAsStale,
  buildConnectedServiceUsageSourceKey,
  buildCredentialRecordForQuotaFetcher,
  buildQuotaAuthFailureCredentialHealth,
  DaemonServerWorkQuotaPersistenceError,
  DEFAULT_QUOTA_PERSISTENCE_MIN_FRESHNESS_REFRESH_MS,
  defaultSleepMs,
  deriveQuotaSnapshotStatus,
  extractActiveBindings,
  activeBindingMatchesRuntimeIdentity,
  isRecord,
  isQuotaUnknownFallbackSnapshot,
  isQuotaAuthFailure,
  normalizeConnectedServiceQuotaGeneration,
  QUOTA_AUTH_FAILURE_INCONCLUSIVE_PROBE_LIMIT,
  QUOTA_AUTH_FAILURE_REAUTH_CONSECUTIVE_FAILURES,
  readCredentialAccountIdentity,
  readFiniteNonNegativeMs,
  readQuotaRetryAfterMs,
  SAME_ACCOUNT_FANOUT_RESET_BUCKET_MS,
  shouldProbeCredentialRefreshForQuotaFailure,
  trimConnectedServiceQuotaString,
  UnknownAccountModeQuotaPersistenceError,
  type AccountUsageStoreForQuotaPolicy,
  type ActiveConnectedServiceBinding,
  type ActiveGroupQuotaSwitchTarget,
  type ActiveSameAccountFanoutCandidate,
  type AuthGroupSwitchCoordinator,
  type ConnectedServiceInBandQuotaSnapshotRecordResult,
  type ConnectedServiceQuotaCoordinatorDiagnostic,
  type ConnectedServiceQuotaGroupContext,
  type ConnectedServiceQuotaLifecycleListener,
  type ConnectedServiceQuotaLifecycleTransition,
  type ConnectedServiceQuotaPersistenceFlushResult,
  type ConnectedServiceQuotaRecoveryCreditConsumeResult,
  type ConnectedServiceQuotaSoftSwitchPolicyGuard,
  type ConnectedServiceRuntimeAuthApplyCapabilityResolver,
  type ConnectedServiceSameAccountFanoutStrategyResolver,
  type ConnectedServicesBindingsV1Like,
  type ExistingQuotaSnapshotResponse,
  type FailureState,
  type GroupSwitchTargetEligibility,
  type InBandQuotaPersistencePayload,
  type PersistedInBandQuotaState,
  type ProfileHealthByServiceId,
  type QuotaApi,
  type QuotaWorkPhase,
  type ReconciledColdSameAccountFanoutCandidates,
  type ResolvedExistingQuotaSnapshot,
  type ResolvedQuotaStorageMode,
  type ResolvedQuotaCredential,
  type RefreshConnectedServiceCredentialForQuota,
  type RuntimeAccountIdentityReader,
  type SameAccountFanoutDecisionTrace,
  type SameAccountFanoutProofSource,
  type SoftSwitchPolicyGuardResult,
} from './coordinator/support';

export type ConsumeCommittedAuthGroupGeneration = (input: Readonly<{
  committedGeneration: ConnectedServiceAuthGroupCommittedGenerationFact;
  switchReason: 'pre_turn_group_policy' | 'automatic_runtime_failure';
  sessions: ReadonlyArray<Readonly<{
    sessionId: string;
    activity: 'live';
    fromProfileId: string | null;
  }>>;
  executionAuthority: 'runtime_recovery';
}>) => Promise<Readonly<{ outcome: ConnectedServiceAuthGroupGenerationConsumptionOutcome }>>;

export type {
  ConnectedServiceInBandQuotaSnapshotRecordResult,
  ConnectedServiceQuotaCoordinatorDiagnostic,
  ConnectedServiceQuotaLifecycleListener,
  ConnectedServiceQuotaLifecycleTransition,
  ConnectedServiceQuotaPersistenceFlushResult,
  ConnectedServiceQuotaRecoveryCreditConsumeResult,
  ConnectedServiceQuotaSoftSwitchPolicyGuard,
} from './coordinator/support';

export type ConnectedServiceGroupQuotaProbeResult = Readonly<{
  status: 'complete' | 'incomplete';
  requestedProfileCount: number;
  completedProfileCount: number;
  completedProfileIds: ReadonlyArray<string>;
  deferredProfiles?: ReadonlyArray<Readonly<{ profileId: string; retryAtMs: number }>>;
  reason?: 'deadline_exceeded' | 'probe_unavailable';
  retryAtMs?: number;
}>;

type QuotaSnapshotFetchResult =
  | Readonly<{ type: 'timeout' }>
  | Readonly<{ type: 'result'; snapshot: ConnectedServiceQuotaSnapshotV1 | null; verifiedCredentialFingerprint?: string }>;

export const DEFAULT_CONNECTED_SERVICE_QUOTA_FETCH_TIMEOUT_MS = 15_000;
const CONNECTED_SERVICE_GROUP_QUOTA_PROBE_MAX_CONCURRENCY = 4;
const QUOTA_CREDENTIAL_ABORTED = Symbol('quota_credential_aborted');

async function awaitWithAbortSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T | typeof QUOTA_CREDENTIAL_ABORTED> {
  if (!signal) return await promise;
  if (signal.aborted) return QUOTA_CREDENTIAL_ABORTED;
  return await new Promise<T | typeof QUOTA_CREDENTIAL_ABORTED>((resolve, reject) => {
    const onAbort = (): void => {
      signal.removeEventListener('abort', onAbort);
      resolve(QUOTA_CREDENTIAL_ABORTED);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

export type AutomaticQuotaResetContext = Readonly<{ groupId: string; sessionId?: string; providerLimitIds?: ReadonlyArray<string> }>;
export type AutomaticQuotaResetConsumedEvent = AutomaticQuotaResetContext & Readonly<{
  serviceId: ConnectedServiceId;
  profileId: string;
  receipt: ConnectedServiceQuotaRecoveryCreditConsumeReceiptV1;
}>;

type RecoveryCreditConsumeInput = Readonly<{
  serviceId: ConnectedServiceId;
  profileId: string;
  idempotencyKey: string;
  providerCreditId?: string;
  automaticResetContext?: AutomaticQuotaResetContext;
}>;

type RecoveryCreditConsumeInFlight = Readonly<{
  promise: Promise<ConnectedServiceQuotaRecoveryCreditConsumeResult>;
  automaticProviderLimitIds: ReadonlyArray<string> | undefined;
}>;

/** A Session this daemon tracks, with the environment it was launched with when known. */
export type NativeUsageSession = Readonly<{
  sessionId: string;
  agentId: string;
  environmentVariables?: Readonly<Record<string, string>>;
}>;

export class ConnectedServiceQuotasCoordinator {
  private readonly onAutomaticQuotaResetConsumed: ((event: AutomaticQuotaResetConsumedEvent) => Promise<void>) | null;
  private static readonly MAX_STARTUP_CURRENT_SOURCE_REFRESHES = 256;
  private readonly api: QuotaApi;
  private readonly credentials: Credentials;
  private readonly quotaFetchersByServiceId: Map<ConnectedServiceId, ConnectedServiceQuotaFetcher>;
  private readonly subscriptionFetchersByServiceId: Map<ConnectedServiceId, ConnectedServiceSubscriptionFetcher>;
  private readonly subscriptionEnabled: boolean;
  private readonly quotasEnabled: boolean;
  private readonly now: () => number;
  private readonly randomBytes: (length: number) => Uint8Array;
  private readonly fetchTimeoutMs: number;
  private readonly failureBackoffMinMs: number;
  private readonly failureBackoffMaxMs: number;
  private readonly failureBackoffJitterPct: number;
  private readonly discoveryEnabled: boolean;
  private readonly discoveryIntervalMs: number;
  private readonly readAccountUsageReadSettings: () => ConnectedServiceAccountUsageReadSettings | null;
  private nativeUsageRefreshRequested = true;
  private readonly nativeQuotaByServiceId = new Map<ConnectedServiceId, Readonly<{
    nextReadAt: number;
    recordId?: string;
    refreshRequested?: boolean;
  }>>();
  /** Saved native records a Session can reference, and the references already published. */
  private readonly nativeUsageLinkByServiceId = new Map<ConnectedServiceId, Readonly<{ recordId: string; providerId: string }>>();
  private readonly linkedNativeUsageRecordIdBySessionId = new Map<string, string>();
  private readonly listNativeUsageSessions: (() => ReadonlyArray<NativeUsageSession>) | null;
  private readonly publishAccountUsageRecordId: ProviderAccountUsageRecordIdPublisher | null;
  private readonly runtimeQuotaSnapshots: ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore | null;
  private readonly accountUsageStore: AccountUsageStoreForQuotaPolicy | null;
  private readonly accountUsagePersistence: Pick<ProviderAccountUsagePersistenceScheduler, 'recordInBandSnapshot'> | null;
  private readonly machineIdProvider: (() => string | null | undefined) | null;
  private readonly ownerIdProvider: (() => string | null | undefined) | null;
  private readonly quotaFetchLeaseMs: number;
  private readonly quotaFetchLeaseContentionWaitMaxMs: number;
  private readonly sleepMs: (ms: number) => Promise<void>;
  private readonly quotaPersistenceScheduler: ConnectedServiceQuotaPersistenceScheduler<string, InBandQuotaPersistencePayload>;
  private readonly quotaPersistenceServerWorkScheduler: DaemonServerWorkScheduler | null;
  private readonly quotaPersistenceServerScope: string;
  private quotaPersistenceAccountScope: QuotaPersistenceAccountScope;
  private readonly quotaPersistenceAccountScopeCanRefresh: boolean;
  private readonly quotaPersistenceMinFreshnessRefreshMs: number;
  private quotaFingerprintHmacKey: Uint8Array;
  private readonly authGroupSwitchCoordinator: AuthGroupSwitchCoordinator | null;
  private readonly resolveRequiredModelIdsForGroup: ((input: Readonly<{ serviceId: ConnectedServiceId; groupId: string }>) => ReadonlyArray<string>) | null;
  private readonly consumeCommittedAuthGroupGeneration: ConsumeCommittedAuthGroupGeneration | null;
  private readonly softSwitchPolicyGuard: ConnectedServiceQuotaSoftSwitchPolicyGuard | null;
  private readonly sameAccountFanoutStrategyResolver: ConnectedServiceSameAccountFanoutStrategyResolver | null;
  private readonly refreshConnectedServiceCredentialForQuota: RefreshConnectedServiceCredentialForQuota | null;
  private readonly credentialRefreshWindowMs: number;
  private readonly runtimeAuthApplyCapabilityResolver: ConnectedServiceRuntimeAuthApplyCapabilityResolver | null;
  private readonly readRuntimeAccountIdentity: RuntimeAccountIdentityReader | null;
  private readonly readPersistedSessionAccountIdentity: PersistedSessionAccountIdentityReader | null;
  private readonly groupSwitchCheckMinIntervalMs: number;
  private readonly groupSwitchCheckJitterMs: number;
  private readonly quotaWorkGate: DaemonServerWorkGate | null;
  private readonly recordDiagnostic: ((event: ConnectedServiceQuotaCoordinatorDiagnostic) => void) | null;
  private readonly onQuotaLifecycleTransition: ConnectedServiceQuotaLifecycleListener | null;
  private readonly quotaLifecycleFreshnessMs: number;
  private readonly sameAccountFanoutMinIntervalMs: number;
  private readonly runtimeRegistry: ConnectedServiceRuntimeRegistry;
  private readonly failureStateByBindingKey = new Map<string, FailureState>();
  private manualUsageSettlementSequence = 0;
  private readonly pendingManualUsageSettlementBindings = new Map<string, Readonly<{
    serviceId: ConnectedServiceId;
    profileId: string;
    settlementToken: number;
    queuedObservation?: Readonly<{
      manualRefreshRequestedAt?: number;
      scheduledRefreshes: readonly ConnectedServiceUsageSourceV1[];
      credentialRevision: ConnectedServiceCredentialRevisionV1 | null;
      resume: () => boolean;
    }>;
    failure: Readonly<{
      credentialRevision: ConnectedServiceCredentialRevisionV1;
      code: ConnectedServiceQuotaFetchErrorCode;
      status: number | null;
    }> | null;
  }>>();
  /** Enabled pool members per pool-consent service, re-read on the discovery cadence. */
  private readonly poolMemberProfileIdsByServiceId = new Map<ConnectedServiceId, ReadonlySet<string>>();
  private lastPoolMembershipLoadAt = 0;
  private readonly quotaFetchesByKey = new Map<string, {
    promise: Promise<QuotaSnapshotFetchResult>;
    controller: AbortController;
    waiters: number;
  }>();
  private readonly groupSwitchCheckAtByKey = new Map<string, number>();
  private readonly sameAccountFanoutAtByKey = new Map<string, number>();
  /**
   * Sessions whose live runtime-identity probe reported `unsupported_session_runtime_method` — a
   * STABLE per-session capability fact. The fanout reconcile backs off re-probing these (one INFO
   * record, no per-tick storm). Cleared on dispose; entries are naturally bounded by live sessions.
   */
  private readonly liveIdentityProbeUnsupportedSessionIds = new Set<string>();
  private readonly persistedInBandQuotaStateByKey = new Map<string, PersistedInBandQuotaState>();
  private readonly quotaLifecycleStateByGroupKey = new Map<string, ConnectedServiceAuthGroupQuotaLifecycleState>();
  private readonly recoveryCreditConsumeResultsByKey = new Map<string, ConnectedServiceQuotaRecoveryCreditConsumeResult>();
  private readonly recoveryCreditConsumeInFlightByKey = new Map<string, RecoveryCreditConsumeInFlight>();
  private readonly startupCurrentSourceRefreshByKey = new Map<string, ConnectedServiceUsageSourceV1>();
  private readonly discoveredProfileIdsByServiceId = new Map<ConnectedServiceId, ReadonlySet<string>>();
  private lastDiscoveryAt = 0;

  public constructor(params: Readonly<{
    api: QuotaApi;
    credentials: Credentials;
    quotaFetchers: ReadonlyArray<ConnectedServiceQuotaFetcher>;
    subscriptionFetchers?: ReadonlyArray<ConnectedServiceSubscriptionFetcher>;
    subscriptionEnabled?: boolean;
    quotasEnabled?: boolean;
    now: () => number;
    randomBytes: (length: number) => Uint8Array;
    fetchTimeoutMs?: number;
    failureBackoffMinMs?: number;
    failureBackoffMaxMs?: number;
    failureBackoffJitterPct?: number;
    discoveryEnabled?: boolean;
    discoveryIntervalMs?: number;
    /** The account's per-agent account-status setting; defaults to the process's active account settings. */
    readAccountUsageReadSettings?: () => ConnectedServiceAccountUsageReadSettings | null;
    runtimeQuotaSnapshots?: ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore | null;
    accountUsageStore?: AccountUsageStoreForQuotaPolicy | null;
    listNativeUsageSessions?: () => ReadonlyArray<NativeUsageSession>;
    publishAccountUsageRecordId?: ProviderAccountUsageRecordIdPublisher;
    accountUsagePersistence?: Pick<ProviderAccountUsagePersistenceScheduler, 'recordInBandSnapshot'> | null;
    refreshConnectedServiceCredentialForQuota?: RefreshConnectedServiceCredentialForQuota;
    credentialRefreshWindowMs?: number;
    machineIdProvider?: () => string | null | undefined;
    ownerIdProvider?: () => string | null | undefined;
    quotaFetchLeaseMs?: number;
    quotaFetchLeaseContentionWaitMaxMs?: number;
    sleepMs?: (ms: number) => Promise<void>;
    quotaPersistenceServerWorkScheduler?: DaemonServerWorkScheduler | null;
    quotaPersistenceServerScope?: string;
    quotaPersistenceAccountScope?: QuotaPersistenceAccountScope;
    quotaPersistenceIsConnected?: () => boolean;
    quotaPersistenceMaxConcurrent?: number;
    quotaPersistenceMinIntervalMs?: number;
    quotaPersistenceMaxKeys?: number;
    quotaPersistenceMaxKeyAgeMs?: number;
    quotaPersistenceMaxPendingPayloadAgeMs?: number;
    quotaPersistenceBackoffBaseMs?: number;
    quotaPersistenceBackoffMaxMs?: number;
    quotaPersistenceBackoffJitterRatio?: number;
    quotaPersistenceMinFreshnessRefreshMs?: number;
    quotaPersistenceMaxConsecutiveFailures?: number;
    authGroupSwitchCoordinator?: AuthGroupSwitchCoordinator | null;
    resolveRequiredModelIdsForGroup?: (input: Readonly<{ serviceId: ConnectedServiceId; groupId: string }>) => ReadonlyArray<string>;
    consumeCommittedAuthGroupGeneration?: ConsumeCommittedAuthGroupGeneration | null;
    softSwitchPolicyGuard?: ConnectedServiceQuotaSoftSwitchPolicyGuard | null;
    sameAccountFanoutStrategyResolver?: ConnectedServiceSameAccountFanoutStrategyResolver | null;
    runtimeAuthApplyCapabilityResolver?: ConnectedServiceRuntimeAuthApplyCapabilityResolver | null;
    readRuntimeAccountIdentity?: RuntimeAccountIdentityReader | null;
    readPersistedSessionAccountIdentity?: PersistedSessionAccountIdentityReader | null;
    groupSwitchCheckMinIntervalMs?: number;
    groupSwitchCheckJitterMs?: number;
    quotaWorkGate?: DaemonServerWorkGate | null;
    recordDiagnostic?: (event: ConnectedServiceQuotaCoordinatorDiagnostic) => void;
    onQuotaLifecycleTransition?: ConnectedServiceQuotaLifecycleListener | null;
    onAutomaticQuotaResetConsumed?: (event: AutomaticQuotaResetConsumedEvent) => Promise<void>;
    quotaLifecycleFreshnessMs?: number;
    runtimeAccountIdentityTtlMs?: number;
    sameAccountFanoutMinIntervalMs?: number;
    runtimeRegistry?: ConnectedServiceRuntimeRegistry;
  }>) {
    this.api = params.api;
    this.credentials = params.credentials;
    this.now = params.now;
    this.randomBytes = params.randomBytes;
    this.quotasEnabled = params.quotasEnabled !== false;
    this.quotaFetchersByServiceId = new Map((this.quotasEnabled ? params.quotaFetchers : []).map((f) => [f.serviceId, f]));
    this.subscriptionEnabled = params.subscriptionEnabled === true;
    this.subscriptionFetchersByServiceId = new Map((this.subscriptionEnabled ? params.subscriptionFetchers ?? [] : []).map((f) => [f.serviceId, f]));
    this.fetchTimeoutMs =
      typeof params.fetchTimeoutMs === 'number' && Number.isFinite(params.fetchTimeoutMs)
        ? Math.max(1, Math.trunc(params.fetchTimeoutMs))
        : DEFAULT_CONNECTED_SERVICE_QUOTA_FETCH_TIMEOUT_MS;
    this.failureBackoffMinMs =
      typeof params.failureBackoffMinMs === 'number' && Number.isFinite(params.failureBackoffMinMs)
        ? Math.max(1, Math.trunc(params.failureBackoffMinMs))
        : 30_000;
    this.failureBackoffMaxMs =
      typeof params.failureBackoffMaxMs === 'number' && Number.isFinite(params.failureBackoffMaxMs)
        ? Math.max(this.failureBackoffMinMs, Math.trunc(params.failureBackoffMaxMs))
        : 10 * 60_000;
    this.failureBackoffJitterPct =
      typeof params.failureBackoffJitterPct === 'number' && Number.isFinite(params.failureBackoffJitterPct)
        ? Math.min(1, Math.max(0, params.failureBackoffJitterPct))
        : 0.2;
    this.discoveryEnabled = typeof params.discoveryEnabled === 'boolean' ? params.discoveryEnabled : true;
    this.readAccountUsageReadSettings = params.readAccountUsageReadSettings
      ?? readActiveConnectedServiceAccountUsageReadSettings;
    this.discoveryIntervalMs =
      typeof params.discoveryIntervalMs === 'number' && Number.isFinite(params.discoveryIntervalMs)
        ? Math.max(1, Math.trunc(params.discoveryIntervalMs))
        : 60_000;
    this.runtimeQuotaSnapshots = params.runtimeQuotaSnapshots ?? null;
    this.accountUsageStore = params.accountUsageStore ?? null;
    this.accountUsagePersistence = params.accountUsagePersistence ?? null;
    this.listNativeUsageSessions = params.listNativeUsageSessions ?? null;
    this.publishAccountUsageRecordId = params.publishAccountUsageRecordId ?? null;
    this.machineIdProvider = typeof params.machineIdProvider === 'function' ? params.machineIdProvider : null;
    this.ownerIdProvider = typeof params.ownerIdProvider === 'function' ? params.ownerIdProvider : null;
    this.quotaFetchLeaseMs =
      typeof params.quotaFetchLeaseMs === 'number' && Number.isFinite(params.quotaFetchLeaseMs)
        ? Math.max(1, Math.trunc(params.quotaFetchLeaseMs))
        : 30_000;
    this.quotaFetchLeaseContentionWaitMaxMs =
      typeof params.quotaFetchLeaseContentionWaitMaxMs === 'number' && Number.isFinite(params.quotaFetchLeaseContentionWaitMaxMs)
        ? Math.max(0, Math.trunc(params.quotaFetchLeaseContentionWaitMaxMs))
        : 5_000;
    this.sleepMs = params.sleepMs ?? defaultSleepMs;
    this.authGroupSwitchCoordinator = params.authGroupSwitchCoordinator ?? null;
    this.resolveRequiredModelIdsForGroup = params.resolveRequiredModelIdsForGroup ?? null;
    this.consumeCommittedAuthGroupGeneration = params.consumeCommittedAuthGroupGeneration ?? null;
    this.softSwitchPolicyGuard = params.softSwitchPolicyGuard ?? null;
    this.sameAccountFanoutStrategyResolver = params.sameAccountFanoutStrategyResolver ?? null;
    this.refreshConnectedServiceCredentialForQuota = params.refreshConnectedServiceCredentialForQuota ?? null;
    this.credentialRefreshWindowMs =
      typeof params.credentialRefreshWindowMs === 'number' && Number.isFinite(params.credentialRefreshWindowMs)
        ? Math.max(0, Math.trunc(params.credentialRefreshWindowMs))
        : 0;
    this.runtimeAuthApplyCapabilityResolver = params.runtimeAuthApplyCapabilityResolver ?? null;
    this.readRuntimeAccountIdentity = params.readRuntimeAccountIdentity ?? null;
    this.readPersistedSessionAccountIdentity = params.readPersistedSessionAccountIdentity ?? null;
    this.groupSwitchCheckMinIntervalMs =
      typeof params.groupSwitchCheckMinIntervalMs === 'number' && Number.isFinite(params.groupSwitchCheckMinIntervalMs)
        ? Math.max(0, Math.trunc(params.groupSwitchCheckMinIntervalMs))
        : 60_000;
    this.groupSwitchCheckJitterMs =
      typeof params.groupSwitchCheckJitterMs === 'number' && Number.isFinite(params.groupSwitchCheckJitterMs)
        ? Math.max(0, Math.trunc(params.groupSwitchCheckJitterMs))
        : 0;
    this.quotaWorkGate = params.quotaWorkGate ?? null;
    this.recordDiagnostic = params.recordDiagnostic ?? null;
    this.onQuotaLifecycleTransition = params.onQuotaLifecycleTransition ?? null;
    this.onAutomaticQuotaResetConsumed = params.onAutomaticQuotaResetConsumed ?? null;
    this.quotaLifecycleFreshnessMs =
      typeof params.quotaLifecycleFreshnessMs === 'number' && Number.isFinite(params.quotaLifecycleFreshnessMs)
        ? Math.max(0, Math.trunc(params.quotaLifecycleFreshnessMs))
        : 5 * 60_000;
    this.sameAccountFanoutMinIntervalMs =
      typeof params.sameAccountFanoutMinIntervalMs === 'number' && Number.isFinite(params.sameAccountFanoutMinIntervalMs)
        ? Math.max(0, Math.trunc(params.sameAccountFanoutMinIntervalMs))
        : 60_000;
    this.runtimeRegistry = params.runtimeRegistry ?? new ConnectedServiceRuntimeRegistry({
      nowMs: params.now,
      runtimeAccountIdentityTtlMs: params.runtimeAccountIdentityTtlMs,
    });
    this.quotaPersistenceServerWorkScheduler = params.quotaPersistenceServerWorkScheduler ?? null;
    this.quotaPersistenceServerScope = params.quotaPersistenceServerScope?.trim() || 'current-server';
    this.quotaPersistenceAccountScopeCanRefresh = params.quotaPersistenceAccountScope === undefined;
    this.quotaPersistenceAccountScope =
      params.quotaPersistenceAccountScope ?? resolveQuotaPersistenceAccountScope(params.credentials);
    this.quotaPersistenceMinFreshnessRefreshMs =
      typeof params.quotaPersistenceMinFreshnessRefreshMs === 'number' && Number.isFinite(params.quotaPersistenceMinFreshnessRefreshMs)
        ? Math.max(0, Math.trunc(params.quotaPersistenceMinFreshnessRefreshMs))
        : DEFAULT_QUOTA_PERSISTENCE_MIN_FRESHNESS_REFRESH_MS;
    const quotaPersistenceMinIntervalMs =
      typeof params.quotaPersistenceMinIntervalMs === 'number' && Number.isFinite(params.quotaPersistenceMinIntervalMs)
        ? Math.max(0, Math.trunc(params.quotaPersistenceMinIntervalMs))
        : 5_000;
    const quotaPersistenceBackoff = createKeyedBackoffTracker({
      baseDelayMs:
        typeof params.quotaPersistenceBackoffBaseMs === 'number' && Number.isFinite(params.quotaPersistenceBackoffBaseMs)
          ? Math.max(1, Math.trunc(params.quotaPersistenceBackoffBaseMs))
          : 1_000,
      maxDelayMs:
        typeof params.quotaPersistenceBackoffMaxMs === 'number' && Number.isFinite(params.quotaPersistenceBackoffMaxMs)
          ? Math.max(1, Math.trunc(params.quotaPersistenceBackoffMaxMs))
          : 60_000,
      jitterRatio:
        typeof params.quotaPersistenceBackoffJitterRatio === 'number' && Number.isFinite(params.quotaPersistenceBackoffJitterRatio)
          ? Math.min(1, Math.max(0, params.quotaPersistenceBackoffJitterRatio))
          : 0.2,
      now: params.now,
    });
    this.quotaFingerprintHmacKey = this.deriveQuotaFingerprintHmacKey();
    this.quotaPersistenceScheduler = createConnectedServiceQuotaPersistenceScheduler({
      run: async (_key, payload) => {
        await this.flushInBandQuotaPersistencePayload(payload);
      },
      maxConcurrent:
        typeof params.quotaPersistenceMaxConcurrent === 'number' && Number.isFinite(params.quotaPersistenceMaxConcurrent)
          ? Math.max(1, Math.trunc(params.quotaPersistenceMaxConcurrent))
          : 1,
      minKeyIntervalMs: quotaPersistenceMinIntervalMs,
      maxKeys:
        typeof params.quotaPersistenceMaxKeys === 'number' && Number.isFinite(params.quotaPersistenceMaxKeys)
          ? Math.max(1, Math.trunc(params.quotaPersistenceMaxKeys))
          : 256,
      maxKeyAgeMs:
        typeof params.quotaPersistenceMaxKeyAgeMs === 'number' && Number.isFinite(params.quotaPersistenceMaxKeyAgeMs)
          ? Math.max(1, Math.trunc(params.quotaPersistenceMaxKeyAgeMs))
          : 60 * 60_000,
      maxPendingPayloadAgeMs:
        typeof params.quotaPersistenceMaxPendingPayloadAgeMs === 'number' && Number.isFinite(params.quotaPersistenceMaxPendingPayloadAgeMs)
          ? Math.max(1, Math.trunc(params.quotaPersistenceMaxPendingPayloadAgeMs))
          : 5 * 60_000,
      maxConsecutiveFailures:
        typeof params.quotaPersistenceMaxConsecutiveFailures === 'number' && Number.isFinite(params.quotaPersistenceMaxConsecutiveFailures)
          ? Math.max(1, Math.trunc(params.quotaPersistenceMaxConsecutiveFailures))
          : 5,
      now: params.now,
      isConnected: params.quotaPersistenceIsConnected,
      backoff: quotaPersistenceBackoff,
      shouldRetry: (error) => this.shouldRetryQuotaPersistence(error),
      shouldPauseAfterFailure: (error) => {
        if (error instanceof UnknownAccountModeQuotaPersistenceError) return false;
        if (error instanceof DaemonServerWorkQuotaPersistenceError && error.outcome.status === 'deferred') return false;
        if (
          error instanceof DaemonServerWorkQuotaPersistenceError
          && error.outcome.status === 'failed'
          && error.outcome.classification.kind === 'dependency_unavailable'
        ) {
          return false;
        }
        return true;
      },
      onEvent: (event) => {
        if (event.type !== 'coalesced' && event.type !== 'suppressed' && event.type !== 'deferred') return;
        this.quotaPersistenceServerWorkScheduler?.recordEvent({
          purpose: 'connectedServiceQuotaPersistence',
          key: event.key,
          type: event.type,
        });
      },
    });
  }

  public registerSpawnTarget(params: Readonly<{
    pid: number;
    sessionId?: string;
    connectedServicesBindingsRaw: ConnectedServicesBindingsV1Like;
    connectedServiceSelectionsEnv?: Pick<NodeJS.ProcessEnv, string>;
    runtimeAccountIdentitySelections?: ReadonlyArray<RuntimeAccountIdentitySelectionInput>;
  }>): void {
    const pid = Math.trunc(Number(params.pid));
    if (!Number.isFinite(pid) || pid <= 0) return;
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId.trim() : '';
    if (sessionId) {
      this.runtimeRegistry.invalidateRuntimeAccountIdentity(sessionId);
    }
    const target = this.runtimeRegistry.registerTarget({
      pid,
      ...(sessionId ? { sessionId } : {}),
      connectedServicesBindingsRaw: params.connectedServicesBindingsRaw ?? {},
      ...(params.connectedServiceSelectionsEnv ? { connectedServiceSelectionsEnv: { ...params.connectedServiceSelectionsEnv } } : {}),
      ...(params.runtimeAccountIdentitySelections
        ? { runtimeAccountIdentitySelections: params.runtimeAccountIdentitySelections }
        : {}),
    });
    if (sessionId && params.runtimeAccountIdentitySelections) {
      this.recordRuntimeAccountIdentitySelections({
        sessionId,
        bindings: extractActiveBindings(target),
        selections: params.runtimeAccountIdentitySelections,
      });
    }
  }

  public updateSpawnTargetSessionId(params: Readonly<{
    pid: number;
    sessionId?: string;
  }>): void {
    const pid = Math.trunc(Number(params.pid));
    if (!Number.isFinite(pid) || pid <= 0) return;
    const target = this.runtimeRegistry.getByPid(pid);
    if (!target) return;
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId.trim() : '';
    if (!sessionId) return;
    if (target.sessionId === sessionId) return;
    if (target.sessionId) {
      this.runtimeRegistry.invalidateRuntimeAccountIdentity(target.sessionId);
    }
    this.runtimeRegistry.invalidateRuntimeAccountIdentity(sessionId);
    const nextTarget = this.runtimeRegistry.adoptSessionId({ pid, sessionId });
    if (!nextTarget) return;
    if (target.runtimeAccountIdentitySelections) {
      this.recordRuntimeAccountIdentitySelections({
        sessionId,
        bindings: extractActiveBindings(nextTarget),
        selections: target.runtimeAccountIdentitySelections,
      });
    }
  }

  public unregisterPid(pidRaw: number): void {
    const pid = Math.trunc(Number(pidRaw));
    if (!Number.isFinite(pid) || pid <= 0) return;
    const target = this.runtimeRegistry.getByPid(pid);
    if (target?.sessionId) {
      this.runtimeRegistry.invalidateRuntimeAccountIdentity(target.sessionId);
    }
    this.runtimeRegistry.unregisterPid(pid);
  }

  public transferPid(fromPidRaw: number, toPidRaw: number): void {
    const fromPid = Math.trunc(Number(fromPidRaw));
    const toPid = Math.trunc(Number(toPidRaw));
    if (!Number.isFinite(fromPid) || fromPid <= 0 || !Number.isFinite(toPid) || toPid <= 0) return;
    const target = this.runtimeRegistry.getByPid(fromPid);
    if (!target) return;
    if (target.sessionId) {
      this.runtimeRegistry.invalidateRuntimeAccountIdentity(target.sessionId);
    }
    this.runtimeRegistry.transferPid(fromPid, toPid);
  }

  private makeBindingKey(params: Readonly<{ serviceId: ConnectedServiceId; profileId: string }>): string {
    return `${params.serviceId}\u0000${params.profileId}`;
  }

  private computeJitteredBackoffMs(baseMs: number): number {
    const jitterPct = this.failureBackoffJitterPct;
    if (jitterPct <= 0) return Math.max(1, Math.trunc(baseMs));
    const bytes = this.randomBytes(4);
    const u32 =
      ((bytes[0] ?? 0) << 24) |
      ((bytes[1] ?? 0) << 16) |
      ((bytes[2] ?? 0) << 8) |
      (bytes[3] ?? 0);
    const normalized = (u32 >>> 0) / 0xffffffff;
    const factor = (1 - jitterPct) + normalized * (2 * jitterPct);
    return Math.max(1, Math.trunc(baseMs * factor));
  }

  private applyFailureBackoff(params: Readonly<{
    now: number;
    key: string;
    retryAfterMs?: number | null;
    retryAfterBackoffMinMs?: number | null;
    /** Background polling of this binding stops once the backoff reaches its cap. */
    suspendAtCap?: boolean;
  }>): void {
    const existing = this.failureStateByBindingKey.get(params.key);
    const consecutiveFailures = Math.min((existing?.consecutiveFailures ?? 0) + 1, 30);
    const retryAfterMs = readFiniteNonNegativeMs(params.retryAfterMs);
    const retained = {
      ...(existing?.inconclusiveRefreshProbeCount !== undefined
        ? { inconclusiveRefreshProbeCount: existing.inconclusiveRefreshProbeCount }
        : {}),
      ...(existing?.awaitingQuotaAfterCredentialRefresh ? { awaitingQuotaAfterCredentialRefresh: true as const } : {}),
    };
    if (retryAfterMs !== null) {
      const floorMs = readFiniteNonNegativeMs(params.retryAfterBackoffMinMs) ?? 0;
      this.failureStateByBindingKey.set(params.key, {
        consecutiveFailures,
        nextAllowedAt: params.now + Math.max(retryAfterMs, floorMs, 1),
        ...retained,
      });
      return;
    }
    const expMs = this.failureBackoffMinMs * Math.pow(2, consecutiveFailures - 1);
    const cappedMs = Math.min(expMs, this.failureBackoffMaxMs);
    const jitteredMs = this.computeJitteredBackoffMs(cappedMs);
    const suspended = params.suspendAtCap === true && expMs >= this.failureBackoffMaxMs;
    if (suspended && !existing?.suspended) {
      const [serviceId, profileId] = params.key.split('\u0000');
      logger.infoFile('[ConnectedServices] Quota polling paused after repeated failures; resumes on next use or manual refresh', {
        serviceId, profileId, consecutiveFailures });
    }
    this.failureStateByBindingKey.set(params.key, {
      consecutiveFailures,
      nextAllowedAt: params.now + jitteredMs,
      ...(suspended ? { suspended: true as const } : {}),
      ...retained,
    });
  }

  public async recordInBandQuotaSnapshot(input: Readonly<{
    serviceId: ConnectedServiceId;
    profileId: string;
    snapshot: ConnectedServiceQuotaSnapshotV1;
  }>): Promise<ConnectedServiceInBandQuotaSnapshotRecordResult> {
    if (input.snapshot.serviceId !== input.serviceId) {
      return { status: 'suppressed', reason: 'service_id_mismatch' };
    }
    const now = Math.max(0, Math.trunc(this.now()));

    await this.recordFetchedQuotaSnapshotAsAccountUsage({
      serviceId: input.serviceId,
      profileId: input.profileId,
      snapshot: input.snapshot,
      now,
      persistDurably: false,
    });

    const key = this.buildQuotaPersistenceKey(input).key;
    const status = deriveQuotaSnapshotStatus(input.snapshot);
    const materialFingerprint = this.computeQuotaMaterialFingerprint(input.snapshot);
    const previous = this.persistedInBandQuotaStateByKey.get(key) ?? null;
    const materiality = shouldPersistQuotaSnapshot({
      previous,
      incoming: { snapshot: input.snapshot, fingerprint: materialFingerprint, status },
      minFreshnessRefreshMs: this.quotaPersistenceMinFreshnessRefreshMs,
      nowMs: now,
    });
    if (!materiality.persist) return { status: 'suppressed', reason: materiality.reason };

    const enqueue = this.quotaPersistenceScheduler.enqueue(key, {
      serviceId: input.serviceId,
      profileId: input.profileId,
      snapshot: input.snapshot,
      materialFingerprint,
      status,
    });
    if (enqueue.type === 'suppressed') return { status: 'suppressed', reason: enqueue.reason };
    return { status: 'enqueued', enqueue: enqueue.type };
  }

  public async flushInBandQuotaPersistence(timeoutMs: number): Promise<ConnectedServiceQuotaPersistenceFlushResult> {
    const inProcess = await this.quotaPersistenceScheduler.flushAll(timeoutMs);
    const serverWork = this.quotaPersistenceServerWorkScheduler
      ? await this.quotaPersistenceServerWorkScheduler.flushAll(timeoutMs)
      : null;
    return {
      timedOut: inProcess.timedOut || serverWork?.timedOut === true,
      inProcess,
      serverWork,
    };
  }

  public async handleAccountUsageChanged(input: Readonly<{
    sessionId: string;
    serviceId: ConnectedServiceId;
    profileId: string;
    groupId: string;
    groupGeneration: number;
    recordId: string;
    snapshot: ProviderAccountUsageSnapshotV1;
    source?: 'poll' | 'in_band' | 'evidence_only';
  }>): Promise<void> {
    void input.recordId;
    if (!this.quotasEnabled) return;
    const listener = this.onQuotaLifecycleTransition;
    if (!this.accountUsageStore || typeof this.api.getConnectedServiceAuthGroup !== 'function') return;
    const groupId = input.groupId.trim();
    if (!groupId) return;
    const group = await this.api.getConnectedServiceAuthGroup({
      serviceId: input.serviceId,
      groupId,
    }).catch(() => {
      this.recordDiagnostic?.({ event: 'quota_work_suppressed', phase: 'soft_switch',
        reason: 'soft_switch_group_read_failed', sessionId: input.sessionId,
        serviceId: input.serviceId, groupId });
      return null;
    });
    if (!group) return;

    // Reactive preemption: a genuine in-band usage change (delivered outside the poll) is the freshest
    // per-session consumption signal. Re-evaluate the burn-projected soft-switch NOW (through the
    // existing, fully flap-guarded soft-switch machinery) instead of waiting for the ~30-minute quota
    // poll — the whole point of catching a fast burn before the hard limit. The poll performs its own
    // soft-switch check (`source: 'poll'`), so suppress the reactive re-check there to avoid a
    // double-request. Best-effort; the poll remains the backstop.
    const changedProfileId = input.profileId.trim();
    if (input.source === 'evidence_only') {
      this.recordDiagnostic?.({
        event: 'quota_work_suppressed',
        phase: 'soft_switch',
        reason: 'post_hard_limit_snapshot_evidence_only',
        sessionId: input.sessionId,
        serviceId: input.serviceId,
        groupId,
        activeProfileId: changedProfileId,
      });
    }
    if (input.source === 'in_band' && changedProfileId) {
      await this.maybeRequestActiveGroupSwitchForSnapshot({
        now: this.now(),
        targets: [{
          sessionId: input.sessionId,
          serviceId: input.serviceId,
          groupId,
          activeProfileId: changedProfileId,
          groupGeneration: normalizeConnectedServiceQuotaGeneration(input.groupGeneration),
        }],
      }).catch(() => {
        this.recordDiagnostic?.({ event: 'quota_work_suppressed', phase: 'soft_switch',
          reason: 'soft_switch_evaluation_failed', sessionId: input.sessionId,
          serviceId: input.serviceId, groupId, activeProfileId: changedProfileId });
      });
    }

    if (!listener) return;
    const evaluation = this.evaluateGroupQuotaLifecycleFromAccountUsage({
      mode: 'live_account_usage_change',
      group,
      changedProfileId: input.profileId,
      changedGroupGeneration: input.groupGeneration,
      changedSnapshot: input.snapshot,
      now: this.now(),
    });
    this.recordQuotaLifecycleEvaluationState({
      serviceId: input.serviceId,
      groupId,
      nextState: evaluation.nextState,
    });
    if (evaluation.edge.phase === 'no_edge') return;
    try {
      await listener(evaluation.edge);
    } catch {
      // Lifecycle notifications are best-effort; account usage remains canonical.
    }
  }

  public notifyQuotaPersistenceConnectivityChanged(): void {
    this.quotaPersistenceScheduler.notifyConnectivityChanged();
  }

  public dispose(): void {
    this.quotaPersistenceScheduler.dispose();
    this.runtimeRegistry.clearRuntimeAccountIdentities();
    this.sameAccountFanoutAtByKey.clear();
    this.liveIdentityProbeUnsupportedSessionIds.clear();
    this.quotaLifecycleStateByGroupKey.clear();
  }

  public recordRuntimeAccountIdentityFromSnapshot(
    input: RuntimeAccountIdentityRecordInput,
  ): RuntimeAccountIdentityRecordResult {
    return this.runtimeRegistry.recordRuntimeAccountIdentity(input);
  }

  public recordRuntimeAccountIdentityFromSelection(input: Readonly<{
    sessionId: string;
    selection: RuntimeAccountIdentitySelectionInput;
  }>): RuntimeAccountIdentityRecordResult {
    return this.recordRuntimeAccountIdentitySelection({
      sessionId: input.sessionId,
      selection: input.selection,
    });
  }

  public async recordAccountExhaustionAndFanout(input: Readonly<{
    sourceSessionId: string;
    serviceId: ConnectedServiceId;
    groupId: string;
    exhaustedProfileId: string;
    providerAccountId?: string | null;
    sourceGroupGeneration?: number | null;
    resetAtMs: number | null;
    reason: 'usage_limit';
    committedGeneration?: ConnectedServiceAuthGroupCommittedGenerationFact | null;
    sourceRequiresConvergence?: boolean;
    resolvedFanoutStrategy?: ConnectedServiceSameAccountFanoutStrategy;
  }>): Promise<Readonly<{
    status: 'recorded';
    fanoutCandidates: number;
    fanoutRequests: number;
  }>> {
    void input.reason;
    if (!this.quotasEnabled) return { status: 'recorded', fanoutCandidates: 0, fanoutRequests: 0 };
    const authGroupSwitchCoordinator = this.authGroupSwitchCoordinator;
    if (!authGroupSwitchCoordinator) {
      return { status: 'recorded', fanoutCandidates: 0, fanoutRequests: 0 };
    }
    const committedGeneration = input.committedGeneration ?? null;
    const committedTarget = committedGeneration?.decisionCommittedTarget ?? null;
    if (
      !committedGeneration
      || committedTarget?.serviceId !== input.serviceId
      || committedTarget.groupId !== input.groupId
    ) {
      this.recordDiagnostic?.({
        event: 'quota_work_suppressed',
        phase: 'same_account_fanout',
        reason: 'hard_limit_committed_generation_missing',
      });
      return { status: 'recorded', fanoutCandidates: 0, fanoutRequests: 0 };
    }
    const generationTargets = this.listCommittedGenerationTargetsForGroup({
      serviceId: input.serviceId,
      groupId: input.groupId,
      sourceSessionId: input.sourceSessionId,
      sourceProfileId: input.exhaustedProfileId,
      includeSource: input.sourceRequiresConvergence !== false,
    });
    const applyCommittedGeneration = async (): Promise<number> => await this.applyCommittedAuthGroupGeneration({
      committedGeneration,
      reason: 'same_provider_account_exhausted',
      targets: generationTargets,
    });
    const fanoutStrategy = input.resolvedFanoutStrategy
      ?? await this.resolveSameAccountFanoutStrategy({
        sourceSessionId: input.sourceSessionId,
        serviceId: input.serviceId,
        groupId: input.groupId,
      });
    if (fanoutStrategy === 'none') {
      this.recordDiagnostic?.({
        event: 'quota_work_suppressed',
        phase: 'same_account_fanout',
        reason: 'same_account_fanout_strategy_not_exact_provider_account',
      });
      return { status: 'recorded', fanoutCandidates: 0, fanoutRequests: await applyCommittedGeneration() };
    }
    const providerAccountId = trimConnectedServiceQuotaString(input.providerAccountId) ?? '';
    const sourceGroupGeneration = normalizeConnectedServiceQuotaGeneration(input.sourceGroupGeneration);
    if (fanoutStrategy === 'provider_account_id' && !providerAccountId) {
      this.recordDiagnostic?.({
        event: 'quota_work_suppressed',
        phase: 'same_account_fanout',
        reason: 'same_account_fanout_missing_provider_account_id',
      });
      return { status: 'recorded', fanoutCandidates: 0, fanoutRequests: await applyCommittedGeneration() };
    }
    this.recordRuntimeAccountIdentitySelectionsFromRegistryTargets();
    const currentGroupGenerationBySessionId = this.buildCurrentGroupGenerationBySessionId({
      serviceId: input.serviceId,
      groupId: input.groupId,
    });
    const indexedCandidates = requiresExactProviderAccountFanout(fanoutStrategy)
      ? resolveSessionsSharingProviderAccount(this.runtimeRegistry, {
          serviceId: input.serviceId,
          groupId: input.groupId,
          providerAccountId,
          excludeSessionId: input.sourceSessionId,
          currentGroupGenerationBySessionId,
        }).filter((entry) => this.hasActiveSpawnTargetForIdentity(entry))
      : [];
    const reconciledIndexedCandidates = requiresExactProviderAccountFanout(fanoutStrategy)
      ? await this.reconcileIndexedSameAccountFanoutCandidates({
          sourceSessionId: input.sourceSessionId,
          serviceId: input.serviceId,
          groupId: input.groupId,
          providerAccountId,
          indexedCandidates,
        })
      : [];
    const coldReconciliation = await this.reconcileColdSameAccountFanoutCandidates({
      strategy: fanoutStrategy,
      sourceSessionId: input.sourceSessionId,
      sourceProfileId: input.exhaustedProfileId,
      serviceId: input.serviceId,
      groupId: input.groupId,
      providerAccountId,
      expectedProviderAccountId: providerAccountId || null,
      indexedCandidates: reconciledIndexedCandidates,
      sourceGroupGeneration,
      currentGroupGenerationBySessionId,
    });
    const candidates = this.mergeSameAccountFanoutCandidates(reconciledIndexedCandidates, coldReconciliation.candidates);
    if (candidates.length === 0) {
      if (indexedCandidates.length === 0 && coldReconciliation.activeCandidateCount === 0) {
        this.recordDiagnostic?.({
          event: 'quota_work_suppressed',
          phase: 'same_account_fanout',
          reason: 'same_account_fanout_no_matching_sessions',
        });
      }
      return { status: 'recorded', fanoutCandidates: 0, fanoutRequests: await applyCommittedGeneration() };
    }
    if (this.isSameAccountFanoutCoalesced(input)) {
      this.recordDiagnostic?.({
        event: 'quota_work_suppressed',
        phase: 'same_account_fanout',
        reason: 'same_provider_account_exhaustion_coalesced',
      });
      return { status: 'recorded', fanoutCandidates: 0, fanoutRequests: await applyCommittedGeneration() };
    }

    for (const candidate of candidates) {
      this.runtimeRegistry.invalidateRuntimeAccountIdentity(candidate.sessionId);
    }
    const fanoutRequests = await applyCommittedGeneration();
    return {
      status: 'recorded',
      fanoutCandidates: candidates.length,
      fanoutRequests,
    };
  }

  private listCommittedGenerationTargetsForGroup(input: Readonly<{
    serviceId: ConnectedServiceId;
    groupId: string;
    sourceSessionId: string;
    sourceProfileId: string;
    includeSource: boolean;
  }>): ReadonlyArray<Readonly<{
    sessionId: string;
    serviceId: ConnectedServiceId;
    groupId: string;
    fromProfileId: string;
  }>> {
    const targetsBySessionId = new Map<string, Readonly<{
      sessionId: string;
      serviceId: ConnectedServiceId;
      groupId: string;
      fromProfileId: string;
    }>>();
    for (const target of this.runtimeRegistry.listQuotaTargets()) {
      const sessionId = typeof target.sessionId === 'string' ? target.sessionId.trim() : '';
      if (!sessionId) continue;
      const binding = target.activeBindings.find((candidate) => (
        candidate.serviceId === input.serviceId && candidate.groupId === input.groupId
      ));
      if (!binding) continue;
      targetsBySessionId.set(sessionId, {
        sessionId,
        serviceId: input.serviceId,
        groupId: input.groupId,
        fromProfileId: binding.profileId,
      });
    }
    if (input.includeSource && !targetsBySessionId.has(input.sourceSessionId)) {
      targetsBySessionId.set(input.sourceSessionId, {
        sessionId: input.sourceSessionId,
        serviceId: input.serviceId,
        groupId: input.groupId,
        fromProfileId: input.sourceProfileId,
      });
    } else if (input.includeSource) {
      const source = targetsBySessionId.get(input.sourceSessionId)!;
      targetsBySessionId.delete(input.sourceSessionId);
      targetsBySessionId.set(input.sourceSessionId, source);
    } else if (!input.includeSource) {
      targetsBySessionId.delete(input.sourceSessionId);
    }
    return Array.from(targetsBySessionId.values());
  }

  private async decideAndApplyAuthGroupGeneration(input: Readonly<{
    reason: 'soft_threshold';
    observedProfileId: string;
    targets: ReadonlyArray<Readonly<{
      sessionId: string;
      serviceId: ConnectedServiceId;
      groupId: string;
      fromProfileId: string;
    }>>;
  }>): Promise<number> {
    const coordinator = this.authGroupSwitchCoordinator;
    const decisionTarget = input.targets[0];
    if (!coordinator || !decisionTarget) return 0;
    const rawDecision = await coordinator.switchBeforeTurn({
      sessionId: decisionTarget.sessionId,
      serviceId: decisionTarget.serviceId,
      groupId: decisionTarget.groupId,
      reason: input.reason,
      observedProfileId: input.observedProfileId,
    }).catch(() => {
      this.recordDiagnostic?.({ event: 'quota_work_suppressed', phase: 'soft_switch',
        reason: 'soft_switch_request_failed', sessionId: decisionTarget.sessionId,
        serviceId: decisionTarget.serviceId, groupId: decisionTarget.groupId,
        activeProfileId: input.observedProfileId });
      return null;
    });
    if (!rawDecision || typeof rawDecision !== 'object' || Array.isArray(rawDecision)) return 0;
    const decision = rawDecision as Readonly<Record<string, unknown>>;
    const activeProfileId = typeof decision.activeProfileId === 'string' && decision.activeProfileId.trim()
      ? decision.activeProfileId.trim()
      : null;
    const generation = typeof decision.generation === 'number' && Number.isInteger(decision.generation) && decision.generation >= 0
      ? decision.generation
      : null;
    const credentialRevisionParsed = ConnectedServiceCredentialRevisionV1Schema.safeParse(decision.credentialRevision);
    const status = typeof decision.status === 'string' ? decision.status : '';
    if (!activeProfileId || generation === null || ![
      'switched',
      'observed_generation',
      'superseded_after_apply',
    ].includes(status)) return 1;

    const decisionCommittedTarget = {
      serviceId: decisionTarget.serviceId,
      groupId: decisionTarget.groupId,
      profileId: activeProfileId,
      generation,
      credentialRevision: credentialRevisionParsed.success ? credentialRevisionParsed.data : null,
    } as const;
    const committedGeneration = buildConnectedServiceAuthGroupCommittedGenerationFact({
      decisionId: buildConnectedServiceAuthGroupTargetEpochIdentity(decisionCommittedTarget),
      provenance: 'soft_threshold',
      requestedTarget: { profileId: activeProfileId },
      decisionCommittedTarget,
    });
    return await this.applyCommittedAuthGroupGeneration({
      committedGeneration,
      reason: input.reason,
      targets: input.targets,
      ...(hasExactAcceptedConnectedServiceTargetAdoptionProof({
        verificationByServiceId: decision.verificationByServiceId,
        target: decisionCommittedTarget,
      }) ? { skipInitialSessionId: decisionTarget.sessionId } : {}),
    });
  }

  private async applyCommittedAuthGroupGeneration(input: Readonly<{
    committedGeneration: ConnectedServiceAuthGroupCommittedGenerationFact;
    reason: 'soft_threshold' | 'same_provider_account_exhausted';
    targets: ReadonlyArray<Readonly<{
      sessionId: string;
      serviceId: ConnectedServiceId;
      groupId: string;
      fromProfileId: string;
    }>>;
    skipInitialSessionId?: string;
  }>): Promise<number> {
    const coordinator = this.authGroupSwitchCoordinator;
    if (!coordinator || input.targets.length === 0) return 0;
    const recipients = input.targets.filter((recipient) => recipient.sessionId !== input.skipInitialSessionId);
    if (recipients.length === 0) return 0;
    if (this.consumeCommittedAuthGroupGeneration) {
      const consumption = await this.consumeCommittedAuthGroupGeneration({
        committedGeneration: input.committedGeneration,
        switchReason: input.reason === 'soft_threshold' ? 'pre_turn_group_policy' : 'automatic_runtime_failure',
        executionAuthority: 'runtime_recovery',
        sessions: recipients.map((recipient) => ({
          sessionId: recipient.sessionId,
          activity: 'live',
          fromProfileId: recipient.fromProfileId,
        })),
      });
      if (consumption.outcome === 'adopted_current') return recipients.length;
      this.recordDiagnostic?.({
        event: 'quota_work_suppressed',
        phase: 'same_account_fanout',
        reason: `committed_generation_${consumption.outcome}`,
      });
      return 0;
    }
    this.recordDiagnostic?.({
      event: 'quota_work_suppressed',
      phase: 'same_account_fanout',
      reason: 'durable_generation_consumer_unavailable',
    });
    return 0;
  }

  public async recordRuntimeUsageLimitExhaustionAndFanout(input: Readonly<{
    sourceSessionId: string;
    serviceId: ConnectedServiceId;
    groupId: string;
    exhaustedProfileId: string;
    resetAtMs: number | null;
    sourceGroupGeneration?: number | null;
    sourceProviderAccountId?: string | null;
    sourceAccountLabel?: string | null;
    committedGeneration?: ConnectedServiceAuthGroupCommittedGenerationFact | null;
    sourceRequiresConvergence?: boolean;
  }>): Promise<Readonly<{
    status: 'recorded';
    fanoutCandidates: number;
    fanoutRequests: number;
  }>> {
    const groupId = trimConnectedServiceQuotaString(input.groupId);
    if (!this.quotasEnabled) return { status: 'recorded', fanoutCandidates: 0, fanoutRequests: 0 };
    const exhaustedProfileId = trimConnectedServiceQuotaString(input.exhaustedProfileId);
    if (!groupId || !exhaustedProfileId) {
      return { status: 'recorded', fanoutCandidates: 0, fanoutRequests: 0 };
    }

    const fanoutStrategy = await this.resolveSameAccountFanoutStrategy({
      sourceSessionId: input.sourceSessionId,
      serviceId: input.serviceId,
      groupId,
    });
    if (!requiresExactProviderAccountFanout(fanoutStrategy)) {
      return await this.recordAccountExhaustionAndFanout({
        sourceSessionId: input.sourceSessionId,
        serviceId: input.serviceId,
        groupId,
        exhaustedProfileId,
        sourceGroupGeneration: input.sourceGroupGeneration,
        resetAtMs: input.resetAtMs,
        reason: 'usage_limit',
        committedGeneration: input.committedGeneration,
        sourceRequiresConvergence: input.sourceRequiresConvergence,
        resolvedFanoutStrategy: fanoutStrategy,
      });
    }

    this.recordRuntimeAccountIdentitySelectionsFromRegistryTargets();
    const currentGroupGeneration = this.buildCurrentGroupGenerationBySessionId({
      serviceId: input.serviceId,
      groupId,
    }).get(input.sourceSessionId) ?? null;
    const sourceGroupGeneration = normalizeConnectedServiceQuotaGeneration(input.sourceGroupGeneration)
      ?? currentGroupGeneration;
    const reportedProviderAccountId = trimConnectedServiceQuotaString(input.sourceProviderAccountId);
    if (reportedProviderAccountId) {
      this.runtimeRegistry.recordRuntimeAccountIdentity({
        sessionId: input.sourceSessionId,
        serviceId: input.serviceId,
        groupId,
        profileId: exhaustedProfileId,
        providerAccountId: reportedProviderAccountId,
        accountLabel: trimConnectedServiceQuotaString(input.sourceAccountLabel),
        observedAtMs: this.now(),
        source: 'runtime_auth_failure_report',
        proofStrength: 'exact',
        groupGeneration: sourceGroupGeneration,
      });
      return await this.recordAccountExhaustionAndFanout({
        sourceSessionId: input.sourceSessionId,
        serviceId: input.serviceId,
        groupId,
        exhaustedProfileId,
        providerAccountId: reportedProviderAccountId,
        sourceGroupGeneration,
        resetAtMs: input.resetAtMs,
        reason: 'usage_limit',
        committedGeneration: input.committedGeneration,
        sourceRequiresConvergence: input.sourceRequiresConvergence,
      });
    }
    const indexedSourceIdentity = this.runtimeRegistry.readRuntimeAccountIdentity(input.sourceSessionId);
    const indexedProviderAccountId = this.resolveUsableSourceProviderAccountId({
      identity: indexedSourceIdentity,
      serviceId: input.serviceId,
      groupId,
      profileId: exhaustedProfileId,
      currentGroupGeneration: sourceGroupGeneration,
    });
    if (indexedProviderAccountId) {
      return await this.recordAccountExhaustionAndFanout({
        sourceSessionId: input.sourceSessionId,
        serviceId: input.serviceId,
        groupId,
        exhaustedProfileId,
        providerAccountId: indexedProviderAccountId,
        sourceGroupGeneration,
        resetAtMs: input.resetAtMs,
        reason: 'usage_limit',
        committedGeneration: input.committedGeneration,
        sourceRequiresConvergence: input.sourceRequiresConvergence,
      });
    }

    const probedProviderAccountId = await this.probeSourceProviderAccountIdForFanout({
      sourceSessionId: input.sourceSessionId,
      serviceId: input.serviceId,
      groupId,
      profileId: exhaustedProfileId,
      currentGroupGeneration: sourceGroupGeneration,
    });
    if (!probedProviderAccountId) {
      this.recordSameAccountFanoutSuppression({
        reason: 'same_account_fanout_missing_source_provider_account_id',
        serviceId: input.serviceId,
        groupId,
        sourceSessionId: input.sourceSessionId,
        sourceProfileId: exhaustedProfileId,
        proofSource: 'runtime_identity_probe',
        proofSourcesTried: [
          'runtime_auth_failure_report',
          'runtime_identity_index',
          'runtime_identity_probe',
        ],
        expectedGroupGeneration: sourceGroupGeneration,
      });
      return await this.recordAccountExhaustionAndFanout({
        sourceSessionId: input.sourceSessionId,
        serviceId: input.serviceId,
        groupId,
        exhaustedProfileId,
        sourceGroupGeneration,
        resetAtMs: input.resetAtMs,
        reason: 'usage_limit',
        committedGeneration: input.committedGeneration,
        sourceRequiresConvergence: input.sourceRequiresConvergence,
        resolvedFanoutStrategy: fanoutStrategy,
      });
    }

    return await this.recordAccountExhaustionAndFanout({
      sourceSessionId: input.sourceSessionId,
      serviceId: input.serviceId,
      groupId,
      exhaustedProfileId,
      providerAccountId: probedProviderAccountId,
      sourceGroupGeneration,
      resetAtMs: input.resetAtMs,
      reason: 'usage_limit',
      committedGeneration: input.committedGeneration,
      sourceRequiresConvergence: input.sourceRequiresConvergence,
    });
  }

  public resolveQuotaProbeFreshProof(input: Readonly<{
    serviceId: ConnectedServiceId;
    profileId: string;
    expectedAppliedIdentity: QuotaProbeAppliedIdentity | null;
    snapshotAppliedIdentity: QuotaProbeAppliedIdentity | null;
    snapshot: ConnectedServiceQuotaSnapshotV1;
    maxAgeMs?: number;
  }>): QuotaProbeFreshProofResult {
    return resolveQuotaProbeFreshProof({
      nowMs: this.now(),
      maxAgeMs: input.maxAgeMs ?? this.quotaLifecycleFreshnessMs,
      serviceId: input.serviceId,
      profileId: input.profileId,
      expectedAppliedIdentity: input.expectedAppliedIdentity,
      snapshotAppliedIdentity: input.snapshotAppliedIdentity,
      snapshot: input.snapshot,
    });
  }

  public computeQuotaSnapshotMaterialFingerprint(snapshot: ConnectedServiceQuotaSnapshotV1): string {
    return this.computeQuotaMaterialFingerprint(snapshot);
  }

  private async resolveSameAccountFanoutStrategy(input: Readonly<{
    sourceSessionId: string;
    serviceId: ConnectedServiceId;
    groupId: string;
  }>): Promise<ConnectedServiceSameAccountFanoutStrategy> {
    if (!this.sameAccountFanoutStrategyResolver) return 'none';
    try {
      return await this.sameAccountFanoutStrategyResolver(input);
    } catch {
      return 'none';
    }
  }

  private async resolveRuntimeAuthApplyCapability(input: Readonly<{
    sourceSessionId: string;
    targetSessionId?: string;
    serviceId: ConnectedServiceId;
    groupId: string;
  }>): Promise<ConnectedServiceRuntimeAuthApplyCapability> {
    if (!this.runtimeAuthApplyCapabilityResolver) return { directLiveHotAuth: 'unsupported' };
    try {
      return await this.runtimeAuthApplyCapabilityResolver(input);
    } catch {
      return { directLiveHotAuth: 'unsupported' };
    }
  }

  private isSameAccountFanoutCoalesced(input: Readonly<{
    serviceId: ConnectedServiceId;
    groupId: string;
    providerAccountId?: string | null;
    resetAtMs: number | null;
  }>): boolean {
    const minIntervalMs = this.sameAccountFanoutMinIntervalMs;
    if (minIntervalMs <= 0) return false;
    const key = this.buildSameAccountFanoutCoalescingKey(input);
    const now = this.now();
    const lastAt = this.sameAccountFanoutAtByKey.get(key);
    if (lastAt !== undefined && now - lastAt < minIntervalMs) {
      return true;
    }
    this.sameAccountFanoutAtByKey.set(key, now);
    return false;
  }

  private buildSameAccountFanoutCoalescingKey(input: Readonly<{
    serviceId: ConnectedServiceId;
    groupId: string;
    providerAccountId?: string | null;
    resetAtMs: number | null;
  }>): string {
    const groupId = input.groupId.trim();
    const providerAccountId = trimConnectedServiceQuotaString(input.providerAccountId) ?? '';
    const resetBucket = typeof input.resetAtMs === 'number' && Number.isFinite(input.resetAtMs)
      ? Math.floor(Math.max(0, input.resetAtMs) / SAME_ACCOUNT_FANOUT_RESET_BUCKET_MS)
      : 'unknown';
    return `${input.serviceId}\u0000${groupId}\u0000${providerAccountId}\u0000${resetBucket}`;
  }

  private buildSameAccountFanoutDecisionTrace(input: Readonly<{
    proofSource: SameAccountFanoutProofSource;
    sameAccountFanoutStrategy?: ConnectedServiceSameAccountFanoutStrategy;
    sourceSessionId: string;
    sourceProfileId: string;
    expectedGroupGeneration: number | null;
    proofSourcesTried?: readonly SameAccountFanoutProofSource[];
  }>): SameAccountFanoutDecisionTrace {
    return {
      proofSource: input.proofSource,
      ...(input.sameAccountFanoutStrategy ? { sameAccountFanoutStrategy: input.sameAccountFanoutStrategy } : {}),
      proofKind: input.proofSource === 'registry_binding'
        ? 'registry_binding'
        : input.proofSource === 'runtime_identity_probe'
          ? 'runtime_exact'
          : input.proofSource === 'persisted_materialization_identity'
            ? 'persisted_materialization_identity'
            : input.proofSource,
      sourceSessionId: input.sourceSessionId,
      sourceProfileId: input.sourceProfileId,
      expectedGroupGeneration: normalizeConnectedServiceQuotaGeneration(input.expectedGroupGeneration),
      ...(input.proofSourcesTried && input.proofSourcesTried.length > 0
        ? { proofSourcesTried: [...input.proofSourcesTried] }
        : {}),
    };
  }

  private recordSameAccountFanoutSuppression(input: Readonly<{
    reason: string;
    serviceId: ConnectedServiceId;
    groupId: string;
    sourceSessionId: string;
    sourceProfileId: string;
    proofSource: SameAccountFanoutProofSource;
    sameAccountFanoutStrategy?: ConnectedServiceSameAccountFanoutStrategy;
    proofSourcesTried?: readonly SameAccountFanoutProofSource[];
    sessionId?: string;
    expectedProviderAccountId?: string | null;
    actualProviderAccountId?: string | null;
    expectedProfileId?: string;
    actualProfileId?: string | null;
    expectedGroupId?: string;
    actualGroupId?: string | null;
    expectedGroupGeneration?: number | null;
    actualGroupGeneration?: number | null;
    probeStatus?: RuntimeAccountIdentityProbeResult['status'];
    probeReason?: string | null;
  }>): void {
    this.recordDiagnostic?.({
      event: 'quota_work_suppressed',
      phase: 'same_account_fanout',
      reason: input.reason,
      sessionId: input.sessionId ?? input.sourceSessionId,
      serviceId: input.serviceId,
      groupId: input.groupId,
      sourceProfileId: input.sourceProfileId,
      ...(input.expectedProviderAccountId === undefined ? {} : { expectedProviderAccountId: input.expectedProviderAccountId }),
      ...(input.actualProviderAccountId === undefined ? {} : { actualProviderAccountId: input.actualProviderAccountId }),
      ...(input.expectedProfileId === undefined ? {} : { expectedProfileId: input.expectedProfileId }),
      ...(input.actualProfileId === undefined ? {} : { actualProfileId: input.actualProfileId }),
      ...(input.expectedGroupId === undefined ? {} : { expectedGroupId: input.expectedGroupId }),
      ...(input.actualGroupId === undefined ? {} : { actualGroupId: input.actualGroupId }),
      ...(input.expectedGroupGeneration === undefined
        ? {}
        : { expectedGroupGeneration: normalizeConnectedServiceQuotaGeneration(input.expectedGroupGeneration) }),
      ...(input.actualGroupGeneration === undefined
        ? {}
        : { actualGroupGeneration: normalizeConnectedServiceQuotaGeneration(input.actualGroupGeneration) }),
      ...(input.probeStatus === undefined ? {} : { probeStatus: input.probeStatus }),
      ...(input.probeReason === undefined ? {} : { probeReason: input.probeReason }),
      decisionTrace: this.buildSameAccountFanoutDecisionTrace({
        proofSource: input.proofSource,
        sameAccountFanoutStrategy: input.sameAccountFanoutStrategy,
        sourceSessionId: input.sourceSessionId,
        sourceProfileId: input.sourceProfileId,
        expectedGroupGeneration: input.expectedGroupGeneration ?? null,
        proofSourcesTried: input.proofSourcesTried,
      }),
    });
  }

  private recordNoEligibleSameAccountFanoutTarget(
    targetEligibility: Extract<GroupSwitchTargetEligibility, { status: 'no_eligible_target' }>,
  ): void {
    this.recordDiagnostic?.({
      event: 'quota_work_suppressed',
      phase: 'same_account_fanout',
      reason: 'group_exhausted_no_eligible_target',
      ...(targetEligibility.retryAfterMs === null ? {} : { retryAfterMs: targetEligibility.retryAfterMs }),
      ...(targetEligibility.decisionTrace === undefined ? {} : { decisionTrace: targetEligibility.decisionTrace }),
    });
  }

  private recordNoEligibleSoftSwitchTarget(
    targetEligibility: Extract<GroupSwitchTargetEligibility, { status: 'no_eligible_target' }>,
  ): void {
    this.recordDiagnostic?.({
      event: 'quota_work_suppressed',
      phase: 'soft_switch',
      reason: 'group_exhausted_no_eligible_target',
      ...(targetEligibility.retryAfterMs === null ? {} : { retryAfterMs: targetEligibility.retryAfterMs }),
      ...(targetEligibility.decisionTrace === undefined ? {} : { decisionTrace: targetEligibility.decisionTrace }),
    });
  }

  private recordNoMeaningfullyBetterSoftSwitchTarget(
    targetEligibility: Extract<GroupSwitchTargetEligibility, { status: 'no_meaningfully_better_target' }>,
  ): void {
    this.recordDiagnostic?.({
      event: 'quota_work_suppressed',
      phase: 'soft_switch',
      reason: 'soft_switch_no_meaningfully_better_target',
      ...(targetEligibility.retryAfterMs === null ? {} : { retryAfterMs: targetEligibility.retryAfterMs }),
      ...(targetEligibility.decisionTrace === undefined ? {} : { decisionTrace: targetEligibility.decisionTrace }),
    });
  }

  private recordUnknownSoftSwitchTargetEligibility(targetEligibility?: Extract<GroupSwitchTargetEligibility, { status: 'unknown' }>): void {
    this.recordDiagnostic?.({
      event: 'quota_work_suppressed',
      phase: 'soft_switch',
      reason: 'soft_switch_target_eligibility_unknown',
      ...(targetEligibility?.decisionTrace === undefined ? {} : { decisionTrace: targetEligibility.decisionTrace }),
    });
  }

  private buildSwitchStateFromAccountUsage(input: Readonly<{
    group: ConnectedServiceAuthGroupV1;
  }>): Readonly<{
    kind: 'source_backed' | 'provisional';
    state: Readonly<{
      serviceId: string;
      groupId: string;
      activeProfileId: string | null;
      generation: number;
      policy: ReturnType<typeof normalizeConnectedServiceAuthGroupPolicy>;
      members: ReadonlyArray<Readonly<{
        profileId: string;
        priority: number;
        enabled: boolean;
        createdAtMs: number;
      }>>;
      memberStatesByProfileId: ReadonlyMap<string, ConnectedServiceAuthGroupMemberRuntimeState>;
    }>;
    sourceRefsByProfileId: ReadonlyMap<string, ConnectedServiceUsageSourceRecordRef>;
  }> | null {
    if (!this.accountUsageStore) return null;
    return buildConnectedServiceAuthGroupSwitchStateFromAccountUsage({
      group: input.group,
      accountUsageStore: this.accountUsageStore,
    });
  }

  private async resolveGroupSwitchTargetEligibility(input: Readonly<{
    serviceId: ConnectedServiceId;
    groupId: string;
  }>): Promise<GroupSwitchTargetEligibility> {
    if (typeof this.api.getConnectedServiceAuthGroup !== 'function') {
      return { status: 'unknown', reason: 'missing_group_reader' };
    }
    const group = await this.api.getConnectedServiceAuthGroup({
      serviceId: input.serviceId,
      groupId: input.groupId,
    }).catch(() => null);
    if (!group) return { status: 'unknown', reason: 'group_resolution_failed' };

    const now = this.now();
    const accountUsageSwitchState = this.accountUsageStore
      ? this.buildSwitchStateFromAccountUsage({ group })
      : null;
    // Proactive soft-switch policy must read canonical source-backed account usage only.
    // A provisional switch state (cold PAU, no source-backed records) carries no canonical
    // evidence, so it must not drive eligibility — treat it as source usage unavailable rather
    // than falling back to non-canonical snapshot-derived state.
    const switchState = accountUsageSwitchState?.kind === 'source_backed'
      ? accountUsageSwitchState.state
      : null;
    if (!switchState) {
      return { status: 'unknown', reason: 'source_account_usage_unavailable' };
    }
    const activeProfileId = switchState.activeProfileId;
    // Preemptive burn projection: the poll-driven soft-switch cannot see a session burning from
    // healthy to exhausted inside one ~30-minute poll window. Feed the recent consumption velocity
    // (from the in-band runtime snapshots) so a projected-below-threshold active member triggers the
    // soft-switch BEFORE the hard limit. Horizon reuses the existing `probeIfSnapshotOlderThanMs`
    // (the next check window) — no new policy knob.
    const burnHorizonMs = switchState.policy.probeIfSnapshotOlderThanMs;
    const activeQuotaSnapshot = activeProfileId
      ? switchState.memberStatesByProfileId.get(activeProfileId)?.quotaSnapshot ?? null
      : null;
    const recentBurn = activeProfileId
      && typeof burnHorizonMs === 'number'
      && Number.isFinite(burnHorizonMs)
      && burnHorizonMs > 0
      ? this.runtimeQuotaSnapshots?.getRecentBurn({
        serviceId: input.serviceId,
        groupId: input.groupId,
        profileId: activeProfileId,
        groupGeneration: group.generation,
        nowMs: now,
        maxAgeMs: burnHorizonMs,
        minObservationDurationMs: burnHorizonMs,
        currentQuotaSnapshot: activeQuotaSnapshot,
      }) ?? null
      : null;
    const sourceEvidence = resolveConnectedServiceAuthGroupSoftSwitchSourceEvidence({
      activeProfileId,
      policy: switchState.policy,
      memberStatesByProfileId: switchState.memberStatesByProfileId,
      nowMs: now,
      quotaFreshnessMs: this.quotaLifecycleFreshnessMs,
      burnProjection: recentBurn && typeof burnHorizonMs === 'number' && Number.isFinite(burnHorizonMs) && burnHorizonMs > 0
        ? { remainingPercentPerMs: recentBurn.remainingPercentPerMs, horizonMs: burnHorizonMs }
        : null,
    });
    if (sourceEvidence.status === 'unknown') {
      return {
        status: 'unknown',
        reason: 'source_quota_unavailable',
        decisionTrace: {
          activeProfileId,
          reason: 'source_quota_unavailable',
        },
      };
    }
    const selection = selectConnectedServiceAuthGroupCandidate({
      ...switchState,
      nowMs: now,
      quotaFreshnessMs: this.quotaLifecycleFreshnessMs,
      switchReason: 'soft_threshold',
      requiredModelIds: this.resolveRequiredModelIdsForGroup?.(input),
    });
    if (!selection.selected) {
      const retryAtMs = selection.excluded.reduce<number | null>((earliest, exclusion) => {
        const retryAtMs = exclusion.retryAtMs;
        return typeof retryAtMs === 'number' && retryAtMs > now
          ? Math.min(earliest ?? retryAtMs, retryAtMs) : earliest;
      }, null);
      return {
        status: 'no_eligible_target',
        retryAfterMs: retryAtMs === null ? null : retryAtMs - now,
        decisionTrace: selection.decisionTrace,
      };
    }
    if (sourceEvidence.status === 'above_threshold') {
      const primaryProfileId = switchState.policy.strategy === 'priority'
        && switchState.policy.autoRestorePrimaryWhenReset
        ? resolveConnectedServiceAuthGroupPriorityPrimaryProfileId(switchState.members)
        : null;
      if (primaryProfileId && primaryProfileId !== activeProfileId) {
        // An above-threshold backup normally needs no soft switch. Primary restoration is the
        // explicit exception: let the canonical selector evaluate its existing reset/headroom
        // contract instead of duplicating that decision in this quota-intake gate.
        return {
          status: 'eligible',
          sourceProfileId: activeProfileId,
          sourceRemainingPercent: sourceEvidence.remainingPercent,
          sourceThresholdPercent: sourceEvidence.thresholdPercent,
          sourceProjected: false,
          decisionTrace: {
            ...selection.decisionTrace,
          },
        };
      }
      return {
        status: 'no_meaningfully_better_target',
        retryAfterMs: null,
        decisionTrace: {
          activeProfileId,
          reason: 'source_above_threshold',
        },
      };
    }
    return {
      status: 'eligible',
      sourceProfileId: activeProfileId,
      sourceRemainingPercent: sourceEvidence.remainingPercent,
      sourceThresholdPercent: sourceEvidence.thresholdPercent,
      sourceProjected: sourceEvidence.projected === true,
      selectedProfileId: selection.selected.profileId,
      selectedRemainingPercent: selection.selected.leastLimitedScore,
      decisionTrace: selection.decisionTrace,
    };
  }

  private buildCurrentGroupGenerationBySessionId(input: Readonly<{
    serviceId: ConnectedServiceId;
    groupId: string;
  }>): Map<string, number | null> {
    const generations = new Map<string, number | null>();
    for (const target of this.runtimeRegistry.listQuotaTargets()) {
      if (!target.sessionId) continue;
      const binding = target.activeBindings.find((candidate) => (
        candidate.serviceId === input.serviceId && candidate.groupId === input.groupId
      ));
      generations.set(target.sessionId, binding?.generation ?? null);
    }
    return generations;
  }

  private hasActiveSpawnTargetForIdentity(entry: RuntimeAccountIdentityEntry): boolean {
    for (const target of this.runtimeRegistry.listQuotaTargets()) {
      if (target.sessionId !== entry.sessionId) continue;
      const bindings = extractActiveBindings(target);
      return bindings.some((binding) => activeBindingMatchesRuntimeIdentity(binding, entry));
    }
    return false;
  }

  private recordRuntimeAccountIdentitySelections(input: Readonly<{
    sessionId: string;
    bindings: ReadonlyArray<ActiveConnectedServiceBinding>;
    selections: ReadonlyArray<RuntimeAccountIdentitySelection>;
  }>): void {
    for (const selection of input.selections) {
      const matchesActiveBinding = input.bindings.some((binding) => activeBindingMatchesRuntimeIdentity(binding, selection));
      if (!matchesActiveBinding) continue;
      this.recordRuntimeAccountIdentitySelection({
        sessionId: input.sessionId,
        selection,
      });
    }
  }

  private recordRuntimeAccountIdentitySelectionsFromRegistryTargets(): void {
    for (const target of this.runtimeRegistry.listQuotaTargets()) {
      const sessionId = typeof target.sessionId === 'string' ? target.sessionId.trim() : '';
      if (!sessionId || !target.runtimeAccountIdentitySelections?.length) continue;
      this.recordRuntimeAccountIdentitySelections({
        sessionId,
        bindings: extractActiveBindings(target),
        selections: target.runtimeAccountIdentitySelections,
      });
    }
  }

  private recordRuntimeAccountIdentitySelection(input: Readonly<{
    sessionId: string;
    selection: RuntimeAccountIdentitySelection;
  }>): RuntimeAccountIdentityRecordResult {
    const identity = 'providerAccountId' in input.selection
      ? {
          providerAccountId: input.selection.providerAccountId,
          accountLabel: input.selection.accountLabel,
        }
      : readCredentialAccountIdentity(input.selection.record);
    if (!identity) {
      return { status: 'suppressed', reason: 'missing_provider_account_id' };
    }
    return this.runtimeRegistry.recordRuntimeAccountIdentity({
      sessionId: input.sessionId,
      serviceId: input.selection.serviceId,
      groupId: input.selection.groupId ?? null,
      profileId: input.selection.profileId,
      providerAccountId: identity.providerAccountId,
      accountLabel: identity.accountLabel,
      observedAtMs: this.now(),
      source: input.selection.source,
      proofStrength: 'exact',
      groupGeneration: input.selection.groupGeneration ?? null,
    });
  }

  private resolveUsableSourceProviderAccountId(input: Readonly<{
    identity: RuntimeAccountIdentityEntry | null;
    serviceId: ConnectedServiceId;
    groupId: string;
    profileId: string;
    currentGroupGeneration: number | null;
  }>): string | null {
    const identity = input.identity;
    if (!identity) return null;
    if (identity.serviceId !== input.serviceId) return null;
    if (identity.groupId !== input.groupId) return null;
    if (identity.profileId !== input.profileId) return null;
    const currentGeneration = normalizeConnectedServiceQuotaGeneration(input.currentGroupGeneration);
    if (
      currentGeneration !== null
      && identity.groupGeneration !== null
      && identity.groupGeneration !== currentGeneration
    ) {
      return null;
    }
    return trimConnectedServiceQuotaString(identity.providerAccountId);
  }

  private async probeSourceProviderAccountIdForFanout(input: Readonly<{
    sourceSessionId: string;
    serviceId: ConnectedServiceId;
    groupId: string;
    profileId: string;
    currentGroupGeneration: number | null;
  }>): Promise<string | null> {
    if (!this.readRuntimeAccountIdentity) return null;

    let result: RuntimeAccountIdentityProbeResult;
    try {
      result = await this.readRuntimeAccountIdentity({
        sessionId: input.sourceSessionId,
        serviceId: input.serviceId,
        groupId: input.groupId,
        profileId: input.profileId,
        expectedGroupGeneration: input.currentGroupGeneration,
      });
    } catch {
      return null;
    }
    if (result.status !== 'verified' || result.proofStrength !== 'exact') return null;
    const strategy = result.strategy ?? 'provider_account_id';
    if (strategy !== 'provider_account_id') return null;

    const runtimeGroupId = trimConnectedServiceQuotaString(result.groupId);
    if (runtimeGroupId && runtimeGroupId !== input.groupId) return null;
    const runtimeProfileId = trimConnectedServiceQuotaString(result.profileId);
    if (runtimeProfileId && runtimeProfileId !== input.profileId) return null;
    const currentGeneration = normalizeConnectedServiceQuotaGeneration(input.currentGroupGeneration);
    const runtimeGeneration = normalizeConnectedServiceQuotaGeneration(result.groupGeneration);
    if (
      currentGeneration !== null
      && runtimeGeneration !== null
      && runtimeGeneration !== currentGeneration
    ) {
      return null;
    }

    const providerAccountId = trimConnectedServiceQuotaString(result.providerAccountId);
    if (!providerAccountId) return null;
    this.runtimeRegistry.recordRuntimeAccountIdentity({
      sessionId: input.sourceSessionId,
      serviceId: input.serviceId,
      groupId: runtimeGroupId ?? input.groupId,
      profileId: runtimeProfileId ?? input.profileId,
      providerAccountId,
      accountLabel: trimConnectedServiceQuotaString(result.accountLabel),
      observedAtMs: this.now(),
      source: result.source ?? 'runtime_identity_probe',
      proofStrength: 'exact',
      groupGeneration: runtimeGeneration ?? currentGeneration,
    });
    return providerAccountId;
  }

  private mergeSameAccountFanoutCandidates(
    indexedCandidates: ReadonlyArray<RuntimeAccountIdentityEntry | ReconciledRuntimeAccountIdentityEntry>,
    reconciledCandidates: ReadonlyArray<ReconciledRuntimeAccountIdentityEntry>,
  ): Array<RuntimeAccountIdentityEntry | ReconciledRuntimeAccountIdentityEntry> {
    const merged = new Map<string, RuntimeAccountIdentityEntry | ReconciledRuntimeAccountIdentityEntry>();
    for (const candidate of indexedCandidates) {
      merged.set(candidate.sessionId, candidate);
    }
    for (const candidate of reconciledCandidates) {
      merged.set(candidate.sessionId, candidate);
    }
    return Array.from(merged.values()).sort((left, right) => left.sessionId.localeCompare(right.sessionId));
  }

  private async reconcileIndexedSameAccountFanoutCandidates(input: Readonly<{
    sourceSessionId: string;
    serviceId: ConnectedServiceId;
    groupId: string;
    providerAccountId: string;
    indexedCandidates: ReadonlyArray<RuntimeAccountIdentityEntry>;
  }>): Promise<Array<RuntimeAccountIdentityEntry | ReconciledRuntimeAccountIdentityEntry>> {
    return await reconcileIndexedSameAccountFanoutCandidates({
      serviceId: input.serviceId,
      groupId: input.groupId,
      providerAccountId: input.providerAccountId,
      indexedCandidates: input.indexedCandidates,
      readRuntimeAccountIdentity: this.readRuntimeAccountIdentity,
      readPersistedSessionAccountIdentity: this.readPersistedSessionAccountIdentity,
      // Capability choke point: broker/shared-group-indirection providers (opencode/pi/claude —
      // `requiresExactRuntimeIdentity: false`) are DAEMON-authoritative; retain them via the indexed
      // identity instead of demanding a live probe their runtime cannot answer. codex still probes.
      resolveCandidateRequiresLiveIdentityProbe: async (candidate) =>
        runtimeAuthApplyRequiresLiveIdentityProbe(await this.resolveRuntimeAuthApplyCapability({
          sourceSessionId: input.sourceSessionId,
          targetSessionId: candidate.sessionId,
          serviceId: input.serviceId,
          groupId: input.groupId,
        })),
      isLiveIdentityProbeUnsupported: (sessionId) => this.liveIdentityProbeUnsupportedSessionIds.has(sessionId),
      markLiveIdentityProbeUnsupported: (sessionId) => { this.liveIdentityProbeUnsupportedSessionIds.add(sessionId); },
      now: this.now,
      recordRuntimeAccountIdentity: (entry) => this.runtimeRegistry.recordRuntimeAccountIdentity(entry),
      invalidateRuntimeAccountIdentity: (sessionId) => this.runtimeRegistry.invalidateRuntimeAccountIdentity(sessionId),
      ...(this.recordDiagnostic ? { recordDiagnostic: this.recordDiagnostic } : {}),
    });
  }

  private listActiveSameAccountFanoutCandidates(input: Readonly<{
    sourceSessionId: string;
    serviceId: ConnectedServiceId;
    groupId: string;
    excludeSessionIds: ReadonlySet<string>;
    currentGroupGenerationBySessionId: ReadonlyMap<string, number | null>;
  }>): ActiveSameAccountFanoutCandidate[] {
    const candidates: ActiveSameAccountFanoutCandidate[] = [];
    const seen = new Set<string>();
    for (const target of this.runtimeRegistry.listQuotaTargets()) {
      const sessionId = typeof target.sessionId === 'string' ? target.sessionId.trim() : '';
      if (!sessionId || sessionId === input.sourceSessionId || input.excludeSessionIds.has(sessionId) || seen.has(sessionId)) {
        continue;
      }
      const binding = extractActiveBindings(target)
        .find((candidate) => (
          candidate.serviceId === input.serviceId
          && candidate.groupId === input.groupId
        )) ?? null;
      if (!binding) continue;
      seen.add(sessionId);
      candidates.push({
        sessionId,
        serviceId: binding.serviceId,
        groupId: input.groupId,
        profileId: binding.profileId,
        groupGeneration: input.currentGroupGenerationBySessionId.get(sessionId) ?? null,
      });
    }
    return candidates.sort((left, right) => left.sessionId.localeCompare(right.sessionId));
  }

  /**
   * Durable cold-path fallback for the `provider_account_id` strategy: when the live runtime-identity
   * probe cannot VERIFY a candidate's account (unavailable/inexact — never a verified mismatch), retain
   * the candidate via its PERSISTED materialization identity if it proves the same failing account and
   * a matching group binding. Re-warms the (cold) runtime identity index so later ticks hit the fast
   * indexed path. Best-effort: a read failure or non-match yields null (candidate stays suppressed).
   */
  private async attemptColdPersistedFanoutFallback(input: Readonly<{
    serviceId: ConnectedServiceId;
    groupId: string;
    providerAccountId: string;
    candidate: ActiveSameAccountFanoutCandidate;
  }>): Promise<RuntimeAccountIdentityEntry | null> {
    if (!this.readPersistedSessionAccountIdentity) return null;
    let identity: Awaited<ReturnType<PersistedSessionAccountIdentityReader>>;
    try {
      identity = await this.readPersistedSessionAccountIdentity({
        sessionId: input.candidate.sessionId,
        serviceId: input.serviceId,
        groupId: input.candidate.groupId,
        profileId: input.candidate.profileId,
        expectedGroupGeneration: input.candidate.groupGeneration,
      });
    } catch {
      return null;
    }
    if (!identity) return null;
    const matched = persistedSessionAccountIdentityMatchesFailingAccount({
      identity,
      serviceId: input.serviceId,
      groupId: input.groupId,
      providerAccountId: input.providerAccountId,
      candidate: {
        serviceId: input.candidate.serviceId,
        groupId: input.candidate.groupId,
        groupGeneration: input.candidate.groupGeneration,
      },
    });
    if (!matched) return null;
    const retained: RuntimeAccountIdentityEntry = {
      sessionId: input.candidate.sessionId,
      serviceId: input.serviceId,
      groupId: input.candidate.groupId,
      profileId: input.candidate.profileId,
      providerAccountId: input.providerAccountId,
      accountLabel: null,
      observedAtMs: this.now(),
      source: 'persisted_materialization_identity',
      proofStrength: 'exact',
      groupGeneration: input.candidate.groupGeneration,
    };
    this.runtimeRegistry.recordRuntimeAccountIdentity(retained);
    this.recordDiagnostic?.({
      event: 'quota_work_deferred',
      phase: 'same_account_fanout',
      reason: 'same_account_fanout_retained_via_persisted_materialization_identity',
      sessionId: input.candidate.sessionId,
      serviceId: input.serviceId,
      groupId: input.groupId,
      expectedProviderAccountId: input.providerAccountId,
      decisionTrace: this.buildSameAccountFanoutDecisionTrace({
        proofSource: 'persisted_materialization_identity',
        sameAccountFanoutStrategy: 'provider_account_id',
        sourceSessionId: input.candidate.sessionId,
        sourceProfileId: input.candidate.profileId,
        expectedGroupGeneration: input.candidate.groupGeneration,
      }),
    });
    return retained;
  }

  private async reconcileColdSameAccountFanoutCandidates(input: Readonly<{
    strategy: ConnectedServiceSameAccountFanoutStrategy;
    sourceSessionId: string;
    sourceProfileId: string;
    serviceId: ConnectedServiceId;
    groupId: string;
    providerAccountId: string;
    expectedProviderAccountId: string | null;
    indexedCandidates: ReadonlyArray<RuntimeAccountIdentityEntry | ReconciledRuntimeAccountIdentityEntry>;
    sourceGroupGeneration: number | null;
    currentGroupGenerationBySessionId: ReadonlyMap<string, number | null>;
  }>): Promise<ReconciledColdSameAccountFanoutCandidates> {
    const activeCandidates = this.listActiveSameAccountFanoutCandidates({
      sourceSessionId: input.sourceSessionId,
      serviceId: input.serviceId,
      groupId: input.groupId,
      excludeSessionIds: new Set(input.indexedCandidates.map((candidate) => candidate.sessionId)),
      currentGroupGenerationBySessionId: input.currentGroupGenerationBySessionId,
    });
    if (activeCandidates.length === 0) {
      return { activeCandidateCount: 0, candidates: [] };
    }

    this.recordSameAccountFanoutSuppression({
      reason: 'same_account_fanout_identity_index_cold',
      serviceId: input.serviceId,
      groupId: input.groupId,
      sourceSessionId: input.sourceSessionId,
      sourceProfileId: input.sourceProfileId,
      proofSource: 'runtime_identity_index',
      sameAccountFanoutStrategy: input.strategy,
      expectedProviderAccountId: input.expectedProviderAccountId,
      expectedGroupGeneration: input.sourceGroupGeneration
        ?? input.currentGroupGenerationBySessionId.get(input.sourceSessionId)
        ?? null,
    });

    if (input.strategy === 'shared_group_auth_surface') {
      const sourceGeneration = normalizeConnectedServiceQuotaGeneration(
        input.sourceGroupGeneration
          ?? input.currentGroupGenerationBySessionId.get(input.sourceSessionId)
          ?? null,
      );
      const reconciled: ReconciledRuntimeAccountIdentityEntry[] = [];
      for (const candidate of activeCandidates) {
        const candidateGeneration = normalizeConnectedServiceQuotaGeneration(candidate.groupGeneration);
        if (sourceGeneration === null || candidateGeneration === null) {
          this.recordSameAccountFanoutSuppression({
            reason: 'registry_binding_missing_group_generation',
            serviceId: input.serviceId,
            groupId: input.groupId,
            sourceSessionId: input.sourceSessionId,
            sourceProfileId: input.sourceProfileId,
            proofSource: 'registry_binding',
            sameAccountFanoutStrategy: input.strategy,
            sessionId: candidate.sessionId,
            expectedProviderAccountId: input.expectedProviderAccountId,
            expectedProfileId: candidate.profileId,
            actualProfileId: candidate.profileId,
            expectedGroupId: candidate.groupId,
            actualGroupId: candidate.groupId,
            expectedGroupGeneration: sourceGeneration,
            actualGroupGeneration: candidateGeneration,
          });
          continue;
        }
        if (candidateGeneration !== sourceGeneration) {
          this.recordSameAccountFanoutSuppression({
            reason: 'registry_binding_group_generation_mismatch',
            serviceId: input.serviceId,
            groupId: input.groupId,
            sourceSessionId: input.sourceSessionId,
            sourceProfileId: input.sourceProfileId,
            proofSource: 'registry_binding',
            sameAccountFanoutStrategy: input.strategy,
            sessionId: candidate.sessionId,
            expectedProviderAccountId: input.expectedProviderAccountId,
            expectedProfileId: candidate.profileId,
            actualProfileId: candidate.profileId,
            expectedGroupId: candidate.groupId,
            actualGroupId: candidate.groupId,
            expectedGroupGeneration: sourceGeneration,
            actualGroupGeneration: candidateGeneration,
          });
          continue;
        }
        reconciled.push({
          proofStrategy: 'shared_group_auth_surface',
          sessionId: candidate.sessionId,
          serviceId: candidate.serviceId,
          groupId: candidate.groupId,
          profileId: candidate.profileId,
          accountLabel: null,
          observedAtMs: this.now(),
          source: 'group_switch_selection',
          proofStrength: 'exact',
          groupGeneration: candidateGeneration,
          runtime: {
            safeToApply: true,
            inProviderTurn: false,
          },
        });
      }
      return {
        activeCandidateCount: activeCandidates.length,
        candidates: reconciled,
      };
    }

    if (!this.readRuntimeAccountIdentity) {
      return { activeCandidateCount: activeCandidates.length, candidates: [] };
    }

    const reconciled: ReconciledRuntimeAccountIdentityEntry[] = [];
    for (const candidate of activeCandidates) {
      let result: RuntimeAccountIdentityProbeResult;
      try {
        result = await this.readRuntimeAccountIdentity({
          sessionId: candidate.sessionId,
          serviceId: candidate.serviceId,
          groupId: candidate.groupId,
          profileId: candidate.profileId,
          expectedGroupGeneration: candidate.groupGeneration,
        });
      } catch {
        const fallback = await this.attemptColdPersistedFanoutFallback({
          serviceId: input.serviceId,
          groupId: input.groupId,
          providerAccountId: input.providerAccountId,
          candidate,
        });
        if (fallback) {
          reconciled.push(fallback);
          continue;
        }
        this.recordSameAccountFanoutSuppression({
          reason: 'runtime_identity_probe_missing_exact_identity',
          serviceId: input.serviceId,
          groupId: input.groupId,
          sourceSessionId: input.sourceSessionId,
          sourceProfileId: input.sourceProfileId,
          proofSource: 'runtime_identity_probe',
          ...(this.readPersistedSessionAccountIdentity
            ? { proofSourcesTried: ['runtime_identity_probe', 'persisted_materialization_identity'] as const }
            : {}),
          sameAccountFanoutStrategy: input.strategy,
          sessionId: candidate.sessionId,
          expectedProviderAccountId: input.providerAccountId,
          expectedProfileId: candidate.profileId,
          actualProfileId: candidate.profileId,
          expectedGroupId: candidate.groupId,
          actualGroupId: candidate.groupId,
          expectedGroupGeneration: candidate.groupGeneration,
          actualGroupGeneration: candidate.groupGeneration,
        });
        continue;
      }

      const match = resolveRuntimeAccountIdentityFanoutMatch({
        strategy: input.strategy,
        serviceId: input.serviceId,
        groupId: input.groupId,
        providerAccountId: input.providerAccountId,
        candidate: {
          sessionId: candidate.sessionId,
          serviceId: candidate.serviceId,
          groupId: candidate.groupId,
          profileId: candidate.profileId,
          accountLabel: null,
          groupGeneration: candidate.groupGeneration,
        },
        result,
        observedAtMs: this.now(),
      });
      if (match.status === 'suppressed') {
        // A VERIFIED probe pointing at a genuinely different account is an authoritative veto. Only an
        // unverifiable probe (unavailable/inexact) is eligible for the durable persisted-identity fallback.
        if (result.status !== 'verified') {
          const fallback = await this.attemptColdPersistedFanoutFallback({
            serviceId: input.serviceId,
            groupId: input.groupId,
            providerAccountId: input.providerAccountId,
            candidate,
          });
          if (fallback) {
            reconciled.push(fallback);
            continue;
          }
        }
        this.recordSameAccountFanoutSuppression({
          reason: match.reason,
          serviceId: input.serviceId,
          groupId: input.groupId,
          sourceSessionId: input.sourceSessionId,
          sourceProfileId: input.sourceProfileId,
          proofSource: 'runtime_identity_probe',
          ...(this.readPersistedSessionAccountIdentity && result.status !== 'verified'
            ? { proofSourcesTried: ['runtime_identity_probe', 'persisted_materialization_identity'] as const }
            : {}),
          sameAccountFanoutStrategy: input.strategy,
          ...match.diagnostic,
        });
        continue;
      }
      if (match.staleExpectedStateReconciled) {
        this.recordDiagnostic?.({
          event: 'quota_work_suppressed',
          phase: 'same_account_fanout',
          reason: 'runtime_identity_probe_stale_expected_state_reconciled',
        });
      }
      if (input.strategy === 'provider_account_id' && 'providerAccountId' in match.entry) {
        this.runtimeRegistry.recordRuntimeAccountIdentity(match.entry);
      }
      reconciled.push(match.entry);
    }
    return {
      activeCandidateCount: activeCandidates.length,
      candidates: reconciled,
    };
  }

  private buildQuotaPersistenceKey(input: Readonly<{
    serviceId: ConnectedServiceId;
    profileId: string;
  }>): Readonly<{ key: string; diagnostics: Record<string, string> }> {
    this.refreshQuotaPersistenceAccountScope();
    return buildQuotaPersistenceKey({
      serverScope: this.quotaPersistenceServerScope,
      accountScope: this.quotaPersistenceAccountScope,
      serviceId: input.serviceId,
      profileId: input.profileId,
    });
  }

  private deriveQuotaFingerprintHmacKey(): Uint8Array {
    return deriveQuotaSnapshotFingerprintHmacKey({
      keyMaterial: this.credentials.encryption
        ? this.credentials.encryption.type === 'legacy'
          ? this.credentials.encryption.secret
          : this.credentials.encryption.machineKey
        : new TextEncoder().encode(`plain:${this.quotaPersistenceServerScope}:${this.quotaPersistenceAccountScope.kind === 'known' ? this.quotaPersistenceAccountScope.value : 'unknown-account'}`),
      serverScope: this.quotaPersistenceServerScope,
      accountScope: this.quotaPersistenceAccountScope.kind === 'known'
        ? this.quotaPersistenceAccountScope.value
        : 'unknown-account',
    });
  }

  private refreshQuotaPersistenceAccountScope(): void {
    if (!this.quotaPersistenceAccountScopeCanRefresh) return;
    const nextScope = resolveQuotaPersistenceAccountScope(this.credentials);
    if (nextScope.kind !== 'known') return;
    if (
      this.quotaPersistenceAccountScope.kind === 'known'
      && this.quotaPersistenceAccountScope.value === nextScope.value
    ) {
      return;
    }
    this.quotaPersistenceAccountScope = nextScope;
    this.quotaFingerprintHmacKey = this.deriveQuotaFingerprintHmacKey();
  }

  private computeQuotaMaterialFingerprint(snapshot: ConnectedServiceQuotaSnapshotV1): string {
    this.refreshQuotaPersistenceAccountScope();
    return computeQuotaSnapshotFingerprint(snapshot, this.quotaFingerprintHmacKey);
  }

  private shouldRetryQuotaPersistence(error: unknown): boolean {
    if (error instanceof UnknownAccountModeQuotaPersistenceError) return false;
    if (error instanceof DaemonServerWorkQuotaPersistenceError) {
      if (error.outcome.status === 'deferred') return true;
      if (error.outcome.status !== 'failed') return false;
      return error.outcome.classification.retryable;
    }
    return classifyDaemonServerWorkError(error).retryable;
  }

  private async flushInBandQuotaPersistencePayload(payload: InBandQuotaPersistencePayload): Promise<void> {
    await this.persistQuotaSnapshotWithServerWork({
      serviceId: payload.serviceId,
      profileId: payload.profileId,
      snapshot: payload.snapshot,
      materialFingerprint: payload.materialFingerprint,
    });

    this.persistedInBandQuotaStateByKey.set(this.buildQuotaPersistenceKey(payload).key, {
      snapshot: payload.snapshot,
      fingerprint: payload.materialFingerprint,
      status: payload.status,
      fetchedAt: payload.snapshot.fetchedAt,
    });
  }

  private async persistQuotaSnapshotWithServerWork(input: Readonly<{
    accountMode?: 'e2ee' | 'plain';
    serviceId: ConnectedServiceId;
    profileId: string;
    snapshot: ConnectedServiceQuotaSnapshotV1;
    materialFingerprint?: string;
    sourceProviderAccountId?: string | null;
    refreshError?: ProviderAccountUsageDiagnosticV1;
    requireProfileSource?: boolean;
  }>): Promise<void> {
    const run = async (payload: typeof input): Promise<void> => {
      const accountMode = payload.accountMode ?? await resolveConnectedServiceAccountMode(this.api, { refresh: true });
      if (accountMode === 'unknown') {
        invalidateConnectedServiceAccountMode(this.api);
        throw new UnknownAccountModeQuotaPersistenceError();
      }
      const source = await this.persistQuotaSnapshot({
        ...payload,
        accountMode,
      });
      if (payload.requireProfileSource && source?.status === 'skipped') {
        throw new Error('provider_account_usage_profile_source_skipped');
      }
    };

    if (this.quotaPersistenceServerWorkScheduler) {
      const outcome = await this.quotaPersistenceServerWorkScheduler.enqueue({
        purpose: 'connectedServiceQuotaPersistence',
        kind: 'latestStateWrite',
        key: this.buildQuotaPersistenceKey(input).key,
        payload: input,
        payloadBytes: JSON.stringify(input.snapshot).length,
        run,
      });
      if (outcome.status !== 'written') throw new DaemonServerWorkQuotaPersistenceError(outcome);
      return;
    }

    await run(input);
  }

  private async persistQuotaSnapshot(input: Readonly<{
    accountMode: 'e2ee' | 'plain';
    serviceId: ConnectedServiceId;
    profileId: string;
    snapshot: ConnectedServiceQuotaSnapshotV1;
    materialFingerprint?: string;
    sourceProviderAccountId?: string | null;
    refreshError?: ProviderAccountUsageDiagnosticV1;
  }>) {
    const observedSnapshot = buildProviderAccountUsageSnapshotFromConnectedServiceQuotaObservation({
      snapshot: input.snapshot,
      observedAtMs: input.refreshError?.observedAtMs ?? input.snapshot.fetchedAtMs ?? input.snapshot.fetchedAt,
      sourceProviderAccountId: input.sourceProviderAccountId,
      refreshError: input.refreshError,
    });
    const providerAccountUsageSnapshot = this.subscriptionEnabled
      ? observedSnapshot
      : splitProviderAccountUsageSubscription(observedSnapshot).snapshot;
    const status = deriveProviderAccountUsageStatus(providerAccountUsageSnapshot);
    const materialFingerprint = input.materialFingerprint
      ?? computeProviderAccountUsageSnapshotFingerprint(providerAccountUsageSnapshot, this.quotaFingerprintHmacKey);
    const canPersistSourceLink = canRecordProviderAccountUsageSourceLinks({
      snapshot: providerAccountUsageSnapshot,
      sourceProviderAccountId: input.sourceProviderAccountId,
    });
    if (input.accountMode === 'plain') {
      if (typeof this.api.registerProviderAccountUsageSnapshotPlain !== 'function') {
        throw new Error('Provider account usage plaintext persistence route unavailable');
      }
      return await this.api.registerProviderAccountUsageSnapshotPlain({
        recordId: providerAccountUsageSnapshot.recordId,
        ...(canPersistSourceLink ? {
          source: {
            serviceId: input.serviceId,
            profileId: input.profileId,
            bindingKind: 'profile' as const,
          },
        } : {}),
        content: { t: 'plain', v: providerAccountUsageSnapshot },
        metadata: {
          fetchedAt: providerAccountUsageSnapshot.fetchedAtMs,
          staleAfterMs: providerAccountUsageSnapshot.staleAfterMs,
          status,
          materialFingerprint,
        },
      });
    }

    const sealed = sealProviderAccountUsageSnapshot({
      material: this.resolveAccountScopedEncryptionMaterial(),
      snapshot: providerAccountUsageSnapshot,
      randomBytes: this.randomBytes,
    });
    if (typeof this.api.registerProviderAccountUsageSnapshotSealed !== 'function') {
      throw new Error('Provider account usage sealed persistence route unavailable');
    }
    return await this.api.registerProviderAccountUsageSnapshotSealed({
      recordId: providerAccountUsageSnapshot.recordId,
      recordKey: providerAccountUsageSnapshot.recordKey,
      ...(canPersistSourceLink ? {
        source: {
          serviceId: input.serviceId,
          profileId: input.profileId,
          bindingKind: 'profile' as const,
        },
      } : {}),
      sealed,
      metadata: {
        fetchedAt: providerAccountUsageSnapshot.fetchedAtMs,
        staleAfterMs: providerAccountUsageSnapshot.staleAfterMs,
        status,
        materialFingerprint,
        ...(input.refreshError?.observedAtMs !== undefined ? { refreshErrorAt: input.refreshError.observedAtMs } : {}),
      },
    });
  }

  private recordPersistedInBandQuotaStateFromExisting(input: Readonly<{
    serviceId: ConnectedServiceId;
    profileId: string;
    snapshot: ConnectedServiceQuotaSnapshotV1;
    existing: ExistingQuotaSnapshotResponse;
  }>): void {
    const metadata = input.existing?.metadata;
    const status = metadata?.status ?? deriveQuotaSnapshotStatus(input.snapshot);
    const fetchedAt = readFiniteNonNegativeMs(metadata?.fetchedAt) ?? input.snapshot.fetchedAt;
    const materialFingerprint = typeof metadata?.materialFingerprint === 'string' && metadata.materialFingerprint.trim()
      ? metadata.materialFingerprint
      : this.computeQuotaMaterialFingerprint(input.snapshot);
    const refreshRequestedAt = readFiniteNonNegativeMs(metadata?.refreshRequestedAt);
    this.persistedInBandQuotaStateByKey.set(this.buildQuotaPersistenceKey(input).key, {
      snapshot: input.snapshot,
      fingerprint: materialFingerprint,
      status,
      fetchedAt,
      ...(refreshRequestedAt === null ? {} : { refreshRequestedAt }),
    });
  }

  private recordRuntimeProfileSnapshot(input: Readonly<{
    serviceId: ConnectedServiceId;
    profileId: string;
    snapshot: ConnectedServiceQuotaSnapshotV1;
    verifiedCredentialFingerprint?: string | null;
  }>): void {
    this.runtimeQuotaSnapshots?.recordProfileSnapshot(input);
  }

  private async recordFetchedQuotaSnapshotAsAccountUsage(input: Readonly<{
    serviceId: ConnectedServiceId;
    profileId: string;
    snapshot: ConnectedServiceQuotaSnapshotV1;
    now: number;
    accountMode?: ResolvedQuotaStorageMode | null;
    sourceProviderAccountId?: string | null;
    groupId?: string | null;
    groupContexts?: ReadonlyArray<ConnectedServiceQuotaGroupContext> | null;
    groupTargets?: ReadonlyArray<ActiveGroupQuotaSwitchTarget> | null;
    persistDurably?: boolean;
    refreshError?: ProviderAccountUsageDiagnosticV1;
    onPersistenceSettled?: () => void;
    onPersistenceQueued?: (resume: () => boolean) => void;
    forceFreshness?: boolean;
  }>): Promise<ProviderAccountUsageSnapshotV1 | null> {
    return await recordFetchedQuotaSnapshotAsAccountUsage({
      accountUsageStore: this.accountUsageStore,
      accountUsagePersistence: this.accountUsagePersistence,
      quotaFingerprintHmacKey: this.quotaFingerprintHmacKey,
      persistQuotaSnapshotWithServerWork: (payload) => this.persistQuotaSnapshotWithServerWork(payload),
      handleAccountUsageChanged: (payload) => this.handleAccountUsageChanged(payload),
    }, input);
  }

  private makeQuotaLifecycleGroupKey(input: Readonly<{ serviceId: ConnectedServiceId; groupId: string }>): string {
    return `${input.serviceId}\u0000${input.groupId.trim()}`;
  }

  private readQuotaLifecycleState(input: Readonly<{
    serviceId: ConnectedServiceId;
    groupId: string;
  }>): ConnectedServiceAuthGroupQuotaLifecycleState {
    return this.quotaLifecycleStateByGroupKey.get(this.makeQuotaLifecycleGroupKey(input)) ?? { status: 'unblocked' };
  }

  private recordQuotaLifecycleEvaluationState(input: Readonly<{
    serviceId: ConnectedServiceId;
    groupId: string;
    nextState: ConnectedServiceAuthGroupQuotaLifecycleState;
  }>): void {
    const key = this.makeQuotaLifecycleGroupKey(input);
    if (input.nextState.status === 'unblocked') {
      this.quotaLifecycleStateByGroupKey.delete(key);
      return;
    }
    this.quotaLifecycleStateByGroupKey.set(key, input.nextState);
  }

  private buildAccountUsageSnapshotsByGroupProfile(input: Readonly<{
    group: ConnectedServiceAuthGroupV1;
    changedProfileId?: string | null;
    changedSnapshot?: ProviderAccountUsageSnapshotV1 | null;
    changedGroupGeneration?: number | null;
  }>): Map<string, ProviderAccountUsageSnapshotV1> {
    if (!this.accountUsageStore) return new Map();
    return resolveAccountUsageSnapshotsByGroupProfile({
      group: input.group,
      accountUsageStore: this.accountUsageStore,
      changedProfileId: input.changedProfileId,
      changedSnapshot: input.changedSnapshot,
      changedGroupGeneration: normalizeConnectedServiceQuotaGeneration(input.changedGroupGeneration),
    });
  }

  private evaluateGroupQuotaLifecycleFromAccountUsage(input: Readonly<{
    mode: 'live_account_usage_change' | 'cold_reconstruction';
    group: ConnectedServiceAuthGroupV1;
    changedProfileId: string;
    changedGroupGeneration: number;
    changedSnapshot?: ProviderAccountUsageSnapshotV1 | null;
    now: number;
  }>) {
    const snapshotsByProfileId = this.buildAccountUsageSnapshotsByGroupProfile({
      group: input.group,
      changedProfileId: input.changedProfileId,
      changedSnapshot: input.changedSnapshot ?? null,
      changedGroupGeneration: input.changedGroupGeneration,
    });
    return evaluateConnectedServiceAuthGroupQuotaLifecycle({
      mode: input.mode,
      group: input.group,
      changedProfileId: input.changedProfileId,
      changedGroupGeneration: input.changedGroupGeneration,
      previousState: this.readQuotaLifecycleState({
        serviceId: input.group.serviceId,
        groupId: input.group.groupId,
      }),
      snapshotsByProfileId,
      activeSessionIds: this.resolveActiveSessionIdsForGroup(input.group.serviceId, input.group.groupId),
      nowMs: input.now,
      quotaFreshnessMs: this.quotaLifecycleFreshnessMs,
    });
  }

  private async maybeClearStaleMemberLimitersForGroupQuotaSnapshot(input: Readonly<{
    serviceId: ConnectedServiceId;
    groupId: string;
    profileId: string;
    now: number;
    signal?: AbortSignal;
  }>): Promise<void> {
    if (!this.runtimeQuotaSnapshots) return;
    if (typeof this.api.getConnectedServiceAuthGroup !== 'function') return;

    const group = await this.api.getConnectedServiceAuthGroup({
      serviceId: input.serviceId,
      groupId: input.groupId,
      signal: input.signal,
    }).catch(() => null);
    if (!group) return;
    if (input.signal?.aborted) return;

    const reconciledGroup = await this.clearStaleMemberLimitersWithFreshEvidence({ group, ...input });
    await this.evaluateGroupQuotaLifecycle({
      group: reconciledGroup ?? group,
      changedProfileId: input.profileId,
      now: input.now,
    });
  }

  private async clearStaleMemberLimitersWithFreshEvidence(input: Readonly<{
    group: ConnectedServiceAuthGroupV1;
    serviceId: ConnectedServiceId;
    groupId: string;
    profileId: string;
    now: number;
  }>): Promise<ConnectedServiceAuthGroupV1 | null> {
    if (!this.runtimeQuotaSnapshots) return null;
    if (typeof this.api.updateConnectedServiceAuthGroupRuntimeState !== 'function') return null;

    const runtimeState = this.runtimeQuotaSnapshots.buildMemberStates({
      serviceId: input.serviceId,
      groupId: input.groupId,
      capturedAtMs: input.now,
      quotaLimitSelection: input.group.policy.quotaLimitSelection,
    }).get(input.profileId) ?? null;
    const quotaSnapshot = runtimeState?.quotaSnapshot ?? null;
    if (!quotaSnapshot) return null;

    let group = input.group;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const member = group.members.find((candidate) => candidate.profileId === input.profileId) ?? null;
      if (!member) return null;
      const reconciledState = reconcileMemberRuntimeStateWithFreshQuotaEvidence({
        state: member.state as ConnectedServiceAuthGroupMemberRuntimeState,
        quotaSnapshot,
        quotaFreshnessMs: this.quotaLifecycleFreshnessMs,
        policy: normalizeConnectedServiceAuthGroupPolicy(group.policy),
        nowMs: input.now,
      });
      if (!reconciledState || reconciledState === member.state) return null;
      try {
        const updated = await this.api.updateConnectedServiceAuthGroupRuntimeState({
          serviceId: input.serviceId,
          groupId: input.groupId,
          expectedGeneration: group.generation,
          expectedRuntimeStateRevision: group.runtimeStateRevision,
          memberStates: [{
            profileId: input.profileId,
            state: reconciledState,
          }],
        });
        logMemberRuntimeStatePositiveEvidenceClear({
          serviceId: input.serviceId,
          groupId: input.groupId,
          profileId: input.profileId,
          evidenceKind: 'fresh_quota',
          before: member.state,
          after: reconciledState,
        });
        return updated;
      } catch (error) {
        if (!(error instanceof ConnectedServiceAuthGroupRuntimeStateRevisionConflictError) || attempt === 1) return null;
        const latest = await this.api.getConnectedServiceAuthGroup?.({
          serviceId: input.serviceId,
          groupId: input.groupId,
        }).catch(() => null);
        if (!latest || latest.generation !== group.generation) return null;
        group = latest;
      }
    }
    return null;
  }

  private resolveActiveSessionIdsForGroup(serviceId: ConnectedServiceId, groupId: string): string[] {
    const sessionIds: string[] = [];
    for (const target of this.runtimeRegistry.listQuotaTargets()) {
      const sessionId = typeof target.sessionId === 'string' ? target.sessionId.trim() : '';
      if (!sessionId || sessionIds.includes(sessionId)) continue;
      for (const entry of extractActiveBindings(target)) {
        if (entry.serviceId !== serviceId) continue;
        if ((entry.groupId ?? '') !== groupId) continue;
        sessionIds.push(sessionId);
        break;
      }
    }
    return sessionIds;
  }

  /**
   * RD-QUO-13: edge-triggered group quota lifecycle (blocked/recovered) producer hook.
   *
   * Runs the same eligibility pass the switch coordinator uses (`allowCurrentProfileRetry`
   * so the active member counts when eligible). `no_eligible_members` with live group-bound
   * sessions emits `blocked` once; a later pass that frees any member emits `recovered`
   * once. Manual-strategy groups are user-driven and never emit.
   */
  private async evaluateGroupQuotaLifecycle(input: Readonly<{
    group: ConnectedServiceAuthGroupV1;
    changedProfileId?: string;
    now: number;
  }>): Promise<void> {
    const evaluation = this.evaluateGroupQuotaLifecycleFromAccountUsage({
      mode: 'cold_reconstruction',
      group: input.group,
      changedProfileId: input.changedProfileId ?? input.group.activeProfileId ?? '',
      changedGroupGeneration: input.group.generation,
      now: input.now,
    });
    this.recordQuotaLifecycleEvaluationState({
      serviceId: input.group.serviceId,
      groupId: input.group.groupId,
      nextState: evaluation.nextState,
    });
  }

  private makeGroupSwitchCheckKey(input: ActiveGroupQuotaSwitchTarget): string {
    return `${input.serviceId}\u0000${input.groupId}`;
  }

  private collectActiveGroupTargetsForBinding(input: Readonly<{
    serviceId: ConnectedServiceId;
    profileId: string;
  }>): ActiveGroupQuotaSwitchTarget[] {
    const out: ActiveGroupQuotaSwitchTarget[] = [];
    for (const target of this.runtimeRegistry.listQuotaTargets()) {
      const sessionId = typeof target.sessionId === 'string' ? target.sessionId.trim() : '';
      if (!sessionId) continue;
      const bindings = extractActiveBindings(target);
      for (const entry of bindings) {
        const groupId = typeof entry.groupId === 'string' ? entry.groupId.trim() : '';
        if (
          entry.serviceId !== input.serviceId
          || entry.profileId !== input.profileId
          || !groupId
        ) {
          continue;
        }
        out.push({
          sessionId,
          serviceId: entry.serviceId,
          groupId,
          activeProfileId: entry.profileId,
          groupGeneration: entry.groupGeneration ?? null,
        });
      }
    }
    return out;
  }

  private computeBoundedJitterMs(maxMs: number): number {
    const capped = Math.max(0, Math.trunc(maxMs));
    if (capped <= 0) return 0;
    const bytes = this.randomBytes(4);
    const u32 =
      ((bytes[0] ?? 0) << 24) |
      ((bytes[1] ?? 0) << 16) |
      ((bytes[2] ?? 0) << 8) |
      (bytes[3] ?? 0);
    const normalized = (u32 >>> 0) / 0xffffffff;
    return Math.trunc(normalized * capped);
  }

  private checkQuotaWorkGate(phase: QuotaWorkPhase): DaemonServerWorkGateResult {
    const result = this.quotaWorkGate?.() ?? { status: 'open' as const };
    if (result.status === 'open') return result;
    const reason = result.reason.trim() || result.status;
    this.recordDiagnostic?.({
      event: result.status === 'suppressed' ? 'quota_work_suppressed' : 'quota_work_deferred',
      phase,
      reason,
      ...('retryAfterMs' in result && typeof result.retryAfterMs === 'number'
        ? { retryAfterMs: Math.max(0, Math.trunc(result.retryAfterMs)) }
        : {}),
    });
    return result;
  }

  private async shouldRunSoftSwitchForTarget(target: ActiveGroupQuotaSwitchTarget): Promise<boolean> {
    const policyGuard = this.softSwitchPolicyGuard;
    if (policyGuard) {
      let policyResult: SoftSwitchPolicyGuardResult;
      try {
        policyResult = await policyGuard({
          sessionId: target.sessionId,
          serviceId: target.serviceId,
          groupId: target.groupId,
          activeProfileId: target.activeProfileId,
          reason: 'soft_threshold',
        });
      } catch {
        this.recordDiagnostic?.({
          event: 'quota_work_suppressed',
          phase: 'soft_switch',
          reason: 'quota_soft_switch_policy_guard_failed',
        });
        return false;
      }
      if (policyResult.status !== 'allow') {
        this.recordDiagnostic?.({
          event: 'quota_work_suppressed',
          phase: 'soft_switch',
          reason: policyResult.reason.trim() || 'quota_soft_switch_suppressed_policy_guard',
        });
        return false;
      }
    }

    return true;
  }

  private async persistCredentialHealthForQuotaFailure(input: Readonly<{
    serviceId: ConnectedServiceId;
    profileId: string;
    expectedCredentialRevision: ConnectedServiceCredentialRevisionV1 | null;
    credentialExpired?: boolean;
    error: unknown;
    now: number;
    retryAfterBackoffMinMs?: number;
    suspendAtCap?: boolean;
    signal?: AbortSignal;
  }>): Promise<Readonly<{
    status: ConnectedServiceCredentialHealthV1['status'];
    reauthCredentialRevision?: string | null;
    healthSuperseded?: boolean;
  }> | null> {
    if (!isQuotaAuthFailure(input.error)) return null;
    const updateHealth = this.api.updateConnectedServiceCredentialHealth;
    if (typeof updateHealth !== 'function') return null;
    const bindingKey = this.makeBindingKey({ serviceId: input.serviceId, profileId: input.profileId });
    const existingFailureState = this.failureStateByBindingKey.get(bindingKey);
    const consecutiveFailures = Math.max(
      1,
      Math.trunc(existingFailureState?.consecutiveFailures ?? 0) + 1,
    );
    let health = buildQuotaAuthFailureCredentialHealth(input.error, input.now, {
      consecutiveFailuresBeforeCurrent: existingFailureState?.consecutiveFailures ?? 0,
    });
    if (existingFailureState?.awaitingQuotaAfterCredentialRefresh && !input.credentialExpired) {
      // Renewal proved the credential could rotate. A refusal of the follow-up
      // usage read belongs to quota, and must pass through its existing backoff.
      const { awaitingQuotaAfterCredentialRefresh: _awaitingQuota, ...failure } = existingFailureState;
      this.failureStateByBindingKey.set(bindingKey, failure);
      this.applyFailureBackoff({
        now: this.now(), key: bindingKey, retryAfterMs: readQuotaRetryAfterMs(input.error),
        retryAfterBackoffMinMs: input.retryAfterBackoffMinMs, suspendAtCap: input.suspendAtCap,
      });
      if (!health.reconnectRequired) return null;
    } else if (shouldProbeCredentialRefreshForQuotaFailure(input.error, {
      consecutiveFailures,
      credentialExpired: input.credentialExpired === true,
    })) {
      const refreshProbe = this.refreshConnectedServiceCredentialForQuota;
      let probe: ConnectedServiceQuotaCredentialRefreshOutcome | null = null;
      if (refreshProbe) {
        try {
          const probed = await awaitWithAbortSignal(
            refreshProbe({
              serviceId: input.serviceId,
              profileId: input.profileId,
              force: true,
              reason: 'auth_failure',
              ...(input.expectedCredentialRevision
                ? { expectedCredentialRevision: input.expectedCredentialRevision }
                : {}),
            }),
            input.signal,
          );
          if (probed === QUOTA_CREDENTIAL_ABORTED || input.signal?.aborted) {
            return null;
          }
          probe = probed;
        } catch {
          if (input.signal?.aborted) {
            return null;
          }
          // A failed probe is inconclusive. Keep the quota failure retryable and
          // let the bounded probe counter decide when reconnection is required.
        }
      }
      if (probe?.reauthRequired === true) {
        // The refresh coordinator (canonical owner of refresh-failure health) proved this
        // credential needs reconnection — permanent provider auth failure (e.g. 401
        // refresh_token_invalidated) or an existing needs_reauth latch — and owns persistence
        // of the provider error code. Do NOT overwrite the latch with a retryable
        // status: that clobber kept dead accounts in the proactive probe rotation forever
        // (codex4 quota_bridge retry storm, 2026-07-09).
        return { status: 'needs_reauth', reauthCredentialRevision: probe.reauthCredentialRevision };
      }
      if (probe?.record) {
        // The refresh owner already persisted connected health for the newly
        // committed revision. The quota failure belongs to the predecessor
        // credential and must not overwrite that successful refresh result.
        const retryAfterMs = readQuotaRetryAfterMs(input.error);
        if (retryAfterMs !== null) {
          this.applyFailureBackoff({ now: this.now(), key: bindingKey,
            retryAfterMs, retryAfterBackoffMinMs: input.retryAfterBackoffMinMs });
        }
        const { inconclusiveRefreshProbeCount: _inconclusive, ...quotaFailure } =
          this.failureStateByBindingKey.get(bindingKey) ?? { consecutiveFailures: 0, nextAllowedAt: input.now };
        this.failureStateByBindingKey.set(bindingKey, { ...quotaFailure, awaitingQuotaAfterCredentialRefresh: true });
        return { status: 'connected' };
      }
      const providerStatus = isRecord(input.error) ? input.error.status : undefined;
      const inconclusiveRefreshProbeCount = (existingFailureState?.inconclusiveRefreshProbeCount ?? 0) + 1;
      if (
        providerStatus !== 403
        && inconclusiveRefreshProbeCount >= QUOTA_AUTH_FAILURE_INCONCLUSIVE_PROBE_LIMIT
      ) {
        health = { ...health, status: 'needs_reauth', reconnectRequired: true };
      } else {
        this.failureStateByBindingKey.set(bindingKey, {
          ...(existingFailureState ?? { consecutiveFailures: 0, nextAllowedAt: input.now }),
          inconclusiveRefreshProbeCount,
        });
      }
    }
    if (input.signal?.aborted) return null;
    const settlement = await awaitWithAbortSignal(updateHealth.call(this.api, {
      serviceId: input.serviceId,
      profileId: input.profileId,
      ...(input.expectedCredentialRevision
        ? { expectedCredentialRevision: input.expectedCredentialRevision }
        : {}),
      health,
      ...(input.signal ? { signal: input.signal } : {}),
    }), input.signal);
    if (settlement === QUOTA_CREDENTIAL_ABORTED || input.signal?.aborted) return null;
    const superseded = isRecord(settlement) && 'error' in settlement;
    return {
      status: health.status,
      ...(superseded
        ? { healthSuperseded: true }
        : health.status === 'needs_reauth' && input.expectedCredentialRevision
          ? { reauthCredentialRevision: input.expectedCredentialRevision }
          : {}),
    };
  }

  private async maybeRequestActiveGroupSwitchForSnapshot(input: Readonly<{
    now: number;
    targets: ReadonlyArray<ActiveGroupQuotaSwitchTarget> | undefined;
  }>): Promise<void> {
    const authGroupSwitchCoordinator = this.authGroupSwitchCoordinator;
    if (!authGroupSwitchCoordinator || !input.targets || input.targets.length === 0) return;
    if (this.checkQuotaWorkGate('soft_switch').status !== 'open') return;
    const targetsByKey = new Map<string, ActiveGroupQuotaSwitchTarget[]>();
    for (const target of input.targets) {
      const key = this.makeGroupSwitchCheckKey(target);
      const existingTargets = targetsByKey.get(key);
      if (existingTargets) {
        existingTargets.push(target);
      } else {
        targetsByKey.set(key, [target]);
      }
    }
    for (const [key, targets] of targetsByKey.entries()) {
      const nextCheckAt = this.groupSwitchCheckAtByKey.get(key);
      if (typeof nextCheckAt === 'number' && input.now < nextCheckAt) {
        continue;
      }
      this.groupSwitchCheckAtByKey.set(
        key,
        input.now + this.groupSwitchCheckMinIntervalMs + this.computeBoundedJitterMs(this.groupSwitchCheckJitterMs),
      );
      const firstTarget = targets[0];
      if (!firstTarget) continue;
      const targetEligibility = await this.resolveGroupSwitchTargetEligibility({
        serviceId: firstTarget.serviceId,
        groupId: firstTarget.groupId,
      });
      if (targetEligibility.status === 'no_eligible_target') {
        this.recordNoEligibleSoftSwitchTarget(targetEligibility);
        if (targetEligibility.retryAfterMs !== null) {
          this.groupSwitchCheckAtByKey.set(key, input.now + targetEligibility.retryAfterMs);
        }
        continue;
      }
      if (targetEligibility.status === 'no_meaningfully_better_target') {
        this.recordNoMeaningfullyBetterSoftSwitchTarget(targetEligibility);
        if (targetEligibility.retryAfterMs !== null) {
          this.groupSwitchCheckAtByKey.set(key, input.now + targetEligibility.retryAfterMs);
        }
        continue;
      }
      if (targetEligibility.status === 'unknown') {
        this.recordUnknownSoftSwitchTargetEligibility(targetEligibility);
        continue;
      }
      const observedProfileId = targetEligibility.sourceProfileId?.trim() ?? '';
      if (!observedProfileId) {
        this.recordUnknownSoftSwitchTargetEligibility({
          status: 'unknown',
          reason: 'selection_unknown',
        });
        continue;
      }
      const allowedTargets: ActiveGroupQuotaSwitchTarget[] = [];
      for (const target of targets) {
        if (await this.shouldRunSoftSwitchForTarget(target)) {
          allowedTargets.push(target);
        }
      }
      for (const target of allowedTargets) {
        this.recordDiagnostic?.({
          event: 'quota_work_requested',
          phase: 'soft_switch',
          reason: 'soft_switch_requested',
          sessionId: target.sessionId,
          serviceId: target.serviceId,
          groupId: target.groupId,
          activeProfileId: target.activeProfileId,
          eligibilityStatus: targetEligibility.status,
          ...(targetEligibility.sourceProfileId === undefined
            ? {}
            : { sourceProfileId: targetEligibility.sourceProfileId }),
          ...(targetEligibility.sourceRemainingPercent === undefined
            ? {}
            : { sourceRemainingPercent: targetEligibility.sourceRemainingPercent }),
          ...(targetEligibility.sourceThresholdPercent === undefined
            ? {}
            : { sourceThresholdPercent: targetEligibility.sourceThresholdPercent }),
          ...(targetEligibility.sourceProjected === undefined
            ? {}
            : { sourceProjected: targetEligibility.sourceProjected }),
          ...(targetEligibility.selectedProfileId === undefined
            ? {}
            : { selectedProfileId: targetEligibility.selectedProfileId }),
          ...(targetEligibility.selectedRemainingPercent === undefined
            ? {}
            : { selectedRemainingPercent: targetEligibility.selectedRemainingPercent }),
          targetCount: targets.length,
          allowedTargetCount: allowedTargets.length,
        });
      }
      await this.decideAndApplyAuthGroupGeneration({
        reason: 'soft_threshold',
        observedProfileId,
        targets: allowedTargets.map((target) => ({
          sessionId: target.sessionId,
          serviceId: target.serviceId,
          groupId: target.groupId,
          fromProfileId: target.activeProfileId,
        })),
      });
    }
  }

  private async readCurrentQuotaGroupForContext(input: Readonly<{
    serviceId: ConnectedServiceId;
    groupId: string;
    signal?: AbortSignal;
  }>): Promise<ConnectedServiceAuthGroupV1 | null> {
    if (typeof this.api.getConnectedServiceAuthGroup !== 'function') return null;
    const group = await this.api.getConnectedServiceAuthGroup({
      serviceId: input.serviceId,
      groupId: input.groupId,
      signal: input.signal,
    }).catch(() => null);
    if (!group) return null;
    if (group.serviceId !== input.serviceId || group.groupId !== input.groupId) return null;
    return group;
  }

  private buildQuotaGroupContextsForProfile(input: Readonly<{
    group: ConnectedServiceAuthGroupV1 | null;
    profileId: string;
  }>): ReadonlyArray<ConnectedServiceQuotaGroupContext> | undefined {
    if (!input.group) return undefined;
    const profileId = input.profileId.trim();
    if (!profileId) return undefined;
    const isCurrentMember = input.group.members.some((member) => member.profileId.trim() === profileId);
    return isCurrentMember
      ? [{ groupId: input.group.groupId, groupGeneration: input.group.generation }]
      : undefined;
  }

  public scheduleCurrentSourceRefresh(
    sources: readonly ConnectedServiceUsageSourceV1[],
  ): Readonly<{ accepted: number; ignored: number }> {
    let accepted = 0;
    let ignored = 0;
    for (const candidate of sources) {
      const parsed = ConnectedServiceUsageSourceV1Schema.safeParse(candidate);
      if (!parsed.success || (!this.quotaFetchersByServiceId.has(parsed.data.serviceId) && !this.subscriptionFetchersByServiceId.has(parsed.data.serviceId))) {
        ignored += 1;
        continue;
      }
      const key = buildConnectedServiceUsageSourceKey(parsed.data);
      if (this.startupCurrentSourceRefreshByKey.has(key)) {
        // Coalesce the binding while retaining the latest ready-source request. An
        // earlier in-flight observation may clear only the request it captured.
        this.startupCurrentSourceRefreshByKey.set(key, parsed.data);
        ignored += 1;
        continue;
      }
      if (this.startupCurrentSourceRefreshByKey.size
          >= ConnectedServiceQuotasCoordinator.MAX_STARTUP_CURRENT_SOURCE_REFRESHES) {
        ignored += 1;
        continue;
      }
      this.startupCurrentSourceRefreshByKey.set(key, parsed.data);
      accepted += 1;
    }
    return { accepted, ignored };
  }

  private listScheduledCurrentSourceRefreshesForBinding(input: Readonly<{
    serviceId: ConnectedServiceId;
    profileId: string;
  }>): ConnectedServiceUsageSourceV1[] {
    return [...this.startupCurrentSourceRefreshByKey.values()].filter((source) => (
      source.serviceId === input.serviceId && source.profileId === input.profileId
    ));
  }

  private clearScheduledCurrentSourceRefreshes(sources: readonly ConnectedServiceUsageSourceV1[]): void {
    for (const source of sources) {
      const key = buildConnectedServiceUsageSourceKey(source);
      if (this.startupCurrentSourceRefreshByKey.get(key) === source) {
        this.startupCurrentSourceRefreshByKey.delete(key);
      }
    }
  }

  public async probeGroupQuotaSnapshots(input: Readonly<{
    serviceId: ConnectedServiceId;
    groupId: string;
    profileIds: ReadonlyArray<string>;
    deadlineAtMs?: number;
  }>): Promise<ConnectedServiceGroupQuotaProbeResult> {
    const startedAtMs = Date.now();
    const serviceId = ConnectedServiceIdSchema.parse(input.serviceId);
    const groupId = String(input.groupId ?? '').trim();
    const profileIds = Array.from(new Set(input.profileIds
      .map((profileId) => String(profileId ?? '').trim())
      .filter((profileId) => profileId.length > 0)));
    const completedProfileIdSet = new Set<string>();
    let successfulTargetCount = 0;
    const deferredProfiles = new Map<string, number>();
    let retryAtMs: number | undefined;
    const deadlineAtMs = typeof input.deadlineAtMs === 'number' && Number.isFinite(input.deadlineAtMs)
      ? Math.max(0, Math.trunc(input.deadlineAtMs))
      : null;
    const deadlineController = new AbortController();
    let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
    if (deadlineAtMs !== null) {
      const remainingMs = Math.max(0, deadlineAtMs - Date.now());
      if (remainingMs === 0) deadlineController.abort('quota-probe-deadline');
      else {
        deadlineTimer = setTimeout(() => deadlineController.abort('quota-probe-deadline'), remainingMs);
        (deadlineTimer as unknown as { unref?: () => void }).unref?.();
      }
    }
    const deadlineExceeded = (): boolean => deadlineController.signal.aborted
      || (deadlineAtMs !== null && Date.now() >= deadlineAtMs);
    const result = (
      status: ConnectedServiceGroupQuotaProbeResult['status'],
      reason?: ConnectedServiceGroupQuotaProbeResult['reason'],
    ): ConnectedServiceGroupQuotaProbeResult => ({
      status,
      requestedProfileCount: profileIds.length,
      completedProfileCount: completedProfileIdSet.size,
      completedProfileIds: profileIds.filter((profileId) => completedProfileIdSet.has(profileId)),
      ...(deferredProfiles.size > 0 ? {
        deferredProfiles: Array.from(deferredProfiles, ([profileId, retryAtMs]) => ({ profileId, retryAtMs })),
      } : {}),
      ...(reason ? { reason } : {}),
      ...(status === 'incomplete' && retryAtMs !== undefined ? { retryAtMs } : {}),
    });
    let outcome: ConnectedServiceGroupQuotaProbeResult = result('complete');
    let activeProfileId: string | null = null;
    let quotaLimitSelection: ConnectedServiceAuthGroupV1['policy']['quotaLimitSelection'];
    const runtimeQuotaSnapshots = this.runtimeQuotaSnapshots;
    try {
      if (!groupId || profileIds.length === 0) return outcome;
      // Reads off: nothing to probe. Selection proceeds on runtime evidence and classified failures.
      if (!isConnectedServiceAccountReadConsented({ serviceId, poolMember: true, settings: this.readAccountUsageReadSettings() })) {
        return outcome;
      }
      if (this.checkQuotaWorkGate('probe_group').status !== 'open' || !runtimeQuotaSnapshots) {
        outcome = result('incomplete', 'probe_unavailable');
        return outcome;
      }
      const fetcher = this.quotaFetchersByServiceId.get(serviceId);
      if (!fetcher) {
        outcome = result('incomplete', 'probe_unavailable');
        return outcome;
      }
      if (deadlineExceeded()) {
        outcome = result('incomplete', 'deadline_exceeded');
        return outcome;
      }

      let accountMode: ConnectedServiceAccountMode;
      try {
        accountMode = deadlineAtMs !== null
          ? await this.api.getAccountEncryptionModeUncached?.({ signal: deadlineController.signal }) ?? 'unknown'
          : await resolveConnectedServiceAccountMode(this.api);
      } catch {
        outcome = result('incomplete', deadlineExceeded() ? 'deadline_exceeded' : 'probe_unavailable');
        logger.warn('[ConnectedServiceQuotas] Group quota probe account-mode read failed', {
          serviceId, groupId, reason: outcome.reason,
        });
        return outcome;
      }
      if (deadlineExceeded()) {
        outcome = result('incomplete', 'deadline_exceeded');
        return outcome;
      }
      if (deadlineAtMs !== null && typeof this.api.getAccountEncryptionModeUncached !== 'function') {
        outcome = result('incomplete', 'probe_unavailable');
        return outcome;
      }
      const now = Math.max(0, Math.trunc(this.now()));
      const group = await this.readCurrentQuotaGroupForContext({
        serviceId,
        groupId,
        signal: deadlineAtMs === null ? undefined : deadlineController.signal,
      });
      activeProfileId = group?.activeProfileId?.trim() || null;
      quotaLimitSelection = group?.policy.quotaLimitSelection;
      if (deadlineExceeded()) {
        outcome = result('incomplete', 'deadline_exceeded');
        return outcome;
      }

      const probeProfile = async (profileId: string): Promise<void> => {
        if (deadlineExceeded()) return;
        const bindingKey = this.makeBindingKey({ serviceId, profileId });
        const deferUntilBackoff = (): boolean => {
          const nextAllowedAt = this.failureStateByBindingKey.get(bindingKey)?.nextAllowedAt;
          if (nextAllowedAt === undefined || this.now() >= nextAllowedAt) return false;
          deferredProfiles.set(profileId, nextAllowedAt);
          retryAtMs = Math.min(retryAtMs ?? nextAllowedAt, nextAllowedAt);
          return true;
        };
        if (deferUntilBackoff()) return;
        let expectedCredentialRevision: ConnectedServiceCredentialRevisionV1 | null = null;
        let credentialExpired = false;
        try {
          // Lease acquisition is a mutation. Do not start it after expiry and always await it once started.
          const lease = await this.acquireQuotaFetchLease({
            serviceId,
            profileId,
            signal: deadlineAtMs === null ? undefined : deadlineController.signal,
          });
          if (deadlineExceeded()) return;
          if (lease.type === 'contended') {
            const observedSnapshot = await this.waitForContendedQuotaFetch({
              accountMode,
              serviceId,
              profileId,
              fetcher,
              now,
              leaseUntil: lease.leaseUntil,
              signal: deadlineAtMs === null ? undefined : deadlineController.signal,
            });
            if (deadlineExceeded()) return;
            if (observedSnapshot) {
              successfulTargetCount += 1;
              runtimeQuotaSnapshots.recordSnapshot({
                serviceId,
                groupId,
                profileId,
                groupGeneration: group?.generation ?? null,
                snapshot: observedSnapshot.snapshot,
              });
              if (deadlineExceeded()) return;
              await this.recordFetchedQuotaSnapshotAsAccountUsage({
                serviceId,
                profileId,
                accountMode: accountMode === 'plain' || accountMode === 'e2ee' ? accountMode : null,
                groupId,
                groupContexts: this.buildQuotaGroupContextsForProfile({ group, profileId }),
                snapshot: observedSnapshot.snapshot,
                sourceProviderAccountId: observedSnapshot.sourceProviderAccountId,
                now,
              });
              if (deadlineExceeded()) return;
              await this.maybeClearStaleMemberLimitersForGroupQuotaSnapshot({
                serviceId,
                groupId,
                profileId,
                now,
                signal: deadlineAtMs === null ? undefined : deadlineController.signal,
              });
              if (deadlineExceeded()) return;
            }
            completedProfileIdSet.add(profileId);
            return;
          }

          const credential = await this.readCredentialForQuota({
            accountMode,
            serviceId,
            profileId,
            signal: deadlineAtMs === null ? undefined : deadlineController.signal,
          });
          expectedCredentialRevision = credential.credentialRevision;
          credentialExpired = credential.record?.kind === 'oauth'
            && typeof credential.record.expiresAt === 'number'
            && Number.isFinite(credential.record.expiresAt)
            && credential.record.expiresAt <= this.now();
          if (deadlineExceeded()) return;
          if (!credential.record) {
            completedProfileIdSet.add(profileId);
            return;
          }
          const raced = await this.fetchQuotaSnapshot({
            fetcher,
            serviceId,
            profileId,
            record: credential.record,
            credentialRevision: credential.credentialRevision,
            signal: deadlineAtMs === null ? undefined : deadlineController.signal,
          });
          if (deadlineExceeded()) return;
          if (raced.type === 'timeout' || !raced.snapshot) {
            completedProfileIdSet.add(profileId);
            return;
          }
          const snapshot = raced.snapshot;
          successfulTargetCount += 1;
          this.failureStateByBindingKey.delete(bindingKey);
          runtimeQuotaSnapshots.recordSnapshot({
            serviceId,
            groupId,
            profileId,
            groupGeneration: group?.generation ?? null,
            snapshot,
            verifiedCredentialFingerprint: raced.verifiedCredentialFingerprint,
          });
          if (deadlineExceeded()) return;
          await this.recordFetchedQuotaSnapshotAsAccountUsage({
            serviceId,
            profileId,
            accountMode: credential.storageMode,
            sourceProviderAccountId: readCredentialAccountIdentity(credential.record)?.providerAccountId ?? null,
            groupId,
            groupContexts: this.buildQuotaGroupContextsForProfile({ group, profileId }),
            snapshot,
            now,
          });
          if (deadlineExceeded()) return;
          await this.maybeClearStaleMemberLimitersForGroupQuotaSnapshot({
            serviceId,
            groupId,
            profileId,
            now,
            signal: deadlineAtMs === null ? undefined : deadlineController.signal,
          });
          if (deadlineExceeded()) return;
          completedProfileIdSet.add(profileId);
        } catch (error) {
          if (deadlineExceeded()) return;
          await this.persistCredentialHealthForQuotaFailure({
            serviceId,
            profileId,
            expectedCredentialRevision,
            credentialExpired,
            error,
            now,
            retryAfterBackoffMinMs: fetcher.pollPolicy?.retryAfterBackoffMinMs,
            signal: deadlineAtMs === null ? undefined : deadlineController.signal,
          }).catch(() => false);
          if (deadlineExceeded()) return;
          if (!deferUntilBackoff()) {
            this.applyFailureBackoff({
              now: this.now(), key: bindingKey,
              retryAfterMs: readQuotaRetryAfterMs(error),
              retryAfterBackoffMinMs: fetcher.pollPolicy?.retryAfterBackoffMinMs,
            });
            deferUntilBackoff();
          }
        }
      };

      let nextProfileIndex = 0;
      const worker = async (): Promise<void> => {
        while (!deadlineExceeded()) {
          const profileIndex = nextProfileIndex;
          nextProfileIndex += 1;
          const profileId = profileIds[profileIndex];
          if (!profileId) return;
          await probeProfile(profileId);
        }
      };
      const workerCount = Math.min(
        CONNECTED_SERVICE_GROUP_QUOTA_PROBE_MAX_CONCURRENCY,
        profileIds.length,
      );
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
      if (deadlineExceeded() || completedProfileIdSet.size + deferredProfiles.size !== profileIds.length) {
        outcome = result('incomplete', 'deadline_exceeded');
        return outcome;
      }
      outcome = result('complete');
      return outcome;
    } finally {
      if (deadlineTimer) clearTimeout(deadlineTimer);
      const activeQuotaSnapshot = activeProfileId && runtimeQuotaSnapshots
        ? runtimeQuotaSnapshots.buildMemberStates({
            serviceId,
            groupId,
            capturedAtMs: Math.max(0, Math.trunc(this.now())),
            quotaLimitSelection,
          }).get(activeProfileId)?.quotaSnapshot ?? null
        : null;
      this.recordDiagnostic?.({
        event: 'quota_work_requested',
        phase: 'probe_group',
        reason: outcome.status === 'complete' ? 'complete' : outcome.reason ?? 'incomplete',
        serviceId,
        groupId,
        ...(activeProfileId ? { activeProfileId, sourceProfileId: activeProfileId } : {}),
        ...(typeof activeQuotaSnapshot?.effectiveRemainingPercent === 'number'
          ? { sourceRemainingPercent: activeQuotaSnapshot.effectiveRemainingPercent }
          : {}),
        targetCount: profileIds.length,
        completedTargetCount: outcome.completedProfileCount,
        successfulTargetCount,
        ...(outcome.status === 'incomplete'
          ? { incompleteProfileIds: profileIds.filter((profileId) => !completedProfileIdSet.has(profileId)) }
          : {}),
        durationMs: Math.max(0, Date.now() - startedAtMs),
        probeOutcome: outcome.status,
      });
    }
  }

  private resolveAccountScopedEncryptionMaterial(): Parameters<typeof openConnectedServiceQuotaSnapshotCiphertext>[0]['material'] {
    requireEncryptionCredentials(this.credentials);
    const encryption = this.credentials.encryption;
    return encryption.type === 'legacy'
      ? { type: 'legacy', secret: encryption.secret }
      : { type: 'dataKey', machineKey: encryption.machineKey };
  }

  private openExistingQuotaSnapshot(input: Readonly<{
    storageMode: ResolvedQuotaStorageMode;
    serviceId: ConnectedServiceId;
    profileId: string;
    existing: ExistingQuotaSnapshotResponse;
    preopenedSnapshot?: ConnectedServiceQuotaSnapshotV1;
  }>): ConnectedServiceQuotaSnapshotV1 | null {
    const parseSnapshot = (value: unknown): ConnectedServiceQuotaSnapshotV1 | null => {
      const parsed = ConnectedServiceQuotaSnapshotV1Schema.safeParse(value);
      if (!parsed.success) return null;
      return parsed.data;
    };
    if (input.preopenedSnapshot) return parseSnapshot(input.preopenedSnapshot);
    if (input.storageMode === 'plain') {
      const plain = input.existing as Awaited<ReturnType<NonNullable<QuotaApi['getConnectedServiceQuotaSnapshotPlain']>>>;
      return plain?.content?.t === 'plain' ? parseSnapshot(plain.content.v) : null;
    }
    const sealed = input.existing as Awaited<ReturnType<QuotaApi['getConnectedServiceQuotaSnapshotSealed']>>;
    if (!sealed?.sealed?.ciphertext) return null;
    const material = this.resolveAccountScopedEncryptionMaterial();
    try {
      const opened = openConnectedServiceQuotaSnapshotCiphertext({
        material,
        ciphertext: sealed.sealed.ciphertext,
      });
      if (opened?.value) {
        return parseSnapshot(opened.value);
      }
    } catch {
      // Source-backed quota routes may now return provider-account usage ciphertext.
    }

    let providerOpened: ProviderAccountUsageSnapshotV1 | null = null;
    try {
      providerOpened = openSealedProviderAccountUsageSnapshot({
        material,
        sealed: sealed.sealed,
      });
    } catch {
      providerOpened = null;
    }
    if (!providerOpened) return null;
    return parseSnapshot(projectProviderAccountUsageSnapshotToConnectedServiceQuotaSnapshotV1({
      snapshot: providerOpened,
      source: {
        serviceId: input.serviceId,
        profileId: input.profileId,
        bindingKind: 'profile',
      },
    }));
  }

  private async recordQuotaFailureOutcome(input: Readonly<{
    serviceId: ConnectedServiceId;
    profileId: string;
    bindingKey: string;
    storageMode: ResolvedQuotaStorageMode | null;
    failureCredential: ConnectedServiceCredentialRecordV1 | null;
    recordsRefreshOutcome: boolean;
    staleSnapshotForFallback: ConnectedServiceQuotaSnapshotV1 | null;
    staleSnapshotVerifiedCredentialFingerprint: string | null | undefined;
    code: ConnectedServiceQuotaFetchErrorCode;
    status: number | null;
    completeScheduledRefresh?: () => void;
    onPersistenceQueued?: (resume: () => boolean) => void;
  }>): Promise<void> {
    if (input.recordsRefreshOutcome && input.failureCredential && input.storageMode !== null) {
      const identity = readCredentialAccountIdentity(input.failureCredential);
      const failureAt = Math.max(0, Math.trunc(this.now()));
      const retryAt = this.failureStateByBindingKey.get(input.bindingKey)?.nextAllowedAt;
      const failureSnapshot: ConnectedServiceQuotaSnapshotV1 = input.staleSnapshotForFallback ?? {
        v: 1,
        serviceId: input.serviceId,
        profileId: input.profileId,
        fetchedAt: 0,
        staleAfterMs: Math.max(1, this.quotaLifecycleFreshnessMs),
        planLabel: null,
        accountLabel: identity?.accountLabel ?? null,
        ...(identity?.providerAccountId ? { activeAccountId: identity.providerAccountId } : {}),
        ...(identity?.providerOrganizationId ? { providerOrganizationId: identity.providerOrganizationId } : {}),
        meters: [],
      };
      // Runtime fallback is presentation only; persistence owns the error state.
      this.recordRuntimeProfileSnapshot({
        serviceId: input.serviceId,
        profileId: input.profileId,
        snapshot: annotateSnapshotAsStale(failureSnapshot),
        verifiedCredentialFingerprint: input.staleSnapshotVerifiedCredentialFingerprint,
      });
      try {
        await this.recordFetchedQuotaSnapshotAsAccountUsage({
          serviceId: input.serviceId,
          profileId: input.profileId,
          snapshot: failureSnapshot,
          now: failureAt,
          accountMode: input.storageMode,
          sourceProviderAccountId: identity?.providerAccountId ?? null,
          refreshError: {
            kind: 'provider_http',
            code: input.code,
            observedAtMs: failureAt,
            ...(input.status !== null ? { status: input.status } : {}),
            ...(retryAt !== undefined ? { headers: { 'retry-after': new Date(retryAt).toUTCString() } } : {}),
          },
          onPersistenceSettled: input.completeScheduledRefresh,
          onPersistenceQueued: input.onPersistenceQueued,
        });
      } catch {
        logger.infoFile('[ConnectedServices] Quota refresh outcome persistence unavailable', {
          serviceId: input.serviceId,
          profileId: input.profileId,
        });
      }
      return;
    }
    if (input.staleSnapshotForFallback) {
      this.recordRuntimeProfileSnapshot({
        serviceId: input.serviceId,
        profileId: input.profileId,
        snapshot: annotateSnapshotAsStale(input.staleSnapshotForFallback),
        verifiedCredentialFingerprint: input.staleSnapshotVerifiedCredentialFingerprint,
      });
    }
  }

  private async readExistingQuotaSnapshot(input: Readonly<{
    accountMode: ConnectedServiceAccountMode;
    serviceId: ConnectedServiceId;
    profileId: string;
    signal?: AbortSignal;
    bypassNearExpiryRefreshBackoff?: boolean;
    skipCredentialRefresh?: boolean;
  }>): Promise<ResolvedExistingQuotaSnapshot> {
    const admit = async (source: ResolvedExistingQuotaSnapshot): Promise<ResolvedExistingQuotaSnapshot> => {
      const manualRefreshRequestedAt = this.readPendingQuotaRefreshRequestAt(source.existing, source.preopenedSnapshot);
      const resolved = { ...source, manualRefreshRequestedAt };
      if (!connectedServiceUsageRequiresOrganizationId(input.serviceId)) return resolved;
      const credential = await this.readCredentialForQuota({
        ...input,
        bypassNearExpiryRefreshBackoff: input.bypassNearExpiryRefreshBackoff === true || manualRefreshRequestedAt !== undefined,
      });
      const snapshot = this.openExistingQuotaSnapshot({ ...resolved, serviceId: input.serviceId, profileId: input.profileId });
      const identityRecord = credential.record ?? (credential.reauthRequired ? credential.reauthFallbackRecord ?? null : null);
      const identity = identityRecord ? readCredentialAccountIdentity(identityRecord) : null;
      const contextMatches = snapshot && isProviderAccountUsageOrganizationContextMatch(snapshot, identity);
      // Hydrate the selector's canonical runtime projection only after the same credential/org
      // authority proves the persisted observation belongs to this profile.
      if (credential.record && snapshot && contextMatches) {
        this.runtimeQuotaSnapshots?.recordProfileSnapshot({
          serviceId: input.serviceId,
          profileId: input.profileId,
          snapshot,
          ...(credential.record?.kind === 'oauth'
            ? { verifiedCredentialFingerprint: computeConnectedServiceAccessTokenFingerprint(credential.record.oauth.accessToken) }
            : {}),
        });
      }
      // Released plaintext relays omit organization scope. Reuse qualified local
      // observations through the same freshness budget without altering cloud metadata.
      const local = this.accountUsageStore?.resolveBySource({
        serviceId: input.serviceId, profileId: input.profileId, bindingKind: 'profile',
      });
      if (local && isProviderAccountUsageOrganizationContextMatch(local.recordKey, identity)) {
        const recency = snapshot && contextMatches ? compareConnectedServiceQuotaObservationRecency({
          existingObservedAtMs: snapshot.fetchedAt, incomingObservedAtMs: local.fetchedAtMs, nowMs: this.now(),
        }) : 'incoming_newer';
        if (recency === 'incoming_newer' || recency === 'same') {
          const projected = projectProviderAccountUsageSnapshotToConnectedServiceQuotaSnapshotV1({
            snapshot: local, source: { serviceId: input.serviceId, profileId: input.profileId, bindingKind: 'profile' },
          });
          if (projected) return { ...resolved, credential, preopenedSnapshot: projected };
        }
      }
      // Retention has checked this entry against the same authoritative credential
      // (including its private token proof for organization-unproven local data).
      const runtimeEntry = credential.record ? this.runtimeQuotaSnapshots?.getSnapshotEntry({
        serviceId: input.serviceId, profileId: input.profileId,
      }) : null;
      if (runtimeEntry) {
        const recency = snapshot && contextMatches ? compareConnectedServiceQuotaObservationRecency({
          existingObservedAtMs: snapshot.fetchedAt, incomingObservedAtMs: runtimeEntry.snapshot.fetchedAt, nowMs: this.now(),
        }) : 'incoming_newer';
        if (recency === 'incoming_newer' || recency === 'same') return {
          ...resolved, credential, preopenedSnapshot: runtimeEntry.snapshot,
          verifiedCredentialFingerprint: runtimeEntry.verifiedCredentialFingerprint,
        };
      }
      return { ...resolved, existing: contextMatches ? resolved.existing : null, credential };
    };
    if (input.accountMode !== 'e2ee' && typeof this.api.getConnectedServiceQuotaSnapshotPlain === 'function') {
      const plain = await this.api.getConnectedServiceQuotaSnapshotPlain({
        serviceId: input.serviceId,
        profileId: input.profileId,
        signal: input.signal,
      });
      if (plain) {
        return await admit({ storageMode: 'plain', existing: plain });
      }
      if (input.accountMode === 'plain') {
        return await admit({ storageMode: 'plain', existing: null });
      }
    }

    return await admit({
      storageMode: 'e2ee',
      existing: await this.api.getConnectedServiceQuotaSnapshotSealed({
        serviceId: input.serviceId,
        profileId: input.profileId,
        signal: input.signal,
      }),
    });
  }

  private async readCredentialForQuota(input: Readonly<{
    accountMode: ConnectedServiceAccountMode;
    serviceId: ConnectedServiceId;
    profileId: string;
    signal?: AbortSignal;
    bypassNearExpiryRefreshBackoff?: boolean;
    skipCredentialRefresh?: boolean;
  }>): Promise<ResolvedQuotaCredential> {
    let credential = await this.readCurrentCredentialForQuota(input);
    const currentRecord = credential.record;
    const refreshAllowed = !input.skipCredentialRefresh;
    const readCanonicalOrUnavailable = async (): Promise<ResolvedQuotaCredential | null> => {
      try {
        return await this.readCurrentCredentialForQuota(input);
      } catch {
        return null;
      }
    };
    const reconcileRefreshOutcome = async (
      refreshed: ConnectedServiceQuotaCredentialRefreshOutcome | null,
      mode: 'near_expiry' | 'provider_context',
    ): Promise<Readonly<{ credential: ResolvedQuotaCredential; terminalReauth: boolean }>> => {
      const fallbackRecord = credential.record ?? currentRecord;
      if (refreshed?.reauthRequired) {
        if (refreshed.reauthCredentialRevision) {
          const canonical = await readCanonicalOrUnavailable();
          if (input.signal?.aborted || !canonical?.record || !canonical.credentialRevision) {
            return {
              terminalReauth: true,
              credential: { ...credential, record: null, reauthCredentialRevision: refreshed.reauthCredentialRevision },
            };
          }
          if (canonical.credentialRevision !== refreshed.reauthCredentialRevision) {
            return { terminalReauth: false, credential: canonical };
          }
          return {
            terminalReauth: true,
            credential: {
              ...canonical,
              record: null,
              credentialRevision: refreshed.credentialRevision ?? canonical.credentialRevision,
              reauthRequired: true,
              reauthCredentialRevision: refreshed.reauthCredentialRevision,
              reauthFallbackRecord: canonical.record ?? fallbackRecord,
            },
          };
        }
        return {
          terminalReauth: true,
          credential: {
            ...credential,
            record: null,
            credentialRevision: refreshed.credentialRevision ?? credential.credentialRevision,
            reauthRequired: true,
            reauthCredentialRevision: credential.credentialRevision,
            reauthFallbackRecord: fallbackRecord,
          },
        };
      }
      if (refreshed?.record) {
        if (
          refreshed.credentialRevision
          && credential.credentialRevision
          && refreshed.credentialRevision !== credential.credentialRevision
        ) {
          const canonical = await readCanonicalOrUnavailable();
          if (input.signal?.aborted || !canonical || !canonical.record) {
            return { terminalReauth: false, credential: { ...credential, record: null } };
          }
          if (canonical.credentialRevision && canonical.credentialRevision !== refreshed.credentialRevision) {
            return { terminalReauth: false, credential: canonical };
          }
        }
        return {
          terminalReauth: false,
          credential: {
            ...credential,
            record: refreshed.record,
            credentialRevision: refreshed.credentialRevision ?? (mode === 'near_expiry' ? credential.credentialRevision : null),
          },
        };
      }
      return { terminalReauth: false, credential };
    };
    if (
      refreshAllowed
      && currentRecord?.kind === 'oauth'
      && typeof currentRecord.expiresAt === 'number'
      && Number.isFinite(currentRecord.expiresAt)
      && currentRecord.expiresAt - this.now() <= this.credentialRefreshWindowMs
      && this.refreshConnectedServiceCredentialForQuota
    ) {
      try {
        const refreshed = await awaitWithAbortSignal(
          this.refreshConnectedServiceCredentialForQuota({
            serviceId: input.serviceId,
            profileId: input.profileId,
            force: false,
            reason: 'near_expiry',
            ...(credential.credentialRevision ? { expectedCredentialRevision: credential.credentialRevision } : {}),
            ...(input.bypassNearExpiryRefreshBackoff ? { bypassRetryBackoff: true } : {}),
          }),
          input.signal,
        );
        if (refreshed === QUOTA_CREDENTIAL_ABORTED || input.signal?.aborted) {
          return { ...credential, record: null };
        }
        const reconciled = await reconcileRefreshOutcome(refreshed, 'near_expiry');
        credential = reconciled.credential;
        if (reconciled.terminalReauth) {
          return credential;
        }
      } catch {
        if (input.signal?.aborted) {
          return { ...credential, record: null };
        }
        logger.infoFile('[ConnectedServices] Near-expiry quota credential refresh unavailable', {
          serviceId: input.serviceId,
          profileId: input.profileId,
        });
      }
    }
    if (input.signal?.aborted) {
      return { ...credential, record: null };
    }
    if (!connectedServiceUsageRequiresOrganizationId(input.serviceId)) return credential;
    if (refreshAllowed && credential.record && !readCredentialAccountIdentity(credential.record)?.providerOrganizationId
      && this.refreshConnectedServiceCredentialForQuota) {
      try {
        const refreshed = await awaitWithAbortSignal(
          this.refreshConnectedServiceCredentialForQuota({
            serviceId: input.serviceId, profileId: input.profileId, force: false, reason: 'provider_context',
            ...(credential.credentialRevision ? { expectedCredentialRevision: credential.credentialRevision } : {}),
            ...(input.bypassNearExpiryRefreshBackoff ? { bypassRetryBackoff: true } : {}),
          }),
          input.signal,
        );
        if (refreshed === QUOTA_CREDENTIAL_ABORTED || input.signal?.aborted) {
          return { ...credential, record: null };
        }
        const reconciled = await reconcileRefreshOutcome(refreshed, 'provider_context');
        credential = reconciled.credential;
      } catch {
        if (input.signal?.aborted) {
          return { ...credential, record: null };
        }
        logger.infoFile('[ConnectedServices] Provider quota context refresh unavailable', {
          serviceId: input.serviceId, profileId: input.profileId,
        });
      }
    }
    if (credential.record) {
      const context = readCredentialAccountIdentity(credential.record);
      this.accountUsageStore?.retainSourcesForProfile({ serviceId: input.serviceId, profileId: input.profileId, context });
      this.runtimeQuotaSnapshots?.retainProfileSnapshots({ serviceId: input.serviceId, profileId: input.profileId, context,
        verifiedCredentialFingerprint: credential.record.kind === 'oauth'
          ? computeConnectedServiceAccessTokenFingerprint(credential.record.oauth.accessToken) : null });
    }
    return credential;
  }

  private async readCurrentCredentialForQuota(input: Readonly<{
    accountMode: ConnectedServiceAccountMode;
    serviceId: ConnectedServiceId;
    profileId: string;
    signal?: AbortSignal;
  }>): Promise<ResolvedQuotaCredential> {
    if (input.accountMode !== 'e2ee' && typeof this.api.getConnectedServiceCredentialPlain === 'function') {
      const plain = await this.api.getConnectedServiceCredentialPlain({
        serviceId: input.serviceId,
        profileId: input.profileId,
        signal: input.signal,
      }).catch(() => {
        logger.infoFile('[ConnectedServices] Credential lookup unavailable while validating quota context', {
          code: 'quota_credential_lookup_unavailable', serviceId: input.serviceId, profileId: input.profileId,
        });
        return null;
      });
      const record = plain?.content?.t === 'plain' ? plain.content.v : null;
      if (plain && record) {
        const revision = readConnectedServiceCredentialRevisionBoundaryV1(plain);
        return {
          storageMode: 'plain',
          credentialRevision: revision?.revisionSemantics === 'revisioned' ? revision.credentialRevision : null,
          record: assertConnectedServiceCredentialRecordBinding({
            binding: input,
            record: ConnectedServiceCredentialRecordV1Schema.parse(record),
          }),
        };
      }
      if (input.accountMode === 'plain') {
        return { storageMode: 'plain', record: null, credentialRevision: null };
      }
    }

    const sealed = await this.api.getConnectedServiceCredentialSealed({
      serviceId: input.serviceId,
      profileId: input.profileId,
      signal: input.signal,
    });
    if (!sealed?.sealed?.ciphertext) {
      return { storageMode: 'e2ee', record: null, credentialRevision: null };
    }
    const opened = openConnectedServiceCredentialCiphertext({
      material: this.resolveAccountScopedEncryptionMaterial(),
      ciphertext: sealed.sealed.ciphertext,
    });
    const revision = readConnectedServiceCredentialRevisionBoundaryV1(sealed);
    return {
      storageMode: 'e2ee',
      credentialRevision: revision?.revisionSemantics === 'revisioned' ? revision.credentialRevision : null,
      record: opened?.value
        ? assertConnectedServiceCredentialRecordBinding({
            binding: input,
            record: ConnectedServiceCredentialRecordV1Schema.parse(opened.value),
          })
        : null,
    };
  }

  private isExistingQuotaSnapshotFresh(input: Readonly<{
    existing: ExistingQuotaSnapshotResponse;
    preopenedSnapshot?: ConnectedServiceQuotaSnapshotV1;
    now: number;
    fetcher: ConnectedServiceQuotaFetcher;
    forcedRefresh: boolean;
  }>): boolean {
    if (!input.existing?.metadata && !input.preopenedSnapshot) return false;
    const fetchedAt = Number(input.preopenedSnapshot?.fetchedAt ?? input.existing?.metadata.fetchedAt ?? 0);
    const staleAfterMs = Number(input.preopenedSnapshot?.staleAfterMs ?? input.existing?.metadata.staleAfterMs ?? 0);
    if (!Number.isFinite(fetchedAt) || !Number.isFinite(staleAfterMs) || fetchedAt <= 0 || staleAfterMs <= 0) return false;
    const policyMinPollIntervalMs = readFiniteNonNegativeMs(input.fetcher.pollPolicy?.minPollIntervalMs) ?? 0;
    const effectiveStaleAfterMs = Math.max(staleAfterMs, policyMinPollIntervalMs);
    return !input.forcedRefresh && isConnectedServiceQuotaObservationFresh({
      observedAtMs: fetchedAt,
      nowMs: input.now,
      maxAgeMs: effectiveStaleAfterMs,
    });
  }

  /**
   * A fresh runtime-event snapshot this daemon holds for the account (a live session's in-band
   * quota events, pool- or profile-bound) makes the endpoint poll unnecessary until it goes stale,
   * through the same freshness budget as a persisted snapshot. Happier's own earlier reads keep the
   * persisted-snapshot path. Retention against the current credential is applied where the
   * service requires it (`readCredentialForQuota`).
   */
  private isLocalQuotaObservationFresh(input: Readonly<{
    serviceId: ConnectedServiceId;
    profileId: string;
    now: number;
    fetcher: ConnectedServiceQuotaFetcher;
    forcedRefresh: boolean;
  }>): boolean {
    if (input.forcedRefresh) return false;
    const entry = this.runtimeQuotaSnapshots?.getSnapshotEntry({ serviceId: input.serviceId, profileId: input.profileId })?.snapshot;
    const runtime = entry && isRuntimeConnectedServiceQuotaSource(entry.source) ? entry : null;
    const local = this.accountUsageStore?.resolveBySource({ serviceId: input.serviceId, profileId: input.profileId, bindingKind: 'profile' });
    const projected = local?.source === 'runtimeSignal' ? projectProviderAccountUsageSnapshotToConnectedServiceQuotaSnapshotV1({
      snapshot: local, source: { serviceId: input.serviceId, profileId: input.profileId, bindingKind: 'profile' },
    }) : null;
    return [runtime, projected].some((snapshot) => snapshot != null && this.isExistingQuotaSnapshotFresh({
      existing: null, preopenedSnapshot: snapshot, now: input.now, fetcher: input.fetcher, forcedRefresh: false,
    }));
  }

  private readPendingQuotaRefreshRequestAt(existing: ExistingQuotaSnapshotResponse, preopenedSnapshot?: ConnectedServiceQuotaSnapshotV1): number | undefined {
    const fetchedAt = Number(preopenedSnapshot?.fetchedAt ?? existing?.metadata?.fetchedAt ?? 0);
    const refreshRequestedAt = Number(existing?.metadata?.refreshRequestedAt ?? 0);
    return Number.isFinite(refreshRequestedAt) && refreshRequestedAt > 0
      && !isProviderAccountUsageRefreshRequestSettled({
        refreshRequestedAt, fetchedAt, refreshErrorAt: existing?.metadata?.refreshErrorAt,
      }) ? refreshRequestedAt : undefined;
  }

  private async acquireQuotaFetchLease(input: Readonly<{
    serviceId: ConnectedServiceId;
    profileId: string;
    signal?: AbortSignal;
  }>): Promise<Readonly<{ type: 'acquired' } | { type: 'contended'; leaseUntil: number }>> {
    if (typeof this.api.acquireConnectedServiceRefreshLease !== 'function' || !this.machineIdProvider) {
      return { type: 'acquired' };
    }
    const machineId = String(this.machineIdProvider() ?? '').trim();
    if (!machineId) return { type: 'acquired' };
    const ownerIdRaw = this.ownerIdProvider ? String(this.ownerIdProvider() ?? '').trim() : '';
    const lease = await this.api.acquireConnectedServiceRefreshLease({
      serviceId: input.serviceId,
      profileId: input.profileId,
      machineId,
      ...(ownerIdRaw ? { ownerId: ownerIdRaw } : {}),
      leaseMs: this.quotaFetchLeaseMs,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    if (lease.acquired) return { type: 'acquired' };
    return { type: 'contended', leaseUntil: Number(lease.leaseUntil ?? 0) };
  }

  private async waitForContendedQuotaFetch(input: Readonly<{
    accountMode: ConnectedServiceAccountMode;
    serviceId: ConnectedServiceId;
    profileId: string;
    fetcher: ConnectedServiceQuotaFetcher;
    now: number;
    leaseUntil: number;
    signal?: AbortSignal;
  }>): Promise<Readonly<{ snapshot: ConnectedServiceQuotaSnapshotV1; sourceProviderAccountId: string | null }> | null> {
    const maxWaitMs = this.quotaFetchLeaseContentionWaitMaxMs;
    if (maxWaitMs > 0) {
      const waitMs = Math.min(maxWaitMs, Math.max(0, Math.trunc(input.leaseUntil - input.now)));
    if (waitMs > 0) {
      if (input.signal) {
        let resolveAbort!: () => void;
        const abortPromise = new Promise<void>((resolve) => { resolveAbort = resolve; });
        if (input.signal.aborted) resolveAbort();
        else input.signal.addEventListener('abort', resolveAbort, { once: true });
        try {
          await Promise.race([this.sleepMs(waitMs), abortPromise]);
        } finally {
          input.signal.removeEventListener('abort', resolveAbort);
        }
      } else {
        await this.sleepMs(waitMs);
      }
    }
    }
    const observed = await this.readExistingQuotaSnapshot(input).catch(() => null);
    if (!this.isExistingQuotaSnapshotFresh({
      existing: observed?.existing ?? null,
      preopenedSnapshot: observed?.preopenedSnapshot,
      now: this.now(),
      fetcher: input.fetcher,
      forcedRefresh: observed?.manualRefreshRequestedAt !== undefined,
    })) {
      return null;
    }
    if (!observed) return null;
    const snapshot = this.openExistingQuotaSnapshot({
      storageMode: observed.storageMode,
      serviceId: input.serviceId,
      profileId: input.profileId,
      existing: observed.existing,
      preopenedSnapshot: observed.preopenedSnapshot,
    });
    if (!snapshot) return null;
    // Keep identity with the observation that passed freshness/context admission. The
    // source-link owner must prove this profile still owns the provider account.
    const credential = observed.credential ?? await this.readCredentialForQuota(input);
    return {
      snapshot,
      sourceProviderAccountId: credential.record ? readCredentialAccountIdentity(credential.record)?.providerAccountId ?? null : null,
    };
  }

  private async runFetcherWithTimeout<TSnapshot>(input: Readonly<{
    fetcher: Readonly<{ fetch: (params: Readonly<{ record: ConnectedServiceCredentialRecordV1; now: number; signal: AbortSignal; force?: boolean }>) => Promise<TSnapshot | null> }>;
    record: ConnectedServiceCredentialRecordV1;
    now: number;
    signal?: AbortSignal;
    force?: boolean;
  }>): Promise<
    | Readonly<{ type: 'timeout' }>
    | Readonly<{ type: 'result'; snapshot: TSnapshot | null }>
  > {
    const controller = new AbortController();
    const timeoutMs = this.fetchTimeoutMs;
    const abortFromCaller = (): void => controller.abort('quota-probe-deadline');
    if (input.signal?.aborted) abortFromCaller();
    else input.signal?.addEventListener('abort', abortFromCaller, { once: true });
    const fetchPromise = input.fetcher.fetch({
      record: buildCredentialRecordForQuotaFetcher(input.record),
      now: input.now,
      signal: controller.signal,
      ...(input.force ? { force: true } : {}),
    });

    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<{ type: 'timeout' }>((resolve) => {
      timeoutHandle = setTimeout(() => {
        try {
          controller.abort('quota-fetch-timeout');
        } catch {
          // ignore
        }
        resolve({ type: 'timeout' });
      }, timeoutMs);
      (timeoutHandle as unknown as { unref?: () => void })?.unref?.();
    });

    let resolveCallerAbort!: () => void;
    const callerAbortPromise = new Promise<{ type: 'timeout' }>((resolve) => {
      resolveCallerAbort = () => resolve({ type: 'timeout' });
    });
    const settleCallerAbort = (): void => resolveCallerAbort();
    if (input.signal?.aborted) settleCallerAbort();
    else input.signal?.addEventListener('abort', settleCallerAbort, { once: true });
    try {
      const raced = await Promise.race([
        fetchPromise.then(
          (snapshot) => ({ type: 'result' as const, snapshot }),
          (error) => ({ type: 'error' as const, error }),
        ),
        timeoutPromise,
        ...(input.signal ? [callerAbortPromise] : []),
      ]);

      if (raced.type === 'timeout') {
        if (input.signal) {
          // Observe cooperative cancellation, bounded by the same fetch timeout even
          // if a provider ignores abort. A shared fetch must always release its slot.
          controller.abort('quota-probe-deadline');
          await Promise.race([fetchPromise.catch(() => null), timeoutPromise]);
        }
        return raced;
      }
      if (raced.type === 'error') throw raced.error;
      return raced;
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      input.signal?.removeEventListener('abort', abortFromCaller);
      input.signal?.removeEventListener('abort', settleCallerAbort);
    }
  }

  private async runRecoveryCreditConsumerWithTimeout(input: Readonly<{
    fetcher: ConnectedServiceQuotaFetcher;
    record: ConnectedServiceCredentialRecordV1;
    now: number;
    idempotencyKey: string;
    providerCreditId?: string;
    providerLimitIds?: ReadonlyArray<string>;
  }>): Promise<Readonly<
    { type: 'timeout' }
    | { type: 'result'; outcome: Exclude<ConnectedServiceQuotaRecoveryCreditConsumeReceiptV1['status'], 'unknown_after_timeout'> }
  >> {
    if (!input.fetcher.consumeRecoveryCredit) {
      throw new ConnectedServiceQuotaFetchError(
        'Connected service quota recovery credit consume is unsupported',
        { quotaFetchErrorCode: 'provider_backoff', providerCode: 'unsupported' },
      );
    }

    const controller = new AbortController();
    const timeoutMs = this.fetchTimeoutMs;
    const consumePromise = input.fetcher.consumeRecoveryCredit({
      record: buildCredentialRecordForQuotaFetcher(input.record),
      now: input.now,
      idempotencyKey: input.idempotencyKey,
      ...(input.providerCreditId ? { providerCreditId: input.providerCreditId } : {}),
      ...(input.providerLimitIds ? { providerLimitIds: input.providerLimitIds } : {}),
      signal: controller.signal,
    });

    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<{ type: 'timeout' }>((resolve) => {
      timeoutHandle = setTimeout(() => {
        try {
          controller.abort('quota-recovery-credit-consume-timeout');
        } catch {
          // ignore
        }
        resolve({ type: 'timeout' });
      }, timeoutMs);
      (timeoutHandle as unknown as { unref?: () => void })?.unref?.();
    });

    const raced = await Promise.race([
      consumePromise.then(
        (outcome) => ({ type: 'result' as const, outcome }),
        (error) => ({ type: 'error' as const, error }),
      ),
      timeoutPromise,
    ]);

    if (timeoutHandle) clearTimeout(timeoutHandle);
    timeoutHandle = null;

    if (raced.type === 'timeout') return raced;
    if (raced.type === 'error') throw raced.error;
    return raced;
  }

  private async consumeRecoveryCreditWithCredential(input: Readonly<{
    fetcher: ConnectedServiceQuotaFetcher;
    record: ConnectedServiceCredentialRecordV1;
    now: number;
    idempotencyKey: string;
    providerCreditId?: string;
    providerLimitIds?: ReadonlyArray<string>;
  }>): Promise<Readonly<
    { type: 'timeout' }
    | {
      type: 'result';
      record: ConnectedServiceCredentialRecordV1;
      outcome: Exclude<ConnectedServiceQuotaRecoveryCreditConsumeReceiptV1['status'], 'unknown_after_timeout'>;
    }
  >> {
    const consumed = await this.runRecoveryCreditConsumerWithTimeout({
      fetcher: input.fetcher,
      record: input.record,
      now: input.now,
      idempotencyKey: input.idempotencyKey,
      ...(input.providerCreditId ? { providerCreditId: input.providerCreditId } : {}),
      ...(input.providerLimitIds ? { providerLimitIds: input.providerLimitIds } : {}),
    });
    return consumed.type === 'timeout'
      ? consumed
      : { type: 'result', record: input.record, outcome: consumed.outcome };
  }

  private async fetchQuotaSnapshot(input: Readonly<{
    fetcher: ConnectedServiceQuotaFetcher;
    serviceId: ConnectedServiceId;
    profileId: string;
    record: ConnectedServiceCredentialRecordV1;
    credentialRevision: ConnectedServiceCredentialRevisionV1 | null;
    signal?: AbortSignal;
    force?: boolean;
  }>): Promise<QuotaSnapshotFetchResult> {
    if (input.signal?.aborted) return { type: 'timeout' };
    // Provider selection is fixed per service on this coordinator. Hash the complete
    // fetcher-visible credential, including account/context metadata, without retaining
    // credential plaintext in the key. Group projection and deadlines belong to waiters.
    const key = JSON.stringify([input.serviceId, input.profileId, input.credentialRevision, input.fetcher.pollPolicy, input.force === true, createHash('sha256')
      .update(JSON.stringify(buildCredentialRecordForQuotaFetcher(input.record))).digest('hex')]);
    let shared = this.quotaFetchesByKey.get(key);
    if (!shared || shared.controller.signal.aborted) {
      // Lease/credential reads may outlive another caller's provider failure.
      // Recheck only new work here; an existing observation can still be joined.
      const now = this.now();
      const nextAllowedAt = this.failureStateByBindingKey.get(this.makeBindingKey(input))?.nextAllowedAt;
      if (nextAllowedAt !== undefined && now < nextAllowedAt) {
        throw new ConnectedServiceQuotaFetchError('Quota read deferred by existing provider backoff', {
          quotaFetchErrorCode: 'provider_backoff', retryAfterMs: nextAllowedAt - now,
        });
      }
      const controller = new AbortController();
      const promise: Promise<QuotaSnapshotFetchResult> = this.fetchQuotaSnapshotOnce({ ...input, signal: controller.signal })
        .finally(() => {
          if (this.quotaFetchesByKey.get(key)?.promise === promise) this.quotaFetchesByKey.delete(key);
        });
      shared = { promise, controller, waiters: 0 };
      this.quotaFetchesByKey.set(key, shared);
    }
    const current = shared;
    current.waiters += 1;
    let aborted = false;
    let onAbort!: () => void;
    const cancelled = new Promise<QuotaSnapshotFetchResult>((resolve) => {
      onAbort = () => { aborted = true; resolve({ type: 'timeout' }); };
    });
    input.signal?.addEventListener('abort', onAbort, { once: true });
    if (input.signal?.aborted) onAbort();
    try {
      return await Promise.race([current.promise, cancelled]);
    } finally {
      input.signal?.removeEventListener('abort', onAbort);
      current.waiters -= 1;
      if (aborted && current.waiters === 0) {
        current.controller.abort('quota-probe-deadline');
        await current.promise.catch(() => null);
      }
    }
  }

  private async fetchQuotaSnapshotOnce(input: Readonly<{
    fetcher: ConnectedServiceQuotaFetcher;
    serviceId: ConnectedServiceId;
    profileId: string;
    record: ConnectedServiceCredentialRecordV1;
    signal?: AbortSignal;
    force?: boolean;
  }>): Promise<QuotaSnapshotFetchResult> {
    // The observation owner captures time once, shared by every joining caller.
    // A caller's scheduling time is not an input to the provider read.
    try {
      const result = await this.runFetcherWithTimeout({
        fetcher: input.fetcher,
        record: input.record,
        now: Math.max(0, Math.trunc(this.now())),
        signal: input.signal,
        ...(input.force ? { force: true } : {}),
      });
      if (result.type !== 'result' || !result.snapshot || isQuotaUnknownFallbackSnapshot(result.snapshot)
        || input.record.kind !== 'oauth') return result;
      return {
        ...result,
        verifiedCredentialFingerprint: computeConnectedServiceAccessTokenFingerprint(input.record.oauth.accessToken),
      };
    } catch (error) {
      // Publish the provider's explicit boundary before releasing its rejection.
      // Other failures retain health-classification-before-backoff ordering: the
      // credential owner counts prior failures when deciding whether to refresh.
      const retryAfterMs = readQuotaRetryAfterMs(error);
      if (retryAfterMs !== null && !isQuotaAuthFailure(error)) {
        this.applyFailureBackoff({ now: this.now(), key: this.makeBindingKey(input),
          retryAfterMs, retryAfterBackoffMinMs: input.fetcher.pollPolicy?.retryAfterBackoffMinMs });
      }
      throw error;
    }
  }

  private buildRecoveryCreditConsumeReceipt(input: Readonly<{
    idempotencyKey: string;
    providerCreditId?: string;
    status: ConnectedServiceQuotaRecoveryCreditConsumeReceiptV1['status'];
  }>): ConnectedServiceQuotaRecoveryCreditConsumeReceiptV1 {
    return {
      idempotencyKey: input.idempotencyKey,
      ...(input.providerCreditId ? { providerCreditId: input.providerCreditId } : {}),
      status: input.status,
    };
  }

  private buildRecoveryCreditConsumeLedgerKey(input: Readonly<{
    serviceId: ConnectedServiceId;
    profileId: string;
    idempotencyKey: string;
    providerCreditId?: string;
  }>): string {
    return [
      input.serviceId,
      input.profileId,
      input.providerCreditId ?? '',
      input.idempotencyKey,
    ].join('\u0000');
  }

  private findUnknownRecoveryCreditConsumeResult(serviceId: ConnectedServiceId, profileId: string): ConnectedServiceQuotaRecoveryCreditConsumeResult | undefined {
    const profileLedgerPrefix = `${serviceId}\u0000${profileId}\u0000`;
    for (const [key, result] of this.recoveryCreditConsumeResultsByKey) {
      if (key.startsWith(profileLedgerPrefix) && result.receipt?.status === 'unknown_after_timeout') return result;
    }
    return undefined;
  }

  public async consumeAvailableRecoveryCreditForProfile(input: Readonly<{
    serviceId: ConnectedServiceId;
    profileId: string;
    automaticResetContext?: AutomaticQuotaResetContext;
  }>): Promise<ConnectedServiceQuotaRecoveryCreditConsumeResult> {
    const serviceId = ConnectedServiceIdSchema.parse(input.serviceId);
    const profileId = input.profileId.trim();
    const unavailable = () => ({
      ok: false as const,
      errorCode: 'connected_service_quota_recovery_credit_not_available',
      error: 'connected_service_quota_recovery_credit_not_available',
    });
    if (!profileId) return unavailable();
    // A newer inventory observation cannot reconcile an earlier ambiguous debit.
    const unknown = this.findUnknownRecoveryCreditConsumeResult(serviceId, profileId);
    if (unknown) return unknown;
    try {
      const accountMode = await resolveConnectedServiceAccountMode(this.api);
      if (accountMode === 'unknown') return unavailable();
      const existing = await this.readExistingQuotaSnapshot({ accountMode, serviceId, profileId });
      const snapshot = this.openExistingQuotaSnapshot({ ...existing, serviceId, profileId });
      if (!snapshot || snapshot.serviceId !== serviceId || snapshot.profileId !== profileId) return unavailable();
      const credits = snapshot.recoveryCredits;
      if (!credits) return unavailable();
      const now = this.now();
      const available = credits.credits
        .filter((credit) => credit.status === 'available' && credit.providerCreditId
          && (credit.expiresAtMs == null || credit.expiresAtMs > now))
        .sort((a, b) => (a.expiresAtMs ?? Infinity) - (b.expiresAtMs ?? Infinity));
      const providerCreditId = available[0]?.providerCreditId;
      if (!providerCreditId && credits.availableCount <= 0) return unavailable();
      return await this.consumeRecoveryCreditForProfile({
        serviceId,
        profileId,
        automaticResetContext: input.automaticResetContext,
        ...(providerCreditId ? { providerCreditId } : {}),
        idempotencyKey: buildRecoveryCreditConsumeIdempotencyKey({
          serviceId, profileId, providerCreditId, sourceSnapshotFetchedAtMs: snapshot.fetchedAt,
        }),
      });
    } catch (error) {
      const errorCode = error instanceof Error && error.message.trim()
        ? error.message.trim() : 'connected_service_quota_recovery_credit_snapshot_unavailable';
      return { ok: false, errorCode, error: errorCode };
    }
  }

  private async joinRecoveryCreditConsume(input: RecoveryCreditConsumeInput, pending: RecoveryCreditConsumeInFlight,
    sameSelector: boolean): Promise<ConnectedServiceQuotaRecoveryCreditConsumeResult> {
    const result = await pending.promise;
    const callerTargets = input.automaticResetContext
      ? new Set(input.automaticResetContext.providerLimitIds ?? []) : undefined;
    const pendingTargets = pending.automaticProviderLimitIds === undefined
      ? undefined : new Set(pending.automaticProviderLimitIds);
    const sameTargets = pendingTargets === undefined ? callerTargets === undefined
      : callerTargets !== undefined && pendingTargets.size === callerTargets.size
        && [...pendingTargets].every((target) => callerTargets.has(target));
    // A refusal for another selector or automatic target proves no debit. Let this
    // caller attempt its own intent after the prior action settles; spent or uncertain
    // receipts always stay shared across competing requests.
    if ((!sameSelector || !sameTargets) && (result.receipt?.status === 'not_available'
      || result.receipt?.status === 'nothing_to_reset')) {
      return await this.consumeRecoveryCreditForProfile(input);
    }
    return result;
  }

  public async consumeRecoveryCreditForProfile(input: RecoveryCreditConsumeInput): Promise<ConnectedServiceQuotaRecoveryCreditConsumeResult> {
    const serviceId = ConnectedServiceIdSchema.parse(input.serviceId);
    const profileId = String(input.profileId ?? '').trim();
    const idempotencyKey = String(input.idempotencyKey ?? '').trim();
    const providerCreditId = typeof input.providerCreditId === 'string' && input.providerCreditId.trim()
      ? input.providerCreditId.trim()
      : undefined;
    if (!profileId) {
      return {
        ok: false,
        errorCode: 'connected_service_quota_recovery_credit_profile_unavailable',
        error: 'connected_service_quota_recovery_credit_profile_unavailable',
      };
    }
    if (!idempotencyKey) {
      return {
        ok: false,
        errorCode: 'connected_service_quota_recovery_credit_idempotency_key_required',
        error: 'connected_service_quota_recovery_credit_idempotency_key_required',
      };
    }

    // An unselected caller has no snapshot basis. Resolve its inventory here so
    // automatic recovery and session Apply share the same credit and receipt owner.
    if (!providerCreditId && idempotencyKey === buildRecoveryCreditConsumeIdempotencyKey({ serviceId, profileId })) {
      return await this.consumeAvailableRecoveryCreditForProfile({ serviceId, profileId, automaticResetContext: input.automaticResetContext });
    }

    const ledgerKey = this.buildRecoveryCreditConsumeLedgerKey({
      serviceId,
      profileId,
      idempotencyKey,
      ...(providerCreditId ? { providerCreditId } : {}),
    });
    const completed = this.recoveryCreditConsumeResultsByKey.get(ledgerKey);
    if (completed) return completed;
    const unknown = this.findUnknownRecoveryCreditConsumeResult(serviceId, profileId);
    if (unknown) return unknown;
    const profileLedgerPrefix = `${serviceId}\u0000${profileId}\u0000`;
    const selectedLedgerPrefix = `${profileLedgerPrefix}${providerCreditId ?? ''}\u0000`;
    const aggregateLedgerPrefix = `${profileLedgerPrefix}\u0000`;
    // Different observation keys may still compete for the same provider debit. An
    // aggregate request overlaps any selected credit; distinct selected credits do not.
    for (const [key, pending] of this.recoveryCreditConsumeInFlightByKey) {
      if (key.startsWith(profileLedgerPrefix)
        && (!providerCreditId || key.startsWith(selectedLedgerPrefix) || key.startsWith(aggregateLedgerPrefix))) {
        return await this.joinRecoveryCreditConsume(input, pending, key.startsWith(selectedLedgerPrefix));
      }
    }

    const consumePromise = this.consumeRecoveryCreditForProfileOnce({
      serviceId,
      profileId,
      automaticResetContext: input.automaticResetContext,
      idempotencyKey,
      ...(providerCreditId ? { providerCreditId } : {}),
    });
    this.recoveryCreditConsumeInFlightByKey.set(ledgerKey, {
      promise: consumePromise,
      automaticProviderLimitIds: input.automaticResetContext
        ? [...(input.automaticResetContext.providerLimitIds ?? [])] : undefined,
    });
    try {
      const result = await consumePromise;
      // A target-specific automatic refusal proves no debit, not that the credit is
      // unusable for a later manual choice. Spent and ambiguous receipts always replay.
      const automaticNoEffect = input.automaticResetContext && (result.receipt?.status === 'not_available'
        || result.receipt?.status === 'nothing_to_reset');
      if (result.receipt && !automaticNoEffect) {
        this.recoveryCreditConsumeResultsByKey.set(ledgerKey, result);
      }
      return result;
    } finally {
      this.recoveryCreditConsumeInFlightByKey.delete(ledgerKey);
    }
  }

  private async consumeRecoveryCreditForProfileOnce(input: Readonly<{
    serviceId: ConnectedServiceId;
    profileId: string;
    idempotencyKey: string;
    providerCreditId?: string;
    automaticResetContext?: AutomaticQuotaResetContext;
  }>): Promise<ConnectedServiceQuotaRecoveryCreditConsumeResult> {
    const { serviceId, profileId, idempotencyKey, providerCreditId } = input;

    const fetcher = this.quotaFetchersByServiceId.get(serviceId);
    if (!fetcher?.consumeRecoveryCredit) {
      return {
        ok: false,
        errorCode: 'connected_service_quota_recovery_credit_unsupported',
        error: 'connected_service_quota_recovery_credit_unsupported',
      };
    }

    const accountMode = await resolveConnectedServiceAccountMode(this.api);
    if (accountMode === 'unknown') {
      return {
        ok: false,
        errorCode: 'connected_service_quota_recovery_credit_account_mode_unknown',
        error: 'connected_service_quota_recovery_credit_account_mode_unknown',
      };
    }

    const now = Math.max(0, Math.trunc(this.now()));

    const credential = await this.readCredentialForQuota({
      accountMode,
      serviceId,
      profileId,
    });
    if (!credential.record) {
      return {
        ok: false,
        errorCode: 'connected_service_quota_recovery_credit_auth_unavailable',
        error: 'connected_service_quota_recovery_credit_auth_unavailable',
      };
    }

    let consumedReceipt: ConnectedServiceQuotaRecoveryCreditConsumeReceiptV1 | null = null;
    try {
      const consumed = await this.consumeRecoveryCreditWithCredential({
        fetcher,
        record: credential.record,
        now,
        idempotencyKey,
        ...(providerCreditId ? { providerCreditId } : {}),
        ...(input.automaticResetContext ? { providerLimitIds: input.automaticResetContext.providerLimitIds ?? [] } : {}),
      });
      if (consumed.type === 'timeout') {
        return {
          ok: false,
          errorCode: 'connected_service_quota_recovery_credit_timeout',
          error: 'connected_service_quota_recovery_credit_timeout',
          receipt: this.buildRecoveryCreditConsumeReceipt({
            idempotencyKey,
            ...(providerCreditId ? { providerCreditId } : {}),
            status: 'unknown_after_timeout',
          }),
        };
      }
      if (
        consumed.outcome !== 'consumed'
        && consumed.outcome !== 'already_consumed'
        && consumed.outcome !== 'not_available'
        && consumed.outcome !== 'nothing_to_reset'
      ) {
        throw new ConnectedServiceQuotaFetchError(
          'Connected service quota recovery credit consumer returned an invalid outcome',
          {
            quotaFetchErrorCode: 'malformed',
            providerCode: 'connected_service_quota_recovery_credit_invalid_outcome',
          },
        );
      }
      consumedReceipt = this.buildRecoveryCreditConsumeReceipt({
        idempotencyKey,
        ...(providerCreditId ? { providerCreditId } : {}),
        status: consumed.outcome,
      });
      if (consumed.outcome === 'consumed' && input.automaticResetContext && this.onAutomaticQuotaResetConsumed) {
        const notification = { ...input.automaticResetContext, serviceId, profileId, receipt: consumedReceipt };
        void Promise.resolve().then(() => this.onAutomaticQuotaResetConsumed?.(notification)).catch((error) => {
          logger.info('[ConnectedServiceQuotas] automatic quota reset notification failed', error);
        });
      }

      // A reset needs a new provider observation, not an in-flight pre-reset read.
      const refreshed = await this.fetchQuotaSnapshotOnce({
        fetcher,
        serviceId,
        profileId,
        record: consumed.record,
      });
      if (refreshed.type === 'timeout') {
        return {
          ok: false,
          errorCode: 'connected_service_quota_refresh_timeout',
          error: 'connected_service_quota_refresh_timeout',
          receipt: consumedReceipt,
        };
      }

      const snapshot = refreshed.snapshot;
      if (snapshot) {
        this.recordRuntimeProfileSnapshot({ serviceId, profileId, snapshot,
          verifiedCredentialFingerprint: refreshed.verifiedCredentialFingerprint });
        const recordedAccountUsage = await this.recordFetchedQuotaSnapshotAsAccountUsage({
          serviceId,
          profileId,
          snapshot,
          now,
          accountMode: credential.storageMode,
          sourceProviderAccountId: readCredentialAccountIdentity(credential.record)?.providerAccountId ?? null,
          groupTargets: this.collectActiveGroupTargetsForBinding({ serviceId, profileId }),
        });
        void recordedAccountUsage;
      }

      return { ok: true, snapshot, receipt: consumedReceipt };
    } catch (error) {
      const errorCode = error instanceof ConnectedServiceQuotaFetchError
        ? error.providerCode ?? error.quotaFetchErrorCode
        : error instanceof Error && error.message.trim()
          ? error.message.trim()
          : 'connected_service_quota_recovery_credit_failed';
      return {
        ok: false,
        errorCode,
        error: errorCode,
        ...(consumedReceipt ? { receipt: consumedReceipt } : error instanceof ConnectedServiceQuotaFetchError
          && error.recoveryCreditConsumeOutcomeUnknown ? {
            receipt: this.buildRecoveryCreditConsumeReceipt({
              idempotencyKey,
              ...(providerCreditId ? { providerCreditId } : {}),
              status: 'unknown_after_timeout',
            }),
          } : {}),
      };
    }
  }

  private async refreshSubscription(input: Readonly<{
    fetcher: ConnectedServiceSubscriptionFetcher;
    serviceId: ConnectedServiceId;
    profileId: string;
    record: ConnectedServiceCredentialRecordV1;
    now: number;
    accountMode: ResolvedQuotaStorageMode;
    previous: ConnectedServiceQuotaSnapshotV1 | null;
    groupContexts: ReadonlyArray<ConnectedServiceQuotaGroupContext>;
  }>): Promise<void> {
    const key = `subscription\u0000${this.makeBindingKey(input)}`;
    let subscription: ProviderAccountSubscriptionV1;
    try {
      const result = await this.runFetcherWithTimeout({ fetcher: input.fetcher, record: input.record, now: input.now });
      if (result.type === 'timeout') throw new ConnectedServiceQuotaFetchError('Subscription request timed out', { quotaFetchErrorCode: 'network' });
      if (!result.snapshot) return;
      subscription = result.snapshot;
      this.failureStateByBindingKey.delete(key);
    } catch (error) {
      this.applyFailureBackoff({ now: input.now, key, retryAfterMs: readQuotaRetryAfterMs(error),
        retryAfterBackoffMinMs: input.fetcher.pollPolicy?.retryAfterBackoffMinMs });
      const code = error instanceof ConnectedServiceQuotaFetchError ? error.quotaFetchErrorCode : 'network';
      const status = error instanceof ConnectedServiceQuotaFetchError ? error.status : null;
      subscription = { status: 'unavailable', renewal: 'unknown', observedAtMs: input.now,
        staleAfterMs: input.previous?.subscription?.staleAfterMs ?? this.failureBackoffMinMs,
        lastRefreshError: { code, observedAtMs: input.now, ...(status !== null ? { status } : {}) } };
      logger.infoFile('[ConnectedServices] Subscription refresh unavailable', { serviceId: input.serviceId, profileId: input.profileId, code, status });
    }
    const stored = this.accountUsageStore?.resolveBySource({ serviceId: input.serviceId, profileId: input.profileId, bindingKind: 'profile' });
    const base = stored ? projectProviderAccountUsageSnapshotToConnectedServiceQuotaSnapshotV1({
      snapshot: stored, source: { serviceId: input.serviceId, profileId: input.profileId, bindingKind: 'profile' },
    }) : input.previous;
    const snapshot: ConnectedServiceQuotaSnapshotV1 = { ...(base ?? {
      v: 1, serviceId: input.serviceId, profileId: input.profileId,
      fetchedAt: 0, staleAfterMs: subscription.staleAfterMs, meters: [], planLabel: null, accountLabel: null,
    }), subscription };
    await this.recordFetchedQuotaSnapshotAsAccountUsage({ ...input, snapshot,
      now: base?.evidence?.observedAtMs ?? base?.fetchedAtMs ?? base?.fetchedAt ?? 0,
      refreshError: stored?.state === 'error_last_known_good' && base?.evidence
        ? ProviderAccountUsageDiagnosticV1Schema.parse(base.evidence) : undefined,
      sourceProviderAccountId: readCredentialAccountIdentity(input.record)?.providerAccountId ?? null,
    });
  }

  /**
   * Account-usage read gate for every service that declares Happier-side usage reads: an account is
   * read only when the service's "Read account usage" switch is on (its declared default when
   * unset) or, for a service whose reads are off by default, it is a member of one of the
   * service's pools (a live session bound through a pool, or the pool list re-read on the
   * discovery cadence). Without consent nothing is read; runtime-event snapshots are unaffected.
   */
  private async retainConsentedProfiles(input: Readonly<{
    now: number;
    bindingsByServiceId: Map<ConnectedServiceId, Set<string>>;
    poolBoundBindingKeys: ReadonlySet<string>;
  }>): Promise<void> {
    const gated = [...input.bindingsByServiceId.keys()].filter((serviceId) => resolveConnectedServiceAccountUsageReads(serviceId) !== null);
    if (gated.length === 0) return;
    const settings = this.readAccountUsageReadSettings();
    const membershipConsents = gated.filter((serviceId) => resolveConnectedServicePoolConsentPolicy(serviceId).required
      && !isConnectedServiceAccountReadConsented({ serviceId, poolMember: false, settings }));
    const membershipDue = this.lastPoolMembershipLoadAt <= 0 || input.now - this.lastPoolMembershipLoadAt >= this.discoveryIntervalMs;
    if (membershipConsents.length > 0 && membershipDue && typeof this.api.listConnectedServiceAuthGroups === 'function') {
      let loaded = true;
      for (const serviceId of membershipConsents) {
        try {
          const groups = await this.api.listConnectedServiceAuthGroups({ serviceId });
          this.poolMemberProfileIdsByServiceId.set(serviceId, new Set(groups.flatMap((group) =>
            group.members.filter((member) => member.enabled).map((member) => member.profileId.trim()))));
        } catch {
          loaded = false;
          logger.infoFile('[ConnectedServices] Pool membership unavailable; keeping the last known members', { serviceId });
        }
      }
      if (loaded) this.lastPoolMembershipLoadAt = input.now;
    }
    for (const serviceId of gated) {
      const profileIds = input.bindingsByServiceId.get(serviceId);
      if (!profileIds) continue;
      const members = this.poolMemberProfileIdsByServiceId.get(serviceId);
      for (const profileId of [...profileIds]) {
        const poolMember = members?.has(profileId) === true
          || input.poolBoundBindingKeys.has(this.makeBindingKey({ serviceId, profileId }));
        if (!isConnectedServiceAccountReadConsented({ serviceId, poolMember, settings })) profileIds.delete(profileId);
      }
    }
  }

  public requestNativeUsageRefresh(): void {
    this.nativeUsageRefreshRequested = true;
  }

  private linkNativeUsageToSessions(fetcher: ConnectedServiceQuotaFetcher): void {
    const link = this.nativeUsageLinkByServiceId.get(fetcher.serviceId);
    const publish = this.publishAccountUsageRecordId;
    if (!link || !publish || !fetcher.sessionUsesNativeCredential) return;
    for (const { sessionId, agentId, environmentVariables } of this.listNativeUsageSessions?.() ?? []) {
      if (agentId !== link.providerId || !fetcher.sessionUsesNativeCredential(environmentVariables ?? {})) continue;
      if (this.linkedNativeUsageRecordIdBySessionId.get(sessionId) === link.recordId) continue;
      this.linkedNativeUsageRecordIdBySessionId.set(sessionId, link.recordId);
      void publish({ sessionId, recordId: link.recordId }).catch(() => {
        // The next tick tries again.
        this.linkedNativeUsageRecordIdBySessionId.delete(sessionId);
      });
    }
  }

  private async refreshNativeAccountUsage(now: number): Promise<void> {
    const persistence = this.accountUsagePersistence;
    if (!persistence) return;

    const settings = this.readAccountUsageReadSettings();
    const readers = [...this.quotaFetchersByServiceId.values()].filter((fetcher) => fetcher.readNativeCredentialForUsage);
    const admitted = readers.filter(({ serviceId }) => {
      const allowed = isConnectedServiceAccountReadConsented({ serviceId, poolMember: false, settings });
      if (!allowed) {
        this.nativeQuotaByServiceId.delete(serviceId);
        this.nativeUsageLinkByServiceId.delete(serviceId);
      }
      return allowed;
    });
    if (admitted.length === 0) return;

    const listFailureKey = 'native-usage-refresh-requests';
    const listFailure = this.failureStateByBindingKey.get(listFailureKey);
    let pending = new Set<string>();
    if (this.nativeUsageRefreshRequested && (!listFailure || now >= listFailure.nextAllowedAt)) {
      this.nativeUsageRefreshRequested = false;
      try {
        pending = new Set(await this.api.listProviderAccountUsageRefreshRequests?.() ?? []);
        this.failureStateByBindingKey.delete(listFailureKey);
      } catch {
        this.nativeUsageRefreshRequested = true;
        this.applyFailureBackoff({ now, key: listFailureKey, retryAfterMs: null });
        logger.infoFile('[ConnectedServices] Native account usage refresh requests unavailable');
      }
    }

    for (const fetcher of admitted) {
      const { serviceId, readNativeCredentialForUsage } = fetcher;
      // Sessions started since the last read still need their reference.
      this.linkNativeUsageToSessions(fetcher);
      const previous = this.nativeQuotaByServiceId.get(serviceId);
      const requestedNow = previous?.recordId ? pending.has(previous.recordId) : false;
      const forced = requestedNow || previous?.refreshRequested === true;
      const failureKey = `native-usage\u0000${serviceId}`;
      const failure = this.failureStateByBindingKey.get(failureKey);
      if (failure && now < failure.nextAllowedAt) {
        if (forced && previous && !previous.refreshRequested) {
          this.nativeQuotaByServiceId.set(serviceId, {
            ...previous, nextReadAt: failure.nextAllowedAt, refreshRequested: true,
          });
        }
        continue;
      }
      if (!requestedNow && previous && now < previous.nextReadAt) continue;
      if (previous?.refreshRequested) {
        this.nativeQuotaByServiceId.set(serviceId, { ...previous, refreshRequested: false });
      }

      try {
        const record = await readNativeCredentialForUsage?.(now);
        if (!record) {
          this.nativeQuotaByServiceId.set(serviceId, {
            recordId: previous?.recordId,
            nextReadAt: now + this.discoveryIntervalMs,
            refreshRequested: forced,
          });
          continue;
        }
        const result = await this.runFetcherWithTimeout({ fetcher, record, now, force: forced });
        if (result.type === 'timeout') {
          throw new ConnectedServiceQuotaFetchError('Native usage request timed out', { quotaFetchErrorCode: 'network' });
        }
        const snapshot = result.snapshot;
        if (!snapshot) {
          this.nativeQuotaByServiceId.set(serviceId, { nextReadAt: now + this.discoveryIntervalMs });
          continue;
        }
        this.failureStateByBindingKey.delete(failureKey);
        // A native login has no connected profile. Persist its provider-authenticated subject
        // without a source link masquerading as a selectable connected credential.
        const usage = buildProviderAccountUsageSnapshotFromConnectedServiceQuotaObservation({ snapshot });
        this.accountUsageStore?.recordSnapshot(usage);
        await persistence.recordInBandSnapshot(usage, {
          forceFreshness: pending.has(usage.recordId) || (forced && usage.recordId === previous?.recordId),
          confirmationKey: failureKey,
          // A Session can only reference a record the relay has.
          onPersisted: () => {
            this.nativeUsageLinkByServiceId.set(serviceId, { recordId: usage.recordId, providerId: usage.providerId });
            this.linkNativeUsageToSessions(fetcher);
          },
        });
        this.nativeQuotaByServiceId.set(serviceId, {
          recordId: usage.recordId,
          nextReadAt: now + Math.max(snapshot.staleAfterMs, fetcher.pollPolicy?.minPollIntervalMs ?? 0),
        });
      } catch (error) {
        this.applyFailureBackoff({ now: this.now(), key: failureKey, retryAfterMs: readQuotaRetryAfterMs(error) });
        logger.infoFile('[ConnectedServices] Native account usage unavailable', {
          serviceId,
          code: error instanceof ConnectedServiceQuotaFetchError ? error.quotaFetchErrorCode : 'network',
        });
      }
    }
  }

  public async tickOnce(): Promise<void> {
    const now = Math.max(0, Math.trunc(this.now()));
    if (this.checkQuotaWorkGate('tick').status !== 'open') return;
    const accountMode = await resolveConnectedServiceAccountMode(this.api);
    if (accountMode === 'unknown') return;

    await this.refreshNativeAccountUsage(now);

    const bindingsByServiceId = new Map<ConnectedServiceId, Set<string>>();
    const groupSwitchTargetsByBindingKey = new Map<string, ActiveGroupQuotaSwitchTarget[]>();
    const activeGroupTargetsByServiceId = new Map<ConnectedServiceId, ActiveGroupQuotaSwitchTarget[]>();
    const pendingSoftSwitchTargets: ActiveGroupQuotaSwitchTarget[] = [];
    const profileHealthByServiceId: ProfileHealthByServiceId = new Map();
    const profileHealthLoadFailures = new Set<ConnectedServiceId>();
    const authGroupByKey = new Map<string, Promise<ConnectedServiceAuthGroupV1 | null>>();
    const loadProfileHealth = async (serviceId: ConnectedServiceId, forceRefresh?: boolean): Promise<Map<string, ConnectedServiceCredentialHealthStatusV1>> => {
      const existing = profileHealthByServiceId.get(serviceId);
      if (existing) return existing;
      if (typeof this.api.listConnectedServiceProfiles !== 'function') {
        const empty = new Map<string, ConnectedServiceCredentialHealthStatusV1>();
        profileHealthByServiceId.set(serviceId, empty);
        return empty;
      }
      try {
        const result = await this.api.listConnectedServiceProfiles({ serviceId, forceRefresh });
        const profiles = Array.isArray(result?.profiles) ? result.profiles : [];
        const byProfileId = new Map<string, ConnectedServiceCredentialHealthStatusV1>();
        for (const profile of profiles) {
          if (!profile || typeof profile !== 'object') continue;
          const profileId = typeof profile.profileId === 'string' ? String(profile.profileId).trim() : '';
          if (!profileId) continue;
          byProfileId.set(profileId, profile.status);
        }
        profileHealthByServiceId.set(serviceId, byProfileId);
        return byProfileId;
      } catch {
        profileHealthLoadFailures.add(serviceId);
        const empty = new Map<string, ConnectedServiceCredentialHealthStatusV1>();
        profileHealthByServiceId.set(serviceId, empty);
        return empty;
      }
    };
    const readAuthGroupForTarget = (target: ActiveGroupQuotaSwitchTarget): Promise<ConnectedServiceAuthGroupV1 | null> => {
      const key = `${target.serviceId}\u0000${target.groupId}`;
      const existing = authGroupByKey.get(key);
      if (existing) return existing;
      const promise = typeof this.api.getConnectedServiceAuthGroup === 'function'
        ? this.api.getConnectedServiceAuthGroup({
          serviceId: target.serviceId,
          groupId: target.groupId,
        }).catch(() => null)
        : Promise.resolve(null);
      authGroupByKey.set(key, promise);
      return promise;
    };
    const resolveGroupContextsForFetchedProfile = async (input: Readonly<{
      serviceId: ConnectedServiceId;
      profileId: string;
      directTargets?: ReadonlyArray<ActiveGroupQuotaSwitchTarget> | null;
    }>): Promise<ConnectedServiceQuotaGroupContext[]> => {
      const out: ConnectedServiceQuotaGroupContext[] = [];
      const seen = new Set<string>();
      const addContext = (context: ConnectedServiceQuotaGroupContext): void => {
        const groupId = context.groupId.trim();
        if (!groupId) return;
        const key = `${groupId}\u0000${context.groupGeneration ?? ''}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ groupId, groupGeneration: context.groupGeneration });
      };
      for (const target of input.directTargets ?? []) {
        addContext({ groupId: target.groupId, groupGeneration: target.groupGeneration });
      }
      for (const target of activeGroupTargetsByServiceId.get(input.serviceId) ?? []) {
        if (target.groupGeneration === null) continue;
        const group = await readAuthGroupForTarget(target);
        if (!group || group.generation !== target.groupGeneration) continue;
        const isMember = group.members.some((member) => member.profileId.trim() === input.profileId);
        if (!isMember) continue;
        addContext({ groupId: target.groupId, groupGeneration: target.groupGeneration });
      }
      for (const source of this.listScheduledCurrentSourceRefreshesForBinding(input)) {
        if (source.bindingKind !== 'group_member') continue;
        const groupId = source.groupId?.trim();
        const groupGeneration = source.groupGeneration;
        if (!groupId || typeof groupGeneration !== 'number') {
          this.clearScheduledCurrentSourceRefreshes([source]);
          continue;
        }
        const group = await this.readCurrentQuotaGroupForContext({
          serviceId: source.serviceId,
          groupId,
        });
        const isCurrentMember = group !== null
          && group.generation === groupGeneration
          && group.members.some((member) => (
            member.enabled && member.profileId.trim() === source.profileId
          ));
        if (!isCurrentMember) {
          this.clearScheduledCurrentSourceRefreshes([source]);
          continue;
        }
        addContext({
          groupId,
          groupGeneration,
        });
      }
      return out;
    };

    for (const source of this.startupCurrentSourceRefreshByKey.values()) {
      const profileId = source.profileId.trim();
      if (!profileId || (!this.quotaFetchersByServiceId.has(source.serviceId) && !this.subscriptionFetchersByServiceId.has(source.serviceId))) continue;
      const existing = bindingsByServiceId.get(source.serviceId);
      if (existing) {
        existing.add(profileId);
      } else {
        bindingsByServiceId.set(source.serviceId, new Set([profileId]));
      }
    }

    const inUseBindingKeys = new Set<string>();
    const poolBoundBindingKeys = new Set<string>();
    for (const target of this.runtimeRegistry.listQuotaTargets()) {
      const activeBindings = extractActiveBindings(target);
      for (const entry of activeBindings) {
        const profileId = String(entry.profileId ?? '').trim();
        if (!profileId) continue;
        inUseBindingKeys.add(this.makeBindingKey({ serviceId: entry.serviceId, profileId }));
        if (typeof entry.groupId === 'string' && entry.groupId.trim()) {
          poolBoundBindingKeys.add(this.makeBindingKey({ serviceId: entry.serviceId, profileId }));
        }
        const existing = bindingsByServiceId.get(entry.serviceId);
        if (existing) {
          existing.add(profileId);
        } else {
          bindingsByServiceId.set(entry.serviceId, new Set([profileId]));
        }
        const sessionId = typeof target.sessionId === 'string' ? target.sessionId.trim() : '';
        const groupId = typeof entry.groupId === 'string' ? entry.groupId.trim() : '';
        if (sessionId && groupId) {
          const bindingKey = this.makeBindingKey({ serviceId: entry.serviceId, profileId });
          const targets = groupSwitchTargetsByBindingKey.get(bindingKey) ?? [];
          if (!targets.some((candidate) =>
            candidate.sessionId === sessionId
            && candidate.serviceId === entry.serviceId
            && candidate.groupId === groupId
            && candidate.activeProfileId === profileId
          )) {
            const groupTarget = {
              sessionId,
              serviceId: entry.serviceId,
              groupId,
              activeProfileId: profileId,
              groupGeneration: entry.groupGeneration ?? null,
            };
            targets.push(groupTarget);
            const serviceTargets = activeGroupTargetsByServiceId.get(entry.serviceId) ?? [];
            if (!serviceTargets.some((candidate) =>
              candidate.sessionId === groupTarget.sessionId
              && candidate.serviceId === groupTarget.serviceId
              && candidate.groupId === groupTarget.groupId
              && candidate.activeProfileId === groupTarget.activeProfileId
            )) {
              serviceTargets.push(groupTarget);
              activeGroupTargetsByServiceId.set(entry.serviceId, serviceTargets);
            }
          }
          groupSwitchTargetsByBindingKey.set(bindingKey, targets);
        }
      }
    }

    if (this.discoveryEnabled && typeof this.api.listConnectedServiceProfiles === 'function') {
      const discoveryDue = this.lastDiscoveryAt <= 0 || now - this.lastDiscoveryAt >= this.discoveryIntervalMs;
      if (discoveryDue) {
        let discoverySucceeded = true;
        const pendingServices = new Set([...this.pendingManualUsageSettlementBindings.values()].map(({ serviceId }) => serviceId));
        for (const serviceId of new Set([...this.quotaFetchersByServiceId.keys(), ...this.subscriptionFetchersByServiceId.keys()])) {
          if (this.quotaFetchersByServiceId.get(serviceId)?.readNativeCredentialForUsage) continue;
          const profiles = await loadProfileHealth(serviceId, pendingServices.has(serviceId) || undefined);
          if (profileHealthLoadFailures.has(serviceId)) {
            discoverySucceeded = false;
            continue;
          }
          const usableProfileIds = new Set<string>();
          for (const [profileId, status] of profiles.entries()) {
            if (!isConnectedServiceCredentialHealthStatusUsable(status)) continue;
            if (!profileId) continue;
            usableProfileIds.add(profileId);
          }
          this.discoveredProfileIdsByServiceId.set(serviceId, usableProfileIds);
        }
        for (const [key, pending] of this.pendingManualUsageSettlementBindings) {
          if (bindingsByServiceId.get(pending.serviceId)?.has(pending.profileId)) continue;
          if (profileHealthLoadFailures.has(pending.serviceId)) continue;
          if (profileHealthByServiceId.get(pending.serviceId)?.has(pending.profileId) === false) {
            this.pendingManualUsageSettlementBindings.delete(key);
          }
        }
        if (discoverySucceeded) this.lastDiscoveryAt = now;
      }

      for (const [serviceId, profileIds] of this.discoveredProfileIdsByServiceId.entries()) {
        const existing = bindingsByServiceId.get(serviceId);
        if (existing) {
          for (const profileId of profileIds) existing.add(profileId);
        } else if (profileIds.size > 0) {
          bindingsByServiceId.set(serviceId, new Set(profileIds));
        }
      }
      // Discovery filters out needs_reauth profiles; retain any standby profile with an unsettled
      // manual refresh request so the next tick can still finish settling its usage error.
      for (const pending of this.pendingManualUsageSettlementBindings.values()) {
        const existing = bindingsByServiceId.get(pending.serviceId);
        if (existing) {
          existing.add(pending.profileId);
        } else {
          bindingsByServiceId.set(pending.serviceId, new Set([pending.profileId]));
        }
      }
    }

    await this.retainConsentedProfiles({ now, bindingsByServiceId, poolBoundBindingKeys });

    for (const [serviceId, profileIds] of bindingsByServiceId.entries()) {
      const fetcher = this.quotaFetchersByServiceId.get(serviceId);
      const subscriptionFetcher = this.subscriptionFetchersByServiceId.get(serviceId);
      if (fetcher?.readNativeCredentialForUsage || (!fetcher && !subscriptionFetcher)) continue;
      const profileHealthByProfileId = await loadProfileHealth(serviceId);

      for (const profileId of profileIds) {
        const bindingKey = this.makeBindingKey({ serviceId, profileId });
        const profileMarkedNeedsReauth = profileHealthByProfileId.get(profileId) === 'needs_reauth';
        if (profileMarkedNeedsReauth && !this.pendingManualUsageSettlementBindings.has(bindingKey)) continue;
        // X8: capture any stale snapshot found during read so the catch path can
        // surface it with a stale_quota annotation instead of discarding it.
        let staleSnapshotForFallback: ConnectedServiceQuotaSnapshotV1 | null = null;
        let staleSnapshotVerifiedCredentialFingerprint: string | null | undefined;
        let expectedCredentialRevision: ConnectedServiceCredentialRevisionV1 | null = null;
        let subscriptionWork: Promise<void> | null = null;
        // Keep the verified acquisition identity available to the failure writer.
        let failureStorageMode: ResolvedQuotaStorageMode | null = null;
        let failureCredential: ConnectedServiceCredentialRecordV1 | null = null;
        let quotaAttemptStarted = false;
        let recordsRefreshOutcome = false;
        let completeScheduledRefresh: (() => void) | undefined;
        let rememberQueuedObservation: ((resume: () => boolean) => void) | undefined;
        try {
          const directGroupTargets = groupSwitchTargetsByBindingKey.get(bindingKey) ?? [];
          const groupContexts = await resolveGroupContextsForFetchedProfile({
            serviceId,
            profileId,
            directTargets: directGroupTargets,
          });
          const scheduledRefreshes = this.listScheduledCurrentSourceRefreshesForBinding({ serviceId, profileId });
          const waitingOnPersistence = this.pendingManualUsageSettlementBindings.get(bindingKey)?.queuedObservation !== undefined;
          const existing = await this.readExistingQuotaSnapshot({
            accountMode,
            serviceId,
            profileId,
            bypassNearExpiryRefreshBackoff: scheduledRefreshes.length > 0,
            skipCredentialRefresh: profileMarkedNeedsReauth || waitingOnPersistence,
          });
          const pendingSettlement = this.pendingManualUsageSettlementBindings.get(bindingKey);
          const forcedRefresh = existing.manualRefreshRequestedAt !== undefined || scheduledRefreshes.length > 0;
          const queued = pendingSettlement?.queuedObservation;
          if (forcedRefresh && queued
            && queued.manualRefreshRequestedAt === existing.manualRefreshRequestedAt
            && queued.scheduledRefreshes.length === scheduledRefreshes.length
            && queued.scheduledRefreshes.every((source, index) => source === scheduledRefreshes[index])) {
            const current = existing.credential ?? await this.readCurrentCredentialForQuota({ accountMode, serviceId, profileId });
            if (!this.pendingManualUsageSettlementBindings.has(bindingKey)) continue;
            if (current.record && queued.credentialRevision === current.credentialRevision && queued.resume()) continue;
          }
          if (!forcedRefresh) this.pendingManualUsageSettlementBindings.delete(bindingKey);
          recordsRefreshOutcome = forcedRefresh;
          failureStorageMode = existing.storageMode;
          const settlementToken = forcedRefresh
            ? (!queued && pendingSettlement ? pendingSettlement.settlementToken : ++this.manualUsageSettlementSequence)
            : 0;
          let resolvedCredential = waitingOnPersistence && !profileMarkedNeedsReauth ? undefined : existing.credential;
          let failureToSettle = null;
          if (profileMarkedNeedsReauth) {
            if (!forcedRefresh) continue;
            const verified = resolvedCredential
              ?? await this.readCurrentCredentialForQuota({ accountMode, serviceId, profileId }).catch(() => null);
            if (!verified?.record || !verified.credentialRevision) continue;
            // Profile health can be older than credential storage. Reuse an outcome only
            // for the original credential; a replacement, or a request whose attempt ended
            // before any quota verdict, gets its own quota attempt.
            if (verified.credentialRevision === pendingSettlement?.failure?.credentialRevision) {
              failureToSettle = pendingSettlement.failure;
            }
            resolvedCredential = verified;
          }
          const rememberPendingSettlement = (credential: ResolvedQuotaCredential | undefined) => {
            if (!forcedRefresh) return;
            const reauthRevision = credential?.reauthCredentialRevision;
            const previousFailure = pendingSettlement?.failure ?? null;
            this.pendingManualUsageSettlementBindings.set(bindingKey, {
              serviceId,
              profileId,
              settlementToken,
              failure: reauthRevision
                ? { credentialRevision: reauthRevision, code: 'auth_failure', status: 401 }
                : credential?.record && credential.credentialRevision !== previousFailure?.credentialRevision
                  ? null
                  : previousFailure,
            });
          };
          rememberPendingSettlement(resolvedCredential);
          rememberQueuedObservation = (resume) => {
            const pending = this.pendingManualUsageSettlementBindings.get(bindingKey);
            if (pending?.settlementToken !== settlementToken) return;
            this.pendingManualUsageSettlementBindings.set(bindingKey, {
              ...pending,
              queuedObservation: {
                manualRefreshRequestedAt: existing.manualRefreshRequestedAt,
                scheduledRefreshes,
                credentialRevision: expectedCredentialRevision ?? existing.credential?.credentialRevision ?? null,
                resume,
              },
            });
          };
          if (forcedRefresh) {
            completeScheduledRefresh = () => {
              this.clearScheduledCurrentSourceRefreshes(scheduledRefreshes);
              if (this.pendingManualUsageSettlementBindings.get(bindingKey)?.settlementToken === settlementToken) {
                this.pendingManualUsageSettlementBindings.delete(bindingKey);
              }
            };
          }
          const failureState = this.failureStateByBindingKey.get(bindingKey);
          const quotaFresh = fetcher && (this.isExistingQuotaSnapshotFresh({ existing: existing.existing, preopenedSnapshot: existing.preopenedSnapshot, now, fetcher, forcedRefresh })
            || this.isLocalQuotaObservationFresh({ serviceId, profileId, now, fetcher, forcedRefresh }));
          const quotaDue = fetcher && !quotaFresh && (forcedRefresh || !(failureState && now < failureState.nextAllowedAt))
            && (forcedRefresh || !failureState?.suspended || inUseBindingKeys.has(bindingKey));
          const storedSubscription = this.accountUsageStore?.resolveBySource({ serviceId, profileId, bindingKind: 'profile' })?.subscription;
          const previousSubscription = storedSubscription ?? this.openExistingQuotaSnapshot({ storageMode: existing.storageMode,
            serviceId, profileId, existing: existing.existing, preopenedSnapshot: existing.preopenedSnapshot })?.subscription;
          const subscriptionFailure = this.failureStateByBindingKey.get(`subscription\u0000${bindingKey}`);
          const subscriptionDue = subscriptionFetcher && !(subscriptionFailure && now < subscriptionFailure.nextAllowedAt)
            && (!previousSubscription || now - previousSubscription.observedAtMs >= Math.max(previousSubscription.staleAfterMs, subscriptionFetcher.pollPolicy?.minPollIntervalMs ?? 0));
          if (quotaFresh) {
            this.failureStateByBindingKey.delete(bindingKey);
            this.clearScheduledCurrentSourceRefreshes(scheduledRefreshes);
            this.pendingManualUsageSettlementBindings.delete(bindingKey);
          }
          if (!quotaDue && !subscriptionDue) continue;

          // Snapshot is stale — capture it for the failure fallback path (X8) before
          // attempting the fetch.  The fetch may throw, and if so we want to surface
          // the last-known data with a stale_quota annotation.
          staleSnapshotForFallback = this.openExistingQuotaSnapshot({
            storageMode: existing.storageMode,
            serviceId,
            profileId,
            existing: existing.existing,
            preopenedSnapshot: existing.preopenedSnapshot,
          });
          staleSnapshotVerifiedCredentialFingerprint = existing.verifiedCredentialFingerprint;
          if (staleSnapshotForFallback && !existing.preopenedSnapshot) {
            this.recordPersistedInBandQuotaStateFromExisting({
              serviceId,
              profileId,
              snapshot: staleSnapshotForFallback,
              existing: existing.existing,
            });
          }

          const lease = await this.acquireQuotaFetchLease({ serviceId, profileId });
          if (lease.type === 'contended') {
            if (!fetcher || !quotaDue) continue;
            const observedSnapshot = await this.waitForContendedQuotaFetch({
              accountMode,
              serviceId,
              profileId,
              fetcher,
              now,
              leaseUntil: lease.leaseUntil,
            });
            if (observedSnapshot) {
              this.recordRuntimeProfileSnapshot({ serviceId, profileId, snapshot: observedSnapshot.snapshot });
              await this.recordFetchedQuotaSnapshotAsAccountUsage({
                serviceId,
                profileId,
                snapshot: observedSnapshot.snapshot,
                sourceProviderAccountId: observedSnapshot.sourceProviderAccountId,
                now,
                accountMode,
                groupContexts,
                groupTargets: directGroupTargets,
                onPersistenceSettled: completeScheduledRefresh,
                onPersistenceQueued: rememberQueuedObservation,
              });
              pendingSoftSwitchTargets.push(...directGroupTargets);
              this.failureStateByBindingKey.delete(bindingKey);
            }
            continue;
          }

          const credential = resolvedCredential ?? await this.readCredentialForQuota({
            accountMode,
            serviceId,
            profileId,
            bypassNearExpiryRefreshBackoff: forcedRefresh,
          });
          rememberPendingSettlement(credential);
          expectedCredentialRevision = credential.credentialRevision;
          const record = credential.record;
          if (failureToSettle || credential.reauthRequired) {
            if (quotaDue) {
              if ((this.failureStateByBindingKey.get(bindingKey)?.nextAllowedAt ?? 0) <= this.now()) {
                this.applyFailureBackoff({
                  now,
                  key: bindingKey,
                  retryAfterMs: null,
                  retryAfterBackoffMinMs: fetcher?.pollPolicy?.retryAfterBackoffMinMs,
                  suspendAtCap: true,
                });
              }
              await this.recordQuotaFailureOutcome({
                serviceId,
                profileId,
                bindingKey,
                storageMode: credential.storageMode,
                failureCredential: record ?? credential.reauthFallbackRecord ?? null,
                recordsRefreshOutcome,
                staleSnapshotForFallback,
                staleSnapshotVerifiedCredentialFingerprint,
                code: failureToSettle?.code ?? 'auth_failure',
                status: failureToSettle ? failureToSettle.status : 401,
                completeScheduledRefresh,
                onPersistenceQueued: rememberQueuedObservation,
              });
            }
            continue;
          }
          if (!record) continue;
          failureCredential = record;
          failureStorageMode = credential.storageMode;

          if (subscriptionDue && subscriptionFetcher) {
            subscriptionWork = this.refreshSubscription({ fetcher: subscriptionFetcher, serviceId, profileId, record, now,
              accountMode: credential.storageMode, previous: staleSnapshotForFallback, groupContexts });
          }
          if (!quotaDue || !fetcher) continue;

          quotaAttemptStarted = true;
          const raced = await this.fetchQuotaSnapshot({
            fetcher,
            serviceId,
            profileId,
            record,
            credentialRevision: credential.credentialRevision,
            force: forcedRefresh,
          });
          if (raced.type === 'timeout') {
            if (!forcedRefresh) continue;
            throw new ConnectedServiceQuotaFetchError('Quota refresh timed out', { quotaFetchErrorCode: 'network' });
          }

          const snapshot = raced.snapshot;
          if (!snapshot) {
            if (!forcedRefresh) continue;
            throw new ConnectedServiceQuotaFetchError('Quota refresh returned no observation', { quotaFetchErrorCode: 'malformed' });
          }

          if (staleSnapshotForFallback && isQuotaUnknownFallbackSnapshot(snapshot)) {
            if (forcedRefresh) {
              throw new ConnectedServiceQuotaFetchError('Quota refresh returned no provider observation', { quotaFetchErrorCode: 'malformed' });
            }
            this.recordRuntimeProfileSnapshot({
              serviceId,
              profileId,
              snapshot: annotateSnapshotAsStale(staleSnapshotForFallback),
              verifiedCredentialFingerprint: staleSnapshotVerifiedCredentialFingerprint,
            });
            this.failureStateByBindingKey.delete(bindingKey);
            continue;
          }

          this.recordRuntimeProfileSnapshot({ serviceId, profileId, snapshot,
            verifiedCredentialFingerprint: raced.verifiedCredentialFingerprint });
          const recordedAccountUsage = await this.recordFetchedQuotaSnapshotAsAccountUsage({
            serviceId,
            profileId,
            snapshot,
            now,
            accountMode: credential.storageMode,
            sourceProviderAccountId: readCredentialAccountIdentity(record)?.providerAccountId ?? null,
            groupContexts,
            groupTargets: directGroupTargets,
            forceFreshness: forcedRefresh,
            onPersistenceSettled: completeScheduledRefresh,
            onPersistenceQueued: rememberQueuedObservation,
          });
          pendingSoftSwitchTargets.push(...directGroupTargets);
          void recordedAccountUsage;
          this.failureStateByBindingKey.delete(bindingKey);
        } catch (error) {
          const bindingKey = this.makeBindingKey({ serviceId, profileId });
          const credentialExpired = failureCredential?.kind === 'oauth'
            && typeof failureCredential.expiresAt === 'number'
            && Number.isFinite(failureCredential.expiresAt)
            && failureCredential.expiresAt <= this.now();
          const credentialHealth = await this.persistCredentialHealthForQuotaFailure({
            serviceId,
            profileId,
            expectedCredentialRevision,
            credentialExpired,
            error,
            now,
            retryAfterBackoffMinMs: fetcher?.pollPolicy?.retryAfterBackoffMinMs,
            suspendAtCap: true,
          }).catch(() => {
            logger.infoFile('[ConnectedServices] Quota credential health persistence unavailable', { serviceId, profileId });
            return null;
          });
          if (credentialHealth?.status === 'connected'
            || (credentialHealth?.reauthCredentialRevision && credentialHealth.reauthCredentialRevision !== expectedCredentialRevision)) {
            continue;
          }
          const code = error instanceof ConnectedServiceQuotaFetchError ? error.quotaFetchErrorCode : 'network';
          const status = error instanceof ConnectedServiceQuotaFetchError ? error.status : null;
          if (recordsRefreshOutcome && quotaAttemptStarted && expectedCredentialRevision) {
            const pendingToken = this.pendingManualUsageSettlementBindings.get(bindingKey)?.settlementToken
              ?? ++this.manualUsageSettlementSequence;
            this.pendingManualUsageSettlementBindings.set(bindingKey, {
              serviceId,
              profileId,
              settlementToken: pendingToken,
              failure: { credentialRevision: expectedCredentialRevision, code, status },
            });
          }
          if (expectedCredentialRevision && (credentialHealth?.status === 'needs_reauth' || credentialHealth?.healthSuperseded)) {
            const canonical = await this.readCurrentCredentialForQuota({ accountMode, serviceId, profileId }).catch(() => null);
            // Keep the failed revision while the request is pending. A lagging
            // health listing must allow a verified replacement's next attempt.
            if (!canonical?.record || canonical.credentialRevision !== expectedCredentialRevision) continue;
          }
          if ((this.failureStateByBindingKey.get(bindingKey)?.nextAllowedAt ?? 0) <= this.now()) {
            this.applyFailureBackoff({
              now,
              key: bindingKey,
              retryAfterMs: readQuotaRetryAfterMs(error),
              retryAfterBackoffMinMs: fetcher?.pollPolicy?.retryAfterBackoffMinMs,
              suspendAtCap: true,
            });
          }
          // Failure completes the attempt, never the provider observation. The same
          // PAU owner publishes old meters and empty first-read failures alike.
          // The fetch error message is a fixed reason code (e.g. antigravity_quota_malformed:<check>), never response data.
          const reason = error instanceof ConnectedServiceQuotaFetchError ? error.message : null;
          logger.infoFile('[ConnectedServices] Quota refresh unavailable', { serviceId, profileId, code, status, reason });
          await this.recordQuotaFailureOutcome({
            serviceId,
            profileId,
            bindingKey,
            storageMode: failureStorageMode,
            failureCredential: quotaAttemptStarted ? failureCredential : null,
            recordsRefreshOutcome,
            staleSnapshotForFallback,
            staleSnapshotVerifiedCredentialFingerprint,
            code,
            status,
            completeScheduledRefresh,
            onPersistenceQueued: rememberQueuedObservation,
          });
          // Best-effort only.
          continue;
        } finally {
          await subscriptionWork;
        }
      }
    }
    if (pendingSoftSwitchTargets.length > 0) {
      await this.maybeRequestActiveGroupSwitchForSnapshot({
        now,
        targets: pendingSoftSwitchTargets,
      });
    }
  }
}
