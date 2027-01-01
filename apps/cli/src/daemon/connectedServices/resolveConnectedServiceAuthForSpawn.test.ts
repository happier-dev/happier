import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import axios from 'axios';
import { fetch as providerFetch } from 'undici';

import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  ConnectedServiceAuthGroupV1Schema,
  ConnectedServiceAuthGroupPolicyV2Schema,
  ConnectedServiceIdSchema,
  BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID,
  buildProviderAccountUsageRecordId,
  buildQualifiedPluginContributionKey,
  buildConnectedServiceCredentialRecord,
  sealAccountScopedBlobCiphertext,
  sealQualifiedConnectedAccountContentEnvelope,
  QualifiedConnectedAccountGroupV4Schema,
  QualifiedConnectedAccountGroupActiveAccountV4Schema,
  QualifiedConnectedAccountListResponseV4Schema,
  QualifiedConnectedAccountCredentialSnapshotV4Schema,
  QualifiedConnectedAccountRefreshLeaseV4Schema,
  QualifiedConnectedAccountCredentialHealthPatchV4Schema,
  type ConnectedServiceBindingsV2,
  type ProviderAccountUsageRecordKeyV1,
  type ProviderAccountUsageSnapshotV1,
} from '@happier-dev/protocol';
import type { Credentials, StoredCredentials } from '@/persistence';
import type { ApiClient } from '@/api/api';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { parseConnectedServicesLaunchAuth, resolveConnectedServicesLaunchAuth } from '@/cli/connectedServicesLaunchAuth';
import { logger } from '@/utils/logger';
import { ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore } from './accountGroups/quotas/ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore';
import { ConnectedServiceQuotasCoordinator } from './quotas/ConnectedServiceQuotasCoordinator';
import { createProviderAccountUsageStore } from './accountUsage/store';
import { createConnectedServiceLaunchAuthGroupSwitch } from './resolveConnectedServiceAuthForLaunch';
import { createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator } from './runtimeAuth/createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator';
import { readConnectedServiceChildSelectionsFromEnv } from './connectedServiceChildEnvironment';
import {
  ConnectedServiceAuthGroupSwitchCoordinator,
  InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry,
} from './accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { buildConnectedServiceAuthGroupSwitchState } from './accountGroups/switching/buildConnectedServiceAuthGroupSwitchState';
import {
  persistMaterializationFailureCredentialHealthForSpawn,
  resolveConnectedServiceAuthForSpawn as resolveConnectedServiceAuthForSpawnImpl,
} from './resolveConnectedServiceAuthForSpawn';
import type { ConnectedServiceQualifiedAuthGroupApi } from './resolveConnectedServiceAuthForSpawn';
import type { ConnectedServicesMaterializationDiagnostic } from './materialization/materializer';
import { ConnectedServiceRefreshCoordinator } from './refresh/ConnectedServiceRefreshCoordinator';
import {
  CLAUDE_CODE_RECOMMENDED_OAUTH_SCOPE,
} from '@happier-dev/plugins-claude/agent';
import { CODEX_PLUGIN } from '@happier-dev/plugins-codex/manifest';
import { mapCodexRateLimitSnapshotToUsageMeters } from '../../../../../packages/plugins/codex/src/agent/auth/services/quota/rateLimitSnapshot';
import { projectProviderAccountUsageSnapshotToAuthGroupRuntimeState } from './accountGroups/quotas/projection';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import {
  resolveQualifiedPurposeBindingSnapshotForAgentSpawn,
  resolveQualifiedPurposeBindingsForAgentSpawn,
  type AgentSpawnPurposeContributions,
} from './requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import {
  createConnectedAccountPurposeBindingOwner,
  type ConnectedAccountPurposeBindingOwner,
  type ConnectedAccountPurposeBindingStore,
} from './purposeBindings/ConnectedAccountPurposeBindingOwner';
import type { QualifiedConnectedAccountPurposeBindingsV1 } from '@happier-dev/protocol';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from './qualifiedConnectedAccountEstablishedRuntimeOwner';
import { resolveConnectedServiceMaterializedRootDir } from './materialize/resolveConnectedServiceMaterializedRootDir';
import { projectConnectedAccountPoolSpawnRefusal } from '@/daemon/spawn/projectConnectedAccountPoolSpawnRefusal';
import { resolveConnectedServiceHomeDir, resolveConnectedServiceGroupHomeDir } from './homes/resolveConnectedServiceHomeDir';

// Genuine provider HTTP boundary; keep the package's real dispatcher and other services.
vi.mock('undici', async importOriginal => {
  const runtime = await importOriginal<typeof import('undici')>();
  return { ...runtime, fetch: vi.fn(runtime.fetch) };
});

async function readCodexConnectedAccountLaunchRegistration() {
  let captured: unknown;
  const ignoreRegistration = vi.fn();
  const api = new Proxy({
    agents: new Proxy({
      register: (_id: string, _factory: unknown, options: unknown) => {
        captured = options;
      },
    }, { get: (target, property) => Reflect.get(target, property) ?? ignoreRegistration }),
  }, {
    get: (target, property) => Reflect.get(target, property) ?? new Proxy({}, { get: () => ignoreRegistration }),
  });
  await CODEX_PLUGIN.activate(api as never);
  return (captured as Readonly<{ connectedAccountLaunch?: Readonly<{ requestAuthUses?: unknown }> }> | undefined)
    ?.connectedAccountLaunch;
}

type SpawnPreflightRefreshService = ConnectedServiceRefreshCoordinator;

type SpawnAuthGroupSwitchCoordinator = NonNullable<
  Parameters<typeof resolveConnectedServiceAuthForSpawn>[0]['authGroupSwitchCoordinator']
> & Readonly<{
  switchAfterClassifiedFailure(params: Readonly<{
    sessionId?: string;
    serviceId: string;
    groupId: string;
    reason: 'refresh_failed';
    observedProfileId?: string | null;
  }>): Promise<Readonly<{
    status: string;
    activeProfileId?: string | null;
    generation?: number;
  }>>;
}>;

type LegacyTestConnectedServiceApi = Readonly<{
  getConnectedServiceAuthGroup?: (input: Readonly<{ serviceId: string; groupId: string }>) => Promise<Readonly<{
    v?: number;
    serviceId?: string;
    groupId: string;
    displayName?: string | null;
    policy?: unknown;
    activeProfileId?: string | null;
    generation?: number | null;
    runtimeStateRevision?: number;
    state?: unknown;
    createdAt?: number;
    updatedAt?: number;
    members?: ReadonlyArray<Readonly<{
      profileId: string;
      priority?: number;
      enabled?: boolean;
      state?: unknown;
      createdAt?: number;
      updatedAt?: number;
    }>>;
  }> | null>;
  listConnectedServiceProfiles?: (input: Readonly<{ serviceId: string }>) => Promise<Readonly<{
    profiles: ReadonlyArray<Readonly<{
      profileId: string;
      status: 'connected' | 'refreshing' | 'needs_reauth' | 'refresh_failed_retryable';
      kind?: 'oauth' | 'token' | null;
      expiresAt?: number | null;
      revisionSemantics?: 'revisioned' | 'legacy_unfenced';
    }>>;
  }>>;
}>;

function qualifiedAuthGroupApiFromLegacyTestApi(
  api: unknown,
  fallbackProfileIdsByServiceId: ReadonlyMap<string, readonly string[]> = new Map(),
): ConnectedServiceQualifiedAuthGroupApi {
  const legacy = api as LegacyTestConnectedServiceApi;
  let latestGroup: Awaited<ReturnType<NonNullable<LegacyTestConnectedServiceApi['getConnectedServiceAuthGroup']>>> = null;
  return {
    readGroup: async ({ service, groupId }) => {
      const serviceId = fixtureLegacyServiceId(service);
      const group = await legacy.getConnectedServiceAuthGroup?.({ serviceId, groupId }) ?? null;
      latestGroup = group;
      if (!group) return null;
      return QualifiedConnectedAccountGroupV4Schema.parse({
        v: 1,
        ref: { service, groupId: group.groupId },
        incarnation: `qualified-group-${group.groupId}`,
        displayName: group.displayName ?? null,
        policy: group.policy ?? { v: 1 },
        activeConnectedAccountId: group.activeProfileId ?? null,
        generation: group.generation ?? 0,
        runtimeStateRevision: group.runtimeStateRevision ?? 0,
        state: {},
        createdAt: group.createdAt ?? 0,
        updatedAt: group.updatedAt ?? 0,
        members: (group.members ?? []).map((member) => ({
          v: 1,
          connectedAccountId: member.profileId,
          priority: member.priority ?? 100,
          enabled: member.enabled ?? true,
          state: member.state ?? {},
          createdAt: member.createdAt ?? 0,
          updatedAt: member.updatedAt ?? 0,
        })),
      });
    },
    listAccounts: async ({ service }) => {
      const serviceId = fixtureLegacyServiceId(service);
      const profiles = await legacy.listConnectedServiceProfiles?.({ serviceId });
      const profileRows = profiles?.profiles ?? latestGroup?.members?.map((member) => ({
        profileId: member.profileId,
        status: 'connected' as const,
      })) ?? (fallbackProfileIdsByServiceId.get(serviceId) ?? []).map((profileId) => ({
        profileId,
        status: 'connected' as const,
      }));
      return QualifiedConnectedAccountListResponseV4Schema.parse({
        service,
        accounts: profileRows.map((profile) => ({
          ref: { service, accountId: profile.profileId },
          status: profile.status,
          ...('expiresAt' in profile ? { expiresAt: profile.expiresAt } : {}),
          authenticationModeId: 'kind' in profile && profile.kind === 'token' ? 'api-key' : 'oauth',
          revisionSemantics: 'revisionSemantics' in profile ? profile.revisionSemantics : 'revisioned',
          credentialRevision: 'revisionSemantics' in profile && profile.revisionSemantics === 'legacy_unfenced'
            ? null : 'csr_0123456789ABCDEFGHJKMNPQRS',
          configurationReady: true,
          configurationRevision: null,
          scopes: [],
        })),
      });
    },
  };
}

let resolverTestPurposeSubjectSequence = 0;
const spawnFixtureContext = new AsyncLocalStorage<Readonly<{
  established: ReturnType<typeof createQualifiedConnectedAccountEstablishedRuntimeOwner>;
  readCredential: NonNullable<Parameters<typeof createQualifiedConnectedAccountEstablishedRuntimeOwner>[0]['readCredential']>;
  groups: Map<string, ReturnType<typeof QualifiedConnectedAccountGroupV4Schema.parse>>;
}>>();

function createSpawnPreflightRefreshService(input: Readonly<{
  credentials: StoredCredentials;
  api: ApiClient;
  activeServerDir: string;
  baseDir: string;
}>, providerRefusal?: 'invalid_grant', onHealthWrite?: () => void) {
  if (providerRefusal) {
    // Exercise real provider classification with a conclusive HTTP refusal.
    const refreshHttpFixture = vi.mocked(providerFetch).mockImplementation(async input => {
      const url = input instanceof Request ? input.url : String(input);
      if (url !== 'https://auth.openai.com/oauth/token') throw new Error('Unexpected refresh fixture endpoint');
      return new Response(JSON.stringify({ error: providerRefusal }), {
        status: 400, headers: { 'content-type': 'application/json' },
      }) as unknown as Awaited<ReturnType<typeof providerFetch>>;
    });
    onTestFinished(() => { refreshHttpFixture.mockReset(); });
  }
  return new ConnectedServiceRefreshCoordinator({
    ...input,
    machineIdProvider: () => 'spawn-refresh-fixture',
    refreshWindowMs: 60_000,
    refreshLeaseMs: 60_000,
    now: Date.now,
    qualifiedConnectedAccountRuntime: {
      resolvePeerClass: () => 'advertised_v4',
      establishedRuntimeOwner: {
        invokeWithReceipt: (params) => spawnFixtureContext.getStore()!.established.invokeWithReceipt(params),
        // The Home can store a replacement; these refreshes are refused before one exists.
        admitCredentialSeal: async () => () => { throw new Error('unexpected_successful_refresh'); },
      },
      readCredential: (params) => spawnFixtureContext.getStore()!.readCredential(params),
      // Persistent lease/health writes are genuine system boundaries. The
      // plugin's provider request and coordinator classification remain real.
      acquireRefreshLease: async ({ lease }) => {
        const request = QualifiedConnectedAccountRefreshLeaseV4Schema.parse(lease);
        return { acquired: true, leaseUntil: Date.now() + request.ttlMs, ownerId: request.ownerId, credentialRevision: request.expectedCredentialRevision };
      },
      mutateCredential: async () => { throw new Error('unexpected_successful_refresh'); },
      mutateCredentialHealth: async ({ patch }) => {
        const request = QualifiedConnectedAccountCredentialHealthPatchV4Schema.parse(patch);
        if (request.expectedCredentialRevision === null) throw new Error('Expected a revisioned credential');
        onHealthWrite?.();
        return { credentialRevision: request.expectedCredentialRevision, configurationRevision: request.expectedConfigurationRevision };
      },
    },
  });
}

function fixtureLegacyServiceId(service: Readonly<{ pluginId: string; localId: string }>) {
  const entry = Object.entries(BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID)
    .find(([, value]) => value.service.pluginId === service.pluginId && value.service.localId === service.localId);
  if (!entry) throw new Error('test_legacy_service_mapping_missing');
  return ConnectedServiceIdSchema.parse(entry[0]);
}

function resolveConnectedServiceAuthForSpawn(input: Parameters<typeof resolveConnectedServiceAuthForSpawnImpl>[0]) {
  const fallbackProfileIdsByServiceId = new Map<string, string[]>();
  const rawBindings = input.connectedServicesBindingsRaw as Readonly<{
    bindingsByServiceId?: Readonly<Record<string, Readonly<{
      selection?: unknown;
      profileId?: unknown;
    }>>>;
  }> | null;
  for (const [serviceId, binding] of Object.entries(rawBindings?.bindingsByServiceId ?? {})) {
    if (binding.selection !== 'profile' || typeof binding.profileId !== 'string') continue;
    fallbackProfileIdsByServiceId.set(serviceId, [binding.profileId]);
  }
  const qualifiedApi = input.qualifiedConnectedAccountApi
    ?? qualifiedAuthGroupApiFromLegacyTestApi(input.api, fallbackProfileIdsByServiceId);
  const groups = new Map<string, ReturnType<typeof QualifiedConnectedAccountGroupV4Schema.parse>>();
  // These existing fixtures represent persisted HTTP responses. Adapt their
  // envelopes at that boundary; decoding and plugin materialization stay real.
  const readCredential: NonNullable<Parameters<typeof createQualifiedConnectedAccountEstablishedRuntimeOwner>[0]['readCredential']> = async ({ ref }) => {
    const serviceId = fixtureLegacyServiceId(ref.service);
    const params = { serviceId, profileId: ref.accountId };
    const mode = input.api.getAccountEncryptionMode
      ? await input.api.getAccountEncryptionMode()
      : 'unknown';
    if (mode === 'unknown') throw new Error('test_account_encryption_mode_unavailable');
    const snapshot = mode === 'plain'
      ? await input.api.getConnectedServiceCredentialPlain?.(params)
      : await input.api.getConnectedServiceCredentialSealed?.(params);
    if (!snapshot) return null;
    const kind = 'metadata' in snapshot ? snapshot.metadata.kind : snapshot.content.v.kind;
    return QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
      ref,
      authenticationModeId: kind === 'token' ? 'api-key' : 'oauth',
      revisionSemantics: snapshot.revisionSemantics,
      credentialRevision: snapshot.credentialRevision,
      configurationRevision: null,
      content: 'sealed' in snapshot
        ? { t: 'encrypted', c: snapshot.sealed.ciphertext }
        : snapshot.content,
      metadata: { scopes: [] },
    });
  };
  const established = createQualifiedConnectedAccountEstablishedRuntimeOwner({
    reloadController: pluginReloadController,
    credentials: input.credentials,
    getAccountEncryptionMode: async () => input.api.getAccountEncryptionMode
      ? await input.api.getAccountEncryptionMode()
      : 'unknown',
    readCredential,
    configuration: {
      read: async () => null,
      secrets: { admit: async () => undefined, has: async () => false, read: async () => null },
    },
  });
  const rememberSwitch = async <T extends Readonly<{ activeProfileId?: string | null; generation?: number }>>(
    params: Readonly<{ serviceId: string; groupId: string }>,
    run: () => Promise<T>,
  ) => {
    const result = await run();
    const group = groups.get(`${params.serviceId}/${params.groupId}`);
    if (group && result.activeProfileId) groups.set(`${params.serviceId}/${params.groupId}`, {
      ...group, activeConnectedAccountId: result.activeProfileId, generation: result.generation ?? group.generation,
    });
    return result;
  };
  return spawnFixtureContext.run({ established, readCredential, groups }, () => resolveConnectedServiceAuthForSpawnImpl({
    ...input,
    qualifiedConnectedAccountApi: {
      ...qualifiedApi,
      readGroup: async (params) => {
        const group = await qualifiedApi.readGroup(params);
        if (group) groups.set(`${params.service.pluginId}/${params.service.localId}/${params.groupId}`, group);
        return group;
      },
    },
    ...(input.authGroupSwitchCoordinator ? {
      authGroupSwitchCoordinator: {
        switchBeforeTurn: (params) => rememberSwitch(params, () => input.authGroupSwitchCoordinator!.switchBeforeTurn(params)),
        ...(input.authGroupSwitchCoordinator.switchAfterClassifiedFailure ? {
          switchAfterClassifiedFailure: (params: Parameters<NonNullable<typeof input.authGroupSwitchCoordinator.switchAfterClassifiedFailure>>[0]) =>
            rememberSwitch(params, () => input.authGroupSwitchCoordinator!.switchAfterClassifiedFailure!(params)),
        } : {}),
      },
    } : {}),
    ...(input.resolveQualifiedPurposeBindingSnapshot
      ? {}
      : {
          resolveQualifiedPurposeBindingSnapshot:
            createAppliedQualifiedPurposeBindingSnapshotResolver(input.agentId),
        }),
    ...(input.activateQualifiedPurposeBindings
      ? {}
      : {
          activateQualifiedPurposeBindings: (snapshot) => {
            if (!externalPurposeOwner) {
              throw new Error('test_connected_account_purpose_owner_unavailable');
            }
            resolverTestPurposeSubjectSequence += 1;
            return externalPurposeOwner.activateSessionPurposeBindings({
              sessionId: `resolver-test:${resolverTestPurposeSubjectSequence}:${input.materializationKey}`,
              purposes: snapshot.purposes,
              bindings: snapshot.bindings,
            });
          },
        }),
  }));
}

