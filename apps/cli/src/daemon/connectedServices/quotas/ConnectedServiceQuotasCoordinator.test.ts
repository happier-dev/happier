import axios, { AxiosError } from 'axios';
import { createLocalServerStormTracker } from '../../serverWork/localServerStorm';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildProviderAccountUsageRecordId,
  projectProviderAccountUsageToConnectedServiceQuotaSnapshot,
  buildRecoveryCreditConsumeIdempotencyKey,
  accountSettingsParse,
  buildConnectedServiceCredentialRecord,
  ConnectedServiceQuotaSnapshotV1Schema,
  ConnectedServiceIdSchema,
  ProviderAccountUsageSnapshotV1Schema,
  openAccountScopedBlobCiphertext,
  sealAccountScopedBlobCiphertext,
} from '@happier-dev/protocol';
import type {
  ConnectedServiceAuthGroupV1,
  ConnectedServiceQuotaSnapshotV1,
  ProviderAccountUsageRecordKeyV1,
  ProviderAccountUsageSnapshotV1,
} from '@happier-dev/protocol';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sealLegacyConnectedServiceQuotaSnapshotFixtureCiphertext } from '@happier-dev/protocol/testing/accountScopedCipherFixtures';

import type { Credentials } from '@/persistence';
import type { ApiClient } from '@/api/api';
import { logger } from '@/ui/logger';
import { dispatchConnectedServiceAutomaticQuotaResetNotificationAsync } from '../notifications/dispatchConnectedServiceQuotaLifecycleNotification';
import { createOpenAiCodexQuotaFetcher } from '@/backends/codex/connectedServices/quotaFetcher';
import { createClaudeSubscriptionQuotaFetcher } from '@/backends/claude/connectedServices/quotaFetcher';
import { invalidateConnectedServiceAccountMode } from '@/cloud/connectedServices/resolveConnectedServiceAccountMode';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from '../connectedServiceChildEnvironment';
import { ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore } from '../accountGroups/quotas/ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore';
import { createProviderAccountUsageStore } from '../accountUsage/store';
import { createProviderAccountUsagePersistenceScheduler } from '../accountUsage/persistence';
import { computeConnectedServiceAccessTokenFingerprint } from '../refresh/credentialFreshness/tokenFingerprint';
import { CLAUDE_SUBSCRIPTION_OAUTH_SCOPE } from '../descriptors/connectedAccountDescriptors';
import { ConnectedServiceQuotasCoordinator } from './ConnectedServiceQuotasCoordinator';
import type { RuntimeAccountIdentityProbeResult } from './identity/runtimeAccountIdentityTypes';
import { ConnectedServiceQuotaFetchError, type ConnectedServiceQuotaFetcher } from './types';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1 } from '../accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { ConnectedServiceRuntimeRegistry } from '../runtimeRegistry/registry';
import { buildConnectedServiceAuthGroupCommittedGenerationFact } from '../sessionAuthSwitch/connectedServiceAuthSwitchOutcome';
import { agent as claudeAgent } from '@/backends/claude';
import { createQuotaDrivenConnectedServiceAuthGroupSwitchCoordinator } from './createQuotaDrivenConnectedServiceAuthGroupSwitchCoordinator';
import { createConnectedServiceSwitchDeferralQueue } from '../sessionAuthSwitch/connectedServiceSwitchDeferralQueue';
import { evaluatePredictiveSoftSwitchPolicy } from '../accountGroups/switching/predictiveSoftSwitchPolicy';
import { resolveClaudeConnectedServiceStableConfigDir } from '@/backends/claude/connectedServices/resolveClaudeConnectedServiceStableAuthDir';
import { createConnectedServiceGroupMutationCurrentnessValidator } from '../credentials/createConnectedServiceGroupMutationCurrentnessValidator';
import { buildProviderAccountUsageSnapshotFromConnectedServiceQuotaObservation } from '../accountUsage/fromConnectedServiceQuotaObservation';
import { ConnectedServiceAuthGroupSwitchCoordinator, InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry,
  type ConnectedServiceAuthGroupSwitchState } from '../accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { resolveRuntimeAuthRecoveryResultDisposition } from '../runtimeAuth/resolveRuntimeAuthRecoveryResultDisposition';

type AccountExhaustionInput = Parameters<ConnectedServiceQuotasCoordinator['recordAccountExhaustionAndFanout']>[0];
type RuntimeUsageLimitInput = Parameters<ConnectedServiceQuotasCoordinator['recordRuntimeUsageLimitExhaustionAndFanout']>[0];

function hardLimitCommittedGenerationForTest(input: Readonly<{
  serviceId: AccountExhaustionInput['serviceId'];
  groupId: string;
}>) {
  return buildConnectedServiceAuthGroupCommittedGenerationFact({
    decisionId: `test-hard-limit\0${input.serviceId}\0${input.groupId}`,
    provenance: 'hard_limit',
    decisionCommittedTarget: {
      serviceId: input.serviceId,
      groupId: input.groupId,
      profileId: 'backup',
      generation: 2,
    },
  });
}

function recordAccountExhaustionAndFanoutForTest(
  coordinator: ConnectedServiceQuotasCoordinator,
  input: AccountExhaustionInput,
) {
  const owner = coordinator;
  return owner.recordAccountExhaustionAndFanout({
    ...input,
    committedGeneration: input.committedGeneration ?? hardLimitCommittedGenerationForTest(input),
  });
}

function recordRuntimeUsageLimitExhaustionAndFanoutForTest(
  coordinator: ConnectedServiceQuotasCoordinator,
  input: RuntimeUsageLimitInput,
) {
  const owner = coordinator;
  return owner.recordRuntimeUsageLimitExhaustionAndFanout({
    ...input,
    committedGeneration: input.committedGeneration ?? hardLimitCommittedGenerationForTest(input),
  });
}

type QuotaApi = ConstructorParameters<typeof ConnectedServiceQuotasCoordinator>[0]['api'];
type ProviderUsageRegisterArgs = Parameters<NonNullable<QuotaApi['registerProviderAccountUsageSnapshotSealed']>>[0];
type ProviderUsageRegisterPlainArgs = Parameters<NonNullable<QuotaApi['registerProviderAccountUsageSnapshotPlain']>>[0];
type FetchArgs = Parameters<ConnectedServiceQuotaFetcher['fetch']>[0];
type SealedCredentialResponse = NonNullable<Awaited<ReturnType<QuotaApi['getConnectedServiceCredentialSealed']>>>;
type SealedQuotaSnapshotResponse = NonNullable<Awaited<ReturnType<QuotaApi['getConnectedServiceQuotaSnapshotSealed']>>>;

const directLiveExternalTokenInjectionCapability = {
  directLiveHotAuth: {
    supportsInTurnApply: true,
    requiresExactRuntimeIdentity: true,
    refreshSelectionResync: 'required',
    authMode: {
      kind: 'external_token_injection',
      surface: 'codex_chatgpt_auth_tokens',
    },
  },
} as const;

const brokerSelectionIndirectionCapability = {
  directLiveHotAuth: {
    supportsInTurnApply: false,
    requiresExactRuntimeIdentity: false,
    refreshSelectionResync: 'not_applicable',
    authMode: {
      kind: 'provider_owned',
      name: 'broker_selection_indirection',
    },
  },
} as const;

function buildQuotaSnapshotFixture(input: Readonly<{
  serviceId: ConnectedServiceQuotaSnapshotV1['serviceId'];
  profileId: string;
  now: number;
  remainingPct: number;
  resetsAt?: number;
}>): ConnectedServiceQuotaSnapshotV1 {
  return {
    v: 1,
    serviceId: input.serviceId,
    profileId: input.profileId,
    fetchedAt: input.now,
    staleAfterMs: 300_000,
    planLabel: 'Pro',
    accountLabel: `${input.profileId}@example.com`,
    meters: [{
      meterId: 'weekly',
      label: 'Weekly',
      used: null,
      limit: null,
      unit: 'unknown',
      utilizationPct: Math.max(0, Math.min(100, 100 - input.remainingPct)),
      remainingPct: input.remainingPct,
      resetsAt: input.resetsAt ?? input.now + 600_000,
      status: 'ok',
      details: {},
    }],
  };
}

function buildProviderAccountUsageSnapshotFixture(input: Readonly<{
  serviceId: ConnectedServiceQuotaSnapshotV1['serviceId'];
  groupId: string;
  profileId: string;
  groupGeneration?: number;
  now: number;
  remainingPct: number;
  resetsAt?: number | null;
}>): ProviderAccountUsageSnapshotV1 {
  const accountSubjectId = `acct_${input.profileId}`;
  const recordKey: ProviderAccountUsageRecordKeyV1 = {
    providerId: 'codex',
    accountSubjectId,
    subjectKind: 'account',
    quotaScope: 'account',
  };
  return {
    v: 1,
    recordId: buildProviderAccountUsageRecordId(recordKey),
    recordKey,
    providerId: 'codex',
    accountSubject: { kind: 'providerSubject', id: accountSubjectId },
    observedAtMs: input.now,
    fetchedAtMs: input.now,
    staleAfterMs: 300_000,
    source: 'runtimeSignal',
    confidence: 'confirmed',
    state: 'loaded_data',
    planLabel: 'Pro',
    accountLabel: `${input.profileId}@example.com`,
    meters: [{
      meterId: 'weekly',
      label: 'Weekly',
      used: null,
      limit: null,
      unit: 'unknown',
      utilizationPct: 100 - input.remainingPct,
      remainingPct: input.remainingPct,
      resetsAt: input.resetsAt ?? null,
      status: 'ok',
      details: { limitCategory: 'usage_limit' },
    }],
  };
}

function recordGroupMemberAccountUsageFixture(
  store: ReturnType<typeof createProviderAccountUsageStore>,
  input: Readonly<{
    snapshot: ProviderAccountUsageSnapshotV1;
    serviceId: ConnectedServiceQuotaSnapshotV1['serviceId'];
    groupId: string;
    profileId: string;
    groupGeneration?: number;
  }>,
): void {
  store.recordSnapshot(input.snapshot, {
    sources: [{
      serviceId: input.serviceId,
      profileId: input.profileId,
      bindingKind: 'group_member',
      groupId: input.groupId,
      ...(input.groupGeneration === undefined ? {} : { groupGeneration: input.groupGeneration }),
    }],
  });
}

function createSoftSwitchEligibilityFixture(input: Readonly<{
  serviceId: ConnectedServiceQuotaSnapshotV1['serviceId'];
  now: number;
  groupId?: string;
  activeProfileId?: string;
  memberProfileIds?: readonly string[];
  targetProfileIds?: readonly string[];
}>): Readonly<{
  runtimeQuotaSnapshots: ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore;
  accountUsageStore: ReturnType<typeof createProviderAccountUsageStore>;
  getConnectedServiceAuthGroup: QuotaApi['getConnectedServiceAuthGroup'];
}> {
  const groupId = input.groupId ?? 'team';
  const activeProfileId = input.activeProfileId ?? 'active';
  const targetProfileIds = input.targetProfileIds ?? ['backup'];
  const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
  const accountUsageStore = createProviderAccountUsageStore();
  for (const profileId of targetProfileIds) {
    const snapshot = buildQuotaSnapshotFixture({
      serviceId: input.serviceId,
      profileId,
      now: input.now,
      remainingPct: 90,
    });
    runtimeQuotaSnapshots.recordSnapshot({
      serviceId: input.serviceId,
      groupId,
      profileId,
      snapshot,
    });
    recordGroupMemberAccountUsageFixture(accountUsageStore, {
      snapshot: buildProviderAccountUsageSnapshotFixture({
        serviceId: input.serviceId,
        groupId,
        profileId,
        groupGeneration: 1,
        now: input.now,
        remainingPct: 90,
      }),
      serviceId: input.serviceId,
      groupId,
      profileId,
      groupGeneration: 1,
    });
  }
  const profileIds = Array.from(new Set([activeProfileId, ...(input.memberProfileIds ?? []), ...targetProfileIds]));
  const group: ConnectedServiceAuthGroupV1 = {
    v: 1,
    serviceId: input.serviceId,
    groupId,
    displayName: 'Team',
    activeProfileId,
    generation: 1,
    runtimeStateRevision: 0,
    policy: {
      ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
      autoSwitch: true,
      strategy: 'least_limited',
      cooldownMs: 500,
      softSwitchRemainingPercent: 15,
    },
    state: { v: 1 },
    members: profileIds.map((profileId, index) => ({
      v: 1 as const,
      serviceId: input.serviceId,
      groupId,
      profileId,
      priority: index,
      enabled: true,
      state: {},
      createdAt: index + 1,
      updatedAt: index + 1,
    })),
    createdAt: 1,
    updatedAt: 2,
  };
  return {
    runtimeQuotaSnapshots,
    accountUsageStore,
    getConnectedServiceAuthGroup: vi.fn(async () => group),
  };
}

function createDeferred<T>(): Readonly<{
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

function createObservationProbeFixture(fetch: ConnectedServiceQuotaFetcher['fetch'], consumeRecoveryCredit?: ConnectedServiceQuotaFetcher['consumeRecoveryCredit'],
  options: Pick<ConstructorParameters<typeof ConnectedServiceQuotasCoordinator>[0], 'quotaWorkGate'> = {}) {
  let now = 1_000_000;
  let credentialRevision = 'csr_bbbbbbbbbbbbbbbbbbbbbb';
  let record = buildConnectedServiceCredentialRecord({ now, serviceId: 'openai-codex', profileId: 'backup',
    kind: 'oauth', expiresAt: now + 60_000,
    oauth: { accessToken: 'synthetic-access', refreshToken: 'synthetic-refresh', idToken: null, scope: null,
      tokenType: null, providerAccountId: 'synthetic-account', providerEmail: null } });
  let requestedAt: number | undefined;
  const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
  const api = {
    getAccountEncryptionMode: async () => 'plain' as const,
    getAccountEncryptionModeUncached: async () => 'plain' as const,
    getConnectedServiceAuthGroup: async () => null,
    getConnectedServiceQuotaSnapshotPlain: async () => requestedAt === undefined ? null : ({
      content: { t: 'plain' as const, v: { v: 1, serviceId: 'openai-codex', profileId: 'backup', fetchedAt: now - 1,
        staleAfterMs: 1, planLabel: null, accountLabel: null, meters: [] } },
      metadata: { fetchedAt: now - 1, staleAfterMs: 1, status: 'ok' as const, refreshRequestedAt: requestedAt },
    }),
    getConnectedServiceCredentialPlain: async () => ({ revisionSemantics: 'revisioned' as const, credentialRevision,
      content: { t: 'plain' as const, v: record } }),
    getConnectedServiceQuotaSnapshotSealed: async () => null,
    getConnectedServiceCredentialSealed: async () => null,
    // The server permits reacquisition by the same daemon owner.
    acquireConnectedServiceRefreshLease: async () => ({ acquired: true, leaseUntil: now + 30_000 }),
  } satisfies QuotaApi;
  const diagnostics: unknown[] = [];
  const quotas = new ConnectedServiceQuotasCoordinator({ api, ...options, recordDiagnostic: (event) => diagnostics.push(event),
    credentials: { token: 'synthetic', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) } },
    quotaFetchers: [{ serviceId: 'openai-codex', fetch, consumeRecoveryCredit }], now: () => now, randomBytes,
    discoveryEnabled: false, runtimeQuotaSnapshots, fetchTimeoutMs: 100,
    machineIdProvider: () => 'synthetic-machine', ownerIdProvider: () => 'synthetic-machine:same-daemon' });
  const state: ConnectedServiceAuthGroupSwitchState = {
    serviceId: 'openai-codex', groupId: 'team', activeProfileId: 'backup', generation: 2, runtimeStateRevision: 0,
    credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb',
    policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1, strategy: 'priority', autoSwitch: true },
    members: [{ profileId: 'backup', priority: 1, enabled: true, createdAtMs: 1 }], memberStatesByProfileId: new Map(),
  };
  const switching = new ConnectedServiceAuthGroupSwitchCoordinator({
    leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs: () => now, quotaFreshnessMs: 60_000,
    loadState: async () => state, probeQuotaSnapshotsForGroup: (input) => quotas.probeGroupQuotaSnapshots({
      ...input, serviceId: ConnectedServiceIdSchema.parse(input.serviceId),
    }),
    commitSwitch: async () => { throw new Error('Unexpected selection'); },
    applyGeneration: async () => { throw new Error('Unexpected application'); },
  });
  return { api, quotas, switching, diagnostics, requestRefresh: () => { requestedAt = now; }, observe: async () => {
    const result = await switching.observeCurrentGenerationForRecovery({
      serviceId: 'openai-codex', groupId: 'team', observedProfileId: 'primary',
    });
    if (result === null) throw new Error('A replacement observation must not request failure selection');
    return result;
  }, advance: (elapsedMs: number) => { now += elapsedMs; },
  replaceRecord: (next: typeof record) => { record = next; }, readRecord: () => record,
  replaceRevision: (next: string) => { credentialRevision = next; } };
}

describe('ConnectedServiceQuotasCoordinator', () => {
  it.each([false, true])('reports actual successful quota observations separately from completed admission (snapshot=%s)', async (hasSnapshot) => {
    const fixture = createObservationProbeFixture(async () => hasSnapshot ? buildQuotaSnapshotFixture({
      serviceId: 'openai-codex', profileId: 'backup', now: 1_000_000, remainingPct: 100,
    }) : null);
    try {
      await fixture.quotas.probeGroupQuotaSnapshots({ serviceId: 'openai-codex', groupId: 'team', profileIds: ['backup'] });
      expect(fixture.diagnostics).toContainEqual(expect.objectContaining({
        phase: 'probe_group', probeOutcome: 'complete', completedTargetCount: 1, successfulTargetCount: hasSnapshot ? 1 : 0,
      }));
    } finally { fixture.quotas.dispose(); }
  });

  it('resumes real quota probes when the shared local-server failure window drains', async () => {
    let now = 1_000;
    const client = axios.create({ adapter: async (config) => {
      throw new AxiosError('unavailable', 'ERR_BAD_RESPONSE', config, undefined,
        { data: {}, headers: {}, config, status: 503, statusText: '' });
    } });
    const tracker = createLocalServerStormTracker({ nowMs: () => now, windowMs: 60_000, serverUrl: 'http://local.test', client });
    let fetches = 0;
    const fixture = createObservationProbeFixture(async () => { fetches++; return null; }, undefined, {
      quotaWorkGate: () => tracker.failureCount() >= 3 ? { status: 'deferred', reason: 'local_server_storm' } : { status: 'open' },
    });
    try {
      for (let i = 0; i < 3; i++) await client.get('http://local.test/fail').catch(() => {});
      await fixture.quotas.probeGroupQuotaSnapshots({ serviceId: 'openai-codex', groupId: 'team', profileIds: ['backup'] });
      expect(fetches).toBe(0);
      now += 60_001;
      await fixture.quotas.probeGroupQuotaSnapshots({ serviceId: 'openai-codex', groupId: 'team', profileIds: ['backup'] });
      expect(fetches).toBe(1);
    } finally { tracker.dispose(); fixture.quotas.dispose(); }
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    invalidateConnectedServiceAccountMode();
  });

  it.each(['usable_alternative', 'no_usable_alternative', 'no_usable_with_resets', 'all_deferred'] as const)(
    'keeps classified recovery retryable with eleven members and provider backoff (%s)', async (scenario) => {
      const now = 1_000_000;
      const serviceId = 'claude-subscription';
      const profileIds = ['leeroy_batiplus', 'ai3_bat', ...Array.from({ length: 9 }, (_, i) => `member-${i}`)];
      const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
      const deferred = scenario === 'all_deferred' ? profileIds : ['ai3_bat'];
      const retryDelay = (profileId: string) => 120_000 + (scenario === 'all_deferred'
        ? profileIds.length - 1 - profileIds.indexOf(profileId) : profileIds.indexOf(profileId)) * 1_000;
      const fetches: string[] = [];
      const records = profileIds.map((profileId) => buildConnectedServiceCredentialRecord({
        now, serviceId, profileId, kind: 'oauth', expiresAt: now + 60_000,
        oauth: { accessToken: `synthetic-${profileId}`, refreshToken: 'synthetic-refresh', idToken: null, scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
          tokenType: null, providerAccountId: profileId, providerEmail: null,
          raw: { claudeAiOauth: { organizationUuid: 'synthetic-org' } } },
      }));
      const quotas = new ConnectedServiceQuotasCoordinator({
        api: {
          getAccountEncryptionMode: async () => 'plain',
          getAccountEncryptionModeUncached: async () => 'plain',
          getConnectedServiceAuthGroup: async () => null,
          getConnectedServiceQuotaSnapshotPlain: async () => null,
          getConnectedServiceCredentialPlain: async ({ profileId }) => ({
            revisionSemantics: 'revisioned', credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb',
            content: { t: 'plain', v: records.find((record) => record.profileId === profileId)! },
          }),
          getConnectedServiceQuotaSnapshotSealed: async () => null,
          getConnectedServiceCredentialSealed: async () => null,
          acquireConnectedServiceRefreshLease: async () => ({ acquired: true, leaseUntil: now + 30_000 }),
        },
        credentials: { token: 'synthetic', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) } },
        quotaFetchers: [{ serviceId, fetch: async ({ record }) => {
          const profileId = record.profileId;
          fetches.push(profileId);
          if (deferred.includes(profileId)) throw new ConnectedServiceQuotaFetchError('synthetic provider backoff', {
            status: 429, retryAfterMs: retryDelay(profileId),
            quotaFetchErrorCode: 'provider_backoff',
          });
          return { ...buildQuotaSnapshotFixture({ serviceId, profileId, now,
            remainingPct: scenario === 'usable_alternative' && profileId === 'member-0' ? 80 : 0 }),
          providerOrganizationId: 'synthetic-org', activeAccountId: profileId };
        } }],
        now: () => now, randomBytes, discoveryEnabled: false, runtimeQuotaSnapshots,
        machineIdProvider: () => 'synthetic-machine', ownerIdProvider: () => 'synthetic-owner',
      });
      // Establish real provider admission state before the classified failure probes the whole pool.
      const initialProbe = await quotas.probeGroupQuotaSnapshots({ serviceId, groupId: 'claude', profileIds: deferred });
      expect(initialProbe).toMatchObject({ status: 'complete', deferredProfiles: deferred.map((profileId) => ({
        profileId, retryAtMs: now + retryDelay(profileId),
      })) });
      expect(fetches).toEqual(deferred);
      let activeProfileId = profileIds[0];
      let generation = 1;
      const loadState = async (): Promise<ConnectedServiceAuthGroupSwitchState> => ({
        serviceId, groupId: 'claude', activeProfileId, generation, runtimeStateRevision: 0,
        policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1, strategy: 'priority', autoSwitch: true,
          autoUseQuotaResetsWhenExhausted: scenario === 'no_usable_with_resets' },
        members: profileIds.map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
        memberStatesByProfileId: runtimeQuotaSnapshots.buildMemberStates({ serviceId, groupId: 'claude', capturedAtMs: now }),
      });
      const switching = new ConnectedServiceAuthGroupSwitchCoordinator({
        leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs: () => now, quotaFreshnessMs: 60_000,
        loadState,
        probeQuotaSnapshotsForGroup: (input) => quotas.probeGroupQuotaSnapshots({ ...input, serviceId }),
        commitSwitch: async ({ toProfileId }) => {
          activeProfileId = toProfileId;
          generation += 1;
          return loadState();
        },
        applyGeneration: async () => ({ mode: 'hot_apply' }),
        consumeAvailableRecoveryCreditForProfile: async () => {
          throw new Error('A deferred member prevents proving pool exhaustion for automatic quota-credit use');
        },
      });
      const result = await switching.switchAfterClassifiedFailure({ serviceId, groupId: 'claude',
        sessionId: 'interrupted', reason: 'usage_limit', observedProfileId: 'leeroy_batiplus',
        resetsAtMs: now + 7 * 24 * 60 * 60_000,
      });
      expect(fetches.filter((profileId) => deferred.includes(profileId))).toHaveLength(deferred.length);
      expect(result).toMatchObject({ status: 'switched', generation: 2,
        activeProfileId: scenario === 'usable_alternative' ? 'member-0' : 'ai3_bat',
      });
      expect(generation).toBe(2);
    },
  );

  it.each(['current_eligible', 'current_excluded', 'observed_diverged'] as const)(
    'keeps the incident pool generation when every enabled alternative is exhausted or unproven (%s)',
    async (branch) => {
      const now = 1_000_000;
      const serviceId = 'openai-codex';
      const enabled = ['codex3', 'lb_batiplus', 'leeroy', 'batiplus', 'ai3_bat', 'codex6'];
      const disabled = ['codex4', 'we-are', 'codex5', 'ai1'];
      const fixture = createSoftSwitchEligibilityFixture({
        serviceId, now, activeProfileId: 'codex3', memberProfileIds: [...enabled, ...disabled], targetProfileIds: [],
      });
      const initial = await fixture.getConnectedServiceAuthGroup!({ serviceId, groupId: 'team' });
      if (!initial) throw new Error('missing fixture group');
      let current: ConnectedServiceAuthGroupV1 = {
        ...initial,
        members: initial.members.map((member) => ({
          ...member,
          enabled: !disabled.includes(member.profileId),
          state: branch === 'current_excluded' && member.profileId === 'codex3'
            ? { credentialHealthStatus: 'needs_reauth' }
            : {},
        })),
      };
      for (const profileId of [...enabled, ...disabled]) {
        recordGroupMemberAccountUsageFixture(fixture.accountUsageStore, {
          serviceId, groupId: 'team', profileId, groupGeneration: 1,
          snapshot: buildProviderAccountUsageSnapshotFixture({
            serviceId, groupId: 'team', profileId, now: profileId === 'lb_batiplus' ? now - 600_000 : now,
            remainingPct: profileId === 'codex3' ? 10 : disabled.includes(profileId) ? 100 : 0,
          }),
        });
      }
      const commits: string[] = [];
      // Only the server transport is replaced; both coordinators and the selector are real.
      const api = {
        getConnectedServiceAuthGroup: async () => current,
        getConnectedServiceCredentialSealed: async () => null,
        getConnectedServiceQuotaSnapshotSealed: async () => null,
        updateConnectedServiceAuthGroupActiveProfile: async (input: { activeProfileId: string }) => {
          commits.push(input.activeProfileId);
          current = { ...current, activeProfileId: input.activeProfileId, generation: current.generation + 1 };
          return current;
        },
      };
      const diagnostics: unknown[] = [];
      // Recreate daemon-local interval/lease state; restart must not make unproven targets usable.
      for (let daemonStart = 0; daemonStart < 2; daemonStart += 1) {
        const switching = createQuotaDrivenConnectedServiceAuthGroupSwitchCoordinator({
          api, runtimeQuotaSnapshots: fixture.runtimeQuotaSnapshots, accountUsageStore: fixture.accountUsageStore,
          quotaFreshnessMs: 300_000, nowMs: () => now,
          resolveCurrentCredentialRevision: async () => 'csr_testcredentialrevision',
          restartSession: async () => { throw new Error('soft switch must not restart'); },
          applyConnectedServiceAuthGeneration: async () => ({ ok: true, action: 'hot_applied' }),
        });
        const quotas = new ConnectedServiceQuotasCoordinator({
          api, credentials: { token: 'synthetic', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
          quotaFetchers: [], now: () => now, randomBytes, discoveryEnabled: false,
          accountUsageStore: fixture.accountUsageStore, authGroupSwitchCoordinator: switching,
          recordDiagnostic: (event) => diagnostics.push(event),
        });
        const snapshot = buildProviderAccountUsageSnapshotFixture({ serviceId, groupId: 'team', profileId: 'codex3', now, remainingPct: 10 });
        await quotas.handleAccountUsageChanged({
          sessionId: 'incident-session', serviceId, profileId: 'codex3', groupId: 'team', groupGeneration: 1,
          recordId: snapshot.recordId, snapshot, source: 'in_band',
        });
        await switching.switchBeforeTurn({
          sessionId: 'incident-session', serviceId, groupId: 'team', reason: 'soft_threshold',
          observedProfileId: branch === 'observed_diverged' ? 'lb_batiplus' : 'codex3',
        });
      }
      expect({ activeProfileId: current.activeProfileId, generation: current.generation, commits }).toEqual({
        activeProfileId: 'codex3', generation: 1, commits: [],
      });
      expect(diagnostics).toContainEqual(expect.objectContaining({
        phase: 'soft_switch', reason: 'group_exhausted_no_eligible_target',
      }));
    },
  );

  it('shares a current-profile provider probe across concurrent real recovery observers', async () => {
    const entered = createDeferred<void>();
    const release = createDeferred<void>();
    const fetch = vi.fn(async () => { entered.resolve(); await release.promise; return null; });
    const fixture = createObservationProbeFixture(fetch);
    const first = fixture.observe();
    await entered.promise;
    fixture.advance(1); // A later observer shares the ongoing observation's capture time.
    const others = Array.from({ length: 7 }, () => fixture.observe());
    await new Promise<void>((resolve) => setImmediate(resolve));
    const concurrentFetches = fetch.mock.calls.length;
    release.resolve();
    const results = await Promise.all([first, ...others]);
    expect(concurrentFetches).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(results.every((result) => result.status === 'quota_proof_unavailable')).toBe(true);
  });

  it('does not share result-changing forced work with an ordinary recovery probe', async () => {
    const entered = createDeferred<void>(); const release = createDeferred<void>();
    const fetch = vi.fn(async ({ force }: FetchArgs) => {
      if (!force) { entered.resolve(); await release.promise; }
      return null;
    });
    const fixture = createObservationProbeFixture(fetch);
    const ordinary = fixture.observe();
    await entered.promise;
    fixture.requestRefresh();
    fixture.quotas.registerSpawnTarget({ pid: 987, connectedServicesBindingsRaw: {
      v: 1, bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'backup' } },
    } });
    const forced = fixture.quotas.tickOnce();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const inputs = fetch.mock.calls.map(([args]) => args.force === true);
    release.resolve();
    await Promise.all([ordinary, forced]);
    expect(inputs).toEqual([false, true]);
  });

  it('honors provider Retry-After when real recovery observers reprobe the current member', async () => {
    const fetch = vi.fn(async () => { throw new ConnectedServiceQuotaFetchError('synthetic rate limit', {
      status: 429, retryAfterMs: 300_000, quotaFetchErrorCode: 'provider_backoff' }); });
    const fixture = createObservationProbeFixture(fetch);
    const first = await fixture.observe();
    fixture.advance(33_000);
    const second = await fixture.observe();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect([first.status, second.status]).toEqual(['quota_proof_unavailable', 'quota_proof_unavailable']);
    expect(first).toMatchObject({ retryAtMs: 1_300_000 });
    expect(second).toMatchObject({ retryAtMs: 1_300_000 });
    expect(resolveRuntimeAuthRecoveryResultDisposition({ result: second, nowMs: 1_033_000,
      classificationResetsAtMs: 9_000_000, unknownNoEligibleMemberBackoffMs: 30_000,
    })).toEqual({ kind: 'durable_wait', reason: 'quota_proof_unavailable', nextRetryAtMs: 1_300_000 });
    fixture.advance(267_000);
    await fixture.observe();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('rechecks provider admission when polling resumes after a concurrent recovery probe publishes Retry-After', async () => {
    const leaseEntered = createDeferred<void>();
    const releaseLease = createDeferred<void>();
    const fetch = vi.fn(async () => {
      throw new ConnectedServiceQuotaFetchError('synthetic rate limit', {
        status: 429, retryAfterMs: 300_000, quotaFetchErrorCode: 'provider_backoff',
      });
    });
    const fixture = createObservationProbeFixture(fetch);
    vi.spyOn(fixture.api, 'acquireConnectedServiceRefreshLease').mockImplementationOnce(async () => {
      leaseEntered.resolve();
      await releaseLease.promise;
      return { acquired: true, leaseUntil: 1_030_000 };
    });
    fixture.quotas.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1, bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'backup' } },
      },
    });
    const polling = fixture.quotas.tickOnce();
    await leaseEntered.promise;
    try {
      expect(await fixture.observe()).toMatchObject({ status: 'quota_proof_unavailable', retryAtMs: 1_300_000 });
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      releaseLease.resolve();
      await polling;
    }
    expect(fetch).toHaveBeenCalledTimes(1);
    fixture.advance(300_000);
    await fixture.quotas.tickOnce();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('keeps an observer probe alive when another waiter reaches its deadline', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1_000_000);
    const entered = createDeferred<void>(); const release = createDeferred<void>();
    let providerSignal: AbortSignal | undefined;
    const fetch = vi.fn(async ({ signal }: FetchArgs) => {
      providerSignal = signal; entered.resolve(); await release.promise; return null;
    });
    const fixture = createObservationProbeFixture(fetch);
    const short = fixture.quotas.probeGroupQuotaSnapshots({ serviceId: 'openai-codex', groupId: 'team',
      profileIds: ['backup'], deadlineAtMs: Date.now() + 50 });
    await entered.promise;
    const observer = fixture.observe();
    await vi.advanceTimersByTimeAsync(50);
    expect(await short).toMatchObject({ status: 'incomplete', reason: 'deadline_exceeded' });
    expect(providerSignal?.aborted).toBe(false);
    release.resolve();
    expect(await observer).toMatchObject({ status: 'quota_proof_unavailable' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('releases shared probe work at the existing fetch timeout even if the provider ignores abort', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1_000_000);
    const fetch = vi.fn(() => new Promise<null>(() => {}));
    const fixture = createObservationProbeFixture(fetch);
    const pending = Promise.all([fixture.observe(), fixture.observe()]);
    await vi.advanceTimersByTimeAsync(100);
    expect(await Promise.race([pending, Promise.resolve('still_pending')])).toEqual([
      expect.objectContaining({ status: 'quota_proof_unavailable' }), expect.objectContaining({ status: 'quota_proof_unavailable' }),
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
    const next = fixture.observe();
    await vi.advanceTimersByTimeAsync(100);
    expect(await next).toMatchObject({ status: 'quota_proof_unavailable' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('lets a fresh observer replace a probe whose last waiter cancelled', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1_000_000);
    let fetchCount = 0;
    const releaseFresh = createDeferred<void>();
    const fixture = createObservationProbeFixture(async () => {
      fetchCount += 1;
      if (fetchCount === 1) return await new Promise<null>(() => {});
      await releaseFresh.promise;
      return null;
    });
    const short = fixture.quotas.probeGroupQuotaSnapshots({ serviceId: 'openai-codex', groupId: 'team',
      profileIds: ['backup'], deadlineAtMs: Date.now() + 50 });
    await vi.advanceTimersByTimeAsync(50);
    const fresh = fixture.observe();
    await vi.advanceTimersByTimeAsync(0);
    const fetchesBeforeOldTimeout = fetchCount;
    await vi.advanceTimersByTimeAsync(50);
    await short;
    const third = fixture.observe();
    await vi.advanceTimersByTimeAsync(0);
    releaseFresh.resolve();
    await Promise.all([fresh, third]);
    expect(fetchesBeforeOldTimeout).toBe(2);
    expect(fetchCount).toBe(2);
  });

  it.each(['account identity', 'credential revision'] as const)('does not share probes across changed %s', async (change) => {
    const entered = createDeferred<void>(); const release = createDeferred<void>();
    const fetch = vi.fn(async () => { entered.resolve(); await release.promise; return null; });
    const fixture = createObservationProbeFixture(fetch);
    const first = fixture.observe(); await entered.promise;
    const record = fixture.readRecord();
    if (record.kind !== 'oauth') throw new Error('Expected OAuth fixture');
    if (change === 'account identity') {
      fixture.replaceRecord({ ...record, oauth: { ...record.oauth, providerAccountId: 'different-account' } });
    } else {
      fixture.replaceRevision('csr_cccccccccccccccccccccc');
    }
    const second = fixture.observe();
    await new Promise<void>((resolve) => setImmediate(resolve));
    release.resolve();
    await Promise.all([first, second]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each(['pending observation', 'provider backoff'] as const)('fetches new quota after a reset despite %s', async (prior) => {
    const entered = createDeferred<void>(); const release = createDeferred<void>();
    const fetch = vi.fn(async () => {
      if (fetch.mock.calls.length === 1) {
        entered.resolve();
        if (prior === 'provider backoff') {
          throw new ConnectedServiceQuotaFetchError('synthetic rate limit', {
            status: 429, retryAfterMs: 300_000, quotaFetchErrorCode: 'provider_backoff',
          });
        }
        await release.promise;
      }
      return null;
    });
    const fixture = createObservationProbeFixture(fetch, async () => 'consumed');
    const observer = fixture.observe(); await entered.promise;
    if (prior === 'provider backoff') await observer;
    const reset = await fixture.quotas.consumeRecoveryCreditForProfile({
      serviceId: 'openai-codex', profileId: 'backup', idempotencyKey: 'synthetic-reset',
    });
    release.resolve(); await observer;
    expect(reset).toMatchObject({ ok: true, receipt: { status: 'consumed' } });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('applies a Claude soft-threshold switch through the shared generation owner during a live turn', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-claude-mid-turn-quota-'));
    const now = 1_000_000;
    const serviceId = 'claude-subscription';
    const fixture = createSoftSwitchEligibilityFixture({ serviceId, now });
    const usageSnapshot = (profileId: string, remainingPct: number) => buildProviderAccountUsageSnapshotFromConnectedServiceQuotaObservation({
      snapshot: { ...buildQuotaSnapshotFixture({ serviceId, profileId, now, remainingPct }),
        providerId: 'claude', activeAccountId: `acct-${profileId}`, providerOrganizationId: 'org-test', confidence: 'exact' },
      sourceProviderAccountId: `acct-${profileId}`, observedAtMs: now,
    });
    const activeSnapshot = usageSnapshot('active', 5);
    for (const [profileId, snapshot] of [['active', activeSnapshot], ['backup', usageSnapshot('backup', 90)]] as const) {
      recordGroupMemberAccountUsageFixture(fixture.accountUsageStore, {
        serviceId, groupId: 'team', profileId, groupGeneration: 1, snapshot,
      });
    }
    fixture.runtimeQuotaSnapshots.recordSnapshot({ serviceId, groupId: 'team', profileId: 'active',
      snapshot: buildQuotaSnapshotFixture({ serviceId, profileId: 'active', now, remainingPct: 5 }) });
    const initial = await fixture.getConnectedServiceAuthGroup!({ serviceId, groupId: 'team' });
    if (!initial) throw new Error('missing fixture group');
    let currentGroup = initial;
    // Server transport boundary; selection, switching, materialization and proof stay real.
    const api = {
      getConnectedServiceAuthGroup: async () => currentGroup,
      getAccountEncryptionMode: async () => 'plain' as const,
      getConnectedServiceCredentialPlain: async () => ({ content: { t: 'plain' as const, v: record },
        revisionSemantics: 'revisioned' as const, credentialRevision }),
      getConnectedServiceCredentialSealed: async () => null,
      updateConnectedServiceAuthGroupActiveProfile: async (input: { activeProfileId: string; expectedGeneration: number }) => {
        currentGroup = { ...currentGroup, activeProfileId: input.activeProfileId, generation: input.expectedGeneration + 1 };
        return currentGroup;
      },
    };
    const descriptor = await claudeAgent.getConnectedServiceCredentialLifecycleDescriptor();
    const queue = createConnectedServiceSwitchDeferralQueue({ timeoutMs: 60_000, disableDeferral: false });
    queue.recordTurnLifecycleEvent({ sessionId: 'claude-live', event: 'task_started' });
    const record = buildConnectedServiceCredentialRecord({ now, serviceId, profileId: 'backup', kind: 'token',
      token: { token: 'sk-ant-oat01-synthetic-mid-turn', providerAccountId: null, providerEmail: null } });
    const credentialRevision = 'csr_7123456789ABCDEFGHJKMNPQRS' as const;
    const credentials = { token: 'synthetic', encryption: { type: 'legacy', secret: new Uint8Array(32) } } satisfies Credentials;
    // The narrowed transport fixture supplies only the endpoints this real validator reads.
    const validateCurrent = createConnectedServiceGroupMutationCurrentnessValidator({ api: api as unknown as ApiClient, credentials });
    const proofs: unknown[] = [];
    const switchCoordinator = createQuotaDrivenConnectedServiceAuthGroupSwitchCoordinator({
      api, runtimeQuotaSnapshots: fixture.runtimeQuotaSnapshots, quotaFreshnessMs: 300_000, nowMs: () => now,
      resolveCurrentCredentialRevision: async () => credentialRevision,
      restartSession: async () => { throw new Error('mid-turn soft switch must hot apply'); },
      applyConnectedServiceAuthGeneration: async (input) => {
        const proof = await descriptor.applySharedGenerationApplication!({
          activeServerDir: root, serviceId, groupId: input.groupId, profileId: input.activeProfileId!,
          generation: input.generation, credentialRevision, record,
          validateCurrentBeforeMutation: async () => await validateCurrent({ serviceId, groupId: input.groupId,
            profileId: input.activeProfileId!, generation: input.generation, credentialRevision }),
        });
        proofs.push(proof);
        return { ok: proof.status === 'verified', action: 'hot_applied' };
      },
    });
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api: { ...api, getConnectedServiceQuotaSnapshotSealed: async () => null, getConnectedServiceCredentialSealed: async () => null },
      credentials,
      quotaFetchers: [], now: () => now, randomBytes, discoveryEnabled: false, groupSwitchCheckMinIntervalMs: 0,
      accountUsageStore: fixture.accountUsageStore, authGroupSwitchCoordinator: switchCoordinator,
      softSwitchPolicyGuard: () => evaluatePredictiveSoftSwitchPolicy({
        context: 'live_session', reason: 'soft_threshold', predictiveSoftSwitchMode: descriptor.predictiveSoftSwitch.mode,
        turnState: queue.getTurnLifecycleState('claude-live'), runtimeAuthApply: descriptor.runtimeAuthApply,
      }),
    });
    try {
      await coordinator.handleAccountUsageChanged({ sessionId: 'claude-live', serviceId, profileId: 'active',
        groupId: 'team', groupGeneration: 1, recordId: activeSnapshot.recordId, snapshot: activeSnapshot, source: 'in_band' });
      expect(proofs).toContainEqual(expect.objectContaining({ status: 'verified', source: 'claude_shared_group_home_provenance' }));
      expect(queue.isTurnInFlight('claude-live')).toBe(true);
      const configDir = resolveClaudeConnectedServiceStableConfigDir({ activeServerDir: root, serviceId, fallbackProfileId: 'backup',
        selection: { kind: 'group', serviceId, groupId: 'team', activeProfileId: 'backup', fallbackProfileId: 'backup',
          generation: 2, credentialRevision, record, policy: null } });
      expect(JSON.parse(await readFile(join(configDir!, '.credentials.json'), 'utf8'))).toMatchObject({
        claudeAiOauth: { accessToken: 'sk-ant-oat01-synthetic-mid-turn' },
      });
    } finally {
      queue.cancelAll('daemon_shutdown');
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    ['plain', undefined, true, false],
    ['e2ee', undefined, true, false],
    ['plain', 'org-other', false, false],
    ['plain', 'org-work', false, false],
    ['plain', 'org-work', false, true],
  ] as const)('refreshes legacy Claude quota and validates current credential scope (%s, %s, fetch=%s, credentialUnavailable=%s)', async (mode, organizationId, expectedFetch, credentialUnavailable) => {
    const now = 1_000_000;
    const secret = new Uint8Array(32).fill(9);
    const credentials = { token: 'happy-token', encryption: { type: 'legacy', secret } } satisfies Credentials;
    const snapshot = {
      ...buildQuotaSnapshotFixture({ serviceId: 'claude-subscription', profileId: 'work', now, remainingPct: 90 }),
      activeAccountId: 'acct-user',
      ...(organizationId ? { providerOrganizationId: organizationId } : {}),
    };
    const record = buildConnectedServiceCredentialRecord({
      now, serviceId: 'claude-subscription', profileId: 'work', kind: 'oauth', expiresAt: now + 60_000,
      oauth: { accessToken: 'access', refreshToken: 'refresh', idToken: null, scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: null, providerAccountId: 'acct-user', providerEmail: null,
        raw: { claudeAiOauth: { organizationUuid: 'org-work' } } },
    });
    const metadata = { fetchedAt: now, staleAfterMs: snapshot.staleAfterMs, status: 'ok' as const };
    const api = {
      getAccountEncryptionMode: async () => mode,
      listConnectedServiceProfiles: async () => ({ serviceId: 'claude-subscription', profiles: [{ profileId: 'work', status: 'connected' }] }),
      getConnectedServiceQuotaSnapshotPlain: async () => ({ content: { t: 'plain', v: snapshot }, metadata }),
      getConnectedServiceQuotaSnapshotSealed: async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealLegacyConnectedServiceQuotaSnapshotFixtureCiphertext({
          material: { type: 'legacy', secret }, payload: snapshot,
          randomBytes: (length) => randomBytes(length),
        }) }, metadata,
      }),
      getConnectedServiceCredentialPlain: async () => {
        if (credentialUnavailable) throw new Error('credential transport unavailable');
        return { content: { t: 'plain', v: record } };
      },
      getConnectedServiceCredentialSealed: async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealAccountScopedBlobCiphertext({
          kind: 'connected_service_credential', material: { type: 'legacy', secret }, payload: record,
          randomBytes: (length) => randomBytes(length),
        }) },
      }),
    } as unknown as QuotaApi;
    const fetchQuota = vi.fn(async () => { throw new ConnectedServiceQuotaFetchError('offline', { quotaFetchErrorCode: 'network' }); });
    const accountUsageStore = createProviderAccountUsageStore();
    const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
    const source = { serviceId: 'claude-subscription', profileId: 'work', bindingKind: 'profile' } as const;
    const groupSource = { ...source, bindingKind: 'group_member', groupId: 'team', groupGeneration: 1 } as const;
    const otherSource = { ...source, profileId: 'other' };
    const oldRecordKey = {
      providerId: 'claude', accountSubjectId: 'acct-user', subjectKind: 'account',
      quotaScope: 'organization', quotaScopeId: 'org-other',
    } as const;
    const oldUsage = ProviderAccountUsageSnapshotV1Schema.parse({
      v: 1, recordKey: oldRecordKey, recordId: buildProviderAccountUsageRecordId(oldRecordKey), providerId: 'claude',
      accountSubject: { kind: 'providerSubject', id: 'acct-user' }, observedAtMs: now, fetchedAtMs: now,
      staleAfterMs: snapshot.staleAfterMs, source: 'providerHttp', confidence: 'confirmed', meters: snapshot.meters,
    });
    const currentRecordKey = { ...oldRecordKey, quotaScopeId: 'org-work' };
    const currentUsage = { ...oldUsage, recordKey: currentRecordKey, recordId: buildProviderAccountUsageRecordId(currentRecordKey) };
    const currentGroupSource = { ...groupSource, groupId: 'current-team' };
    if (organizationId === 'org-other') {
      accountUsageStore.recordSnapshot(oldUsage, { sources: [groupSource, otherSource] });
      accountUsageStore.recordSnapshot(currentUsage, { sources: [source, currentGroupSource] });
      runtimeQuotaSnapshots.recordSnapshot({ serviceId: source.serviceId, profileId: 'work', groupId: 'team', snapshot });
      runtimeQuotaSnapshots.recordSnapshot({ serviceId: source.serviceId, profileId: 'work', groupId: 'current-team',
        snapshot: { ...snapshot, providerOrganizationId: 'org-work' } });
    } else if (credentialUnavailable) {
      accountUsageStore.recordSnapshot(currentUsage, { sources: [source, groupSource, otherSource] });
      runtimeQuotaSnapshots.recordSnapshot({ serviceId: source.serviceId, profileId: 'work', groupId: 'team',
        snapshot: { ...snapshot, fetchedAt: now - 30_000,
          meters: [{ ...snapshot.meters[0]!, utilizationPct: 5, remainingPct: 95 }] } });
      runtimeQuotaSnapshots.recordSnapshot({ serviceId: source.serviceId, profileId: 'work', groupId: 'team', snapshot });
      expect(runtimeQuotaSnapshots.getRecentBurn({ serviceId: source.serviceId, profileId: 'work', groupId: 'team' })).not.toBeNull();
    }
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api, credentials, accountUsageStore, runtimeQuotaSnapshots, quotaFetchers: [{ serviceId: 'claude-subscription', fetch: fetchQuota }],
      now: () => now, randomBytes: (length) => randomBytes(length), discoveryEnabled: true,
    });

    await coordinator.tickOnce();

    expect(fetchQuota).toHaveBeenCalledTimes(expectedFetch ? 1 : 0);
    expect(accountUsageStore.listSnapshots()).toEqual(organizationId === 'org-other'
      ? expect.arrayContaining([oldUsage, currentUsage]) : credentialUnavailable ? [currentUsage] : []);
    if (organizationId === 'org-other') {
      expect(accountUsageStore.resolveBySource(source)).toEqual(currentUsage);
      expect(accountUsageStore.resolveBySource(groupSource)).toBeNull();
      expect(accountUsageStore.resolveBySource(otherSource)).toEqual(oldUsage);
      expect(accountUsageStore.resolveBySource(currentGroupSource)).toEqual(currentUsage);
      expect(runtimeQuotaSnapshots.getSnapshot({ serviceId: source.serviceId, groupId: 'team', profileId: 'work' }))
        .toMatchObject({ providerOrganizationId: 'org-work' });
    } else if (credentialUnavailable) {
      expect(accountUsageStore.resolveBySource(source)).toEqual(currentUsage);
      expect(accountUsageStore.resolveBySource(groupSource)).toEqual(currentUsage);
      expect(runtimeQuotaSnapshots.getSnapshot({ serviceId: source.serviceId, groupId: 'team', profileId: 'work' })).toEqual(snapshot);
      expect(runtimeQuotaSnapshots.getRecentBurn({ serviceId: source.serviceId, profileId: 'work', groupId: 'team' })).not.toBeNull();
    } else if (organizationId === 'org-work') {
      // Current-credential persisted usage is hydrated into the selector's last-known projection
      // while a deferred provider read waits for the existing backoff budget.
      expect(runtimeQuotaSnapshots.getSnapshot({ serviceId: source.serviceId, groupId: 'team', profileId: 'work' }))
        .toMatchObject({ providerOrganizationId: 'org-work' });
    } else {
      expect(runtimeQuotaSnapshots.getSnapshot({ serviceId: source.serviceId, groupId: 'team', profileId: 'work' })).toBeNull();
    }
  });

  it('reuses verified current-token local usage with unknown organization and refreshes after token replacement', async () => {
    let now = 1_000_000;
    let currentAccessToken = 'access-a';
    let credentialUnavailable = false;
    // The default file logger is the diagnostic output boundary for failed credential reads.
    const diagnosticSink = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const credentials = { token: 'happy-token', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) } } satisfies Credentials;
    const buildRecord = () => buildConnectedServiceCredentialRecord({
      now, serviceId: 'claude-subscription', profileId: 'work', kind: 'oauth', expiresAt: now + 3_600_000,
      oauth: { accessToken: currentAccessToken, refreshToken: 'refresh', idToken: null, scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: null, providerAccountId: 'acct-user', providerEmail: 'user@example.com', raw: {} },
    });
    const api = {
      getAccountEncryptionMode: async () => 'plain',
      getConnectedServiceQuotaSnapshotPlain: async () => null,
      getConnectedServiceQuotaSnapshotSealed: async () => null,
      getConnectedServiceCredentialPlain: async () => {
        if (credentialUnavailable) throw new Error('Credential read unavailable');
        return { content: { t: 'plain', v: buildRecord() } };
      },
      registerProviderAccountUsageSnapshotPlain: async () => {},
    } as unknown as QuotaApi;
    const providerRequests: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      providerRequests.push(String(url));
      return new Response(JSON.stringify({ five_hour: { utilization: 20, resets_at: new Date(now + 300_000).toISOString() } }), { status: 200 });
    }));
    const accountUsageStore = createProviderAccountUsageStore();
    const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
    const coordinator = new ConnectedServiceQuotasCoordinator({ api, credentials, accountUsageStore, runtimeQuotaSnapshots,
      quotaFetchers: [createClaudeSubscriptionQuotaFetcher({ staleAfterMs: 60_000 })], now: () => now, randomBytes,
    });
    coordinator.registerSpawnTarget({ pid: 123, connectedServicesBindingsRaw: {
      v: 1, bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'work' } },
    } });
    await coordinator.tickOnce();
    expect(runtimeQuotaSnapshots.getSnapshotEntry({ serviceId: 'claude-subscription', profileId: 'work' })?.verifiedCredentialFingerprint)
      .toBe(computeConnectedServiceAccessTokenFingerprint('access-a'));
    expect(providerRequests.filter((url) => new URL(url).pathname === '/api/oauth/usage')).toHaveLength(1);
    expect(accountUsageStore.resolveBySource({ serviceId: 'claude-subscription', profileId: 'work', bindingKind: 'profile' })).toBeNull();
    now += 120_000;
    await coordinator.tickOnce();
    expect(providerRequests.filter((url) => new URL(url).pathname === '/api/oauth/usage')).toHaveLength(1);
    const acceptedEntry = runtimeQuotaSnapshots.getSnapshotEntry({ serviceId: 'claude-subscription', profileId: 'work' });
    credentialUnavailable = true;
    now += 1;
    await coordinator.tickOnce();
    expect(runtimeQuotaSnapshots.getSnapshotEntry({ serviceId: 'claude-subscription', profileId: 'work' })).toEqual(acceptedEntry);
    expect(diagnosticSink.mock.calls.some(([, details]) => typeof details === 'object' && details !== null
      && 'code' in details && details.code === 'quota_credential_lookup_unavailable'
      && 'serviceId' in details && details.serviceId === 'claude-subscription'
      && 'profileId' in details && details.profileId === 'work')).toBe(true);
    credentialUnavailable = false;
    now += 1;
    await coordinator.tickOnce();
    expect(providerRequests.filter((url) => new URL(url).pathname === '/api/oauth/usage')).toHaveLength(1);
    currentAccessToken = 'access-c';
    now += 1;
    await coordinator.tickOnce();
    expect(providerRequests.filter((url) => new URL(url).pathname === '/api/oauth/usage')).toHaveLength(2);
  });

  it('uses the qualified local observation budget when the released plaintext relay projection omits organization', async () => {
    let now = 1_000_000;
    let organizationId = 'org-a';
    const credentials = {
      token: 'happy-token', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    // Server v0.2.16 (22ac8263cfdbcdb845441b9044ff18199cf7652e),
    // providerAccountUsage/projections.ts: the released quota view omits organization scope.
    const releasedQuotaView = {
      content: { t: 'plain', v: {
        v: 1, serviceId: 'claude-subscription', profileId: 'work', fetchedAt: now, staleAfterMs: 60_000,
        planLabel: 'Pro', accountLabel: 'user@example.com', providerId: 'claude', activeAccountId: 'acct-user',
        fetchedAtMs: now, staleAtMs: now + 60_000, source: 'provider_api', confidence: 'exact', meters: [],
      } },
      metadata: { fetchedAt: now, staleAfterMs: 60_000, status: 'ok', refreshRequestedAt: 0 },
    };
    const api = {
      getAccountEncryptionMode: async () => 'plain',
      getConnectedServiceQuotaSnapshotPlain: async () => releasedQuotaView,
      getConnectedServiceQuotaSnapshotSealed: async () => null,
      getConnectedServiceCredentialPlain: async () => ({ content: { t: 'plain', v: buildConnectedServiceCredentialRecord({
        now, serviceId: 'claude-subscription', profileId: 'work', kind: 'oauth', expiresAt: now + 3_600_000,
        oauth: { accessToken: `access-${organizationId}`, refreshToken: 'refresh', idToken: null,
          scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE, tokenType: null, providerAccountId: 'acct-user', providerEmail: 'user@example.com',
          raw: { claudeAiOauth: { organizationUuid: organizationId } } },
      }) } }),
      registerProviderAccountUsageSnapshotPlain: async () => {},
    } as unknown as QuotaApi;
    const providerRequests: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      providerRequests.push(String(url));
      return new Response(JSON.stringify({ five_hour: { utilization: 20, resets_at: new Date(now + 300_000).toISOString() } }), { status: 200 });
    }));
    const accountUsageStore = createProviderAccountUsageStore();
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api, credentials, accountUsageStore, quotaFetchers: [createClaudeSubscriptionQuotaFetcher({ staleAfterMs: 60_000 })],
      now: () => now, randomBytes,
    });
    coordinator.registerSpawnTarget({ pid: 123, connectedServicesBindingsRaw: {
      v: 1, bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'work' } },
    } });
    await coordinator.tickOnce();
    const source = { serviceId: 'claude-subscription', profileId: 'work', bindingKind: 'profile' } as const;
    expect(accountUsageStore.resolveBySource(source)?.recordKey).toMatchObject({ quotaScope: 'organization', quotaScopeId: 'org-a' });
    expect(providerRequests.filter((url) => new URL(url).pathname === '/api/oauth/usage')).toHaveLength(1);

    const requestsAfterFirstObservation = providerRequests.length;
    now += 120_000;
    await coordinator.tickOnce();
    expect(providerRequests.filter((url) => new URL(url).pathname === '/api/oauth/usage')).toHaveLength(1);

    expect(providerRequests).toHaveLength(requestsAfterFirstObservation);

    organizationId = 'org-b';
    now += 1;
    await coordinator.tickOnce();
    expect(providerRequests.filter((url) => new URL(url).pathname === '/api/oauth/usage')).toHaveLength(2);
    expect(providerRequests.some((url) => url.endsWith('/api/oauth/profile'))).toBe(false);
    expect(accountUsageStore.resolveBySource(source)?.recordKey).toMatchObject({ quotaScope: 'organization', quotaScopeId: 'org-b' });

    now += 1;
    releasedQuotaView.metadata.refreshRequestedAt = now;
    await coordinator.tickOnce();
    expect(providerRequests.filter((url) => new URL(url).pathname === '/api/oauth/usage')).toHaveLength(3);
  });

  it('skips quota bridge fetches for known reconnect-required profiles', async () => {
    let now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;

    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'openai-codex' as const,
        profiles: [{ profileId: 'work', status: 'needs_reauth' as const }],
      })),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => {
        throw new Error('Reconnect-required profile should not read credentials for quota fetch');
      }),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async (): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'work',
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: null,
        accountLabel: null,
        meters: [],
      })),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
    });

    await coordinator.tickOnce();

    expect(api.listConnectedServiceProfiles).toHaveBeenCalledWith({ serviceId: 'openai-codex' });
    expect(api.getConnectedServiceCredentialPlain).not.toHaveBeenCalled();
    expect(fetcher.fetch).not.toHaveBeenCalled();
  });

  it('fetches and uploads plaintext provider-account usage snapshots for plaintext accounts', async () => {
    let now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: null,
    } satisfies Credentials;

    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'user@example.com',
        meters: [],
      })),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
    });

    await coordinator.tickOnce();

    expect((api as any).getAccountEncryptionMode).toHaveBeenCalled();
    expect((api as any).getConnectedServiceCredentialPlain).toHaveBeenCalledWith({ serviceId: 'openai-codex', profileId: 'work' });
    expect((api as any).registerProviderAccountUsageSnapshotPlain).toHaveBeenCalledTimes(1);
  });

  it('refreshes a persisted quota snapshot whose capture time is in the future', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const poisoned = buildQuotaSnapshotFixture({
      serviceId: 'openai-codex',
      profileId: 'work',
      now: now + 600_000,
      remainingPct: 0,
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => ({
        content: { t: 'plain' as const, v: poisoned },
        metadata: {
          fetchedAt: poisoned.fetchedAt,
          staleAfterMs: poisoned.staleAfterMs,
          status: 'ok' as const,
        },
      })),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async () => buildQuotaSnapshotFixture({
        serviceId: 'openai-codex',
        profileId: 'work',
        now,
        remainingPct: 80,
      })),
    };
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
    });

    await coordinator.tickOnce();

    expect(fetcher.fetch).toHaveBeenCalledTimes(1);
  });

  it('consumes recovery credits through the quota fetcher and persists a refreshed plaintext snapshot', async () => {
    let now = 1_000_000;
    const accountUsageStore = createProviderAccountUsageStore();
    const accountUsagePersistence = {
      recordInBandSnapshot: vi.fn(async () => ({ status: 'enqueued' as const, enqueue: 'accepted' as const })),
    };

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      consumeRecoveryCredit: vi.fn(async () => 'consumed' as const),
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'user@example.com',
        recoveryCredits: {
          kind: 'usage_limit_resets',
          availableCount: 0,
          totalCount: 1,
          source: 'provider_api',
          confidence: 'exact',
          credits: [],
        },
        meters: [],
      })),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      accountUsageStore,
      accountUsagePersistence,
    });

    const result = await coordinator.consumeRecoveryCreditForProfile({
      serviceId: 'openai-codex',
      profileId: 'work',
      idempotencyKey: 'reset-req-1',
      providerCreditId: 'credit-1',
    });

    expect(result).toEqual(expect.objectContaining({
      ok: true,
      receipt: {
        idempotencyKey: 'reset-req-1',
        providerCreditId: 'credit-1',
        status: 'consumed',
      },
    }));
    expect(fetcher.consumeRecoveryCredit).toHaveBeenCalledWith(expect.objectContaining({
      record: expect.objectContaining({
        serviceId: 'openai-codex',
        profileId: 'work',
        oauth: expect.objectContaining({ accessToken: 'access' }),
      }),
      now,
      idempotencyKey: 'reset-req-1',
      providerCreditId: 'credit-1',
    }));
    const consumeRecoveryCredit = fetcher.consumeRecoveryCredit;
    expect(consumeRecoveryCredit).toBeTypeOf('function');
    if (!consumeRecoveryCredit) {
      throw new Error('expected recovery credit consumer to exist');
    }
    const [consumeRecoveryCreditCall] = vi.mocked(consumeRecoveryCredit).mock.calls;
    expect(consumeRecoveryCreditCall).toBeDefined();
    if (!consumeRecoveryCreditCall) {
      throw new Error('expected recovery credit consumer to be called');
    }
    const consumeRecoveryCreditInput = consumeRecoveryCreditCall[0];
    expect(consumeRecoveryCreditInput).toBeDefined();
    if (!consumeRecoveryCreditInput) {
      throw new Error('expected recovery credit consumer input to exist');
    }
    const consumedRecord = consumeRecoveryCreditInput.record;
    expect(consumedRecord?.kind).toBe('oauth');
    if (consumedRecord?.kind === 'oauth') {
      expect(consumedRecord.oauth).not.toHaveProperty('refreshToken');
    }
    expect(fetcher.fetch).toHaveBeenCalledTimes(1);
    expect(accountUsagePersistence.recordInBandSnapshot).toHaveBeenCalledWith(expect.objectContaining({
      recoveryCredits: expect.objectContaining({ availableCount: 0 }),
    }), {
      sources: [
        {
          serviceId: 'openai-codex',
          profileId: 'work',
          bindingKind: 'profile',
        },
      ],
    });
  });

  it.each([
    ['consumed', 'consumed', 'normal'],
    ['consumed', 'consumed', 'refresh_failure'],
    ['consumed', 'consumed', 'notification_pending'],
    ['consumed', 'consumed', 'notification_throws'],
    ['already_consumed', 'already_consumed', 'normal'],
    ['not_available', 'not_available', 'normal'],
    ['nothing_to_reset', 'nothing_to_reset', 'normal'],
  ] as const)('preserves the %s provider-neutral recovery-credit outcome in the RPC receipt (%s, %s)', async (providerOutcome, expectedStatus, mode) => {
    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access', refreshToken: 'refresh', idToken: null, scope: null,
        tokenType: null, providerAccountId: 'acct', providerEmail: null,
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      consumeRecoveryCredit: vi.fn(async () => providerOutcome),
      fetch: vi.fn(async () => {
        if (mode === 'refresh_failure') throw new Error('quota refresh failed');
        return null;
      }),
    };
    const sendToAllDevicesAsync = vi.fn(async (_title: string, _body: string, _data: Record<string, unknown>) => {
      if (mode === 'notification_pending') await new Promise<void>(() => {});
      if (mode === 'notification_throws') throw new Error('push unavailable');
    });
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials: { token: 'happy-token', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) } },
      quotaFetchers: [fetcher],
      onAutomaticQuotaResetConsumed: async (event) => {
        await dispatchConnectedServiceAutomaticQuotaResetNotificationAsync({
          settings: accountSettingsParse({ notificationChannelsV1: [{ v: 1, id: 'expo', kind: 'expo_push', enabled: true,
            topics: { ready: false, permissionRequest: false, userActionRequest: false, connectedServiceQuotaRecovered: true },
            readyIncludeMessageText: false }] }),
          expoPushSender: { sendToAllDevicesAsync }, event, dedupeWindowMs: 0,
        });
      },
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
    });

    await expect(coordinator.consumeRecoveryCreditForProfile({
      serviceId: 'openai-codex', profileId: 'work', idempotencyKey: `req-${providerOutcome}`,
      automaticResetContext: { groupId: 'team' },
    })).resolves.toEqual(expect.objectContaining({
      ok: mode !== 'refresh_failure',
      receipt: { idempotencyKey: `req-${providerOutcome}`, status: expectedStatus },
    }));
    await coordinator.consumeRecoveryCreditForProfile({
      serviceId: 'openai-codex', profileId: 'work', idempotencyKey: `req-${providerOutcome}`,
      automaticResetContext: { groupId: 'team', sessionId: 'another-session' },
    });
    expect(sendToAllDevicesAsync).toHaveBeenCalledTimes(providerOutcome === 'consumed' ? 1 : 0);
    if (providerOutcome === 'consumed') {
      expect(sendToAllDevicesAsync.mock.calls[0]).toEqual([
        expect.stringContaining('reset credit used'),
        expect.stringContaining('work in pool team'),
        expect.objectContaining({ recoveryReason: 'automatic_quota_reset', profileId: 'work', groupId: 'team' }),
      ]);
      expect(sendToAllDevicesAsync.mock.calls[0]?.[2].sessionId).toBeUndefined();
    }
  });

  it.each(['concrete', 'aggregate', 'unavailable', 'missing'] as const)('selects canonical %s recovery inventory and shares manual reset receipts', async (inventory) => {
    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now, serviceId: 'openai-codex', profileId: 'work', kind: 'oauth', expiresAt: now + 60_000,
      oauth: { accessToken: 'access', refreshToken: 'refresh', idToken: null, scope: null,
        tokenType: null, providerAccountId: 'acct', providerEmail: null },
    });
    const snapshot: ConnectedServiceQuotaSnapshotV1 = {
      v: 1, serviceId: 'openai-codex', profileId: 'work', fetchedAt: now, staleAfterMs: 300_000,
      planLabel: null, accountLabel: null, meters: [],
      recoveryCredits: {
        kind: 'usage_limit_resets', availableCount: inventory === 'unavailable' ? 0 : 2,
        credits: inventory === 'concrete' ? [
          { kind: 'usage_limit_reset', status: 'available', providerCreditId: 'later', expiresAtMs: now + 100 },
          { kind: 'usage_limit_reset', status: 'available', providerCreditId: 'expired', expiresAtMs: now - 1 },
          { kind: 'usage_limit_reset', status: 'unknown', providerCreditId: 'unknown', expiresAtMs: now + 1 },
          { kind: 'usage_limit_reset', status: 'available', providerCreditId: 'earlier', expiresAtMs: now + 50 },
        ] : [],
      },
    };
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => inventory === 'missing' ? null : ({ content: { t: 'plain' as const, v: snapshot } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const consumeRecoveryCredit = vi.fn(async () => 'consumed' as const);
    const sendToAllDevicesAsync = vi.fn(async () => {});
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials: { token: 'happy-token', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) } },
      quotaFetchers: [{ serviceId: 'openai-codex', consumeRecoveryCredit, fetch: vi.fn(async () => null) }],
      onAutomaticQuotaResetConsumed: async (event) => dispatchConnectedServiceAutomaticQuotaResetNotificationAsync({
        settings: accountSettingsParse({ notificationChannelsV1: [{ v: 1, id: 'expo', kind: 'expo_push', enabled: true,
          topics: { ready: false, permissionRequest: false, userActionRequest: false, connectedServiceQuotaRecovered: true },
          readyIncludeMessageText: false }] }),
        expoPushSender: { sendToAllDevicesAsync }, event, dedupeWindowMs: 0,
      }),
      now: () => now,
      randomBytes,
    });
    const result = await coordinator.consumeAvailableRecoveryCreditForProfile({ serviceId: 'openai-codex', profileId: 'work',
      automaticResetContext: { groupId: 'main', sessionId: 'origin-session' } });
    if (inventory === 'unavailable' || inventory === 'missing') {
      expect(result).toMatchObject({ ok: false, errorCode: 'connected_service_quota_recovery_credit_not_available' });
      expect(consumeRecoveryCredit).not.toHaveBeenCalled();
      expect(sendToAllDevicesAsync).not.toHaveBeenCalled();
      return;
    }
    const idempotencyKey = buildRecoveryCreditConsumeIdempotencyKey({
      serviceId: 'openai-codex', profileId: 'work', sourceSnapshotFetchedAtMs: now,
      ...(inventory === 'concrete' ? { providerCreditId: 'earlier' } : {}),
    });
    expect(result).toMatchObject({ ok: true, receipt: { idempotencyKey, status: 'consumed' } });
    await coordinator.consumeRecoveryCreditForProfile({
      serviceId: 'openai-codex', profileId: 'work', idempotencyKey,
      ...(inventory === 'concrete' ? { providerCreditId: 'earlier' } : {}),
    });
    if (inventory === 'aggregate') {
      await coordinator.consumeRecoveryCreditForProfile({
        serviceId: 'openai-codex', profileId: 'work',
        idempotencyKey: 'connected-service-quota-recovery-credit:v1:openai-codex:work:aggregate:unknown',
      });
    }
    expect(consumeRecoveryCredit).toHaveBeenCalledTimes(1);
    expect(sendToAllDevicesAsync).toHaveBeenCalledTimes(1);
  });

  it('fails closed when a quota fetcher returns no recovery-credit outcome', async () => {
    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now, serviceId: 'openai-codex', profileId: 'work', kind: 'oauth', expiresAt: now + 60_000,
      oauth: { accessToken: 'access', refreshToken: 'refresh', idToken: null, scope: null, tokenType: null, providerAccountId: 'acct', providerEmail: null },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const fetcher = {
      serviceId: 'openai-codex',
      consumeRecoveryCredit: vi.fn(async () => undefined),
      fetch: vi.fn(async () => null),
    } as unknown as ConnectedServiceQuotaFetcher;
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials: { token: 'happy-token', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) } },
      quotaFetchers: [fetcher], now: () => now, randomBytes: (length: number) => randomBytes(length),
    });

    await expect(coordinator.consumeRecoveryCreditForProfile({
      serviceId: 'openai-codex', profileId: 'work', idempotencyKey: 'req-void',
    })).resolves.toEqual(expect.objectContaining({
      ok: false,
      errorCode: 'connected_service_quota_recovery_credit_invalid_outcome',
    }));
  });

  it('does not refresh near-expiry OAuth credentials before recovery credit consumption', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const staleRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'stale-access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const freshRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'fresh-access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: staleRecord } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const refreshConnectedServiceCredentialForQuota = vi.fn(async () => ({ record: freshRecord, reauthRequired: false }));
    let observedAccessToken: string | null = null;
    let observedRefreshTokenVisible = true;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      consumeRecoveryCredit: vi.fn(async ({ record: inputRecord }) => {
        observedAccessToken = inputRecord.kind === 'oauth' ? inputRecord.oauth.accessToken : null;
        observedRefreshTokenVisible = inputRecord.kind === 'oauth' && 'refreshToken' in inputRecord.oauth;
        return 'consumed' as const;
      }),
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'user@example.com',
        meters: [],
      })),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      refreshConnectedServiceCredentialForQuota,
    });

    await coordinator.consumeRecoveryCreditForProfile({
      serviceId: 'openai-codex',
      profileId: 'work',
      idempotencyKey: 'reset-no-refresh',
    });

    expect(refreshConnectedServiceCredentialForQuota).not.toHaveBeenCalled();
    expect(observedAccessToken).toBe('stale-access');
    expect(observedRefreshTokenVisible).toBe(false);
  });

  it('does not refresh or retry recovery credit consumption after a provider auth failure', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const staleRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'stale-access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const freshRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'fresh-access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: staleRecord } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const refreshConnectedServiceCredentialForQuota = vi.fn(async () => ({ record: freshRecord, reauthRequired: false }));
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      consumeRecoveryCredit: vi.fn(async () => {
        throw new ConnectedServiceQuotaFetchError('provider auth failed', {
          quotaFetchErrorCode: 'auth_failure',
          status: 401,
        });
      }),
      fetch: vi.fn(async () => null),
    };
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      refreshConnectedServiceCredentialForQuota,
    });

    await expect(coordinator.consumeRecoveryCreditForProfile({
      serviceId: 'openai-codex',
      profileId: 'work',
      idempotencyKey: 'reset-auth-failure',
    })).resolves.toEqual(expect.objectContaining({
      ok: false,
      errorCode: 'auth_failure',
    }));

    expect(fetcher.consumeRecoveryCredit).toHaveBeenCalledTimes(1);
    expect(refreshConnectedServiceCredentialForQuota).not.toHaveBeenCalled();
    expect(fetcher.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['network', 'codex_reset_credit_consume_network_error', true],
    ['malformed', 'invalid_consume_response', true],
    ['server', 'server_error', true],
    ['unauthorized', 'unauthorized', false],
  ] as const)('preserves ambiguous provider reset outcome and does not repeat debit (%s)', async (failure, errorCode, ambiguous) => {
    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now, serviceId: 'openai-codex', profileId: 'work', kind: 'oauth', expiresAt: now + 60_000,
      oauth: { accessToken: 'access', refreshToken: 'refresh', idToken: null, scope: null, tokenType: null,
        providerAccountId: 'acct', providerEmail: null },
    });
    let releaseProvider: (() => void) | undefined;
    const providerPending = new Promise<void>((resolve) => { releaseProvider = resolve; });
    const fetchMock = vi.fn(async () => {
      if (failure === 'network') await providerPending;
      if (failure === 'network') throw new Error('response lost after debit');
      return new Response(JSON.stringify({ code: failure === 'malformed' ? 'unknown_outcome' : errorCode }), {
        status: failure === 'malformed' ? 200 : failure === 'server' ? 503 : 401,
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    let fetchedAt = now;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: {
        v: 1, serviceId: 'openai-codex', profileId: 'work', fetchedAt, staleAfterMs: 300_000,
        planLabel: null, accountLabel: null, meters: [],
        recoveryCredits: { kind: 'usage_limit_resets', availableCount: 2, credits: [] },
      } } })),
    } as unknown as QuotaApi;
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api, credentials: { token: 'happy-token', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) } },
      quotaFetchers: [createOpenAiCodexQuotaFetcher()], now: () => now,
      randomBytes: (length: number) => randomBytes(length),
    });
    const request = { serviceId: 'openai-codex' as const, profileId: 'work', idempotencyKey: 'ambiguous-reset' };
    const firstPending = coordinator.consumeRecoveryCreditForProfile(request);
    let overlapping: ReturnType<typeof coordinator.consumeAvailableRecoveryCreditForProfile> | undefined;
    if (failure === 'network') {
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      fetchedAt += 30_000;
      overlapping = coordinator.consumeAvailableRecoveryCreditForProfile(request);
      await vi.waitFor(() => expect(api.getConnectedServiceQuotaSnapshotPlain).toHaveBeenCalled());
      releaseProvider?.();
    }
    const first = await firstPending;
    if (overlapping) expect(await overlapping).toEqual(first);
    expect(first).toEqual({
      ok: false, errorCode, error: errorCode,
      ...(ambiguous ? { receipt: { idempotencyKey: request.idempotencyKey, status: 'unknown_after_timeout' } } : {}),
    });
    expect(await coordinator.consumeRecoveryCreditForProfile(request)).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(ambiguous ? 1 : 2);
    if (ambiguous) {
      fetchedAt += 60_000;
      expect(await coordinator.consumeAvailableRecoveryCreditForProfile(request)).toEqual(first);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(await coordinator.consumeRecoveryCreditForProfile({
        ...request, idempotencyKey: 'manual-selected-new-observation', providerCreditId: 'next-credit',
      })).toEqual(first);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it('returns the same unknown timeout receipt without a second provider consume for the same idempotency key', async () => {
    vi.useFakeTimers();
    const now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      consumeRecoveryCredit: vi.fn(async () => await new Promise<never>(() => {})),
      fetch: vi.fn(async () => null),
    };
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      fetchTimeoutMs: 5,
    });

    const first = coordinator.consumeRecoveryCreditForProfile({
      serviceId: 'openai-codex',
      profileId: 'work',
      idempotencyKey: 'reset-req-timeout',
      providerCreditId: 'credit-1',
    });
    await vi.advanceTimersByTimeAsync(5);

    await expect(first).resolves.toEqual({
      ok: false,
      errorCode: 'connected_service_quota_recovery_credit_timeout',
      error: 'connected_service_quota_recovery_credit_timeout',
      receipt: {
        idempotencyKey: 'reset-req-timeout',
        providerCreditId: 'credit-1',
        status: 'unknown_after_timeout',
      },
    });

    await expect(coordinator.consumeRecoveryCreditForProfile({
      serviceId: 'openai-codex',
      profileId: 'work',
      idempotencyKey: 'reset-req-timeout',
      providerCreditId: 'credit-1',
    })).resolves.toEqual({
      ok: false,
      errorCode: 'connected_service_quota_recovery_credit_timeout',
      error: 'connected_service_quota_recovery_credit_timeout',
      receipt: {
        idempotencyKey: 'reset-req-timeout',
        providerCreditId: 'credit-1',
        status: 'unknown_after_timeout',
      },
    });
    expect(fetcher.consumeRecoveryCredit).toHaveBeenCalledTimes(1);
    expect(fetcher.fetch).not.toHaveBeenCalled();
  });

  it('keeps stale useful quota data when a disabled fetcher returns quota_unknown', async () => {
    const now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-work' } },
      },
    });
    const staleUsefulSnapshot: ConnectedServiceQuotaSnapshotV1 = {
      v: 1,
      serviceId: 'claude-subscription',
      profileId: 'work',
      fetchedAt: now - 600_000,
      staleAfterMs: 1_000,
      planLabel: 'Max',
      accountLabel: 'user@example.com',
      activeAccountId: 'acct',
      providerOrganizationId: 'org-work',
      meters: [
        {
          meterId: 'five_hour',
          label: '5-hour',
          used: null,
          limit: null,
          unit: 'unknown',
          utilizationPct: 80,
          resetsAt: now + 120_000,
          status: 'ok',
          details: {},
        },
      ],
    };
    const disabledUnknownSnapshot: ConnectedServiceQuotaSnapshotV1 = {
      ...staleUsefulSnapshot,
      fetchedAt: now,
      planLabel: null,
      meters: [
        {
          meterId: 'five_hour',
          label: '5-hour',
          used: null,
          limit: null,
          unit: 'unknown',
          utilizationPct: null,
          resetsAt: null,
          status: 'unavailable',
          details: { code: 'quota_unknown' },
        },
      ],
    };
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => ({
        content: { t: 'plain' as const, v: staleUsefulSnapshot },
        metadata: {
          fetchedAt: staleUsefulSnapshot.fetchedAt,
          staleAfterMs: staleUsefulSnapshot.staleAfterMs,
          status: 'ok' as const,
        },
      })),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'claude-subscription',
      fetch: vi.fn(async () => disabledUnknownSnapshot),
    };
    const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      runtimeQuotaSnapshots,
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'work' } },
      },
    });

    await coordinator.tickOnce();

    expect(fetcher.fetch).toHaveBeenCalledTimes(1);
    const runtimeSnapshot = runtimeQuotaSnapshots.getSnapshot({
      serviceId: 'claude-subscription',
      groupId: 'work-group',
      profileId: 'work',
    });
    expect(runtimeSnapshot?.accountLabel).toBe('user@example.com');
    expect(runtimeSnapshot?.meters[0]?.utilizationPct).toBe(80);
    expect(runtimeSnapshot?.meters[0]?.details?.code).toBe('stale_quota');
  });

  it('isolates provider fetch failures so one provider does not break another usage display update', async () => {
    const now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const claudeRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'claude-work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'claude-access',
        refreshToken: 'claude-refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: null,
        providerAccountId: 'claude-acct',
        providerEmail: 'claude@example.com',
      },
    });
    const codexRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'codex-work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'codex-access',
        refreshToken: 'codex-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'codex-acct',
        providerEmail: 'codex@example.com',
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async ({ serviceId, profileId }: { serviceId: string; profileId: string }) => {
        if (serviceId === 'claude-subscription' && profileId === 'claude-work') {
          return { content: { t: 'plain' as const, v: claudeRecord } };
        }
        if (serviceId === 'openai-codex' && profileId === 'codex-work') {
          return { content: { t: 'plain' as const, v: codexRecord } };
        }
        return null;
      }),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const failingFetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'claude-subscription',
      fetch: vi.fn(async () => {
        throw new ConnectedServiceQuotaFetchError('claude quota fetch failed', {
          quotaFetchErrorCode: 'network',
          status: null,
          retryAfterMs: null,
        });
      }),
    };
    const healthyFetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs) => buildQuotaSnapshotFixture({
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        now,
        remainingPct: 64,
      })),
    };
    const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [failingFetcher, healthyFetcher],
      runtimeQuotaSnapshots,
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'claude-work' } },
      },
    });
    coordinator.registerSpawnTarget({
      pid: 456,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'codex-work' } },
      },
    });

    await coordinator.tickOnce();

    expect(failingFetcher.fetch).toHaveBeenCalledTimes(1);
    expect(healthyFetcher.fetch).toHaveBeenCalledTimes(1);
    expect((api as any).registerProviderAccountUsageSnapshotPlain).toHaveBeenCalledTimes(1);
    expect((api as any).registerProviderAccountUsageSnapshotPlain).toHaveBeenCalledWith(expect.objectContaining({
      recordId: expect.any(String),
      content: {
        t: 'plain',
        v: expect.objectContaining({
          providerId: 'openai-codex',
          accountLabel: 'codex-work@example.com',
          meters: [expect.objectContaining({ remainingPct: 64 })],
        }),
      },
      metadata: expect.objectContaining({ status: 'ok' }),
    }));
    expect(runtimeQuotaSnapshots.getSnapshot({
      serviceId: 'openai-codex',
      groupId: 'codex-work-group',
      profileId: 'codex-work',
    })).toEqual(expect.objectContaining({
      serviceId: 'openai-codex',
      profileId: 'codex-work',
      accountLabel: 'codex-work@example.com',
    }));
    expect(runtimeQuotaSnapshots.getSnapshot({
      serviceId: 'claude-subscription',
      groupId: 'claude-work-group',
      profileId: 'claude-work',
    })).toBeNull();
  });

  it('records fetched quota snapshots under the credential provider account when the provider omits active account id', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'claude-work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: null,
        providerAccountId: 'claude-provider-account',
        providerEmail: 'claude@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-work' } },
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'claude-subscription',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs) => ({ ...buildQuotaSnapshotFixture({
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        now,
        remainingPct: 72,
      }), providerOrganizationId: 'org-work' })),
    };
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
    });

    coordinator.registerSpawnTarget({
      pid: 789,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'claude-work' } },
      },
    });

    await coordinator.tickOnce();

    expect(api.registerProviderAccountUsageSnapshotPlain).toHaveBeenCalledWith(expect.objectContaining({
      content: {
        t: 'plain',
        v: expect.objectContaining({
          providerId: 'claude-subscription',
          accountSubject: { kind: 'providerSubject', id: 'claude-provider-account' },
          recordKey: expect.objectContaining({
            accountSubjectId: 'claude-provider-account',
            subjectKind: 'account',
          }),
        }),
      },
      source: {
        serviceId: 'claude-subscription',
        profileId: 'claude-work',
        bindingKind: 'profile',
      },
    }));
  });

  it('routes polling quota snapshot writes through daemon server work', async () => {
    let now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const serverWorkScheduler = {
      enqueue: vi.fn(async (request) => {
        await request.run(request.payload);
        return { status: 'written' as const };
      }),
      flushAll: vi.fn(async () => ({ timedOut: false })),
      recordEvent: vi.fn(),
      getSnapshot: vi.fn(() => ({
        pendingKeyCount: 0,
        pendingPayloadBytes: 0,
        purposes: {},
        keys: {},
      })),
    } satisfies NonNullable<ConstructorParameters<typeof ConnectedServiceQuotasCoordinator>[0]['quotaPersistenceServerWorkScheduler']>;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'user@example.com',
        meters: [],
      })),
    };
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      quotaPersistenceServerWorkScheduler: serverWorkScheduler,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
    });

    await coordinator.tickOnce();

    expect(serverWorkScheduler.enqueue).toHaveBeenCalledWith(expect.objectContaining({
      purpose: 'connectedServiceQuotaPersistence',
      kind: 'latestStateWrite',
      key: expect.stringContaining('openai-codex'),
    }));
    expect((api as any).registerProviderAccountUsageSnapshotPlain).toHaveBeenCalledTimes(1);
  });

  it('defers polling quota work when the account-mode probe errors', async () => {
    const now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    const api = {
      getAccountEncryptionMode: vi.fn(async () => {
        throw new Error('mode probe failed');
      }),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'user@example.com',
        meters: [],
      })),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
    });

    await coordinator.tickOnce();

    expect((api as any).getAccountEncryptionMode).toHaveBeenCalled();
    expect((api as any).getConnectedServiceQuotaSnapshotPlain).not.toHaveBeenCalled();
    expect((api as any).getConnectedServiceQuotaSnapshotSealed).not.toHaveBeenCalled();
    expect((api as any).getConnectedServiceCredentialPlain).not.toHaveBeenCalled();
    expect((api as any).getConnectedServiceCredentialSealed).not.toHaveBeenCalled();
    expect(fetcher.fetch).not.toHaveBeenCalled();
  });

  it('fetches and uploads sealed quota snapshots for active bindings', async () => {
    const now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    const sealedCredentialCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const sealedCredential: SealedCredentialResponse = {
      sealed: { format: 'account_scoped_v1', ciphertext: sealedCredentialCiphertext },
      metadata: { kind: 'oauth' },
    };

    let uploadedCiphertext: string | null = null;
    let uploadedStatus: string | null = null;
    const api = {
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async (): Promise<SealedCredentialResponse | null> => sealedCredential),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async (params: ProviderUsageRegisterArgs) => {
        uploadedCiphertext = params.sealed.ciphertext;
        uploadedStatus = params.metadata?.status ?? null;
      }),
    } satisfies QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'user@example.com',
        meters: [
          {
            meterId: 'weekly',
            label: 'Weekly',
            used: 1,
            limit: 10,
            unit: 'count',
            utilizationPct: 10,
            resetsAt: now + 60_000,
            status: 'ok',
            details: {},
          },
        ],
      })),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
    });

    await coordinator.tickOnce();

    expect(fetcher.fetch).toHaveBeenCalledTimes(1);
    expect(api.registerProviderAccountUsageSnapshotSealed).toHaveBeenCalledTimes(1);
    expect(api.registerProviderAccountUsageSnapshotSealed).toHaveBeenCalledWith(expect.objectContaining({
      recordId: expect.any(String),
      sealed: expect.objectContaining({
        format: 'account_scoped_v1',
        ciphertext: expect.any(String),
      }),
      metadata: expect.objectContaining({
        fetchedAt: now,
        staleAfterMs: 300_000,
        status: 'ok',
      }),
    }));
    expect(typeof uploadedCiphertext).toBe('string');
    expect(uploadedStatus).toBe('ok');

    const opened = openAccountScopedBlobCiphertext({
      kind: 'provider_account_usage_snapshot',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      ciphertext: uploadedCiphertext ?? '',
    });
    expect(opened?.value).toBeTruthy();
    const parsed = ProviderAccountUsageSnapshotV1Schema.safeParse(opened?.value);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.providerId).toBe('openai-codex');
      expect(parsed.data.accountLabel).toBe('user@example.com');
    }
  });

  it('does not source-link provider-account usage when the fetched provider account differs from the credential profile', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-connected-profile',
        providerEmail: 'user@example.com',
      },
    });

    const sealedCredentialCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const sealedCredential: SealedCredentialResponse = {
      sealed: { format: 'account_scoped_v1', ciphertext: sealedCredentialCiphertext },
      metadata: { kind: 'oauth' },
    };
    const registerProviderAccountUsageSnapshotSealed = vi.fn(async (_params: ProviderUsageRegisterArgs) => {});
    const api = {
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async (): Promise<SealedCredentialResponse | null> => sealedCredential),
      registerProviderAccountUsageSnapshotSealed,
    } satisfies QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        providerId: 'codex',
        activeAccountId: 'acct-observed-provider',
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'other@example.com',
        meters: [],
      })),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
    });

    await coordinator.tickOnce();

    expect(registerProviderAccountUsageSnapshotSealed).toHaveBeenCalledTimes(1);
    const uploaded = registerProviderAccountUsageSnapshotSealed.mock.calls[0]?.[0];
    expect(uploaded).toBeDefined();
    expect(uploaded?.recordKey.accountSubjectId).toBe('acct-observed-provider');
    expect(uploaded?.source).toBeUndefined();
  });

  it('uses resolved group active profiles from child selections when registering spawn targets', async () => {
    const now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    const sealedCredentialCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const sealedCredential: SealedCredentialResponse = {
      sealed: { format: 'account_scoped_v1', ciphertext: sealedCredentialCiphertext },
      metadata: { kind: 'oauth' },
    };

    const api = {
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async (): Promise<SealedCredentialResponse | null> => sealedCredential),
    } satisfies QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'user@example.com',
        meters: [],
      })),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'work',
          fallbackProfileId: 'fallback',
          generation: 7,
        }]),
      },
    });

    await coordinator.tickOnce();

    expect(fetcher.fetch).toHaveBeenCalledTimes(1);
    expect(fetcher.fetch).toHaveBeenCalledWith(expect.objectContaining({
      record: expect.objectContaining({
        serviceId: 'openai-codex',
        profileId: 'work',
      }),
    }));
  });

  it('prefers the active group selection over the fallback binding profile after switches', async () => {
    const now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const activeRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'live',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    const activeCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: activeRecord,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async ({ profileId }: { profileId: string }) => profileId === 'live'
        ? {
            sealed: { format: 'account_scoped_v1' as const, ciphertext: activeCiphertext },
            metadata: { kind: 'oauth' as const },
          }
        : null),
    } satisfies QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'user@example.com',
        meters: [],
      })),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
            profileId: 'fallback',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'live',
          fallbackProfileId: 'fallback',
          generation: 8,
        }]),
      },
    });

    await coordinator.tickOnce();

    expect(api.getConnectedServiceCredentialSealed).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'live',
    });
    expect(fetcher.fetch).toHaveBeenCalledWith(expect.objectContaining({
      record: expect.objectContaining({
        serviceId: 'openai-codex',
        profileId: 'live',
      }),
    }));
  });

  it.each([false, true])('requests a soft switch and records request failures (fails=%s)', async (fails) => {
    const now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;

    const activeRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'active',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const softSwitchEligibility = createSoftSwitchEligibilityFixture({
      serviceId: 'openai-codex',
      now,
    });

    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: activeRecord } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      getConnectedServiceAuthGroup: softSwitchEligibility.getConnectedServiceAuthGroup,
    } as unknown as QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'user@example.com',
        meters: [
          {
            meterId: 'weekly',
            label: 'Weekly',
            used: null,
            limit: null,
            unit: 'unknown',
            utilizationPct: 95,
            remainingPct: 5,
            resetsAt: now + 60_000,
            status: 'ok',
            details: {},
          },
        ],
      })),
    };
    const switchBeforeTurn = vi.fn(async () => {
      if (fails) throw new Error('synthetic transport failure with secret-placeholder');
      return { status: 'switched' as const, activeProfileId: 'backup', generation: 2 };
    });
    const diagnostics: unknown[] = [];
    const coordinatorParams = {
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      runtimeQuotaSnapshots: softSwitchEligibility.runtimeQuotaSnapshots,
      accountUsageStore: softSwitchEligibility.accountUsageStore,
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      recordDiagnostic: (event: unknown) => diagnostics.push(event),
    } satisfies ConstructorParameters<typeof ConnectedServiceQuotasCoordinator>[0] & {
      authGroupSwitchCoordinator: { switchBeforeTurn: typeof switchBeforeTurn };
      groupSwitchCheckMinIntervalMs: number;
    };
    const coordinator = new ConnectedServiceQuotasCoordinator(coordinatorParams);

    coordinator.registerSpawnTarget({
      pid: 123,
      sessionId: 'session-1',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'active',
          fallbackProfileId: 'backup',
          generation: 1,
        }]),
      },
    });
    await coordinator.tickOnce();

    expect(switchBeforeTurn).toHaveBeenCalledTimes(1);
    expect(switchBeforeTurn).toHaveBeenCalledWith({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      groupId: 'team',
      reason: 'soft_threshold',
      observedProfileId: 'active',
    });
    expect(diagnostics).toContainEqual(expect.objectContaining({
      event: 'quota_work_requested',
      phase: 'soft_switch',
      reason: 'soft_switch_requested',
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      groupId: 'team',
      activeProfileId: 'active',
      eligibilityStatus: 'eligible',
      sourceProfileId: 'active',
      sourceRemainingPercent: 5,
      sourceThresholdPercent: 15,
      // PS-1: reactive at-threshold switch — the source was observed below threshold, not projected.
      sourceProjected: false,
      targetCount: 1,
      allowedTargetCount: 1,
    }));
    if (fails) {
      expect(diagnostics).toContainEqual(expect.objectContaining({
        event: 'quota_work_suppressed', phase: 'soft_switch', reason: 'soft_switch_request_failed',
        sessionId: 'session-1', serviceId: 'openai-codex', groupId: 'team',
      }));
      expect(JSON.stringify(diagnostics)).not.toContain('secret-placeholder');
    }
  });

  it('uses canonical group truth when an in-band sibling still reports a predecessor profile', async () => {
    const now = 1_000_000;
    const softSwitchEligibility = createSoftSwitchEligibilityFixture({
      serviceId: 'openai-codex',
      now,
      memberProfileIds: ['stale-predecessor'],
    });
    recordGroupMemberAccountUsageFixture(softSwitchEligibility.accountUsageStore, {
      snapshot: buildProviderAccountUsageSnapshotFixture({
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId: 'active',
        groupGeneration: 1,
        now,
        remainingPct: 5,
      }),
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'active',
      groupGeneration: 1,
    });
    const switchBeforeTurn = vi.fn(async () => ({
      status: 'switched' as const,
      activeProfileId: 'backup',
      generation: 2,
    }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api: {
        getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
        getConnectedServiceAuthGroup: softSwitchEligibility.getConnectedServiceAuthGroup,
      } as unknown as QuotaApi,
      credentials: {
        token: 'happy-token',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
      },
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      runtimeQuotaSnapshots: softSwitchEligibility.runtimeQuotaSnapshots,
      accountUsageStore: softSwitchEligibility.accountUsageStore,
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
    });

    await coordinator.handleAccountUsageChanged({
      sessionId: 'stale-sibling',
      serviceId: 'openai-codex',
      profileId: 'stale-predecessor',
      groupId: 'team',
      groupGeneration: 1,
      recordId: 'pau_stale',
      snapshot: buildProviderAccountUsageSnapshotFixture({
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId: 'stale-predecessor',
        groupGeneration: 1,
        now,
        remainingPct: 90,
      }),
      source: 'in_band',
    });

    expect(switchBeforeTurn).toHaveBeenCalledOnce();
    expect(switchBeforeTurn).toHaveBeenCalledWith({
      sessionId: 'stale-sibling',
      serviceId: 'openai-codex',
      groupId: 'team',
      reason: 'soft_threshold',
      observedProfileId: 'active',
    });
  });

  it('suppresses a soft switch until a target has fresh usable quota', async () => {
    let now = 1_000_000;
    const resetAtMs = now + 600_000;
    const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
    const accountUsageStore = createProviderAccountUsageStore();

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const activeRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'active',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-active',
        providerEmail: 'active@example.com',
      },
    });
    const memberStates = new Map<string, Record<string, unknown>>([
      ['active', {
        quotaExhaustedUntilMs: resetAtMs,
        lastFailureKind: 'usage_limit',
        lastObservedAtMs: now - 1_000,
        providerResetsAtMs: resetAtMs,
      }],
      ['backup', {
        quotaExhaustedUntilMs: resetAtMs,
        lastFailureKind: 'usage_limit',
        lastObservedAtMs: now - 1_000,
        providerResetsAtMs: resetAtMs,
      }],
    ]);
    const buildGroup = () => ({
      v: 1,
      serviceId: 'openai-codex',
      groupId: 'team',
      displayName: 'Team',
      activeProfileId: 'active',
      generation: 1,
      policy: {
        v: 1,
        autoSwitch: true,
        strategy: 'priority',
        cooldownMs: 500,
      },
      state: { v: 1 },
      members: ['active', 'backup'].map((profileId, index) => ({
        v: 1,
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId,
        priority: index,
        enabled: true,
        state: memberStates.get(profileId) ?? {},
        createdAt: index + 1,
        updatedAt: index + 1,
      })),
      createdAt: 1,
      updatedAt: 2,
    });

    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: activeRecord } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      getConnectedServiceAuthGroup: vi.fn(async () => buildGroup()),
    } as unknown as QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'active@example.com',
        meters: [
          {
            meterId: 'weekly',
            label: 'Weekly',
            used: null,
            limit: null,
            unit: 'unknown',
            utilizationPct: 95,
            remainingPct: 5,
            resetsAt: resetAtMs,
            status: 'ok',
            details: {},
          },
        ],
      })),
    };
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const recordDiagnostic = vi.fn();
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      accountUsageStore,
      runtimeQuotaSnapshots,
      recordDiagnostic,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      sessionId: 'session-1',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'active',
          fallbackProfileId: 'backup',
          generation: 1,
        }]),
      },
    });

    await coordinator.tickOnce();

    expect(switchBeforeTurn).not.toHaveBeenCalled();

    now = resetAtMs - 1;
    memberStates.set('backup', {});
    await coordinator.tickOnce();
    expect(switchBeforeTurn).not.toHaveBeenCalled();

    now = resetAtMs + 1;
    runtimeQuotaSnapshots.recordSnapshot({
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'backup',
      snapshot: {
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'backup',
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'backup@example.com',
        meters: [
          {
            meterId: 'weekly',
            label: 'Weekly',
            used: null,
            limit: null,
            unit: 'unknown',
            utilizationPct: 10,
            remainingPct: 90,
            resetsAt: now + 600_000,
            status: 'ok',
            details: {},
          },
        ],
      },
    });
    recordGroupMemberAccountUsageFixture(accountUsageStore, {
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'backup',
      groupGeneration: 1,
      snapshot: buildProviderAccountUsageSnapshotFixture({
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId: 'backup',
        groupGeneration: 1,
        now,
        remainingPct: 90,
        resetsAt: now + 600_000,
      }),
    });
    await coordinator.tickOnce();
    expect(switchBeforeTurn).toHaveBeenCalledTimes(1);
    expect(switchBeforeTurn).toHaveBeenCalledWith({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      groupId: 'team',
      reason: 'soft_threshold',
      observedProfileId: 'active',
    });
  });

  it('suppresses a soft switch until a target exceeds the soft threshold', async () => {
    let now = 1_000_000;
    const resetAtMs = now + 600_000;
    const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
    const accountUsageStore = createProviderAccountUsageStore();
    runtimeQuotaSnapshots.recordSnapshot({
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'backup',
      snapshot: {
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'backup',
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'backup@example.com',
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: null,
          limit: null,
          unit: 'unknown',
          utilizationPct: 90,
          remainingPct: 10,
          resetsAt: resetAtMs,
          status: 'ok',
          details: {},
        }],
      },
    });
    recordGroupMemberAccountUsageFixture(accountUsageStore, {
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'backup',
      groupGeneration: 1,
      snapshot: buildProviderAccountUsageSnapshotFixture({
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId: 'backup',
        groupGeneration: 1,
        now,
        remainingPct: 10,
        resetsAt: resetAtMs,
      }),
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const activeRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'active',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-active',
        providerEmail: 'active@example.com',
      },
    });
    const buildGroup = () => ({
      v: 1,
      serviceId: 'openai-codex',
      groupId: 'team',
      displayName: 'Team',
      activeProfileId: 'active',
      generation: 1,
      policy: {
        v: 1,
        autoSwitch: true,
        strategy: 'priority',
        cooldownMs: 500,
        softSwitchRemainingPercent: 15,
      },
      state: { v: 1 },
      members: ['active', 'backup'].map((profileId, index) => ({
        v: 1,
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId,
        priority: index,
        enabled: true,
        state: {},
        createdAt: index + 1,
        updatedAt: index + 1,
      })),
      createdAt: 1,
      updatedAt: 2,
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: activeRecord } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      getConnectedServiceAuthGroup: vi.fn(async () => buildGroup()),
    } as unknown as QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'active@example.com',
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: null,
          limit: null,
          unit: 'unknown',
          utilizationPct: 95,
          remainingPct: 5,
          resetsAt: resetAtMs,
          status: 'ok',
          details: {},
        }],
      })),
    };
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const recordDiagnostic = vi.fn();
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      accountUsageStore,
      runtimeQuotaSnapshots,
      recordDiagnostic,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      sessionId: 'session-1',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'active',
          fallbackProfileId: 'backup',
          generation: 1,
        }]),
      },
    });

    await coordinator.tickOnce();

    expect(switchBeforeTurn).not.toHaveBeenCalled();
    expect(recordDiagnostic).not.toHaveBeenCalledWith(expect.objectContaining({
      reason: 'soft_switch_no_meaningfully_better_target',
    }));

    now = resetAtMs + 1;
    runtimeQuotaSnapshots.recordSnapshot({
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'backup',
      snapshot: {
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'backup',
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'backup@example.com',
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: null,
          limit: null,
          unit: 'unknown',
          utilizationPct: 10,
          remainingPct: 90,
          resetsAt: now + 600_000,
          status: 'ok',
          details: {},
        }],
      },
    });
    recordGroupMemberAccountUsageFixture(accountUsageStore, {
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'backup',
      groupGeneration: 1,
      snapshot: buildProviderAccountUsageSnapshotFixture({
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId: 'backup',
        groupGeneration: 1,
        now,
        remainingPct: 90,
        resetsAt: now + 600_000,
      }),
    });
    await coordinator.tickOnce();

    expect(switchBeforeTurn).toHaveBeenCalledTimes(1);
    expect(switchBeforeTurn).toHaveBeenCalledWith({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      groupId: 'team',
      reason: 'soft_threshold',
      observedProfileId: 'active',
    });
  });

  it('suppresses proactive soft-threshold switching when the active profile remains above the threshold', async () => {
    const now = 1_000_000;
    const resetAtMs = now + 600_000;
    const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
    const accountUsageStore = createProviderAccountUsageStore();
    runtimeQuotaSnapshots.recordSnapshot({
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'backup',
      snapshot: {
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'backup',
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'backup@example.com',
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: null,
          limit: null,
          unit: 'unknown',
          utilizationPct: 25,
          remainingPct: 75,
          resetsAt: resetAtMs,
          status: 'ok',
          details: {},
        }],
      },
    });
    recordGroupMemberAccountUsageFixture(accountUsageStore, {
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'backup',
      groupGeneration: 1,
      snapshot: buildProviderAccountUsageSnapshotFixture({
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId: 'backup',
        groupGeneration: 1,
        now,
        remainingPct: 75,
        resetsAt: resetAtMs,
      }),
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const activeRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'active',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-active',
        providerEmail: 'active@example.com',
      },
    });
    const buildGroup = () => ({
      v: 1,
      serviceId: 'openai-codex',
      groupId: 'team',
      displayName: 'Team',
      activeProfileId: 'active',
      generation: 1,
      policy: {
        v: 1,
        autoSwitch: true,
        strategy: 'priority',
        cooldownMs: 500,
        softSwitchRemainingPercent: 15,
      },
      state: { v: 1 },
      members: ['active', 'backup'].map((profileId, index) => ({
        v: 1,
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId,
        priority: index,
        enabled: true,
        state: {},
        createdAt: index + 1,
        updatedAt: index + 1,
      })),
      createdAt: 1,
      updatedAt: 2,
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: activeRecord } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      getConnectedServiceAuthGroup: vi.fn(async () => buildGroup()),
    } as unknown as QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'active@example.com',
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: null,
          limit: null,
          unit: 'unknown',
          utilizationPct: 48,
          remainingPct: 52,
          resetsAt: resetAtMs,
          status: 'ok',
          details: {},
        }],
      })),
    };
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const recordDiagnostic = vi.fn();
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      accountUsageStore,
      runtimeQuotaSnapshots,
      recordDiagnostic,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      sessionId: 'session-1',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'active',
          fallbackProfileId: 'backup',
          generation: 1,
        }]),
      },
    });

    await coordinator.tickOnce();

    expect(switchBeforeTurn).not.toHaveBeenCalled();
    expect(recordDiagnostic).toHaveBeenCalledWith(expect.objectContaining({
      event: 'quota_work_suppressed',
      phase: 'soft_switch',
      reason: 'soft_switch_no_meaningfully_better_target',
    }));
  });

  it('suppresses proactive soft-threshold switching when stale active-profile state hides fresh healthy quota', async () => {
    const now = 1_000_000;
    const resetAtMs = now + 600_000;
    const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
    const accountUsageStore = createProviderAccountUsageStore();
    runtimeQuotaSnapshots.recordSnapshot({
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'backup',
      snapshot: {
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'backup',
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'backup@example.com',
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: null,
          limit: null,
          unit: 'unknown',
          utilizationPct: 25,
          remainingPct: 75,
          resetsAt: resetAtMs,
          status: 'ok',
          details: {},
        }],
      },
    });
    recordGroupMemberAccountUsageFixture(accountUsageStore, {
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'backup',
      groupGeneration: 1,
      snapshot: buildProviderAccountUsageSnapshotFixture({
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId: 'backup',
        groupGeneration: 1,
        now,
        remainingPct: 75,
        resetsAt: resetAtMs,
      }),
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const activeRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'active',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-active',
        providerEmail: 'active@example.com',
      },
    });
    const buildGroup = () => ({
      v: 1,
      serviceId: 'openai-codex',
      groupId: 'team',
      displayName: 'Team',
      activeProfileId: 'active',
      generation: 1,
      policy: {
        v: 1,
        autoSwitch: true,
        strategy: 'priority',
        cooldownMs: 500,
        softSwitchRemainingPercent: 15,
      },
      state: { v: 1 },
      members: ['active', 'backup'].map((profileId, index) => ({
        v: 1,
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId,
        priority: index,
        enabled: true,
        state: profileId === 'active'
          ? {
              cooldownUntilMs: now + 30_000,
              cooldownStartedAtMs: now - 1_000,
            }
          : {},
        createdAt: index + 1,
        updatedAt: index + 1,
      })),
      createdAt: 1,
      updatedAt: 2,
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: activeRecord } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      getConnectedServiceAuthGroup: vi.fn(async () => buildGroup()),
    } as unknown as QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'active@example.com',
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: null,
          limit: null,
          unit: 'unknown',
          utilizationPct: 48,
          remainingPct: 52,
          resetsAt: resetAtMs,
          status: 'ok',
          details: {},
        }],
      })),
    };
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const recordDiagnostic = vi.fn();
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      accountUsageStore,
      runtimeQuotaSnapshots,
      recordDiagnostic,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      sessionId: 'session-1',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'active',
          fallbackProfileId: 'backup',
          generation: 1,
        }]),
      },
    });

    await coordinator.tickOnce();

    expect(switchBeforeTurn).not.toHaveBeenCalled();
    expect(recordDiagnostic).toHaveBeenCalledWith(expect.objectContaining({
      event: 'quota_work_suppressed',
      phase: 'soft_switch',
      reason: 'soft_switch_no_meaningfully_better_target',
    }));
  });

  it('suppresses proactive soft-threshold switching when target eligibility cannot be resolved', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const activeRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'active',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-active',
        providerEmail: 'active@example.com',
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: activeRecord } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      getConnectedServiceAuthGroup: vi.fn(async () => {
        throw new Error('timeout of 5000ms exceeded');
      }),
    } as unknown as QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'active@example.com',
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: null,
          limit: null,
          unit: 'unknown',
          utilizationPct: 95,
          remainingPct: 5,
          resetsAt: null,
          status: 'ok',
          details: {},
        }],
      })),
    };
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const recordDiagnostic = vi.fn();
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      runtimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
      recordDiagnostic,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      sessionId: 'session-1',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'active',
          fallbackProfileId: 'backup',
          generation: 1,
        }]),
      },
    });

    await coordinator.tickOnce();

    expect(api.getConnectedServiceAuthGroup).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      groupId: 'team',
    });
    expect(switchBeforeTurn).not.toHaveBeenCalled();
    expect(recordDiagnostic).toHaveBeenCalledWith(expect.objectContaining({
      event: 'quota_work_suppressed',
      phase: 'soft_switch',
      reason: 'soft_switch_target_eligibility_unknown',
    }));
  });

  it('suppresses proactive soft-threshold switching when runtime quota evidence is unhydrated', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const activeRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'active',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-active',
        providerEmail: 'active@example.com',
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: activeRecord } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'active@example.com',
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: null,
          limit: null,
          unit: 'unknown',
          utilizationPct: 95,
          remainingPct: 5,
          resetsAt: null,
          status: 'ok',
          details: {},
        }],
      })),
    };
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const recordDiagnostic = vi.fn();
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      recordDiagnostic,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      sessionId: 'session-1',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'active',
          fallbackProfileId: 'backup',
          generation: 1,
        }]),
      },
    });

    await coordinator.tickOnce();

    expect(switchBeforeTurn).not.toHaveBeenCalled();
    expect(recordDiagnostic).toHaveBeenCalledWith(expect.objectContaining({
      event: 'quota_work_suppressed',
      phase: 'soft_switch',
      reason: 'soft_switch_target_eligibility_unknown',
    }));
  });

  it('does not soft switch using stale legacy target snapshots', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const activeRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'active',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-active',
        providerEmail: 'active@example.com',
      },
    });
    const softSwitchEligibility = createSoftSwitchEligibilityFixture({
      serviceId: 'openai-codex',
      now,
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: activeRecord } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      getConnectedServiceAuthGroup: softSwitchEligibility.getConnectedServiceAuthGroup,
    } as unknown as QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'active@example.com',
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: null,
          limit: null,
          unit: 'unknown',
          utilizationPct: 95,
          remainingPct: 5,
          resetsAt: now + 60_000,
          status: 'ok',
          details: {},
        }],
      })),
    };
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const recordDiagnostic = vi.fn();
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      runtimeQuotaSnapshots: softSwitchEligibility.runtimeQuotaSnapshots,
      accountUsageStore: createProviderAccountUsageStore(),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      recordDiagnostic,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      sessionId: 'session-1',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'active',
          fallbackProfileId: 'backup',
          generation: 1,
        }]),
      },
    });

    await coordinator.tickOnce();

    expect(switchBeforeTurn).not.toHaveBeenCalled();
  });

  it('reactively soft-switches on an in-band usage change when the active member is projected to burn below the threshold before the next window', async () => {
    const now = 1_000_000;
    const softSwitchEligibility = createSoftSwitchEligibilityFixture({
      serviceId: 'openai-codex',
      now,
    });
    // Sustained burn on the ACTIVE member: 60% -> 30% across the full 5-minute policy horizon.
    softSwitchEligibility.runtimeQuotaSnapshots.recordSnapshot({
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'active',
      groupGeneration: 1,
      snapshot: buildQuotaSnapshotFixture({
        serviceId: 'openai-codex', profileId: 'active', now: now - 300_000, remainingPct: 60, resetsAt: now + 600_000,
      }),
    });
    softSwitchEligibility.runtimeQuotaSnapshots.recordSnapshot({
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'active',
      groupGeneration: 1,
      snapshot: buildQuotaSnapshotFixture({
        serviceId: 'openai-codex', profileId: 'active', now, remainingPct: 30, resetsAt: now + 600_000,
      }),
    });

    // Canonical source-backed account usage: active is at 30% (ABOVE the 15% threshold — a poll-only
    // soft-switch would not fire), backup is healthy at 90%.
    const accountUsageStore = createProviderAccountUsageStore();
    const activeUsageSnapshot = buildProviderAccountUsageSnapshotFixture({
      serviceId: 'openai-codex', groupId: 'team', profileId: 'active', groupGeneration: 1, now, remainingPct: 30,
      resetsAt: now + 600_000,
    });
    recordGroupMemberAccountUsageFixture(accountUsageStore, {
      snapshot: activeUsageSnapshot, serviceId: 'openai-codex', groupId: 'team', profileId: 'active', groupGeneration: 1,
    });
    recordGroupMemberAccountUsageFixture(accountUsageStore, {
      snapshot: buildProviderAccountUsageSnapshotFixture({
        serviceId: 'openai-codex', groupId: 'team', profileId: 'backup', groupGeneration: 1, now, remainingPct: 90,
      }),
      serviceId: 'openai-codex', groupId: 'team', profileId: 'backup', groupGeneration: 1,
    });

    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const diagnostics: unknown[] = [];
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api: { getConnectedServiceAuthGroup: softSwitchEligibility.getConnectedServiceAuthGroup } as unknown as QuotaApi,
      credentials: { token: 'happy-token', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) } },
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      runtimeQuotaSnapshots: softSwitchEligibility.runtimeQuotaSnapshots,
      accountUsageStore,
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      recordDiagnostic: (event: unknown) => diagnostics.push(event),
    });

    await coordinator.handleAccountUsageChanged({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'active',
      groupId: 'team',
      groupGeneration: 1,
      recordId: activeUsageSnapshot.recordId,
      snapshot: activeUsageSnapshot,
      source: 'in_band',
    });

    expect(switchBeforeTurn).toHaveBeenCalledTimes(1);
    expect(switchBeforeTurn).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      groupId: 'team',
      reason: 'soft_threshold',
      observedProfileId: 'active',
    }));
    // PS-1: a burn-projection switch must be distinguishable from a reactive one in diagnostics —
    // the source was ABOVE threshold (30% vs 15%) and only the projected next-window remaining tripped it.
    expect(diagnostics).toContainEqual(expect.objectContaining({
      event: 'quota_work_requested',
      phase: 'soft_switch',
      eligibilityStatus: 'eligible',
      sourceProjected: true,
    }));
  });

  it('does not combine a newer replenished canonical snapshot with an older in-band burn projection', async () => {
    const burnObservedAt = 1_000_000;
    const canonicalObservedAt = burnObservedAt + 1;
    const softSwitchEligibility = createSoftSwitchEligibilityFixture({
      serviceId: 'openai-codex',
      now: canonicalObservedAt,
    });
    softSwitchEligibility.runtimeQuotaSnapshots.recordSnapshot({
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'active',
      groupGeneration: 1,
      snapshot: buildQuotaSnapshotFixture({
        serviceId: 'openai-codex',
        profileId: 'active',
        now: burnObservedAt - 30_000,
        remainingPct: 60,
        resetsAt: burnObservedAt + 600_000,
      }),
    });
    softSwitchEligibility.runtimeQuotaSnapshots.recordSnapshot({
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'active',
      groupGeneration: 1,
      snapshot: buildQuotaSnapshotFixture({
        serviceId: 'openai-codex',
        profileId: 'active',
        now: burnObservedAt,
        remainingPct: 40,
        resetsAt: burnObservedAt + 600_000,
      }),
    });

    const replenishedUsage = buildProviderAccountUsageSnapshotFixture({
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'active',
      groupGeneration: 1,
      now: canonicalObservedAt,
      remainingPct: 100,
      resetsAt: burnObservedAt + 600_000,
    });
    recordGroupMemberAccountUsageFixture(softSwitchEligibility.accountUsageStore, {
      snapshot: replenishedUsage,
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'active',
      groupGeneration: 1,
    });

    const switchBeforeTurn = vi.fn(async () => ({
      status: 'switched' as const,
      activeProfileId: 'backup',
      generation: 2,
    }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api: { getConnectedServiceAuthGroup: softSwitchEligibility.getConnectedServiceAuthGroup } as unknown as QuotaApi,
      credentials: { token: 'happy-token', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) } },
      quotaFetchers: [],
      now: () => canonicalObservedAt,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      runtimeQuotaSnapshots: softSwitchEligibility.runtimeQuotaSnapshots,
      accountUsageStore: softSwitchEligibility.accountUsageStore,
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
    });

    await coordinator.handleAccountUsageChanged({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'active',
      groupId: 'team',
      groupGeneration: 1,
      recordId: replenishedUsage.recordId,
      snapshot: replenishedUsage,
    });

    expect(switchBeforeTurn).not.toHaveBeenCalled();
  });

  it('does not reactively soft-switch evidence-only or poll-sourced usage changes', async () => {
    const now = 1_000_000;
    const softSwitchEligibility = createSoftSwitchEligibilityFixture({ serviceId: 'openai-codex', now });
    softSwitchEligibility.runtimeQuotaSnapshots.recordSnapshot({
      serviceId: 'openai-codex', groupId: 'team', profileId: 'active',
      snapshot: buildQuotaSnapshotFixture({ serviceId: 'openai-codex', profileId: 'active', now: now - 30_000, remainingPct: 60 }),
    });
    softSwitchEligibility.runtimeQuotaSnapshots.recordSnapshot({
      serviceId: 'openai-codex', groupId: 'team', profileId: 'active',
      snapshot: buildQuotaSnapshotFixture({ serviceId: 'openai-codex', profileId: 'active', now, remainingPct: 40 }),
    });
    const accountUsageStore = createProviderAccountUsageStore();
    const activeUsageSnapshot = buildProviderAccountUsageSnapshotFixture({
      serviceId: 'openai-codex', groupId: 'team', profileId: 'active', groupGeneration: 1, now, remainingPct: 40,
    });
    recordGroupMemberAccountUsageFixture(accountUsageStore, {
      snapshot: activeUsageSnapshot, serviceId: 'openai-codex', groupId: 'team', profileId: 'active', groupGeneration: 1,
    });
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const diagnostics: unknown[] = [];
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api: { getConnectedServiceAuthGroup: softSwitchEligibility.getConnectedServiceAuthGroup } as unknown as QuotaApi,
      credentials: { token: 'happy-token', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) } },
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      runtimeQuotaSnapshots: softSwitchEligibility.runtimeQuotaSnapshots,
      accountUsageStore,
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      recordDiagnostic: (event: unknown) => diagnostics.push(event),
    });

    // An omitted or future source classification cannot inherit predictive switching authority.
    await coordinator.handleAccountUsageChanged({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'active',
      groupId: 'team',
      groupGeneration: 1,
      recordId: activeUsageSnapshot.recordId,
      snapshot: activeUsageSnapshot,
    });

    expect(switchBeforeTurn).not.toHaveBeenCalled();

    await coordinator.handleAccountUsageChanged({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'active',
      groupId: 'team',
      groupGeneration: 1,
      recordId: activeUsageSnapshot.recordId,
      snapshot: activeUsageSnapshot,
      source: 'evidence_only',
    });

    expect(switchBeforeTurn).not.toHaveBeenCalled();
    expect(diagnostics).toContainEqual({
      event: 'quota_work_suppressed',
      phase: 'soft_switch',
      reason: 'post_hard_limit_snapshot_evidence_only',
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      groupId: 'team',
      activeProfileId: 'active',
    });

    await coordinator.handleAccountUsageChanged({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      profileId: 'active',
      groupId: 'team',
      groupGeneration: 1,
      recordId: activeUsageSnapshot.recordId,
      snapshot: activeUsageSnapshot,
      source: 'poll',
    });

    expect(switchBeforeTurn).not.toHaveBeenCalled();
  });

  it('records polling snapshots as canonical account usage before evaluating proactive switching', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const accountUsageStore = createProviderAccountUsageStore();
    const accountUsagePersistence = {
      recordInBandSnapshot: vi.fn(async () => ({ status: 'enqueued' as const, enqueue: 'accepted' as const })),
    };
    const softSwitchEligibility = createSoftSwitchEligibilityFixture({
      serviceId: 'openai-codex',
      now,
    });
    const buildRecord = (profileId: string) => buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId,
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: `${profileId}-access`,
        refreshToken: `${profileId}-refresh`,
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: `acct-${profileId}`,
        providerEmail: `${profileId}@example.com`,
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'openai-codex' as const,
        profiles: [
          { profileId: 'active', status: 'connected' as const },
          { profileId: 'backup', status: 'connected' as const },
        ],
      })),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async ({ profileId }: { profileId: string }) => ({
        content: { t: 'plain' as const, v: buildRecord(profileId) },
      })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      getConnectedServiceAuthGroup: softSwitchEligibility.getConnectedServiceAuthGroup,
    } as unknown as QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: `${inputRecord.profileId}@example.com`,
        activeAccountId: `acct-${inputRecord.profileId}`,
        confidence: 'exact',
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: null,
          limit: null,
          unit: 'unknown',
          utilizationPct: inputRecord.profileId === 'active' ? 95 : 10,
          remainingPct: inputRecord.profileId === 'active' ? 5 : 90,
          resetsAt: now + 60_000,
          status: 'ok',
          details: {},
        }],
      })),
    };
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: true,
      discoveryIntervalMs: 1,
      runtimeQuotaSnapshots: softSwitchEligibility.runtimeQuotaSnapshots,
      accountUsageStore,
      accountUsagePersistence,
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      sessionId: 'session-1',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'active',
          fallbackProfileId: 'backup',
          generation: 1,
        }]),
      },
    });

    await coordinator.tickOnce();

    expect(accountUsageStore.resolveBySource({
      serviceId: 'openai-codex',
      profileId: 'active',
      bindingKind: 'profile',
    })).toEqual(expect.objectContaining({
      accountLabel: 'active@example.com',
    }));
    expect(accountUsageStore.resolveBySource({
      serviceId: 'openai-codex',
      profileId: 'backup',
      bindingKind: 'profile',
    })).toEqual(expect.objectContaining({
      accountLabel: 'backup@example.com',
    }));
    expect(accountUsageStore.resolveBySource({
      serviceId: 'openai-codex',
      profileId: 'backup',
      bindingKind: 'group_member',
      groupId: 'team',
      groupGeneration: 1,
    })).toEqual(expect.objectContaining({
      accountLabel: 'backup@example.com',
    }));
    expect(accountUsagePersistence.recordInBandSnapshot).toHaveBeenCalled();
    expect(switchBeforeTurn).toHaveBeenCalledWith({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      groupId: 'team',
      reason: 'soft_threshold',
      observedProfileId: 'active',
    });
  });

  it('drives proactive switching from fresh canonical account-usage projections without legacy runtime quota snapshots', async () => {
    const now = 1_000_000;
    const accountUsageStore = createProviderAccountUsageStore();
    recordGroupMemberAccountUsageFixture(accountUsageStore, {
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'active',
      groupGeneration: 1,
      snapshot: buildProviderAccountUsageSnapshotFixture({
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId: 'active',
        groupGeneration: 1,
        now,
        remainingPct: 5,
        resetsAt: now + 60_000,
      }),
    });
    recordGroupMemberAccountUsageFixture(accountUsageStore, {
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'backup',
      groupGeneration: 1,
      snapshot: buildProviderAccountUsageSnapshotFixture({
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId: 'backup',
        groupGeneration: 1,
        now,
        remainingPct: 90,
        resetsAt: now + 600_000,
      }),
    });
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const activeRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'active',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-active',
        providerEmail: 'active@example.com',
      },
    });
    const softSwitchEligibility = createSoftSwitchEligibilityFixture({
      serviceId: 'openai-codex',
      now,
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: activeRecord } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      getConnectedServiceAuthGroup: softSwitchEligibility.getConnectedServiceAuthGroup,
    } as unknown as QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'active@example.com',
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: null,
          limit: null,
          unit: 'unknown',
          utilizationPct: 95,
          remainingPct: 5,
          resetsAt: now + 60_000,
          status: 'ok',
          details: {},
        }],
      })),
    };
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      accountUsageStore,
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      sessionId: 'session-1',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'active',
          fallbackProfileId: 'backup',
          generation: 1,
        }]),
      },
    });

    await coordinator.tickOnce();

    expect(switchBeforeTurn).toHaveBeenCalledTimes(1);
    expect(switchBeforeTurn).toHaveBeenCalledWith({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      groupId: 'team',
      reason: 'soft_threshold',
      observedProfileId: 'active',
    });
  });

  it('does not soft switch using target evidence from another generation', async () => {
    const now = 1_000_000;
    const accountUsageStore = createProviderAccountUsageStore();
    accountUsageStore.recordSnapshot(buildProviderAccountUsageSnapshotFixture({
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'backup',
      now,
      remainingPct: 90,
      resetsAt: now + 600_000,
    }));
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const activeRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'active',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-active',
        providerEmail: 'active@example.com',
      },
    });
    const softSwitchEligibility = createSoftSwitchEligibilityFixture({
      serviceId: 'openai-codex',
      now,
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: activeRecord } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      getConnectedServiceAuthGroup: softSwitchEligibility.getConnectedServiceAuthGroup,
    } as unknown as QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'active@example.com',
        activeAccountId: 'acct-active',
        confidence: 'exact',
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: null,
          limit: null,
          unit: 'unknown',
          utilizationPct: 95,
          remainingPct: 5,
          resetsAt: now + 60_000,
          status: 'ok',
          details: {},
        }],
      })),
    };
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      accountUsageStore,
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      sessionId: 'session-1',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'active',
          fallbackProfileId: 'backup',
          generation: 1,
        }]),
      },
    });

    await coordinator.tickOnce();

    expect(switchBeforeTurn).not.toHaveBeenCalled();
  });

  it('does not require per-session recovery permission for the canonical proactive group switch', async () => {
    const now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const activeRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'active',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const softSwitchEligibility = createSoftSwitchEligibilityFixture({
      serviceId: 'openai-codex',
      now,
    });

    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: activeRecord } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      getConnectedServiceAuthGroup: softSwitchEligibility.getConnectedServiceAuthGroup,
    } as unknown as QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'user@example.com',
        meters: [
          {
            meterId: 'weekly',
            label: 'Weekly',
            used: null,
            limit: null,
            unit: 'unknown',
            utilizationPct: 95,
            remainingPct: 5,
            resetsAt: now + 60_000,
            status: 'ok',
            details: {},
          },
        ],
      })),
    };
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const recordDiagnostic = vi.fn();
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      runtimeQuotaSnapshots: softSwitchEligibility.runtimeQuotaSnapshots,
      accountUsageStore: softSwitchEligibility.accountUsageStore,
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      recordDiagnostic,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      sessionId: 'session-1',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'active',
          fallbackProfileId: 'backup',
          generation: 1,
        }]),
      },
    });

    await coordinator.tickOnce();

    expect(switchBeforeTurn).toHaveBeenCalledOnce();
    expect(recordDiagnostic).not.toHaveBeenCalledWith(expect.objectContaining({
      event: 'quota_work_suppressed',
      phase: 'soft_switch',
    }));
  });

  it('uses the canonical reported session id for proactive soft-threshold policy guards', async () => {
    const now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const activeRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'active',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-work' } },
      },
    });
    const softSwitchEligibility = createSoftSwitchEligibilityFixture({
      serviceId: 'claude-subscription',
      now,
    });

    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: activeRecord } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      getConnectedServiceAuthGroup: softSwitchEligibility.getConnectedServiceAuthGroup,
    } as unknown as QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'claude-subscription',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'user@example.com',
        providerOrganizationId: 'org-work',
        meters: [
          {
            meterId: 'monthly',
            label: 'Monthly',
            used: null,
            limit: null,
            unit: 'unknown',
            utilizationPct: 95,
            remainingPct: 5,
            resetsAt: now + 60_000,
            status: 'ok',
            details: {},
          },
        ],
      })),
    };
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const softSwitchPolicyGuard = vi.fn(async () => ({
      status: 'suppress' as const,
      reason: 'predictive_soft_switch_restart_required',
    }));
    const recordDiagnostic = vi.fn();
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      runtimeQuotaSnapshots: softSwitchEligibility.runtimeQuotaSnapshots,
      accountUsageStore: softSwitchEligibility.accountUsageStore,
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      softSwitchPolicyGuard,
      recordDiagnostic,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      sessionId: 'spawn-request-session',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'claude-subscription': {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'claude-subscription',
          groupId: 'team',
          activeProfileId: 'active',
          fallbackProfileId: 'backup',
          generation: 1,
        }]),
      },
    });
    coordinator.updateSpawnTargetSessionId({
      pid: 123,
      sessionId: 'canonical-session-1',
    });

    await coordinator.tickOnce();

    expect(softSwitchPolicyGuard).toHaveBeenCalledWith({
      sessionId: 'canonical-session-1',
      serviceId: 'claude-subscription',
      groupId: 'team',
      activeProfileId: 'active',
      reason: 'soft_threshold',
    });
    expect(switchBeforeTurn).not.toHaveBeenCalled();
    expect(recordDiagnostic).toHaveBeenCalledWith({
      event: 'quota_work_suppressed',
      phase: 'soft_switch',
      reason: 'predictive_soft_switch_restart_required',
    });
  });

  it('keeps proactive soft-threshold switching active without per-session recovery permission', async () => {
    const now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const activeRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'active',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const softSwitchEligibility = createSoftSwitchEligibilityFixture({
      serviceId: 'openai-codex',
      now,
    });

    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: activeRecord } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      getConnectedServiceAuthGroup: softSwitchEligibility.getConnectedServiceAuthGroup,
    } as unknown as QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'user@example.com',
        meters: [
          {
            meterId: 'weekly',
            label: 'Weekly',
            used: null,
            limit: null,
            unit: 'unknown',
            utilizationPct: 95,
            remainingPct: 5,
            resetsAt: now + 60_000,
            status: 'ok',
            details: {},
          },
        ],
      })),
    };
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      runtimeQuotaSnapshots: softSwitchEligibility.runtimeQuotaSnapshots,
      accountUsageStore: softSwitchEligibility.accountUsageStore,
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      sessionId: 'session-1',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'active',
          fallbackProfileId: 'backup',
          generation: 1,
        }]),
      },
    });

    await coordinator.tickOnce();

    expect(switchBeforeTurn).toHaveBeenCalledTimes(1);
    expect(switchBeforeTurn).toHaveBeenCalledWith({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      groupId: 'team',
      reason: 'soft_threshold',
      observedProfileId: 'active',
    });
  });

  it('deduplicates proactive soft-threshold quota fetches while applying to every session sharing the same group and active profile', async () => {
    const now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const activeRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'active',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const softSwitchEligibility = createSoftSwitchEligibilityFixture({
      serviceId: 'openai-codex',
      now,
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: activeRecord } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      getConnectedServiceAuthGroup: softSwitchEligibility.getConnectedServiceAuthGroup,
    } as unknown as QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => buildQuotaSnapshotFixture({
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        now,
        remainingPct: 5,
      })),
    };
    let groupDecisionCount = 0;
    let groupDecisionInFlight = false;
    const switchBeforeTurn = vi.fn(async (_input: Readonly<{
      sessionId?: string;
      serviceId: string;
      groupId: string;
      reason: 'soft_threshold';
    }>) => {
      if (!groupDecisionInFlight) {
        groupDecisionInFlight = true;
        groupDecisionCount++;
        await Promise.resolve();
        groupDecisionInFlight = false;
        return {
          status: 'switched' as const,
          activeProfileId: 'backup',
          generation: 2,
          credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
        };
      }
      await Promise.resolve();
      return {
        status: 'observed_generation' as const,
        activeProfileId: 'backup',
        generation: 2,
        credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
      };
    });
    const applyCommittedGeneration = vi.fn(async () => ({
      status: 'observed_generation' as const,
      activeProfileId: 'backup',
      generation: 2,
    }));
    const consumeCommittedAuthGroupGeneration = vi.fn(async () => ({ outcome: 'adopted_current' as const }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      runtimeQuotaSnapshots: softSwitchEligibility.runtimeQuotaSnapshots,
      accountUsageStore: softSwitchEligibility.accountUsageStore,
      authGroupSwitchCoordinator: { switchBeforeTurn, applyCommittedGeneration },
      consumeCommittedAuthGroupGeneration,
      groupSwitchCheckMinIntervalMs: 0,
    });

    for (const [pid, sessionId] of [[123, 'session-1'], [456, 'session-2']] as const) {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'active',
            fallbackProfileId: 'backup',
            generation: 1,
          }]),
        },
      });
    }

    await coordinator.tickOnce();

    expect(fetcher.fetch).toHaveBeenCalledTimes(1);
    expect(groupDecisionCount).toBe(1);
    expect(switchBeforeTurn).toHaveBeenCalledOnce();
    expect(switchBeforeTurn).toHaveBeenCalledWith({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      groupId: 'team',
      reason: 'soft_threshold',
      observedProfileId: 'active',
    });
    expect(consumeCommittedAuthGroupGeneration).toHaveBeenCalledWith(expect.objectContaining({
      committedGeneration: expect.objectContaining({
        decisionCommittedTarget: expect.objectContaining({
          profileId: 'backup',
          generation: 2,
          credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
        }),
      }),
      executionAuthority: 'runtime_recovery',
      sessions: [
        expect.objectContaining({ sessionId: 'session-1', activity: 'live' }),
        expect.objectContaining({ sessionId: 'session-2', activity: 'live' }),
      ],
    }));
    expect(applyCommittedGeneration).not.toHaveBeenCalled();
  });

  it('coalesces proactive soft-threshold checks onto canonical truth for one shared group', async () => {
    const now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const records = new Map(['active-a', 'active-b'].map((profileId) => [profileId, buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId,
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: `${profileId}-access`,
        refreshToken: `${profileId}-refresh`,
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: `${profileId}-acct`,
        providerEmail: `${profileId}@example.com`,
      },
    })]));
    const softSwitchEligibility = createSoftSwitchEligibilityFixture({
      serviceId: 'openai-codex',
      now,
      activeProfileId: 'active-a',
      memberProfileIds: ['active-b'],
      targetProfileIds: ['backup'],
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async ({ profileId }: { profileId: string }) => ({
        content: { t: 'plain' as const, v: records.get(profileId)! },
      })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      getConnectedServiceAuthGroup: softSwitchEligibility.getConnectedServiceAuthGroup,
    } as unknown as QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => buildQuotaSnapshotFixture({
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        now,
        remainingPct: 5,
      })),
    };
    const switchBeforeTurn = vi.fn(async (_input: Readonly<{
      sessionId?: string;
      serviceId: string;
      groupId: string;
      reason: 'soft_threshold';
    }>) => ({ status: 'no_eligible_profile' as const }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      runtimeQuotaSnapshots: softSwitchEligibility.runtimeQuotaSnapshots,
      accountUsageStore: softSwitchEligibility.accountUsageStore,
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
    });

    for (const [pid, sessionId, activeProfileId] of [
      [123, 'session-1', 'active-a'],
      [456, 'session-2', 'active-b'],
    ] as const) {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId,
            fallbackProfileId: 'backup',
            generation: 1,
          }]),
        },
      });
    }

    await coordinator.tickOnce();

    expect(fetcher.fetch).toHaveBeenCalledTimes(2);
    expect(switchBeforeTurn).toHaveBeenCalledOnce();
    expect(switchBeforeTurn).toHaveBeenCalledWith({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      groupId: 'team',
      reason: 'soft_threshold',
      observedProfileId: 'active-a',
    });
  });

  it('uses deterministic bounded jitter when scheduling the next proactive soft-threshold check', async () => {
    let now = 1_000_000;

    const accountUsageStore = createProviderAccountUsageStore();
    recordGroupMemberAccountUsageFixture(accountUsageStore, {
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'active',
      groupGeneration: 1,
      snapshot: buildProviderAccountUsageSnapshotFixture({
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId: 'active',
        groupGeneration: 1,
        now,
        remainingPct: 5,
        resetsAt: now + 60_000,
      }),
    });
    recordGroupMemberAccountUsageFixture(accountUsageStore, {
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'backup',
      groupGeneration: 1,
      snapshot: buildProviderAccountUsageSnapshotFixture({
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId: 'backup',
        groupGeneration: 1,
        now,
        remainingPct: 90,
        resetsAt: now + 600_000,
      }),
    });
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const activeRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'active',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-active',
        providerEmail: 'active@example.com',
      },
    });
    const softSwitchEligibility = createSoftSwitchEligibilityFixture({
      serviceId: 'openai-codex',
      now,
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: activeRecord } })),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
      getConnectedServiceAuthGroup: softSwitchEligibility.getConnectedServiceAuthGroup,
    } as unknown as QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'active@example.com',
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: null,
          limit: null,
          unit: 'unknown',
          utilizationPct: 95,
          remainingPct: 5,
          resetsAt: now + 60_000,
          status: 'ok',
          details: {},
        }],
      })),
    };
    const switchBeforeTurn = vi.fn(async () => ({ status: 'no_eligible_profile' as const }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      accountUsageStore,
      now: () => now,
      randomBytes: (length: number) => new Uint8Array(length).fill(128),
      discoveryEnabled: false,
      runtimeQuotaSnapshots: softSwitchEligibility.runtimeQuotaSnapshots,
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 1_000,
      groupSwitchCheckJitterMs: 500,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      sessionId: 'session-1',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'active',
          fallbackProfileId: 'backup',
          generation: 1,
        }]),
      },
    });

    await coordinator.tickOnce();
    now += 1_249;
    await coordinator.tickOnce();
    expect(switchBeforeTurn).toHaveBeenCalledTimes(1);

    now += 1;
    await coordinator.tickOnce();
    expect(switchBeforeTurn).toHaveBeenCalledTimes(2);
  });

  it('defers quota probes and proactive switch attempts while the local-server storm gate is closed', async () => {
    const now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async () => null),
    };
    const switchBeforeTurn = vi.fn(async () => ({ status: 'no_eligible_profile' as const }));
    const recordDiagnostic = vi.fn();
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      authGroupSwitchCoordinator: { switchBeforeTurn },
      quotaWorkGate: () => ({ status: 'deferred', reason: 'local_server_storm', retryAfterMs: 2_000 }),
      recordDiagnostic,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      sessionId: 'session-1',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'active',
          fallbackProfileId: 'backup',
          generation: 1,
        }]),
      },
    });

    await coordinator.tickOnce();

    expect(api.getAccountEncryptionMode).not.toHaveBeenCalled();
    expect(fetcher.fetch).not.toHaveBeenCalled();
    expect(switchBeforeTurn).not.toHaveBeenCalled();
    expect(recordDiagnostic).toHaveBeenCalledWith({
      event: 'quota_work_deferred',
      phase: 'tick',
      reason: 'local_server_storm',
      retryAfterMs: 2_000,
    });
  });

  it('keeps active-group soft switching independent from quota persistence failures', async () => {
    const now = 1_000_000;
    const softSwitchEligibility = createSoftSwitchEligibilityFixture({
      serviceId: 'openai-codex',
      now,
    });
    const runtimeQuotaSnapshots = softSwitchEligibility.runtimeQuotaSnapshots;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;

    const activeRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'active',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: activeRecord } })),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {
        throw new Error('server timeout');
      }),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      getConnectedServiceAuthGroup: softSwitchEligibility.getConnectedServiceAuthGroup,
    } as unknown as QuotaApi;

    const snapshot: ConnectedServiceQuotaSnapshotV1 = {
      v: 1,
      serviceId: 'openai-codex',
      profileId: 'active',
      fetchedAt: now,
      staleAfterMs: 300_000,
      planLabel: 'Pro',
      accountLabel: 'user@example.com',
      meters: [
        {
          meterId: 'weekly',
          label: 'Weekly',
          used: null,
          limit: null,
          unit: 'unknown',
          utilizationPct: 95,
          remainingPct: 5,
          resetsAt: now + 60_000,
          status: 'ok',
          details: {},
        },
      ],
    };
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async (): Promise<ConnectedServiceQuotaSnapshotV1 | null> => snapshot),
    };
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      runtimeQuotaSnapshots,
      accountUsageStore: softSwitchEligibility.accountUsageStore,
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      sessionId: 'session-1',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'active',
          fallbackProfileId: 'backup',
          generation: 1,
        }]),
      },
    });

    await coordinator.tickOnce();

    expect(runtimeQuotaSnapshots.getSnapshot({
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'active',
    })).toBe(snapshot);
    expect(switchBeforeTurn).toHaveBeenCalledTimes(1);
    expect(switchBeforeTurn).toHaveBeenCalledWith({
      sessionId: 'session-1',
      serviceId: 'openai-codex',
      groupId: 'team',
      reason: 'soft_threshold',
      observedProfileId: 'active',
    });
  });

  it('fails closed after proving siblings when recipient generation apply is unavailable', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      sameAccountFanoutStrategyResolver: () => 'provider_account_id',
    });
    const registerGroupSession = (sessionId: string, pid: number) => {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'primary',
            fallbackProfileId: 'backup',
            generation: 4,
          }]),
        },
      });
    };
    registerGroupSession('source', 101);
    registerGroupSession('same-account', 102);
    registerGroupSession('different-account', 103);
    registerGroupSession('unknown-account', 104);

    coordinator.recordRuntimeAccountIdentityFromSnapshot({
      sessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'primary',
      providerAccountId: 'acct-a',
      accountLabel: null,
      observedAtMs: now,
      source: 'runtime_quota_snapshot',
      proofStrength: 'exact',
      groupGeneration: 4,
    });
    coordinator.recordRuntimeAccountIdentityFromSnapshot({
      sessionId: 'same-account',
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'primary',
      providerAccountId: 'acct-a',
      accountLabel: null,
      observedAtMs: now,
      source: 'active_account_verification',
      proofStrength: 'exact',
      groupGeneration: 4,
    });
    coordinator.recordRuntimeAccountIdentityFromSnapshot({
      sessionId: 'different-account',
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'primary',
      providerAccountId: 'acct-b',
      accountLabel: null,
      observedAtMs: now,
      source: 'active_account_verification',
      proofStrength: 'exact',
      groupGeneration: 4,
    });

    await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'primary',
      providerAccountId: 'acct-a',
      resetAtMs: null,
      reason: 'usage_limit',
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 1,
      fanoutRequests: 0,
    });

    expect(switchBeforeTurn).not.toHaveBeenCalled();
  });

  it('does not fan out through stale snapshot identity whose active profile no longer matches the group binding', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      sameAccountFanoutStrategyResolver: () => 'provider_account_id',
    });
    for (const [sessionId, pid, activeProfileId, generation] of [
      ['source', 101, 'primary', 4],
      ['stale-same-account', 102, 'runtime-current', 4],
    ] as const) {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId,
            fallbackProfileId: 'backup',
            generation,
          }]),
        },
      });
    }

    coordinator.recordRuntimeAccountIdentityFromSnapshot({
      sessionId: 'stale-same-account',
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'primary',
      providerAccountId: 'acct-a',
      accountLabel: null,
      observedAtMs: now,
      source: 'runtime_quota_snapshot',
      proofStrength: 'exact',
      groupGeneration: 4,
    });

    await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'primary',
      providerAccountId: 'acct-a',
      resetAtMs: null,
      reason: 'usage_limit',
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 0,
      fanoutRequests: 0,
    });
    expect(switchBeforeTurn).not.toHaveBeenCalled();
  });

  it('fans out runtime usage-limit reports through the exact source identity index', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      sameAccountFanoutStrategyResolver: () => 'provider_account_id',
    });
    for (const [sessionId, pid] of [['source', 501], ['same-account', 502]] as const) {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'primary',
            fallbackProfileId: 'backup',
            generation: 4,
          }]),
        },
      });
      coordinator.recordRuntimeAccountIdentityFromSnapshot({
        sessionId,
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId: 'primary',
        providerAccountId: 'acct-a',
        accountLabel: null,
        observedAtMs: now,
        source: 'runtime_quota_snapshot',
        proofStrength: 'exact',
        groupGeneration: 4,
      });
    }

    await expect(recordRuntimeUsageLimitExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'primary',
      resetAtMs: null,
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 1,
      fanoutRequests: 0,
    });
  });

  it('fans out runtime usage-limit reports through the supplied exact source account after the source session already switched', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const readRuntimeAccountIdentity = vi.fn(async (input: {
      sessionId: string;
      serviceId: string;
      groupId: string;
      profileId: string;
      expectedGroupGeneration: number | null;
    }) => {
      if (input.sessionId === 'source') {
        return {
          status: 'verified' as const,
          providerAccountId: 'acct-b',
          accountLabel: 'target@example.test',
          profileId: 'backup',
          groupId: 'team',
          groupGeneration: 4,
          proofStrength: 'exact' as const,
          source: 'runtime_identity_probe' as const,
        };
      }
      return {
        status: 'verified' as const,
        providerAccountId: 'acct-a',
        accountLabel: 'source@example.test',
        profileId: 'primary',
        groupId: 'team',
        groupGeneration: 4,
        proofStrength: 'exact' as const,
        source: 'runtime_identity_probe' as const,
      };
    });
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      sameAccountFanoutStrategyResolver: () => 'provider_account_id',
      readRuntimeAccountIdentity,
    });

    for (const [sessionId, pid] of [['source', 501], ['same-account', 502]] as const) {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: sessionId === 'source' ? 'backup' : 'primary',
            fallbackProfileId: 'backup',
            generation: 4,
          }]),
        },
      });
    }
    coordinator.recordRuntimeAccountIdentityFromSnapshot({
      sessionId: 'same-account',
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'primary',
      providerAccountId: 'acct-a',
      accountLabel: 'source@example.test',
      observedAtMs: now,
      source: 'runtime_quota_snapshot',
      proofStrength: 'exact',
      groupGeneration: 4,
    });

    await expect(recordRuntimeUsageLimitExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'primary',
      resetAtMs: null,
      sourceProviderAccountId: 'acct-a',
      sourceAccountLabel: 'source@example.test',
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 1,
      fanoutRequests: 0,
    });

    expect(readRuntimeAccountIdentity).toHaveBeenCalledTimes(1);
    expect(readRuntimeAccountIdentity).toHaveBeenCalledWith({
      sessionId: 'same-account',
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'primary',
      expectedGroupGeneration: 4,
    });
  });

  it('still consumes committed group truth when exact source account identity is unavailable for same-account attribution', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 5 }));
    const consumeCommittedAuthGroupGeneration = vi.fn(async () => ({ outcome: 'adopted_current' as const }));
    const readRuntimeAccountIdentity = vi.fn(async () => ({
      status: 'inexact' as const,
      reason: 'runtime_identity_probe_missing_exact_identity',
    }));
    const diagnostics: unknown[] = [];
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      consumeCommittedAuthGroupGeneration,
      groupSwitchCheckMinIntervalMs: 0,
      sameAccountFanoutStrategyResolver: () => 'provider_account_id',
      readRuntimeAccountIdentity,
      recordDiagnostic: (event) => diagnostics.push(event),
    });

    coordinator.registerSpawnTarget({
      pid: 601,
      sessionId: 'source',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'primary',
          fallbackProfileId: 'backup',
          generation: 4,
        }]),
      },
    });

    await expect(recordRuntimeUsageLimitExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'primary',
      resetAtMs: null,
      sourceGroupGeneration: 3,
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 0,
      fanoutRequests: 1,
    });

    expect(readRuntimeAccountIdentity).toHaveBeenCalledWith({
      sessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'primary',
      expectedGroupGeneration: 3,
    });
    // This path already carries the coordinator's immutable committed fact. Missing exact
    // provider-account proof may suppress exhaustion attribution, but it must neither reselect
    // nor prevent the current group generation from reaching the live runtime.
    expect(switchBeforeTurn).not.toHaveBeenCalled();
    expect(consumeCommittedAuthGroupGeneration).toHaveBeenCalledWith(expect.objectContaining({
      committedGeneration: expect.objectContaining({
        decisionCommittedTarget: expect.objectContaining({
          profileId: 'backup',
          generation: 2,
        }),
      }),
      sessions: [{ sessionId: 'source', activity: 'live', fromProfileId: 'primary' }],
      executionAuthority: 'runtime_recovery',
    }));
    expect(diagnostics).toContainEqual(expect.objectContaining({
      event: 'quota_work_suppressed',
      phase: 'same_account_fanout',
      reason: 'same_account_fanout_missing_source_provider_account_id',
      sessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      sourceProfileId: 'primary',
      expectedGroupGeneration: 3,
      decisionTrace: expect.objectContaining({
        proofSource: 'runtime_identity_probe',
        sourceSessionId: 'source',
        sourceProfileId: 'primary',
        expectedGroupGeneration: 3,
        proofSourcesTried: [
          'runtime_auth_failure_report',
          'runtime_identity_index',
          'runtime_identity_probe',
        ],
      }),
    }));
  });

  describe('cold-index same-account fanout persisted-identity fallback', () => {
    const buildColdFanoutHarness = (options: Readonly<{
      probe: () => Promise<RuntimeAccountIdentityProbeResult>;
      readPersistedSessionAccountIdentity?: (input: {
        sessionId: string;
        serviceId: string;
        groupId: string;
        profileId: string;
        expectedGroupGeneration: number | null;
      }) => Promise<{
        providerAccountId: string;
        serviceId: 'openai-codex';
        groupId: string | null;
        profileId: string;
        groupGeneration: number | null;
      } | null>;
    }>) => {
      const now = 1_000_000;
      const credentials = {
        token: 'happy-token',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
      } satisfies Credentials;
      const api = {
        getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
        getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
        getConnectedServiceCredentialPlain: vi.fn(async () => null),
        registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
        getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
        getConnectedServiceCredentialSealed: vi.fn(async () => null),
        registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
      } as unknown as QuotaApi;
      const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
      const readRuntimeAccountIdentity = vi.fn(options.probe);
      const readPersistedSessionAccountIdentity = options.readPersistedSessionAccountIdentity
        ? vi.fn(options.readPersistedSessionAccountIdentity)
        : undefined;
      const diagnostics: unknown[] = [];
      const coordinator = new ConnectedServiceQuotasCoordinator({
        api,
        credentials,
        quotaFetchers: [],
        now: () => now,
        randomBytes: (length: number) => randomBytes(length),
        authGroupSwitchCoordinator: { switchBeforeTurn },
        groupSwitchCheckMinIntervalMs: 0,
        sameAccountFanoutStrategyResolver: () => 'provider_account_id',
        readRuntimeAccountIdentity,
        ...(readPersistedSessionAccountIdentity ? { readPersistedSessionAccountIdentity } : {}),
        recordDiagnostic: (event) => diagnostics.push(event),
      });
      // Register source + a COLD sibling (no recordRuntimeAccountIdentityFromSnapshot ⇒ index is cold
      // for the sibling, so it flows through the cold reconcile path — the post-restart scenario).
      for (const [sessionId, pid] of [['source', 701], ['same-account', 702]] as const) {
        coordinator.registerSpawnTarget({
          pid,
          sessionId,
          connectedServicesBindingsRaw: {
            v: 1,
            bindingsByServiceId: {
              'openai-codex': { source: 'connected', selection: 'group', groupId: 'team' },
            },
          },
          connectedServiceSelectionsEnv: {
            [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
              kind: 'group',
              serviceId: 'openai-codex',
              groupId: 'team',
              activeProfileId: 'primary',
              fallbackProfileId: 'backup',
              generation: 4,
            }]),
          },
        });
      }
      return { coordinator, switchBeforeTurn, diagnostics, readPersistedSessionAccountIdentity, now };
    };

    it('retains a cold sibling via its persisted materialization identity when the live probe is inexact', async () => {
      const harness = buildColdFanoutHarness({
        probe: async () => ({ status: 'inexact', reason: 'runtime_identity_probe_missing_exact_identity' }),
        readPersistedSessionAccountIdentity: async () => ({
          providerAccountId: 'acct-a',
          serviceId: 'openai-codex',
          groupId: 'team',
          profileId: 'primary',
          groupGeneration: 4,
        }),
      });

      await expect(recordAccountExhaustionAndFanoutForTest(harness.coordinator, {
        sourceSessionId: 'source',
        serviceId: 'openai-codex',
        groupId: 'team',
        exhaustedProfileId: 'primary',
        providerAccountId: 'acct-a',
        resetAtMs: null,
        reason: 'usage_limit',
      })).resolves.toEqual({ status: 'recorded', fanoutCandidates: 1, fanoutRequests: 0 });
      expect(harness.diagnostics).toContainEqual(expect.objectContaining({
        event: 'quota_work_deferred',
        phase: 'same_account_fanout',
        reason: 'same_account_fanout_retained_via_persisted_materialization_identity',
        decisionTrace: expect.objectContaining({ proofSource: 'persisted_materialization_identity' }),
      }));
    });

    it('still suppresses a cold sibling when the live probe VERIFIES a different account, even if persisted identity matches', async () => {
      const harness = buildColdFanoutHarness({
        probe: async () => ({
          status: 'verified',
          strategy: 'provider_account_id',
          providerAccountId: 'acct-b',
          proofStrength: 'exact',
          source: 'runtime_identity_probe',
          profileId: 'primary',
          groupId: 'team',
          groupGeneration: 4,
        }),
        readPersistedSessionAccountIdentity: async () => ({
          providerAccountId: 'acct-a',
          serviceId: 'openai-codex',
          groupId: 'team',
          profileId: 'primary',
          groupGeneration: 4,
        }),
      });

      await expect(recordAccountExhaustionAndFanoutForTest(harness.coordinator, {
        sourceSessionId: 'source',
        serviceId: 'openai-codex',
        groupId: 'team',
        exhaustedProfileId: 'primary',
        providerAccountId: 'acct-a',
        resetAtMs: null,
        reason: 'usage_limit',
      })).resolves.toEqual({ status: 'recorded', fanoutCandidates: 0, fanoutRequests: 0 });

      expect(harness.switchBeforeTurn).not.toHaveBeenCalled();
      expect(harness.readPersistedSessionAccountIdentity).not.toHaveBeenCalled();
      expect(harness.diagnostics).toContainEqual(expect.objectContaining({
        reason: 'runtime_identity_probe_account_mismatch',
      }));
    });

    it('suppresses a cold sibling with proofSourcesTried when neither probe nor persisted identity proves the account', async () => {
      const harness = buildColdFanoutHarness({
        probe: async () => ({ status: 'inexact', reason: 'runtime_identity_probe_missing_exact_identity' }),
        readPersistedSessionAccountIdentity: async () => null,
      });

      await expect(recordAccountExhaustionAndFanoutForTest(harness.coordinator, {
        sourceSessionId: 'source',
        serviceId: 'openai-codex',
        groupId: 'team',
        exhaustedProfileId: 'primary',
        providerAccountId: 'acct-a',
        resetAtMs: null,
        reason: 'usage_limit',
      })).resolves.toEqual({ status: 'recorded', fanoutCandidates: 0, fanoutRequests: 0 });

      expect(harness.switchBeforeTurn).not.toHaveBeenCalled();
      expect(harness.readPersistedSessionAccountIdentity).toHaveBeenCalledOnce();
      expect(harness.diagnostics).toContainEqual(expect.objectContaining({
        event: 'quota_work_suppressed',
        reason: 'runtime_identity_probe_missing_exact_identity',
        decisionTrace: expect.objectContaining({
          proofSourcesTried: ['runtime_identity_probe', 'persisted_materialization_identity'],
        }),
      }));
    });
  });

  it('applies warmed direct-live-capable same-account siblings immediately when runtime reconciliation reports an active provider turn', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const readRuntimeAccountIdentity = vi.fn(async () => ({
      status: 'verified' as const,
      providerAccountId: 'acct-a',
      accountLabel: 'same@example.com',
      proofStrength: 'exact' as const,
      source: 'runtime_identity_probe' as const,
      runtime: {
        inProviderTurn: true,
        safeToApply: false,
      },
    }));
    const diagnostics: unknown[] = [];
    const coordinatorParams = {
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      sameAccountFanoutStrategyResolver: () => 'provider_account_id' as const,
      runtimeAuthApplyCapabilityResolver: (input: Readonly<{
        sourceSessionId: string;
        targetSessionId?: string;
      }>) => input.targetSessionId === 'same-account'
        ? directLiveExternalTokenInjectionCapability
        : { directLiveHotAuth: 'unsupported' },
      readRuntimeAccountIdentity,
      recordDiagnostic: (event: unknown) => diagnostics.push(event),
    } satisfies ConstructorParameters<typeof ConnectedServiceQuotasCoordinator>[0] & {
      readRuntimeAccountIdentity: typeof readRuntimeAccountIdentity;
    };
    const coordinator = new ConnectedServiceQuotasCoordinator(coordinatorParams);
    for (const [sessionId, pid] of [['source', 491], ['same-account', 492]] as const) {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'primary',
            fallbackProfileId: 'backup',
            generation: 4,
          }]),
        },
      });
      coordinator.recordRuntimeAccountIdentityFromSnapshot({
        sessionId,
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId: 'primary',
        providerAccountId: 'acct-a',
        accountLabel: null,
        observedAtMs: now,
        source: 'active_account_verification',
        proofStrength: 'exact',
        groupGeneration: 4,
      });
    }

    await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'primary',
      providerAccountId: 'acct-a',
      resetAtMs: null,
      reason: 'usage_limit',
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 1,
      fanoutRequests: 0,
    });

    expect(readRuntimeAccountIdentity).toHaveBeenCalledTimes(1);
    expect(readRuntimeAccountIdentity).toHaveBeenCalledWith({
      sessionId: 'same-account',
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'primary',
      expectedGroupGeneration: 4,
    });
    expect(switchBeforeTurn).not.toHaveBeenCalled();
    expect(diagnostics).not.toContainEqual(expect.objectContaining({
      event: 'quota_work_deferred',
      phase: 'same_account_fanout',
      reason: 'same_account_fanout_candidate_deferred_until_turn_boundary',
    }));
  });

  it('fans out a broker-indirection (daemon-authoritative) sibling WITHOUT a live probe instead of silently stranding it', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    // The opencode/pi runtime cannot answer the identity probe — a live probe would return the
    // stranding `unsupported_session_runtime_method`. The daemon's indexed identity is authoritative.
    const readRuntimeAccountIdentity = vi.fn(async () => ({
      status: 'unavailable' as const,
      reason: 'unsupported_session_runtime_method',
    }));
    const diagnostics: unknown[] = [];
    const coordinatorParams = {
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      sameAccountFanoutStrategyResolver: () => 'provider_account_id' as const,
      runtimeAuthApplyCapabilityResolver: (input: Readonly<{
        sourceSessionId: string;
        targetSessionId?: string;
      }>) => input.targetSessionId === 'same-account'
        ? brokerSelectionIndirectionCapability
        : { directLiveHotAuth: 'unsupported' as const },
      readRuntimeAccountIdentity,
      recordDiagnostic: (event: unknown) => diagnostics.push(event),
    } satisfies ConstructorParameters<typeof ConnectedServiceQuotasCoordinator>[0] & {
      readRuntimeAccountIdentity: typeof readRuntimeAccountIdentity;
    };
    const coordinator = new ConnectedServiceQuotasCoordinator(coordinatorParams);
    for (const [sessionId, pid] of [['source', 591], ['same-account', 592]] as const) {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'primary',
            fallbackProfileId: 'backup',
            generation: 4,
          }]),
        },
      });
      coordinator.recordRuntimeAccountIdentityFromSnapshot({
        sessionId,
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId: 'primary',
        providerAccountId: 'acct-a',
        accountLabel: null,
        observedAtMs: now,
        source: 'active_account_verification',
        proofStrength: 'exact',
        groupGeneration: 4,
      });
    }

    await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'primary',
      providerAccountId: 'acct-a',
      resetAtMs: null,
      reason: 'usage_limit',
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 1,
      fanoutRequests: 0,
    });

    // The daemon-authoritative candidate is switched (cross-account applied via broker), NOT stranded,
    // and its runtime is never probed for identity.
    expect(readRuntimeAccountIdentity).not.toHaveBeenCalled();
    expect(switchBeforeTurn).not.toHaveBeenCalled();
    expect(diagnostics).not.toContainEqual(expect.objectContaining({
      event: 'quota_work_suppressed',
      reason: 'unsupported_session_runtime_method',
    }));
  });

  it('seeds exact runtime account identity from connected-service spawn selection before quota snapshots arrive', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 5 }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      sameAccountFanoutStrategyResolver: () => 'provider_account_id',
    });
    const registerGroupSession = (sessionId: string, pid: number, providerAccountId: string) => {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'primary',
            fallbackProfileId: 'backup',
            generation: 4,
          }]),
        },
        runtimeAccountIdentitySelections: [{
          serviceId: 'openai-codex',
          profileId: 'primary',
          groupId: 'team',
          groupGeneration: 4,
          source: 'spawn_selection',
          record: buildConnectedServiceCredentialRecord({
            now,
            serviceId: 'openai-codex',
            profileId: 'primary',
            kind: 'oauth',
            expiresAt: now + 60_000,
            oauth: {
              accessToken: 'access',
              refreshToken: 'refresh',
              idToken: null,
              scope: null,
              tokenType: null,
              providerAccountId,
              providerEmail: `${sessionId}@example.com`,
            },
          }),
        }],
      } as Parameters<ConnectedServiceQuotasCoordinator['registerSpawnTarget']>[0] & {
        runtimeAccountIdentitySelections: ReadonlyArray<unknown>;
      });
    };

    registerGroupSession('source', 501, 'acct-a');
    registerGroupSession('same-account', 502, 'acct-a');
    registerGroupSession('different-account', 503, 'acct-b');

    await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'primary',
      providerAccountId: 'acct-a',
      resetAtMs: null,
      reason: 'usage_limit',
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 1,
      fanoutRequests: 0,
    });

    expect(switchBeforeTurn).not.toHaveBeenCalled();
  });

  it('seeds exact runtime account identity from direct registry spawn selection writes', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const runtimeRegistry = new ConnectedServiceRuntimeRegistry({ nowMs: () => now });
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 5 }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      sameAccountFanoutStrategyResolver: () => 'provider_account_id',
      runtimeRegistry,
    });
    const registerGroupSession = (sessionId: string, pid: number, providerAccountId: string) => {
      runtimeRegistry.registerTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'primary',
            fallbackProfileId: 'backup',
            generation: 4,
          }]),
        },
        runtimeAccountIdentitySelections: [{
          serviceId: 'openai-codex',
          profileId: 'primary',
          groupId: 'team',
          groupGeneration: 4,
          source: 'spawn_selection',
          providerAccountId,
          accountLabel: `${sessionId}@example.com`,
        }],
      });
    };

    registerGroupSession('source', 511, 'acct-a');
    registerGroupSession('same-account', 512, 'acct-a');
    registerGroupSession('different-account', 513, 'acct-b');

    await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'primary',
      providerAccountId: 'acct-a',
      resetAtMs: null,
      reason: 'usage_limit',
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 1,
      fanoutRequests: 0,
    });

    expect(switchBeforeTurn).not.toHaveBeenCalled();
  });

  it('keeps exact hot-apply runtime identity authoritative when a group session spawn env still names the previous profile', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 6 }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      sameAccountFanoutStrategyResolver: () => 'provider_account_id',
    });
    const registerGroupSession = (input: Readonly<{
      sessionId: string;
      pid: number;
      runtimeProfileId?: string;
      providerAccountId?: string;
    }>) => {
      coordinator.registerSpawnTarget({
        pid: input.pid,
        sessionId: input.sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'stale-profile',
            fallbackProfileId: 'backup',
            generation: 4,
          }]),
        },
        ...(input.runtimeProfileId && input.providerAccountId
          ? {
              runtimeAccountIdentitySelections: [{
                serviceId: 'openai-codex',
                profileId: input.runtimeProfileId,
                groupId: 'team',
                groupGeneration: 4,
                source: 'codex_live_auth_apply',
                record: buildConnectedServiceCredentialRecord({
                  now,
                  serviceId: 'openai-codex',
                  profileId: input.runtimeProfileId,
                  kind: 'oauth',
                  expiresAt: now + 60_000,
                  oauth: {
                    accessToken: 'access',
                    refreshToken: 'refresh',
                    idToken: null,
                    scope: null,
                    tokenType: null,
                    providerAccountId: input.providerAccountId,
                    providerEmail: `${input.sessionId}@example.com`,
                  },
                }),
              }],
            }
          : {}),
      } as Parameters<ConnectedServiceQuotasCoordinator['registerSpawnTarget']>[0] & {
        runtimeAccountIdentitySelections?: ReadonlyArray<unknown>;
      });
    };

    registerGroupSession({ sessionId: 'source', pid: 531 });
    registerGroupSession({
      sessionId: 'same-account',
      pid: 532,
      runtimeProfileId: 'runtime-current',
      providerAccountId: 'acct-a',
    });

    await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'stale-profile',
      providerAccountId: 'acct-a',
      resetAtMs: null,
      reason: 'usage_limit',
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 1,
      fanoutRequests: 0,
    });

    expect(switchBeforeTurn).not.toHaveBeenCalled();
  });

  it('fails closed when provisional spawn identity cannot be re-proven by live runtime identity', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 5 }));
    const readRuntimeAccountIdentity = vi.fn(async () => ({
      status: 'unavailable' as const,
      reason: 'runtime_state_unavailable',
    }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      sameAccountFanoutStrategyResolver: () => 'provider_account_id',
      readRuntimeAccountIdentity,
    });
    const registerProvisionalGroupSession = (sessionId: string, pid: number, providerAccountId: string) => {
      coordinator.registerSpawnTarget({
        pid,
        sessionId: `spawn-${sessionId}`,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'primary',
            fallbackProfileId: 'backup',
            generation: 4,
          }]),
        },
        runtimeAccountIdentitySelections: [{
          serviceId: 'openai-codex',
          profileId: 'primary',
          groupId: 'team',
          groupGeneration: 4,
          source: 'spawn_selection',
          record: buildConnectedServiceCredentialRecord({
            now,
            serviceId: 'openai-codex',
            profileId: 'primary',
            kind: 'oauth',
            expiresAt: now + 60_000,
            oauth: {
              accessToken: 'access',
              refreshToken: 'refresh',
              idToken: null,
              scope: null,
              tokenType: null,
              providerAccountId,
              providerEmail: `${sessionId}@example.com`,
            },
          }),
        }],
      } as Parameters<ConnectedServiceQuotasCoordinator['registerSpawnTarget']>[0] & {
        runtimeAccountIdentitySelections: ReadonlyArray<unknown>;
      });
      coordinator.updateSpawnTargetSessionId({ pid, sessionId });
    };

    registerProvisionalGroupSession('source', 511, 'acct-a');
    registerProvisionalGroupSession('same-account', 512, 'acct-a');

    await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'primary',
      providerAccountId: 'acct-a',
      resetAtMs: null,
      reason: 'usage_limit',
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 0,
      fanoutRequests: 0,
    });

    expect(readRuntimeAccountIdentity).toHaveBeenCalledWith({
      sessionId: 'same-account',
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'primary',
      expectedGroupGeneration: 4,
    });
    expect(switchBeforeTurn).not.toHaveBeenCalled();
  });

  it('suppresses warmed same-account fanout when live runtime proof throws, is inexact, or mismatches', async () => {
    const cases = [
      {
        name: 'throws',
        read: async () => {
          throw new Error('runtime identity unavailable');
        },
      },
      {
        name: 'inexact',
        read: async () => ({
          status: 'inexact' as const,
          reason: 'label_only',
          runtime: { inProviderTurn: false, safeToApply: true },
        }),
      },
      {
        name: 'mismatch',
        read: async () => ({
          status: 'verified' as const,
          providerAccountId: 'acct-b',
          proofStrength: 'exact' as const,
          source: 'runtime_identity_probe' as const,
        }),
      },
    ] as const;

    for (const testCase of cases) {
      const now = 1_000_000;
      const credentials = {
        token: 'happy-token',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
      } satisfies Credentials;
      const api = {
        getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
        getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
        getConnectedServiceCredentialPlain: vi.fn(async () => null),
        getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
        getConnectedServiceCredentialSealed: vi.fn(async () => null),
      } as unknown as QuotaApi;
      const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 5 }));
      const readRuntimeAccountIdentity = vi.fn(testCase.read);
      const coordinator = new ConnectedServiceQuotasCoordinator({
        api,
        credentials,
        quotaFetchers: [],
        now: () => now,
        randomBytes: (length: number) => randomBytes(length),
        authGroupSwitchCoordinator: { switchBeforeTurn },
        groupSwitchCheckMinIntervalMs: 0,
        sameAccountFanoutStrategyResolver: () => 'provider_account_id',
        readRuntimeAccountIdentity,
      });
      for (const [sessionId, pid] of [['source', 521], ['same-account', 522]] as const) {
        coordinator.registerSpawnTarget({
          pid,
          sessionId: `${testCase.name}-${sessionId}`,
          connectedServicesBindingsRaw: {
            v: 1,
            bindingsByServiceId: {
              'openai-codex': {
                source: 'connected',
                selection: 'group',
                groupId: 'team',
              },
            },
          },
          connectedServiceSelectionsEnv: {
            [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
              kind: 'group',
              serviceId: 'openai-codex',
              groupId: 'team',
              activeProfileId: 'primary',
              fallbackProfileId: 'backup',
              generation: 4,
            }]),
          },
        });
      }
      coordinator.recordRuntimeAccountIdentityFromSnapshot({
        sessionId: `${testCase.name}-same-account`,
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId: 'primary',
        providerAccountId: 'acct-a',
        accountLabel: null,
        observedAtMs: now,
        source: 'active_account_verification',
        proofStrength: 'exact',
        groupGeneration: 4,
      });

      await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
        sourceSessionId: `${testCase.name}-source`,
        serviceId: 'openai-codex',
        groupId: 'team',
        exhaustedProfileId: 'primary',
        providerAccountId: 'acct-a',
        resetAtMs: null,
        reason: 'usage_limit',
      })).resolves.toEqual({
        status: 'recorded',
        fanoutCandidates: 0,
        fanoutRequests: 0,
      });

      expect(readRuntimeAccountIdentity).toHaveBeenCalledWith({
        sessionId: `${testCase.name}-same-account`,
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId: 'primary',
        expectedGroupGeneration: 4,
      });
      expect(switchBeforeTurn).not.toHaveBeenCalled();
    }
  });

  it('reconciles cold active same-group siblings through runtime identity before declaring no fanout target', async () => {
    const now = 1_000_000;
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 5 }));
    const readRuntimeAccountIdentity = vi.fn(async ({ sessionId }: { sessionId: string }) => {
      if (sessionId === 'same-account') {
        return {
          status: 'verified' as const,
          providerAccountId: 'acct-a',
          accountLabel: 'same@example.com',
          proofStrength: 'exact' as const,
          source: 'runtime_identity_probe' as const,
          runtime: {
            inProviderTurn: true,
            safeToApply: false,
          },
        };
      }
      return {
        status: 'verified' as const,
        providerAccountId: 'acct-b',
        accountLabel: 'different@example.com',
        proofStrength: 'exact' as const,
        source: 'runtime_identity_probe' as const,
      };
    });
    const diagnostics: unknown[] = [];
    const coordinatorParams = {
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      sameAccountFanoutStrategyResolver: () => 'provider_account_id' as const,
      runtimeAuthApplyCapabilityResolver: () => ({
        directLiveHotAuth: directLiveExternalTokenInjectionCapability.directLiveHotAuth,
      }),
      readRuntimeAccountIdentity,
      recordDiagnostic: (event: unknown) => diagnostics.push(event),
    } satisfies ConstructorParameters<typeof ConnectedServiceQuotasCoordinator>[0] & {
      readRuntimeAccountIdentity: typeof readRuntimeAccountIdentity;
    };
    const coordinator = new ConnectedServiceQuotasCoordinator(coordinatorParams);
    for (const [sessionId, pid] of [['source', 511], ['same-account', 512], ['different-account', 513]] as const) {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'primary',
            fallbackProfileId: 'backup',
            generation: 4,
          }]),
        },
      });
    }

    await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'primary',
      providerAccountId: 'acct-a',
      resetAtMs: null,
      reason: 'usage_limit',
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 1,
      fanoutRequests: 0,
    });

    expect(readRuntimeAccountIdentity).toHaveBeenCalledTimes(2);
    expect(readRuntimeAccountIdentity).toHaveBeenCalledWith({
      sessionId: 'same-account',
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'primary',
      expectedGroupGeneration: 4,
    });
    expect(diagnostics).toContainEqual(expect.objectContaining({
      event: 'quota_work_suppressed',
      phase: 'same_account_fanout',
      reason: 'same_account_fanout_identity_index_cold',
      sessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      sourceProfileId: 'primary',
      expectedProviderAccountId: 'acct-a',
      expectedGroupGeneration: 4,
      decisionTrace: expect.objectContaining({
        proofSource: 'runtime_identity_index',
        sourceSessionId: 'source',
        sourceProfileId: 'primary',
        expectedGroupGeneration: 4,
      }),
    }));
    expect(diagnostics).not.toContainEqual(expect.objectContaining({
      event: 'quota_work_deferred',
      phase: 'same_account_fanout',
      reason: 'same_account_fanout_candidate_deferred_until_turn_boundary',
    }));
  });

  it('repairs stale expected profile and generation from exact runtime identity before fanout', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 338 }));
    const readRuntimeAccountIdentity = vi.fn(async () => ({
      status: 'verified' as const,
      strategy: 'provider_account_id' as const,
      providerAccountId: 'acct-a',
      accountLabel: 'same@example.com',
      proofStrength: 'exact' as const,
      source: 'runtime_identity_probe' as const,
      profileId: 'runtime-current',
      groupId: 'team',
      groupGeneration: 337,
      runtime: {
        inProviderTurn: true,
        safeToApply: false,
      },
    }));
    const diagnostics: unknown[] = [];
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      sameAccountFanoutStrategyResolver: () => 'provider_account_id',
      runtimeAuthApplyCapabilityResolver: () => ({
        directLiveHotAuth: directLiveExternalTokenInjectionCapability.directLiveHotAuth,
      }),
      readRuntimeAccountIdentity,
      recordDiagnostic: (event) => diagnostics.push(event),
    });
    for (const [sessionId, pid] of [['source', 541], ['same-account', 542]] as const) {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'stale-daemon-profile',
            fallbackProfileId: 'backup',
            generation: 4,
          }]),
        },
      });
    }

    await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'stale-daemon-profile',
      providerAccountId: 'acct-a',
      resetAtMs: null,
      reason: 'usage_limit',
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 1,
      fanoutRequests: 0,
    });

    expect(readRuntimeAccountIdentity).toHaveBeenCalledWith({
      sessionId: 'same-account',
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'stale-daemon-profile',
      expectedGroupGeneration: 4,
    });
    expect(diagnostics).toContainEqual(expect.objectContaining({
      event: 'quota_work_suppressed',
      phase: 'same_account_fanout',
      reason: 'runtime_identity_probe_stale_expected_state_reconciled',
    }));
  });

  it('suppresses stale expected-state candidates when exact runtime account identity mismatches', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 338 }));
    const readRuntimeAccountIdentity = vi.fn(async () => ({
      status: 'verified' as const,
      strategy: 'provider_account_id' as const,
      providerAccountId: 'acct-b',
      proofStrength: 'exact' as const,
      source: 'runtime_identity_probe' as const,
      profileId: 'runtime-current',
      groupId: 'team',
      groupGeneration: 337,
    }));
    const diagnostics: unknown[] = [];
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      sameAccountFanoutStrategyResolver: () => 'provider_account_id',
      readRuntimeAccountIdentity,
      recordDiagnostic: (event) => diagnostics.push(event),
    });
    for (const [sessionId, pid] of [['source', 551], ['same-account', 552]] as const) {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'stale-daemon-profile',
            fallbackProfileId: 'backup',
            generation: 4,
          }]),
        },
      });
    }

    await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'stale-daemon-profile',
      providerAccountId: 'acct-a',
      resetAtMs: null,
      reason: 'usage_limit',
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 0,
      fanoutRequests: 0,
    });

    expect(switchBeforeTurn).not.toHaveBeenCalled();
    expect(diagnostics).toContainEqual(expect.objectContaining({
      event: 'quota_work_suppressed',
      phase: 'same_account_fanout',
      reason: 'runtime_identity_probe_account_mismatch',
    }));
    expect(diagnostics).not.toContainEqual(expect.objectContaining({
      event: 'quota_work_suppressed',
      phase: 'same_account_fanout',
      reason: 'same_account_fanout_no_matching_sessions',
    }));
  });

  it.each([
    { spawnGeneration: null, unprovenSessionId: 'source' },
    { spawnGeneration: 2, unprovenSessionId: 'shared-sibling' },
  ])('uses applied registry generations after adoption from spawn generation $spawnGeneration and fails closed for $unprovenSessionId', async ({ spawnGeneration, unprovenSessionId }) => {
    const now = 1_000_000;
    const runtimeRegistry = new ConnectedServiceRuntimeRegistry({ nowMs: () => now });
    const diagnostics: unknown[] = [];
    // These server/process boundaries must remain unused: fanout consumes an existing decision.
    const unexpectedDecision = async (): Promise<never> => { throw new Error('fanout must not decide another generation'); };
    const switching = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(),
      nowMs: () => now,
      quotaFreshnessMs: 60_000,
      loadState: unexpectedDecision,
      commitSwitch: unexpectedDecision,
      applyGeneration: unexpectedDecision,
    });
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api: {
        getConnectedServiceQuotaSnapshotSealed: async () => null,
        getConnectedServiceCredentialSealed: async () => null,
      },
      credentials: { token: 'synthetic', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) } },
      quotaFetchers: [], now: () => now, randomBytes,
      runtimeRegistry,
      authGroupSwitchCoordinator: switching,
      sameAccountFanoutMinIntervalMs: 0,
      sameAccountFanoutStrategyResolver: () => 'shared_group_auth_surface',
      recordDiagnostic: (event) => diagnostics.push(event),
    });
    for (const [sessionId, pid] of [['source', 561], ['shared-sibling', 562]] as const) {
      coordinator.registerSpawnTarget({
        pid, sessionId,
        connectedServicesBindingsRaw: { v: 1, bindingsByServiceId: {
          'claude-subscription': { source: 'connected', selection: 'group', groupId: 'team' },
        } },
        connectedServiceSelectionsEnv: spawnGeneration === null ? {} : {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group', serviceId: 'claude-subscription', groupId: 'team',
            activeProfileId: 'old', fallbackProfileId: 'primary', generation: spawnGeneration,
          }]),
        },
      });
      expect(runtimeRegistry.adoptExactGroupApplicationForSession({
        sessionId, serviceId: 'claude-subscription', groupId: 'team',
        profileId: 'primary', generation: 4, credentialRevision: null,
      })?.activeBindings[0]).toMatchObject({ profileId: 'primary', generation: 4 });
    }
    const failure = {
      sourceSessionId: 'source', serviceId: 'claude-subscription', groupId: 'team',
      exhaustedProfileId: 'primary', resetAtMs: null,
      committedGeneration: buildConnectedServiceAuthGroupCommittedGenerationFact({
        decisionId: 'synthetic-hard-limit', provenance: 'hard_limit',
        decisionCommittedTarget: { serviceId: 'claude-subscription', groupId: 'team', profileId: 'backup', generation: 5 },
      }),
    } as const;
    try {
      await expect(coordinator.recordRuntimeUsageLimitExhaustionAndFanout(failure))
        .resolves.toMatchObject({ fanoutCandidates: 1 });
      expect(runtimeRegistry.adoptProviderObservedGroupAccountForSession({
        sessionId: unprovenSessionId, serviceId: 'claude-subscription', groupId: 'team',
        profileId: 'provider-observed-member', observedAtMs: now + 1,
      })?.activeBindings[0]).toMatchObject({ generation: null });
      await expect(coordinator.recordRuntimeUsageLimitExhaustionAndFanout(failure))
        .resolves.toMatchObject({ fanoutCandidates: 0 });
      expect(diagnostics).toContainEqual(expect.objectContaining({
        reason: 'registry_binding_missing_group_generation',
      }));
    } finally {
      coordinator.dispose();
    }
  });

  it('proves shared group auth-surface siblings from registry bindings without runtime probes', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 9 }));
    const readRuntimeAccountIdentity = vi.fn(async () => {
      throw new Error('shared group fanout must not runtime-probe siblings');
    });
    const diagnostics: unknown[] = [];
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      sameAccountFanoutStrategyResolver: () => 'shared_group_auth_surface',
      readRuntimeAccountIdentity,
      recordDiagnostic: (event) => diagnostics.push(event),
    });
    for (const [sessionId, pid] of [['source', 561], ['shared-sibling', 562]] as const) {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'claude-subscription': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'claude-subscription',
            groupId: 'team',
            activeProfileId: 'stale-daemon-profile',
            fallbackProfileId: 'backup',
            generation: 4,
          }]),
        },
      });
    }

    await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'claude-subscription',
      groupId: 'team',
      exhaustedProfileId: 'stale-daemon-profile',
      resetAtMs: null,
      reason: 'usage_limit',
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 1,
      fanoutRequests: 0,
    });
    expect(readRuntimeAccountIdentity).not.toHaveBeenCalled();
    expect(diagnostics).toContainEqual(expect.objectContaining({
      event: 'quota_work_suppressed',
      phase: 'same_account_fanout',
      reason: 'same_account_fanout_identity_index_cold',
      decisionTrace: expect.objectContaining({
        proofSource: 'runtime_identity_index',
        sameAccountFanoutStrategy: 'shared_group_auth_surface',
        proofKind: 'runtime_identity_index',
      }),
    }));
  });

  it('does not create a second generation consumer when durable consumption is unavailable', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({
      status: 'switched' as const,
      activeProfileId: 'backup',
      generation: 9,
    }));
    const sourceCommittedGeneration = buildConnectedServiceAuthGroupCommittedGenerationFact({
      decisionId: 'source-hard-limit-decision',
      provenance: 'hard_limit',
      decisionCommittedTarget: {
        serviceId: 'claude-subscription',
        groupId: 'team',
        profileId: 'backup',
        generation: 9,
      },
    });
    const applyCommittedGeneration = vi.fn(async (input: Readonly<{
      sessionId: string;
      serviceId: string;
      groupId: string;
      activeProfileId: string;
      generation: number;
      reason: string;
    }>) => input.sessionId === 'sibling-2' && input.generation === 9
      ? {
          status: 'superseded_after_apply' as const,
          activeProfileId: 'backup-c',
          generation: 10,
        }
      : {
          status: 'observed_generation' as const,
          activeProfileId: input.activeProfileId,
          generation: input.generation,
          mode: 'hot_apply' as const,
          providerApplication: 'applied' as const,
          verificationByServiceId: {
            'claude-subscription': {
              status: 'verified' as const,
              proofStrength: 'exact' as const,
              sharedAuthSurfaceId: 'claude-team-surface',
              source: 'shared_auth_surface',
            },
          },
        });
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn, applyCommittedGeneration },
      groupSwitchCheckMinIntervalMs: 0,
      sameAccountFanoutStrategyResolver: () => 'shared_group_auth_surface',
      readRuntimeAccountIdentity: async () => {
        throw new Error('shared group fanout must not runtime-probe siblings');
      },
    });
    for (const [index, sessionId] of ['source', 'sibling-1', 'sibling-2', 'sibling-3', 'sibling-4'].entries()) {
      coordinator.registerSpawnTarget({
        pid: 8_000 + index,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'claude-subscription': { source: 'connected', selection: 'group', groupId: 'team' },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'claude-subscription',
            groupId: 'team',
            activeProfileId: 'primary',
            fallbackProfileId: 'backup',
            generation: 8,
          }]),
        },
      });
    }

    await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'claude-subscription',
      groupId: 'team',
      exhaustedProfileId: 'primary',
      resetAtMs: null,
      reason: 'usage_limit',
      committedGeneration: sourceCommittedGeneration,
      sourceRequiresConvergence: false,
    })).resolves.toEqual({ status: 'recorded', fanoutCandidates: 4, fanoutRequests: 0 });

    expect(switchBeforeTurn).not.toHaveBeenCalled();
    expect(applyCommittedGeneration).not.toHaveBeenCalled();
  });

  it('fans out runtime usage-limit reports for shared auth surfaces without source provider account ids', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 9 }));
    const readRuntimeAccountIdentity = vi.fn(async () => {
      throw new Error('shared group fanout must not runtime-probe siblings');
    });
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      sameAccountFanoutStrategyResolver: () => 'shared_group_auth_surface',
      readRuntimeAccountIdentity,
    });
    for (const [sessionId, pid] of [['source', 571], ['shared-sibling', 572]] as const) {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'claude-subscription': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'claude-subscription',
            groupId: 'team',
            activeProfileId: 'stale-daemon-profile',
            fallbackProfileId: 'backup',
            generation: 4,
          }]),
        },
      });
    }

    await expect(recordRuntimeUsageLimitExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'claude-subscription',
      groupId: 'team',
      exhaustedProfileId: 'stale-daemon-profile',
      resetAtMs: null,
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 1,
      fanoutRequests: 0,
    });
    expect(readRuntimeAccountIdentity).not.toHaveBeenCalled();
  });

  it('uses runtime failure source generation for shared auth-surface registry fanout when the source target is absent', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 216 }));
    const readRuntimeAccountIdentity = vi.fn(async () => {
      throw new Error('shared group fanout must not runtime-probe siblings');
    });
    const diagnostics: unknown[] = [];
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      sameAccountFanoutStrategyResolver: () => 'shared_group_auth_surface',
      readRuntimeAccountIdentity,
      recordDiagnostic: (event) => diagnostics.push(event),
    });

    coordinator.registerSpawnTarget({
      pid: 572,
      sessionId: 'shared-sibling',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'claude-subscription': {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'claude-subscription',
          groupId: 'team',
          activeProfileId: 'edison_bat',
          fallbackProfileId: 'backup',
          generation: 215,
        }]),
      },
    });

    await expect(recordRuntimeUsageLimitExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source-absent-from-registry',
      serviceId: 'claude-subscription',
      groupId: 'team',
      exhaustedProfileId: 'edison_bat',
      resetAtMs: null,
      sourceGroupGeneration: 215,
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 1,
      fanoutRequests: 0,
    });
    expect(readRuntimeAccountIdentity).not.toHaveBeenCalled();
    expect(diagnostics).toContainEqual(expect.objectContaining({
      event: 'quota_work_suppressed',
      phase: 'same_account_fanout',
      reason: 'same_account_fanout_identity_index_cold',
      expectedGroupGeneration: 215,
    }));
    expect(diagnostics).not.toContainEqual(expect.objectContaining({
      event: 'quota_work_suppressed',
      phase: 'same_account_fanout',
      reason: 'registry_binding_missing_group_generation',
    }));
    expect(diagnostics).not.toContainEqual(expect.objectContaining({
      expectedProviderAccountId: '',
    }));
  });

  it('excludes shared group auth-surface siblings outside the source generation with registry diagnostics', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 9 }));
    const readRuntimeAccountIdentity = vi.fn(async () => {
      throw new Error('shared group fanout must not runtime-probe siblings');
    });
    const diagnostics: unknown[] = [];
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
      sameAccountFanoutStrategyResolver: () => 'shared_group_auth_surface',
      readRuntimeAccountIdentity,
      recordDiagnostic: (event) => diagnostics.push(event),
    });
    for (const [sessionId, pid, generation] of [['source', 581, 4], ['wrong-generation', 582, 5]] as const) {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'claude-subscription': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'claude-subscription',
            groupId: 'team',
            activeProfileId: 'stale-daemon-profile',
            fallbackProfileId: 'backup',
            generation,
          }]),
        },
      });
    }

    await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'claude-subscription',
      groupId: 'team',
      exhaustedProfileId: 'stale-daemon-profile',
      resetAtMs: null,
      reason: 'usage_limit',
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 0,
      fanoutRequests: 0,
    });

    expect(readRuntimeAccountIdentity).not.toHaveBeenCalled();
    expect(switchBeforeTurn).not.toHaveBeenCalled();
    expect(diagnostics).toContainEqual(expect.objectContaining({
      event: 'quota_work_suppressed',
      phase: 'same_account_fanout',
      reason: 'registry_binding_group_generation_mismatch',
      sessionId: 'wrong-generation',
      expectedGroupGeneration: 4,
      actualGroupGeneration: 5,
      decisionTrace: expect.objectContaining({
        proofSource: 'registry_binding',
        sameAccountFanoutStrategy: 'shared_group_auth_surface',
        proofKind: 'registry_binding',
      }),
    }));
  });

  it('applies a committed same-account generation to an exact live idle sibling', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 5 }));
    const readRuntimeAccountIdentity = vi.fn(async () => ({
      status: 'verified' as const,
      providerAccountId: 'acct-a',
      accountLabel: 'same@example.com',
      proofStrength: 'exact' as const,
      source: 'runtime_identity_probe' as const,
      runtime: {
        inProviderTurn: false,
        safeToApply: true,
      },
    }));
    const diagnostics: unknown[] = [];
    const consumeCommittedAuthGroupGeneration = vi.fn(async () => ({ outcome: 'adopted_current' as const }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      sameAccountFanoutStrategyResolver: () => 'provider_account_id',
      readRuntimeAccountIdentity,
      consumeCommittedAuthGroupGeneration,
      recordDiagnostic: (event) => diagnostics.push(event),
    });

    for (const [sessionId, pid] of [['source', 601], ['idle-sibling', 602]] as const) {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'member-a',
            fallbackProfileId: 'member-a',
            generation: 4,
          }]),
        },
      });
      coordinator.recordRuntimeAccountIdentityFromSnapshot({
        sessionId,
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId: 'member-a',
        providerAccountId: 'acct-a',
        accountLabel: null,
        observedAtMs: now,
        source: 'active_account_verification',
        proofStrength: 'exact',
        groupGeneration: 4,
      });
    }

    await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'member-a',
      providerAccountId: 'acct-a',
      resetAtMs: now + 600_000,
      reason: 'usage_limit',
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 1,
      fanoutRequests: 2,
    });

    expect(switchBeforeTurn).not.toHaveBeenCalled();
    expect(consumeCommittedAuthGroupGeneration).toHaveBeenCalledWith(expect.objectContaining({
      sessions: [
        {
          sessionId: 'idle-sibling',
          activity: 'live',
          fromProfileId: 'member-a',
        },
        {
          sessionId: 'source',
          activity: 'live',
          fromProfileId: 'member-a',
        },
      ],
    }));
    expect(diagnostics).not.toContainEqual(expect.objectContaining({
      reason: 'same_account_fanout_candidate_idle_deferred_to_next_spawn',
    }));
  });

  it('applies committed group truth to every live group member even when provider-account proof differs', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const consumeCommittedAuthGroupGeneration = vi.fn(async () => ({ outcome: 'adopted_current' as const }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn: vi.fn() },
      sameAccountFanoutStrategyResolver: () => 'provider_account_id',
      readRuntimeAccountIdentity: vi.fn(async ({ sessionId }: { sessionId: string }) => ({
        status: 'verified' as const,
        providerAccountId: sessionId === 'source' ? 'acct-old' : 'acct-other',
        accountLabel: null,
        proofStrength: 'exact' as const,
        source: 'runtime_identity_probe' as const,
        runtime: { inProviderTurn: false, safeToApply: true },
      })),
      consumeCommittedAuthGroupGeneration,
    });

    for (const [sessionId, pid, activeProfileId] of [
      ['source', 701, 'old-member'],
      ['different-account-sibling', 702, 'other-member'],
    ] as const) {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': { source: 'connected', selection: 'group', groupId: 'team' },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId,
            fallbackProfileId: activeProfileId,
            generation: 4,
          }]),
        },
      });
    }

    await recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'old-member',
      providerAccountId: 'acct-old',
      resetAtMs: now + 600_000,
      reason: 'usage_limit',
    });

    expect(consumeCommittedAuthGroupGeneration).toHaveBeenCalledWith(expect.objectContaining({
      sessions: expect.arrayContaining([
        { sessionId: 'source', activity: 'live', fromProfileId: 'old-member' },
        { sessionId: 'different-account-sibling', activity: 'live', fromProfileId: 'other-member' },
      ]),
    }));
  });

  it('does not re-evaluate member eligibility after the source commits a hard-limit generation', async () => {
    let now = 1_000_000;
    const resetAtMs = now + 600_000;
    const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
    const accountUsageStore = createProviderAccountUsageStore();
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const memberStates = new Map<string, Record<string, unknown>>([
      ['primary', {
        quotaExhaustedUntilMs: resetAtMs,
        lastFailureKind: 'usage_limit',
        lastObservedAtMs: now - 1_000,
        providerResetsAtMs: resetAtMs,
      }],
      ['backup', {
        quotaExhaustedUntilMs: resetAtMs,
        lastFailureKind: 'usage_limit',
        lastObservedAtMs: now - 1_000,
        providerResetsAtMs: resetAtMs,
      }],
    ]);
    const buildGroup = () => ({
      v: 1,
      serviceId: 'openai-codex',
      groupId: 'team',
      displayName: 'Team',
      activeProfileId: 'primary',
      generation: 4,
      runtimeStateRevision: 0,
      policy: {
        v: 1,
        autoSwitch: true,
        strategy: 'priority',
        cooldownMs: 500,
      },
      state: { v: 1 },
      members: ['primary', 'backup'].map((profileId, index) => ({
        v: 1,
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId,
        priority: index,
        enabled: true,
        state: memberStates.get(profileId) ?? {},
        createdAt: index + 1,
        updatedAt: index + 1,
      })),
      createdAt: 1,
      updatedAt: 2,
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      getConnectedServiceAuthGroup: vi.fn(async () => buildGroup()),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 5 }));
    const readRuntimeAccountIdentity = vi.fn(async () => ({
      status: 'verified' as const,
      strategy: 'provider_account_id' as const,
      providerAccountId: 'acct-a',
      proofStrength: 'exact' as const,
      source: 'runtime_identity_probe' as const,
      profileId: 'primary',
      groupId: 'team',
      groupGeneration: 4,
    }));
    const diagnostics: unknown[] = [];
    for (const profileId of ['primary', 'backup'] as const) {
      recordGroupMemberAccountUsageFixture(accountUsageStore, {
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId,
        groupGeneration: 4,
        snapshot: buildProviderAccountUsageSnapshotFixture({
          serviceId: 'openai-codex',
          groupId: 'team',
          profileId,
          groupGeneration: 4,
          now,
          remainingPct: 0,
          resetsAt: resetAtMs,
        }),
      });
    }
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      runtimeQuotaSnapshots,
      accountUsageStore,
      authGroupSwitchCoordinator: { switchBeforeTurn },
      sameAccountFanoutMinIntervalMs: 0,
      sameAccountFanoutStrategyResolver: () => 'provider_account_id',
      readRuntimeAccountIdentity,
      recordDiagnostic: (event) => diagnostics.push(event),
    });
    for (const [sessionId, pid] of [['source', 571], ['same-account', 572]] as const) {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'primary',
            fallbackProfileId: 'backup',
            generation: 4,
          }]),
        },
      });
    }
    coordinator.recordRuntimeAccountIdentityFromSnapshot({
      sessionId: 'same-account',
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'primary',
      providerAccountId: 'acct-a',
      accountLabel: null,
      observedAtMs: now,
      source: 'active_account_verification',
      proofStrength: 'exact',
      groupGeneration: 4,
    });

    await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'primary',
      providerAccountId: 'acct-a',
      resetAtMs,
      reason: 'usage_limit',
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 1,
      fanoutRequests: 0,
    });
    expect(switchBeforeTurn).not.toHaveBeenCalled();
    expect(diagnostics).not.toContainEqual(expect.objectContaining({
      reason: 'group_exhausted_no_eligible_target',
    }));
    expect(diagnostics).not.toContainEqual(expect.objectContaining({
      event: 'quota_work_suppressed',
      phase: 'same_account_fanout',
      reason: 'same_account_fanout_no_matching_sessions',
    }));

    now = resetAtMs + 1;
    memberStates.set('backup', {});

    await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'primary',
      providerAccountId: 'acct-a',
      resetAtMs: null,
      reason: 'usage_limit',
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 1,
      fanoutRequests: 0,
    });
    expect(switchBeforeTurn).not.toHaveBeenCalled();
  });

  it('suppresses same-account exhaustion fanout unless the provider strategy opts into exact account proof', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      groupSwitchCheckMinIntervalMs: 0,
    });
    for (const [sessionId, pid] of [['source', 111], ['same-account', 112]] as const) {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'primary',
            fallbackProfileId: 'backup',
            generation: 4,
          }]),
        },
      });
      coordinator.recordRuntimeAccountIdentityFromSnapshot({
        sessionId,
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId: 'primary',
        providerAccountId: 'acct-a',
        accountLabel: null,
        observedAtMs: now,
        source: 'active_account_verification',
        proofStrength: 'exact',
        groupGeneration: 4,
      });
    }

    await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'primary',
      providerAccountId: 'acct-a',
      resetAtMs: null,
      reason: 'usage_limit',
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 0,
      fanoutRequests: 0,
    });

    expect(switchBeforeTurn).not.toHaveBeenCalled();
  });

  it('invalidates a sibling runtime account identity before same-account fanout so stale proof is not reused', async () => {
    let now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      sameAccountFanoutMinIntervalMs: 0,
      sameAccountFanoutStrategyResolver: () => 'provider_account_id',
    });
    for (const [sessionId, pid] of [['source', 121], ['same-account', 122]] as const) {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'primary',
            fallbackProfileId: 'backup',
            generation: 4,
          }]),
        },
      });
    }
    coordinator.recordRuntimeAccountIdentityFromSnapshot({
      sessionId: 'same-account',
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'primary',
      providerAccountId: 'acct-a',
      accountLabel: null,
      observedAtMs: now,
      source: 'runtime_quota_snapshot',
      proofStrength: 'exact',
      groupGeneration: 4,
    });

    await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'primary',
      providerAccountId: 'acct-a',
      resetAtMs: null,
      reason: 'usage_limit',
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 1,
      fanoutRequests: 0,
    });

    now += 1_000;
    await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'primary',
      providerAccountId: 'acct-a',
      resetAtMs: null,
      reason: 'usage_limit',
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 0,
      fanoutRequests: 0,
    });
    expect(switchBeforeTurn).not.toHaveBeenCalled();
  });

  it('invalidates runtime account identity on pid transfer before same-account fanout', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      sameAccountFanoutMinIntervalMs: 0,
      sameAccountFanoutStrategyResolver: () => 'provider_account_id',
    });
    const registerGroupSession = (sessionId: string, pid: number) => {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'primary',
            fallbackProfileId: 'backup',
            generation: 4,
          }]),
        },
      });
    };
    registerGroupSession('source', 131);
    registerGroupSession('same-account', 132);
    coordinator.recordRuntimeAccountIdentityFromSnapshot({
      sessionId: 'same-account',
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'primary',
      providerAccountId: 'acct-a',
      accountLabel: null,
      observedAtMs: now,
      source: 'runtime_quota_snapshot',
      proofStrength: 'exact',
      groupGeneration: 4,
    });

    coordinator.transferPid(132, 232);

    await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'primary',
      providerAccountId: 'acct-a',
      resetAtMs: null,
      reason: 'usage_limit',
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 0,
      fanoutRequests: 0,
    });

    expect(switchBeforeTurn).not.toHaveBeenCalled();
  });

  it('coalesces duplicate same-account exhaustion fanout for the same provider account and reset bucket', async () => {
    let now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const diagnostics: unknown[] = [];
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      recordDiagnostic: (event) => diagnostics.push(event),
      sameAccountFanoutMinIntervalMs: 60_000,
      sameAccountFanoutStrategyResolver: () => 'provider_account_id',
    });
    for (const [sessionId, pid] of [['source', 201], ['same-account', 202]] as const) {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'primary',
            fallbackProfileId: 'backup',
            generation: 4,
          }]),
        },
      });
      coordinator.recordRuntimeAccountIdentityFromSnapshot({
        sessionId,
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId: 'primary',
        providerAccountId: 'acct-a',
        accountLabel: null,
        observedAtMs: now,
        source: 'active_account_verification',
        proofStrength: 'exact',
        groupGeneration: 4,
      });
    }

    await recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'primary',
      providerAccountId: 'acct-a',
      resetAtMs: 1_200_000,
      reason: 'usage_limit',
    });
    now += 10_000;
    coordinator.recordRuntimeAccountIdentityFromSnapshot({
      sessionId: 'same-account',
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'primary',
      providerAccountId: 'acct-a',
      accountLabel: null,
      observedAtMs: now,
      source: 'active_account_verification',
      proofStrength: 'exact',
      groupGeneration: 4,
    });
    await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'primary',
      providerAccountId: 'acct-a',
      resetAtMs: 1_200_001,
      reason: 'usage_limit',
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 0,
      fanoutRequests: 0,
    });

    expect(switchBeforeTurn).not.toHaveBeenCalled();
    expect(diagnostics).toContainEqual(expect.objectContaining({
      event: 'quota_work_suppressed',
      phase: 'same_account_fanout',
      reason: 'same_provider_account_exhaustion_coalesced',
    }));
  });

  it('does not coalesce a same-account exhaustion fanout until there is a proven sibling candidate', async () => {
    let now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      sameAccountFanoutMinIntervalMs: 60_000,
      sameAccountFanoutStrategyResolver: () => 'provider_account_id',
    });
    const registerGroupSession = (sessionId: string, pid: number) => {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'team',
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'team',
            activeProfileId: 'primary',
            fallbackProfileId: 'backup',
            generation: 4,
          }]),
        },
      });
    };
    registerGroupSession('source', 301);
    await expect(recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'primary',
      providerAccountId: 'acct-a',
      resetAtMs: 1_200_000,
      reason: 'usage_limit',
    })).resolves.toEqual({
      status: 'recorded',
      fanoutCandidates: 0,
      fanoutRequests: 0,
    });

    now += 10_000;
    registerGroupSession('same-account', 302);
    coordinator.recordRuntimeAccountIdentityFromSnapshot({
      sessionId: 'same-account',
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'primary',
      providerAccountId: 'acct-a',
      accountLabel: null,
      observedAtMs: now,
      source: 'active_account_verification',
      proofStrength: 'exact',
      groupGeneration: 4,
    });
    await recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source',
      serviceId: 'openai-codex',
      groupId: 'team',
      exhaustedProfileId: 'primary',
      providerAccountId: 'acct-a',
      resetAtMs: 1_200_001,
      reason: 'usage_limit',
    });

    expect(switchBeforeTurn).not.toHaveBeenCalled();
  });

  it('does not coalesce same-account exhaustion fanout across independent groups', async () => {
    let now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const switchBeforeTurn = vi.fn(async () => ({ status: 'switched' as const, activeProfileId: 'backup', generation: 2 }));
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      authGroupSwitchCoordinator: { switchBeforeTurn },
      sameAccountFanoutMinIntervalMs: 60_000,
      sameAccountFanoutStrategyResolver: () => 'provider_account_id',
    });
    const registerGroupSession = (sessionId: string, pid: number, groupId: string) => {
      coordinator.registerSpawnTarget({
        pid,
        sessionId,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId,
            },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId,
            activeProfileId: 'primary',
            fallbackProfileId: 'backup',
            generation: 4,
          }]),
        },
      });
    };
    registerGroupSession('source-a', 401, 'team-a');
    registerGroupSession('same-account-a', 402, 'team-a');
    registerGroupSession('source-b', 403, 'team-b');
    registerGroupSession('same-account-b', 404, 'team-b');
    for (const [sessionId, groupId] of [
      ['same-account-a', 'team-a'],
      ['same-account-b', 'team-b'],
    ] as const) {
      coordinator.recordRuntimeAccountIdentityFromSnapshot({
        sessionId,
        serviceId: 'openai-codex',
        groupId,
        profileId: 'primary',
        providerAccountId: 'acct-a',
        accountLabel: null,
        observedAtMs: now,
        source: 'active_account_verification',
        proofStrength: 'exact',
        groupGeneration: 4,
      });
    }

    await recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source-a',
      serviceId: 'openai-codex',
      groupId: 'team-a',
      exhaustedProfileId: 'primary',
      providerAccountId: 'acct-a',
      resetAtMs: 1_200_000,
      reason: 'usage_limit',
    });
    now += 10_000;
    await recordAccountExhaustionAndFanoutForTest(coordinator, {
      sourceSessionId: 'source-b',
      serviceId: 'openai-codex',
      groupId: 'team-b',
      exhaustedProfileId: 'primary',
      providerAccountId: 'acct-a',
      resetAtMs: 1_200_001,
      reason: 'usage_limit',
    });

    expect(switchBeforeTurn).not.toHaveBeenCalled();
  });

  it('exposes fresh quota snapshots as central quota_probe_fresh proof without account-adoption proof', () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      quotaLifecycleFreshnessMs: 60_000,
    });

    expect(coordinator.resolveQuotaProbeFreshProof({
      serviceId: 'openai-codex',
      profileId: 'backup',
      expectedAppliedIdentity: {
        serviceId: 'openai-codex',
        profileId: 'backup',
        groupId: 'team',
        groupGeneration: 8,
        providerAccountId: 'acct-provider-a',
        materialFingerprint: 'credential-fingerprint',
      },
      snapshotAppliedIdentity: {
        serviceId: 'openai-codex',
        profileId: 'backup',
        groupId: 'team',
        groupGeneration: 8,
        providerAccountId: 'acct-provider-a',
        materialFingerprint: 'credential-fingerprint',
      },
      snapshot: {
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'backup',
        fetchedAt: now - 10_000,
        staleAfterMs: 300_000,
        planLabel: null,
        accountLabel: null,
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: 10,
          limit: 100,
          unit: 'requests',
          utilizationPct: 10,
          remainingPct: 90,
          resetsAt: now + 300_000,
          status: 'ok',
          details: {},
        }],
      },
    })).toEqual({
      status: 'proof',
      proofKind: 'quota_probe_fresh',
    });
  });

  it.each(['deadline_exceeded', 'probe_unavailable'] as const)(
    'returns incomplete when the initial account-mode read fails (%s)', async (reason) => {
      vi.useFakeTimers();
      vi.setSystemTime(1_000_000);
      const fetch = vi.fn(async () => null);
      const coordinator = new ConnectedServiceQuotasCoordinator({
        api: {
          getAccountEncryptionMode: async () => 'plain',
          getAccountEncryptionModeUncached: ({ signal }: Readonly<{ signal?: AbortSignal }> = {}) => new Promise((_, reject) => {
            if (reason === 'probe_unavailable') reject(new Error('synthetic transport failure'));
            else signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
          }),
          getConnectedServiceQuotaSnapshotPlain: async () => null,
          getConnectedServiceCredentialPlain: async () => null,
          getConnectedServiceQuotaSnapshotSealed: async () => null,
          getConnectedServiceCredentialSealed: async () => null,
        },
        credentials: { token: 'synthetic', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) } },
        quotaFetchers: [{ serviceId: 'openai-codex', fetch }],
        now: () => Date.now(), randomBytes, discoveryEnabled: false,
        runtimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
      });
      const outcome = coordinator.probeGroupQuotaSnapshots({
        serviceId: 'openai-codex', groupId: 'team', profileIds: ['primary', 'backup'],
        deadlineAtMs: Date.now() + 50,
      }).then((result) => ({ result }), (error: unknown) => ({ error }));
      await vi.advanceTimersByTimeAsync(50);
      expect(await outcome).toEqual({ result: {
        status: 'incomplete', requestedProfileCount: 2, completedProfileCount: 0,
        completedProfileIds: [], reason,
      } });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it('settles an aggregate group probe when a credential read exceeds its deadline', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const getConnectedServiceCredentialPlain = vi.fn((input: Readonly<{
      profileId: string;
      signal?: AbortSignal;
    }>) => new Promise<null>((resolve) => {
      input.signal?.addEventListener('abort', () => resolve(null), { once: true });
    }));
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async () => null),
    };
    const recordDiagnostic = vi.fn();
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getAccountEncryptionModeUncached: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain,
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      getConnectedServiceAuthGroup: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => Date.now(),
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      runtimeQuotaSnapshots,
      recordDiagnostic,
    });
    const probe = coordinator.probeGroupQuotaSnapshots as unknown as (input: Readonly<{
      serviceId: 'openai-codex';
      groupId: string;
      profileIds: ReadonlyArray<string>;
      deadlineAtMs: number;
    }>) => Promise<Readonly<{
      status: 'complete' | 'incomplete';
      requestedProfileCount: number;
      completedProfileCount: number;
      completedProfileIds: ReadonlyArray<string>;
    }>>;

    const probePromise = probe.call(coordinator, {
      serviceId: 'openai-codex',
      groupId: 'team',
      profileIds: ['primary', 'backup'],
      deadlineAtMs: Date.now() + 50,
    });
    await vi.advanceTimersByTimeAsync(50);
    const outcome = await Promise.race([
      probePromise,
      Promise.resolve('still_pending' as const),
    ]);

    expect(outcome).toEqual({
      status: 'incomplete',
      requestedProfileCount: 2,
      completedProfileCount: 0,
      completedProfileIds: [],
      reason: 'deadline_exceeded',
    });
    expect(getConnectedServiceCredentialPlain).toHaveBeenCalledTimes(2);
    expect(getConnectedServiceCredentialPlain.mock.calls.every(
      ([input]) => input.signal?.aborted === true,
    )).toBe(true);
    expect(fetcher.fetch).not.toHaveBeenCalled();
    expect(recordDiagnostic).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'probe_group',
      probeOutcome: 'incomplete',
      incompleteProfileIds: ['primary', 'backup'],
    }));
  });

  it('settles an aggregate group probe when refresh-lease acquisition exceeds its deadline', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    try {
      const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
      const credentials = {
        token: 'happy-token',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
      } satisfies Credentials;
      const acquireConnectedServiceRefreshLease = vi.fn((input: Readonly<{ signal?: AbortSignal }>) => (
        new Promise<Readonly<{ acquired: boolean; leaseUntil: number }>>((resolve) => {
          input.signal?.addEventListener('abort', () => resolve({ acquired: false, leaseUntil: 0 }), { once: true });
        })
      ));
      const fetcher: ConnectedServiceQuotaFetcher = {
        serviceId: 'openai-codex',
        fetch: vi.fn(async () => null),
      };
      const api = {
        getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
        getAccountEncryptionModeUncached: vi.fn(async () => 'plain' as const),
        getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
        getConnectedServiceCredentialPlain: vi.fn(async () => null),
        getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
        getConnectedServiceCredentialSealed: vi.fn(async () => null),
        getConnectedServiceAuthGroup: vi.fn(async () => null),
        acquireConnectedServiceRefreshLease,
      } as unknown as QuotaApi;
      const coordinator = new ConnectedServiceQuotasCoordinator({
        api,
        credentials,
        quotaFetchers: [fetcher],
        now: () => Date.now(),
        randomBytes: (length: number) => randomBytes(length),
        discoveryEnabled: false,
        runtimeQuotaSnapshots,
        machineIdProvider: () => 'machine-1',
      });

      const probePromise = coordinator.probeGroupQuotaSnapshots({
        serviceId: 'openai-codex',
        groupId: 'team',
        profileIds: ['primary'],
        deadlineAtMs: Date.now() + 50,
      });
      await vi.advanceTimersByTimeAsync(50);
      const outcome = await Promise.race([
        probePromise,
        Promise.resolve('still_pending' as const),
      ]);

      expect(outcome).toEqual({
        status: 'incomplete',
        requestedProfileCount: 1,
        completedProfileCount: 0,
        completedProfileIds: [],
        reason: 'deadline_exceeded',
      });
      expect(acquireConnectedServiceRefreshLease.mock.calls[0]?.[0].signal?.aborted).toBe(true);
      expect(fetcher.fetch).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('completes a large group probe within one shared deadline using bounded concurrency', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    try {
      const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
      const credentials: Credentials = {
        token: 'happy-token',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
      };
      const profileIds = Array.from({ length: 13 }, (_, index) => `profile-${index + 1}`);
      const records = new Map(profileIds.map((profileId) => [
        profileId,
        buildConnectedServiceCredentialRecord({
          now: Date.now(),
          serviceId: 'openai-codex',
          profileId,
          kind: 'oauth',
          expiresAt: Date.now() + 60_000,
          oauth: {
            accessToken: `${profileId}-access`,
            refreshToken: `${profileId}-refresh`,
            idToken: null,
            scope: null,
            tokenType: null,
            providerAccountId: `${profileId}-account`,
            providerEmail: `${profileId}@example.com`,
          },
        }),
      ]));
      let activeFetches = 0;
      let maxActiveFetches = 0;
      const fetcher: ConnectedServiceQuotaFetcher = {
        serviceId: 'openai-codex',
        fetch: vi.fn(async ({ record }): Promise<ConnectedServiceQuotaSnapshotV1> => {
          activeFetches += 1;
          maxActiveFetches = Math.max(maxActiveFetches, activeFetches);
          try {
            await new Promise<void>((resolve) => setTimeout(resolve, 3_000));
          } finally {
            activeFetches -= 1;
          }
          return {
            v: 1,
            serviceId: 'openai-codex',
            profileId: record.profileId,
            fetchedAt: Date.now(),
            staleAfterMs: 300_000,
            planLabel: 'Pro',
            accountLabel: null,
            meters: [{
              meterId: 'weekly',
              label: 'Weekly',
              used: null,
              limit: null,
              unit: 'unknown',
              utilizationPct: 20,
              remainingPct: 80,
              resetsAt: Date.now() + 60_000,
              status: 'ok',
              details: {},
            }],
          };
        }),
      };
      const api = {
        getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
        getAccountEncryptionModeUncached: vi.fn(async () => 'plain' as const),
        getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
        getConnectedServiceCredentialPlain: vi.fn(async ({ profileId }: { profileId: string }) => ({
          content: { t: 'plain' as const, v: records.get(profileId) ?? null },
        })),
        getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
        getConnectedServiceCredentialSealed: vi.fn(async () => null),
        getConnectedServiceAuthGroup: vi.fn(async () => ({
          v: 1,
          serviceId: 'openai-codex',
          groupId: 'team',
          displayName: 'Team',
          activeProfileId: profileIds[0],
          generation: 4,
          runtimeStateRevision: 0,
          policy: {
            ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
            autoSwitch: true,
            strategy: 'priority',
          },
          state: { v: 1 },
          members: profileIds.map((profileId, index) => ({
            v: 1,
            serviceId: 'openai-codex',
            groupId: 'team',
            profileId,
            priority: index,
            enabled: true,
            state: {},
            createdAt: index + 1,
            updatedAt: index + 1,
          })),
          createdAt: 1,
          updatedAt: 2,
        })),
      } as unknown as QuotaApi;
      const recordDiagnostic = vi.fn();
      const coordinator = new ConnectedServiceQuotasCoordinator({
        api,
        credentials,
        quotaFetchers: [fetcher],
        now: () => Date.now(),
        randomBytes: (length: number) => randomBytes(length),
        discoveryEnabled: false,
        runtimeQuotaSnapshots,
        recordDiagnostic,
      });

      const probePromise = coordinator.probeGroupQuotaSnapshots({
        serviceId: 'openai-codex',
        groupId: 'team',
        profileIds,
        deadlineAtMs: Date.now() + 15_000,
      });
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(15_000);

      await expect(probePromise).resolves.toEqual({
        status: 'complete',
        requestedProfileCount: 13,
        completedProfileCount: 13,
        completedProfileIds: profileIds,
      });
      expect(fetcher.fetch).toHaveBeenCalledTimes(13);
      expect(maxActiveFetches).toBeGreaterThan(1);
      expect(maxActiveFetches).toBeLessThanOrEqual(4);
      expect(recordDiagnostic).toHaveBeenCalledWith(expect.objectContaining({
        phase: 'probe_group',
        probeOutcome: 'complete',
        activeProfileId: profileIds[0],
        sourceProfileId: profileIds[0],
        sourceRemainingPercent: 80,
      }));
    } finally {
      vi.useRealTimers();
    }
  });

  it('probes requested group member quota snapshots for pre-turn selection', async () => {
    const now = 1_000_000;
    const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };

    const primaryRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'primary-access',
        refreshToken: 'primary-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'primary-acct',
        providerEmail: 'primary@example.com',
      },
    });
    const backupRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'backup-access',
        refreshToken: 'backup-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'backup-acct',
        providerEmail: 'backup@example.com',
      },
    });
    const records = new Map([
      ['primary', primaryRecord],
      ['backup', backupRecord],
    ]);

    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async ({ profileId }: { profileId: string }) => ({
        content: { t: 'plain' as const, v: records.get(profileId) ?? null },
      })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      getConnectedServiceAuthGroup: vi.fn(async () => ({
        v: 1,
        serviceId: 'openai-codex',
        groupId: 'team',
        displayName: 'Team',
        activeProfileId: 'primary',
        generation: 4,
        policy: {
          ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
          autoSwitch: true,
          strategy: 'priority',
        },
        state: { v: 1 },
        members: ['primary', 'backup'].map((profileId, index) => ({
          v: 1,
          serviceId: 'openai-codex',
          groupId: 'team',
          profileId,
          priority: index,
          enabled: true,
          state: {},
          createdAt: index + 1,
          updatedAt: index + 1,
        })),
        createdAt: 1,
        updatedAt: 2,
      })),
    } as unknown as QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record }): Promise<ConnectedServiceQuotaSnapshotV1 | null> => {
        const profileId = record.profileId;
        return {
          v: 1,
          serviceId: 'openai-codex',
          profileId,
          fetchedAt: now,
          staleAfterMs: 300_000,
          planLabel: 'Pro',
          accountLabel: null,
          meters: [
            {
              meterId: 'weekly',
              label: 'Weekly',
              used: null,
              limit: null,
              unit: 'unknown',
              utilizationPct: profileId === 'primary' ? 95 : 20,
              remainingPct: profileId === 'primary' ? 5 : 80,
              resetsAt: now + 60_000,
              status: 'ok',
              details: {},
            },
          ],
        };
      }),
    };

    const accountUsageStore = createProviderAccountUsageStore();
    const accountUsagePersistence = {
      recordInBandSnapshot: vi.fn(async () => ({ status: 'enqueued' as const, enqueue: 'accepted' as const })),
    };
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      runtimeQuotaSnapshots,
      accountUsageStore,
      accountUsagePersistence,
    });
    const probeGroupQuotaSnapshots = (coordinator as unknown as {
      probeGroupQuotaSnapshots?: (input: Readonly<{
        serviceId: 'openai-codex';
        groupId: string;
        profileIds: ReadonlyArray<string>;
      }>) => Promise<void>;
    }).probeGroupQuotaSnapshots;

    expect(typeof probeGroupQuotaSnapshots).toBe('function');
    if (typeof probeGroupQuotaSnapshots !== 'function') return;

    await probeGroupQuotaSnapshots.call(coordinator, {
      serviceId: 'openai-codex',
      groupId: 'team',
      profileIds: ['primary', 'backup'],
    });

    expect(fetcher.fetch).toHaveBeenCalledTimes(2);
    expect(runtimeQuotaSnapshots.buildMemberStates({
      serviceId: 'openai-codex',
      groupId: 'team',
      capturedAtMs: now,
    }).get('backup')?.quotaSnapshot?.effectiveRemainingPercent).toBe(80);
    await coordinator.flushInBandQuotaPersistence(2_000);
    expect(accountUsagePersistence.recordInBandSnapshot).toHaveBeenCalled();
    expect(accountUsageStore.resolveBySource({
      serviceId: 'openai-codex',
      profileId: 'backup',
      bindingKind: 'group_member',
      groupId: 'team',
      groupGeneration: 4,
    })).toEqual(expect.objectContaining({
      accountLabel: null,
      recordId: expect.any(String),
    }));
  });

  it.each([
    { name: 'matching fresh probe after cooldown', limitId: 'weekly', ageMs: 0, failureAgeMs: 10_000, clears: true },
    { name: 'different quota window', limitId: 'daily', ageMs: 0, failureAgeMs: 10_000, clears: false },
    { name: 'stale quota probe', limitId: 'weekly', ageMs: 60_000, failureAgeMs: 100_000, clears: false },
    { name: 'probe during limiter cooldown', limitId: 'weekly', ageMs: 0, failureAgeMs: 499, clears: false },
  ])('clears persisted member quota blockers only for $name', async ({ limitId, ageMs, failureAgeMs, clears }) => {
    const now = 1_000_000;
    const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'backup-access',
        refreshToken: 'backup-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'backup-acct',
        providerEmail: 'backup@example.com',
      },
    });
    const group = {
      v: 1,
      serviceId: 'openai-codex',
      groupId: 'team',
      displayName: 'Team',
      activeProfileId: 'primary',
      generation: 4,
      runtimeStateRevision: 0,
      policy: {
        ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
        autoSwitch: true,
        strategy: 'priority',
        cooldownMs: 500,
      },
      state: { v: 1 },
      members: [
        {
          v: 1,
          serviceId: 'openai-codex',
          groupId: 'team',
          profileId: 'backup',
          priority: 1,
          enabled: true,
          state: {
            quotaExhaustedUntilMs: now + 500_000,
            lastFailureKind: 'usage_limit',
            lastFailureProviderLimitId: limitId,
            lastObservedAtMs: now - failureAgeMs,
            providerResetsAtMs: now + 500_000,
          },
          createdAt: 1,
          updatedAt: 2,
        },
      ],
      createdAt: 1,
      updatedAt: 2,
    } as const;
    type RuntimeStatePatchCall = Readonly<{
      serviceId: 'openai-codex';
      groupId: string;
      expectedGeneration: number;
      memberStates: ReadonlyArray<Readonly<{
        profileId: string;
        state: Record<string, unknown>;
      }>>;
    }>;
    const updateConnectedServiceAuthGroupRuntimeState = vi.fn(async (_patch: RuntimeStatePatchCall) => group);
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      getConnectedServiceAuthGroup: vi.fn(async () => group),
      updateConnectedServiceAuthGroupRuntimeState,
    } as unknown as QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now - ageMs,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: null,
        meters: [
          {
            meterId: 'weekly',
            providerLimitId: 'weekly',
            label: 'Weekly',
            used: null,
            limit: null,
            unit: 'unknown',
            utilizationPct: 20,
            remainingPct: 80,
            resetsAt: now + 60_000,
            status: 'ok',
            details: {},
          },
        ],
      })),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      runtimeQuotaSnapshots,
      quotaLifecycleFreshnessMs: 60_000,
    });
    const probeGroupQuotaSnapshots = (coordinator as unknown as {
      probeGroupQuotaSnapshots?: (input: Readonly<{
        serviceId: 'openai-codex';
        groupId: string;
        profileIds: ReadonlyArray<string>;
      }>) => Promise<void>;
    }).probeGroupQuotaSnapshots;

    expect(typeof probeGroupQuotaSnapshots).toBe('function');
    if (typeof probeGroupQuotaSnapshots !== 'function') return;

    await probeGroupQuotaSnapshots.call(coordinator, {
      serviceId: 'openai-codex',
      groupId: 'team',
      profileIds: ['backup'],
    });

    expect(updateConnectedServiceAuthGroupRuntimeState).toHaveBeenCalledTimes(clears ? 1 : 0);
    if (!clears) return;
    const patch = updateConnectedServiceAuthGroupRuntimeState.mock.calls[0]?.[0];
    expect(patch).toEqual(expect.objectContaining({
      serviceId: 'openai-codex',
      groupId: 'team',
      expectedGeneration: 4,
    }));
    const memberState = patch?.memberStates?.[0]?.state as Record<string, unknown> | undefined;
    expect(memberState?.quotaExhaustedUntilMs).toBeUndefined();
    expect(memberState?.lastFailureKind).toBeUndefined();
    // Fresh usable matching quota supersedes the stale reset marker together with the
    // quota blocker; retaining it would let old quota state influence later selection.
    expect(memberState?.providerResetsAtMs).toBeUndefined();
    expect(memberState?.lastObservedAtMs).toBeUndefined();
    expect(memberState?.lastFailureProviderLimitId).toBeUndefined();
  });

  it('does not emit quota lifecycle transitions from probe state', async () => {
    const now = Date.parse('2026-06-11T10:00:00.000Z');
    const resetAtMs = now + 500_000;
    const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const buildRecord = (profileId: string) => buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId,
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: `${profileId}-access`,
        refreshToken: `${profileId}-refresh`,
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: `${profileId}-acct`,
        providerEmail: `${profileId}@example.com`,
      },
    });
    const records = new Map([
      ['primary', buildRecord('primary')],
      ['backup', buildRecord('backup')],
    ]);

    type MutableMemberState = Record<string, unknown>;
    const memberStates = new Map<string, MutableMemberState>([
      ['primary', {
        quotaExhaustedUntilMs: resetAtMs,
        lastFailureKind: 'usage_limit',
        lastObservedAtMs: now - 10_000,
        providerResetsAtMs: resetAtMs,
      }],
      ['backup', {
        quotaExhaustedUntilMs: resetAtMs,
        lastFailureKind: 'usage_limit',
        lastObservedAtMs: now - 10_000,
        providerResetsAtMs: resetAtMs,
      }],
    ]);
    const buildGroup = () => ({
      v: 1,
      serviceId: 'openai-codex',
      groupId: 'team',
      displayName: 'Team',
      activeProfileId: 'primary',
      generation: 4,
      runtimeStateRevision: 0,
      policy: {
        ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
        autoSwitch: true,
        strategy: 'priority',
        cooldownMs: 500,
      },
      state: { v: 1 },
      members: ['primary', 'backup'].map((profileId, index) => ({
        v: 1,
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId,
        priority: index,
        enabled: true,
        state: memberStates.get(profileId) ?? {},
        createdAt: 1,
        updatedAt: 2,
      })),
      createdAt: 1,
      updatedAt: 2,
    });
    const updateConnectedServiceAuthGroupRuntimeState = vi.fn(async (patch: Readonly<{
      memberStates: ReadonlyArray<Readonly<{ profileId: string; state: Record<string, unknown> }>>;
    }>) => {
      for (const member of patch.memberStates) {
        memberStates.set(member.profileId, { ...member.state });
      }
      return buildGroup();
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async ({ profileId }: { profileId: string }) => ({
        content: { t: 'plain' as const, v: records.get(profileId) ?? null },
      })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      getConnectedServiceAuthGroup: vi.fn(async () => buildGroup()),
      updateConnectedServiceAuthGroupRuntimeState,
    } as unknown as QuotaApi;

    const remainingByProfileId = new Map<string, number>([['primary', 0], ['backup', 0]]);
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record }): Promise<ConnectedServiceQuotaSnapshotV1 | null> => {
        const remainingPct = remainingByProfileId.get(record.profileId) ?? 0;
        return {
          v: 1,
          serviceId: 'openai-codex',
          profileId: record.profileId,
          fetchedAt: now,
          staleAfterMs: 300_000,
          planLabel: 'Pro',
          accountLabel: null,
          meters: [{
            meterId: 'weekly',
            label: 'Weekly',
            used: null,
            limit: null,
            unit: 'unknown',
            utilizationPct: 100 - remainingPct,
            remainingPct,
            resetsAt: resetAtMs,
            status: 'ok',
            details: {},
          }],
        };
      }),
    };

    const onQuotaLifecycleTransition = vi.fn(async () => {});
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      runtimeQuotaSnapshots,
      onQuotaLifecycleTransition,
    });
    const quotaSnapshotsByProfileId = new Map<string, ConnectedServiceQuotaSnapshotV1>([
      ['primary', {
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'primary',
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: null,
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: null,
          limit: null,
          unit: 'unknown',
          utilizationPct: 100,
          remainingPct: 0,
          resetsAt: resetAtMs,
          status: 'ok',
          details: {},
        }],
      }],
      ['backup', {
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'backup',
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: null,
        meters: [{
          meterId: 'weekly',
          label: 'Weekly',
          used: null,
          limit: null,
          unit: 'unknown',
          utilizationPct: 100,
          remainingPct: 0,
          resetsAt: resetAtMs,
          status: 'ok',
          details: {},
        }],
      }],
    ]);
    (api as any).getConnectedServiceQuotaSnapshotPlain = vi.fn(async ({ profileId }: { profileId: string }) => {
      const snapshot = quotaSnapshotsByProfileId.get(profileId);
      return snapshot
        ? {
            content: { t: 'plain' as const, v: snapshot },
            metadata: {
              fetchedAt: snapshot.fetchedAt,
              staleAfterMs: snapshot.staleAfterMs,
              status: 'ok' as const,
            },
          }
        : null;
    });
    coordinator.registerSpawnTarget({
      pid: 321,
      sessionId: 'session-quota-blocked',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': { source: 'connected', selection: 'group', groupId: 'team' },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'primary',
          fallbackProfileId: 'primary',
          generation: 4,
        }]),
      },
    });
    const probeGroupQuotaSnapshots = (coordinator as unknown as {
      probeGroupQuotaSnapshots: (input: Readonly<{
        serviceId: 'openai-codex';
        groupId: string;
        profileIds: ReadonlyArray<string>;
      }>) => Promise<void>;
    }).probeGroupQuotaSnapshots;

    await probeGroupQuotaSnapshots.call(coordinator, {
      serviceId: 'openai-codex',
      groupId: 'team',
      profileIds: ['primary', 'backup'],
    });
    expect(onQuotaLifecycleTransition).not.toHaveBeenCalled();
  });

  it('emits quota blocked/recovered lifecycle transitions from live account-usage group-state changes', async () => {
    let now = Date.parse('2026-06-11T10:00:00.000Z');
    const resetAtMs = now + 500_000;
    const accountUsageStore = createProviderAccountUsageStore();

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const group = {
      v: 1,
      serviceId: 'openai-codex',
      groupId: 'team',
      displayName: 'Team',
      activeProfileId: 'primary',
      generation: 4,
      runtimeStateRevision: 0,
      policy: {
        ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
        autoSwitch: true,
        strategy: 'priority',
        cooldownMs: 500,
      },
      state: { v: 1 },
      members: ['primary', 'backup'].map((profileId, index) => ({
        v: 1,
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId,
        priority: index,
        enabled: true,
        state: {},
        createdAt: 1,
        updatedAt: 2,
      })),
      createdAt: 1,
      updatedAt: 2,
    } satisfies ConnectedServiceAuthGroupV1;
    const primaryBlocked = buildProviderAccountUsageSnapshotFixture({
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'primary',
      groupGeneration: 4,
      now,
      remainingPct: 0,
      resetsAt: resetAtMs,
    });
    const backupBlocked = buildProviderAccountUsageSnapshotFixture({
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'backup',
      groupGeneration: 4,
      now,
      remainingPct: 0,
      resetsAt: resetAtMs,
    });
    recordGroupMemberAccountUsageFixture(accountUsageStore, {
      snapshot: primaryBlocked,
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'primary',
      groupGeneration: 4,
    });
    recordGroupMemberAccountUsageFixture(accountUsageStore, {
      snapshot: backupBlocked,
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'backup',
      groupGeneration: 4,
    });
    const api = {
      getConnectedServiceAuthGroup: vi.fn(async () => group),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const onQuotaLifecycleTransition = vi.fn(async () => {});
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      accountUsageStore,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      onQuotaLifecycleTransition,
    });
    coordinator.registerSpawnTarget({
      pid: 321,
      sessionId: 'session-quota-blocked',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': { source: 'connected', selection: 'group', groupId: 'team' },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'primary',
          fallbackProfileId: 'primary',
          generation: 4,
        }]),
      },
    });

    await coordinator.handleAccountUsageChanged({
      sessionId: 'session-quota-blocked',
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'primary',
      groupGeneration: 4,
      recordId: primaryBlocked.recordId,
      snapshot: primaryBlocked,
    });
    expect(onQuotaLifecycleTransition).toHaveBeenCalledTimes(1);
    expect(onQuotaLifecycleTransition).toHaveBeenLastCalledWith(expect.objectContaining({
      phase: 'blocked',
      serviceId: 'openai-codex',
      groupId: 'team',
      sessionIds: ['session-quota-blocked'],
      issueFingerprint: 'quota-blocked:openai-codex:team',
      resetAtMs,
    }));
    const blockedTransitionCall =
      (onQuotaLifecycleTransition.mock.calls as unknown as ReadonlyArray<readonly [Readonly<{ cycleId?: unknown }>]>)[0];
    const blockedCycleId = blockedTransitionCall?.[0]?.cycleId;
    expect(blockedCycleId).toBe(`reset_at_${Math.floor(resetAtMs / 60_000) * 60_000}`);

    await coordinator.handleAccountUsageChanged({
      sessionId: 'session-quota-blocked',
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'primary',
      groupGeneration: 4,
      recordId: primaryBlocked.recordId,
      snapshot: primaryBlocked,
    });
    expect(onQuotaLifecycleTransition).toHaveBeenCalledTimes(1);

    now += 1_000;
    const backupRecovered = buildProviderAccountUsageSnapshotFixture({
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'backup',
      groupGeneration: 4,
      now,
      remainingPct: 80,
      resetsAt: now + 700_000,
    });
    recordGroupMemberAccountUsageFixture(accountUsageStore, {
      snapshot: backupRecovered,
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'backup',
      groupGeneration: 4,
    });
    await coordinator.handleAccountUsageChanged({
      sessionId: 'session-quota-blocked',
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'backup',
      groupGeneration: 4,
      recordId: backupRecovered.recordId,
      snapshot: backupRecovered,
    });
    expect(onQuotaLifecycleTransition).toHaveBeenCalledTimes(2);
    expect(onQuotaLifecycleTransition).toHaveBeenLastCalledWith(expect.objectContaining({
      phase: 'recovered',
      serviceId: 'openai-codex',
      groupId: 'team',
      sessionIds: ['session-quota-blocked'],
      issueFingerprint: 'quota-blocked:openai-codex:team',
    }));
    const recoveredTransitionCall =
      (onQuotaLifecycleTransition.mock.calls as unknown as ReadonlyArray<readonly [Readonly<{ cycleId?: unknown }>]>)[1];
    const recoveredCycleId = recoveredTransitionCall?.[0]?.cycleId;
    expect(recoveredCycleId).toBe(blockedCycleId);
  });

  it('reconstructs cold lifecycle state through connected-service aliases whose provider id differs from service id', async () => {
    const now = Date.parse('2026-06-11T10:00:00.000Z');
    const resetAtMs = now + 500_000;
    const accountUsageStore = createProviderAccountUsageStore();
    const group = {
      v: 1,
      serviceId: 'openai-codex',
      groupId: 'team',
      displayName: 'Team',
      activeProfileId: 'primary',
      generation: 4,
      runtimeStateRevision: 0,
      policy: {
        ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
        autoSwitch: true,
        strategy: 'priority',
        cooldownMs: 500,
      },
      state: { v: 1 },
      members: ['primary', 'backup'].map((profileId, index) => ({
        v: 1,
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId,
        priority: index,
        enabled: true,
        state: {},
        createdAt: 1,
        updatedAt: 2,
      })),
      createdAt: 1,
      updatedAt: 2,
    } satisfies ConnectedServiceAuthGroupV1;
    const primaryBlocked = buildProviderAccountUsageSnapshotFixture({
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'primary',
      groupGeneration: 4,
      now,
      remainingPct: 0,
      resetsAt: resetAtMs,
    });
    const backupBlocked = buildProviderAccountUsageSnapshotFixture({
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'backup',
      groupGeneration: 4,
      now,
      remainingPct: 0,
      resetsAt: resetAtMs,
    });
    recordGroupMemberAccountUsageFixture(accountUsageStore, {
      snapshot: primaryBlocked,
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'primary',
      groupGeneration: 4,
    });
    recordGroupMemberAccountUsageFixture(accountUsageStore, {
      snapshot: backupBlocked,
      serviceId: 'openai-codex',
      groupId: 'team',
      profileId: 'backup',
      groupGeneration: 4,
    });
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api: {} as unknown as QuotaApi,
      credentials: {
        token: 'happy-token',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
      },
      accountUsageStore,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
    });
    coordinator.registerSpawnTarget({
      pid: 321,
      sessionId: 'session-quota-blocked',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': { source: 'connected', selection: 'group', groupId: 'team' },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'primary',
          fallbackProfileId: 'primary',
          generation: 4,
        }]),
      },
    });

    const evaluation = (coordinator as unknown as {
      evaluateGroupQuotaLifecycleFromAccountUsage(input: Readonly<{
        mode: 'cold_reconstruction';
        group: ConnectedServiceAuthGroupV1;
        changedProfileId: string;
        changedGroupGeneration: number;
        now: number;
      }>): Readonly<{
        edge: Readonly<{ phase: string }>;
        nextState: Readonly<{ status: string; resetAtMs?: number | null }>;
      }>;
    }).evaluateGroupQuotaLifecycleFromAccountUsage({
      mode: 'cold_reconstruction',
      group,
      changedProfileId: 'primary',
      changedGroupGeneration: 4,
      now,
    });

    expect(evaluation.edge).toEqual({ phase: 'no_edge' });
    expect(evaluation.nextState).toMatchObject({ status: 'blocked', resetAtMs });
  });

  it('does not emit quota lifecycle transitions when every group member is auth-invalid', async () => {
    const now = Date.parse('2026-06-11T10:00:00.000Z');
    const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;

    const group = {
      v: 1,
      serviceId: 'openai-codex',
      groupId: 'team',
      displayName: 'Team',
      activeProfileId: 'primary',
      generation: 4,
      policy: {
        v: 1,
        autoSwitch: true,
        cooldownMs: 500,
      },
      state: { v: 1 },
      members: ['primary', 'backup'].map((profileId, index) => ({
        v: 1,
        serviceId: 'openai-codex',
        groupId: 'team',
        profileId,
        priority: index,
        enabled: true,
        state: {
          credentialHealthStatus: 'needs_reauth',
          lastFailureKind: 'provider_auth_invalid',
          lastObservedAtMs: now,
        },
        createdAt: 1,
        updatedAt: 2,
      })),
      createdAt: 1,
      updatedAt: 2,
    };
    const onQuotaLifecycleTransition = vi.fn(async () => {});
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api: {} as unknown as QuotaApi,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
      runtimeQuotaSnapshots,
      onQuotaLifecycleTransition,
    });
    coordinator.registerSpawnTarget({
      pid: 321,
      sessionId: 'session-auth-invalid',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': { source: 'connected', selection: 'group', groupId: 'team' },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'primary',
          fallbackProfileId: 'primary',
          generation: 4,
        }]),
      },
    });

    await (coordinator as unknown as {
      evaluateGroupQuotaLifecycle: (input: Readonly<{ group: typeof group; now: number }>) => Promise<void>;
    }).evaluateGroupQuotaLifecycle({ group, now });

    expect(onQuotaLifecycleTransition).not.toHaveBeenCalled();
  });

  it('does not treat persisted connected-service quota snapshots as auth-group quota selection authority', async () => {
    const now = 1_000_000;
    const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;

    const existingSnapshot: ConnectedServiceQuotaSnapshotV1 = {
      v: 1,
      serviceId: 'openai-codex',
      profileId: 'idle-backup',
      fetchedAt: now - 1_000,
      staleAfterMs: 300_000,
      planLabel: 'Pro',
      accountLabel: 'backup@example.com',
      meters: [
        {
          meterId: 'weekly',
          label: 'Weekly',
          used: null,
          limit: null,
          unit: 'unknown',
          utilizationPct: 20,
          resetsAt: null,
          status: 'ok',
          details: {},
        },
      ],
    };

    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'openai-codex' as const,
        profiles: [{ profileId: 'idle-backup', status: 'connected' as const }],
      })),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => ({
        content: { t: 'plain' as const, v: existingSnapshot },
        metadata: { fetchedAt: now - 1_000, staleAfterMs: 300_000, status: 'ok' as const },
      })),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      runtimeQuotaSnapshots,
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
    });

    await coordinator.tickOnce();

    expect(fetcher.fetch).not.toHaveBeenCalled();
    expect(runtimeQuotaSnapshots.buildMemberStates({
      serviceId: 'openai-codex',
      groupId: 'main',
      capturedAtMs: now,
    }).get('idle-backup')).toBeUndefined();
  });

  it('does not expose the obsolete persisted auth-group quota hydrator', () => {
    const now = 1_000_000;
    const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
    const accountUsageStore = createProviderAccountUsageStore();
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const snapshot: ConnectedServiceQuotaSnapshotV1 = {
      v: 1,
      serviceId: 'openai-codex',
      profileId: 'backup',
      fetchedAt: now - 5_000,
      staleAfterMs: 300_000,
      planLabel: 'Pro',
      accountLabel: 'backup@example.com',
      meters: [
        {
          meterId: 'weekly',
          label: 'Weekly',
          used: null,
          limit: null,
          unit: 'unknown',
          utilizationPct: 10,
          resetsAt: null,
          status: 'ok',
          details: {},
        },
      ],
    };
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async ({ profileId }: { profileId: string }) => profileId === 'backup'
        ? {
            content: { t: 'plain' as const, v: snapshot },
            metadata: { fetchedAt: snapshot.fetchedAt, staleAfterMs: snapshot.staleAfterMs, status: 'ok' as const },
          }
        : null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      runtimeQuotaSnapshots,
      accountUsageStore,
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
    });
    const hydratePersistedQuotaSnapshotsForGroup = (coordinator as unknown as {
      hydratePersistedQuotaSnapshotsForGroup?: (input: Readonly<{
        serviceId: 'openai-codex';
        groupId: string;
        profileIds: ReadonlyArray<string>;
      }>) => Promise<void>;
    }).hydratePersistedQuotaSnapshotsForGroup;

    expect(hydratePersistedQuotaSnapshotsForGroup).toBeUndefined();
    expect(api.getConnectedServiceQuotaSnapshotPlain).not.toHaveBeenCalled();
    expect(runtimeQuotaSnapshots.getSnapshot({
      serviceId: 'openai-codex',
      groupId: 'main',
      profileId: 'backup',
    })).toBeNull();
    expect(accountUsageStore.resolveBySource({
      serviceId: 'openai-codex',
      profileId: 'backup',
      bindingKind: 'profile',
    })).toBeNull();
    expect(accountUsageStore.resolveBySource({
      serviceId: 'openai-codex',
      profileId: 'backup',
      bindingKind: 'group_member',
      groupId: 'main',
    })).toBeNull();
  });

  it('derives a non-ok metadata status when all meters are unavailable', async () => {
    const now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    const sealedCredentialCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const sealedCredential: SealedCredentialResponse = {
      sealed: { format: 'account_scoped_v1', ciphertext: sealedCredentialCiphertext },
      metadata: { kind: 'oauth' },
    };

    let uploadedStatus: string | null = null;
    const api = {
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async (): Promise<SealedCredentialResponse | null> => sealedCredential),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async (params: ProviderUsageRegisterArgs) => {
        uploadedStatus = params.metadata?.status ?? null;
      }),
    } satisfies QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: inputRecord.serviceId,
        profileId: inputRecord.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'user@example.com',
        meters: [
          {
            meterId: 'weekly',
            label: 'Weekly',
            used: null,
            limit: null,
            unit: 'unknown',
            utilizationPct: null,
            resetsAt: null,
            status: 'unavailable',
            details: {},
          },
        ],
      })),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
    });

    await coordinator.tickOnce();
    expect(uploadedStatus).toBe('unavailable');
  });

  it('supports profile ids that contain ":"', async () => {
    const now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work:us',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    const sealedCredentialCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const sealedCredential: SealedCredentialResponse = {
      sealed: { format: 'account_scoped_v1', ciphertext: sealedCredentialCiphertext },
      metadata: { kind: 'oauth' },
    };

    const api = {
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async (
        args: Parameters<QuotaApi['getConnectedServiceCredentialSealed']>[0],
      ): Promise<SealedCredentialResponse | null> => {
        if (args.profileId !== 'work:us') return null;
        return sealedCredential;
      }),
    } satisfies QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async (_args: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: record.serviceId,
        profileId: record.profileId,
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: 'user@example.com',
        meters: [],
      })),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work:us' } },
      },
    });

    await coordinator.tickOnce();
    expect(api.getConnectedServiceCredentialSealed).toHaveBeenCalledWith({ serviceId: 'openai-codex', profileId: 'work:us' });
    expect(fetcher.fetch).toHaveBeenCalledTimes(1);
  });

  it('polls quota/account-usage with broker-owned access only and does not expose refresh tokens to fetchers', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const staleRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'stale-access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const freshRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'fresh-access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: staleRecord } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const refreshConnectedServiceCredentialForQuota = vi.fn(async () => ({ record: freshRecord, reauthRequired: false }));
    let observedAccessToken: string | null = null;
    let observedRefreshTokenVisible = true;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => {
        observedAccessToken = inputRecord.kind === 'oauth' ? inputRecord.oauth.accessToken : null;
        observedRefreshTokenVisible = inputRecord.kind === 'oauth' && 'refreshToken' in inputRecord.oauth;
        return {
          v: 1,
          serviceId: inputRecord.serviceId,
          profileId: inputRecord.profileId,
          fetchedAt: now,
          staleAfterMs: 300_000,
          planLabel: 'Pro',
          accountLabel: 'user@example.com',
          meters: [],
        };
      }),
    };

    const params = {
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      refreshConnectedServiceCredentialForQuota,
    } satisfies ConstructorParameters<typeof ConnectedServiceQuotasCoordinator>[0] & Readonly<{
      refreshConnectedServiceCredentialForQuota: typeof refreshConnectedServiceCredentialForQuota;
    }>;
    const coordinator = new ConnectedServiceQuotasCoordinator(params);
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
    });

    await coordinator.tickOnce();

    expect(refreshConnectedServiceCredentialForQuota).not.toHaveBeenCalled();
    expect(observedAccessToken).toBe('stale-access');
    expect(observedRefreshTokenVisible).toBe(false);
  });

  it('does not refresh OAuth credentials when quota polling sees a provider auth failure', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const staleRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'stale-access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const freshRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'fresh-access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: staleRecord } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const refreshConnectedServiceCredentialForQuota = vi.fn(async () => ({ record: freshRecord, reauthRequired: false }));
    let attempts = 0;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => {
        attempts += 1;
        throw Object.assign(new Error(`provider auth failed for ${inputRecord.profileId}`), {
          quotaFetchErrorCode: 'auth_failure',
          status: 401,
        });
      }),
    };
    const params = {
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      refreshConnectedServiceCredentialForQuota,
    } satisfies ConstructorParameters<typeof ConnectedServiceQuotasCoordinator>[0] & Readonly<{
      refreshConnectedServiceCredentialForQuota: typeof refreshConnectedServiceCredentialForQuota;
    }>;
    const coordinator = new ConnectedServiceQuotasCoordinator(params);
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
    });

    await coordinator.tickOnce();

    expect(attempts).toBe(1);
    expect(fetcher.fetch).toHaveBeenCalledTimes(1);
    expect(refreshConnectedServiceCredentialForQuota).not.toHaveBeenCalled();
  });

  it('keeps quota 403 failures retryable and triggers a credential refresh probe instead of needs-reauth', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'legacy',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'legacy-access',
        refreshToken: 'refresh',
        idToken: null,
        scope: 'user:inference user:profile',
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const refreshConnectedServiceCredentialForQuota = vi.fn(async () => null);
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'claude-subscription',
      fetch: vi.fn(async () => {
        throw new ConnectedServiceQuotaFetchError(
          'Claude subscription is missing Claude Code OAuth scope; reconnect Claude in Happier and retry.',
          {
            status: 403,
            quotaFetchErrorCode: 'auth_failure',
            providerCode: 'missing_claude_code_scope',
          },
        );
      }),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      refreshConnectedServiceCredentialForQuota,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'legacy' } },
      },
    });

    await coordinator.tickOnce();

    expect(refreshConnectedServiceCredentialForQuota).toHaveBeenCalledWith({
      serviceId: 'claude-subscription',
      profileId: 'legacy',
      force: true,
      reason: 'auth_failure',
    });
    expect(api.updateConnectedServiceCredentialHealth).toHaveBeenCalledWith({
      serviceId: 'claude-subscription',
      profileId: 'legacy',
      health: {
        v: 1,
        status: 'refresh_failed_retryable',
        reconnectRequired: false,
        lastRefreshAttemptAt: now,
        lastRefreshFailureAt: now,
        lastRefreshFailureKind: 'provider_403',
        providerHttpStatus: 403,
        providerErrorCode: 'missing_claude_code_scope',
      },
    });
  });

  it('keeps provider-specific error codes retryable unless the fetcher marks reconnect required', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'legacy',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'legacy-access',
        refreshToken: 'refresh',
        idToken: null,
        scope: 'user:inference user:profile',
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-work' } },
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const refreshConnectedServiceCredentialForQuota = vi.fn(async () => null);
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'claude-subscription',
      fetch: vi.fn(async () => {
        throw new ConnectedServiceQuotaFetchError(
          'Provider-owned code is diagnostic unless explicitly classified.',
          {
            status: 401,
            quotaFetchErrorCode: 'auth_failure',
            providerCode: 'missing_claude_code_scope',
          },
        );
      }),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      refreshConnectedServiceCredentialForQuota,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'legacy' } },
      },
    });

    await coordinator.tickOnce();

    expect(refreshConnectedServiceCredentialForQuota).not.toHaveBeenCalled();
    expect(api.updateConnectedServiceCredentialHealth).toHaveBeenCalledWith({
      serviceId: 'claude-subscription',
      profileId: 'legacy',
      health: {
        v: 1,
        status: 'refresh_failed_retryable',
        reconnectRequired: false,
        lastRefreshAttemptAt: now,
        lastRefreshFailureAt: now,
        lastRefreshFailureKind: 'provider_401',
        providerHttpStatus: 401,
        providerErrorCode: 'missing_claude_code_scope',
      },
    });
  });

  it('keeps transient unrecovered quota 401 failures retryable before reconnect escalation', async () => {
    let now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: 'user:inference user:profile',
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-work' } },
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const refreshConnectedServiceCredentialForQuota = vi.fn(async () => null);
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'claude-subscription',
      fetch: vi.fn(async () => {
        throw Object.assign(new Error('provider auth failed'), {
          quotaFetchErrorCode: 'auth_failure',
          status: 401,
        });
      }),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => new Uint8Array(length).fill(1),
      failureBackoffMinMs: 10_000,
      failureBackoffMaxMs: 60_000,
      failureBackoffJitterPct: 0,
      refreshConnectedServiceCredentialForQuota,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'work' } },
      },
    });

    await coordinator.tickOnce();
    now += 10_000;
    await coordinator.tickOnce();

    expect(refreshConnectedServiceCredentialForQuota).not.toHaveBeenCalled();
    expect(api.updateConnectedServiceCredentialHealth).toHaveBeenNthCalledWith(1, {
      serviceId: 'claude-subscription',
      profileId: 'work',
      health: {
        v: 1,
        status: 'refresh_failed_retryable',
        reconnectRequired: false,
        lastRefreshAttemptAt: 1_000_000,
        lastRefreshFailureAt: 1_000_000,
        lastRefreshFailureKind: 'provider_401',
        providerHttpStatus: 401,
      },
    });
    expect(api.updateConnectedServiceCredentialHealth).toHaveBeenNthCalledWith(2, {
      serviceId: 'claude-subscription',
      profileId: 'work',
      health: {
        v: 1,
        status: 'refresh_failed_retryable',
        reconnectRequired: false,
        lastRefreshAttemptAt: 1_010_000,
        lastRefreshFailureAt: 1_010_000,
        lastRefreshFailureKind: 'provider_401',
        providerHttpStatus: 401,
      },
    });
  });

  it('escalates repeated unrecovered quota 401 failures after the quota backoff retry window', async () => {
    let now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: 'user:inference user:profile',
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-work' } },
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        revisionSemantics: 'revisioned' as const,
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        content: { t: 'plain' as const, v: record },
      })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const refreshConnectedServiceCredentialForQuota = vi.fn(async () => null);
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'claude-subscription',
      fetch: vi.fn(async () => {
        throw Object.assign(new Error('provider auth failed'), {
          quotaFetchErrorCode: 'auth_failure',
          status: 401,
        });
      }),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => new Uint8Array(length).fill(1),
      failureBackoffMinMs: 10_000,
      failureBackoffMaxMs: 60_000,
      failureBackoffJitterPct: 0,
      refreshConnectedServiceCredentialForQuota,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'work' } },
      },
    });

    for (const advanceMs of [
      0,
      10_000,
      20_000,
      40_000,
      60_000,
      60_000,
      60_000,
      60_000,
      60_000,
      60_000,
      60_000,
      60_000,
      60_000,
      60_000,
    ]) {
      now += advanceMs;
      await coordinator.tickOnce();
    }

    expect(refreshConnectedServiceCredentialForQuota).toHaveBeenCalledTimes(10);
    expect(refreshConnectedServiceCredentialForQuota).toHaveBeenLastCalledWith({
      serviceId: 'claude-subscription',
      profileId: 'work',
      force: true,
      reason: 'auth_failure',
      expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv',
    });
    expect(api.updateConnectedServiceCredentialHealth).toHaveBeenCalledTimes(14);
    expect(api.updateConnectedServiceCredentialHealth).toHaveBeenNthCalledWith(14, {
      serviceId: 'claude-subscription',
      profileId: 'work',
      expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv',
      health: {
        v: 1,
        status: 'needs_reauth',
        reconnectRequired: true,
        lastRefreshAttemptAt: 1_670_000,
        lastRefreshFailureAt: 1_670_000,
        lastRefreshFailureKind: 'provider_401',
        providerHttpStatus: 401,
      },
    });
  });

  it('does not overwrite successful quota-triggered refresh health with the stale quota failure', async () => {
    let now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'access-before-refresh',
        refreshToken: 'refresh-before-refresh',
        idToken: null,
        scope: 'user:inference user:profile',
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-work' } },
      },
    });
    const refreshedRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 8 * 3_600_000,
      oauth: {
        accessToken: 'access-after-refresh',
        refreshToken: 'refresh-after-refresh',
        idToken: null,
        scope: 'user:inference user:profile',
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-work' } },
      },
    });
    const updateConnectedServiceCredentialHealth = vi.fn<
      NonNullable<QuotaApi['updateConnectedServiceCredentialHealth']>
    >(async () => {});
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        revisionSemantics: 'revisioned' as const,
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        content: { t: 'plain' as const, v: record },
      })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      updateConnectedServiceCredentialHealth,
    } as unknown as QuotaApi;
    const refreshConnectedServiceCredentialForQuota = vi.fn(async () => ({
      record: refreshedRecord,
      reauthRequired: false,
    }));
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'claude-subscription',
      fetch: vi.fn(async () => {
        throw Object.assign(new Error('provider auth failed'), {
          quotaFetchErrorCode: 'auth_failure',
          status: 401,
        });
      }),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => new Uint8Array(length).fill(1),
      failureBackoffMinMs: 10_000,
      failureBackoffMaxMs: 60_000,
      failureBackoffJitterPct: 0,
      refreshConnectedServiceCredentialForQuota,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'work' } },
      },
    });

    for (const advanceMs of [0, 10_000, 20_000, 40_000, 60_000]) {
      now += advanceMs;
      await coordinator.tickOnce();
    }

    expect(refreshConnectedServiceCredentialForQuota).toHaveBeenCalledTimes(1);
    expect(updateConnectedServiceCredentialHealth).toHaveBeenCalledTimes(4);
    for (const [input] of updateConnectedServiceCredentialHealth.mock.calls) {
      expect(input).toMatchObject({
        serviceId: 'claude-subscription',
        profileId: 'work',
        expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv',
        health: { status: 'refresh_failed_retryable' },
      });
    }
  });

  it('latches needs_reauth and stops probing when the refresh probe proves reconnect is required', async () => {
    let now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'dead',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'invalidated-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-dead',
        providerEmail: 'dead@example.com',
      },
    });
    // Simulates the refresh coordinator persisting the needs_reauth latch server-side when its
    // provider refresh fails permanently (401 refresh_token_invalidated).
    let latchedStatus: 'connected' | 'needs_reauth' = 'connected';
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
      listConnectedServiceProfiles: vi.fn(async () => ({
        profiles: [{ profileId: 'dead', status: latchedStatus }],
      })),
    } as unknown as QuotaApi;
    const refreshConnectedServiceCredentialForQuota = vi.fn(async () => {
      latchedStatus = 'needs_reauth';
      return { record: null, reauthRequired: true };
    });
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async () => {
        throw Object.assign(new Error('provider auth failed'), {
          quotaFetchErrorCode: 'auth_failure',
          status: 401,
        });
      }),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => new Uint8Array(length).fill(1),
      failureBackoffMinMs: 10_000,
      failureBackoffMaxMs: 60_000,
      failureBackoffJitterPct: 0,
      refreshConnectedServiceCredentialForQuota,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'dead' } },
      },
    });

    for (const advanceMs of [0, 10_000, 20_000, 40_000, 60_000]) {
      now += advanceMs;
      await coordinator.tickOnce();
    }

    expect(refreshConnectedServiceCredentialForQuota).toHaveBeenCalledTimes(1);
    expect(fetcher.fetch).toHaveBeenCalledTimes(5);
    // The refresh coordinator's needs_reauth verdict must NOT be clobbered with a retryable status:
    // only the four pre-probe failures write retryable health.
    expect(api.updateConnectedServiceCredentialHealth).toHaveBeenCalledTimes(4);
    for (const call of (api.updateConnectedServiceCredentialHealth as ReturnType<typeof vi.fn>).mock.calls) {
      expect((call[0] as { health: { status: string } }).health.status).toBe('refresh_failed_retryable');
    }

    // Excluded from proactive probing until reconnected (well past the failure backoff window).
    now += 120_000;
    await coordinator.tickOnce();
    expect(fetcher.fetch).toHaveBeenCalledTimes(5);
    expect(refreshConnectedServiceCredentialForQuota).toHaveBeenCalledTimes(1);
  });

  it('latches needs_reauth when the quota fetcher marks the auth failure reconnect-required', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'legacy',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'legacy-access',
        refreshToken: 'refresh',
        idToken: null,
        scope: 'user:inference user:profile',
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const refreshConnectedServiceCredentialForQuota = vi.fn(async () => null);
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'claude-subscription',
      fetch: vi.fn(async () => {
        throw new ConnectedServiceQuotaFetchError(
          'Claude subscription is missing Claude Code OAuth scope; reconnect Claude in Happier and retry.',
          {
            status: 403,
            quotaFetchErrorCode: 'auth_failure',
            providerCode: 'missing_claude_code_scope',
            reconnectRequired: true,
          },
        );
      }),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      refreshConnectedServiceCredentialForQuota,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'legacy' } },
      },
    });

    await coordinator.tickOnce();

    expect(api.updateConnectedServiceCredentialHealth).toHaveBeenCalledWith({
      serviceId: 'claude-subscription',
      profileId: 'legacy',
      health: {
        v: 1,
        status: 'needs_reauth',
        reconnectRequired: true,
        lastRefreshAttemptAt: now,
        lastRefreshFailureAt: now,
        lastRefreshFailureKind: 'provider_403',
        providerHttpStatus: 403,
        providerErrorCode: 'missing_claude_code_scope',
      },
    });
  });

  it('does not poison credential health when the quota endpoint is missing with 404', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'eligible',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'eligible-access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-eligible',
        providerEmail: 'eligible@example.test',
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const refreshConnectedServiceCredentialForQuota = vi.fn(async () => ({ record, reauthRequired: false }));
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async () => {
        throw new ConnectedServiceQuotaFetchError(
          'OpenAI usage endpoint not found',
          {
            status: 404,
            quotaFetchErrorCode: 'auth_failure',
          },
        );
      }),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      refreshConnectedServiceCredentialForQuota,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'eligible' } },
      },
    });

    await coordinator.tickOnce();

    expect(fetcher.fetch).toHaveBeenCalledTimes(1);
    expect(refreshConnectedServiceCredentialForQuota).not.toHaveBeenCalled();
    expect(api.updateConnectedServiceCredentialHealth).not.toHaveBeenCalled();
  });

  it('uses provider Retry-After quota errors as binding backoff', async () => {
    let now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async () => {
        throw Object.assign(new Error('provider busy'), { retryAfterMs: 120_000 });
      }),
    };
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      failureBackoffMinMs: 1,
      failureBackoffMaxMs: 1,
      failureBackoffJitterPct: 0,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
    });

    await coordinator.tickOnce();
    now += 60_000;
    await coordinator.tickOnce();

    expect(fetcher.fetch).toHaveBeenCalledTimes(1);
  });

  it('does not wedge the tick if a fetcher ignores AbortSignal', async () => {
    vi.useFakeTimers();
    const now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    const sealedCredentialCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const sealedCredential: SealedCredentialResponse = {
      sealed: { format: 'account_scoped_v1', ciphertext: sealedCredentialCiphertext },
      metadata: { kind: 'oauth' },
    };

    const api = {
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async (): Promise<SealedCredentialResponse | null> => sealedCredential),
    } satisfies QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async (_args: FetchArgs) => new Promise<null>(() => {})),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      fetchTimeoutMs: 10,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
    });

    let settled = false;
    const tick = coordinator.tickOnce().finally(() => {
      settled = true;
    });
    void tick;

    await vi.advanceTimersByTimeAsync(50);
    await Promise.resolve();

    expect(settled).toBe(true);
    vi.useRealTimers();
  });

  it('supports dataKey credentials when sealing and opening snapshots', async () => {
    const now = 1_000_000;

    const machineKey = new Uint8Array(32).fill(7);
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'dataKey', publicKey: new Uint8Array(32).fill(1), machineKey },
    } satisfies Credentials;

    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    const sealedCredentialCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'dataKey', machineKey },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const sealedCredential: SealedCredentialResponse = {
      sealed: { format: 'account_scoped_v1', ciphertext: sealedCredentialCiphertext },
      metadata: { kind: 'oauth' },
    };

	    let uploadedCiphertext: string | null = null;
	    const api = {
	      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
	      getConnectedServiceCredentialSealed: vi.fn(async (): Promise<SealedCredentialResponse | null> => sealedCredential),
	      registerProviderAccountUsageSnapshotSealed: vi.fn(async (params: ProviderUsageRegisterArgs) => {
	        uploadedCiphertext = params.sealed.ciphertext;
	      }),
	    } satisfies QuotaApi;

	    const fetcher: ConnectedServiceQuotaFetcher = {
	      serviceId: 'openai-codex',
	      fetch: vi.fn(async ({ record: inputRecord }: FetchArgs): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
	        v: 1,
	        serviceId: inputRecord.serviceId,
	        profileId: inputRecord.profileId,
	        fetchedAt: now,
	        staleAfterMs: 300_000,
	        planLabel: 'Pro',
	        accountLabel: 'user@example.com',
	        meters: [],
	      })),
	    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
    });

    await coordinator.tickOnce();

    expect(api.registerProviderAccountUsageSnapshotSealed).toHaveBeenCalledTimes(1);
    expect(typeof uploadedCiphertext).toBe('string');

    const opened = openAccountScopedBlobCiphertext({
      kind: 'provider_account_usage_snapshot',
      material: { type: 'dataKey', machineKey },
      ciphertext: uploadedCiphertext ?? '',
    });
    expect(opened?.value).toBeTruthy();
  });

  it('forces a refresh when the server reports refreshRequestedAt newer than fetchedAt', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const sealedCredentialCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const sealedCredential: SealedCredentialResponse = {
      sealed: { format: 'account_scoped_v1', ciphertext: sealedCredentialCiphertext },
      metadata: { kind: 'oauth' },
    };
    const existingSnapshot: SealedQuotaSnapshotResponse = {
      sealed: { format: 'account_scoped_v1', ciphertext: 'sealed' },
      metadata: { fetchedAt: now, staleAfterMs: 300_000, status: 'ok', refreshRequestedAt: now + 1 },
    };

    const api = {
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => existingSnapshot),
      getConnectedServiceCredentialSealed: vi.fn(async () => sealedCredential),
    } satisfies QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async (_args: FetchArgs) => null),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
    });

    await coordinator.tickOnce();
    expect(fetcher.fetch).toHaveBeenCalledTimes(1);
    expect(fetcher.fetch).toHaveBeenCalledWith(expect.objectContaining({ force: true }));
  });

  it.each([
    { shape: 'legacy', scheduler: true, providerStatus: 429, disabled: false },
    { shape: 'projected', scheduler: true, providerStatus: 429, disabled: false },
    { shape: 'absent', scheduler: true, providerStatus: 429, disabled: false },
    { shape: 'legacy', scheduler: false, providerStatus: 429, disabled: false },
    { shape: 'absent', scheduler: true, providerStatus: 403, disabled: false },
    { shape: 'legacy', scheduler: true, providerStatus: 429, disabled: true },
  ] as const)('persists an honest failed refresh through real persistence ($shape, scheduler=$scheduler, status=$providerStatus, disabled=$disabled)', async ({ shape, scheduler, providerStatus, disabled }) => {
    let now = 2_000_000;
    const observedAt = now - 60_000;
    const accountUsageStore = createProviderAccountUsageStore();
    const credentials = { token: 'happy-token', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) } } satisfies Credentials;
    const existingSnapshot: ConnectedServiceQuotaSnapshotV1 = {
      v: 1, serviceId: 'claude-subscription', profileId: 'work', providerId: 'claude',
      activeAccountId: 'acct', providerOrganizationId: 'org', fetchedAt: observedAt,
      ...(shape === 'projected' ? { fetchedAtMs: observedAt } : {}),
      staleAfterMs: 300_000, planLabel: 'pro', accountLabel: null,
      meters: [{ meterId: 'primary', label: 'Primary', used: 50, limit: 100, unit: 'requests',
        utilizationPct: 50, remainingPct: 50, resetsAt: now + 600_000, status: 'ok', details: {} }],
    };
    const record = buildConnectedServiceCredentialRecord({
      now, serviceId: 'claude-subscription', profileId: 'work', kind: 'oauth', expiresAt: now + 3_600_000,
      oauth: { accessToken: 'access', refreshToken: 'refresh', idToken: null, scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: null, providerAccountId: 'acct', providerEmail: null,
        raw: { claudeAiOauth: { organizationUuid: 'org' } } },
    });
    let refreshRequestedAt = now;
    const persisted: ProviderUsageRegisterPlainArgs[] = [];
    const registerProviderAccountUsageSnapshotPlain = async (args: ProviderUsageRegisterPlainArgs) => { persisted.push(args); };
    const api = {
      getAccountEncryptionMode: async () => 'plain' as const,
      getConnectedServiceQuotaSnapshotPlain: async () => shape === 'absent' && persisted.length === 0 ? null : ({
        content: { t: 'plain' as const, v: shape === 'absent'
          ? projectProviderAccountUsageToConnectedServiceQuotaSnapshot(persisted.at(-1)!.content.v, { serviceId: 'claude-subscription', profileId: 'work', bindingKind: 'profile' })!
          : existingSnapshot },
        metadata: { fetchedAt: shape === 'absent' ? 0 : observedAt, staleAfterMs: 300_000, status: 'ok' as const, refreshRequestedAt,
          ...(persisted.length ? { refreshErrorAt: persisted.at(-1)!.content.v.diagnostics?.[0]?.observedAtMs } : {}) },
      }),
      getConnectedServiceCredentialPlain: async () => ({ content: { t: 'plain' as const, v: record } }),
      registerProviderAccountUsageSnapshotPlain,
      getConnectedServiceQuotaSnapshotSealed: async () => null,
      getConnectedServiceCredentialSealed: async () => null,
    } satisfies QuotaApi;
    const accountUsagePersistence = createProviderAccountUsagePersistenceScheduler({
      api: { getAccountEncryptionMode: api.getAccountEncryptionMode, registerProviderAccountUsageSnapshotPlain },
      now: () => now, fingerprintKey: new Uint8Array(32).fill(1),
    });
    const providerHttp = vi.fn(async () => new Response('{}', { status: providerStatus, headers: { 'retry-after': '120' } }));
    vi.stubGlobal('fetch', providerHttp);
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api, credentials, accountUsageStore, ...(scheduler ? { accountUsagePersistence } : {}),
      quotaFetchers: [createClaudeSubscriptionQuotaFetcher({ staleAfterMs: 300_000, disablePrivateEndpoint: disabled })], now: () => now, randomBytes,
    });
    coordinator.registerSpawnTarget({ pid: 123, connectedServicesBindingsRaw: {
      v: 1, bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'work' } },
    } });
    if (shape === 'absent') {
      coordinator.scheduleCurrentSourceRefresh([{ serviceId: 'claude-subscription', profileId: 'work', bindingKind: 'profile' }]);
    }
    try {
      await coordinator.tickOnce();
      await accountUsagePersistence.flush(1_000);
      expect(persisted).toHaveLength(1);
      const first = persisted[0]!;
      expect(first.metadata).toMatchObject({ status: 'error', fetchedAt: shape === 'absent' ? 0 : observedAt });
      expect(first.content.v).toMatchObject({ state: 'error_last_known_good', fetchedAtMs: shape === 'absent' ? 0 : observedAt,
        diagnostics: [expect.objectContaining({ kind: 'provider_http', ...(disabled ? { code: 'malformed' } : { status: providerStatus }), observedAtMs: now })] });
      expect(first.source).toMatchObject({ serviceId: 'claude-subscription', profileId: 'work', bindingKind: 'profile' });
      expect(accountUsageStore.resolveBySource(first.source!)).toMatchObject({ state: 'error_last_known_good',
        recordKey: { accountSubjectId: 'acct', quotaScopeId: 'org' } });
      expect(providerHttp).toHaveBeenCalledTimes(disabled ? 0 : 1);
      if (disabled) return;
      if (providerStatus === 403) return;
      // A later explicit request inside provider backoff gets a new durable outcome, without HTTP.
      now += 1_000;
      refreshRequestedAt = now;
      await coordinator.tickOnce();
      await accountUsagePersistence.flush(1_000);
      expect(persisted).toHaveLength(2);
      expect(persisted[1]!.content.v).toMatchObject({ state: 'error_last_known_good',
        fetchedAtMs: shape === 'absent' ? 0 : observedAt,
        diagnostics: [expect.objectContaining({ code: 'provider_backoff', observedAtMs: now,
          headers: { 'retry-after': new Date(2_900_000).toUTCString() } })] });
      expect(providerHttp).toHaveBeenCalledTimes(1);
      // A relay retaining a settled marker must not trigger another failure write.
      now += 1_000;
      await coordinator.tickOnce();
      await accountUsagePersistence.flush(1_000);
      expect(persisted).toHaveLength(2);
    } finally { accountUsagePersistence.dispose(); }
  });

  it.each([false, true])('settles one scheduled refresh without fetching again during an unfinished quota write (relay outage=%s)', async (relayUnavailable) => {
    let now = 2_000_000;
    let rejectWrites = relayUnavailable;
    const entered = createDeferred<void>();
    const release = createDeferred<void>();
    const persisted: ProviderUsageRegisterPlainArgs[] = [];
    const source = { serviceId: 'claude-subscription', profileId: 'work', bindingKind: 'profile' } as const;
    const credentials = { token: 'happy-token', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) } } satisfies Credentials;
    const record = buildConnectedServiceCredentialRecord({
      now, serviceId: source.serviceId, profileId: source.profileId, kind: 'oauth', expiresAt: now + 60_000,
      oauth: { accessToken: 'access', refreshToken: 'refresh', idToken: null, scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: null, providerAccountId: 'acct', providerEmail: null,
        raw: { claudeAiOauth: { organizationUuid: 'org' } } },
    });
    const api = {
      getAccountEncryptionMode: async () => 'plain' as const,
      getConnectedServiceQuotaSnapshotPlain: async () => null,
      getConnectedServiceCredentialPlain: async () => ({ content: { t: 'plain' as const, v: record } }),
      getConnectedServiceQuotaSnapshotSealed: async () => null,
      getConnectedServiceCredentialSealed: async () => null,
      registerProviderAccountUsageSnapshotPlain: async (args: ProviderUsageRegisterPlainArgs) => {
        entered.resolve();
        await release.promise;
        if (rejectWrites) throw new Error('relay unavailable');
        persisted.push(args);
      },
    } satisfies QuotaApi;
    const accountUsagePersistence = createProviderAccountUsagePersistenceScheduler({
      api, now: () => now, fingerprintKey: new Uint8Array(32).fill(1),
    });
    const fetch = vi.fn(async () => ({
      v: 1 as const, serviceId: source.serviceId, profileId: source.profileId, providerId: 'claude',
      activeAccountId: 'acct', providerOrganizationId: 'org', fetchedAt: now,
      staleAfterMs: 300_000, planLabel: 'pro', accountLabel: null, meters: [],
    }));
    const refresh = vi.fn(async () => null);
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api, credentials, accountUsageStore: createProviderAccountUsageStore(), accountUsagePersistence,
      quotaFetchers: [{ serviceId: source.serviceId, fetch }], now: () => now, randomBytes,
      credentialRefreshWindowMs: 120_000, refreshConnectedServiceCredentialForQuota: refresh,
    });
    coordinator.scheduleCurrentSourceRefresh([source]);

    try {
      await coordinator.tickOnce();
      await entered.promise;
      now += 1_000;
      await coordinator.tickOnce();
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(refresh).toHaveBeenCalledTimes(1);

      release.resolve();
      if (relayUnavailable) {
        expect(await accountUsagePersistence.flush(1_000)).toMatchObject({ drained: false });
        expect(persisted).toHaveLength(0);
        rejectWrites = false;
        now += 1_000;
        await coordinator.tickOnce();
        expect(fetch).toHaveBeenCalledTimes(1);
        await vi.waitFor(() => expect(persisted).toHaveLength(1));
      }
      await accountUsagePersistence.flush(1_000);
      await coordinator.tickOnce();
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(persisted).toHaveLength(1);
      expect(persisted[0]).toMatchObject({ source, metadata: { fetchedAt: 2_000_000, status: 'ok' } });
    } finally {
      release.resolve();
      accountUsagePersistence.dispose();
    }
  });

  it('honors a refresh request for an inactive profile between discovery passes', async () => {
    let now = 1_000_000;
    let refreshRequestedAt: number | undefined;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'inactive',
      kind: 'oauth',
      expiresAt: now + 600_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'inactive@example.com',
      },
    });
    const sealedCredentialCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const sealedCredential: SealedCredentialResponse = {
      sealed: { format: 'account_scoped_v1', ciphertext: sealedCredentialCiphertext },
      metadata: { kind: 'oauth' },
    };

    const listConnectedServiceProfiles = vi.fn(async () => ({
      serviceId: 'openai-codex' as const,
      profiles: [{ profileId: 'inactive', status: 'connected' as const }],
    }));
    const api = {
      listConnectedServiceProfiles,
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async (): Promise<SealedQuotaSnapshotResponse> => ({
        sealed: { format: 'account_scoped_v1', ciphertext: 'sealed' },
        metadata: {
          fetchedAt: 1_000_000,
          staleAfterMs: 300_000,
          status: 'ok',
          ...(refreshRequestedAt === undefined ? {} : { refreshRequestedAt }),
        },
      })),
      getConnectedServiceCredentialSealed: vi.fn(async () => sealedCredential),
    } as unknown as QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async () => null),
    };
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: true,
      discoveryIntervalMs: 900_000,
    });

    await coordinator.tickOnce();
    expect(listConnectedServiceProfiles).toHaveBeenCalledTimes(1);
    expect(fetcher.fetch).not.toHaveBeenCalled();

    refreshRequestedAt = 1_000_001;
    now += 60_000;
    await coordinator.tickOnce();

    expect(listConnectedServiceProfiles).toHaveBeenCalledTimes(2);
    expect(fetcher.fetch).toHaveBeenCalledTimes(1);
  });

  it('retries inactive-profile discovery on the next tick after a transient list failure', async () => {
    let now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const listConnectedServiceProfiles = vi.fn()
      .mockRejectedValueOnce(new Error('transient'))
      .mockResolvedValueOnce({
        serviceId: 'openai-codex',
        profiles: [{ profileId: 'inactive', status: 'connected' as const }],
      });
    const api = {
      listConnectedServiceProfiles,
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async (): Promise<SealedQuotaSnapshotResponse> => ({
        sealed: { format: 'account_scoped_v1', ciphertext: 'sealed' },
        metadata: { fetchedAt: now, staleAfterMs: 300_000, status: 'ok' },
      })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async () => null),
    };
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: true,
      discoveryIntervalMs: 900_000,
    });

    await coordinator.tickOnce();
    now += 60_000;
    await coordinator.tickOnce();

    expect(listConnectedServiceProfiles).toHaveBeenCalledTimes(2);
  });

  it('aborts quota fetchers that exceed the timeout', async () => {
    vi.useFakeTimers();
    const now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

	    const sealedCredentialCiphertext = sealAccountScopedBlobCiphertext({
	      kind: 'connected_service_credential',
	      material: { type: 'legacy', secret: credentials.encryption.secret },
	      payload: record,
	      randomBytes: (length) => randomBytes(length),
	    });
	    const sealedCredential: SealedCredentialResponse = {
	      sealed: { format: 'account_scoped_v1', ciphertext: sealedCredentialCiphertext },
	      metadata: { kind: 'oauth' },
	    };

	    const api = {
	      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
	      getConnectedServiceCredentialSealed: vi.fn(async (): Promise<SealedCredentialResponse | null> => sealedCredential),
	    } satisfies QuotaApi;

	    const fetcher: ConnectedServiceQuotaFetcher = {
	      serviceId: 'openai-codex',
	      fetch: vi.fn(async ({ signal }: FetchArgs) => {
	        await new Promise<void>((_resolve, reject) => {
	          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
	        });
	        return null;
	      }),
	    };

	    const coordinator = new ConnectedServiceQuotasCoordinator({
	      api,
	      credentials,
	      quotaFetchers: [fetcher],
	      now: () => now,
	      randomBytes: (length: number) => randomBytes(length),
	      fetchTimeoutMs: 5,
	    });

    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
    });

    const pending = coordinator.tickOnce();
    await vi.advanceTimersByTimeAsync(10);
    await expect(pending).resolves.toBeUndefined();
    expect(fetcher.fetch).toHaveBeenCalledTimes(1);
  });

  it('skips fetching when the server snapshot is still fresh', async () => {
    const now = 1_000_000;
	    const credentials = {
	      token: 'happy-token',
	      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
	    } satisfies Credentials;
	    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

	    const existingSnapshot: SealedQuotaSnapshotResponse = {
	      sealed: { format: 'account_scoped_v1', ciphertext: 'sealed' },
	      metadata: { fetchedAt: now, staleAfterMs: 300_000, status: 'ok' },
	    };

	    const api = {
	      getConnectedServiceQuotaSnapshotSealed: vi.fn(async (): Promise<SealedQuotaSnapshotResponse | null> => existingSnapshot),
	      getConnectedServiceCredentialSealed: vi.fn(async () => null),
	    } satisfies QuotaApi;

	    const fetcher: ConnectedServiceQuotaFetcher = { serviceId: 'openai-codex', fetch: vi.fn(async (_args: FetchArgs) => null) };

	    const coordinator = new ConnectedServiceQuotasCoordinator({
	      api,
	      credentials,
	      quotaFetchers: [fetcher],
	      now: () => now,
	      randomBytes: (length: number) => randomBytes(length),
	    });

    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
    });

    await coordinator.tickOnce();
    expect(fetcher.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['tick', 'acct'], ['probe', 'acct'], ['tick', 'different-account'], ['probe', 'different-account'],
  ] as const)('uses a shared lease so contending daemons do not duplicate stale quota fetches (%s, %s)', async (mode, snapshotAccountId) => {
    const now = 1_000_000;
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };

    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    const staleSnapshot: ConnectedServiceQuotaSnapshotV1 = {
      v: 1,
      serviceId: 'openai-codex',
      profileId: 'work',
      fetchedAt: now - 60_000,
      staleAfterMs: 1_000,
      planLabel: 'Pro',
      accountLabel: 'user@example.com',
      meters: [],
    };
    const freshSnapshot: ConnectedServiceQuotaSnapshotV1 = {
      ...staleSnapshot,
      activeAccountId: snapshotAccountId,
      confidence: 'exact',
      fetchedAt: now,
      meters: [
        {
          meterId: 'weekly',
          label: 'Weekly',
          used: 1,
          limit: 10,
          unit: 'count',
          utilizationPct: 10,
          resetsAt: now + 60_000,
          status: 'ok',
          details: {},
        },
      ],
    };

    let serverSnapshot: ConnectedServiceQuotaSnapshotV1 = staleSnapshot;
    let leaseOwner: string | null = null;
    let releaseFirstFetch: () => void = () => {};
    let releaseSleep: () => void = () => {};

    const apiWithLease = {
      getConnectedServiceAuthGroup: createSoftSwitchEligibilityFixture({
        serviceId: 'openai-codex', now, activeProfileId: 'work', targetProfileIds: [],
      }).getConnectedServiceAuthGroup,
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => ({
        content: { t: 'plain' as const, v: serverSnapshot },
        metadata: {
          fetchedAt: serverSnapshot.fetchedAt,
          staleAfterMs: serverSnapshot.staleAfterMs,
          status: 'ok' as const,
        },
      })),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {
        serverSnapshot = freshSnapshot;
      }),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
      acquireConnectedServiceRefreshLease: vi.fn(async (params: Readonly<{ ownerId?: string; leaseMs: number }>) => {
        const ownerId = params.ownerId ?? 'legacy-owner';
        if (!leaseOwner || leaseOwner === ownerId) {
          leaseOwner = ownerId;
          return { acquired: true, leaseUntil: now + params.leaseMs };
        }
        return { acquired: false, leaseUntil: now + 50 };
      }),
    };
    const api: QuotaApi = apiWithLease;

    let fetchCallCount = 0;
    const fetchMock = vi.fn(async () => {
      fetchCallCount += 1;
      if (fetchCallCount === 1) {
        await new Promise<void>((resolve) => {
          releaseFirstFetch = resolve;
        });
        return freshSnapshot;
      }
      return freshSnapshot;
    });
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: fetchMock,
    };

    const sleepMs = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        releaseSleep = resolve;
      });
    });

    const common = {
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      quotaFetchLeaseMs: 10_000,
      quotaFetchLeaseContentionWaitMaxMs: 100,
      sleepMs,
    };
    const coordinatorA = new ConnectedServiceQuotasCoordinator({
      ...common,
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:daemon-a',
    });
    const contendingAccountUsageStore = createProviderAccountUsageStore();
    const coordinatorB = new ConnectedServiceQuotasCoordinator({
      ...common,
      accountUsageStore: contendingAccountUsageStore,
      runtimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:daemon-b',
    });

    for (const coordinator of [coordinatorA, coordinatorB]) {
      coordinator.registerSpawnTarget({
        pid: coordinator === coordinatorA ? 123 : 456,
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
        },
      });
    }

    const tickA = coordinatorA.tickOnce();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const tickB = mode === 'tick' ? coordinatorB.tickOnce() : coordinatorB.probeGroupQuotaSnapshots({
      serviceId: 'openai-codex', groupId: 'team', profileIds: ['work'],
    });
    await vi.waitFor(() => {
      if (sleepMs.mock.calls.length === 0 && fetchMock.mock.calls.length < 2) {
        throw new Error('waiting for quota lease contention');
      }
    });

    releaseFirstFetch();
    await tickA;
    releaseSleep();
    await tickB;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleepMs).toHaveBeenCalledWith(50);
    const linked = contendingAccountUsageStore.resolveBySource({
      serviceId: 'openai-codex', profileId: 'work', bindingKind: 'profile',
    });
    if (snapshotAccountId === 'acct') {
      expect(linked).toMatchObject({ fetchedAtMs: now, recordKey: { accountSubjectId: 'acct' } });
      expect(apiWithLease.registerProviderAccountUsageSnapshotPlain).toHaveBeenLastCalledWith(expect.objectContaining({
        source: { serviceId: 'openai-codex', profileId: 'work', bindingKind: 'profile' },
      }));
    } else {
      expect(linked).toBeNull();
      expect(apiWithLease.registerProviderAccountUsageSnapshotPlain).toHaveBeenLastCalledWith(
        expect.not.objectContaining({ source: expect.anything() }),
      );
    }
  });

  it('backs off instead of fetching provider quotas when lease acquisition fails', async () => {
    let now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;

    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    const apiWithFailingLease = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => {
        throw new Error('lease service unavailable');
      }),
    };
    const api: QuotaApi = apiWithFailingLease;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async (): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'work',
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: null,
        meters: [],
      })),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => new Uint8Array(length).fill(1),
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:daemon-a',
      failureBackoffMinMs: 10_000,
      failureBackoffMaxMs: 60_000,
      failureBackoffJitterPct: 0,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
    });

    await coordinator.tickOnce();
    await coordinator.tickOnce();

    expect(fetcher.fetch).not.toHaveBeenCalled();
    expect(apiWithFailingLease.getConnectedServiceCredentialPlain).not.toHaveBeenCalled();
    expect(apiWithFailingLease.acquireConnectedServiceRefreshLease).toHaveBeenCalledTimes(1);

    now += 10_000;
    await coordinator.tickOnce();
    expect(apiWithFailingLease.acquireConnectedServiceRefreshLease).toHaveBeenCalledTimes(2);
  });

  it('does not throw when the fetcher fails', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

	    const sealedCredentialCiphertext = sealAccountScopedBlobCiphertext({
	      kind: 'connected_service_credential',
	      material: { type: 'legacy', secret: credentials.encryption.secret },
	      payload: record,
	      randomBytes: (length) => randomBytes(length),
	    });
	    const sealedCredential: SealedCredentialResponse = {
	      sealed: { format: 'account_scoped_v1', ciphertext: sealedCredentialCiphertext },
	      metadata: { kind: 'oauth' },
	    };

	    const api = {
	      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
	      getConnectedServiceCredentialSealed: vi.fn(async (): Promise<SealedCredentialResponse | null> => sealedCredential),
	    } satisfies QuotaApi;

	    const fetcher: ConnectedServiceQuotaFetcher = {
	      serviceId: 'openai-codex',
	      fetch: vi.fn(async (_args: FetchArgs) => {
	        throw new Error('boom');
	      }),
	    };

	    const coordinator = new ConnectedServiceQuotasCoordinator({
	      api,
	      credentials,
	      quotaFetchers: [fetcher],
	      now: () => now,
	      randomBytes: (length: number) => randomBytes(length),
	    });

    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
    });

    await expect(coordinator.tickOnce()).resolves.toBeUndefined();
  });

  it('applies a failure backoff window per binding', async () => {
    let now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    const sealedCredentialCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const sealedCredential: SealedCredentialResponse = {
      sealed: { format: 'account_scoped_v1', ciphertext: sealedCredentialCiphertext },
      metadata: { kind: 'oauth' },
    };

    const api = {
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async (): Promise<SealedCredentialResponse | null> => sealedCredential),
    } satisfies QuotaApi;
    (api as unknown as { listConnectedServiceProfiles: unknown }).listConnectedServiceProfiles = vi.fn(async () => ({
      serviceId: 'openai-codex',
      profiles: [{ profileId: 'work', status: 'connected' }],
    }));

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async () => {
        throw new Error('provider down');
      }),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => new Uint8Array(length).fill(1),
      failureBackoffMinMs: 10_000,
      failureBackoffMaxMs: 60_000,
      failureBackoffJitterPct: 0,
      discoveryEnabled: false,
    } as unknown as ConstructorParameters<typeof ConnectedServiceQuotasCoordinator>[0]);

    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
    });

    await coordinator.tickOnce();
    await coordinator.tickOnce();

    expect(fetcher.fetch).toHaveBeenCalledTimes(1);

    now += 10_000;
    await coordinator.tickOnce();
    expect(fetcher.fetch).toHaveBeenCalledTimes(2);
  });

  it('applies failure backoff even when refreshRequestedAt remains newer than fetchedAt', async () => {
    let now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    const sealedCredentialCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const sealedCredential: SealedCredentialResponse = {
      sealed: { format: 'account_scoped_v1', ciphertext: sealedCredentialCiphertext },
      metadata: { kind: 'oauth' },
    };
    const existingSnapshot: SealedQuotaSnapshotResponse = {
      sealed: { format: 'account_scoped_v1', ciphertext: 'sealed' },
      metadata: { fetchedAt: now, staleAfterMs: 300_000, status: 'ok', refreshRequestedAt: now + 1 },
    };

    const api = {
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async (): Promise<SealedQuotaSnapshotResponse | null> => existingSnapshot),
      getConnectedServiceCredentialSealed: vi.fn(async (): Promise<SealedCredentialResponse | null> => sealedCredential),
    } satisfies QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async () => {
        throw new Error('provider down');
      }),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => new Uint8Array(length).fill(1),
      failureBackoffMinMs: 10_000,
      failureBackoffMaxMs: 60_000,
      failureBackoffJitterPct: 0,
      discoveryEnabled: false,
    } as unknown as ConstructorParameters<typeof ConnectedServiceQuotasCoordinator>[0]);

    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
    });

    await coordinator.tickOnce();
    await coordinator.tickOnce();
    expect(fetcher.fetch).toHaveBeenCalledTimes(1);

    now += 10_000;
    await coordinator.tickOnce();
    expect(fetcher.fetch).toHaveBeenCalledTimes(2);
  });

  it('can discover connected profiles when enabled', async () => {
    const now = 1_000_000;

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    const sealedCredentialCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const sealedCredential: SealedCredentialResponse = {
      sealed: { format: 'account_scoped_v1', ciphertext: sealedCredentialCiphertext },
      metadata: { kind: 'oauth' },
    };

    let uploadedCiphertext: string | null = null;
    const api = {
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async (): Promise<SealedCredentialResponse | null> => sealedCredential),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async (params: ProviderUsageRegisterArgs) => {
        uploadedCiphertext = params.sealed.ciphertext;
      }),
    } satisfies QuotaApi;
    (api as unknown as { listConnectedServiceProfiles: unknown }).listConnectedServiceProfiles = vi.fn(async () => ({
      serviceId: 'openai-codex',
      profiles: [{ profileId: 'work', status: 'connected' }],
    }));

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async (): Promise<ConnectedServiceQuotaSnapshotV1 | null> => ({
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'work',
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Pro',
        accountLabel: null,
        meters: [],
      })),
    };

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: true,
      discoveryIntervalMs: 1,
      failureBackoffJitterPct: 0,
    } as unknown as ConstructorParameters<typeof ConnectedServiceQuotasCoordinator>[0]);

    await coordinator.tickOnce();

    expect((api as any).listConnectedServiceProfiles).toHaveBeenCalled();
    expect(fetcher.fetch).toHaveBeenCalledTimes(1);
    expect(typeof uploadedCiphertext).toBe('string');
  });

  it('queues in-band quota observations and persists provider-account usage without invoking provider polling', async () => {
    let now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(),
    };
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      quotaPersistenceMinIntervalMs: 5_000,
    });

    await expect(coordinator.recordInBandQuotaSnapshot({
      serviceId: 'openai-codex',
      profileId: 'work',
      snapshot: {
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'work',
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'pro',
        accountLabel: null,
        meters: [
          {
            meterId: 'primary',
            label: 'Primary',
            used: null,
            limit: null,
            unit: 'unknown',
            utilizationPct: 88,
            resetsAt: null,
            status: 'ok',
            details: {},
          },
        ],
      },
    })).resolves.toEqual({ status: 'enqueued', enqueue: 'accepted' });

    expect(fetcher.fetch).not.toHaveBeenCalled();
    await coordinator.flushInBandQuotaPersistence(1_000);
    expect((api as any).registerProviderAccountUsageSnapshotPlain).toHaveBeenCalledWith(expect.objectContaining({
      recordId: expect.any(String),
      content: expect.objectContaining({
        t: 'plain',
        v: expect.objectContaining({
          providerId: 'openai-codex',
          recordKey: expect.objectContaining({ accountSubjectId: 'legacy-connected-service:openai-codex:work' }),
        }),
      }),
      metadata: expect.objectContaining({ fetchedAt: now, staleAfterMs: 300_000, status: 'ok' }),
    }));
  });

  it('rejects in-band quota snapshots whose embedded service id does not match the write key', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      quotaPersistenceMinFreshnessRefreshMs: 5_000,
    });

    await expect(coordinator.recordInBandQuotaSnapshot({
      serviceId: 'openai-codex',
      profileId: 'work',
      snapshot: {
        v: 1,
        serviceId: 'claude-subscription',
        profileId: 'native:1234567890abcdef1234567890abcdef1234567890abcdef',
        fetchedAt: now,
        staleAfterMs: 300_000,
        providerId: 'claude',
        planLabel: null,
        accountLabel: null,
        meters: [],
      },
    })).resolves.toEqual({ status: 'suppressed', reason: 'service_id_mismatch' });

    await coordinator.flushInBandQuotaPersistence(1_000);
    expect((api as any).registerProviderAccountUsageSnapshotPlain).not.toHaveBeenCalled();
    expect((api as any).registerProviderAccountUsageSnapshotSealed).not.toHaveBeenCalled();
  });

  it('does not persist unchanged in-band quota snapshots every five seconds by default', async () => {
    let now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
    });
    const makeSnapshot = (fetchedAt: number): ConnectedServiceQuotaSnapshotV1 => ({
      v: 1,
      serviceId: 'openai-codex',
      profileId: 'work',
      fetchedAt,
      staleAfterMs: 300_000,
      planLabel: 'pro',
      accountLabel: null,
      meters: [{
        meterId: 'primary',
        label: 'Primary',
        used: 50,
        limit: 100,
        unit: 'requests',
        utilizationPct: 50,
        remainingPct: 50,
        resetsAt: 10_000,
        status: 'ok',
        details: {},
      }],
    });

    await expect(coordinator.recordInBandQuotaSnapshot({
      serviceId: 'openai-codex',
      profileId: 'work',
      snapshot: makeSnapshot(now),
    })).resolves.toEqual({ status: 'enqueued', enqueue: 'accepted' });
    await coordinator.flushInBandQuotaPersistence(1_000);

    now += 6_000;
    await expect(coordinator.recordInBandQuotaSnapshot({
      serviceId: 'openai-codex',
      profileId: 'work',
      snapshot: makeSnapshot(now),
    })).resolves.toEqual({ status: 'suppressed', reason: 'unchanged' });
    await coordinator.flushInBandQuotaPersistence(1_000);

    expect((api as any).registerProviderAccountUsageSnapshotPlain).toHaveBeenCalledTimes(1);
  });

  it('keeps a server refresh marker material after a background read so the next in-band snapshot persists', async () => {
    let now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const makeSnapshot = (fetchedAt: number): ConnectedServiceQuotaSnapshotV1 => ({
      v: 1,
      serviceId: 'openai-codex',
      profileId: 'work',
      fetchedAt,
      staleAfterMs: 300_000,
      planLabel: 'pro',
      accountLabel: null,
      meters: [{
        meterId: 'primary',
        label: 'Primary',
        used: 50,
        limit: 100,
        unit: 'requests',
        utilizationPct: 50,
        remainingPct: 50,
        resetsAt: 10_000,
        status: 'ok',
        details: {},
      }],
    });
    const oldSnapshot = makeSnapshot(now);
    const refreshRequestedAt = now + 500;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => ({
        content: { t: 'plain' as const, v: oldSnapshot },
        metadata: {
          fetchedAt: oldSnapshot.fetchedAt,
          staleAfterMs: oldSnapshot.staleAfterMs,
          status: 'ok' as const,
          refreshRequestedAt,
        },
      })),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } satisfies QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'openai-codex',
      fetch: vi.fn(async () => null),
    };
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      discoveryEnabled: false,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
    });

    await coordinator.recordInBandQuotaSnapshot({
      serviceId: 'openai-codex',
      profileId: 'work',
      snapshot: oldSnapshot,
    });
    await coordinator.flushInBandQuotaPersistence(1_000);

    await coordinator.tickOnce();

    now = refreshRequestedAt + 1;
    await expect(coordinator.recordInBandQuotaSnapshot({
      serviceId: 'openai-codex',
      profileId: 'work',
      snapshot: makeSnapshot(now),
    })).resolves.toEqual({ status: 'enqueued', enqueue: 'accepted' });
    await coordinator.flushInBandQuotaPersistence(1_000);

    expect(api.registerProviderAccountUsageSnapshotPlain).toHaveBeenLastCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ fetchedAt: now, status: 'ok' }),
      content: expect.objectContaining({ v: expect.objectContaining({ fetchedAtMs: now, state: 'loaded_data' }) }),
    }));
  });

  it('moves in-band quota persistence to the hydrated account scope after credentials gain a JWT', async () => {
    let now = 1_000_000;
    const credentials = {
      token: '',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
    });
    const makeSnapshot = (fetchedAt: number): ConnectedServiceQuotaSnapshotV1 => ({
      v: 1,
      serviceId: 'openai-codex',
      profileId: 'work',
      fetchedAt,
      staleAfterMs: 300_000,
      planLabel: 'pro',
      accountLabel: null,
      meters: [{
        meterId: 'primary',
        label: 'Primary',
        used: 50,
        limit: 100,
        unit: 'requests',
        utilizationPct: 50,
        remainingPct: 50,
        resetsAt: 10_000,
        status: 'ok',
        details: {},
      }],
    });

    await expect(coordinator.recordInBandQuotaSnapshot({
      serviceId: 'openai-codex',
      profileId: 'work',
      snapshot: makeSnapshot(now),
    })).resolves.toEqual({ status: 'enqueued', enqueue: 'accepted' });
    await coordinator.flushInBandQuotaPersistence(1_000);

    credentials.token = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJxdW90YS1hY2N0In0.signaturepart';
    now += 1_000;

    await expect(coordinator.recordInBandQuotaSnapshot({
      serviceId: 'openai-codex',
      profileId: 'work',
      snapshot: makeSnapshot(now),
    })).resolves.toEqual({ status: 'enqueued', enqueue: 'accepted' });
    await coordinator.flushInBandQuotaPersistence(1_000);

    expect((api as any).registerProviderAccountUsageSnapshotPlain).toHaveBeenCalledTimes(2);
  });

  it('coalesces in-band quota snapshots and flushes the latest payload', async () => {
    let now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const writtenRemaining: number[] = [];
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async (params: ProviderUsageRegisterPlainArgs) => {
        writtenRemaining.push(Number(params.content.v.meters[0]?.remainingPct ?? -1));
      }),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      quotaPersistenceMinIntervalMs: 5_000,
    });

    const makeSnapshot = (remainingPct: number, fetchedAt: number): ConnectedServiceQuotaSnapshotV1 => ({
      v: 1,
      serviceId: 'openai-codex',
      profileId: 'work',
      fetchedAt,
      staleAfterMs: 300_000,
      planLabel: 'pro',
      accountLabel: null,
      meters: [{
        meterId: 'primary',
        label: 'Primary',
        used: null,
        limit: null,
        unit: 'unknown',
        utilizationPct: 100 - remainingPct,
        remainingPct,
        resetsAt: null,
        status: 'ok',
        details: {},
      }],
    });

    await expect(coordinator.recordInBandQuotaSnapshot({
      serviceId: 'openai-codex',
      profileId: 'work',
      snapshot: makeSnapshot(80, now),
    })).resolves.toEqual({ status: 'enqueued', enqueue: 'accepted' });
    await coordinator.flushInBandQuotaPersistence(1_000);

    now += 1_000;
    await expect(coordinator.recordInBandQuotaSnapshot({
      serviceId: 'openai-codex',
      profileId: 'work',
      snapshot: makeSnapshot(9, now),
    })).resolves.toEqual({ status: 'enqueued', enqueue: 'accepted' });
    now += 100;
    await expect(coordinator.recordInBandQuotaSnapshot({
      serviceId: 'openai-codex',
      profileId: 'work',
      snapshot: makeSnapshot(8, now),
    })).resolves.toEqual({ status: 'enqueued', enqueue: 'coalesced' });

    await coordinator.flushInBandQuotaPersistence(1_000);

    expect(writtenRemaining).toEqual([80, 8]);
  });

  it('resolves account encryption mode at in-band flush time', async () => {
    const now = 1_000_000;
    let connected = false;
    let accountMode: 'plain' | 'e2ee' = 'plain';
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => accountMode),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      quotaPersistenceIsConnected: () => connected,
    });

    await expect(coordinator.recordInBandQuotaSnapshot({
      serviceId: 'openai-codex',
      profileId: 'work',
      snapshot: {
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'work',
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'pro',
        accountLabel: null,
        meters: [],
      },
    })).resolves.toEqual({ status: 'enqueued', enqueue: 'accepted' });
    expect(api.getAccountEncryptionMode).not.toHaveBeenCalled();

    accountMode = 'e2ee';
    connected = true;
    await coordinator.flushInBandQuotaPersistence(1_000);
    expect((api as any).registerProviderAccountUsageSnapshotPlain).not.toHaveBeenCalled();
    expect((api as any).registerProviderAccountUsageSnapshotSealed).toHaveBeenCalledTimes(1);
  });

  it('defers in-band quota persistence when account mode is unknown at flush time', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => {
        throw new Error('mode unavailable');
      }),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      quotaPersistenceMinIntervalMs: 5_000,
    });

    await expect(coordinator.recordInBandQuotaSnapshot({
      serviceId: 'openai-codex',
      profileId: 'work',
      snapshot: {
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'work',
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'pro',
        accountLabel: null,
        meters: [],
      },
    })).resolves.toEqual({ status: 'enqueued', enqueue: 'accepted' });

    await coordinator.flushInBandQuotaPersistence(25);
    expect((api as any).registerProviderAccountUsageSnapshotPlain).not.toHaveBeenCalled();
    expect((api as any).registerProviderAccountUsageSnapshotSealed).not.toHaveBeenCalled();
  });

  it('does not pause same-fingerprint in-band persistence after account mode recovers', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    let now = 1_000_000;
    let modeUnavailable = true;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => {
        if (modeUnavailable) throw new Error('mode unavailable');
        return 'plain' as const;
      }),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      quotaPersistenceMinIntervalMs: 0,
      quotaPersistenceBackoffBaseMs: 10,
      quotaPersistenceBackoffMaxMs: 10,
      quotaPersistenceBackoffJitterRatio: 0,
      quotaPersistenceMaxConsecutiveFailures: 1,
    });
    const snapshot: ConnectedServiceQuotaSnapshotV1 = {
      v: 1,
      serviceId: 'openai-codex',
      profileId: 'work',
      fetchedAt: now,
      staleAfterMs: 300_000,
      planLabel: 'pro',
      accountLabel: null,
      meters: [],
    };

    await coordinator.recordInBandQuotaSnapshot({
      serviceId: 'openai-codex',
      profileId: 'work',
      snapshot,
    });
    const failedFlush = coordinator.flushInBandQuotaPersistence(1);
    await vi.advanceTimersByTimeAsync(1);
    await failedFlush;

    modeUnavailable = false;
    await coordinator.recordInBandQuotaSnapshot({
      serviceId: 'openai-codex',
      profileId: 'work',
      snapshot,
    });
    const recoveryFlush = coordinator.flushInBandQuotaPersistence(100);
    await vi.advanceTimersByTimeAsync(100);
    await recoveryFlush;

    expect((api as any).registerProviderAccountUsageSnapshotPlain).toHaveBeenCalledTimes(1);
  });

  it('does not resolve account mode when daemon server work gate defers persistence', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const serverWorkScheduler = {
      enqueue: vi.fn(async () => ({ status: 'deferred' as const, reason: 'offline' })),
      flushAll: vi.fn(async () => ({ timedOut: false })),
      recordEvent: vi.fn(),
      getSnapshot: vi.fn(() => ({
        pendingKeyCount: 0,
        pendingPayloadBytes: 0,
        purposes: {},
        keys: {},
      })),
    } satisfies NonNullable<ConstructorParameters<typeof ConnectedServiceQuotasCoordinator>[0]['quotaPersistenceServerWorkScheduler']>;
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      quotaPersistenceServerWorkScheduler: serverWorkScheduler,
    });

    await expect(coordinator.recordInBandQuotaSnapshot({
      serviceId: 'openai-codex',
      profileId: 'work',
      snapshot: {
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'work',
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'pro',
        accountLabel: null,
        meters: [],
      },
    })).resolves.toEqual({ status: 'enqueued', enqueue: 'accepted' });

    await coordinator.flushInBandQuotaPersistence(25);

    expect(serverWorkScheduler.enqueue).toHaveBeenCalled();
    expect(api.getAccountEncryptionMode).not.toHaveBeenCalled();
  });

  it('reports quota persistence flush timeout so pending server work can survive shutdown', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const serverWorkScheduler = {
      enqueue: vi.fn(async () => ({ status: 'deferred' as const, reason: 'offline' })),
      flushAll: vi.fn(async () => ({ timedOut: true })),
      recordEvent: vi.fn(),
      getSnapshot: vi.fn(() => ({
        pendingKeyCount: 1,
        pendingPayloadBytes: 128,
        purposes: {
          connectedServiceQuotaPersistence: {
            counters: {
              accepted: 1,
              coalesced: 0,
              suppressed: 0,
              written: 0,
              failed: 0,
              deferred: 1,
              retried: 0,
            },
          },
        },
        keys: {},
      })),
    } satisfies NonNullable<ConstructorParameters<typeof ConnectedServiceQuotasCoordinator>[0]['quotaPersistenceServerWorkScheduler']>;
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      quotaPersistenceServerWorkScheduler: serverWorkScheduler,
    });

    await coordinator.recordInBandQuotaSnapshot({
      serviceId: 'openai-codex',
      profileId: 'work',
      snapshot: {
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'work',
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'pro',
        accountLabel: null,
        meters: [],
      },
    });

    await expect(coordinator.flushInBandQuotaPersistence(25)).resolves.toEqual({
      timedOut: true,
      inProcess: { timedOut: true, drained: false },
      serverWork: { timedOut: true },
    });
    expect(serverWorkScheduler.getSnapshot().pendingKeyCount).toBe(1);
  });

  it('combines in-process quota persistence timeout state with server-work flush state', async () => {
    vi.useFakeTimers();
    const now = 1_000_000;
    const accountMode = createDeferred<'plain'>();
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => await accountMode.promise),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      quotaPersistenceMinIntervalMs: 0,
    });

    await coordinator.recordInBandQuotaSnapshot({
      serviceId: 'openai-codex',
      profileId: 'work',
      snapshot: {
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'work',
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'pro',
        accountLabel: null,
        meters: [],
      },
    });

    const flushed = coordinator.flushInBandQuotaPersistence(25);
    await vi.advanceTimersByTimeAsync(25);

    await expect(flushed).resolves.toEqual({
      timedOut: true,
      inProcess: { timedOut: true, drained: false },
      serverWork: null,
    });
  });

  it('uses daemon server-work Retry-After outcomes as quota persistence backoff', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const serverWorkScheduler = {
      enqueue: vi.fn(async (request) => {
        if (serverWorkScheduler.enqueue.mock.calls.length === 1) {
          return {
            status: 'failed' as const,
            classification: {
              kind: 'rate_limited' as const,
              retryable: true,
              statusCode: 429,
              retryAfterMs: 5_000,
            },
          };
        }
        await request.run(request.payload);
        return { status: 'written' as const };
      }),
      flushAll: vi.fn(async () => ({ timedOut: false })),
      recordEvent: vi.fn(),
      getSnapshot: vi.fn(() => ({
        pendingKeyCount: 0,
        pendingPayloadBytes: 0,
        purposes: {},
        keys: {},
      })),
    } satisfies NonNullable<ConstructorParameters<typeof ConnectedServiceQuotasCoordinator>[0]['quotaPersistenceServerWorkScheduler']>;
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      quotaPersistenceServerWorkScheduler: serverWorkScheduler,
      quotaPersistenceMinIntervalMs: 0,
      quotaPersistenceBackoffBaseMs: 100,
      quotaPersistenceBackoffMaxMs: 100,
      quotaPersistenceBackoffJitterRatio: 0,
      quotaPersistenceMaxConsecutiveFailures: 10,
    });

    await coordinator.recordInBandQuotaSnapshot({
      serviceId: 'openai-codex',
      profileId: 'work',
      snapshot: {
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'work',
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'pro',
        accountLabel: null,
        meters: [],
      },
    });
    const initialFlush = coordinator.flushInBandQuotaPersistence(20);
    await vi.advanceTimersByTimeAsync(20);
    await initialFlush;

    expect(serverWorkScheduler.enqueue).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(4_979);
    expect(serverWorkScheduler.enqueue).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(serverWorkScheduler.enqueue).toHaveBeenCalledTimes(2);
    expect((api as any).registerProviderAccountUsageSnapshotPlain).toHaveBeenCalledTimes(1);
  });

  it('does not mirror server-work owned write attempt counters from the latest-work scheduler', async () => {
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain: vi.fn(async () => {}),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotSealed: vi.fn(async () => {}),
    } as unknown as QuotaApi;
    const serverWorkScheduler = {
      enqueue: vi.fn(async (request) => {
        await request.run(request.payload);
        return { status: 'written' as const };
      }),
      flushAll: vi.fn(async () => ({ timedOut: false })),
      recordEvent: vi.fn(),
      getSnapshot: vi.fn(() => ({
        pendingKeyCount: 0,
        pendingPayloadBytes: 0,
        purposes: {},
        keys: {},
      })),
    } satisfies NonNullable<ConstructorParameters<typeof ConnectedServiceQuotasCoordinator>[0]['quotaPersistenceServerWorkScheduler']>;
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      quotaPersistenceServerWorkScheduler: serverWorkScheduler,
    });

    await coordinator.recordInBandQuotaSnapshot({
      serviceId: 'openai-codex',
      profileId: 'work',
      snapshot: {
        v: 1,
        serviceId: 'openai-codex',
        profileId: 'work',
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'pro',
        accountLabel: null,
        meters: [],
      },
    });
    await coordinator.flushInBandQuotaPersistence(1_000);

    expect(serverWorkScheduler.recordEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'accepted' }));
    expect(serverWorkScheduler.recordEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'written' }));
    expect(serverWorkScheduler.recordEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'failed' }));
    expect(serverWorkScheduler.recordEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'retried' }));
  });

  it('refreshes near-expiry or expired OAuth credentials before quota fetch when credentialRefreshWindowMs is configured', async () => {
    const now = 1_700_000_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const expiredRecord = buildConnectedServiceCredentialRecord({
      now: now - 3_600_000,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now - 60_000,
      oauth: {
        accessToken: 'access-expired',
        refreshToken: 'refresh-valid',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-backup' } },
      },
    });
    const refreshedRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now + 8 * 3_600_000,
      oauth: {
        accessToken: 'access-fresh',
        refreshToken: 'refresh-fresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-backup' } },
      },
    });

    let storedRevision = 'csr_backup0000000000000001';
    let storedRecord = expiredRecord;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        revisionSemantics: 'revisioned' as const,
        credentialRevision: storedRevision,
        content: { t: 'plain' as const, v: storedRecord },
      })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as QuotaApi;

    const observedTokens: string[] = [];
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'claude-subscription',
      fetch: vi.fn(async ({ record }) => {
        if (record.kind === 'oauth') observedTokens.push(record.oauth.accessToken);
        return buildQuotaSnapshotFixture({ serviceId: 'claude-subscription', profileId: 'backup', now, remainingPct: 80 });
      }),
    };
    const refreshConnectedServiceCredentialForQuota = vi.fn(async () => {
      storedRevision = 'csr_backup0000000000000002';
      storedRecord = refreshedRecord;
      return {
        record: refreshedRecord,
        reauthRequired: false,
        credentialRevision: storedRevision,
      };
    });

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      credentialRefreshWindowMs: 10 * 60_000,
      refreshConnectedServiceCredentialForQuota,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'backup' } },
      },
    });

    await coordinator.tickOnce();

    expect(refreshConnectedServiceCredentialForQuota).toHaveBeenCalledWith({
      serviceId: 'claude-subscription',
      profileId: 'backup',
      force: false,
      reason: 'near_expiry',
      expectedCredentialRevision: 'csr_backup0000000000000001',
    });
    expect(observedTokens).toEqual(['access-fresh']);
  });

  it('aborts quota fetch instead of logging 401 retryable when near-expiry refresh proves reauthRequired', async () => {
    const now = 1_700_000_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const expiredRecord = buildConnectedServiceCredentialRecord({
      now: now - 3_600_000,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now - 60_000,
      oauth: {
        accessToken: 'access-expired',
        refreshToken: 'refresh-revoked',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-backup' } },
      },
    });

    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        revisionSemantics: 'revisioned' as const,
        credentialRevision: 'csr_backup0000000000000001',
        content: { t: 'plain' as const, v: expiredRecord },
      })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'claude-subscription',
      fetch: vi.fn(async () => {
        throw Object.assign(new Error('should not fetch with expired revoked token'), {
          quotaFetchErrorCode: 'auth_failure',
          status: 401,
        });
      }),
    };
    const refreshConnectedServiceCredentialForQuota = vi.fn(async () => ({
      record: null,
      reauthRequired: true,
    }));

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      credentialRefreshWindowMs: 10 * 60_000,
      refreshConnectedServiceCredentialForQuota,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'backup' } },
      },
    });

    await coordinator.tickOnce();

    expect(refreshConnectedServiceCredentialForQuota).toHaveBeenCalledTimes(1);
    expect(fetcher.fetch).not.toHaveBeenCalled();
    expect(api.updateConnectedServiceCredentialHealth).not.toHaveBeenCalled();
  });

  it('probes OAuth refresh immediately on the first 401 when the OAuth credential expiresAt is already past', async () => {
    const now = 1_700_000_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const expiredRecord = buildConnectedServiceCredentialRecord({
      now: now - 3_600_000,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now - 60_000,
      oauth: {
        accessToken: 'access-expired',
        refreshToken: 'refresh-revoked',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-backup' } },
      },
    });

    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        revisionSemantics: 'revisioned' as const,
        credentialRevision: 'csr_backup0000000000000001',
        content: { t: 'plain' as const, v: expiredRecord },
      })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'claude-subscription',
      fetch: vi.fn(async () => {
        throw Object.assign(new Error('provider auth failed'), {
          quotaFetchErrorCode: 'auth_failure',
          status: 401,
        });
      }),
    };
    const refreshConnectedServiceCredentialForQuota = vi.fn(async (input: { force: boolean; reason: string }) => {
      // Simulate near_expiry returning null while force auth_failure probe proves reauthRequired
      if (input.reason === 'near_expiry') return null;
      return { record: null, reauthRequired: true };
    });

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      credentialRefreshWindowMs: 10 * 60_000,
      refreshConnectedServiceCredentialForQuota,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'backup' } },
      },
    });

    await coordinator.tickOnce();

    expect(refreshConnectedServiceCredentialForQuota).toHaveBeenCalledWith({
      serviceId: 'claude-subscription',
      profileId: 'backup',
      force: true,
      reason: 'auth_failure',
      expectedCredentialRevision: 'csr_backup0000000000000001',
    });
  });

  it('honors probe deadline signal when near-expiry credential refresh stalls in probeGroupQuotaSnapshots', async () => {
    vi.useFakeTimers();
    try {
      const startWallClock = 1_700_000_000_000;
      vi.setSystemTime(startWallClock);
      const credentials = {
        token: 'happy-token',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
      } satisfies Credentials;
      const expiringRecord = buildConnectedServiceCredentialRecord({
        now: startWallClock - 3_600_000,
        serviceId: 'claude-subscription',
        profileId: 'backup',
        kind: 'oauth',
        expiresAt: startWallClock + 60_000,
        oauth: {
          accessToken: 'access-expiring',
          refreshToken: 'refresh-expiring',
          idToken: null,
          scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
          tokenType: 'Bearer',
          providerAccountId: 'acct-backup',
          providerEmail: 'backup@example.com',
          raw: { claudeAiOauth: { organizationUuid: 'org-backup' } },
        },
      });
      const api = {
        getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
        getAccountEncryptionModeUncached: vi.fn(async () => 'plain' as const),
        getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
        getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: expiringRecord } })),
        getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
        getConnectedServiceCredentialSealed: vi.fn(async () => null),
        getConnectedServiceAuthGroup: vi.fn(async () => ({
          v: 1 as const,
          serviceId: 'claude-subscription' as const,
          groupId: 'pool-a',
          displayName: 'Pool A',
          generation: 1,
          runtimeStateRevision: 1,
          activeProfileId: 'primary',
          policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
          state: { v: 1 as const },
          members: ['primary', 'backup'].map((profileId, index) => ({
            v: 1 as const,
            serviceId: 'claude-subscription' as const,
            groupId: 'pool-a',
            profileId,
            priority: index,
            enabled: true,
            state: {},
            createdAt: 1,
            updatedAt: 1,
          })),
          createdAt: 1,
          updatedAt: 1,
        })),
      } as unknown as QuotaApi;

      let markRefreshStarted!: () => void;
      const refreshStarted = new Promise<void>((resolve) => {
        markRefreshStarted = resolve;
      });
      let releaseStalledRefresh!: () => void;
      const stalledRefresh = new Promise<{ record: null; reauthRequired: false }>((resolve) => {
        releaseStalledRefresh = () => resolve({ record: null, reauthRequired: false });
      });
      const fetcher: ConnectedServiceQuotaFetcher = {
        serviceId: 'claude-subscription',
        fetch: vi.fn(async () => null),
      };
      const refreshConnectedServiceCredentialForQuota = vi.fn(async () => {
        markRefreshStarted();
        return await stalledRefresh;
      });

      const coordinator = new ConnectedServiceQuotasCoordinator({
        api,
        credentials,
        runtimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
        quotaFetchers: [fetcher],
        now: () => Date.now(),
        randomBytes: (length: number) => randomBytes(length),
        credentialRefreshWindowMs: 10 * 60_000,
        refreshConnectedServiceCredentialForQuota,
      });

      const probePromise = coordinator.probeGroupQuotaSnapshots({
        serviceId: 'claude-subscription',
        groupId: 'pool-a',
        profileIds: ['backup'],
        deadlineAtMs: startWallClock + 40,
      });

      await refreshStarted;
      await vi.advanceTimersByTimeAsync(50);
      const probeResult = await probePromise;

      expect(refreshConnectedServiceCredentialForQuota).toHaveBeenCalledTimes(1);
      expect(probeResult).toMatchObject({
        status: 'incomplete',
        reason: 'deadline_exceeded',
        completedProfileCount: 0,
        completedProfileIds: [],
      });
      expect(fetcher.fetch).not.toHaveBeenCalled();
      releaseStalledRefresh();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['refresh', 'health'] as const)('honors the group probe deadline when the %s request stalls after a 401', async (stalledPhase) => {
    vi.useFakeTimers();
    try {
      const startWallClock = 1_700_000_000_000;
      vi.setSystemTime(startWallClock);
      const credentials = {
        token: 'happy-token',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
      } satisfies Credentials;
      const expiredRecord = buildConnectedServiceCredentialRecord({
        now: startWallClock - 3_600_000,
        serviceId: 'claude-subscription',
        profileId: 'backup',
        kind: 'oauth',
        expiresAt: startWallClock - 60_000,
        oauth: {
          accessToken: 'access-expired',
          refreshToken: 'refresh-expired',
          idToken: null,
          scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
          tokenType: 'Bearer',
          providerAccountId: 'acct-backup',
          providerEmail: 'backup@example.com',
          raw: { claudeAiOauth: { organizationUuid: 'org-backup' } },
        },
      });
      const healthStarted = createDeferred<void>();
      const releaseHealth = createDeferred<void>();
      const updateHealth = vi.fn(async () => {
        healthStarted.resolve();
        if (stalledPhase === 'health') await releaseHealth.promise;
      });
      const api = {
        getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
        getAccountEncryptionModeUncached: vi.fn(async () => 'plain' as const),
        getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
        getConnectedServiceCredentialPlain: vi.fn(async () => ({
          revisionSemantics: 'revisioned' as const,
          credentialRevision: 'csr_backup0000000000000001',
          content: { t: 'plain' as const, v: expiredRecord },
        })),
        getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
        getConnectedServiceCredentialSealed: vi.fn(async () => null),
        updateConnectedServiceCredentialHealth: updateHealth,
        getConnectedServiceAuthGroup: vi.fn(async () => ({
          v: 1 as const,
          serviceId: 'claude-subscription' as const,
          groupId: 'pool-a',
          displayName: 'Pool A',
          generation: 1,
          runtimeStateRevision: 1,
          activeProfileId: 'primary',
          policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
          state: { v: 1 as const },
          members: ['primary', 'backup'].map((profileId, index) => ({
            v: 1 as const,
            serviceId: 'claude-subscription' as const,
            groupId: 'pool-a',
            profileId,
            priority: index,
            enabled: true,
            state: {},
            createdAt: 1,
            updatedAt: 1,
          })),
          createdAt: 1,
          updatedAt: 1,
        })),
      } as unknown as QuotaApi;

      let markAuthProbeStarted!: () => void;
      const authProbeStarted = new Promise<void>((resolve) => {
        markAuthProbeStarted = resolve;
      });
      let releaseStalledAuthProbe!: () => void;
      const stalledAuthProbe = new Promise<{ record: null; reauthRequired: true }>((resolve) => {
        releaseStalledAuthProbe = () => resolve({ record: null, reauthRequired: true });
      });
      const fetcher: ConnectedServiceQuotaFetcher = {
        serviceId: 'claude-subscription',
        fetch: vi.fn(async () => {
          throw Object.assign(new Error('provider auth failed'), { quotaFetchErrorCode: 'auth_failure', status: 401 });
        }),
      };
      const refreshConnectedServiceCredentialForQuota = vi.fn(async (input: { reason: string }) => {
        if (input.reason === 'near_expiry') return null;
        markAuthProbeStarted();
        return stalledPhase === 'refresh' ? await stalledAuthProbe : null;
      });

      const coordinator = new ConnectedServiceQuotasCoordinator({
        api,
        credentials,
        runtimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
        quotaFetchers: [fetcher],
        now: () => Date.now(),
        randomBytes: (length: number) => randomBytes(length),
        credentialRefreshWindowMs: 10 * 60_000,
        refreshConnectedServiceCredentialForQuota,
      });

      const probePromise = coordinator.probeGroupQuotaSnapshots({
        serviceId: 'claude-subscription',
        groupId: 'pool-a',
        profileIds: ['backup'],
        deadlineAtMs: startWallClock + 40,
      });

      let completed: Awaited<typeof probePromise> | undefined;
      void probePromise.then(result => { completed = result; });
      await (stalledPhase === 'refresh' ? authProbeStarted : healthStarted.promise);
      await vi.advanceTimersByTimeAsync(50);
      const probeResult = completed;
      releaseStalledAuthProbe();
      releaseHealth.resolve();

      expect(probeResult).toMatchObject({
        status: 'incomplete',
        reason: 'deadline_exceeded',
        completedProfileCount: 0,
        completedProfileIds: [],
      });
      if (stalledPhase === 'refresh') expect(updateHealth).not.toHaveBeenCalled();
      else expect(updateHealth).toHaveBeenCalledWith(expect.objectContaining({ signal: expect.any(AbortSignal) }));
    } finally {
      vi.useRealTimers();
    }
  });

  it('settles pending manual refreshRequestedAt without probing /api/oauth/usage when near-expiry refresh returns reauthRequired', async () => {
    const now = 1_700_000_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const expiredRecord = buildConnectedServiceCredentialRecord({
      now: now - 3_600_000,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now - 60_000,
      oauth: {
        accessToken: 'access-expired',
        refreshToken: 'refresh-revoked',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-backup' } },
      },
    });
    const persisted: ProviderUsageRegisterPlainArgs[] = [];
    const registerProviderAccountUsageSnapshotPlain = vi.fn(async (args: ProviderUsageRegisterPlainArgs) => {
      persisted.push(args);
    });
    const updateHealth = vi.fn(async () => {});
    const getAccountEncryptionMode = vi.fn(async () => 'plain' as const);
    const api = {
      getAccountEncryptionMode,
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => ({
        content: {
          t: 'plain' as const,
          v: {
            v: 1,
            serviceId: 'claude-subscription',
            profileId: 'backup',
            fetchedAt: now - 10_000,
            staleAfterMs: 300_000,
            planLabel: 'Max',
            accountLabel: 'backup@example.com',
            activeAccountId: 'acct-backup',
            providerOrganizationId: 'org-backup',
            meters: [],
          },
        },
        metadata: {
          fetchedAt: now - 10_000,
          staleAfterMs: 300_000,
          status: 'ok' as const,
          refreshRequestedAt: now - 1_000,
        },
      })),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        revisionSemantics: 'revisioned' as const,
        credentialRevision: 'csr_backup0000000000000001',
        content: { t: 'plain' as const, v: expiredRecord },
      })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain,
      updateConnectedServiceCredentialHealth: updateHealth,
    } as unknown as QuotaApi;

    const accountUsageStore = createProviderAccountUsageStore();
    const accountUsagePersistence = createProviderAccountUsagePersistenceScheduler({
      api: { getAccountEncryptionMode, registerProviderAccountUsageSnapshotPlain },
      now: () => now,
      fingerprintKey: new Uint8Array(32).fill(1),
    });

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'claude-subscription',
      fetch: vi.fn(async () => null),
    };
    const refreshConnectedServiceCredentialForQuota = vi.fn(async () => ({
      record: null,
      reauthRequired: true,
    }));

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      accountUsageStore,
      accountUsagePersistence,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      credentialRefreshWindowMs: 10 * 60_000,
      refreshConnectedServiceCredentialForQuota,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'backup' } },
      },
    });

    try {
      await coordinator.tickOnce();
      await accountUsagePersistence.flush(1_000);

      expect(refreshConnectedServiceCredentialForQuota).toHaveBeenCalledTimes(1);
      expect(fetcher.fetch).not.toHaveBeenCalled();
      expect(updateHealth).not.toHaveBeenCalled();
      expect(persisted).toHaveLength(1);
      expect(persisted[0]!.metadata).toMatchObject({
        status: 'error',
        fetchedAt: now - 10_000,
      });
      expect(persisted[0]!.content.v).toMatchObject({
        state: 'error_last_known_good',
        diagnostics: [expect.objectContaining({ kind: 'provider_http', code: 'auth_failure', status: 401, observedAtMs: now })],
      });
    } finally {
      accountUsagePersistence.dispose();
    }
  });

  it('does not publish needs_reauth fallback against a newer replacement revision when near-expiry refresh reports an older reauthCredentialRevision', async () => {
    const now = 1_700_000_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const replacementRecord = buildConnectedServiceCredentialRecord({
      now: now - 3_500_000,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access-replacement-b',
        refreshToken: 'refresh-replacement-b',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-backup' } },
      },
    });
    const updateHealth = vi.fn(async () => {});
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        revisionSemantics: 'revisioned' as const,
        credentialRevision: 'csr_replacementbbbbbbb0002',
        content: { t: 'plain' as const, v: replacementRecord },
      })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      updateConnectedServiceCredentialHealth: updateHealth,
    } as unknown as QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'claude-subscription',
      fetch: vi.fn(async () => null),
    };
    const refreshConnectedServiceCredentialForQuota = vi.fn(async () => ({
      record: null,
      reauthRequired: true,
      reauthCredentialRevision: 'csr_supersededaaaaaaaa0001',
    }));

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      credentialRefreshWindowMs: 10 * 60_000,
      refreshConnectedServiceCredentialForQuota,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'backup' } },
      },
    });

    await coordinator.tickOnce();

    expect(updateHealth).not.toHaveBeenCalled();
    expect(fetcher.fetch).toHaveBeenCalledTimes(1);
  });

  it('preserves reauthRequired when canonical reread matches reauthCredentialRevision even if different from initial read', async () => {
    const now = 1_700_000_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const revARecord = buildConnectedServiceCredentialRecord({
      now: now - 3_600_000,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now - 60_000,
      oauth: {
        accessToken: 'access-a',
        refreshToken: 'refresh-a',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-backup' } },
      },
    });
    const revBRecord = buildConnectedServiceCredentialRecord({
      now: now - 3_500_000,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'access-b',
        refreshToken: 'refresh-revoked-b',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-backup' } },
      },
    });

    let readCount = 0;
    const updateHealth = vi.fn(async () => {});
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => {
        readCount += 1;
        return readCount === 1
          ? { revisionSemantics: 'revisioned' as const, credentialRevision: 'csr_revaaaaaaaaaaaaaaa0001', content: { t: 'plain' as const, v: revARecord } }
          : { revisionSemantics: 'revisioned' as const, credentialRevision: 'csr_revbbbbbbbbbbbbbbb0002', content: { t: 'plain' as const, v: revBRecord } };
      }),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      updateConnectedServiceCredentialHealth: updateHealth,
    } as unknown as QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'claude-subscription',
      fetch: vi.fn(async () => null),
    };
    const refreshConnectedServiceCredentialForQuota = vi.fn(async () => ({
      record: null,
      reauthRequired: true,
      reauthCredentialRevision: 'csr_revbbbbbbbbbbbbbbb0002',
    }));

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      credentialRefreshWindowMs: 10 * 60_000,
      refreshConnectedServiceCredentialForQuota,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'backup' } },
      },
    });

    await coordinator.tickOnce();

    expect(fetcher.fetch).not.toHaveBeenCalled();
    expect(updateHealth).not.toHaveBeenCalled();
  });

  it('rereads canonical credential rather than substituting a superseded in-flight success record', async () => {
    const now = 1_700_000_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const replacementRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access-replacement-b',
        refreshToken: 'refresh-replacement-b',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-backup' } },
      },
    });
    const staleRotatedARecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now + 8 * 3_600_000,
      oauth: {
        accessToken: 'access-superseded-a-rotated',
        refreshToken: 'refresh-superseded-a-rotated',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-backup' } },
      },
    });

    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        revisionSemantics: 'revisioned' as const,
        credentialRevision: 'csr_revbbbbbbbbbbbbbbb0002',
        content: { t: 'plain' as const, v: replacementRecord },
      })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;

    const observedTokens: string[] = [];
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'claude-subscription',
      fetch: vi.fn(async ({ record }) => {
        if (record.kind === 'oauth') observedTokens.push(record.oauth.accessToken);
        return null;
      }),
    };
    // Simulate joining an older in-flight A -> A' rotation while store already holds B
    const refreshConnectedServiceCredentialForQuota = vi.fn(async () => ({
      record: staleRotatedARecord,
      reauthRequired: false,
      credentialRevision: 'csr_rotatedaaaaaaaaaaa0001',
    }));

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      credentialRefreshWindowMs: 10 * 60_000,
      refreshConnectedServiceCredentialForQuota,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'backup' } },
      },
    });

    await coordinator.tickOnce();

    expect(observedTokens).toEqual(['access-replacement-b']);
  });

  it('discards stale reauth verdict even when reauthCredentialRevision matched the initial read if canonical storage moved to replacement B', async () => {
    const now = 1_700_000_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const revARecord = buildConnectedServiceCredentialRecord({
      now: now - 3_600_000,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now - 60_000,
      oauth: {
        accessToken: 'access-stale-a',
        refreshToken: 'refresh-stale-a',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-backup' } },
      },
    });
    const revBRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now + 8 * 3_600_000,
      oauth: {
        accessToken: 'access-healthy-b',
        refreshToken: 'refresh-healthy-b',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-backup' } },
      },
    });

    let readCount = 0;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => {
        readCount += 1;
        return readCount === 1
          ? { revisionSemantics: 'revisioned' as const, credentialRevision: 'csr_revaaaaaaaaaaaaaaa0001', content: { t: 'plain' as const, v: revARecord } }
          : { revisionSemantics: 'revisioned' as const, credentialRevision: 'csr_revbbbbbbbbbbbbbbb0002', content: { t: 'plain' as const, v: revBRecord } };
      }),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as QuotaApi;

    const observedTokens: string[] = [];
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'claude-subscription',
      fetch: vi.fn(async ({ record }) => {
        if (record.kind === 'oauth') observedTokens.push(record.oauth.accessToken);
        return null;
      }),
    };
    const refreshConnectedServiceCredentialForQuota = vi.fn(async () => ({
      record: null,
      reauthRequired: true,
      reauthCredentialRevision: 'csr_revaaaaaaaaaaaaaaa0001',
    }));

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      credentialRefreshWindowMs: 10 * 60_000,
      refreshConnectedServiceCredentialForQuota,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'backup' } },
      },
    });

    await coordinator.tickOnce();

    expect(observedTokens).toEqual(['access-healthy-b']);
  });

  it('marks credential unavailable rather than falling back to pre-refresh A when canonical verification GET fails', async () => {
    const now = 1_700_000_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const expiredARecord = buildConnectedServiceCredentialRecord({
      now: now - 3_600_000,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now - 60_000,
      oauth: {
        accessToken: 'access-expired-a',
        refreshToken: 'refresh-a',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-backup' } },
      },
    });
    const rotatedBRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now + 8 * 3_600_000,
      oauth: {
        accessToken: 'access-rotated-b',
        refreshToken: 'refresh-b',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-backup' } },
      },
    });
    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: expiredARecord,
      randomBytes: (length: number) => randomBytes(length),
    });

    let sealedReadCount = 0;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'e2ee' as const),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => null),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialSealed: vi.fn(async () => {
        sealedReadCount += 1;
        if (sealedReadCount === 1) {
          return {
            revisionSemantics: 'revisioned' as const,
            credentialRevision: 'csr_sealedaaaaaaaaaaaa0001',
            sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
            metadata: { kind: 'oauth' },
          };
        }
        throw new Error('transient sealed read failure during verification');
      }),
    } as unknown as QuotaApi;

    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'claude-subscription',
      fetch: vi.fn(async () => null),
    };
    const refreshConnectedServiceCredentialForQuota = vi.fn(async () => ({
      record: rotatedBRecord,
      reauthRequired: false,
      credentialRevision: 'csr_sealedbbbbbbbbbbbb0002',
    }));

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      credentialRefreshWindowMs: 10 * 60_000,
      refreshConnectedServiceCredentialForQuota,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'backup' } },
      },
    });

    await coordinator.tickOnce();

    expect(fetcher.fetch).not.toHaveBeenCalled();
  });

  it.each([
    { scenario: 'recovers from a failed credential verification', replaceCredential: false, failFirstWrite: false },
    { scenario: 'fetches with a replacement credential despite the old health status', replaceCredential: true, failFirstWrite: false },
    { scenario: 'retries a failed direct quota outcome write', replaceCredential: false, failFirstWrite: true },
  ])('$scenario while settling a manual quota refresh', async ({ replaceCredential, failFirstWrite }) => {
    const now = 1_700_000_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const expiredARecord = buildConnectedServiceCredentialRecord({
      now: now - 3_600_000,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now - 60_000,
      oauth: {
        accessToken: 'access-expired-a',
        refreshToken: 'refresh-revoked-a',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-backup' } },
      },
    });

    const replacementRecord = buildConnectedServiceCredentialRecord({
      ...expiredARecord,
      kind: 'oauth',
      now,
      expiresAt: now + 3_600_000,
      oauth: {
        ...expiredARecord.oauth!,
        accessToken: 'replacement-healthy',
        refreshToken: 'replacement-valid',
        raw: { claudeAiOauth: { organizationUuid: 'org-backup' } },
      },
    });
    const quotaSnapshot: ConnectedServiceQuotaSnapshotV1 = {
      v: 1,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      fetchedAt: now,
      staleAfterMs: 300_000,
      planLabel: 'Max',
      accountLabel: 'backup@example.com',
      activeAccountId: 'acct-backup',
      providerOrganizationId: 'org-backup',
      meters: [],
    };
    const persisted: ProviderUsageRegisterPlainArgs[] = [];
    let quotaWriteAttempts = 0;
    const registerProviderAccountUsageSnapshotPlain = vi.fn(async (args: ProviderUsageRegisterPlainArgs) => {
      quotaWriteAttempts += 1;
      if (failFirstWrite && quotaWriteAttempts === 1) throw new Error('transient quota write failure');
      persisted.push(args);
    });
    let tickPhase = 1;
    let plainReadCount = 0;
    const getAccountEncryptionMode = vi.fn(async () => 'plain' as const);
    const api = {
      getAccountEncryptionMode,
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'claude-subscription' as const,
        profiles: [{
          profileId: 'backup',
          status: tickPhase === 1 ? ('connected' as const) : ('needs_reauth' as const),
        }],
      })),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => ({
        content: {
          t: 'plain' as const,
          v: { ...quotaSnapshot, fetchedAt: now - 10_000 },
        },
        metadata: {
          fetchedAt: now - 10_000,
          staleAfterMs: 300_000,
          status: 'ok' as const,
          refreshRequestedAt: now - 500,
        },
      })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => {
        plainReadCount += 1;
        // The verification read fails after refresh reports A needs reconnection.
        if (tickPhase === 1 && plainReadCount === 2) {
          throw new Error('transient plain read failure');
        }
        const isReplacement = replaceCredential && tickPhase === 2;
        return {
          revisionSemantics: 'revisioned' as const,
          credentialRevision: isReplacement ? 'csr_verifybbbbbbbbbbbb0002' : 'csr_verifyaaaaaaaaaaaa0001',
          content: { t: 'plain' as const, v: isReplacement ? replacementRecord : expiredARecord },
        };
      }),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain,
    } as unknown as QuotaApi;

    const accountUsageStore = createProviderAccountUsageStore();
    const accountUsagePersistence = failFirstWrite ? undefined : createProviderAccountUsagePersistenceScheduler({
      api: { getAccountEncryptionMode, registerProviderAccountUsageSnapshotPlain },
      now: () => now,
      fingerprintKey: new Uint8Array(32).fill(1),
    });
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'claude-subscription',
      fetch: vi.fn(async () => quotaSnapshot),
    };
    const refreshConnectedServiceCredentialForQuota = vi.fn(async () => ({
      record: null,
      reauthRequired: true,
      reauthCredentialRevision: 'csr_verifyaaaaaaaaaaaa0001',
    }));

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      accountUsageStore,
      accountUsagePersistence,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      credentialRefreshWindowMs: 10 * 60_000,
      refreshConnectedServiceCredentialForQuota,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'backup' } },
      },
    });

    try {
      await coordinator.tickOnce();
      await accountUsagePersistence?.flush(1_000);
      expect(fetcher.fetch).not.toHaveBeenCalled();
      expect(persisted).toHaveLength(0);

      // The listing still describes A, even if it has been replaced in storage.
      tickPhase = 2;
      await coordinator.tickOnce();
      await accountUsagePersistence?.flush(1_000);
      if (failFirstWrite) {
        expect(quotaWriteAttempts).toBe(1);
        expect(persisted).toHaveLength(0);
        await coordinator.tickOnce();
        expect(quotaWriteAttempts).toBe(2);
      }
      expect(refreshConnectedServiceCredentialForQuota).toHaveBeenCalledTimes(1);
      if (replaceCredential) {
        expect(fetcher.fetch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          record: expect.objectContaining({ oauth: expect.objectContaining({ accessToken: 'replacement-healthy' }) }),
        }));
        expect(persisted).toHaveLength(1);
        expect(persisted[0]!.metadata).toMatchObject({ status: 'ok' });
        return;
      }
      expect(fetcher.fetch).not.toHaveBeenCalled();
      expect(persisted).toHaveLength(1);
      expect(persisted[0]!.metadata).toMatchObject({ status: 'error' });
      expect(persisted[0]!.content.v).toMatchObject({
        state: 'error_last_known_good',
        diagnostics: [expect.objectContaining({ kind: 'provider_http', code: 'auth_failure', status: 401 })],
      });
    } finally {
      accountUsagePersistence?.dispose();
    }
  });

  it('retries a manual quota refresh that failed before its quota call once the profile turns needs_reauth', async () => {
    const now = 1_700_000_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const record = buildConnectedServiceCredentialRecord({
      now: now - 60_000,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'access-a',
        refreshToken: 'refresh-a',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-backup' } },
      },
    });
    const quotaSnapshot: ConnectedServiceQuotaSnapshotV1 = {
      v: 1,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      fetchedAt: now,
      staleAfterMs: 300_000,
      planLabel: 'Max',
      accountLabel: 'backup@example.com',
      activeAccountId: 'acct-backup',
      providerOrganizationId: 'org-backup',
      meters: [],
    };
    const persisted: ProviderUsageRegisterPlainArgs[] = [];
    const registerProviderAccountUsageSnapshotPlain = vi.fn(async (args: ProviderUsageRegisterPlainArgs) => {
      persisted.push(args);
    });
    let profileStatus: 'connected' | 'needs_reauth' = 'connected';
    let credentialStoreUp = false;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'claude-subscription' as const,
        profiles: [{ profileId: 'backup', status: profileStatus }],
      })),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => ({
        content: { t: 'plain' as const, v: { ...quotaSnapshot, fetchedAt: now - 10_000 } },
        metadata: {
          fetchedAt: now - 10_000,
          staleAfterMs: 300_000,
          status: 'ok' as const,
          refreshRequestedAt: now - 500,
        },
      })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => {
        if (!credentialStoreUp) throw new Error('transient credential read failure');
        return {
          revisionSemantics: 'revisioned' as const,
          credentialRevision: 'csr_prequotaaaaaaaaaaaa0001',
          content: { t: 'plain' as const, v: record },
        };
      }),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain,
    } as unknown as QuotaApi;
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'claude-subscription',
      fetch: vi.fn(async () => quotaSnapshot),
    };
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      accountUsageStore: createProviderAccountUsageStore(),
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      credentialRefreshWindowMs: 10 * 60_000,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'backup' } },
      },
    });

    await coordinator.tickOnce();
    expect(fetcher.fetch).not.toHaveBeenCalled();

    // The credential store recovers while another daemon marks the profile for reconnection.
    credentialStoreUp = true;
    profileStatus = 'needs_reauth';
    await coordinator.tickOnce();

    expect(fetcher.fetch).toHaveBeenCalledTimes(1);
    expect(persisted).toHaveLength(1);
  });

  it.each([
    { scenario: 'recovers from failed credential verification', nextStatus: 'needs_reauth', quotaNetworkError: false },
    { scenario: 'stops retrying a deleted profile', nextStatus: 'deleted', quotaNetworkError: false },
    { scenario: 'retries a quota error after scheduled OAuth rejection', nextStatus: 'needs_reauth', quotaNetworkError: true },
  ] as const)('$scenario for a discovery-only pending manual refresh', async ({ nextStatus, quotaNetworkError }) => {
    let now = 1_700_000_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const expiredARecord = buildConnectedServiceCredentialRecord({
      now: now - 3_600_000,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: quotaNetworkError ? now + 3_600_000 : now - 60_000,
      oauth: {
        accessToken: 'access-expired-a',
        refreshToken: 'refresh-revoked-a',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-backup' } },
      },
    });

    const persisted: ProviderUsageRegisterPlainArgs[] = [];
    const registerProviderAccountUsageSnapshotPlain = vi.fn(async (args: ProviderUsageRegisterPlainArgs) => {
      if (quotaNetworkError && tickPhase === 1) throw new Error('transient usage write failure');
      persisted.push(args);
    });
    let tickPhase = 1;
    let plainReadCount = 0;
    const getAccountEncryptionMode = vi.fn(async () => 'plain' as const);
    const api = {
      getAccountEncryptionMode,
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'claude-subscription' as const,
        profiles: tickPhase > 1 && nextStatus === 'deleted' ? [] : [{
          profileId: 'backup',
          status: tickPhase === 1 ? ('connected' as const) : ('needs_reauth' as const),
        }],
      })),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => ({
        content: {
          t: 'plain' as const,
          v: {
            v: 1,
            serviceId: 'claude-subscription',
            profileId: 'backup',
            fetchedAt: now - 10_000,
            staleAfterMs: 300_000,
            planLabel: 'Max',
            accountLabel: 'backup@example.com',
            activeAccountId: 'acct-backup',
            providerOrganizationId: 'org-backup',
            meters: [],
          },
        },
        metadata: {
          fetchedAt: now - 10_000,
          staleAfterMs: 300_000,
          status: 'ok' as const,
          refreshRequestedAt: now - 500,
        },
      })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => {
        plainReadCount += 1;
        if (tickPhase > 1 && nextStatus === 'deleted') return null;
        if (!quotaNetworkError && tickPhase === 1 && plainReadCount === 2) {
          throw new Error('transient plain read failure');
        }
        return {
          revisionSemantics: 'revisioned' as const,
          credentialRevision: 'csr_verifyaaaaaaaaaaaa0001',
          content: { t: 'plain' as const, v: expiredARecord },
        };
      }),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      registerProviderAccountUsageSnapshotPlain,
    } as unknown as QuotaApi;

    const accountUsageStore = createProviderAccountUsageStore();
    const accountUsagePersistence = createProviderAccountUsagePersistenceScheduler({
      api: { getAccountEncryptionMode, registerProviderAccountUsageSnapshotPlain },
      now: () => now,
      fingerprintKey: new Uint8Array(32).fill(1),
    });
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'claude-subscription',
      fetch: vi.fn(async () => {
        if (quotaNetworkError) throw new ConnectedServiceQuotaFetchError('offline', { quotaFetchErrorCode: 'network' });
        return null;
      }),
    };
    const refreshConnectedServiceCredentialForQuota = vi.fn(async () => ({
      record: null,
      reauthRequired: true,
      reauthCredentialRevision: 'csr_verifyaaaaaaaaaaaa0001',
    }));

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      accountUsageStore,
      accountUsagePersistence: quotaNetworkError ? undefined : accountUsagePersistence,
      quotaFetchers: [fetcher],
      discoveryEnabled: true,
      discoveryIntervalMs: 60_000,
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      credentialRefreshWindowMs: 10 * 60_000,
      refreshConnectedServiceCredentialForQuota,
    });

    try {
      // No registered spawn target — discovered strictly via listConnectedServiceProfiles
      await coordinator.tickOnce();
      await accountUsagePersistence.flush(1_000);
      expect(fetcher.fetch).toHaveBeenCalledTimes(quotaNetworkError ? 1 : 0);
      expect(persisted).toHaveLength(0);

      // Advance past discoveryIntervalMs so discovery runs again and sees needs_reauth (excluded from usableProfileIds)
      tickPhase = 2;
      now += 120_000;
      await coordinator.tickOnce();
      await accountUsagePersistence.flush(1_000);
      if (nextStatus === 'deleted') {
        expect(api.getConnectedServiceQuotaSnapshotPlain).toHaveBeenCalledTimes(1);
        await coordinator.tickOnce();
        expect(api.getConnectedServiceQuotaSnapshotPlain).toHaveBeenCalledTimes(1);
        expect(persisted).toHaveLength(0);
        return;
      }
      expect(fetcher.fetch).toHaveBeenCalledTimes(quotaNetworkError ? 1 : 0);
      expect(refreshConnectedServiceCredentialForQuota).toHaveBeenCalledTimes(quotaNetworkError ? 0 : 1);
      expect(persisted).toHaveLength(1);
      expect(persisted[0]!.metadata).toMatchObject({ status: 'error' });
      expect(persisted[0]!.content.v).toMatchObject({
        state: 'error_last_known_good',
        diagnostics: [expect.objectContaining({
          kind: 'provider_http',
          ...(quotaNetworkError ? { code: 'network' } : { code: 'auth_failure', status: 401 }),
        })],
      });
    } finally {
      accountUsagePersistence.dispose();
    }
  });

  it.each([
    { replacementOrganization: 'org-backup', replacementFetchFails: false },
    { replacementOrganization: 'org-replacement', replacementFetchFails: true },
  ])('settles paused manual usage safely after credential replacement in $replacementOrganization', async ({
    replacementOrganization, replacementFetchFails,
  }) => {
    let now = 1_700_000_000_000;
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    const revA = 'csr_manualaaaaaaaaaaaa0001';
    const revB = 'csr_manualbbbbbbbbbbbb0002';
    const expiredARecord = buildConnectedServiceCredentialRecord({
      now: now - 3_600_000,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now - 60_000,
      oauth: {
        accessToken: 'access-expired-a',
        refreshToken: 'refresh-revoked-a',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-backup' } },
      },
    });
    const healthyBRecord = buildConnectedServiceCredentialRecord({
      ...expiredARecord,
      kind: 'oauth',
      now,
      expiresAt: now + 3_600_000,
      oauth: {
        ...expiredARecord.oauth!,
        accessToken: 'access-healthy-b',
        refreshToken: 'refresh-healthy-b',
        raw: { claudeAiOauth: { organizationUuid: replacementOrganization } },
      },
    });
    const persisted: ProviderUsageRegisterPlainArgs[] = [];
    let allowUsageWrite = false;
    const registerProviderAccountUsageSnapshotPlain = vi.fn(async (args: ProviderUsageRegisterPlainArgs) => {
      if (!allowUsageWrite) throw new Error('relay_unavailable');
      persisted.push(args);
    });
    let tickPhase = 1;
    let currentRevision = revA;
    let currentRecord = expiredARecord;
    let manualRefreshPending = true;
    let refreshRequestedAt = now - 500;
    const firstObservedAt = now;
    const existingFetchedAt = now - 10_000;
    const getAccountEncryptionMode = vi.fn(async () => 'plain' as const);
    const api = {
      getAccountEncryptionMode,
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'claude-subscription' as const,
        profiles: [{
          profileId: 'backup',
          status: tickPhase === 1 ? ('connected' as const) : ('needs_reauth' as const),
        }],
      })),
      getConnectedServiceQuotaSnapshotPlain: vi.fn(async () => ({
        content: {
          t: 'plain' as const,
          v: {
            v: 1,
            serviceId: 'claude-subscription',
            profileId: 'backup',
            fetchedAt: existingFetchedAt,
            staleAfterMs: 300_000,
            planLabel: 'Max',
            accountLabel: 'backup@example.com',
            activeAccountId: 'acct-backup',
            providerOrganizationId: 'org-backup',
            meters: [],
          },
        },
        metadata: {
          fetchedAt: existingFetchedAt,
          staleAfterMs: 300_000,
          status: 'ok' as const,
          ...(manualRefreshPending ? { refreshRequestedAt } : {}),
        },
      })),
      getConnectedServiceQuotaSnapshotSealed: vi.fn(async () => null),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        revisionSemantics: 'revisioned' as const,
        credentialRevision: currentRevision,
        content: { t: 'plain' as const, v: currentRecord },
      })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      updateConnectedServiceCredentialHealth: vi.fn(async () => ({ success: true })),
      registerProviderAccountUsageSnapshotPlain,
    } as unknown as QuotaApi;

    const accountUsageStore = createProviderAccountUsageStore();
    const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
    const accountUsagePersistence = createProviderAccountUsagePersistenceScheduler({
      api: { getAccountEncryptionMode, registerProviderAccountUsageSnapshotPlain },
      now: () => now,
      fingerprintKey: new Uint8Array(32).fill(1),
    });
    const fetchMock = vi.fn(async ({ record }: Parameters<ConnectedServiceQuotaFetcher['fetch']>[0]) => {
      if (record.kind === 'oauth' && record.oauth.accessToken === 'access-expired-a') {
        throw new ConnectedServiceQuotaFetchError('forbidden_scope', {
          quotaFetchErrorCode: 'auth_failure',
          status: 403,
        });
      }
      if (replacementFetchFails) {
        throw new ConnectedServiceQuotaFetchError('quota_unavailable', { quotaFetchErrorCode: 'network' });
      }
      return {
        v: 1 as const,
        serviceId: 'claude-subscription' as const,
        profileId: 'backup',
        fetchedAt: now,
        staleAfterMs: 300_000,
        planLabel: 'Max',
        accountLabel: 'backup@example.com',
        activeAccountId: 'acct-backup',
        providerOrganizationId: 'org-backup',
        meters: [],
      };
    });
    const fetcher: ConnectedServiceQuotaFetcher = {
      serviceId: 'claude-subscription',
      fetch: fetchMock,
    };
    const refreshConnectedServiceCredentialForQuota = vi.fn(async () => {
      throw new Error('transient refresh probe unavailable');
    });

    const coordinator = new ConnectedServiceQuotasCoordinator({
      api,
      credentials,
      accountUsageStore,
      runtimeQuotaSnapshots,
      accountUsagePersistence,
      quotaFetchers: [fetcher],
      now: () => now,
      randomBytes: (length: number) => randomBytes(length),
      credentialRefreshWindowMs: 10 * 60_000,
      refreshConnectedServiceCredentialForQuota,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'backup' } },
      },
    });

    try {
      // Tick 1: 403 missing scope marks needs_reauth; queued usage persistence exhausts retries and pauses.
      await coordinator.tickOnce();
      expect(await accountUsagePersistence.flush(1_000)).toMatchObject({ drained: false });
      expect(persisted).toHaveLength(0);

      // Tick 2: the relay recovers while health is needs_reauth. The coordinator resumes the original outcome.
      tickPhase = 2;
      allowUsageWrite = true;
      now += 60_000;
      await coordinator.tickOnce();
      await vi.waitFor(() => expect(persisted).toHaveLength(1));
      expect(persisted).toHaveLength(1);
      expect(persisted[0]!.metadata).toMatchObject({ status: 'error' });
      expect(persisted[0]!.content.v).toMatchObject({ observedAtMs: firstObservedAt });

      // Tick 3: once persistence confirmed settlement, the needs_reauth standby profile is skipped cleanly.
      const snapshotReadsAfterSettle = (api.getConnectedServiceQuotaSnapshotPlain as ReturnType<typeof vi.fn>).mock.calls.length;
      now += 60_000;
      await coordinator.tickOnce();
      expect(api.getConnectedServiceQuotaSnapshotPlain).toHaveBeenCalledTimes(snapshotReadsAfterSettle);

      // Now verify superseded terminal auth error on revA does NOT publish against replacement revB.
      manualRefreshPending = true;
      refreshRequestedAt = now;
      currentRevision = revA;
      currentRecord = expiredARecord;
      persisted.length = 0;
      tickPhase = 1;
      let replacedDuringHealthWrite = false;
      (api.updateConnectedServiceCredentialHealth as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
        replacedDuringHealthWrite = true;
        currentRevision = revB;
        currentRecord = healthyBRecord;
        return { error: 'credential_revision_conflict' };
      });

      now += 60_000;
      await coordinator.tickOnce();
      await accountUsagePersistence.flush(1_000);
      expect(replacedDuringHealthWrite).toBe(true);
      expect(persisted).toHaveLength(0);

      // The listing still describes revA until its cache sees revB.
      tickPhase = 2;
      now += 60_000;
      await coordinator.tickOnce();
      await accountUsagePersistence.flush(1_000);
      expect(persisted).toHaveLength(1);
      expect(persisted[0]!.metadata).toMatchObject({ status: replacementFetchFails ? 'error' : 'ok' });
      expect(persisted[0]!.content.v.recordKey).toMatchObject({
        quotaScope: 'organization',
        quotaScopeId: replacementOrganization,
      });
    } finally {
      accountUsagePersistence.dispose();
    }
  });
});