function withoutAppliedRequestAuthUses(
  contributions: AgentSpawnPurposeContributions,
  agentId: string,
): AgentSpawnPurposeContributions {
  const contribution = contributions.agentDefinitionsById.get(agentId);
  if (!contribution?.catalogEntry) {
    throw new Error(`test fixture expected an applied ${agentId} catalog entry`);
  }
  const {
    connectedAccountRequestAuthUses: _omittedRequestAuthUses,
    ...catalogEntryWithoutRequestAuthUses
  } = contribution.catalogEntry;
  const agentDefinitionsById = new Map(contributions.agentDefinitionsById);
  agentDefinitionsById.set(agentId, {
    ...contribution,
    catalogEntry: catalogEntryWithoutRequestAuthUses,
  });
  return { agentDefinitionsById };
}

function createAppliedQualifiedPurposeBindingSnapshotResolver(
  agentId: Parameters<typeof resolveConnectedServiceAuthForSpawn>[0]['agentId'],
) {
  const contributions = externalRuntimeLease!.registry.contributes;
  return (bindings: ConnectedServiceBindingsV2) =>
    resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
      agentId,
      bindings,
      contributions,
    });
}

async function readClaudeCodeNativeCredential(claudeConfigDir: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(claudeConfigDir, '.credentials.json'), 'utf8')) as Record<string, unknown>;
}

async function createIsolatedClaudeSourceEnv(): Promise<NodeJS.ProcessEnv> {
  const homeDir = await mkdtemp(join(tmpdir(), 'happier-claude-source-home-'));
  const claudeConfigDir = join(homeDir, '.claude');
  await mkdir(join(claudeConfigDir, 'projects'), { recursive: true });
  return {
    HOME: homeDir,
    USER: 'happier-test-user',
    CLAUDE_CONFIG_DIR: claudeConfigDir,
  };
}

function createProviderAccountUsageSnapshot(profileId: string, remainingPct: number): ProviderAccountUsageSnapshotV1 {
  const recordKey: ProviderAccountUsageRecordKeyV1 = {
    providerId: 'openai-codex',
    accountSubjectId: `acct-${profileId}`,
    subjectKind: 'subscription',
    quotaScope: 'account',
  };
  return {
    v: 1,
    recordId: buildProviderAccountUsageRecordId(recordKey),
    recordKey,
    providerId: 'openai-codex',
    accountSubject: { kind: 'providerSubject', id: recordKey.accountSubjectId },
    observedAtMs: 1_000,
    fetchedAtMs: 1_000,
    staleAfterMs: 300_000,
    source: 'runtimeSignal',
    confidence: 'confirmed',
    state: 'loaded_data',
    meters: [{
      meterId: 'weekly',
      label: 'Weekly',
      used: 100 - remainingPct,
      limit: 100,
      remaining: remainingPct,
      remainingPct,
      usedPct: 100 - remainingPct,
      utilizationPct: 100 - remainingPct,
      resetsAt: null,
      resetAtMs: null,
      unit: 'credits',
      status: 'ok',
      limitScope: 'account',
      confidence: 'exact',
      details: { limitCategory: 'usage_limit' },
    }],
  };
}

async function createSpawnPreTurnSwitchScenario(input: Readonly<{
  switchResult?: Readonly<{
    status: string;
    activeProfileId?: string | null;
    generation?: number;
    errorCode?: string;
  }>;
  switchError?: Error;
  activeRemainingPercent?: number;
  activeRemainingPercentAtSelection?: number;
  backupRemainingPercent?: number | null;
  useRealSwitchCoordinator?: boolean;
  modelId?: string;
  fableWindow?: true;
  recoveryMode?: 'wait_until_reset';
  initialQuota?: 'missing' | 'stale';
  rereadGroup?: Readonly<Record<string, unknown>> | null;
  rereadError?: Error;
  activateQualifiedPurposeBindings?: NonNullable<
    Parameters<typeof resolveConnectedServiceAuthForSpawnImpl>[0]['activateQualifiedPurposeBindings']
  >;
  /** Persisted runtime state of the active (primary) member, e.g. a remembered limiter cooldown. */
  activeMemberState?: Readonly<Record<string, unknown>>;
  groupState?: Readonly<Record<string, unknown>>;
}>) {
  const agentId = input.fableWindow ? 'claude' : 'codex';
  const qualifiedService = BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID[
    input.fableWindow ? 'claude-subscription' : 'openai-codex'
  ].service;
  const serviceId = qualifiedService.localId;
  const serviceKey = buildQualifiedPluginContributionKey(qualifiedService);
  const groupId = input.fableWindow ? 'claude-main' : 'codex-main';
  const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-single-spawn-switch-test-'));
  const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-single-spawn-switch-server-test-'));
  const credentials: StoredCredentials = {
    token: 'happy-token',
    encryption: null,
  };
  const recordsByProfileId = new Map([
    ['primary', buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId,
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'primary-access',
        refreshToken: 'primary-refresh',
        idToken: null,
        scope: input.fableWindow ? CLAUDE_CODE_RECOMMENDED_OAUTH_SCOPE : null,
        tokenType: null,
        providerAccountId: 'acct-primary',
        providerEmail: null,
      },
    })],
    ['backup', buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId,
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'backup-access',
        refreshToken: 'backup-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-backup',
        providerEmail: null,
      },
    })],
  ]);
  const group = {
    v: 1 as const,
    serviceId,
    groupId,
    displayName: 'Codex main',
    policy: {
      v: 2 as const,
      strategy: 'priority' as const,
      autoSwitch: true,
      softSwitchRemainingPercent: 15,
      recoveryMode: input.recoveryMode,
      preTurnProbeMode: 'when_stale' as const,
      preTurnProbeOrder: 'current_first_then_candidates' as const,
    },
    activeProfileId: 'primary',
    generation: 5,
    runtimeStateRevision: 0,
    state: {},
    createdAt: 1,
    updatedAt: 2,
    members: [
      {
        v: 2 as const,
        serviceId,
        groupId,
        profileId: 'primary',
        priority: 1,
        enabled: true,
        state: {},
        createdAt: 1,
        updatedAt: 2,
      },
      {
        v: 1 as const,
        serviceId,
        groupId,
        profileId: 'backup',
        priority: 2,
        enabled: true,
        state: {},
        createdAt: 1,
        updatedAt: 2,
      },
    ],
  };
  let groupReadCount = 0;
  const getConnectedServiceAuthGroup = vi.fn(async () => {
    groupReadCount += 1;
    if (groupReadCount === 1) return group;
    if (input.rereadError) throw input.rereadError;
    return input.rereadGroup === undefined ? group : input.rereadGroup;
  });
  const getConnectedServiceCredentialPlain = vi.fn(async (params: {
    serviceId: string;
    profileId: string;
  }) => {
    const record = params.serviceId === serviceId
      ? recordsByProfileId.get(params.profileId)
      : null;
    return record
      ? {
          revisionSemantics: 'revisioned' as const,
          credentialRevision: params.profileId === 'primary'
            ? 'csr_0123456789ABCDEFGHJKMNPQRS'
            : 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1',
          content: { t: 'plain' as const, v: record },
        }
      : null;
  });
  const api = {
    getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
    getAccountEncryptionCurrentness: async () => createAccountEncryptionCurrentnessFixture(),
    getConnectedServiceAuthGroup,
    listConnectedServiceProfiles: vi.fn(async () => ({
      serviceId,
      profiles: [
        { profileId: 'primary', status: 'connected' as const },
        { profileId: 'backup', status: 'connected' as const },
      ],
    })),
    getConnectedServiceCredentialPlain,
    getConnectedServiceCredentialSealed: vi.fn(async () => null),
  } as unknown as ApiClient;
  if (input.initialQuota || input.fableWindow) group.members = group.members.filter(member => member.profileId === 'primary');
  const accountUsageStore = createProviderAccountUsageStore();
  for (const [profileId, remaining] of [
    ['primary', input.activeRemainingPercent ?? 5],
    ['backup', input.backupRemainingPercent === undefined ? 60 : input.backupRemainingPercent],
  ] as const) {
    if (input.fableWindow && profileId !== 'primary') continue;
    if (remaining === null || input.initialQuota === 'missing' || input.initialQuota && profileId !== 'primary') continue;
    const snapshot = createProviderAccountUsageSnapshot(profileId, remaining);
    const familyWindows = input.fableWindow ? (() => {
      const spent = createProviderAccountUsageSnapshot(profileId, 0).meters[0]!;
      return [{ ...spent, meterId: 'seven_day_fable', label: 'Fable', modelFamilies: ['fable'], limitScope: 'model' as const }];
    })() : [];
    accountUsageStore.recordSnapshot({
      ...snapshot,
      meters: [...snapshot.meters, ...familyWindows],
      ...(input.initialQuota === 'stale' ? { fetchedAtMs: 0, observedAtMs: 0, staleAfterMs: 1 } : {}),
    }, {
      sources: [{ serviceId: serviceKey, profileId, bindingKind: 'group_member', groupId, groupGeneration: 5 }],
    });
  }
  const switchBeforeTurn = vi.fn(async () => {
    if (input.switchError) throw input.switchError;
    return input.switchResult!;
  });
  let qualifiedGroup = QualifiedConnectedAccountGroupV4Schema.parse({
    v: 1,
    ref: { service: qualifiedService, groupId },
    incarnation: 'qualified-group-codex-main',
    displayName: 'Codex main',
    policy: group.policy,
    activeConnectedAccountId: 'primary',
    generation: group.generation,
    runtimeStateRevision: group.runtimeStateRevision,
    state: input.groupState ?? {},
    createdAt: group.createdAt,
    updatedAt: group.updatedAt,
    members: group.members.map((member) => ({
      v: 1,
      connectedAccountId: member.profileId,
      priority: member.priority,
      enabled: member.enabled,
      state: member.profileId === 'primary' ? input.activeMemberState ?? {} : {},
      createdAt: member.createdAt,
      updatedAt: member.updatedAt,
    })),
  });
  const qualifiedAccounts = QualifiedConnectedAccountListResponseV4Schema.parse({
    service: qualifiedService,
    accounts: [...recordsByProfileId.keys()].map((profileId) => ({
      ref: { service: qualifiedService, accountId: profileId },
      status: 'connected',
      authenticationModeId: 'oauth',
      revisionSemantics: 'revisioned',
      credentialRevision: `csr_${profileId === 'primary' ? '0123456789ABCDEFGHJKMNPQRS' : 'ZYXWVUTSRQPONLKJHGFEDCBA1'}`,
      configurationReady: true,
      configurationRevision: null,
      providerIdentity: { accountId: `acct-${profileId}` },
      scopes: [],
    })),
  });
  const readQualifiedConnectedAccountGroupV4 = vi.fn(async () => qualifiedGroup);
  const listQualifiedConnectedAccountsV4 = vi.fn(async () => qualifiedAccounts);

  const quotas = new ConnectedServiceQuotasCoordinator({ api, credentials,
    accountUsageStore, randomBytes: length => new Uint8Array(length), now: () => 1_000,
    ...(input.initialQuota ? { qualifiedConnectedAccountRuntime: {
      resolvePeerClass: () => 'advertised_v4' as const,
      establishedRuntimeOwner: {
        invokeWithReceipt: request => spawnFixtureContext.getStore()!.established.invokeWithReceipt(request),
        invokeScheduledWithReceipts: request => spawnFixtureContext.getStore()!.established.invokeScheduledWithReceipts(request),
        readQuotaSourceSnapshot: request => spawnFixtureContext.getStore()!.established.readQuotaSourceSnapshot(request),
      },
      listScheduledAccounts: async () => qualifiedAccounts.accounts,
      readQuota: async () => null,
      writeProviderAccountUsage: async () => ({ success: true }),
      listGroupQuotaTargets: async request => qualifiedAccounts.accounts
        .filter(profile => !request.accountIds || request.accountIds.includes(profile.ref.accountId))
        .map(profile => ({ profile, groupGeneration: qualifiedGroup.generation })),
    } } : {}),
  });
  onTestFinished(() => quotas.disposeInBandQuotaPersistence());
  const realCoordinator = createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
    token: credentials.token, accountUsageStore, nowMs: () => 1_000,
    probeQuotaSnapshotsForGroup: request => quotas.probeGroupQuotaSnapshots({
      ...request, serviceId: buildQualifiedPluginContributionKey(request.serviceId),
    }),
    api: {
      readGroup: async () => {
        // Home/usage transport advances accepted quota between launch's first
        // observation and the coordinator's authoritative selection read.
        if (input.activeRemainingPercentAtSelection !== undefined) {
          accountUsageStore.recordSnapshot(createProviderAccountUsageSnapshot('primary', input.activeRemainingPercentAtSelection), {
            sources: [{ serviceId: serviceKey, profileId: 'primary', bindingKind: 'group_member', groupId, groupGeneration: 5 }],
          });
        }
        return qualifiedGroup;
      },
      listAccounts: async () => qualifiedAccounts,
      setActiveAccount: async request => {
        const mutation = QualifiedConnectedAccountGroupActiveAccountV4Schema.parse(request.mutation);
        if (!('connectedAccountId' in mutation)) throw new Error('Expected an owned member');
        qualifiedGroup = { ...qualifiedGroup, activeConnectedAccountId: mutation.connectedAccountId,
          generation: qualifiedGroup.generation + 1 };
        return qualifiedGroup;
      },
      updateRuntimeState: async () => { throw new Error('Unexpected pre-turn runtime-state write'); },
    },
    applyGeneration: async () => ({ ok: true as const }),
  });

  return {
    getConnectedServiceAuthGroup,
    accountUsageStore,
    readQualifiedConnectedAccountGroupV4,
    listQualifiedConnectedAccountsV4,
    getConnectedServiceCredentialPlain,
    switchBeforeTurn,
    run: async () => await resolveConnectedServiceAuthForSpawn({
      agentId,
      modelId: input.modelId,
      ...(agentId === 'claude' ? { processEnv: await createIsolatedClaudeSourceEnv() } : {}),
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          [serviceId]: {
            source: 'connected',
            selection: 'group',
            groupId,
          },
        },
      },
      materializationKey: 'session-single-spawn-switch',
      activeServerDir,
      baseDir,
      credentials,
      api,
      resolveQualifiedPurposeBindingSnapshot:
        createAppliedQualifiedPurposeBindingSnapshotResolver(agentId),
      accountUsageStore,
      nowMs: () => 1_000,
      sessionId: 'session-single-spawn-switch',
      authGroupSwitchCoordinator: input.useRealSwitchCoordinator ? {
        switchBeforeTurn: request => realCoordinator.switchBeforeTurn({ ...request, serviceId: qualifiedService }),
      } : { switchBeforeTurn },
      qualifiedConnectedAccountApi: {
        readGroup: readQualifiedConnectedAccountGroupV4,
        listAccounts: listQualifiedConnectedAccountsV4,
      },
      ...(input.activateQualifiedPurposeBindings
        ? { activateQualifiedPurposeBindings: input.activateQualifiedPurposeBindings }
        : {}),
    } as Parameters<typeof resolveConnectedServiceAuthForSpawn>[0] & {
      accountUsageStore: typeof accountUsageStore;
    }),
  };
}

const EXTERNAL_CONNECTED_ACCOUNT_SERVICE = Object.freeze({
  pluginId: 'acme.connected-account',
  localId: 'credential',
});
const EXTERNAL_CONNECTED_ACCOUNT_SERVICE_KEY =
  'acme.connected-account/credential';
const EXTERNAL_CONNECTED_ACCOUNT_PURPOSE = Object.freeze({
  consumer: Object.freeze({
    pluginId: 'happier.agent.codex',
    localId: 'codex',
  }),
  purpose: 'external-spawn-test',
});

async function createExternalSpawnRefreshFixture(input: Readonly<{
  needsReauth?: boolean;
  onCredentialRead?: () => void;
}> = {}) {
  const runtime = await createAuthoredAdmittedPluginRuntimeFixture({
    plugins: [{
      manifest: {
        schemaVersion: 2,
        id: EXTERNAL_CONNECTED_ACCOUNT_SERVICE.pluginId,
        version: '1.0.0',
        displayName: 'External spawn account',
        runtime: { apiVersion: 1 },
        entrypoints: { daemon: './daemon.mjs' },
        contributes: {
          connectedAccountDescriptors: [{
            id: EXTERNAL_CONNECTED_ACCOUNT_SERVICE.localId,
            title: 'External account',
            authentication: {
              defaultModeId: 'manual',
              modes: [{
                id: 'manual', kind: 'manual', outcomeReconciliation: 'none',
                fields: [{ id: 'token', title: 'Token', schema: { type: 'string' }, secret: true }],
              }],
            },
          }],
        },
      },
      files: {
        'daemon.mjs': `export function activate(api) {
          api.connectedAccounts.register('credential', {
            authentication: { modes: { manual: { kind: 'manual', async complete() {
              return { status: 'connected', accountId: 'external-direct', displayName: 'External account', scopes: [] };
            } } } },
            async status() { return { status: 'connected', displayName: 'External account', scopes: [] }; },
            async refresh() { throw new Error('unexpected_external_spawn_refresh'); },
            async revoke() { return { status: 'remoteUnsupported' }; },
            async materialize() { return { kind: 'environment', env: {} }; },
          });
        }`,
      },
    }],
  });
  onTestFinished(async () => await runtime.dispose());
  const credential = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
    ref: { service: EXTERNAL_CONNECTED_ACCOUNT_SERVICE, accountId: 'external-direct' },
    authenticationModeId: 'manual',
    revisionSemantics: 'revisioned',
    credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
    configurationRevision: null,
    content: sealQualifiedConnectedAccountContentEnvelope({
      kind: 'credential', accountMode: 'plain', payload: { v: 1, values: { token: 'external-token' } },
      randomBytes: (length) => new Uint8Array(length),
    }),
    metadata: { scopes: [] },
    ...(input.needsReauth ? { health: { v: 1, status: 'needs_reauth', reconnectRequired: true } } : {}),
  });
  // The Account credential store is the boundary. Keep status admission, plugin
  // execution, currentness and refresh classification on their real owners.
  const readCredential: NonNullable<Parameters<typeof createQualifiedConnectedAccountEstablishedRuntimeOwner>[0]['readCredential']> = async () => {
    input.onCredentialRead?.();
    return credential;
  };
  const established = createQualifiedConnectedAccountEstablishedRuntimeOwner({
    reloadController: runtime.controller,
    credentials: { token: 'happy-token', encryption: null },
    getAccountEncryptionMode: async () => 'plain',
    readCredential,
    configuration: {
      read: async () => null,
      secrets: { admit: async () => undefined, has: async () => false, read: async () => null },
    },
  });
  return { established, readCredential, groups: new Map<string, ReturnType<typeof QualifiedConnectedAccountGroupV4Schema.parse>>() };
}

let externalPurposeOwner: ConnectedAccountPurposeBindingOwner | null = null;
let externalRuntimeLease: PluginRuntimeRegistryLease | null = null;

function externalPurposeBindingStore(): ConnectedAccountPurposeBindingStore {
  let current: QualifiedConnectedAccountPurposeBindingsV1 = { v: 1, bindings: [] };
  const listeners = new Set<() => void>();
  return {
    read: async () => current,
    update: async (mutate) => {
      current = mutate(current);
      for (const listener of listeners) listener();
      return current;
    },
    subscribe(listener) {
      listeners.add(listener);
      return {
        dispose: () => {
          listeners.delete(listener);
        },
      };
    },
  };
}

function externalSpawnPurposeSnapshot(
  target:
    | Readonly<{
        kind: 'account';
        account: Readonly<{
          service: typeof EXTERNAL_CONNECTED_ACCOUNT_SERVICE;
          accountId: string;
        }>;
      }>
    | Readonly<{
        kind: 'group';
        service: typeof EXTERNAL_CONNECTED_ACCOUNT_SERVICE;
        groupId: string;
      }>,
) {
  return Object.freeze({
    purposes: Object.freeze([EXTERNAL_CONNECTED_ACCOUNT_PURPOSE]),
    bindings: Object.freeze([Object.freeze({
      purpose: EXTERNAL_CONNECTED_ACCOUNT_PURPOSE,
      target,
    })]),
    authorizedPurposes: Object.freeze([Object.freeze({
      purpose: EXTERNAL_CONNECTED_ACCOUNT_PURPOSE,
      serviceRefs: Object.freeze([EXTERNAL_CONNECTED_ACCOUNT_SERVICE]),
    })]),
    fileMaterializationPurposes: Object.freeze([]),
    requestAuthUses: Object.freeze([]),
    fileEnvironmentUses: Object.freeze([]),
    environmentUses: Object.freeze([]),
  });
}

beforeAll(async () => {
    externalPurposeOwner = createConnectedAccountPurposeBindingOwner({
      store: externalPurposeBindingStore(),
      selectTarget: async () => ({
        kind: 'account',
        account: {
          service: EXTERNAL_CONNECTED_ACCOUNT_SERVICE,
          accountId: 'external-direct',
        },
      }),
      resolveTarget: async (target) => {
        if (target.kind === 'group' && target.service.pluginId !== EXTERNAL_CONNECTED_ACCOUNT_SERVICE.pluginId) {
          const group = spawnFixtureContext.getStore()?.groups.get(`${target.service.pluginId}/${target.service.localId}/${target.groupId}`);
          return group?.activeConnectedAccountId ? {
            displayName: 'Fixture group',
            account: { service: target.service, accountId: group.activeConnectedAccountId },
            group: { groupId: target.groupId, generation: group.generation },
          } : null;
        }
        return {
        displayName: 'External account',
        account: target.kind === 'account'
          ? target.account
          : {
              service: target.service,
              accountId: 'external-active',
            },
        };
      },
      resolveCredentialRevision: async (account, signal) => account.service.pluginId === EXTERNAL_CONNECTED_ACCOUNT_SERVICE.pluginId
        ? 'csr_0123456789ABCDEFGHJKMNPQRS'
        : await spawnFixtureContext.getStore()!.established.readCredentialRevision({ account, signal }),
      materializeAccount: async ({ account, credentialRevisionBasis, request, signal }) => {
        if (account.service.pluginId !== EXTERNAL_CONNECTED_ACCOUNT_SERVICE.pluginId) {
          const invoked = await spawnFixtureContext.getStore()!.established.invokeWithReceipt({ account, operation: { kind: 'materialize', request }, signal });
          credentialRevisionBasis?.captureCredentialRevision(invoked.basis.credentialRevision);
          return invoked.result;
        }
        credentialRevisionBasis?.captureCredentialRevision(
          'csr_0123456789ABCDEFGHJKMNPQRS',
        );
        if (request.kind !== 'environment') {
          throw new Error('external_spawn_test_environment_only');
        }
        return {
          kind: 'environment',
          env: Object.fromEntries(request.keys.map((key) => [
            key,
            `external:${account.accountId}`,
          ])),
        };
      },
      async projectTargetAccounts() {
        throw new Error('external_spawn_test_listing_unexpected');
      },
      async assertTargetAccountMaterializable() {
        throw new Error('external_spawn_test_listed_materialization_unexpected');
      },
    });
    externalRuntimeLease = await pluginReloadController.acquireRuntimeRegistry({
      resolveRuntimeRegistry: async () => await resolveExecutablePluginRuntimeRegistry({
        resolveDevelopmentSourceAuthority: ({ pluginId, rootPath }) => ({
          kind: 'development',
          registeredRootId: `spawn-resolver-fixture:${pluginId}`,
          canonicalRoot: rootPath,
          observedRevision: 1,
        }),
        contributes: getResolvedContributionRegistry(),
        pluginIds: [
          'happier.agent.claude',
          'happier.agent.codex',
          'happier.agent.gemini',
          'happier.agent.opencode',
          'happier.agent.pi',
        ],
        connectedAccounts: externalPurposeOwner!,
      }),
    });
});

afterAll(async () => {
  await externalRuntimeLease?.release();
  externalRuntimeLease = null;
  externalPurposeOwner = null;
  await pluginReloadController.shutdown({ timeoutMs: 5_000 });
});

describe('resolveConnectedServiceAuthForSpawn V4 group ingress', () => {
  it.each(['unchanged', 'refresh', 'profile_revoked', 'requester_revoked', 'unfenced'] as const)(
    'admits a novel qualified direct account without repeating preflight metadata reads (%s)', async (scenario) => {
    const log = vi.spyOn(logger, 'infoFile');
    try {
    const refresh = scenario !== 'unchanged';
    let requesterCurrent = true;
    const refreshFixture = refresh && scenario !== 'unfenced'
      ? await createExternalSpawnRefreshFixture({
          needsReauth: scenario === 'profile_revoked',
          onCredentialRead: () => { if (scenario === 'requester_revoked') requesterCurrent = false; },
        })
      : null;
    const materializationKey = `external-direct-${scenario}`;
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-external-direct-spawn-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-external-direct-spawn-server-'));
    const getConnectedServiceCredentialPlain = vi.fn(async () => null);
    const getConnectedServiceCredentialSealed = vi.fn(async () => null);
    const listConnectedServiceProfiles = vi.fn(async () => ({ profiles: [] }));
    const credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
    const listAccounts = vi.fn(async () => {
      return QualifiedConnectedAccountListResponseV4Schema.parse({
      service: EXTERNAL_CONNECTED_ACCOUNT_SERVICE,
      accounts: [{
        ref: {
          service: EXTERNAL_CONNECTED_ACCOUNT_SERVICE,
          accountId: 'external-direct',
        },
        status: 'connected',
        authenticationModeId: 'manual',
        revisionSemantics: scenario === 'unfenced' ? 'legacy_unfenced' : 'revisioned',
        credentialRevision: scenario === 'unfenced' ? null : credentialRevision,
        configurationReady: true,
        configurationRevision: null,
        scopes: [],
      }],
      });
    });
    const snapshot = externalSpawnPurposeSnapshot({
      kind: 'account',
      account: {
        service: EXTERNAL_CONNECTED_ACCOUNT_SERVICE,
        accountId: 'external-direct',
      },
    });
    const resolvePurposeSnapshot = vi.fn(() => snapshot);

    const resolveSpawn = () => resolveConnectedServiceAuthForSpawnImpl({
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          [EXTERNAL_CONNECTED_ACCOUNT_SERVICE_KEY]: {
            source: 'connected',
            selection: 'profile',
            profileId: 'external-direct',
          },
        },
      },
      materializationKey,
      activeServerDir,
      baseDir,
      isAccountRuntimeCurrent: async () => requesterCurrent,
      credentials: { token: 'happy-token', encryption: null },
      api: {
        getConnectedServiceCredentialPlain,
        getConnectedServiceCredentialSealed,
        listConnectedServiceProfiles,
      } as unknown as ApiClient,
      qualifiedConnectedAccountApi: {
        readGroup: vi.fn(async () => null),
        listAccounts,
      },
      ...(refresh ? { credentialRefreshService: createSpawnPreflightRefreshService({
        credentials: { token: 'happy-token', encryption: null },
        api: {} as ApiClient,
        activeServerDir,
        baseDir,
      }) } : {}),
      resolveQualifiedPurposeBindingSnapshot: resolvePurposeSnapshot,
      activateQualifiedPurposeBindings: (purposeSnapshot) =>
        externalPurposeOwner!.activateSessionPurposeBindings({
          sessionId: `${materializationKey}-subject`,
          purposes: purposeSnapshot.purposes,
          bindings: purposeSnapshot.bindings,
        }),
      nowMs: () => 1_000,
    });
    const launch = refreshFixture
      ? spawnFixtureContext.run(refreshFixture, resolveSpawn)
      : resolveSpawn();
    if (scenario === 'profile_revoked' || scenario === 'requester_revoked' || scenario === 'unfenced') {
      if (scenario === 'profile_revoked') {
        await expect(launch).rejects.toMatchObject({ kind: 'reconnect_required' });
      } else if (scenario === 'unfenced') {
        // The login exists but this version can't use it safely, so it isn't reported as missing.
        await expect(launch).rejects.toMatchObject({ kind: 'present_but_unusable' });
      } else {
        await expect(launch).rejects.toThrow('requester_account_context_unavailable');
      }
      return;
    }
    const result = await launch;

    expect(result).not.toBeNull();
    expect(listAccounts).toHaveBeenCalledWith({
      service: EXTERNAL_CONNECTED_ACCOUNT_SERVICE,
    });
    // Refresh owns the resulting profile; unchanged selection never relists it.
    expect(listAccounts).toHaveBeenCalledTimes(1);
    expect(resolvePurposeSnapshot).toHaveBeenCalledTimes(1);
    expect(getConnectedServiceCredentialPlain).not.toHaveBeenCalled();
    expect(getConnectedServiceCredentialSealed).not.toHaveBeenCalled();
    expect(listConnectedServiceProfiles).not.toHaveBeenCalled();
    const childSelections = JSON.parse(
      result?.env.HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON ?? '[]',
    ) as Array<Record<string, unknown>>;
    expect(childSelections).toEqual([expect.objectContaining({
      kind: 'profile',
      serviceId: EXTERNAL_CONNECTED_ACCOUNT_SERVICE_KEY,
      profileId: 'external-direct',
      credentialRevision,
    })]);
    await result?.cleanupOnExit?.();
    await result?.materializationPurposeLease?.dispose();
    for (const phase of ['credential_binding_resolution', ...(refresh ? ['credential_refresh'] : []), 'purpose_activation']) {
      expect(log).toHaveBeenCalledWith('[CONNECTED ACCOUNT] Materialization phase', expect.objectContaining({
        materializationKey, phase, status: 'completed', durationMs: expect.any(Number),
      }));
    }
    } finally {
      log.mockRestore();
    }
  });

  it('admits a novel qualified group through the real spawn materialization owner without a scalar gate', async () => {
    const log = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    onTestFinished(() => log.mockRestore());
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-external-group-spawn-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-external-group-spawn-server-'));
    const credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
    const group = QualifiedConnectedAccountGroupV4Schema.parse({
      v: 1,
      ref: {
        service: EXTERNAL_CONNECTED_ACCOUNT_SERVICE,
        groupId: 'external-group',
      },
      incarnation: 'external-group-incarnation',
      displayName: 'External group',
      policy: { v: 2, strategy: 'priority', autoSwitch: false },
      activeConnectedAccountId: 'external-active',
      generation: 7,
      runtimeStateRevision: 3,
      state: {},
      createdAt: 1,
      updatedAt: 2,
      members: [{
        v: 1,
        connectedAccountId: 'external-active',
        priority: 1,
        enabled: true,
        state: {},
        createdAt: 1,
        updatedAt: 2,
      }],
    });
    const readGroup = vi.fn(async () => group);
    const listAccounts = vi.fn(async () => QualifiedConnectedAccountListResponseV4Schema.parse({
      service: EXTERNAL_CONNECTED_ACCOUNT_SERVICE,
      accounts: [{
        ref: {
          service: EXTERNAL_CONNECTED_ACCOUNT_SERVICE,
          accountId: 'external-active',
        },
        status: 'connected',
        authenticationModeId: 'manual',
        revisionSemantics: 'revisioned',
        credentialRevision,
        configurationReady: true,
        configurationRevision: null,
        scopes: [],
      }],
    }));
    const getConnectedServiceCredentialPlain = vi.fn(async () => null);
    const getConnectedServiceCredentialSealed = vi.fn(async () => null);
    const snapshot = externalSpawnPurposeSnapshot({
      kind: 'group',
      service: EXTERNAL_CONNECTED_ACCOUNT_SERVICE,
      groupId: 'external-group',
    });

    const result = await resolveConnectedServiceAuthForSpawnImpl({
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          [EXTERNAL_CONNECTED_ACCOUNT_SERVICE_KEY]: {
            source: 'connected',
            selection: 'group',
            groupId: 'external-group',
          },
        },
      },
      materializationKey: 'external-group',
      activeServerDir,
      baseDir,
      credentials: { token: 'happy-token', encryption: null },
      api: {
        getConnectedServiceCredentialPlain,
        getConnectedServiceCredentialSealed,
      } as unknown as ApiClient,
      qualifiedConnectedAccountApi: { readGroup, listAccounts },
      resolveQualifiedPurposeBindingSnapshot: () => snapshot,
      activateQualifiedPurposeBindings: (purposeSnapshot) =>
        externalPurposeOwner!.activateSessionPurposeBindings({
          sessionId: 'external-group-subject',
          purposes: purposeSnapshot.purposes,
          bindings: purposeSnapshot.bindings,
        }),
      nowMs: () => 1_000,
    });

    expect(result).not.toBeNull();
    expect(readGroup).toHaveBeenCalledWith({
      service: EXTERNAL_CONNECTED_ACCOUNT_SERVICE,
      groupId: 'external-group',
    });
    expect(getConnectedServiceCredentialPlain).not.toHaveBeenCalled();
    expect(getConnectedServiceCredentialSealed).not.toHaveBeenCalled();
    const childSelections = JSON.parse(
      result?.env.HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON ?? '[]',
    ) as Array<Record<string, unknown>>;
    expect(childSelections).toEqual([expect.objectContaining({
      kind: 'group',
      serviceId: EXTERNAL_CONNECTED_ACCOUNT_SERVICE_KEY,
      groupId: 'external-group',
      activeProfileId: 'external-active',
      generation: 7,
      credentialRevision,
    })]);
    await result?.cleanupOnExit?.();
    // The launch output still consumes the admitted pool selection. Its
    // resolution must also expose each awaited boundary without account data.
    const rows = log.mock.calls.flatMap(([marker, row]) => marker === '[CONNECTED ACCOUNT] Materialization phase'
      && row && typeof row === 'object' ? [row as Record<string, unknown>] : []);
    const root = rows.find(row => row.materializationKey === 'external-group'
      && row.phase === 'credential_binding_resolution' && row.status === 'started');
    expect(root).toBeDefined();
    for (const phase of ['binding_group_read', 'binding_account_list', 'group_selection']) {
      const starts = rows.filter(row => row.phase === phase && row.status === 'started'
        && row.parentPhaseId === root?.phaseId);
      expect(starts, phase).toHaveLength(1);
      expect(rows).toContainEqual(expect.objectContaining({
        phase, phaseId: starts[0]?.phaseId, parentPhaseId: root?.phaseId,
        status: 'completed', durationMs: expect.any(Number),
      }));
    }
    expect(JSON.stringify(rows)).not.toMatch(/happy-token|external-active|credentialRevision|accounts|Fallbacks/);
  });

  it('records a failed binding metadata read and preserves its error without logging account material', async () => {
    const log = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    onTestFinished(() => log.mockRestore());
    const failure = new Error('synthetic-private-boundary-payload');
    const snapshot = externalSpawnPurposeSnapshot({
      kind: 'account', account: { service: EXTERNAL_CONNECTED_ACCOUNT_SERVICE, accountId: 'private-profile' },
    });
    const listAccounts = vi.fn(async (): Promise<never> => { throw failure; });
    await expect(resolveConnectedServiceAuthForSpawnImpl({
      agentId: 'codex', materializationKey: 'failed-binding-metadata',
      connectedServicesBindingsRaw: { v: 2, bindingsByServiceId: {
        [EXTERNAL_CONNECTED_ACCOUNT_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'private-profile' },
      } },
      activeServerDir: '/unused-before-metadata', baseDir: '/unused-before-metadata',
      credentials: { token: 'synthetic-private-token', encryption: null }, api: {} as ApiClient,
      qualifiedConnectedAccountApi: { readGroup: async () => null, listAccounts },
      resolveQualifiedPurposeBindingSnapshot: () => snapshot,
    })).rejects.toBe(failure);
    expect(listAccounts).toHaveBeenCalledTimes(1);
    const records = log.mock.calls.flatMap(([marker, row]) => marker === '[CONNECTED ACCOUNT] Materialization phase'
      && row && typeof row === 'object' ? [row as Record<string, unknown>] : []);
    const outer = records.find(row => row.phase === 'credential_binding_resolution' && row.status === 'started');
    const child = records.find(row => row.phase === 'binding_account_list' && row.status === 'started');
    expect(child).toMatchObject({ parentPhaseId: outer?.phaseId });
    expect(records).toContainEqual(expect.objectContaining({ phaseId: child?.phaseId,
      phase: 'binding_account_list', status: 'failed', durationMs: expect.any(Number) }));
    expect(records).toContainEqual(expect.objectContaining({ phaseId: outer?.phaseId, status: 'failed' }));
    expect(JSON.stringify(records)).not.toMatch(/synthetic-private|private-profile|Error|stack|token/);
  });

  it('uses the qualified V4 group reader for scalar group bindings', async () => {
    const scenario = await createSpawnPreTurnSwitchScenario({
      switchResult: { status: 'auto_switch_disabled', generation: 5 },
      activateQualifiedPurposeBindings: (purposeSnapshot) =>
        externalPurposeOwner!.activateSessionPurposeBindings({
          sessionId: 'qualified-v4-group-reader',
          purposes: purposeSnapshot.purposes,
          bindings: purposeSnapshot.bindings,
        }),
    });

    await scenario.run();

    expect(scenario.readQualifiedConnectedAccountGroupV4).toHaveBeenCalledWith({
      service: {
        pluginId: 'happier.agent.codex',
        localId: 'openai-codex',
      },
      groupId: 'codex-main',
    });
    expect(scenario.getConnectedServiceAuthGroup).not.toHaveBeenCalled();
  });
});

describe('resolveConnectedServiceAuthForSpawn', () => {
  it.each([false, true])('projects OpenCode request-auth without relocating native state (resume: %s)', async (resume) => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-opencode-fresh-request-auth-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-opencode-fresh-request-auth-server-'));
    const record = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: 1_700_000_000_000,
      oauth: {
        accessToken: 'access-must-not-reach-opencode',
        refreshToken: 'refresh-must-not-reach-opencode',
        idToken: null,
        scope: null,
        tokenType: 'Bearer',
        providerAccountId: 'acct-work',
        providerEmail: null,
      },
    });
    if (record.kind !== 'oauth' || !record.oauth) {
      throw new Error('test fixture expected OAuth credentials');
    }
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }
    const ciphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const api = {
      getAccountEncryptionMode: async () => 'e2ee' as const,
      getConnectedServiceCredentialSealed: async (params: {
        serviceId: string;
        profileId: string;
      }) => (
        params.serviceId === 'openai-codex' && params.profileId === 'work'
          ? {
              revisionSemantics: 'revisioned' as const,
              credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
              sealed: { format: 'account_scoped_v1' as const, ciphertext },
              metadata: {
                kind: 'oauth' as const,
                providerEmail: null,
                providerAccountId: 'acct-work',
                expiresAt: record.expiresAt,
              },
            }
          : null
      ),
    } as unknown as ApiClient;
    const appliedContributions = externalRuntimeLease!.registry.contributes;
    const spawnInput = {
      agentId: 'opencode',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'profile',
            profileId: 'work',
          },
        },
      },
      materializationKey: 'fresh-opencode-request-auth',
      activeServerDir,
      baseDir,
      credentials,
      api,
      ...(resume ? {
        vendorResumeId: 'ses_existing_opencode_server_session',
        resumeReachabilityRequired: true,
      } : {}),
    } as const;

    const withoutRequestAuth = await resolveConnectedServiceAuthForSpawn({
      ...spawnInput,
      materializationKey: 'fresh-opencode-missing-request-auth-projection',
      resolveQualifiedPurposeBindingSnapshot: (bindings) =>
        resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
          agentId: 'opencode',
          bindings,
          contributions: withoutAppliedRequestAuthUses(
            appliedContributions,
            'opencode',
          ),
        }),
    });
    expect(withoutRequestAuth?.requestAuthPurposeBindings).toEqual([]);
    expect(withoutRequestAuth?.env)
      .not.toHaveProperty('HAPPIER_CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH');
    expect(JSON.stringify(withoutRequestAuth?.env)).not.toContain(record.oauth.accessToken);

    const connectedServiceAuth = await resolveConnectedServiceAuthForSpawn({
      ...spawnInput,
      materializationKey: 'fresh-opencode-request-auth',
      resolveQualifiedPurposeBindingSnapshot: (bindings) =>
        resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
          agentId: 'opencode',
          bindings,
          contributions: appliedContributions,
        }),
    });

    expect(connectedServiceAuth?.requestAuthPurposeBindings).toEqual([
      expect.objectContaining({
        purpose: {
          consumer: {
            pluginId: 'happier.agent.opencode',
            localId: 'opencode',
          },
          purpose: 'openai-codex-model-request',
        },
      }),
    ]);
    expect(connectedServiceAuth?.env.HAPPIER_CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH)
      .toContain(join('request-auth', 'capability.json'));
    expect(connectedServiceAuth?.qualifiedPurposeBindingSnapshot?.requestAuthUses)
      .toEqual(expect.arrayContaining([expect.objectContaining({
        materialization: {
          kind: 'httpHeaders',
          origin: 'https://chatgpt.com',
          headerNames: ['authorization', 'chatgpt-account-id'],
        },
      })]));
    expect(JSON.stringify(connectedServiceAuth?.env)).not.toContain(record.oauth.accessToken);
    expect(JSON.stringify(connectedServiceAuth?.env)).not.toContain(record.oauth.refreshToken);
  });

  it('projects the applied Pi request-auth purpose into fresh spawn materialization', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-pi-fresh-request-auth-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-pi-fresh-request-auth-server-'));
    const record = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: 1_700_000_000_000,
      oauth: {
        accessToken: 'access-must-not-reach-pi',
        refreshToken: 'refresh-must-not-reach-pi',
        idToken: null,
        scope: null,
        tokenType: 'Bearer',
        providerAccountId: 'acct-work',
        providerEmail: null,
      },
    });
    if (record.kind !== 'oauth' || !record.oauth) {
      throw new Error('test fixture expected OAuth credentials');
    }
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(8) },
    };
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }
    const ciphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const api = {
      getAccountEncryptionMode: async () => 'e2ee' as const,
      getConnectedServiceCredentialSealed: async (params: {
        serviceId: string;
        profileId: string;
      }) => (
        params.serviceId === 'openai-codex' && params.profileId === 'work'
          ? {
              revisionSemantics: 'revisioned' as const,
              credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
              sealed: { format: 'account_scoped_v1' as const, ciphertext },
              metadata: {
                kind: 'oauth' as const,
                providerEmail: null,
                providerAccountId: 'acct-work',
                expiresAt: record.expiresAt,
              },
            }
          : null
      ),
    } as unknown as ApiClient;
    const appliedContributions = externalRuntimeLease!.registry.contributes;
    const spawnInput = {
      agentId: 'pi',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'profile',
            profileId: 'work',
          },
        },
      },
      activeServerDir,
      baseDir,
      credentials,
      api,
    } as const;

    const withoutRequestAuth = await resolveConnectedServiceAuthForSpawn({
      ...spawnInput,
      materializationKey: 'fresh-pi-missing-request-auth-projection',
      resolveQualifiedPurposeBindingSnapshot: (bindings) =>
        resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
          agentId: 'pi',
          bindings,
          contributions: withoutAppliedRequestAuthUses(
            appliedContributions,
            'pi',
          ),
        }),
    });
    expect(withoutRequestAuth?.requestAuthPurposeBindings).toEqual([]);
    expect(withoutRequestAuth?.env)
      .not.toHaveProperty('HAPPIER_CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH');
    expect(JSON.stringify(withoutRequestAuth?.env)).not.toContain(record.oauth.accessToken);

    const connectedServiceAuth = await resolveConnectedServiceAuthForSpawn({
      ...spawnInput,
      materializationKey: 'fresh-pi-request-auth',
      resolveQualifiedPurposeBindingSnapshot: (bindings) =>
        resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
          agentId: 'pi',
          bindings,
          contributions: appliedContributions,
        }),
    });

    expect(connectedServiceAuth?.requestAuthPurposeBindings).toEqual([
      expect.objectContaining({
        purpose: {
          consumer: {
            pluginId: 'happier.agent.pi',
            localId: 'pi',
          },
          purpose: 'openai-codex-model-request',
        },
      }),
    ]);
    expect(connectedServiceAuth?.env.HAPPIER_CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH)
      .toContain(join('request-auth', 'capability.json'));
    expect(JSON.stringify(connectedServiceAuth?.env)).not.toContain(record.oauth.accessToken);
    expect(JSON.stringify(connectedServiceAuth?.env)).not.toContain(record.oauth.refreshToken);
  });

  it.each([false, true])('starts Gemini with the picked key under its declared names only (resume: %s)', async (resume) => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-gemini-qualified-materialization-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-gemini-qualified-materialization-server-'));
    const record = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'gemini',
      profileId: 'work',
      kind: 'token',
      token: {
        token: 'picked-gemini-key',
        providerAccountId: null,
        providerEmail: null,
      },
    });
    if (record.kind !== 'token' || !record.token) {
      throw new Error('test fixture expected token credentials');
    }
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(6) },
    };
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }
    const ciphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const api = {
      getAccountEncryptionMode: async () => 'e2ee' as const,
      getConnectedServiceCredentialSealed: async (params: {
        serviceId: string;
        profileId: string;
      }) => (
        params.serviceId === 'gemini' && params.profileId === 'work'
          ? {
              revisionSemantics: 'revisioned' as const,
              credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
              sealed: { format: 'account_scoped_v1' as const, ciphertext },
              metadata: {
                kind: 'token' as const,
                providerEmail: null,
                providerAccountId: null,
                expiresAt: null,
              },
            }
          : null
      ),
    } as unknown as ApiClient;

    const missingSnapshotResult = await Promise.allSettled([
      resolveConnectedServiceAuthForSpawn({
        agentId: 'gemini',
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            gemini: {
              source: 'connected',
              selection: 'profile',
              profileId: 'work',
            },
          },
        },
        materializationKey: 'gemini-qualified-missing-snapshot',
        activeServerDir,
        baseDir,
        credentials,
        api,
        resolveQualifiedPurposeBindingSnapshot: () => null,
      }),
      resolveConnectedServiceAuthForSpawn({
        agentId: 'gemini',
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            gemini: {
              source: 'connected',
              selection: 'profile',
              profileId: 'work',
            },
          },
        },
        materializationKey: 'gemini-qualified-incomplete-snapshot',
        activeServerDir,
        baseDir,
        credentials,
        api,
        resolveQualifiedPurposeBindingSnapshot: () => ({
          purposes: [],
          bindings: [],
        }),
      }),
    ]);

    expect(missingSnapshotResult).toEqual([
      {
        status: 'rejected',
        reason: expect.objectContaining({
          name: 'ConnectedServiceQualifiedPurposeAuthorityError',
          code: 'connected_service_qualified_purpose_authority_unavailable',
          missingServiceIds: ['happier.agent.gemini/gemini-account'],
        }),
      },
      {
        status: 'rejected',
        reason: expect.objectContaining({
          name: 'ConnectedServiceQualifiedPurposeAuthorityError',
          code: 'connected_service_qualified_purpose_authority_unavailable',
          missingServiceIds: ['happier.agent.gemini/gemini-account'],
        }),
      },
    ]);

    const connectedServiceAuth = await resolveConnectedServiceAuthForSpawn({
      agentId: 'gemini',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          gemini: {
            source: 'connected',
            selection: 'profile',
            profileId: 'work',
          },
        },
      },
      materializationKey: 'gemini-qualified-non-request-auth',
      activeServerDir,
      baseDir,
      credentials,
      api,
      ...(resume ? {
        vendorResumeId: 'gemini-existing-native-session',
        resumeReachabilityRequired: true,
      } : {}),
    });

    expect(connectedServiceAuth?.requestAuthPurposeBindings).toEqual([]);
    const pickedKey = record.token.token;
    expect(Object.fromEntries(Object.entries(connectedServiceAuth?.env ?? {}).filter(([, value]) => value.includes(pickedKey))))
      .toEqual({ GEMINI_API_KEY: pickedKey, GOOGLE_API_KEY: pickedKey });
  });

  it('fetches, decrypts, and materializes auth for a spawn', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));

    const record = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: 1_700_000_000_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: 'id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    };

    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }

    const ciphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getAccountEncryptionMode: async () => 'e2ee' as const,
      getConnectedServiceCredentialSealed: async (params: { serviceId: string; profileId: string }) => {
        const { serviceId, profileId } = params;
        if (serviceId !== 'openai-codex' || profileId !== 'work') return null;
        return {
          revisionSemantics: 'revisioned' as const,
          credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
          sealed: { format: 'account_scoped_v1', ciphertext },
          metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: null },
        };
      },
    } as unknown as ApiClient;
    const actualCodexRequestAuthUses = (await readCodexConnectedAccountLaunchRegistration())
      ?.requestAuthUses;
    expect(actualCodexRequestAuthUses).toBeUndefined();
    const codexContributions = getResolvedContributionRegistry();

    const connectedServiceAuth = await resolveConnectedServiceAuthForSpawn({
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1 as const,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected' as const,
            selection: 'profile' as const,
            profileId: 'work',
          },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      resolveQualifiedPurposeBindingSnapshot: (resolvedBindings) =>
        resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
          agentId: 'codex',
          bindings: resolvedBindings,
          contributions: codexContributions,
        }),
    });

    expect(connectedServiceAuth).not.toBeNull();
    expect(connectedServiceAuth!.requestAuthPurposeBindings).toEqual([]);
    expect(resolveQualifiedPurposeBindingsForAgentSpawn({
      agentId: 'codex',
      bindings: connectedServiceAuth!.connectedServicesBindings,
      contributions: codexContributions,
    })).toHaveLength(1);
    expect(connectedServiceAuth!.env.CODEX_HOME).toBe(connectedServiceAuth!.targetMaterializedRoot);
    expect(connectedServiceAuth!.env.CODEX_HOME).toBe(join(resolveConnectedServiceHomeDir({
      activeServerDir, serviceId: 'happier.agent.codex/openai-codex', profileId: 'work', agentId: 'codex',
    }), 'codex-home'));
    const nativeAuth = JSON.parse(await readFile(join(connectedServiceAuth!.env.CODEX_HOME!, 'auth.json'), 'utf8'));
    expect(nativeAuth.tokens.access_token).toBe('access');
    expect(JSON.stringify(connectedServiceAuth!.env)).not.toContain('access');
  });

  it('resolves group bindings through the active auth-group profile and materializes a stable group home', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-group-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-group-test-'));

    const record = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'backup-access',
        refreshToken: 'backup-refresh',
        idToken: 'backup-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-backup',
        providerEmail: null,
      },
    });

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };

    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }

    const ciphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceAuthGroup: async (params: { serviceId: string; groupId: string }) => {
        if (params.serviceId !== 'openai-codex' || params.groupId !== 'codex-main') return null;
        return {
          v: 1,
          serviceId: 'openai-codex',
          groupId: 'codex-main',
          displayName: 'Codex main',
          policy: { v: 2 },
          activeProfileId: 'backup',
          generation: 5,
          state: { status: 'ready', lastSwitchAt: 12 },
          createdAt: 1,
          updatedAt: 2,
          members: [
            {
              v: 1,
              serviceId: 'openai-codex',
              groupId: 'codex-main',
              profileId: 'work',
              priority: 1,
              enabled: true,
              state: { cooldownUntilMs: null },
              createdAt: 1,
              updatedAt: 2,
            },
            {
              v: 1,
              serviceId: 'openai-codex',
              groupId: 'codex-main',
              profileId: 'backup',
              priority: 2,
              enabled: true,
              state: { cooldownUntilMs: null },
              createdAt: 1,
              updatedAt: 2,
            },
          ],
        };
      },
      getAccountEncryptionMode: async () => 'e2ee' as const,
      getConnectedServiceCredentialSealed: async (params: { serviceId: string; profileId: string }) => {
        const { serviceId, profileId } = params;
        if (serviceId !== 'openai-codex' || profileId !== 'backup') return null;
        return {
          revisionSemantics: 'revisioned' as const,
          credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
          sealed: { format: 'account_scoped_v1', ciphertext },
          metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct-backup', expiresAt: null },
        };
      },
    } as unknown as ApiClient;

    const connectedServiceAuth = await resolveConnectedServiceAuthForSpawn({
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'codex-main',
          },
        },
      },
      materializationKey: 'session-1',
      resolveQualifiedPurposeBindingSnapshot:
        createAppliedQualifiedPurposeBindingSnapshotResolver('codex'),
      activeServerDir,
      baseDir,
      credentials,
      api,
    });

    expect(connectedServiceAuth).not.toBeNull();
    expect(connectedServiceAuth!.env.CODEX_HOME).toBe(connectedServiceAuth!.targetMaterializedRoot);
    expect(connectedServiceAuth!.env.CODEX_HOME).toBe(join(resolveConnectedServiceGroupHomeDir({
      activeServerDir, serviceId: 'happier.agent.codex/openai-codex', groupId: 'codex-main', agentId: 'codex',
    }), 'codex-home'));
    const nativeAuth = JSON.parse(await readFile(join(connectedServiceAuth!.env.CODEX_HOME!, 'auth.json'), 'utf8'));
    expect(nativeAuth.tokens.access_token).toBe('backup-access');
    expect(JSON.stringify(connectedServiceAuth!.env)).not.toContain('backup-access');
    expect(connectedServiceAuth!.env.HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON).toContain('"kind":"group"');
  });

  it.each(['missing', 'empty'] as const)('rejects a qualified CLI group at daemon admission when it is %s', async state => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-missing-active-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-missing-active-test-'));

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(11) },
    };

    const api = {
      getConnectedServiceAuthGroup: async () => state === 'missing' ? null : ({
        v: 1,
        serviceId: 'openai-codex',
        groupId: 'codex-main',
        displayName: 'Codex main',
        policy: { v: 2 },
        activeProfileId: null,
        generation: 5,
        state: { status: 'ready', lastSwitchAt: 12 },
        createdAt: 1,
        updatedAt: 2,
        members: [],
      }),
    } as unknown as ApiClient;

    const launch = resolveConnectedServiceAuthForSpawn({
      agentId: 'codex',
      connectedServicesBindingsRaw: resolveConnectedServicesLaunchAuth({
        intent: parseConnectedServicesLaunchAuth('cs:openai-codex:group:codex-main'),
        supportedServiceIds: ['happier.agent.codex/openai-codex'], inventory: null,
      }),
      materializationKey: 'session-1',
      resolveQualifiedPurposeBindingSnapshot:
        createAppliedQualifiedPurposeBindingSnapshotResolver('codex'),
      activeServerDir,
      baseDir,
      credentials,
      api,
    });
    await expect(launch).rejects.toMatchObject(state === 'empty' ? {
      code: 'no_eligible_member',
      serviceId: 'happier.agent.codex/openai-codex',
      failureCause: { code: 'no_eligible_member', phase: 'client_start', failureReason: 'session_configuration_invalid' },
    } : {
      name: 'ConnectedServiceSpawnAuthGroupAuthorityError',
      kind: 'group_missing',
      serviceId: 'happier.agent.codex/openai-codex',
      groupId: 'codex-main',
    });
    if (state === 'empty') {
      const refusal = await launch.catch(projectConnectedAccountPoolSpawnRefusal);
      expect(refusal).toMatchObject({ errorDetail: { code: 'no_eligible_member',
        message: 'This pool has no account that can be used. Add or reconnect an account in it, then try again.' } });
    }
  });

  it('fails typed without performing raw CAS when an exhausted group needs the canonical switch owner', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-switch-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-switch-test-'));

    const record = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'backup-access',
        refreshToken: 'backup-refresh',
        idToken: 'backup-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-backup',
        providerEmail: null,
      },
    });

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(3) },
    };

    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }

    const ciphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const group = {
      v: 1 as const,
      serviceId: 'openai-codex' as const,
      groupId: 'codex-main',
      displayName: 'Codex main',
      policy: { v: 2 as const, strategy: 'least_limited' as const, autoSwitch: true },
      activeProfileId: 'primary',
      generation: 5,
      state: {},
      createdAt: 1,
      updatedAt: 2,
      members: [
        {
          v: 1 as const,
          serviceId: 'openai-codex' as const,
          groupId: 'codex-main',
          profileId: 'primary',
          priority: 1,
          enabled: true,
          state: { quotaExhaustedUntilMs: 5_000 },
          createdAt: 1,
          updatedAt: 2,
        },
        {
          v: 1 as const,
          serviceId: 'openai-codex' as const,
          groupId: 'codex-main',
          profileId: 'backup',
          priority: 2,
          enabled: true,
          state: {},
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    };
    const updateConnectedServiceAuthGroupActiveProfile = vi.fn(async () => ({
      ...group,
      activeProfileId: 'backup',
      generation: 6,
    }));
    const api = {
      getConnectedServiceAuthGroup: async () => group,
      updateConnectedServiceAuthGroupActiveProfile,
      getAccountEncryptionMode: async () => 'e2ee' as const,
      getConnectedServiceCredentialSealed: async (params: { serviceId: string; profileId: string }) => {
        const { serviceId, profileId } = params;
        if (serviceId !== 'openai-codex' || profileId !== 'backup') return null;
        return {
          revisionSemantics: 'revisioned' as const,
          credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
          sealed: { format: 'account_scoped_v1', ciphertext },
          metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct-backup', expiresAt: null },
        };
      },
    } as unknown as ApiClient;

    await expect(resolveConnectedServiceAuthForSpawn({
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'codex-main',
            profileId: 'primary',
          },
        },
      },
      materializationKey: 'session-1',
      resolveQualifiedPurposeBindingSnapshot:
        createAppliedQualifiedPurposeBindingSnapshotResolver('codex'),
      activeServerDir,
      baseDir,
      credentials,
      api,
      nowMs: () => 1_000,
    })).rejects.toMatchObject({
      name: 'ConnectedServiceAuthGroupSwitchCoordinatorUnavailableError',
      kind: 'switch_coordinator_unavailable',
      serviceId: 'happier.agent.codex/openai-codex',
      groupId: 'codex-main',
      activeProfileId: 'primary',
      selectedProfileId: 'backup',
      reason: 'usage_limit',
    });

    expect(updateConnectedServiceAuthGroupActiveProfile).not.toHaveBeenCalled();
  });

  it('does not perform spawn-time soft switching without source-backed provider account usage', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-stale-probe-switch-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-stale-probe-server-switch-test-'));
    const now = 1_000;
    const primaryRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'primary-access',
        refreshToken: 'primary-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-primary',
        providerEmail: null,
      },
    });
    const backupRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'backup-access',
        refreshToken: 'backup-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-backup',
        providerEmail: null,
      },
    });

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(3) },
    };
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }
    const ciphertextByProfileId = new Map([
      ['primary', sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'connected_service_credential',
        material: { type: 'legacy', secret: credentials.encryption.secret },
        payload: primaryRecord,
        randomBytes: (length) => randomBytes(length),
      })],
      ['backup', sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'connected_service_credential',
        material: { type: 'legacy', secret: credentials.encryption.secret },
        payload: backupRecord,
        randomBytes: (length) => randomBytes(length),
      })],
    ]);
    const group = {
      v: 1 as const,
      serviceId: 'openai-codex' as const,
      groupId: 'codex-main',
      displayName: 'Codex main',
      policy: {
        v: 2 as const,
        strategy: 'priority' as const,
        autoSwitch: true,
        softSwitchRemainingPercent: 15,
        preTurnProbeMode: 'when_stale' as const,
        preTurnProbeOrder: 'current_first_then_candidates' as const,
      },
      activeProfileId: 'primary',
      generation: 5,
      state: {},
      createdAt: 1,
      updatedAt: 2,
      members: [
        {
          v: 1 as const,
          serviceId: 'openai-codex' as const,
          groupId: 'codex-main',
          profileId: 'primary',
          priority: 1,
          enabled: true,
          state: {},
          createdAt: 1,
          updatedAt: 2,
        },
        {
          v: 1 as const,
          serviceId: 'openai-codex' as const,
          groupId: 'codex-main',
          profileId: 'backup',
          priority: 2,
          enabled: true,
          state: {},
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    };
    const getConnectedServiceAuthGroup = vi.fn(async () => group);
    const api = {
      getConnectedServiceAuthGroup,
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'openai-codex' as const,
        profiles: [
          { profileId: 'primary', status: 'connected' as const },
          { profileId: 'backup', status: 'connected' as const },
        ],
      })),
      getAccountEncryptionMode: vi.fn(async () => 'e2ee' as const),
      getConnectedServiceCredentialSealed: vi.fn(async (params: { serviceId: string; profileId: string }) => {
        const ciphertext = params.serviceId === 'openai-codex'
          ? ciphertextByProfileId.get(params.profileId)
          : null;
        return ciphertext
          ? {
              revisionSemantics: 'revisioned' as const,
              credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
              sealed: { format: 'account_scoped_v1' as const, ciphertext },
              metadata: { kind: 'oauth', providerEmail: null, providerAccountId: `acct-${params.profileId}`, expiresAt: null },
            }
          : null;
      }),
    } as unknown as ApiClient;
    const authGroupSwitchCoordinator = {
      switchBeforeTurn: vi.fn(async () => ({
        status: 'switched' as const,
        activeProfileId: 'backup',
        generation: 6,
      })),
    };
    const connectedServiceAuth = await resolveConnectedServiceAuthForSpawn({
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'codex-main',
            profileId: 'primary',
          },
        },
      },
      materializationKey: 'session-stale-probe',
      resolveQualifiedPurposeBindingSnapshot:
        createAppliedQualifiedPurposeBindingSnapshotResolver('codex'),
      activeServerDir,
      baseDir,
      credentials,
      api,
      nowMs: () => now,
      sessionId: 'session-1',
      authGroupSwitchCoordinator,
    });

    expect(authGroupSwitchCoordinator.switchBeforeTurn).not.toHaveBeenCalled();
    expect(connectedServiceAuth).not.toBeNull();
    expect(JSON.stringify(connectedServiceAuth!.env)).not.toContain('primary-access');
  });

  it('uses source-backed provider account usage for spawn-time group switching without runtime quota snapshots', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-stale-probe-account-usage-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-stale-probe-account-usage-server-test-'));
    const now = 1_000;
    const primaryRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'primary-access',
        refreshToken: 'primary-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-primary',
        providerEmail: null,
      },
    });
    const backupRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'backup-access',
        refreshToken: 'backup-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-backup',
        providerEmail: null,
      },
    });

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(4) },
    };
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }
    const ciphertextByProfileId = new Map([
      ['primary', sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'connected_service_credential',
        material: { type: 'legacy', secret: credentials.encryption.secret },
        payload: primaryRecord,
        randomBytes: (length) => randomBytes(length),
      })],
      ['backup', sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'connected_service_credential',
        material: { type: 'legacy', secret: credentials.encryption.secret },
        payload: backupRecord,
        randomBytes: (length) => randomBytes(length),
      })],
    ]);
    const group = {
      v: 1 as const,
      serviceId: 'openai-codex' as const,
      groupId: 'codex-main',
      displayName: 'Codex main',
      policy: {
        v: 2 as const,
        strategy: 'priority' as const,
        autoSwitch: true,
        softSwitchRemainingPercent: 15,
        preTurnProbeMode: 'when_stale' as const,
        preTurnProbeOrder: 'current_first_then_candidates' as const,
      },
      activeProfileId: 'primary',
      generation: 5,
      state: {},
      createdAt: 1,
      updatedAt: 2,
      members: [
        {
          v: 1 as const,
          serviceId: 'openai-codex' as const,
          groupId: 'codex-main',
          profileId: 'primary',
          priority: 1,
          enabled: true,
          state: {},
          createdAt: 1,
          updatedAt: 2,
        },
        {
          v: 1 as const,
          serviceId: 'openai-codex' as const,
          groupId: 'codex-main',
          profileId: 'backup',
          priority: 2,
          enabled: true,
          state: {},
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    };
    const accountUsageStore = {
      resolveBySource: vi.fn((source: { serviceId: string; profileId: string; groupId?: string | null; groupGeneration?: number | null }) => {
        if (
          source.serviceId !== 'openai-codex'
          || source.groupId !== 'codex-main'
          || source.groupGeneration !== 5
        ) {
          return null;
        }
        if (source.profileId === 'primary') return createProviderAccountUsageSnapshot('primary', 5);
        if (source.profileId === 'backup') return createProviderAccountUsageSnapshot('backup', 60);
        return null;
      }),
    };
    const getConnectedServiceAuthGroup = vi.fn(async () => group);
    const api = {
      getConnectedServiceAuthGroup,
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'openai-codex' as const,
        profiles: [
          { profileId: 'primary', status: 'connected' as const },
          { profileId: 'backup', status: 'connected' as const },
        ],
      })),
      getAccountEncryptionMode: vi.fn(async () => 'e2ee' as const),
      getConnectedServiceCredentialSealed: vi.fn(async (params: { serviceId: string; profileId: string }) => {
        const ciphertext = params.serviceId === 'openai-codex'
          ? ciphertextByProfileId.get(params.profileId)
          : null;
        return ciphertext
          ? {
              revisionSemantics: 'revisioned' as const,
              credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
              sealed: { format: 'account_scoped_v1' as const, ciphertext },
              metadata: { kind: 'oauth', providerEmail: null, providerAccountId: `acct-${params.profileId}`, expiresAt: null },
            }
          : null;
      }),
    } as unknown as ApiClient;
    const authGroupSwitchCoordinator = {
      switchBeforeTurn: vi.fn(async () => ({
        status: 'superseded_after_apply',
        activeProfileId: 'backup',
        generation: 6,
        credentialRevision: null,
        adoptedProfileId: 'primary',
        adoptedGeneration: 5,
        adoptedCredentialRevision: null,
        reconciliationDisposition: 'superseded_after_apply',
      })),
    };

    const connectedServiceAuth = await resolveConnectedServiceAuthForSpawn({
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'codex-main',
            profileId: 'primary',
          },
        },
      },
      materializationKey: 'session-stale-probe-account-usage',
      resolveQualifiedPurposeBindingSnapshot:
        createAppliedQualifiedPurposeBindingSnapshotResolver('codex'),
      activeServerDir,
      baseDir,
      credentials,
      api,
      accountUsageStore,
      nowMs: () => now,
      sessionId: 'session-1',
      authGroupSwitchCoordinator,
    } as Parameters<typeof resolveConnectedServiceAuthForSpawn>[0] & { accountUsageStore: typeof accountUsageStore });

    expect(accountUsageStore.resolveBySource).toHaveBeenCalled();
    expect(authGroupSwitchCoordinator.switchBeforeTurn).toHaveBeenCalledWith({
      sessionId: 'session-1',
      serviceId: 'happier.agent.codex/openai-codex',
      groupId: 'codex-main',
      reason: 'soft_threshold',
      allowCurrentProfileRetry: true,
      observedProfileId: 'primary',
    });
    expect(authGroupSwitchCoordinator.switchBeforeTurn).toHaveBeenCalledTimes(1);
    expect(getConnectedServiceAuthGroup).toHaveBeenCalledTimes(1);
    expect(api.getConnectedServiceCredentialSealed).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'backup',
    });
    expect(connectedServiceAuth).not.toBeNull();
    expect(JSON.stringify(connectedServiceAuth!.env)).not.toContain('backup-access');
  });

  it('uses coordinator-returned group authority after an ambiguous spawn switch without local reselection', async () => {
    const scenario = await createSpawnPreTurnSwitchScenario({
      switchResult: {
        status: 'generation_apply_failed',
        activeProfileId: 'backup',
        generation: 6,
        errorCode: 'provider_apply_failed',
      },
      rereadGroup: {
        v: 1,
        serviceId: 'openai-codex',
        groupId: 'codex-main',
        displayName: 'Codex main',
        policy: {
          v: 2,
          strategy: 'priority',
          autoSwitch: true,
          softSwitchRemainingPercent: 15,
          preTurnProbeMode: 'when_stale',
          preTurnProbeOrder: 'current_first_then_candidates',
        },
        activeProfileId: 'backup',
        generation: 6,
        runtimeStateRevision: 1,
        state: {},
        createdAt: 1,
        updatedAt: 3,
        members: [
          {
            v: 1,
            serviceId: 'openai-codex',
            groupId: 'codex-main',
            profileId: 'primary',
            priority: 1,
            enabled: true,
            state: {},
            createdAt: 1,
            updatedAt: 2,
          },
          {
            v: 1,
            serviceId: 'openai-codex',
            groupId: 'codex-main',
            profileId: 'backup',
            priority: 2,
            enabled: true,
            state: {},
            createdAt: 1,
            updatedAt: 2,
          },
        ],
      },
    });

    const connectedServiceAuth = await scenario.run();

    expect(scenario.switchBeforeTurn).toHaveBeenCalledTimes(1);
    expect(scenario.switchBeforeTurn).toHaveBeenCalledWith(expect.objectContaining({
      observedProfileId: 'primary',
    }));
    expect(scenario.readQualifiedConnectedAccountGroupV4).toHaveBeenCalledTimes(1);
    expect(scenario.getConnectedServiceAuthGroup).not.toHaveBeenCalled();
    expect(scenario.getConnectedServiceCredentialPlain).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'backup',
    });
    expect(connectedServiceAuth).not.toBeNull();
    expect(JSON.stringify(connectedServiceAuth!.env)).not.toContain('backup-access');
  });

  it('admits fresh Sessions on the healthy current member after quota evidence advances during start', async () => {
    const scenario = await createSpawnPreTurnSwitchScenario({
      activeRemainingPercent: 0, backupRemainingPercent: 0,
      activeRemainingPercentAtSelection: 60, useRealSwitchCoordinator: true,
    });
    // Both launches share one pool member; neither needs a switch-away or a
    // generation change. The initial quota reason must not exclude that member.
    for (let start = 0; start < 2; start++) {
      const materialized = await scenario.run();
      try {
        expect(readConnectedServiceChildSelectionsFromEnv(materialized!.env)?.get('happier.agent.codex/openai-codex'))
          .toMatchObject({ kind: 'group', activeProfileId: 'primary', generation: 5 });
      } finally {
        await materialized?.materializationPurposeLease?.dispose();
        await materialized?.cleanupOnExit?.();
      }
    }
  });

  it('launches on the manually chosen member without re-probing its older limiter', async () => {
    const scenario = await createSpawnPreTurnSwitchScenario({
      switchResult: { status: 'quota_proof_unavailable', activeProfileId: 'primary', generation: 5 },
      activeRemainingPercent: 60,
      activeMemberState: {
        quotaExhaustedUntilMs: 500_000,
        providerResetsAtMs: 500_000,
        lastFailureKind: 'usage_limit',
        lastObservedAtMs: 500,
      },
      groupState: { lastSwitchReason: 'manual', lastSwitchAt: 800 },
    });
    const materialized = await scenario.run();
    onTestFinished(async () => {
      await materialized?.materializationPurposeLease?.dispose();
      await materialized?.cleanupOnExit?.();
    });
    expect(readConnectedServiceChildSelectionsFromEnv(materialized!.env)?.get('happier.agent.codex/openai-codex'))
      .toMatchObject({ kind: 'group', activeProfileId: 'primary' });
    expect(scenario.switchBeforeTurn).not.toHaveBeenCalled();
  });

  it.each([
    { activeRemainingPercent: 0 },
    { activeRemainingPercent: 5, activeRemainingPercentAtSelection: 0 },
  ])('opens the backup on consecutive starts when the current account is spent and backup usage is unreadable ($activeRemainingPercent before selection)', async quota => {
    const scenario = await createSpawnPreTurnSwitchScenario({
      ...quota, backupRemainingPercent: null, useRealSwitchCoordinator: true,
    });

    for (let start = 0; start < 2; start++) {
      scenario.getConnectedServiceCredentialPlain.mockClear();
      const materialized = await scenario.run();
      try {
        expect(scenario.getConnectedServiceCredentialPlain.mock.calls.map(([request]) => request.profileId))
          .toEqual(['backup']);
        expect(readConnectedServiceChildSelectionsFromEnv(materialized!.env)?.get('happier.agent.codex/openai-codex'))
          .toMatchObject({ kind: 'group', activeProfileId: 'backup', generation: 6 });
      } finally {
        await materialized?.materializationPurposeLease?.dispose();
        await materialized?.cleanupOnExit?.();
      }
    }
  });

  it.each([
    { initialQuota: 'missing' as const },
    { initialQuota: 'stale' as const },
    { activeRemainingPercent: 80, backupRemainingPercent: null },
  ])('starts on the current member under wait-until-reset without a confirmed limit (%j)', async quota => {
    const scenario = await createSpawnPreTurnSwitchScenario({
      ...quota, recoveryMode: 'wait_until_reset', useRealSwitchCoordinator: true,
    });
    const materialized = await scenario.run();
    onTestFinished(async () => {
      await materialized?.materializationPurposeLease?.dispose();
      await materialized?.cleanupOnExit?.();
    });
    expect(readConnectedServiceChildSelectionsFromEnv(materialized!.env)?.get('happier.agent.codex/openai-codex'))
      .toMatchObject({ kind: 'group', activeProfileId: 'primary', generation: 5 });
  });

  it('waits under wait-until-reset when the current member has a confirmed limit', async () => {
    const scenario = await createSpawnPreTurnSwitchScenario({
      activeRemainingPercent: 0, recoveryMode: 'wait_until_reset', useRealSwitchCoordinator: true,
    });
    await expect(scenario.run()).rejects.toMatchObject({ code: 'no_eligible_member' });
    expect(scenario.getConnectedServiceCredentialPlain).not.toHaveBeenCalled();
  });

  it.each([
    { modelId: 'claude-sonnet-4-6', activeRemainingPercent: 80, starts: true },
    { modelId: 'claude-sonnet-4-6', activeRemainingPercent: 0, starts: false },
    { modelId: 'claude-fable-5', activeRemainingPercent: 80, starts: false },
    { modelId: 'custom-model', activeRemainingPercent: 80, starts: false },
  ])('uses the applicable family and shared windows to admit $modelId with $activeRemainingPercent% shared quota', async ({ starts, ...quota }) => {
    const scenario = await createSpawnPreTurnSwitchScenario({
      ...quota, fableWindow: true, useRealSwitchCoordinator: true,
    });
    if (!starts) {
      await expect(scenario.run()).rejects.toMatchObject({ code: 'no_eligible_member' });
      return;
    }
    const launched = await scenario.run();
    onTestFinished(async () => {
      await launched?.materializationPurposeLease?.dispose();
      await launched?.cleanupOnExit?.();
    });
    expect(readConnectedServiceChildSelectionsFromEnv(launched!.env)?.get('happier.agent.claude/claude-subscription'))
      .toMatchObject({ kind: 'group', activeProfileId: 'primary', generation: 5 });
  });

  it('refuses a launch only when every member is known to be exhausted', async () => {
    const scenario = await createSpawnPreTurnSwitchScenario({
      activeRemainingPercent: 0, backupRemainingPercent: 0, useRealSwitchCoordinator: true,
    });
    const launch = scenario.run();
    await expect(launch).rejects.toMatchObject({ code: 'no_eligible_member' });
    expect(await launch.catch(projectConnectedAccountPoolSpawnRefusal)).toMatchObject({
      errorDetail: { code: 'usage_limit', message: 'The selected pool has reached its usage limits.' },
    });
    expect(scenario.getConnectedServiceCredentialPlain).not.toHaveBeenCalled();
  });

  it.each([
    { initialQuota: 'missing' as const, remainingPercent: 0, allowed: false },
    { initialQuota: 'missing' as const, remainingPercent: null, allowed: true },
    { initialQuota: 'stale' as const, remainingPercent: 60, allowed: true },
  ])('uses refreshed provider evidence for spawn admission ($initialQuota → $remainingPercent)', async ({ initialQuota, remainingPercent, allowed }) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    onTestFinished(() => clock.mockRestore());
    const scenario = await createSpawnPreTurnSwitchScenario({
      initialQuota, activeRemainingPercent: 0, useRealSwitchCoordinator: true,
    });
    const requests: string[] = [];
    const providerHttp = vi.mocked(providerFetch).mockImplementation(async input => {
      const url = input instanceof Request ? input.url : String(input);
      if (url !== 'https://chatgpt.com/backend-api/wham/usage') throw new Error('Unexpected quota provider endpoint');
      requests.push(url);
      return new Response(JSON.stringify({ plan_type: 'plus', rate_limit: {
        primary_window: { used_percent: 100 - (remainingPercent ?? 0), reset_at: 100_000,
          limit_window_seconds: 604_800 },
      // The fixture response implements the Fetch surface consumed by the HTTP owner.
      } }), { status: remainingPercent === null ? 503 : 200 }) as unknown as Awaited<ReturnType<typeof providerFetch>>;
    });
    onTestFinished(() => { providerHttp.mockReset(); });
    const result = scenario.run();
    await result.catch(() => {});
    // One admitted member needs one provider observation, including unavailable evidence.
    expect(requests).toHaveLength(1);
    if (remainingPercent !== null) {
      expect(scenario.accountUsageStore.resolveBySource({ serviceId: 'happier.agent.codex/openai-codex',
        profileId: 'primary', bindingKind: 'group_member', groupId: 'codex-main', groupGeneration: 5 }))
        .toMatchObject({ state: 'loaded_data', confidence: 'confirmed', meters: [
          expect.objectContaining({ remainingPct: remainingPercent, limitScope: 'account', modelId: null }),
        ] });
    }
    if (!allowed) {
      await expect(result).rejects.toMatchObject({ code: 'no_eligible_member' });
    } else {
      const materialized = await result;
      expect(materialized).not.toBeNull();
      onTestFinished(async () => {
        await materialized?.materializationPurposeLease?.dispose();
        await materialized?.cleanupOnExit?.();
      });
      expect(readConnectedServiceChildSelectionsFromEnv(materialized!.env)?.get('happier.agent.codex/openai-codex'))
        .toMatchObject({ kind: 'group', activeProfileId: 'primary', generation: 5 });
    }
  });

  it('uses coordinator-returned authority without a second group reread', async () => {
    const scenario = await createSpawnPreTurnSwitchScenario({
      switchResult: {
        status: 'predictive_apply_unavailable',
        activeProfileId: 'backup',
        generation: 6,
        errorCode: 'restart_required',
      },
      rereadGroup: null,
    });

    await expect(scenario.run()).resolves.not.toBeNull();
    expect(scenario.switchBeforeTurn).toHaveBeenCalledTimes(1);
    expect(scenario.readQualifiedConnectedAccountGroupV4).toHaveBeenCalledTimes(1);
    expect(scenario.getConnectedServiceAuthGroup).not.toHaveBeenCalled();
    expect(scenario.getConnectedServiceCredentialPlain).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'backup',
    });
  });

  it.each([
    { quota: 'included', primaryRemaining: 5, backupRemaining: 80 },
    { quota: 'credits-only', primaryRemaining: 0, backupRemaining: 10 },
  ])('prefers the backup on spawn with a $quota primary without committing the preflight switch', async ({
    quota, primaryRemaining, backupRemaining,
  }) => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-preflight-authority-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-preflight-authority-server-test-'));
    const now = 1_000;
    const primaryRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'primary-access',
        refreshToken: 'primary-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-primary',
        providerEmail: null,
      },
    });
    const backupRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'backup-access',
        refreshToken: 'backup-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-backup',
        providerEmail: null,
      },
    });
    const group = ConnectedServiceAuthGroupV1Schema.parse({
      v: 1,
      serviceId: 'openai-codex',
      groupId: 'codex-main',
      displayName: 'Codex main',
      policy: {
        v: 1,
        strategy: 'least_limited',
        autoSwitch: true,
        softSwitchRemainingPercent: 15,
        preTurnProbeMode: 'when_stale',
        preTurnProbeOrder: 'current_first_then_candidates',
      },
      activeProfileId: 'primary',
      generation: 1,
      runtimeStateRevision: 0,
      state: {},
      createdAt: 1,
      updatedAt: 2,
      members: [
        {
          v: 1,
          serviceId: 'openai-codex',
          groupId: 'codex-main',
          profileId: 'primary',
          priority: 1,
          enabled: true,
          state: {},
          createdAt: 1,
          updatedAt: 2,
        },
        {
          v: 1,
          serviceId: 'openai-codex',
          groupId: 'codex-main',
          profileId: 'backup',
          priority: 2,
          enabled: true,
          state: {},
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    });
    const primarySnapshot = createProviderAccountUsageSnapshot('primary', primaryRemaining);
    const usageByProfile = new Map([
      ['primary', quota === 'credits-only' ? {
        ...primarySnapshot,
        meters: [...primarySnapshot.meters, ...mapCodexRateLimitSnapshotToUsageMeters({
          credits: { hasCredits: true, unlimited: false, balance: '10' },
        })],
      } : primarySnapshot],
      ['backup', createProviderAccountUsageSnapshot('backup', backupRemaining)],
    ]);
    const accountUsageStore = {
      resolveBySource: vi.fn((source: { serviceId: string; profileId: string; groupId?: string | null; groupGeneration?: number | null }) => {
        if (
          source.serviceId !== 'openai-codex'
          || source.groupId !== 'codex-main'
          || source.groupGeneration !== 1
        ) {
          return null;
        }
        return usageByProfile.get(source.profileId) ?? null;
      }),
    };
    const serverState = {
      ...buildConnectedServiceAuthGroupSwitchState({
        group,
        runtimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
        nowMs: now,
      }),
      memberStatesByProfileId: new Map(Array.from(usageByProfile, ([profileId, snapshot]) => {
        const state = projectProviderAccountUsageSnapshotToAuthGroupRuntimeState(snapshot);
        if (!state) throw new Error('Expected the usage fixture to project to pool quota');
        return [profileId, state] as const;
      })),
    };
    const commitSwitch = vi.fn(async () => ({ ...serverState, activeProfileId: 'backup', generation: 2 }));
    const applyGeneration = vi.fn(async () => ({ ok: true as const }));
    const preflightApplyGeneration = vi.fn(async () => ({
      ok: true as const,
      mode: 'restart_resume' as const,
    }));
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(),
      nowMs: () => now,
      loadState: async () => serverState,
      commitSwitch,
      applyGeneration,
      preflightApplyGeneration,
    });
    const getConnectedServiceCredentialPlain = vi.fn(async (params: { serviceId: string; profileId: string }) => {
      if (params.serviceId !== 'openai-codex') return null;
      const record = params.profileId === 'primary'
        ? primaryRecord
        : params.profileId === 'backup'
          ? backupRecord
          : null;
      return record ? {
        revisionSemantics: 'revisioned' as const,
        credentialRevision: params.profileId === 'primary'
          ? 'csr_0123456789ABCDEFGHJKMNPQRS'
          : 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1',
        content: { t: 'plain' as const, v: record },
      } : null;
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceAuthGroup: vi.fn(async () => group),
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'openai-codex' as const,
        profiles: [
          { profileId: 'primary', status: 'connected' as const },
          { profileId: 'backup', status: 'connected' as const },
        ],
      })),
      getConnectedServiceCredentialPlain,
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as ApiClient;

    const connectedServiceAuth = await resolveConnectedServiceAuthForSpawn({
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'codex-main',
            profileId: 'primary',
          },
        },
      },
      materializationKey: 'session-preflight-authority',
      resolveQualifiedPurposeBindingSnapshot:
        createAppliedQualifiedPurposeBindingSnapshotResolver('codex'),
      activeServerDir,
      baseDir,
      credentials: {
        token: 'happy-token',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(4) },
      },
      api,
      accountUsageStore,
      nowMs: () => now,
      sessionId: 'session-preflight-authority',
      authGroupSwitchCoordinator: coordinator,
    } as Parameters<typeof resolveConnectedServiceAuthForSpawn>[0] & { accountUsageStore: typeof accountUsageStore });

    expect(preflightApplyGeneration).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'session-preflight-authority',
      activeProfileId: 'backup',
      generation: 2,
      reason: 'soft_threshold',
    }));
    expect(commitSwitch).not.toHaveBeenCalled();
    expect(applyGeneration).not.toHaveBeenCalled();
    expect(group).toMatchObject({ activeProfileId: 'primary', generation: 1 });
    expect(getConnectedServiceCredentialPlain).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'backup',
    });
    expect(getConnectedServiceCredentialPlain).not.toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'primary',
    });
    expect(connectedServiceAuth?.connectedServicesBindings.bindingsByServiceId[
      'happier.agent.codex/openai-codex'
    ]).toEqual({
      source: 'connected',
      selection: 'group',
      groupId: 'codex-main',
    });
    expect(connectedServiceAuth).not.toBeNull();
    expect(JSON.stringify(connectedServiceAuth!.env)).not.toContain('primary-access');
  });

  it('does not consult recovery suppression when no source-backed spawn switch is eligible', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-stale-probe-suppressed-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-stale-probe-suppressed-server-test-'));
    const now = 1_000;
    const primaryRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'primary-access',
        refreshToken: 'primary-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-primary',
        providerEmail: null,
      },
    });

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(3) },
    };
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }
    const primaryCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: primaryRecord,
      randomBytes: (length) => randomBytes(length),
    });
    const group = {
      v: 1 as const,
      serviceId: 'openai-codex' as const,
      groupId: 'codex-main',
      displayName: 'Codex main',
      policy: {
        v: 2 as const,
        strategy: 'priority' as const,
        autoSwitch: true,
        softSwitchRemainingPercent: 15,
        preTurnProbeMode: 'when_stale' as const,
        preTurnProbeOrder: 'current_first_then_candidates' as const,
      },
      activeProfileId: 'primary',
      generation: 5,
      state: {},
      createdAt: 1,
      updatedAt: 2,
      members: [
        {
          v: 1 as const,
          serviceId: 'openai-codex' as const,
          groupId: 'codex-main',
          profileId: 'primary',
          priority: 1,
          enabled: true,
          state: {},
          createdAt: 1,
          updatedAt: 2,
        },
        {
          v: 1 as const,
          serviceId: 'openai-codex' as const,
          groupId: 'codex-main',
          profileId: 'backup',
          priority: 2,
          enabled: true,
          state: {},
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    };
    const api = {
      getConnectedServiceAuthGroup: vi.fn(async () => group),
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'openai-codex' as const,
        profiles: [
          { profileId: 'primary', status: 'connected' as const },
          { profileId: 'backup', status: 'connected' as const },
        ],
      })),
      getAccountEncryptionMode: vi.fn(async () => 'e2ee' as const),
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        revisionSemantics: 'revisioned' as const,
        credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
        sealed: { format: 'account_scoped_v1' as const, ciphertext: primaryCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct-primary', expiresAt: null },
      })),
    } as unknown as ApiClient;
    const authGroupSwitchCoordinator = {
      switchBeforeTurn: vi.fn(async () => ({
        status: 'switched' as const,
        activeProfileId: 'backup',
        generation: 6,
      })),
    };

    const connectedServiceAuth = await resolveConnectedServiceAuthForSpawn({
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'codex-main',
            profileId: 'primary',
          },
        },
      },
      materializationKey: 'session-stale-probe-suppressed',
      resolveQualifiedPurposeBindingSnapshot:
        createAppliedQualifiedPurposeBindingSnapshotResolver('codex'),
      activeServerDir,
      baseDir,
      credentials,
      api,
      nowMs: () => now,
      sessionId: 'session-1',
      authGroupSwitchCoordinator,
    });

    expect(authGroupSwitchCoordinator.switchBeforeTurn).not.toHaveBeenCalled();
    expect(api.getConnectedServiceCredentialSealed).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'primary',
    });
    expect(connectedServiceAuth).not.toBeNull();
    expect(JSON.stringify(connectedServiceAuth!.env)).not.toContain('primary-access');
  });

  it('rejects explicit spawn profile selections that need reauth with a typed action requirement', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-profile-health-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-profile-health-server-test-'));
    const record = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'primary-access',
        refreshToken: 'primary-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-primary',
        providerEmail: null,
      },
    });
    const getConnectedServiceCredentialPlain = vi.fn(async () => ({
      revisionSemantics: 'revisioned' as const,
      credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
      content: { t: 'plain' as const, v: record },
    }));
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'openai-codex' as const,
        profiles: [
          { profileId: 'primary', status: 'needs_reauth' as const },
        ],
      })),
      getConnectedServiceCredentialPlain,
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as ApiClient;

    await expect(resolveConnectedServiceAuthForSpawn({
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': { source: 'connected', profileId: 'primary' },
        },
      },
      materializationKey: 'session-profile-health',
      resolveQualifiedPurposeBindingSnapshot:
        createAppliedQualifiedPurposeBindingSnapshotResolver('codex'),
      activeServerDir,
      baseDir,
      credentials: {
        token: 'happy-token',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(4) },
      },
      api,
    })).rejects.toMatchObject({
      name: 'ConnectedServiceSpawnProfileActionRequiredError',
      kind: 'profile_action_required',
      action: 'reconnect_connected_service_profile',
      serviceId: 'happier.agent.codex/openai-codex',
      profileId: 'primary',
      status: 'needs_reauth',
    });
    expect(getConnectedServiceCredentialPlain).not.toHaveBeenCalled();
  });

  it('refuses a Gemini OAuth profile requiring reconnect before credential materialization', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-legacy-unsupported-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-legacy-unsupported-server-test-'));
    const record = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'gemini',
      profileId: 'legacy-oauth',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'legacy-access',
        refreshToken: 'legacy-refresh',
        idToken: null,
        scope: null,
        tokenType: 'Bearer',
        providerAccountId: 'legacy-account',
        providerEmail: null,
      },
    });
    const getConnectedServiceCredentialPlain = vi.fn(async () => ({
      revisionSemantics: 'revisioned' as const,
      credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
      content: { t: 'plain' as const, v: record },
    }));
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'gemini' as const,
        profiles: [{
          profileId: 'legacy-oauth',
          status: 'needs_reauth' as const,
          kind: 'oauth' as const,
        }],
      })),
      getConnectedServiceCredentialPlain,
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as ApiClient;

    await expect(resolveConnectedServiceAuthForSpawn({
      agentId: 'gemini',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          gemini: { source: 'connected', profileId: 'legacy-oauth' },
        },
      },
      materializationKey: 'session-legacy-unsupported',
      resolveQualifiedPurposeBindingSnapshot:
        createAppliedQualifiedPurposeBindingSnapshotResolver('gemini'),
      activeServerDir,
      baseDir,
      credentials: {
        token: 'happy-token',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(4) },
      },
      api,
    })).rejects.toMatchObject({
      name: 'ConnectedServiceSpawnProfileActionRequiredError',
      kind: 'profile_action_required',
      action: 'reconnect_connected_service_profile',
      serviceId: 'happier.agent.gemini/gemini-account',
      profileId: 'legacy-oauth',
      status: 'needs_reauth',
    });
    expect(getConnectedServiceCredentialPlain).not.toHaveBeenCalled();
  });

  it('fails typed without raw CAS when profile health requires the canonical switch owner', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-group-health-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-group-health-server-test-'));
    const primaryRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'primary-access',
        refreshToken: 'primary-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-primary',
        providerEmail: null,
      },
    });
    const backupRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'backup-access',
        refreshToken: 'backup-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-backup',
        providerEmail: null,
      },
    });
    const group = {
      v: 1 as const,
      serviceId: 'openai-codex' as const,
      groupId: 'codex-main',
      displayName: 'Codex main',
      policy: { v: 2 as const, strategy: 'priority' as const, autoSwitch: true },
      activeProfileId: 'primary',
      generation: 5,
      state: {},
      createdAt: 1,
      updatedAt: 2,
      members: [
        {
          v: 1 as const,
          serviceId: 'openai-codex' as const,
          groupId: 'codex-main',
          profileId: 'primary',
          priority: 1,
          enabled: true,
          state: {},
          createdAt: 1,
          updatedAt: 2,
        },
        {
          v: 1 as const,
          serviceId: 'openai-codex' as const,
          groupId: 'codex-main',
          profileId: 'backup',
          priority: 2,
          enabled: true,
          state: {},
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    };
    const updateConnectedServiceAuthGroupActiveProfile = vi.fn(async () => ({
      ...group,
      activeProfileId: 'backup',
      generation: 6,
    }));
    const getConnectedServiceCredentialPlain = vi.fn(async (params: { serviceId: string; profileId: string }) => {
      if (params.serviceId !== 'openai-codex') return null;
      const record = params.profileId === 'primary'
        ? primaryRecord
        : params.profileId === 'backup'
          ? backupRecord
          : null;
      return record ? {
        revisionSemantics: 'revisioned' as const,
        credentialRevision: params.profileId === 'primary'
          ? 'csr_0123456789ABCDEFGHJKMNPQRS'
          : 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1',
        content: { t: 'plain' as const, v: record },
      } : null;
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceAuthGroup: vi.fn(async () => group),
      updateConnectedServiceAuthGroupActiveProfile,
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'openai-codex' as const,
        profiles: [
          { profileId: 'primary', status: 'needs_reauth' as const },
          { profileId: 'backup', status: 'connected' as const },
        ],
      })),
      getConnectedServiceCredentialPlain,
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as ApiClient;

    await expect(resolveConnectedServiceAuthForSpawn({
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'codex-main',
            profileId: 'primary',
          },
        },
      },
      materializationKey: 'session-group-health',
      resolveQualifiedPurposeBindingSnapshot:
        createAppliedQualifiedPurposeBindingSnapshotResolver('codex'),
      activeServerDir,
      baseDir,
      credentials: {
        token: 'happy-token',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(4) },
      },
      api,
      nowMs: () => 1_000,
    })).rejects.toMatchObject({
      name: 'ConnectedServiceAuthGroupSwitchCoordinatorUnavailableError',
      kind: 'switch_coordinator_unavailable',
      serviceId: 'happier.agent.codex/openai-codex',
      groupId: 'codex-main',
      activeProfileId: 'primary',
      selectedProfileId: 'backup',
      reason: 'auth_expired',
    });

    expect(updateConnectedServiceAuthGroupActiveProfile).not.toHaveBeenCalled();
    expect(getConnectedServiceCredentialPlain).not.toHaveBeenCalled();
  });

  it('carries profile health into coordinator-backed group switching before materializing spawn auth', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-group-coordinator-health-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-group-coordinator-health-server-test-'));
    const primaryRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'primary-access',
        refreshToken: 'primary-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-primary',
        providerEmail: null,
      },
    });
    const backupRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'backup-access',
        refreshToken: 'backup-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-backup',
        providerEmail: null,
      },
    });
    const group = ConnectedServiceAuthGroupV1Schema.parse({
      v: 1,
      serviceId: 'openai-codex',
      groupId: 'codex-main',
      displayName: 'Codex main',
      policy: { v: 1, strategy: 'priority', autoSwitch: true },
      activeProfileId: 'primary',
      generation: 5,
      runtimeStateRevision: 0,
      state: {},
      createdAt: 1,
      updatedAt: 2,
      members: [
        {
          v: 1,
          serviceId: 'openai-codex',
          groupId: 'codex-main',
          profileId: 'primary',
          priority: 1,
          enabled: true,
          state: {},
          createdAt: 1,
          updatedAt: 2,
        },
        {
          v: 1,
          serviceId: 'openai-codex',
          groupId: 'codex-main',
          profileId: 'backup',
          priority: 2,
          enabled: true,
          state: {},
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    });
    const committedProfileIds: string[] = [];
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(),
      nowMs: () => 1_000,
      loadState: async () => buildConnectedServiceAuthGroupSwitchState({
        group,
        runtimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
        nowMs: 1_000,
      }),
      commitSwitch: async (input) => {
        committedProfileIds.push(input.toProfileId);
        return {
          ...buildConnectedServiceAuthGroupSwitchState({
            group,
            runtimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
            nowMs: 1_000,
          }),
          activeProfileId: input.toProfileId,
          generation: 6,
        };
      },
      applyGeneration: async () => ({ ok: true }),
    });
    const getConnectedServiceCredentialPlain = vi.fn(async (params: { serviceId: string; profileId: string }) => {
      if (params.serviceId !== 'openai-codex') return null;
      const record = params.profileId === 'primary'
        ? primaryRecord
        : params.profileId === 'backup'
          ? backupRecord
          : null;
      return record ? {
        revisionSemantics: 'revisioned' as const,
        credentialRevision: params.profileId === 'primary'
          ? 'csr_0123456789ABCDEFGHJKMNPQRS'
          : 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1',
        content: { t: 'plain' as const, v: record },
      } : null;
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceAuthGroup: vi.fn(async () => group),
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'openai-codex' as const,
        profiles: [
          { profileId: 'primary', status: 'needs_reauth' as const },
          { profileId: 'backup', status: 'connected' as const },
        ],
      })),
      getConnectedServiceCredentialPlain,
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as ApiClient;

    const connectedServiceAuth = await resolveConnectedServiceAuthForSpawn({
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'codex-main',
            profileId: 'primary',
          },
        },
      },
      materializationKey: 'session-group-coordinator-health',
      resolveQualifiedPurposeBindingSnapshot:
        createAppliedQualifiedPurposeBindingSnapshotResolver('codex'),
      activeServerDir,
      baseDir,
      credentials: {
        token: 'happy-token',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(4) },
      },
      api,
      nowMs: () => 1_000,
      sessionId: 'sess-coordinator-health',
      authGroupSwitchCoordinator: coordinator,
    });

    expect(committedProfileIds).toEqual(['backup']);
    expect(getConnectedServiceCredentialPlain).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'backup',
    });
    expect(connectedServiceAuth).not.toBeNull();
    expect(JSON.stringify(connectedServiceAuth!.env)).not.toContain('backup-access');
  });

  it('continues from the canonical coordinator result after active-profile spawn preflight refresh requires reconnect', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-switch-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-switch-test-'));

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(5) },
    };
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }

    const primaryRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: Date.now() + 30_000,
      oauth: {
        accessToken: 'primary-stale-access',
        refreshToken: 'primary-invalid-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-primary',
        providerEmail: null,
      },
    });
    const backupRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'backup-access',
        refreshToken: 'backup-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-backup',
        providerEmail: null,
      },
    });
    const ciphertextByProfileId = new Map([
      ['primary', sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'connected_service_credential',
        material: { type: 'legacy', secret: credentials.encryption.secret },
        payload: primaryRecord,
        randomBytes: (length) => randomBytes(length),
      })],
      ['backup', sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'connected_service_credential',
        material: { type: 'legacy', secret: credentials.encryption.secret },
        payload: backupRecord,
        randomBytes: (length) => randomBytes(length),
      })],
    ]);
    let backupRevisionSemantics:
      'revisioned' | 'legacy_unfenced' = 'revisioned';
    const group = {
      v: 1 as const,
      serviceId: 'openai-codex' as const,
      groupId: 'codex-main',
      displayName: 'Codex main',
      policy: { v: 2 as const, strategy: 'least_limited' as const, autoSwitch: true },
      activeProfileId: 'primary',
      generation: 5,
      state: {},
      createdAt: 1,
      updatedAt: 2,
      members: [
        {
          v: 1 as const,
          serviceId: 'openai-codex' as const,
          groupId: 'codex-main',
          profileId: 'primary',
          priority: 1,
          enabled: true,
          state: {},
          createdAt: 1,
          updatedAt: 2,
        },
        {
          v: 1 as const,
          serviceId: 'openai-codex' as const,
          groupId: 'codex-main',
          profileId: 'backup',
          priority: 2,
          enabled: true,
          state: {},
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    };
    const api = {
      getConnectedServiceAuthGroup: vi.fn(async () => group),
      getAccountEncryptionMode: vi.fn(async () => 'e2ee' as const),
      getConnectedServiceCredentialSealed: vi.fn(async (params: { serviceId: string; profileId: string }) => {
        if (params.serviceId !== 'openai-codex') return null;
        const ciphertext = ciphertextByProfileId.get(params.profileId);
        if (!ciphertext) return null;
        const record = params.profileId === 'primary' ? primaryRecord : backupRecord;
        return {
          ...(params.profileId === 'backup'
            && backupRevisionSemantics === 'legacy_unfenced'
            ? {
                revisionSemantics: 'legacy_unfenced' as const,
                credentialRevision: null,
              }
            : {
                revisionSemantics: 'revisioned' as const,
                credentialRevision:
                  'csr_0123456789ABCDEFGHJKMNPQRS',
              }),
          sealed: { format: 'account_scoped_v1', ciphertext },
          metadata: {
            kind: 'oauth',
            providerEmail: null,
            providerAccountId: record.kind === 'oauth' ? record.oauth.providerAccountId : null,
            expiresAt: record.expiresAt,
          },
        };
      }),
      listConnectedServiceProfiles: async () => ({ profiles: [
        { profileId: 'primary', status: 'connected', kind: 'oauth', expiresAt: primaryRecord.expiresAt },
        { profileId: 'backup', status: 'connected', kind: 'oauth', expiresAt: backupRecord.expiresAt, revisionSemantics: backupRevisionSemantics },
      ] }),
    } as unknown as ApiClient;
    class BoundSwitchCoordinator {
      readonly marker = 'bound';
      readonly switchBeforeTurn = vi.fn(async () => ({
        status: 'manual_strategy' as const,
        activeProfileId: 'primary',
        generation: 5,
      }));
      readonly switchAfterCalls: Array<Readonly<{
        sessionId?: string;
        serviceId: string;
        groupId: string;
        reason: 'refresh_failed';
        observedProfileId?: string | null;
      }>> = [];

      async switchAfterClassifiedFailure(params: Readonly<{
        sessionId?: string;
        serviceId: string;
        groupId: string;
        reason: 'refresh_failed';
        observedProfileId?: string | null;
      }>) {
        if (this.marker !== 'bound') {
          throw new Error('switch coordinator receiver was not preserved');
        }
        this.switchAfterCalls.push(params);
        return {
          status: 'switched',
          activeProfileId: 'backup',
          generation: 6,
        };
      }
    }
    const authGroupSwitchCoordinator = new BoundSwitchCoordinator();
    let cancelledStart: AbortController | undefined;
    const refreshService = createSpawnPreflightRefreshService({ credentials, api, activeServerDir, baseDir },
      'invalid_grant', () => cancelledStart?.abort());
    const params: Parameters<typeof resolveConnectedServiceAuthForSpawn>[0] & {
      credentialRefreshService: SpawnPreflightRefreshService;
      authGroupSwitchCoordinator: SpawnAuthGroupSwitchCoordinator;
    } = {
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'codex-main',
          },
        },
      },
      materializationKey: 'session-1',
      resolveQualifiedPurposeBindingSnapshot:
        createAppliedQualifiedPurposeBindingSnapshotResolver('codex'),
      activeServerDir,
      baseDir,
      credentials,
      api,
      sessionId: 'session-1',
      authGroupSwitchCoordinator: authGroupSwitchCoordinator as SpawnAuthGroupSwitchCoordinator,
      credentialRefreshService: refreshService,
    };

    await expect(resolveConnectedServiceAuthForSpawn(params)).resolves.not.toBeNull();

    expect(authGroupSwitchCoordinator.switchAfterCalls).toEqual([{
      sessionId: 'session-1',
      serviceId: 'happier.agent.codex/openai-codex',
      groupId: 'codex-main',
      reason: 'refresh_failed',
      observedProfileId: 'primary',
    }]);
    expect(api.getConnectedServiceCredentialSealed).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'backup',
    });

    backupRevisionSemantics = 'legacy_unfenced';
    vi.mocked(api.getConnectedServiceCredentialSealed).mockClear();
    await expect(resolveConnectedServiceAuthForSpawn({
      ...params,
      materializationKey: 'session-legacy-backup',
    })).rejects.toMatchObject({
      name: 'ConnectedServiceCredentialResolutionError',
      kind: 'present_but_unusable',
      serviceId: 'happier.agent.codex/openai-codex',
    });
    expect(api.getConnectedServiceCredentialSealed).not.toHaveBeenCalledWith({
      serviceId: 'openai-codex', profileId: 'backup',
    });
    await expect(readFile(join(resolveConnectedServiceMaterializedRootDir({
      baseDir, agentId: 'codex', materializationKey: 'session-legacy-backup',
    }), 'auth.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

    cancelledStart = new AbortController();
    const readRecoveryGroup = vi.fn(async () => { throw new Error('Cancelled Start entered Pool recovery'); });
    const createSwitch = createConnectedServiceLaunchAuthGroupSwitch(async ({ applyGeneration }) =>
      createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
        token: credentials.token,
        nowMs: Date.now,
        applyGeneration,
        api: {
          readGroup: readRecoveryGroup,
          listAccounts: readRecoveryGroup,
          setActiveAccount: readRecoveryGroup,
          updateRuntimeState: readRecoveryGroup,
        },
      }), cancelledStart.signal);
    await expect(resolveConnectedServiceAuthForSpawn({ ...params, signal: cancelledStart.signal,
      authGroupSwitchCoordinator: createSwitch,
      materializationKey: 'session-cancelled-start' })).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancelledStart.signal.aborted).toBe(true);
    expect(readRecoveryGroup).not.toHaveBeenCalled();
  });

  it('does not reapply an authoritative active profile after spawn preflight refresh requires reconnect', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-stale-switch-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-stale-switch-test-'));
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(6) },
    };
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }

    const primaryRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: Date.now() + 30_000,
      oauth: {
        accessToken: 'primary-stale-access',
        refreshToken: 'primary-invalid-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-primary',
        providerEmail: null,
      },
    });
    const backupRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'backup-access',
        refreshToken: 'backup-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct-backup',
        providerEmail: null,
      },
    });
    const ciphertextByProfileId = new Map([
      ['primary', sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'connected_service_credential',
        material: { type: 'legacy', secret: credentials.encryption.secret },
        payload: primaryRecord,
        randomBytes: (length) => randomBytes(length),
      })],
      ['backup', sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'connected_service_credential',
        material: { type: 'legacy', secret: credentials.encryption.secret },
        payload: backupRecord,
        randomBytes: (length) => randomBytes(length),
      })],
    ]);
    const buildGroup = (activeProfileId: 'primary' | 'backup', generation: number) => ({
      v: 1 as const,
      serviceId: 'openai-codex' as const,
      groupId: 'codex-main',
      displayName: 'Codex main',
      policy: { v: 2 as const, strategy: 'least_limited' as const, autoSwitch: true },
      activeProfileId,
      generation,
      state: {},
      createdAt: 1,
      updatedAt: generation,
      members: [
        {
          v: 1 as const,
          serviceId: 'openai-codex' as const,
          groupId: 'codex-main',
          profileId: 'primary',
          priority: 1,
          enabled: true,
          state: {},
          createdAt: 1,
          updatedAt: 2,
        },
        {
          v: 1 as const,
          serviceId: 'openai-codex' as const,
          groupId: 'codex-main',
          profileId: 'backup',
          priority: 2,
          enabled: true,
          state: {},
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    });
    const getConnectedServiceAuthGroup = vi.fn()
      .mockResolvedValueOnce(buildGroup('primary', 5))
      .mockResolvedValueOnce(buildGroup('backup', 6));
    const api = {
      getConnectedServiceAuthGroup,
      getAccountEncryptionMode: vi.fn(async () => 'e2ee' as const),
      getConnectedServiceCredentialSealed: vi.fn(async (params: { serviceId: string; profileId: string }) => {
        if (params.serviceId !== 'openai-codex') return null;
        const ciphertext = ciphertextByProfileId.get(params.profileId);
        if (!ciphertext) return null;
        const record = params.profileId === 'primary' ? primaryRecord : backupRecord;
        return {
          revisionSemantics: 'revisioned' as const,
          credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
          sealed: { format: 'account_scoped_v1' as const, ciphertext },
          metadata: {
            kind: 'oauth',
            providerEmail: null,
            providerAccountId: record.kind === 'oauth' ? record.oauth.providerAccountId : null,
            expiresAt: record.expiresAt,
          },
        };
      }),
      listConnectedServiceProfiles: async () => ({ profiles: [
        { profileId: 'primary', status: 'connected', kind: 'oauth', expiresAt: primaryRecord.expiresAt },
        { profileId: 'backup', status: 'connected', kind: 'oauth', expiresAt: backupRecord.expiresAt },
      ] }),
    } as unknown as ApiClient;
    const switchAfterClassifiedFailure = vi.fn(async () => ({
      status: 'no_eligible_member',
      activeProfileId: null,
      generation: 5,
    }));
    const refreshService = createSpawnPreflightRefreshService({ credentials, api, activeServerDir, baseDir }, 'invalid_grant');

    await expect(resolveConnectedServiceAuthForSpawn({
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'codex-main',
          },
        },
      },
      materializationKey: 'session-stale-switch',
      resolveQualifiedPurposeBindingSnapshot:
        createAppliedQualifiedPurposeBindingSnapshotResolver('codex'),
      activeServerDir,
      baseDir,
      credentials,
      api,
      sessionId: 'session-stale-switch',
      authGroupSwitchCoordinator: {
        switchBeforeTurn: vi.fn(async () => ({
          status: 'manual_strategy' as const,
          activeProfileId: 'primary',
          generation: 5,
        })),
        switchAfterClassifiedFailure,
      },
      credentialRefreshService: refreshService,
      nowMs: () => 1_000,
    })).rejects.toMatchObject({
      name: 'ConnectedServiceSpawnCredentialRefreshError',
      kind: 'reconnect_required',
      serviceId: 'happier.agent.codex/openai-codex',
      profileId: 'primary',
    });

    expect(switchAfterClassifiedFailure).toHaveBeenCalledTimes(1);
    expect(getConnectedServiceAuthGroup).toHaveBeenCalledTimes(1);
    expect(api.getConnectedServiceCredentialSealed).not.toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'backup',
    });
  });

  it('does not classify or switch on a Claude credential through the qualified private materializer', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-claude-materialization-switch-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-claude-materialization-switch-test-'));
    const processEnv = await createIsolatedClaudeSourceEnv();

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(5) },
    };
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }

    const primaryRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'claude-subscription',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: 11,
      oauth: {
        accessToken: 'primary-stale-access',
        refreshToken: 'primary-invalid-refresh',
        idToken: null,
        scope: CLAUDE_CODE_RECOMMENDED_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct-primary',
        providerEmail: null,
      },
    });
    const narrowRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'claude-subscription',
      profileId: 'narrow',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'narrow-access',
        refreshToken: 'narrow-refresh',
        idToken: null,
        scope: 'user:inference',
        tokenType: 'Bearer',
        providerAccountId: 'acct-narrow',
        providerEmail: null,
      },
    });
    const healthyRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'claude-subscription',
      profileId: 'healthy',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'healthy-access',
        refreshToken: 'healthy-refresh',
        idToken: null,
        scope: CLAUDE_CODE_RECOMMENDED_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct-healthy',
        providerEmail: null,
      },
    });
    const ciphertextByProfileId = new Map([
      ['primary', sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'connected_service_credential',
        material: { type: 'legacy', secret: credentials.encryption.secret },
        payload: primaryRecord,
        randomBytes: (length) => randomBytes(length),
      })],
      ['narrow', sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'connected_service_credential',
        material: { type: 'legacy', secret: credentials.encryption.secret },
        payload: narrowRecord,
        randomBytes: (length) => randomBytes(length),
      })],
      ['healthy', sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'connected_service_credential',
        material: { type: 'legacy', secret: credentials.encryption.secret },
        payload: healthyRecord,
        randomBytes: (length) => randomBytes(length),
      })],
    ]);
    const getConnectedServiceCredentialSealed = vi.fn(async (params: { serviceId: string; profileId: string }) => {
      if (params.serviceId !== 'claude-subscription') return null;
      const ciphertext = ciphertextByProfileId.get(params.profileId);
      if (!ciphertext) return null;
      const record = params.profileId === 'primary'
        ? primaryRecord
        : params.profileId === 'narrow'
          ? narrowRecord
          : healthyRecord;
      return {
        revisionSemantics: 'revisioned' as const,
        credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
        sealed: { format: 'account_scoped_v1' as const, ciphertext },
        metadata: {
          kind: 'oauth',
          providerEmail: null,
          providerAccountId: record.kind === 'oauth' ? record.oauth.providerAccountId : null,
          expiresAt: record.expiresAt,
        },
      };
    });
    const updateConnectedServiceCredentialHealth = vi.fn(async () => {});
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'e2ee' as const),
      getConnectedServiceAuthGroup: vi.fn(async () => ({
        v: 1 as const,
        serviceId: 'claude-subscription' as const,
        groupId: 'claude-main',
        displayName: 'Claude main',
        policy: { v: 2 as const, strategy: 'priority' as const, autoSwitch: true },
        activeProfileId: 'narrow',
        generation: 5,
        state: {},
        createdAt: 1,
        updatedAt: 2,
        members: [
          { v: 1 as const, serviceId: 'claude-subscription' as const, groupId: 'claude-main', profileId: 'primary', priority: 1, enabled: true, state: {}, createdAt: 1, updatedAt: 2 },
          { v: 1 as const, serviceId: 'claude-subscription' as const, groupId: 'claude-main', profileId: 'narrow', priority: 2, enabled: true, state: {}, createdAt: 1, updatedAt: 2 },
          { v: 1 as const, serviceId: 'claude-subscription' as const, groupId: 'claude-main', profileId: 'healthy', priority: 3, enabled: true, state: {}, createdAt: 1, updatedAt: 2 },
        ],
      })),
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'claude-subscription' as const,
        profiles: [
          { profileId: 'primary', status: 'connected' as const },
          { profileId: 'narrow', status: 'connected' as const },
          { profileId: 'healthy', status: 'connected' as const },
        ],
      })),
      getConnectedServiceCredentialSealed,
      updateConnectedServiceCredentialHealth,
    } as unknown as ApiClient;
    const switchAfterClassifiedFailure = vi.fn()
      .mockResolvedValueOnce({
        status: 'switched' as const,
        activeProfileId: 'narrow',
        generation: 6,
      })
      .mockResolvedValueOnce({
        status: 'switched' as const,
        activeProfileId: 'healthy',
        generation: 7,
      });
    const connectedServiceAuth = await resolveConnectedServiceAuthForSpawn({
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'claude-subscription': {
            source: 'connected',
            selection: 'group',
            groupId: 'claude-main',
          },
        },
      },
      materializationKey: 'session-1',
      resolveQualifiedPurposeBindingSnapshot:
        createAppliedQualifiedPurposeBindingSnapshotResolver('claude'),
      activeServerDir,
      baseDir,
      credentials,
      api,
      processEnv,
      sessionId: 'session-1',
      authGroupSwitchCoordinator: {
        switchBeforeTurn: vi.fn(async () => ({
          status: 'manual_strategy' as const,
          activeProfileId: 'narrow',
          generation: 5,
        })),
        switchAfterClassifiedFailure,
      },
    });
    expect(connectedServiceAuth).not.toBeNull();
    const narrowOAuth = narrowRecord.oauth;
    if (!narrowOAuth) {
      throw new Error('test fixture expected OAuth credentials');
    }
    // The pool's current member signs the Agent in; no other member's sign-in is handed over.
    expect(connectedServiceAuth?.env.ANTHROPIC_OAUTH_TOKEN).toBe(narrowOAuth.accessToken);
    expect(JSON.stringify(connectedServiceAuth?.env)).not.toMatch(/primary-stale-access|healthy-access/);
    expect(switchAfterClassifiedFailure).not.toHaveBeenCalled();
    expect(updateConnectedServiceCredentialHealth).not.toHaveBeenCalled();
  });

  it('does not drive private Claude profile fallback from qualified materialization', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-claude-multi-materialization-switch-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-claude-multi-materialization-switch-test-'));
    const processEnv = await createIsolatedClaudeSourceEnv();

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(6) },
    };
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }

    const narrowOneRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'claude-subscription',
      profileId: 'narrow-one',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'narrow-one-access',
        refreshToken: 'narrow-one-refresh',
        idToken: null,
        scope: 'user:inference',
        tokenType: 'Bearer',
        providerAccountId: 'acct-narrow-one',
        providerEmail: null,
      },
    });
    const narrowTwoRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'claude-subscription',
      profileId: 'narrow-two',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'narrow-two-access',
        refreshToken: 'narrow-two-refresh',
        idToken: null,
        scope: 'user:inference user:profile',
        tokenType: 'Bearer',
        providerAccountId: 'acct-narrow-two',
        providerEmail: null,
      },
    });
    const healthyRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'claude-subscription',
      profileId: 'healthy',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'healthy-access',
        refreshToken: 'healthy-refresh',
        idToken: null,
        scope: CLAUDE_CODE_RECOMMENDED_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct-healthy',
        providerEmail: null,
      },
    });
    const ciphertextByProfileId = new Map([
      ['narrow-one', sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'connected_service_credential',
        material: { type: 'legacy', secret: credentials.encryption.secret },
        payload: narrowOneRecord,
        randomBytes: (length) => randomBytes(length),
      })],
      ['narrow-two', sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'connected_service_credential',
        material: { type: 'legacy', secret: credentials.encryption.secret },
        payload: narrowTwoRecord,
        randomBytes: (length) => randomBytes(length),
      })],
      ['healthy', sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'connected_service_credential',
        material: { type: 'legacy', secret: credentials.encryption.secret },
        payload: healthyRecord,
        randomBytes: (length) => randomBytes(length),
      })],
    ]);
    const getConnectedServiceCredentialSealed = vi.fn(async (params: { serviceId: string; profileId: string }) => {
      if (params.serviceId !== 'claude-subscription') return null;
      const ciphertext = ciphertextByProfileId.get(params.profileId);
      if (!ciphertext) return null;
      const record = params.profileId === 'narrow-one'
        ? narrowOneRecord
        : params.profileId === 'narrow-two'
          ? narrowTwoRecord
          : healthyRecord;
      return {
        revisionSemantics: 'revisioned' as const,
        credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
        sealed: { format: 'account_scoped_v1' as const, ciphertext },
        metadata: {
          kind: 'oauth',
          providerEmail: null,
          providerAccountId: record.kind === 'oauth' ? record.oauth.providerAccountId : null,
          expiresAt: record.expiresAt,
        },
      };
    });
    const updateConnectedServiceCredentialHealth = vi.fn(async () => {});
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'e2ee' as const),
      getConnectedServiceAuthGroup: vi.fn(async () => ({
        v: 1 as const,
        serviceId: 'claude-subscription' as const,
        groupId: 'claude-main',
        displayName: 'Claude main',
        policy: { v: 2 as const, strategy: 'priority' as const, autoSwitch: true },
        activeProfileId: 'narrow-one',
        generation: 5,
        state: {},
        createdAt: 1,
        updatedAt: 2,
        members: [
          { v: 1 as const, serviceId: 'claude-subscription' as const, groupId: 'claude-main', profileId: 'narrow-one', priority: 1, enabled: true, state: {}, createdAt: 1, updatedAt: 2 },
          { v: 1 as const, serviceId: 'claude-subscription' as const, groupId: 'claude-main', profileId: 'narrow-two', priority: 2, enabled: true, state: {}, createdAt: 1, updatedAt: 2 },
          { v: 1 as const, serviceId: 'claude-subscription' as const, groupId: 'claude-main', profileId: 'healthy', priority: 3, enabled: true, state: {}, createdAt: 1, updatedAt: 2 },
        ],
      })),
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'claude-subscription' as const,
        profiles: [
          { profileId: 'narrow-one', status: 'connected' as const },
          { profileId: 'narrow-two', status: 'connected' as const },
          { profileId: 'healthy', status: 'connected' as const },
        ],
      })),
      getConnectedServiceCredentialSealed,
      updateConnectedServiceCredentialHealth,
    } as unknown as ApiClient;
    const switchAfterClassifiedFailure = vi.fn()
      .mockResolvedValueOnce({
        status: 'switched' as const,
        activeProfileId: 'narrow-two',
        generation: 6,
      })
      .mockResolvedValueOnce({
        status: 'switched' as const,
        activeProfileId: 'healthy',
        generation: 7,
      });

    const connectedServiceAuth = await resolveConnectedServiceAuthForSpawn({
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'claude-subscription': {
            source: 'connected',
            selection: 'group',
            groupId: 'claude-main',
          },
        },
      },
      materializationKey: 'session-1',
      resolveQualifiedPurposeBindingSnapshot:
        createAppliedQualifiedPurposeBindingSnapshotResolver('claude'),
      activeServerDir,
      baseDir,
      credentials,
      api,
      processEnv,
      sessionId: 'session-1',
      authGroupSwitchCoordinator: {
        switchBeforeTurn: vi.fn(async () => ({
          status: 'manual_strategy' as const,
          activeProfileId: 'narrow-one',
          generation: 5,
        })),
        switchAfterClassifiedFailure,
      },
    });

    expect(connectedServiceAuth).not.toBeNull();
    const narrowOneOAuth = narrowOneRecord.oauth;
    if (!narrowOneOAuth) {
      throw new Error('test fixture expected OAuth credentials');
    }
    expect(connectedServiceAuth?.env.ANTHROPIC_OAUTH_TOKEN).toBe(narrowOneOAuth.accessToken);
    expect(JSON.stringify(connectedServiceAuth?.env)).not.toMatch(/narrow-two-access|healthy-access/);
    expect(switchAfterClassifiedFailure).not.toHaveBeenCalled();
    expect(updateConnectedServiceCredentialHealth).not.toHaveBeenCalled();
  });
});

describe('persistMaterializationFailureCredentialHealthForSpawn', () => {
  it('does not latch needs_reauth for a non-auth blocking materialization diagnostic', async () => {
    const updateConnectedServiceCredentialHealth = vi.fn(async () => {});
    const api = { updateConnectedServiceCredentialHealth } as unknown as ApiClient;
    const patch = vi.spyOn(axios, 'patch').mockResolvedValue({ status: 200, data: {
      success: true, credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null,
    } });
    onTestFinished(() => patch.mockRestore());
    const diagnostic: ConnectedServicesMaterializationDiagnostic = {
      // A blocking, NON-auth failure (e.g. shared-state link unavailable): no credentialRefreshFailure.
      code: 'claude_shared_state_link_unavailable',
      providerId: 'claude',
      severity: 'blocking',
      serviceId: 'claude-subscription',
      reason: 'shared_state_link_failed',
    };

    await persistMaterializationFailureCredentialHealthForSpawn({
      api,
      serviceId: 'claude-subscription',
      profileId: 'primary',
      diagnostic,
      nowMs: 1_000,
      qualifiedCredential: { token: 'account-token',
        ref: { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: 'primary' },
        expectedCredentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', expectedConfigurationRevision: null },
    });

    expect(patch).toHaveBeenCalledOnce();
    const written = QualifiedConnectedAccountCredentialHealthPatchV4Schema.parse(patch.mock.calls[0]?.[1]);
    expect(written.ref.accountId).toBe('primary');
    expect(written.expectedCredentialRevision).toBe('csr_0123456789ABCDEFGHJKMNPQRS');
    expect(updateConnectedServiceCredentialHealth).not.toHaveBeenCalled();
    expect(written.health.status).not.toBe('needs_reauth');
    expect(written.health.reconnectRequired).toBe(false);
    expect(written.health.providerHttpStatus).toBeUndefined();
  });

  it.each([
    { category: 'provider_401', providerStatus: 401 },
    { category: 'provider_403', providerStatus: 403 },
  ] as const)('keeps broad $category materialization failures retryable', async ({ category, providerStatus }) => {
    const updateConnectedServiceCredentialHealth = vi.fn(async () => {});
    const api = { updateConnectedServiceCredentialHealth } as unknown as ApiClient;
    const patch = vi.spyOn(axios, 'patch').mockResolvedValue({ status: 200, data: {
      success: true, credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null,
    } });
    onTestFinished(() => patch.mockRestore());
    const diagnostic: ConnectedServicesMaterializationDiagnostic = {
      code: 'claude_subscription_missing_claude_code_scope',
      providerId: 'claude',
      severity: 'blocking',
      serviceId: 'claude-subscription',
      reason: 'missing_required_scope',
      credentialRefreshFailure: {
        category,
        providerStatus,
        providerErrorCode: 'claude_subscription_missing_claude_code_scope',
      },
    };

    await persistMaterializationFailureCredentialHealthForSpawn({
      api,
      serviceId: 'claude-subscription',
      profileId: 'primary',
      diagnostic,
      nowMs: 1_000,
      qualifiedCredential: { token: 'account-token',
        ref: { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: 'primary' },
        expectedCredentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', expectedConfigurationRevision: null },
    });

    expect(patch).toHaveBeenCalledOnce();
    const written = QualifiedConnectedAccountCredentialHealthPatchV4Schema.parse(patch.mock.calls[0]?.[1]);
    expect(updateConnectedServiceCredentialHealth).not.toHaveBeenCalled();
    expect(written.health.status).toBe('refresh_failed_retryable');
    expect(written.health.reconnectRequired).toBe(false);
    expect(written.health.lastRefreshFailureKind).toBe(category);
    expect(written.health.providerHttpStatus).toBe(providerStatus);
  });
});
